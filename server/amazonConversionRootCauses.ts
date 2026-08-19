import type {
  AmazonAsinDiagnostic,
  AmazonAsinDiagnosticsResult,
  AmazonConversionRootCauseItem,
  AmazonConversionRootCauseKind,
  AmazonConversionRootCauseResult,
  AmazonKeywordOpportunity,
  AmazonKeywordOpportunityResult,
  AmazonReviewInsightItem,
  AmazonReviewInsightsResult
} from "./types";
import { reviewThemeLabel } from "./amazonReviewInsights";

const AUTOMATION_BOUNDARY = "转化根因矩阵只生成诊断候选和人工任务；系统不自动修改 Listing、主图、价格、Coupon、预算、否词、库存或 Review，也不授予任何新的竞价自动资格。";
const REVIEW_EVIDENCE_MISSING = "缺少持久化 Review/Q&A 证据，转化根因仍需人工核对买家原话。";
const BLOCKED_ACTIONS = ["自动修改 Listing/图片", "自动调价或 Coupon", "自动改预算/否词", "自动采购或补货"];

export function buildAmazonConversionRootCauseMatrix(
  keywordResult: AmazonKeywordOpportunityResult,
  asinResult: AmazonAsinDiagnosticsResult,
  now = new Date(),
  reviewResult?: AmazonReviewInsightsResult
): AmazonConversionRootCauseResult {
  const diagnosticsByIdentity = new Map(asinResult.diagnostics.map((item) => [identityKey(item), item]));
  const diagnosticsByAsin = groupByAsin(asinResult.diagnostics);
  const coveredDiagnostics = new Set<AmazonAsinDiagnostic>();
  const items = keywordResult.items.map((keyword) => {
    const diagnostic = diagnosticsByIdentity.get(identityKey(keyword))
      || findUnambiguousSkuFallback(keyword, diagnosticsByAsin.get(asinKey(keyword)) || [])
      || null;
    if (diagnostic) coveredDiagnostics.add(diagnostic);
    return attachReviewEvidence(
      buildSearchTermRootCause(keyword, diagnostic, keywordResult.dataCompleteness),
      reviewResult
    );
  });

  for (const diagnostic of asinResult.diagnostics) {
    if (coveredDiagnostics.has(diagnostic)) continue;
    items.push(attachReviewEvidence(buildAsinRootCause(diagnostic), reviewResult));
  }

  items.sort(compareRootCauses);
  const counts = emptyCounts();
  items.forEach((item) => { counts[item.kind] += 1; });
  const hasKeywords = keywordResult.items.length > 0;
  const hasDiagnostics = asinResult.diagnostics.length > 0;
  const windowAlignment = !hasKeywords || !hasDiagnostics
    ? "missing" as const
    : keywordResult.dataWindow === asinResult.dataWindow
      ? "aligned" as const
      : "mixed" as const;
  const dataWindow = windowAlignment === "aligned"
    ? keywordResult.dataWindow
    : [hasKeywords ? `Search Term ${keywordResult.dataWindow}` : "", hasDiagnostics ? `ASIN ${asinResult.dataWindow}` : ""].filter(Boolean).join("；") || "无数据窗口";
  const dataCompleteness = items.length === 0
    ? "missing" as const
    : keywordResult.dataCompleteness === "complete"
      && asinResult.diagnostics.every((item) => item.dataCompleteness === "complete")
      && windowAlignment === "aligned"
      ? "complete" as const
      : "partial" as const;
  const unmatchedReviewItems = items.filter((item) => item.reviewEvidenceStatus === "no-match").length;
  const corroboratedItems = items.filter((item) => item.reviewEvidenceStatus === "corroborated").length;
  const missingEvidence = [
    ...(!hasKeywords ? ["缺少当前店铺最新批次的 Search Term 机会矩阵。"] : []),
    ...(!hasDiagnostics ? ["缺少当前窗口的 ASIN 转化诊断。"] : []),
    ...(windowAlignment === "mixed" ? ["Search Term 与 ASIN 诊断数据窗口不一致，禁止直接归因。"] : []),
    ...(!reviewResult || reviewResult.totalEvidence === 0 ? [REVIEW_EVIDENCE_MISSING] : []),
    ...(reviewResult && reviewResult.totalEvidence > 0 && unmatchedReviewItems > 0
      ? [`Review/Q&A 已采集，但 ${unmatchedReviewItems} 条候选没有同 ASIN/SKU 的买家证据。`]
      : [])
  ];

  return {
    storeId: keywordResult.storeId || asinResult.storeId,
    generatedAt: now.toISOString(),
    dataWindow,
    windowAlignment,
    dataCompleteness,
    summary: items.length === 0
      ? "当前没有可组合的 Search Term 与 ASIN 转化证据。"
      : `形成 ${items.length} 条转化根因候选：可用性阻断 ${counts["availability-blocker"]}，流量/点击 ${counts["traffic-relevance"] + counts["click-through-gap"]}，Listing 转化 ${counts["listing-conversion-gap"]}，利润压力 ${counts["profit-pressure"]}，可放量 ${counts["scale-ready"]}；Review 强证据 ${corroboratedItems} 条。`,
    counts,
    items,
    missingEvidence,
    automationBoundary: AUTOMATION_BOUNDARY
  };
}

