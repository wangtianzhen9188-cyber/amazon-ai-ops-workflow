import { emitEvent } from "./events";
import { classifyProviderError, createProviderClient, getProviderRuntime } from "./openaiService";
import type {
  AmazonAuditInput,
  AmazonAuditReport,
  AmazonPpcSearchTermInput,
  AmazonReportRow
} from "./types";

const MODULE_KEYS = [
  "competitor_audit",
  "review_painpoints",
  "keyword_map",
  "listing_audit",
  "image_aplus_brief",
  "ppc_cleanup",
  "inventory_risk",
  "compliance_screening",
  "action_plan"
] as const;

export async function runAmazonAudit(input: AmazonAuditInput): Promise<{ report: AmazonAuditReport; mode: "api" | "test" }> {
  const runtime = getProviderRuntime();
  const fallback = buildMockAmazonAuditReport(input);
  if (runtime.mockMode) {
    return { report: fallback, mode: "test" };
  }

  try {
    const response = await createProviderClient(runtime.config).chat.completions.create({
      model: runtime.config.textModel,
      temperature: 0.2,
      messages: [{ role: "user", content: buildAmazonAuditPrompt(input) }]
    });
    const report = parseJson<AmazonAuditReport>(response.choices[0]?.message?.content || "", fallback);
    return { report: normalizeReport(report, fallback), mode: "api" };
  } catch (error) {
    const failure = classifyProviderError(error);
    emitEvent({ type: "log", phase: "provider", level: "warning", message: `${failure.message} 运营体检已回退到本地规则。` });
    return { report: fallback, mode: "test" };
  }
}

export function buildAmazonAuditPrompt(input: AmazonAuditInput) {
  return [
    "你是资深 Amazon US 运营顾问。请基于输入资料生成一份亚马逊 AI 运营体检报告。",
    "定位：这不是全自动运营系统。AI 只负责资料整理、分析、草稿、风险提示和任务拆解；提交 Listing、改价、调广告预算、否词、采购、申诉和合规确认必须由人工执行。",
    "输出必须是严格 JSON，不要 Markdown，不要解释。字段必须包含 summary, competitor_audit, review_painpoints, keyword_map, listing_audit, image_aplus_brief, ppc_cleanup, inventory_risk, compliance_screening, action_plan。",
    "summary 必须包含 asin, productName, marketplace, missingInputs, topFindings, boundary。",
    "每个模块必须是表格数组。每条建议都必须有证据来源，来自竞品、Review、PPC、Listing 原文、库存数据或明确标注资料缺失。",
    "action_plan 每条必须包含 priority, issue, evidence, recommendedAction, owner, requiresHumanConfirmation, expectedImpact, dueDate。",
    "资料缺失时，不允许硬编结论；在 summary.missingInputs 中列出缺失项，并在 action_plan 中加入补资料任务。",
    "涉及价格、预算、否定关键词、采购、合规材料和页面提交时，requiresHumanConfirmation 必须为 true。",
    JSON.stringify(input, null, 2)
  ].join("\n");
}

export function buildMockAmazonAuditReport(input: AmazonAuditInput): AmazonAuditReport {
  const missingInputs = getMissingInputs(input);
  const competitorRows = buildCompetitorAudit(input);
  const painpoints = buildReviewPainpoints(input);
  const keywordRows = buildKeywordMap(input);
  const listingRows = buildListingAudit(input);
  const imageRows = buildImageAplusBrief(input);
  const ppcRows = buildPpcCleanup(input.ppcSearchTerms);
  const inventoryRows = buildInventoryRisk(input);
  const complianceRows = buildComplianceScreening(input);
  const actionPlan = buildActionPlan(input, missingInputs, painpoints, ppcRows, inventoryRows, complianceRows, listingRows);

  return {
    summary: {
      asin: input.productInfo.asin || "未填写",
      productName: input.productInfo.productName || "未填写产品名",
      marketplace: input.productInfo.marketplace || "Amazon US",
      missingInputs,
      topFindings: [
        input.competitors.length >= 3
          ? `已导入 ${input.competitors.length} 个竞品，可用于初步横向比较。`
          : "竞品数量不足，建议补齐 3-5 个直接竞品。",
        realRows(painpoints, "painPoint").length > 0
          ? `Review 中识别到 ${realRows(painpoints, "painPoint").length} 类可转化为 Listing/图片的买家痛点。`
          : "Review 数据不足或未命中典型痛点，暂不能判断真实买家阻力。",
        realRows(ppcRows, "searchTerm").length > 0
          ? "PPC 搜索词已按浪费词、潜力词、高 ACOS 词和低 ACOS 词分层。"
          : "PPC 数据不足，建议补近 14-30 天 Search Term Report。",
        inventoryRows[0]?.riskLevel
          ? `库存风险等级：${String(inventoryRows[0].riskLevel)}。`
          : "库存数据不足，暂不输出补货判断。"
      ],
      boundary: "AI 只输出候选动作；Listing 提交、改价、预算调整、否词、采购和合规文件确认必须人工执行。"
    },
    competitor_audit: competitorRows,
    review_painpoints: painpoints,
    keyword_map: keywordRows,
    listing_audit: listingRows,
    image_aplus_brief: imageRows,
    ppc_cleanup: ppcRows,
    inventory_risk: inventoryRows,
    compliance_screening: complianceRows,
    action_plan: actionPlan
  };
}

