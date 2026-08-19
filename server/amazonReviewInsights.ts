import { createHash, randomUUID } from "node:crypto";
import { db } from "./db";
import { addDays, toTimeZoneDateOnly } from "./dateUtils";
import type {
  AmazonCollectionSource,
  AmazonReviewEvidenceKind,
  AmazonReviewImportResult,
  AmazonReviewInsightItem,
  AmazonReviewInsightsResult,
  AmazonReviewSnapshot,
  AmazonReviewTheme
} from "./types";

const AUTOMATION_BOUNDARY = "Review/Q&A 证据只生成痛点主题、买家原话和人工优化任务；系统不自动修改 Listing、图片、价格、Coupon、预算、否词、库存或 Review。";

const themeTerms: Array<[AmazonReviewTheme, string[]]> = [
  ["quality-durability", ["break", "broken", "crack", "durable", "quality", "sturdy", "flimsy", "defect", "rust", "damage", "坏", "破", "裂", "质量", "耐用", "结实", "松动", "瑕疵", "生锈"]],
  ["fit-size", ["size", "small", "large", "short", "tall", "wide", "narrow", "fit", "dimension", "尺寸", "太小", "太大", "太短", "太高", "太宽", "太窄", "不合适"]],
  ["assembly", ["assemble", "assembly", "install", "instruction", "screw", "bolt", "tool", "安装", "组装", "说明书", "螺丝", "孔位", "工具"]],
  ["comfort-usability", ["comfort", "uncomfortable", "easy to use", "difficult", "slip", "wobble", "舒适", "不舒服", "好用", "难用", "打滑", "摇晃"]],
  ["appearance", ["color", "finish", "look", "appearance", "paint", "颜色", "色差", "外观", "漆面", "做工"]],
  ["shipping-packaging", ["shipping", "delivery", "package", "packaging", "box", "missing part", "物流", "配送", "包装", "箱子", "少件", "缺件"]],
  ["value-price", ["price", "expensive", "cheap", "value", "worth", "价格", "贵", "便宜", "性价比", "不值"]],
  ["expectation-gap", ["not as described", "different", "misleading", "expected", "photo", "picture", "与描述不符", "不一样", "误导", "预期", "图片", "货不对板"]]
];

db.exec(`
  CREATE TABLE IF NOT EXISTS amazon_review_snapshots (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    store_id TEXT NOT NULL,
    marketplace TEXT NOT NULL,
    asin TEXT NOT NULL,
    sku TEXT NOT NULL,
    evidence_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    rating REAL,
    title TEXT NOT NULL,
    text TEXT NOT NULL,
    evidence_date TEXT NOT NULL,
    verified_purchase INTEGER,
    raw_json TEXT NOT NULL,
    source TEXT NOT NULL,
    collected_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_review_snapshots_store_asin_date
  ON amazon_review_snapshots(store_id, asin, evidence_date, collected_at);

  CREATE INDEX IF NOT EXISTS idx_review_snapshots_identity
  ON amazon_review_snapshots(store_id, evidence_id, kind, collected_at);
`);

type ReviewParseContext = {
  runId: string;
  storeId: string;
  marketplace: string;
  source: AmazonCollectionSource;
  collectedAt: string;
};

type ReviewBuildOptions = {
  storeId: string;
  marketplace?: string;
  windowDays?: unknown;
  timeZone?: string;
  now?: Date;
};

export function parseAmazonReviewCsv(value: string | undefined, context: ReviewParseContext) {
  return parseAmazonReviewSnapshots(parseDelimited(value), context);
}