export function emptyAmazonConversionRootCauseResult(
  storeId = "",
  generatedAt = new Date().toISOString()
): AmazonConversionRootCauseResult {
  return {
    storeId,
    generatedAt,
    dataWindow: "无数据窗口",
    windowAlignment: "missing",
    dataCompleteness: "missing",
    summary: "当前没有可组合的 Search Term 与 ASIN 转化证据。",
    counts: emptyCounts(),
    items: [],
    missingEvidence: ["缺少当前店铺最新批次的 Search Term 机会矩阵。", "缺少当前窗口的 ASIN 转化诊断。", REVIEW_EVIDENCE_MISSING],
    automationBoundary: AUTOMATION_BOUNDARY
  };
}

function buildSearchTermRootCause(
  keyword: AmazonKeywordOpportunity,
  diagnostic: AmazonAsinDiagnostic | null,
  keywordCompleteness: AmazonKeywordOpportunityResult["dataCompleteness"]
): AmazonConversionRootCauseItem {
  const kind = classifySearchTerm(keyword, diagnostic);
  const diagnosticEvidence = relevantSignals(diagnostic, kind).map((signal) => `${signal.issue}：${signal.evidence}`);
  const dataCompleteness = diagnostic?.dataCompleteness === "complete" && keywordCompleteness === "complete"
    ? "complete" as const
    : diagnostic || keywordCompleteness !== "missing"
      ? "partial" as const
      : "missing" as const;
  const evidence = unique([
    `Search Term：${keyword.evidence}`,
    ...diagnosticEvidence,
    ...(diagnostic?.missingData || []).slice(0, 2).map((item) => `缺失：${item}`),
    ...(kind === "listing-conversion-gap" ? [REVIEW_EVIDENCE_MISSING] : [])
  ]);
  return {
    storeId: keyword.storeId,
    asin: keyword.asin,
    sku: keyword.sku,
    source: "search-term",
    searchTerm: keyword.searchTerm,
    keywordKind: keyword.kind,
    kind,
    funnelStage: stageFor(kind),
    priority: rootCausePriority(kind, keyword.priority, diagnostic),
    confidence: confidenceFor(kind, keyword.confidence, diagnostic, dataCompleteness),
    dataCompleteness,
    reviewEvidenceStatus: "not-collected",
    reviewEvidence: emptyReviewEvidence(),
    issue: issueFor(kind, keyword.searchTerm),
    evidence,
    recommendedActions: actionsFor(kind),
    blockedActions: BLOCKED_ACTIONS,
    metrics: {
      ctr: keyword.ctr,
      adConversionRate: keyword.conversionRate,
      listingConversionRate: diagnostic?.listingConversionRate ?? null,
      acos: keyword.acos,
      tacos: diagnostic?.tacos ?? null,
      spend: keyword.spend,
      sales: keyword.sales,
      sessions: diagnostic?.sessions || 0,
      inventoryCoverageDays: diagnostic?.inventoryCoverageDays ?? null
    },
    requiresHumanConfirmation: true,
    autoApplyAllowed: false
  };
}