function buildCompetitorAudit(input: AmazonAuditInput): AmazonReportRow[] {
  if (input.competitors.length === 0) {
    return [{
      competitorAsin: "缺少竞品",
      price: "未填写",
      rating: "未填写",
      reviewCount: "未填写",
      coreSellingPoint: "需要补 3-5 个直接竞品 ASIN",
      imageStructure: "资料缺失，不能判断主图/副图/A+ 结构",
      obviousWeakness: "先补竞品价格、评分、Review 数、图片结构和短板"
    }];
  }

  return input.competitors.map((item, index) => ({
    competitorAsin: item.asin || `竞品 ${index + 1}`,
    price: item.price || "未填写",
    rating: item.rating || "未填写",
    reviewCount: item.reviewCount || "未填写",
    coreSellingPoint: item.notes || "需要继续拆解卖点、图片结构和 Review 反馈",
    imageStructure: "主图、场景图、功能图、尺寸图、对比图、安装/使用图逐项拆解",
    obviousWeakness: item.notes ? "按备注继续验证差评集中点" : "信息不足，需要补竞品 Listing 与 Review 证据"
  }));
}

function buildReviewPainpoints(input: AmazonAuditInput): AmazonReportRow[] {
  if (input.reviews.length === 0) {
    return [{
      painPoint: "缺少 Review/Q&A",
      buyerQuote: "未导入买家原话",
      problemType: "资料缺失",
      improvement: "导入自己和竞品近 14-30 天 Review/Q&A 后重跑",
      sourceAsin: "未填写"
    }];
  }

  const buckets = [
    { key: "安装困难", match: /assemble|assembly|install|instruction|安装|组装|说明书|difficult/i, type: "说明书/结构", action: "增加安装步骤图，优化说明书和配件标识" },
    { key: "尺寸预期不符", match: /size|small|smaller|large|larger|fit|inch|cm|尺寸|大小|不合适/i, type: "预期管理", action: "增加尺寸图、适配范围和实物比例参照" },
    { key: "质量/耐用性问题", match: /broke|broken|quality|durable|sturdy|cheap|坏|断|质量|耐用|廉价/i, type: "产品质量", action: "让供应商复核结构、材料和质检标准，并在页面呈现真实材料证据" },
    { key: "包装损坏", match: /damaged|package|packaging|arrived|broken box|包装|破损|到货/i, type: "包装物流", action: "改包装保护材料，增加到货完整性展示和客服处理说明" },
    { key: "体验不符合预期", match: /not as expected|disappointed|misleading|return|失望|误导|退货|不符/i, type: "转化/预期", action: "调整图片表达和五点利益点，避免过度承诺" }
  ];

  const rows: AmazonReportRow[] = [];
  for (const bucket of buckets) {
    const matched = input.reviews.find((review) => bucket.match.test(review.text));
    if (matched) {
      rows.push({
        painPoint: bucket.key,
        buyerQuote: matched.text.slice(0, 180),
        problemType: bucket.type,
        improvement: bucket.action,
        sourceAsin: matched.sourceAsin || "未填写",
        date: matched.date || "未填写"
      });
    }
  }

  if (rows.length === 0) {
    return [{
      painPoint: "未命中典型痛点",
      buyerQuote: input.reviews[0]?.text?.slice(0, 180) || "无",
      problemType: "需人工复核",
      improvement: "按差评原文人工标注尺寸、安装、质量、包装、预期差异等类型",
      sourceAsin: input.reviews[0]?.sourceAsin || "未填写"
    }];
  }
  return rows;
}

