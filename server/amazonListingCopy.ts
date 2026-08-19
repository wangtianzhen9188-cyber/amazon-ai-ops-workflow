import { emitEvent } from "./events";
import { classifyProviderError, createProviderClient, getProviderRuntime } from "./openaiService";
import type {
  AmazonKeywordPlacement,
  AmazonListingComplianceCheck,
  AmazonListingCopyDraft,
  AmazonListingCopyInput,
  AmazonListingCopyResult
} from "./types";

const TITLE_LIMIT = 75;
const BULLET_LIMIT = 220;
const DESCRIPTION_LIMIT = 1800;
const BACKEND_SEARCH_BYTES = 249;

const POLICY_NOTES = [
  "标题使用保守 75 字符上限，不放促销、主观最高级、外链、联系方式或重复堆词。",
  "五点和描述只基于已输入产品事实、材质、尺寸、包装和适用场景写作，不生成未经证明的功效承诺。",
  "后台 Search Terms 使用去重关键词，不放竞品品牌、ASIN、标点堆砌或已在标题中过度重复的词。",
  "商标、专利、认证、合规文件和类目限制必须人工确认；系统只能做初筛和阻断明显高风险表达。"
];

const STATIC_RISK_PATTERNS: Array<{ pattern: RegExp; label: string; issue: string }> = [
  { pattern: /\b(best|#1|number one|top rated|perfect|guaranteed|guarantee)\b/ig, label: "absolute-or-subjective-claim", issue: "绝对化/主观最高级表达" },
  { pattern: /\b(cure|treat|prevent|heal|therapy|pain relief|medical grade)\b/ig, label: "medical-claim", issue: "医疗或功效暗示" },
  { pattern: /\b(free shipping|discount|coupon|sale|limited time|lowest price|cheap)\b/ig, label: "promotion-price-claim", issue: "促销或价格导向表达" },
  { pattern: /\b(amazon|prime|seller|warranty|refund|return policy)\b/ig, label: "platform-or-policy-claim", issue: "平台、物流、质保或退换承诺" },
  { pattern: /(https?:\/\/|www\.|@[\w.-]+|\b[\w.-]+@[\w.-]+\.\w+\b)/ig, label: "external-contact", issue: "外链、邮箱或联系方式" },
  { pattern: /[!$?_^{}<>~|•★✓™®©]/g, label: "unsafe-symbol", issue: "标题/文案不建议使用的符号或权利标识" }
];

export async function runAmazonListingCopy(input: AmazonListingCopyInput): Promise<AmazonListingCopyResult> {
  const fallback = buildRuleListingCopy(input, "rules");
  const runtime = getProviderRuntime();
  if (runtime.mockMode) {
    return fallback;
  }

  try {
    const response = await createProviderClient(runtime.config).chat.completions.create({
      model: runtime.config.textModel,
      temperature: 0.15,
      messages: [{ role: "user", content: buildAmazonListingCopyPrompt(input) }]
    });
    const parsed = parseJson<Partial<AmazonListingCopyResult>>(response.choices[0]?.message?.content || "", {});
    return normalizeListingCopyResult(input, { ...fallback, ...parsed, mode: "api" });
  } catch (error) {
    const failure = classifyProviderError(error);
    emitEvent({ type: "log", phase: "provider", level: "warning", message: `${failure.message} Listing 文案已回退到本地规则。` });
    return fallback;
  }
}

export function buildAmazonListingCopyPrompt(input: AmazonListingCopyInput) {
  return [
    "你是 Amazon US Listing 合规文案编辑。根据输入生成可人工提交前复核的 Listing 草稿。",
    "输出必须是严格 JSON，不要 Markdown。字段必须包含 mode,summary,draft,keywordPlacements,complianceChecks,blockedTerms,humanReviewRequired,policyNotes。",
    "draft 必须包含 title,bullets,description,productDetails,backendSearchTerms,aplusBrief。",
    `硬约束：title 不超过 ${TITLE_LIMIT} 字符；bullets 恰好 5 条，每条不超过 ${BULLET_LIMIT} 字符；backendSearchTerms 不超过 ${BACKEND_SEARCH_BYTES} bytes。`,
    "严禁：绝对化最高级、医疗/治疗/功效承诺、外链邮箱电话、促销价格、Amazon/Prime/物流承诺、质保/退款承诺、竞品品牌、未经证明认证、侵权暗示、重复堆词。",
    "关键词埋入必须自然：主关键词优先标题和前 2 条五点；长尾词放五点/描述；同义词和变体放后台词；高风险词标记 unused。",
    "不能确认商标、专利、认证真实性时，不要写进最终文案，只在 complianceChecks 中提示人工确认。",
    "所有建议都必须基于输入事实；资料缺失时用保守表达，不要编造参数、认证、适配范围或售后承诺。",
    JSON.stringify(input, null, 2)
  ].join("\n");
}

export function buildRuleListingCopy(input: AmazonListingCopyInput, mode: "api" | "rules" = "rules"): AmazonListingCopyResult {
  const riskTerms = buildRiskTerms(input);
  const safeKeywords = buildKeywordCandidates(input).filter((term) => !isRiskTerm(term, riskTerms));
  const primary = safeKeywords[0] || sanitizeText(input.productType || input.productInfo.productName || "Product", riskTerms);
  const productType = sanitizeText(input.productType || input.productInfo.productName || "Product", riskTerms);
  const brand = sanitizeText(input.brandName, riskTerms);
  const material = sanitizeText(input.material, riskTerms);
  const dimensions = sanitizeText(input.dimensions, riskTerms);
  const useCase = sanitizeText(firstPhrase(input.useCases) || firstPhrase(input.targetAudience), riskTerms);
  const compatibility = sanitizeText(input.compatibility, riskTerms);
  const packageIncludes = sanitizeText(input.packageIncludes, riskTerms);
  const facts = sanitizeText(input.productFacts, riskTerms);

  const title = enforceTitle([
    brand,
    productType,
    primary !== productType ? primary : "",
    material,
    useCase ? `for ${useCase}` : "",
    dimensions
  ].filter(Boolean).join(" "), riskTerms);

  const bullets = [
    buildBullet("Product fit", [productType, dimensions, compatibility].filter(Boolean).join("; "), riskTerms),
    buildBullet("Material details", [material, facts].filter(Boolean).join("; "), riskTerms),
    buildBullet("Everyday use", [useCase, input.targetAudience].filter(Boolean).join("; "), riskTerms),
    buildBullet("Setup and care", ["Use only the included parts and follow the product instructions", packageIncludes].filter(Boolean).join("; "), riskTerms),
    buildBullet("Package contents", [packageIncludes || "Package contents should be confirmed before submission", "Check all measurements and compliance files before publishing"].join("; "), riskTerms)
  ];

  const description = clampText(sanitizeText([
    `${title} is written from verified product details for Amazon shoppers.`,
    facts ? `Key details: ${facts}.` : "",
    dimensions ? `Size information: ${dimensions}.` : "",
    compatibility ? `Fit and compatibility: ${compatibility}.` : "",
    "Review measurements, certification files, trademark permissions, and category requirements before submitting the final listing."
  ].filter(Boolean).join(" "), riskTerms), DESCRIPTION_LIMIT);

  const draft: AmazonListingCopyDraft = {
    title,
    bullets,
    description,
    productDetails: buildProductDetails(input, riskTerms),
    backendSearchTerms: buildBackendSearchTerms(safeKeywords, title),
    aplusBrief: [
      "Hero module: product name, main use case, and factual visual context.",
      "Detail module: material, dimensions, package contents, and setup notes.",
      "Comparison module: compare factual features only, without naming competitors.",
      "FAQ module: size, fit, care, package contents, and certification confirmation."
    ]
  };

  return normalizeListingCopyResult(input, {
    mode,
    summary: "已生成保守合规 Listing 草稿；提交前仍需人工确认商标、专利、认证、类目和实物参数。",
    draft,
    keywordPlacements: buildKeywordPlacements(input, draft, riskTerms),
    complianceChecks: [],
    blockedTerms: [],
    humanReviewRequired: true,
    policyNotes: POLICY_NOTES
  });
}

function normalizeListingCopyResult(input: AmazonListingCopyInput, result: Partial<AmazonListingCopyResult>): AmazonListingCopyResult {
  const riskTerms = buildRiskTerms(input);
  const fallback = result.draft || buildRuleListingCopy(input, result.mode || "rules").draft;
  const draft: AmazonListingCopyDraft = {
    title: enforceTitle(String(fallback.title || ""), riskTerms),
    bullets: normalizeBullets(fallback.bullets, riskTerms),
    description: clampText(sanitizeText(String(fallback.description || ""), riskTerms), DESCRIPTION_LIMIT),
    productDetails: normalizeProductDetails(fallback.productDetails, input, riskTerms),
    backendSearchTerms: normalizeBackendTerms(String(fallback.backendSearchTerms || ""), input, fallback.title || ""),
    aplusBrief: normalizeAplusBrief(fallback.aplusBrief, riskTerms)
  };
  const checks = buildComplianceChecks(input, draft, riskTerms);
  return {
    mode: result.mode === "api" ? "api" : "rules",
    summary: String(result.summary || "已生成 Listing 合规草稿。"),
    draft,
    keywordPlacements: buildKeywordPlacements(input, draft, riskTerms),
    complianceChecks: checks,
    blockedTerms: collectBlockedTerms(input, draft, riskTerms),
    humanReviewRequired: true,
    policyNotes: POLICY_NOTES
  };
}

function normalizeBullets(value: unknown, riskTerms: string[]) {
  const source = Array.isArray(value) ? value.map(String) : String(value || "").split(/\n+/);
  const bullets = source.map((item) => clampText(sanitizeText(item, riskTerms), BULLET_LIMIT)).filter(Boolean).slice(0, 5);
  while (bullets.length < 5) {
    bullets.push(buildBullet("Manual check", "Confirm product facts, measurements, IP permissions, and category compliance before publishing", riskTerms));
  }
  return bullets;
}

function normalizeProductDetails(value: unknown, input: AmazonListingCopyInput, riskTerms: string[]) {
  if (!Array.isArray(value) || value.length === 0) {
    return buildProductDetails(input, riskTerms);
  }
  return value.slice(0, 12).map((item) => {
    const row = item && typeof item === "object" ? item as Partial<{ field: string; value: string; evidence: string }> : {};
    return {
      field: sanitizeText(String(row.field || "Detail"), riskTerms),
      value: sanitizeText(String(row.value || "Needs confirmation"), riskTerms),
      evidence: sanitizeText(String(row.evidence || "User input"), riskTerms)
    };
  });
}

function normalizeAplusBrief(value: unknown, riskTerms: string[]) {
  const rows = Array.isArray(value) ? value.map(String) : String(value || "").split(/\n+/);
  return rows.map((item) => clampText(sanitizeText(item, riskTerms), 160)).filter(Boolean).slice(0, 8);
}

function buildProductDetails(input: AmazonListingCopyInput, riskTerms: string[]) {
  const rows = [
    ["Brand", input.brandName || "Confirm brand before publishing"],
    ["Product Type", input.productType || input.productInfo.productName],
    ["Material", input.material],
    ["Dimensions", input.dimensions],
    ["Color", input.color],
    ["Package Includes", input.packageIncludes],
    ["Compatibility", input.compatibility],
    ["Certifications", input.certifications || "Do not claim certifications unless documents are verified"]
  ];
  return rows
    .filter(([, value]) => String(value || "").trim())
    .map(([field, value]) => ({
      field,
      value: sanitizeText(String(value), riskTerms),
      evidence: "User-provided product detail"
    }));
}

function buildKeywordCandidates(input: AmazonListingCopyInput) {
  return uniqueTerms([
    ...input.primaryKeywords,
    ...input.secondaryKeywords,
    ...input.backendKeywords,
    input.productInfo.productName,
    input.productType
  ]);
}

function buildKeywordPlacements(input: AmazonListingCopyInput, draft: AmazonListingCopyDraft, riskTerms: string[]): AmazonKeywordPlacement[] {
  const title = draft.title.toLowerCase();
  const bullets = draft.bullets.join(" ").toLowerCase();
  const description = draft.description.toLowerCase();
  const backend = draft.backendSearchTerms.toLowerCase();
  return buildKeywordCandidates(input).slice(0, 30).map((raw) => {
    const keyword = sanitizeText(raw, []);
    const lower = keyword.toLowerCase();
    const highRisk = isRiskTerm(keyword, riskTerms);
    const placement: AmazonKeywordPlacement["placement"] = highRisk
      ? "unused"
      : title.includes(lower)
        ? "title"
        : bullets.includes(lower)
          ? "bullet"
          : description.includes(lower)
            ? "description"
            : backend.includes(lower)
              ? "backend"
              : "unused";
    return {
      keyword,
      placement,
      reason: highRisk ? "竞品品牌、禁止词或高风险表达，不写入 Listing" : placement === "unused" ? "未自然匹配到文案，可人工复核是否需要补充" : "已自然嵌入对应位置",
      risk: highRisk ? "high" : placement === "unused" ? "medium" : "low"
    };
  });
}

function buildComplianceChecks(input: AmazonListingCopyInput, draft: AmazonListingCopyDraft, riskTerms: string[]): AmazonListingComplianceCheck[] {
  const checks: AmazonListingComplianceCheck[] = [];
  const textByField = [
    ["title", draft.title],
    ["bullets", draft.bullets.join("\n")],
    ["description", draft.description],
    ["backendSearchTerms", draft.backendSearchTerms]
  ] as const;

  checks.push({
    severity: draft.title.length <= TITLE_LIMIT ? "pass" : "block",
    field: "title",
    issue: "标题长度",
    evidence: `${draft.title.length}/${TITLE_LIMIT} characters`,
    action: draft.title.length <= TITLE_LIMIT ? "可继续人工复核" : "缩短标题后再提交",
    requiresHumanConfirmation: true
  });

  checks.push({
    severity: Buffer.byteLength(draft.backendSearchTerms, "utf8") <= BACKEND_SEARCH_BYTES ? "pass" : "block",
    field: "backendSearchTerms",
    issue: "后台 Search Terms 长度",
    evidence: `${Buffer.byteLength(draft.backendSearchTerms, "utf8")}/${BACKEND_SEARCH_BYTES} bytes`,
    action: "保持去重、无竞品品牌、无标点堆砌",
    requiresHumanConfirmation: true
  });

  for (const [field, value] of textByField) {
    for (const item of detectRiskIssues(value, riskTerms)) {
      checks.push({
        severity: "block",
        field,
        issue: item.issue,
        evidence: item.evidence,
        action: "删除或改成可证明的事实表达",
        requiresHumanConfirmation: true
      });
    }
  }

  if (input.certifications.trim()) {
    checks.push({
      severity: "warning",
      field: "certifications",
      issue: "认证/合规声明需要文件证明",
      evidence: input.certifications,
      action: "提交前核对证书、适用标准、有效期和类目要求",
      requiresHumanConfirmation: true
    });
  }

  if (input.competitorBrands.length > 0) {
    checks.push({
      severity: "warning",
      field: "ip",
      issue: "竞品品牌已作为禁用词处理",
      evidence: input.competitorBrands.join(", "),
      action: "不要在标题、五点、描述、A+ 或后台词中使用竞品品牌，除非有明确授权和合规依据",
      requiresHumanConfirmation: true
    });
  }

  if (!checks.some((item) => item.severity === "block")) {
    checks.push({
      severity: "pass",
      field: "overall",
      issue: "未命中明显自动阻断项",
      evidence: "规则扫描通过",
      action: "仍需人工确认商标、专利、认证、图片真实性和类目限制",
      requiresHumanConfirmation: true
    });
  }

  return checks;
}

function collectBlockedTerms(input: AmazonListingCopyInput, draft: AmazonListingCopyDraft, riskTerms: string[]) {
  const text = `${draft.title}\n${draft.bullets.join("\n")}\n${draft.description}\n${draft.backendSearchTerms}`;
  const blocked = new Set<string>();
  for (const issue of detectRiskIssues(text, riskTerms)) {
    blocked.add(issue.evidence);
  }
  for (const term of [...input.forbiddenTerms, ...input.competitorBrands]) {
    if (term.trim()) blocked.add(term.trim());
  }
  return Array.from(blocked).slice(0, 40);
}

function detectRiskIssues(text: string, riskTerms: string[]) {
  const issues: Array<{ issue: string; evidence: string }> = [];
  for (const item of STATIC_RISK_PATTERNS) {
    const matches = text.match(item.pattern);
    if (matches?.length) {
      issues.push({ issue: item.issue, evidence: uniqueTerms(matches).slice(0, 3).join(", ") });
    }
  }
  for (const term of riskTerms) {
    if (term && new RegExp(`\\b${escapeRegExp(term)}\\b`, "i").test(text)) {
      issues.push({ issue: "竞品品牌、禁用词或未授权词", evidence: term });
    }
  }
  if (hasRepeatedTitleWord(text)) {
    issues.push({ issue: "标题/字段存在重复堆词", evidence: "same word repeated more than twice" });
  }
  return issues;
}

function sanitizeText(value: string, riskTerms: string[]) {
  let next = String(value || "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\u{1F300}-\u{1FAFF}]/gu, "")
    .trim();
  for (const item of STATIC_RISK_PATTERNS) {
    next = next.replace(item.pattern, " ");
  }
  for (const term of riskTerms) {
    if (!term) continue;
    next = next.replace(new RegExp(`\\b${escapeRegExp(term)}\\b`, "ig"), " ");
  }
  return next.replace(/\s{2,}/g, " ").replace(/\s+([,.;:])/g, "$1").trim();
}

function enforceTitle(value: string, riskTerms: string[]) {
  const cleaned = sanitizeText(value, riskTerms);
  if (cleaned.length <= TITLE_LIMIT) return cleaned;
  const words = cleaned.split(/\s+/);
  let output = "";
  for (const word of words) {
    const candidate = output ? `${output} ${word}` : word;
    if (candidate.length > TITLE_LIMIT) break;
    output = candidate;
  }
  return output || cleaned.slice(0, TITLE_LIMIT).trim();
}

function buildBullet(label: string, body: string, riskTerms: string[]) {
  const cleanLabel = sanitizeText(label, riskTerms);
  const cleanBody = sanitizeText(body, riskTerms);
  return clampText(`${cleanLabel}: ${cleanBody}`, BULLET_LIMIT);
}

function buildBackendSearchTerms(terms: string[], title: string) {
  const titleWords = new Set(tokenize(title));
  const words = uniqueTerms(terms.flatMap((term) => tokenize(term)))
    .filter((word) => word.length > 1 && !titleWords.has(word))
    .slice(0, 80);
  return fitBackendBytes(words.join(" "));
}

function normalizeBackendTerms(value: string, input: AmazonListingCopyInput, title: string) {
  const riskTerms = buildRiskTerms(input);
  const safe = uniqueTerms(tokenize(sanitizeText(value, riskTerms)).concat(buildKeywordCandidates(input).flatMap(tokenize)))
    .filter((term) => !isRiskTerm(term, riskTerms));
  const titleWords = new Set(tokenize(title));
  return fitBackendBytes(safe.filter((term) => !titleWords.has(term)).join(" "));
}

function fitBackendBytes(value: string) {
  const words = value.split(/\s+/).filter(Boolean);
  let output = "";
  for (const word of words) {
    const candidate = output ? `${output} ${word}` : word;
    if (Buffer.byteLength(candidate, "utf8") > BACKEND_SEARCH_BYTES) break;
    output = candidate;
  }
  return output;
}

function clampText(value: string, limit: number) {
  const clean = value.trim();
  if (clean.length <= limit) return clean;
  return clean.slice(0, limit - 1).trim();
}

function firstPhrase(value: string) {
  return String(value || "").split(/[,;，；\n]/).map((item) => item.trim()).find(Boolean) || "";
}

function uniqueTerms(values: string[]) {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const value of values) {
    const clean = String(value || "").trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key)) continue;
    seen.add(key);
    output.push(clean);
  }
  return output;
}

function tokenize(value: string) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function buildRiskTerms(input: AmazonListingCopyInput) {
  return uniqueTerms([
    ...input.forbiddenTerms,
    ...input.competitorBrands,
    "amazon",
    "prime"
  ].map((item) => sanitizeText(item, []))).filter(Boolean);
}

function isRiskTerm(value: string, riskTerms: string[]) {
  const lower = value.toLowerCase();
  if (riskTerms.some((term) => lower.includes(term.toLowerCase()))) return true;
  return STATIC_RISK_PATTERNS.some((item) => matchesPattern(item.pattern, value));
}

function hasRepeatedTitleWord(value: string) {
  const counts = new Map<string, number>();
  for (const word of tokenize(value)) {
    counts.set(word, (counts.get(word) || 0) + 1);
    if ((counts.get(word) || 0) > 2) return true;
  }
  return false;
}

function matchesPattern(pattern: RegExp, value: string) {
  return new RegExp(pattern.source, pattern.flags.replace(/g/g, "")).test(value);
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