function buildAsinRootCause(diagnostic: AmazonAsinDiagnostic): AmazonConversionRootCauseItem {
  const kind = classifyDiagnostic(diagnostic);
  const signals = relevantSignals(diagnostic, kind);
  const evidence = unique([
    ...signals.map((signal) => `${signal.issue}：${signal.evidence}`),
    ...diagnostic.missingData.slice(0, 3).map((item) => `缺失：${item}`),
    ...(kind === "listing-conversion-gap" ? [REVIEW_EVIDENCE_MISSING] : [])
  ]);
  return {
    storeId: diagnostic.storeId,
    asin: diagnostic.asin,
    sku: diagnostic.sku,
    source: "asin-diagnostic",
    searchTerm: null,
    keywordKind: null,
    kind,
    funnelStage: stageFor(kind),
    priority: signals[0]?.priority || (kind === "data-gap" ? "P1" : "P2"),
    confidence: kind === "listing-conversion-gap"
      ? diagnostic.dataCompleteness === "complete" ? "medium" : "low"
      : diagnostic.dataCompleteness === "complete" && signals.length > 0 ? "high" : diagnostic.dataCompleteness === "missing" ? "low" : "medium",
    dataCompleteness: diagnostic.dataCompleteness,
    reviewEvidenceStatus: "not-collected",
    reviewEvidence: emptyReviewEvidence(),
    issue: issueFor(kind, null),
    evidence: evidence.length > 0 ? evidence : ["当前窗口未触发转化根因阈值，继续观察。"],
    recommendedActions: actionsFor(kind),
    blockedActions: BLOCKED_ACTIONS,
    metrics: {
      ctr: diagnostic.ctr,
      adConversionRate: diagnostic.adConversionRate,
      listingConversionRate: diagnostic.listingConversionRate,
      acos: diagnostic.acos,
      tacos: diagnostic.tacos,
      spend: diagnostic.adSpend,
      sales: diagnostic.totalSales,
      sessions: diagnostic.sessions,
      inventoryCoverageDays: diagnostic.inventoryCoverageDays
    },
    requiresHumanConfirmation: true,
    autoApplyAllowed: false
  };
}

function attachReviewEvidence(
  item: AmazonConversionRootCauseItem,
  result?: AmazonReviewInsightsResult
): AmazonConversionRootCauseItem {
  if (!result || result.totalEvidence === 0) return item;
  const matches = findReviewMatches(item, result.items);
  if (matches.length === 0) {
    return {
      ...item,
      reviewEvidenceStatus: "no-match",
      reviewEvidence: {
        ...emptyReviewEvidence(),
        status: "no-match",
        dataWindow: result.dataWindow,
        summary: "已采集 Review/Q&A，但没有同 ASIN/SKU 的可追溯证据。"
      }
    };
  }

  const strongest = matches.slice().sort(compareReviewEvidence)[0];
  const corroborated = strongest.confidence === "high" && strongest.negativeCount >= 3;
  const status = corroborated ? "corroborated" as const : "available" as const;
  const quotes = strongest.quotes.slice(0, 3);
  const reviewEvidence = {
    status,
    dataWindow: result.dataWindow,
    theme: strongest.theme,
    evidenceCount: strongest.evidenceCount,
    negativeCount: strongest.negativeCount,
    confidence: strongest.confidence,
    summary: strongest.summary,
    quotes
  };
  const reviewLines = [
    `Review/Q&A ${reviewThemeLabel(strongest.theme)}：${strongest.summary}`,
    ...quotes.map((quote) => `买家原话[${quote.evidenceId}]：${quote.quote}`)
  ];
  const reviewAction = `围绕“${reviewThemeLabel(strongest.theme)}”核对 Listing 与图片是否回应买家原话，人工确认后再改版。`;
  return {
    ...item,
    confidence: item.kind === "listing-conversion-gap" && corroborated && item.dataCompleteness === "complete"
      ? "high"
      : item.confidence,
    reviewEvidenceStatus: status,
    reviewEvidence,
    evidence: unique([...item.evidence.filter((line) => line !== REVIEW_EVIDENCE_MISSING), ...reviewLines]),
    recommendedActions: item.kind === "listing-conversion-gap"
      ? unique([reviewAction, ...item.recommendedActions])
      : item.recommendedActions
  };
}