function buildKeywordMap(input: AmazonAuditInput): AmazonReportRow[] {
  const name = input.productInfo.productName || "product";
  const category = input.productInfo.category || "category";
  return [
    { keywordType: "核心大词", example: name, placement: "标题前半段/广告精准", evidence: "来自产品名", action: "确认搜索量和相关性后放入标题前半段" },
    { keywordType: "长尾词", example: `${category} for home`, placement: "标题/五点/广告词组", evidence: "来自类目与使用人群", action: "覆盖具体需求，降低无效点击" },
    { keywordType: "场景词", example: "kitchen, office, patio, travel", placement: "图片/A+ 场景模块", evidence: "来自产品真实使用场景", action: "只选择真实适用场景，不虚构用途" },
    { keywordType: "功能词", example: "easy assembly, durable, compact", placement: "五点/副图", evidence: "来自 Listing 与 Review 痛点", action: "必须与产品事实一致" },
    { keywordType: "痛点词", example: "easy to install, correct size, protective package", placement: "五点/图片文案", evidence: "来自差评痛点", action: "将买家担忧转为证据型表达" },
    { keywordType: "后台词", example: "synonyms, spelling variants", placement: "Search Terms", evidence: "来自关键词扩展", action: "放同义词、拼写变体和非标题核心词" },
    { keywordType: "否定词候选", example: "不相关用途词/材质词/人群词", placement: "PPC 否词", evidence: "来自搜索词报告", action: "必须人工确认后再添加否定关键词" }
  ];
}

function buildListingAudit(input: AmazonAuditInput): AmazonReportRow[] {
  const title = input.listingCurrent.title || "";
  const bullets = input.listingCurrent.bullets || "";
  const description = input.listingCurrent.description || "";
  const aplus = input.listingCurrent.aplus || "";
  const allListing = `${title}\n${bullets}\n${description}\n${aplus}`;

  return [
    {
      checkItem: "标题是否覆盖核心词",
      hasIssue: title.length < 40,
      evidence: title || "标题未填写",
      impact: "SEO",
      suggestion: title ? "核对主词是否在标题前半段，并控制可读性" : "补充当前标题后再审计"
    },
    {
      checkItem: "五点是否讲清买家利益",
      hasIssue: bullets.split(/\n|;/).filter(Boolean).length < 5,
      evidence: bullets ? `${bullets.split(/\n|;/).filter(Boolean).length} 条五点` : "五点未填写",
      impact: "转化",
      suggestion: "五点应覆盖核心利益、尺寸、使用场景、材质/质量和包装/售后"
    },
    {
      checkItem: "是否只是堆功能",
      hasIssue: !/(benefit|easy|save|fit|适合|方便|减少|提升|解决|避免)/i.test(allListing),
      evidence: allListing.slice(0, 180) || "Listing 未填写",
      impact: "转化",
      suggestion: "把功能改成买家可感知利益，并补证据"
    },
    {
      checkItem: "是否存在夸张或高风险表达",
      hasIssue: /(best|guaranteed|cure|treat|100%|perfect|最|治愈|保证|永久)/i.test(allListing),
      evidence: allListing.match(/best|guaranteed|cure|treat|100%|perfect|最|治愈|保证|永久/i)?.[0] || "未命中明显风险词",
      impact: "合规",
      suggestion: "删除绝对化、医疗/功效暗示和无法证明的承诺"
    },
    {
      checkItem: "是否覆盖 Review 痛点",
      hasIssue: input.reviews.length > 0 && realRows(buildReviewPainpoints(input), "buyerQuote").length > 0,
      evidence: input.reviews[0]?.text?.slice(0, 160) || "缺少 Review",
      impact: "转化",
      suggestion: "把差评中的尺寸、安装、包装、耐用性问题转成副图和五点证据"
    },
    {
      checkItem: "是否有尺寸/适配说明",
      hasIssue: !/(size|dimension|fit|inch|cm|尺寸|适配|高度|宽度)/i.test(allListing),
      evidence: allListing.slice(0, 180) || "Listing 未填写",
      impact: "退货率",
      suggestion: "补尺寸图和适配范围说明"
    }
  ];
}