export function parseAmazonReviewSnapshots(
  rows: Array<Record<string, string>>,
  context: ReviewParseContext
): AmazonReviewSnapshot[] {
  return rows.flatMap((row) => {
    const asin = pick(row, "ASIN", "Child ASIN", "商品 ASIN", "商品ASIN").trim().toUpperCase();
    if (!asin) return [];
    const sku = pick(row, "SKU", "Seller SKU", "商品 SKU", "商品SKU").trim();
    const title = normalizeText(pick(row, "Review Title", "Title", "标题", "评论标题"));
    const date = normalizeDateOnly(pick(row, "Review Date", "Date", "Submission Date", "日期", "评论日期", "提问日期"));
    const rating = normalizeRating(pick(row, "Rating", "Stars", "Star Rating", "星级", "评分"));
    const verifiedPurchase = normalizeBoolean(pick(row, "Verified Purchase", "Verified", "已验证购买", "验证购买"));
    const explicitId = pick(row, "Review ID", "Question ID", "Answer ID", "Evidence ID", "评论 ID", "评论ID", "问题 ID", "问题ID").trim();
    const reviewText = normalizeText(pick(row, "Review Body", "Review Text", "Review", "Body", "Content", "评论内容", "评论正文"));
    const questionText = normalizeText(pick(row, "Question", "Question Text", "问题", "提问内容"));
    const answerText = normalizeText(pick(row, "Answer", "Answer Text", "回答", "回答内容"));
    const genericText = normalizeText(pick(row, "Text", "Evidence", "原文"));
    const explicitKind = normalizeKind(pick(row, "Type", "Kind", "Evidence Type", "类型", "证据类型"));
    const candidates: Array<{ kind: AmazonReviewEvidenceKind; text: string }> = [];
    if (reviewText) candidates.push({ kind: "review", text: reviewText });
    if (questionText) candidates.push({ kind: "qa-question", text: questionText });
    if (answerText) candidates.push({ kind: "qa-answer", text: answerText });
    if (genericText && candidates.length === 0) candidates.push({ kind: explicitKind, text: genericText });

    return candidates.map(({ kind, text }) => ({
      id: randomUUID(),
      runId: context.runId,
      storeId: context.storeId,
      marketplace: context.marketplace,
      asin,
      sku,
      evidenceId: explicitId || evidenceFingerprint(asin, sku, kind, date, text),
      kind,
      rating: kind === "review" ? rating : null,
      title,
      text,
      date,
      verifiedPurchase: kind === "review" ? verifiedPurchase : null,
      rawJson: JSON.stringify(row),
      source: context.source,
      collectedAt: context.collectedAt
    }));
  });
}

export function insertAmazonReviewSnapshots(items: AmazonReviewSnapshot[]) {
  const insert = db.prepare(`
    INSERT INTO amazon_review_snapshots (
      id, run_id, store_id, marketplace, asin, sku, evidence_id, kind, rating,
      title, text, evidence_date, verified_purchase, raw_json, source, collected_at
    ) VALUES (
      @id, @runId, @storeId, @marketplace, @asin, @sku, @evidenceId, @kind, @rating,
      @title, @text, @date, @verifiedPurchase, @rawJson, @source, @collectedAt
    )
  `);
  db.transaction((rows: AmazonReviewSnapshot[]) => rows.forEach((row) => insert.run({
    ...row,
    verifiedPurchase: row.verifiedPurchase === null ? null : row.verifiedPurchase ? 1 : 0
  })))(items);
}

export function listAmazonReviewSnapshots(storeId: string): AmazonReviewSnapshot[] {
  if (!storeId) return [];
  const rows = db.prepare(`
    SELECT * FROM amazon_review_snapshots
    WHERE store_id = ?
    ORDER BY collected_at DESC, rowid DESC
    LIMIT 20000
  `).all(storeId) as Array<Record<string, unknown>>;
  return rows.map(mapReviewSnapshot);
}

export function getAmazonReviewInsights(options: ReviewBuildOptions): AmazonReviewInsightsResult {
  return buildAmazonReviewInsights(listAmazonReviewSnapshots(options.storeId), options);
}