function findReviewMatches(item: AmazonConversionRootCauseItem, reviews: AmazonReviewInsightItem[]) {
  const sameAsin = reviews.filter((review) => normalizeIdentity(review.storeId) === normalizeIdentity(item.storeId)
    && normalizeIdentity(review.asin) === normalizeIdentity(item.asin));
  const exact = sameAsin.filter((review) => normalizeIdentity(review.sku) === normalizeIdentity(item.sku));
  if (exact.length > 0) return exact;
  if (item.sku.trim() && sameAsin.every((review) => review.sku.trim())) return [];
  const fallback = sameAsin.filter((review) => !item.sku.trim() || !review.sku.trim());
  const identities = new Set(fallback.map((review) => normalizeIdentity(review.sku)));
  return identities.size === 1 ? fallback : [];
}

function compareReviewEvidence(a: AmazonReviewInsightItem, b: AmazonReviewInsightItem) {
  const confidence = { high: 0, medium: 1, low: 2 };
  return confidence[a.confidence] - confidence[b.confidence]
    || b.negativeCount - a.negativeCount
    || b.evidenceCount - a.evidenceCount
    || a.theme.localeCompare(b.theme);
}

function emptyReviewEvidence(): AmazonConversionRootCauseItem["reviewEvidence"] {
  return {
    status: "not-collected",
    dataWindow: "无 Review/Q&A 数据",
    theme: null,
    evidenceCount: 0,
    negativeCount: 0,
    confidence: "low",
    summary: REVIEW_EVIDENCE_MISSING,
    quotes: []
  };
}

function classifySearchTerm(keyword: AmazonKeywordOpportunity, diagnostic: AmazonAsinDiagnostic | null): AmazonConversionRootCauseKind {
  if (hasSignal(diagnostic, "ASIN_LISTING_INACTIVE", "ASIN_INVENTORY_P0", "ASIN_BUY_BOX_LOST")) return "availability-blocker";
  if (keyword.kind === "waste" || keyword.kind === "low-relevance") return "traffic-relevance";
  if (keyword.kind === "conversion-gap") return "listing-conversion-gap";
  if (keyword.kind === "high-acos") {
    return hasSignal(diagnostic, "LISTING_ZERO_CONVERSION", "LISTING_CVR_BELOW_TARGET", "ASIN_AD_CVR_BELOW_TARGET")
      ? "listing-conversion-gap"
      : "profit-pressure";
  }
  if (keyword.kind === "harvest") return diagnostic?.dataCompleteness === "complete" ? "scale-ready" : "data-gap";
  if (hasSignal(diagnostic, "ASIN_CTR_BELOW_TARGET")) return "click-through-gap";
  if (hasSignal(diagnostic, "LISTING_ZERO_CONVERSION", "LISTING_CVR_BELOW_TARGET", "ASIN_AD_CVR_BELOW_TARGET")) return "listing-conversion-gap";
  if (hasSignal(diagnostic, "ASIN_ACOS_ABOVE_TARGET", "ASIN_TACOS_ABOVE_LIMIT", "ASIN_PRODUCT_COST_ABOVE_LIMIT", "ASIN_TOTAL_COST_ABOVE_LIMIT")) return "profit-pressure";
  if (!diagnostic || diagnostic.dataCompleteness === "missing" || hasSignal(diagnostic, "ASIN_DATA_WINDOW_MISMATCH", "ASIN_DATA_INCOMPLETE")) return "data-gap";
  return "observe";
}