function buildImageAplusBrief(input: AmazonAuditInput): AmazonReportRow[] {
  const productName = input.productInfo.productName || "产品";
  return [
    { image: "主图", goal: "让买家看清产品主体", content: "白底主体+必要配件，主体占比合规", copyFocus: "主图不加夸张文案", evidence: "亚马逊主图规范" },
    { image: "副图 2", goal: "解释核心功能", content: "核心功能特写与材料细节", copyFocus: "最强卖点", evidence: "Listing 卖点" },
    { image: "副图 3", goal: "降低退货", content: "尺寸/适配范围/比例参照", copyFocus: "尺寸清晰", evidence: "Review 尺寸痛点" },
    { image: "副图 4", goal: "建立场景感", content: "真实使用场景", copyFocus: "谁在什么场景用", evidence: "类目与买家场景" },
    { image: "副图 5", goal: "做差异化", content: "与普通方案对比", copyFocus: "差异点必须可验证", evidence: "竞品短板" },
    { image: "副图 6", goal: "降低使用门槛", content: "安装/使用步骤", copyFocus: "简单易懂", evidence: "安装相关差评" },
    { image: "副图 7", goal: "建立信任", content: "包装、配件、材质、质检", copyFocus: "真实展示", evidence: "包装和质量痛点" },
    { image: "A+ 模块", goal: "统一卖点和品牌信任", content: `${productName} 的场景、材料、对比、FAQ`, copyFocus: "围绕 Review 痛点回答疑虑", evidence: "8 模块体检结论" }
  ];
}

function buildPpcCleanup(rows: AmazonPpcSearchTermInput[]): AmazonReportRow[] {
  if (rows.length === 0) {
    return [{
      searchTerm: "缺少 PPC 搜索词",
      impressions: 0,
      clicks: 0,
      spend: 0,
      orders: 0,
      sales: 0,
      acos: "未知",
      type: "资料缺失",
      suggestedAction: "导入近 14-30 天 Search Term Report 后重跑",
      requiresHumanConfirmation: true
    }];
  }

  return rows.map((row) => {
    const acos = normalizeAcos(row);
    let type = "低曝光潜力词";
    let action = "小预算观察，先确认相关性";
    if (row.clicks >= 10 && row.orders === 0 && row.spend >= 10) {
      type = "高花费无转化";
      action = "候选否定或降价观察，必须人工确认";
    } else if (row.orders > 0 && acos > 0.45) {
      type = "有转化但 ACOS 高";
      action = "检查 Listing 匹配、价格和出价，谨慎降价/降预算";
    } else if (row.orders > 0 && acos > 0 && acos <= 0.3) {
      type = "有转化且 ACOS 低";
      action = "候选加预算或单独建组";
    } else if (row.clicks >= 15 && row.orders === 0) {
      type = "高点击低转化";
      action = "检查价格、主图、标题相关性和 Review 阻力";
    }

    return {
      searchTerm: row.term || "未填写",
      impressions: row.impressions,
      clicks: row.clicks,
      spend: row.spend,
      orders: row.orders,
      sales: row.sales,
      acos: row.sales > 0 || row.acos ? `${Number((acos * 100).toFixed(1))}%` : "无销售额",
      type,
      suggestedAction: action,
      requiresHumanConfirmation: true
    };
  });
}

function buildInventoryRisk(input: AmazonAuditInput): AmazonReportRow[] {
  const inventory = input.inventory;
  if (!inventory.dailySales) {
    return [{
      riskItem: "库存数据不足",
      riskLevel: "未知",
      evidence: "未填写日均销量",
      suggestedAction: "补充可售库存、日均销量、在途、补货周期和采购成本",
      requiresHumanConfirmation: true
    }];
  }

  const total = inventory.available + inventory.inbound;
  const daysCover = total / inventory.dailySales;
  const cashTied = total * inventory.purchaseCost;
  const riskLevel = daysCover < inventory.leadTimeDays
    ? "P0 断货风险"
    : daysCover > 120
      ? "P1 滞销/现金占用"
      : "可控";
  return [{
    riskItem: "库存覆盖天数",
    riskLevel,
    evidence: `可售+在途 ${total}，日均销量 ${inventory.dailySales}，覆盖 ${daysCover.toFixed(1)} 天，补货周期 ${inventory.leadTimeDays} 天`,
    cashTied: Number(cashTied.toFixed(2)),
    suggestedAction: daysCover < inventory.leadTimeDays ? "人工复核采购、空运/海运和补货节奏" : "按周复盘销量、补货和现金占用",
    requiresHumanConfirmation: true
  }];
}