export function buildAmazonReviewInsights(
  rows: AmazonReviewSnapshot[],
  options: ReviewBuildOptions
): AmazonReviewInsightsResult {
  const now = options.now || new Date();
  const windowDays = normalizeReviewWindowDays(options.windowDays);
  const timeZone = options.timeZone || "America/Los_Angeles";
  const windowEndDate = toTimeZoneDateOnly(now, timeZone);
  const windowStartDate = addDays(windowEndDate, 1 - windowDays);
  const scoped = rows.filter((row) => row.storeId === options.storeId);
  const deduped = latestEvidence(scoped);
  const selected = deduped.filter((row) => !row.date || row.date >= windowStartDate && row.date <= windowEndDate);
  if (selected.length === 0) {
    return emptyAmazonReviewInsightsResult(options.storeId, options.marketplace || "Amazon US", windowDays, now.toISOString(), `${windowStartDate} - ${windowEndDate}`);
  }

  const groups = new Map<string, { theme: AmazonReviewTheme; rows: AmazonReviewSnapshot[] }>();
  for (const row of selected) {
    const theme = detectReviewTheme(row.text, row.title);
    const key = `${identity(row.storeId)}:${identity(row.asin)}:${identity(row.sku)}:${theme}`;
    const group = groups.get(key) || { theme, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  const items = [...groups.values()].map(buildReviewInsightItem).sort(compareReviewInsights);
  const counts = emptyThemeCounts();
  items.forEach((item) => { counts[item.theme] += 1; });
  const undatedEvidence = selected.filter((row) => !row.date).length;
  const sources = [...new Set(selected.map((row) => row.source))];
  const asins = new Set(selected.map((row) => row.asin));
  const highPainPoints = items.filter((item) => item.negativeCount >= 2).length;

  return {
    storeId: options.storeId,
    marketplace: options.marketplace || selected[0]?.marketplace || "Amazon US",
    runId: selected.reduce((latest, row) => row.collectedAt > latest.collectedAt ? row : latest).runId || null,
    generatedAt: now.toISOString(),
    windowDays,
    dataWindow: `${windowStartDate} - ${windowEndDate}`,
    source: sources.length === 1 ? sources[0] : "mixed",
    dataCompleteness: undatedEvidence > 0 ? "partial" : "complete",
    totalEvidence: selected.length,
    undatedEvidence,
    asinCount: asins.size,
    summary: `Review/Q&A 分析 ${selected.length} 条去重证据，覆盖 ${asins.size} 个 ASIN，形成 ${items.length} 个主题，其中 ${highPainPoints} 个重复负面痛点。`,
    counts,
    items,
    missingEvidence: undatedEvidence > 0 ? [`${undatedEvidence} 条证据缺少日期，只能作为低置信度历史参考。`] : [],
    automationBoundary: AUTOMATION_BOUNDARY
  };
}

export function emptyAmazonReviewInsightsResult(
  storeId = "",
  marketplace = "Amazon US",
  windowDays: 30 | 90 | 180 = 90,
  generatedAt = new Date().toISOString(),
  dataWindow = "无 Review/Q&A 数据"
): AmazonReviewInsightsResult {
  return {
    storeId,
    marketplace,
    runId: null,
    generatedAt,
    windowDays,
    dataWindow,
    source: "unknown",
    dataCompleteness: "missing",
    totalEvidence: 0,
    undatedEvidence: 0,
    asinCount: 0,
    summary: "当前店铺没有持久化 Review/Q&A 证据。",
    counts: emptyThemeCounts(),
    items: [],
    missingEvidence: ["缺少 Review/Q&A 买家原话，Listing 转化根因置信度最高为中。"],
    automationBoundary: AUTOMATION_BOUNDARY
  };
}

export function importAmazonReviewCsv(input: {
  storeId: string;
  marketplace?: string;
  csv: string;
  source?: AmazonCollectionSource;
  now?: Date;
}): AmazonReviewImportResult {
  if (!input.storeId.trim()) throw new Error("导入 Review/Q&A 前必须选择 Amazon 店铺。");
  const now = input.now || new Date();
  const runId = `review-import-${randomUUID()}`;
  const reviews = parseAmazonReviewCsv(input.csv, {
    runId,
    storeId: input.storeId,
    marketplace: input.marketplace || "Amazon US",
    source: input.source || "csv",
    collectedAt: now.toISOString()
  });
  if (reviews.length === 0) throw new Error("Review/Q&A 文件没有可识别的 ASIN 与原文字段。");
  insertAmazonReviewSnapshots(reviews);
  return {
    imported: reviews.length,
    runId,
    insights: buildAmazonReviewInsights(listAmazonReviewSnapshots(input.storeId), {
      storeId: input.storeId,
      marketplace: input.marketplace,
      windowDays: 90,
      now
    })
  };
}

function buildReviewInsightItem(group: { theme: AmazonReviewTheme; rows: AmazonReviewSnapshot[] }): AmazonReviewInsightItem {
  const reviews = group.rows.filter((row) => row.kind === "review");
  const ratings = reviews.map((row) => row.rating).filter((rating): rating is number => rating !== null);
  const negativeCount = ratings.filter((rating) => rating <= 3).length;
  const positiveCount = ratings.filter((rating) => rating >= 4).length;
  const questionCount = group.rows.filter((row) => row.kind === "qa-question").length;
  const orderedQuotes = group.rows.slice().sort((a, b) => quotePriority(a) - quotePriority(b) || b.date.localeCompare(a.date));
  const confidence = negativeCount >= 3 && orderedQuotes.filter((row) => row.rating !== null && row.rating <= 3).length >= 3
    ? "high" as const
    : negativeCount >= 2 || questionCount >= 2 || group.rows.length >= 3
      ? "medium" as const
      : "low" as const;
  const averageRating = ratings.length > 0 ? round(ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length, 2) : null;
  return {
    storeId: group.rows[0].storeId,
    asin: group.rows[0].asin,
    sku: group.rows[0].sku,
    theme: group.theme,
    evidenceCount: group.rows.length,
    reviewCount: reviews.length,
    negativeCount,
    positiveCount,
    questionCount,
    averageRating,
    latestEvidenceDate: group.rows.map((row) => row.date).filter(Boolean).sort().at(-1) || "",
    confidence,
    summary: `${reviewThemeLabel(group.theme)}：证据 ${group.rows.length}，负面评价 ${negativeCount}，正面评价 ${positiveCount}，问题 ${questionCount}${averageRating === null ? "" : `，均分 ${averageRating.toFixed(2)}`}。`,
    quotes: orderedQuotes.slice(0, 3).map((row) => ({
      evidenceId: row.evidenceId,
      kind: row.kind,
      rating: row.rating,
      date: row.date,
      quote: row.text.slice(0, 180)
    })),
    requiresHumanConfirmation: true,
    autoApplyAllowed: false
  };
}

function latestEvidence(rows: AmazonReviewSnapshot[]) {
  const latest = new Map<string, AmazonReviewSnapshot>();
  for (const row of rows) {
    const key = `${identity(row.storeId)}:${identity(row.evidenceId)}:${row.kind}`;
    const current = latest.get(key);
    if (!current || row.collectedAt > current.collectedAt) latest.set(key, row);
  }
  return [...latest.values()];
}

function detectReviewTheme(value: string, fallback = ""): AmazonReviewTheme {
  const text = value.toLocaleLowerCase();
  for (const [theme, terms] of themeTerms) {
    if (terms.some((term) => text.includes(term))) return theme;
  }
  const fallbackText = fallback.toLocaleLowerCase();
  for (const [theme, terms] of themeTerms) {
    if (terms.some((term) => fallbackText.includes(term))) return theme;
  }
  return "other";
}

function compareReviewInsights(a: AmazonReviewInsightItem, b: AmazonReviewInsightItem) {
  const confidence = { high: 0, medium: 1, low: 2 };
  return confidence[a.confidence] - confidence[b.confidence]
    || b.negativeCount - a.negativeCount
    || b.questionCount - a.questionCount
    || b.evidenceCount - a.evidenceCount
    || a.asin.localeCompare(b.asin);
}

function quotePriority(row: AmazonReviewSnapshot) {
  if (row.kind === "review" && row.rating !== null && row.rating <= 3) return 0;
  if (row.kind === "qa-question") return 1;
  if (row.kind === "qa-answer") return 2;
  return 3;
}

function mapReviewSnapshot(row: Record<string, unknown>): AmazonReviewSnapshot {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    storeId: String(row.store_id),
    marketplace: String(row.marketplace),
    asin: String(row.asin),
    sku: String(row.sku || ""),
    evidenceId: String(row.evidence_id),
    kind: String(row.kind) as AmazonReviewEvidenceKind,
    rating: row.rating === null || row.rating === undefined ? null : Number(row.rating),
    title: String(row.title || ""),
    text: String(row.text || ""),
    date: String(row.evidence_date || ""),
    verifiedPurchase: row.verified_purchase === null || row.verified_purchase === undefined ? null : Boolean(row.verified_purchase),
    rawJson: String(row.raw_json || "{}"),
    source: String(row.source) as AmazonCollectionSource,
    collectedAt: String(row.collected_at)
  };
}

function parseDelimited(value?: string) {
  if (!value?.trim()) return [];
  const lines = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const delimiter = countDelimiter(lines[0], "\t") > countDelimiter(lines[0], ",") ? "\t" : ",";
  const headers = splitDelimitedLine(lines[0], delimiter).map((item, index) => (index === 0 ? item.replace(/^\uFEFF/, "") : item).trim());
  return lines.slice(1).map((line) => {
    const cells = splitDelimitedLine(line, delimiter);
    return Object.fromEntries(headers.flatMap((header, index) => header ? [[header, cells[index] ?? ""]] : []));
  }).filter((row) => Object.values(row).some((value) => value.trim()));
}

function countDelimiter(line: string, delimiter: string) {
  let count = 0;
  let quoted = false;
  for (const char of line) {
    if (char === '"') quoted = !quoted;
    else if (char === delimiter && !quoted) count += 1;
  }
  return count;
}

function splitDelimitedLine(line: string, delimiter: string) {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"' && quoted && line[index + 1] === '"') {
      current += '"';
      index += 1;
    } else if (char === '"') quoted = !quoted;
    else if (char === delimiter && !quoted) {
      cells.push(current.trim());
      current = "";
    } else current += char;
  }
  cells.push(current.trim());
  return cells;
}