function classifyDiagnostic(diagnostic: AmazonAsinDiagnostic): AmazonConversionRootCauseKind {
  if (hasSignal(diagnostic, "ASIN_LISTING_INACTIVE", "ASIN_INVENTORY_P0", "ASIN_BUY_BOX_LOST")) return "availability-blocker";
  if (hasSignal(diagnostic, "ASIN_CTR_BELOW_TARGET")) return "click-through-gap";
  if (hasSignal(diagnostic, "LISTING_ZERO_CONVERSION", "LISTING_CVR_BELOW_TARGET", "ASIN_AD_CVR_BELOW_TARGET")) return "listing-conversion-gap";
  if (hasSignal(diagnostic, "ASIN_ACOS_ABOVE_TARGET", "ASIN_TACOS_ABOVE_LIMIT", "ASIN_PRODUCT_COST_ABOVE_LIMIT", "ASIN_TOTAL_COST_ABOVE_LIMIT")) return "profit-pressure";
  if (diagnostic.dataCompleteness !== "complete" || hasSignal(diagnostic, "ASIN_DATA_WINDOW_MISMATCH", "ASIN_DATA_INCOMPLETE")) return "data-gap";
  return "observe";
}

function relevantSignals(diagnostic: AmazonAsinDiagnostic | null, kind: AmazonConversionRootCauseKind) {
  if (!diagnostic) return [];
  const categories: Record<AmazonConversionRootCauseKind, Set<string>> = {
    "data-gap": new Set(["data"]),
    "availability-blocker": new Set(["listing", "buy-box", "inventory"]),
    "traffic-relevance": new Set(["traffic", "ads"]),
    "click-through-gap": new Set(["traffic", "listing"]),
    "listing-conversion-gap": new Set(["conversion", "listing", "buy-box"]),
    "profit-pressure": new Set(["cost", "ads"]),
    "scale-ready": new Set(),
    observe: new Set()
  };
  const selected = diagnostic.signals.filter((signal) => categories[kind].has(signal.category));
  return (selected.length > 0 ? selected : diagnostic.signals).slice(0, 3);
}

function hasSignal(diagnostic: AmazonAsinDiagnostic | null, ...codes: string[]) {
  return Boolean(diagnostic?.signals.some((signal) => codes.includes(signal.code)));
}

function confidenceFor(
  kind: AmazonConversionRootCauseKind,
  keywordConfidence: AmazonKeywordOpportunity["confidence"],
  diagnostic: AmazonAsinDiagnostic | null,
  completeness: AmazonConversionRootCauseItem["dataCompleteness"]
): AmazonConversionRootCauseItem["confidence"] {
  if (!diagnostic || completeness === "missing") return "low";
  if (kind === "listing-conversion-gap") return completeness === "complete" && keywordConfidence !== "low" ? "medium" : "low";
  if (completeness === "complete" && keywordConfidence === "high") return "high";
  return completeness === "partial" && keywordConfidence === "low" ? "low" : "medium";
}

function rootCausePriority(
  kind: AmazonConversionRootCauseKind,
  keywordPriority: AmazonKeywordOpportunity["priority"],
  diagnostic: AmazonAsinDiagnostic | null
): AmazonConversionRootCauseItem["priority"] {
  if (kind === "availability-blocker") return diagnostic?.signals.find((signal) => ["listing", "buy-box", "inventory"].includes(signal.category))?.priority || "P0";
  if (kind === "scale-ready" || kind === "observe") return "P2";
  return keywordPriority;
}

function issueFor(kind: AmazonConversionRootCauseKind, searchTerm: string | null) {
  const subject = searchTerm ? `搜索词“${searchTerm}”` : "ASIN";
  return ({
    "data-gap": `${subject}证据链不完整`,
    "availability-blocker": `${subject}受 Listing/Buy Box/库存阻断`,
    "traffic-relevance": `${subject}流量相关性不足`,
    "click-through-gap": `${subject}点击率承接不足`,
    "listing-conversion-gap": `${subject}点击后转化承接不足`,
    "profit-pressure": `${subject}存在广告或利润压力`,
    "scale-ready": `${subject}达到人工放量候选条件`,
    observe: `${subject}继续积累证据`
  } as const)[kind];
}