function buildComplianceScreening(input: AmazonAuditInput): AmazonReportRow[] {
  const text = `${input.productInfo.productName} ${input.productInfo.category} ${input.listingCurrent.title} ${input.listingCurrent.bullets} ${input.listingCurrent.description}`.toLowerCase();
  const rows = [
    { riskItem: "是否涉及儿童使用", exists: /kids|children|baby|child|toddler|儿童|婴儿|宝宝/i.test(text), requiredMaterial: "年龄段、CPC/CPSC、警示语", owner: "人工" },
    { riskItem: "是否有医疗/功效暗示", exists: /medical|cure|treat|pain|therapy|relief|治疗|治愈|功效|缓解/i.test(text), requiredMaterial: "改文案或补证据", owner: "人工" },
    { riskItem: "是否有认证声明", exists: /certified|certification|fda|ce|ul|认证/i.test(text), requiredMaterial: "证书文件和适用范围", owner: "人工" },
    { riskItem: "是否食品接触", exists: /food|kitchen|cup|bottle|plate|食品|餐具|杯|厨房/i.test(text), requiredMaterial: "材质、检测报告、警示说明", owner: "人工" },
    { riskItem: "是否涉及电池/电子", exists: /battery|electric|recharge|usb|电池|充电|电子/i.test(text), requiredMaterial: "电池、运输和安全认证", owner: "人工" },
    { riskItem: "图片是否可能误导", exists: true, requiredMaterial: "核对图片是否真实展示尺寸、材质、配件和使用场景", owner: "人工" }
  ];
  return rows.map((row) => ({ ...row, requiresHumanConfirmation: true }));
}

function buildActionPlan(
  input: AmazonAuditInput,
  missingInputs: string[],
  painpoints: AmazonReportRow[],
  ppcRows: AmazonReportRow[],
  inventoryRows: AmazonReportRow[],
  complianceRows: AmazonReportRow[],
  listingRows: AmazonReportRow[]
): AmazonReportRow[] {
  const actions: AmazonReportRow[] = [];
  for (const missing of missingInputs) {
    actions.push({
      priority: "P0",
      issue: `缺少资料：${missing}`,
      evidence: "输入资料不完整",
      recommendedAction: `补充 ${missing} 后重新运行体检`,
      owner: "运营",
      requiresHumanConfirmation: true,
      expectedImpact: "避免 AI 编造结论，提高建议可执行率",
      dueDate: "今天"
    });
  }

  for (const row of listingRows.filter((item) => item.hasIssue).slice(0, 3)) {
    actions.push({
      priority: row.impact === "合规" ? "P0" : "P1",
      issue: String(row.checkItem),
      evidence: String(row.evidence || row.impact),
      recommendedAction: String(row.suggestion),
      owner: "Listing 负责人",
      requiresHumanConfirmation: true,
      expectedImpact: String(row.impact),
      dueDate: "3 天内"
    });
  }

  for (const row of ppcRows.filter((item) => /高花费|ACOS 高/.test(String(item.type))).slice(0, 3)) {
    actions.push({
      priority: "P0",
      issue: `PPC 异常：${row.searchTerm}`,
      evidence: `${row.type}，花费 ${row.spend}，订单 ${row.orders}`,
      recommendedAction: String(row.suggestedAction),
      owner: "广告负责人",
      requiresHumanConfirmation: true,
      expectedImpact: "减少广告浪费或提升投放效率",
      dueDate: "今天"
    });
  }

  for (const row of inventoryRows.filter((item) => /^P0|^P1/.test(String(item.riskLevel)))) {
    actions.push({
      priority: String(row.riskLevel).startsWith("P0") ? "P0" : "P1",
      issue: String(row.riskLevel),
      evidence: String(row.evidence),
      recommendedAction: String(row.suggestedAction),
      owner: "供应链/运营",
      requiresHumanConfirmation: true,
      expectedImpact: "控制断货或现金占用",
      dueDate: "3 天内"
    });
  }

  for (const row of complianceRows.filter((item) => item.exists).slice(0, 3)) {
    actions.push({
      priority: "P0",
      issue: `合规初筛：${row.riskItem}`,
      evidence: String(row.requiredMaterial),
      recommendedAction: "人工确认材料、证书和页面表达",
      owner: "合规/运营",
      requiresHumanConfirmation: true,
      expectedImpact: "降低审核、下架和误导风险",
      dueDate: "上架/改稿前"
    });
  }

  const realPainpoints = realRows(painpoints, "buyerQuote");
  if (realPainpoints.length > 0) {
    actions.push({
      priority: "P1",
      issue: "Review 痛点未转化为图片和五点表达",
      evidence: String(realPainpoints[0].buyerQuote || realPainpoints[0].painPoint),
      recommendedAction: "把痛点转为尺寸图、安装图、包装图或五点利益表达",
      owner: "运营/设计",
      requiresHumanConfirmation: true,
      expectedImpact: "提升转化并降低退货",
      dueDate: "7 天内"
    });
  }

  if (actions.length === 0) {
    actions.push({
      priority: "P2",
      issue: `${input.productInfo.asin || "当前 ASIN"} 需要持续复盘`,
      evidence: "当前输入未触发 P0/P1 规则",
      recommendedAction: "保留本周数据，下周继续复盘关键词、广告和 Review 变化",
      owner: "运营",
      requiresHumanConfirmation: true,
      expectedImpact: "保持体检节奏",
      dueDate: "7 天内"
    });
  }

  return actions.slice(0, 14);
}