function pick(row: Record<string, string>, ...keys: string[]) {
  const entries = Object.entries(row);
  for (const key of keys) {
    const exact = row[key];
    if (exact !== undefined && exact !== null && String(exact).trim()) return String(exact);
    const normalized = normalizeHeader(key);
    const match = entries.find(([candidate, value]) => normalizeHeader(candidate) === normalized && String(value).trim());
    if (match) return String(match[1]);
  }
  return "";
}

function normalizeHeader(value: string) {
  return value.toLocaleLowerCase().replace(/[\s_()#\-]+/g, "");
}

function normalizeText(value: string) {
  return value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function normalizeDateOnly(value: string) {
  const text = value.trim();
  if (!text) return "";
  const direct = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (direct) return `${direct[1]}-${direct[2].padStart(2, "0")}-${direct[3].padStart(2, "0")}`;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

function normalizeRating(value: string) {
  const match = value.match(/\d+(?:\.\d+)?/);
  if (!match) return null;
  const rating = Number(match[0]);
  return Number.isFinite(rating) && rating >= 1 && rating <= 5 ? rating : null;
}

function normalizeBoolean(value: string): boolean | null {
  const normalized = value.trim().toLocaleLowerCase();
  if (!normalized) return null;
  if (["true", "yes", "y", "1", "是", "已验证"].includes(normalized)) return true;
  if (["false", "no", "n", "0", "否", "未验证"].includes(normalized)) return false;
  return null;
}

function normalizeKind(value: string): AmazonReviewEvidenceKind {
  const normalized = value.toLocaleLowerCase();
  if (normalized.includes("question") || normalized.includes("问题") || normalized.includes("提问")) return "qa-question";
  if (normalized.includes("answer") || normalized.includes("回答")) return "qa-answer";
  return "review";
}

function evidenceFingerprint(asin: string, sku: string, kind: AmazonReviewEvidenceKind, date: string, text: string) {
  return createHash("sha256").update(`${asin}|${sku}|${kind}|${date}|${text}`).digest("hex").slice(0, 24);
}

function normalizeReviewWindowDays(value: unknown): 30 | 90 | 180 {
  const parsed = Number(value);
  return parsed === 30 || parsed === 180 ? parsed : 90;
}

function identity(value: string) {
  return value.trim().toUpperCase();
}

function round(value: number, digits: number) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function emptyThemeCounts(): Record<AmazonReviewTheme, number> {
  return {
    "quality-durability": 0,
    "fit-size": 0,
    assembly: 0,
    "comfort-usability": 0,
    appearance: 0,
    "shipping-packaging": 0,
    "value-price": 0,
    "expectation-gap": 0,
    other: 0
  };
}

export function reviewThemeLabel(theme: AmazonReviewTheme) {
  return ({
    "quality-durability": "质量与耐用",
    "fit-size": "尺寸与适配",
    assembly: "安装与组装",
    "comfort-usability": "舒适与使用",
    appearance: "外观与颜色",
    "shipping-packaging": "物流与包装",
    "value-price": "价格与价值",
    "expectation-gap": "描述与预期",
    other: "其他主题"
  } as const)[theme];
}