function actionsFor(kind: AmazonConversionRootCauseKind) {
  const actions: Record<AmazonConversionRootCauseKind, string[]> = {
    "data-gap": ["补齐同一店铺、同一窗口的 Search Term、Business Reports、Listing、库存和成本。", "导入 Review/Q&A 买家原话后再确认转化根因。"],
    "availability-blocker": ["先恢复 Listing 可售、Buy Box 和库存健康，再评估广告动作。", "人工检查价格、配送、抑制、跟卖和补货节奏。"],
    "traffic-relevance": ["核对搜索意图、匹配方式和产品相关性，形成否词或分组候选。", "检查主图首屏是否准确表达产品与使用场景。"],
    "click-through-gap": ["优先优化主图、价格展示和关键词相关性。", "保持预算不变，观察新素材前后 CTR 的完整日变化。"],
    "listing-conversion-gap": ["按价格/Coupon、主图、尺寸、标题五点、A+、Review 痛点顺序排查。", "把搜索词意图映射到 Listing 与图片 Brief，人工审核后改版。"],
    "profit-pressure": ["核对到岸成本、Amazon/FBA 费用、ACOS/TACOS 与归因窗口。", "竞价只生成受守卫约束的降价候选，预算和价格保持人工确认。"],
    "scale-ready": ["人工核对库存、Buy Box、利润和搜索意图后，候选拆精准匹配。", "需要调竞价时仍必须重新通过连续天数、安全 CPC 和 10% 上限守卫。"],
    observe: ["继续积累完整日点击、订单、销售额与 Review 证据。", "未达到阈值前不调整预算、否词或 Listing。"]
  };
  return actions[kind];
}

function stageFor(kind: AmazonConversionRootCauseKind): AmazonConversionRootCauseItem["funnelStage"] {
  return ({
    "data-gap": "data",
    "availability-blocker": "availability",
    "traffic-relevance": "traffic",
    "click-through-gap": "click",
    "listing-conversion-gap": "conversion",
    "profit-pressure": "profit",
    "scale-ready": "scale",
    observe: "observe"
  } as const)[kind];
}

function groupByAsin(diagnostics: AmazonAsinDiagnostic[]) {
  const grouped = new Map<string, AmazonAsinDiagnostic[]>();
  for (const diagnostic of diagnostics) {
    const key = asinKey(diagnostic);
    grouped.set(key, [...(grouped.get(key) || []), diagnostic]);
  }
  return grouped;
}

function findUnambiguousSkuFallback(
  keyword: Pick<AmazonKeywordOpportunity, "storeId" | "asin" | "sku">,
  diagnostics: AmazonAsinDiagnostic[]
) {
  const candidates = diagnostics.filter((diagnostic) => !keyword.sku.trim() || !diagnostic.sku.trim());
  return candidates.length === 1 ? candidates[0] : null;
}

function identityKey(item: { storeId: string; asin: string; sku: string }) {
  return `${normalizeIdentity(item.storeId)}:${normalizeIdentity(item.asin)}:${normalizeIdentity(item.sku)}`;
}

function asinKey(item: { storeId: string; asin: string }) {
  return `${normalizeIdentity(item.storeId)}:${normalizeIdentity(item.asin)}`;
}

function normalizeIdentity(value: string) {
  return value.trim().toUpperCase();
}

function compareRootCauses(a: AmazonConversionRootCauseItem, b: AmazonConversionRootCauseItem) {
  const priority = { P0: 0, P1: 1, P2: 2 };
  const kind: Record<AmazonConversionRootCauseKind, number> = {
    "availability-blocker": 0,
    "data-gap": 1,
    "profit-pressure": 2,
    "listing-conversion-gap": 3,
    "traffic-relevance": 4,
    "click-through-gap": 5,
    "scale-ready": 6,
    observe: 7
  };
  return priority[a.priority] - priority[b.priority]
    || kind[a.kind] - kind[b.kind]
    || b.metrics.spend - a.metrics.spend
    || (a.searchTerm || a.asin).localeCompare(b.searchTerm || b.asin);
}

function emptyCounts(): Record<AmazonConversionRootCauseKind, number> {
  return {
    "data-gap": 0,
    "availability-blocker": 0,
    "traffic-relevance": 0,
    "click-through-gap": 0,
    "listing-conversion-gap": 0,
    "profit-pressure": 0,
    "scale-ready": 0,
    observe: 0
  };
}

function unique(items: string[]) {
  return [...new Set(items.filter(Boolean))];
}