function getMissingInputs(input: AmazonAuditInput) {
  const missing: string[] = [];
  if (!input.productInfo.asin) missing.push("自己 ASIN");
  if (!input.productInfo.productName) missing.push("产品名称");
  if (input.competitors.length < 3) missing.push("3-5 个竞品 ASIN");
  if (!input.listingCurrent.title && !input.listingCurrent.bullets) missing.push("当前 Listing");
  if (input.reviews.length === 0) missing.push("Review/Q&A");
  if (input.ppcSearchTerms.length === 0) missing.push("近 14-30 天广告搜索词报告");
  if (!input.inventory.available && !input.inventory.dailySales) missing.push("库存/销量数据");
  return missing;
}

function normalizeReport(report: AmazonAuditReport, fallback: AmazonAuditReport): AmazonAuditReport {
  const normalized: AmazonAuditReport = {
    summary: report.summary || fallback.summary,
    competitor_audit: [],
    review_painpoints: [],
    keyword_map: [],
    listing_audit: [],
    image_aplus_brief: [],
    ppc_cleanup: [],
    inventory_risk: [],
    compliance_screening: [],
    action_plan: []
  };

  for (const key of MODULE_KEYS) {
    normalized[key] = Array.isArray(report[key]) && report[key].length > 0 ? report[key] : fallback[key];
  }

  normalized.summary = {
    asin: normalized.summary?.asin || fallback.summary.asin,
    productName: normalized.summary?.productName || fallback.summary.productName,
    marketplace: normalized.summary?.marketplace || fallback.summary.marketplace,
    missingInputs: Array.isArray(normalized.summary?.missingInputs) ? normalized.summary.missingInputs : fallback.summary.missingInputs,
    topFindings: Array.isArray(normalized.summary?.topFindings) ? normalized.summary.topFindings : fallback.summary.topFindings,
    boundary: normalized.summary?.boundary || fallback.summary.boundary
  };

  return normalized;
}

function normalizeAcos(row: AmazonPpcSearchTermInput) {
  if (typeof row.acos === "number" && Number.isFinite(row.acos) && row.acos > 0) {
    return row.acos > 1 ? row.acos / 100 : row.acos;
  }
  return row.sales > 0 ? row.spend / row.sales : 0;
}

function realRows(rows: AmazonReportRow[], field: string) {
  return rows.filter((row) => {
    const value = String(row[field] || "");
    return value && !value.includes("缺少") && !value.includes("未导入");
  });
}

function parseJson<T>(text: string | undefined, fallback: T): T {
  if (!text) return fallback;
  const fenced = text.trim().match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const candidate = fenced || text.trim();
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1)) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}
