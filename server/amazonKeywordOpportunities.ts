import { randomUUID } from "node:crypto";
import { db } from "./db";
import type {
  AmazonCollectionSource,
  AmazonKeywordOpportunity,
  AmazonKeywordOpportunityKind,
  AmazonKeywordOpportunityResult,
  AmazonMonitorConfig,
  AmazonSearchTermSnapshot
} from "./types";

const AUTOMATION_BOUNDARY = "搜索词矩阵只生成建词、否词、匹配方式、竞价和 Listing 承接建议；建词、否词、预算和 Listing 修改全部需要人工确认，系统不自动执行。";

db.exec(`
  CREATE TABLE IF NOT EXISTS amazon_search_term_snapshots (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    store_id TEXT NOT NULL,
    marketplace TEXT NOT NULL,
    asin TEXT NOT NULL,
    sku TEXT NOT NULL,
    campaign_id TEXT NOT NULL,
    campaign_name TEXT NOT NULL,
    ad_group_name TEXT NOT NULL,
    targeting TEXT NOT NULL,
    match_type TEXT NOT NULL,
    search_term TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    impressions INTEGER NOT NULL,
    clicks INTEGER NOT NULL,
    spend REAL NOT NULL,
    orders INTEGER NOT NULL,
    sales REAL NOT NULL,
    raw_json TEXT NOT NULL,
    source TEXT NOT NULL,
    collected_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_search_terms_store_run
  ON amazon_search_term_snapshots(store_id, run_id, collected_at);

  CREATE INDEX IF NOT EXISTS idx_search_terms_store_query
  ON amazon_search_term_snapshots(store_id, asin, search_term);
`);

type SearchTermParseContext = {
  runId: string;
  storeId: string;
  marketplace: string;
  source: AmazonCollectionSource;
  collectedAt: string;
};

type OpportunityBuildOptions = {
  storeId: string;
  marketplace?: string;
  now?: Date;
  resolveConfig: (storeId: string, asin: string) => AmazonMonitorConfig;
};

export function parseAmazonSearchTermSnapshots(
  rows: Array<Record<string, string>>,
  context: SearchTermParseContext
): AmazonSearchTermSnapshot[] {
  return rows.flatMap((row) => {
    const searchTerm = pick(row, "Customer Search Term", "Search Term", "Query", "客户搜索词", "搜索词").trim().replace(/\s+/g, " ");
    if (!searchTerm) return [];
    const date = normalizeDateOnly(pick(row, "Date", "Report Date", "日期"));
    const startDate = normalizeDateOnly(pick(row, "Start Date", "开始日期")) || date;
    const endDate = normalizeDateOnly(pick(row, "End Date", "结束日期")) || date || startDate;
    return [{
      id: randomUUID(),
      runId: context.runId,
      storeId: context.storeId,
      marketplace: context.marketplace,
      asin: (pick(row, "Advertised ASIN", "ASIN", "商品 ASIN", "商品ASIN") || "UNMAPPED").trim().toUpperCase(),
      sku: pick(row, "Advertised SKU", "SKU", "商品 SKU", "商品SKU").trim(),
      campaignId: pick(row, "Campaign ID", "广告活动 ID", "广告活动ID").trim(),
      campaignName: pick(row, "Campaign Name", "Campaign", "广告活动名称", "广告活动").trim(),
      adGroupName: pick(row, "Ad Group Name", "Ad Group", "广告组名称", "广告组").trim(),
      targeting: pick(row, "Targeting", "Keyword", "关键词", "投放").trim(),
      matchType: pick(row, "Match Type", "匹配类型").trim(),
      searchTerm,
      startDate,
      endDate,
      impressions: nonNegativeInt(pick(row, "Impressions", "展示量", "曝光量", "曝光")),
      clicks: nonNegativeInt(pick(row, "Clicks", "点击量", "点击")),
      spend: nonNegativeNumber(pick(row, "Spend", "Cost", "花费", "总成本")),
      orders: nonNegativeInt(pick(row, "7 Day Total Orders (#)", "14 Day Total Orders (#)", "Orders", "Purchases", "购买量", "订单")),
      sales: nonNegativeNumber(pick(row, "7 Day Total Sales", "14 Day Total Sales", "Sales", "销售额")),
      rawJson: JSON.stringify(row),
      source: context.source,
      collectedAt: context.collectedAt
    }];
  });
}

export function insertAmazonSearchTermSnapshots(items: AmazonSearchTermSnapshot[]) {
  const insert = db.prepare(`
    INSERT INTO amazon_search_term_snapshots (
      id, run_id, store_id, marketplace, asin, sku, campaign_id, campaign_name,
      ad_group_name, targeting, match_type, search_term, start_date, end_date,
      impressions, clicks, spend, orders, sales, raw_json, source, collected_at
    ) VALUES (
      @id, @runId, @storeId, @marketplace, @asin, @sku, @campaignId, @campaignName,
      @adGroupName, @targeting, @matchType, @searchTerm, @startDate, @endDate,
      @impressions, @clicks, @spend, @orders, @sales, @rawJson, @source, @collectedAt
    )
  `);
  db.transaction((rows: AmazonSearchTermSnapshot[]) => rows.forEach((row) => insert.run(row)))(items);
}

export function listAmazonSearchTermSnapshots(storeId: string): AmazonSearchTermSnapshot[] {
  if (!storeId) return [];
  const rows = db.prepare(`
    SELECT * FROM amazon_search_term_snapshots
    WHERE store_id = ?
    ORDER BY collected_at DESC, rowid DESC
    LIMIT 10000
  `).all(storeId) as Array<Record<string, unknown>>;
  return rows.map(mapSearchTermSnapshot);
}

export function getAmazonKeywordOpportunityMatrix(options: OpportunityBuildOptions): AmazonKeywordOpportunityResult {
  return buildAmazonKeywordOpportunityMatrix(listAmazonSearchTermSnapshots(options.storeId), options);
}

export function buildAmazonKeywordOpportunityMatrix(
  rows: AmazonSearchTermSnapshot[],
  options: OpportunityBuildOptions
): AmazonKeywordOpportunityResult {
  const now = options.now || new Date();
  const scoped = rows.filter((row) => row.storeId === options.storeId);
  if (scoped.length === 0) return emptyAmazonKeywordOpportunityResult(options.storeId, options.marketplace || "Amazon US", now.toISOString());

  const latest = scoped.reduce((current, row) => snapshotOrder(row) > snapshotOrder(current) ? row : current);
  const batchRows = latest.runId
    ? scoped.filter((row) => row.runId === latest.runId)
    : scoped.filter((row) => row.collectedAt === latest.collectedAt);
  const windowSelection = selectDominantWindow(batchRows);
  const analyzedRows = windowSelection.rows;
  const items = [...groupSearchTerms(analyzedRows).values()]
    .map((group) => buildOpportunity(group, options.resolveConfig(options.storeId, group.asin)))
    .sort(compareOpportunities);
  const counts = emptyOpportunityCounts();
  items.forEach((item) => { counts[item.kind] += 1; });
  const sources = [...new Set(batchRows.map((row) => row.source))];
  const source = sources.length === 1 ? sources[0] : "mixed";
  const hasUnmapped = analyzedRows.some((row) => row.asin === "UNMAPPED");
  const hasInvalidMetrics = analyzedRows.some((row) =>
    row.clicks > row.impressions && row.impressions > 0 || row.orders > row.clicks && row.clicks > 0
  );
  const partial = windowSelection.status !== "exact" || hasUnmapped || hasInvalidMetrics;
  const summaryParts = [
    `分析 ${analyzedRows.length}/${batchRows.length} 行 Search Term，形成 ${items.length} 个关键词机会。`,
    `收割 ${counts.harvest}，高 ACOS ${counts["high-acos"]}，转化缺口 ${counts["conversion-gap"]}，浪费 ${counts.waste}。`
  ];
  if (windowSelection.excludedRows > 0) summaryParts.push(`为保证窗口一致，排除 ${windowSelection.excludedRows} 行其他日期窗口。`);
  if (hasUnmapped) summaryParts.push("部分搜索词缺少 Advertised ASIN，只能作为低置信度人工参考。");
  if (hasInvalidMetrics) summaryParts.push("存在订单大于点击或点击大于曝光的异常原子指标，需要核对报表。");

  return {
    storeId: options.storeId,
    marketplace: options.marketplace || latest.marketplace || "Amazon US",
    runId: latest.runId || null,
    generatedAt: now.toISOString(),
    dataWindow: windowSelection.label,
    reportWindowStatus: windowSelection.status,
    source,
    dataCompleteness: partial ? "partial" : "complete",
    totalRows: batchRows.length,
    analyzedRows: analyzedRows.length,
    excludedRows: windowSelection.excludedRows,
    summary: summaryParts.join(" "),
    counts,
    items,
    automationBoundary: AUTOMATION_BOUNDARY
  };
}

export function emptyAmazonKeywordOpportunityResult(
  storeId: string,
  marketplace = "Amazon US",
  generatedAt = new Date().toISOString()
): AmazonKeywordOpportunityResult {
  return {
    storeId,
    marketplace,
    runId: null,
    generatedAt,
    dataWindow: "无 Search Term 数据",
    reportWindowStatus: "missing",
    source: "unknown",
    dataCompleteness: "missing",
    totalRows: 0,
    analyzedRows: 0,
    excludedRows: 0,
    summary: "当前店铺没有持久化 Search Term 快照，请通过紫鸟辅助导出或 CSV 导入后再分析。",
    counts: emptyOpportunityCounts(),
    items: [],
    automationBoundary: AUTOMATION_BOUNDARY
  };
}

type SearchTermGroup = {
  storeId: string;
  asin: string;
  sku: string;
  searchTerm: string;
  impressions: number;
  clicks: number;
  spend: number;
  orders: number;
  sales: number;
  campaigns: Set<string>;
  targetings: Set<string>;
  rowCount: number;
};

function groupSearchTerms(rows: AmazonSearchTermSnapshot[]) {
  const groups = new Map<string, SearchTermGroup>();
  for (const row of rows) {
    const key = `${row.asin}:${row.sku}:${normalizeKeyword(row.searchTerm)}`;
    const current = groups.get(key) || {
      storeId: row.storeId,
      asin: row.asin,
      sku: row.sku,
      searchTerm: row.searchTerm,
      impressions: 0,
      clicks: 0,
      spend: 0,
      orders: 0,
      sales: 0,
      campaigns: new Set<string>(),
      targetings: new Set<string>(),
      rowCount: 0
    };
    current.impressions += Math.max(0, row.impressions);
    current.clicks += Math.max(0, row.clicks);
    current.spend += Math.max(0, row.spend);
    current.orders += Math.max(0, row.orders);
    current.sales += Math.max(0, row.sales);
    if (row.campaignId || row.campaignName) current.campaigns.add(row.campaignId || row.campaignName);
    if (row.targeting) current.targetings.add(row.targeting);
    current.rowCount += 1;
    groups.set(key, current);
  }
  return groups;
}

function buildOpportunity(group: SearchTermGroup, config: AmazonMonitorConfig): AmazonKeywordOpportunity {
  const ctr = group.impressions > 0 ? group.clicks / group.impressions : null;
  const conversionRate = group.clicks > 0 ? group.orders / group.clicks : null;
  const cpc = group.clicks > 0 ? group.spend / group.clicks : null;
  const acos = group.sales > 0 ? group.spend / group.sales : null;
  const roas = group.spend > 0 ? group.sales / group.spend : null;
  const kind = classifyOpportunity(group, { ctr, conversionRate, acos }, config);
  const evidence = [
    `CTR ${formatRatio(group.clicks, group.impressions, ctr)}（下限 ${formatRate(config.minCtr)}）`,
    `CVR ${formatRatio(group.orders, group.clicks, conversionRate)}（下限 ${formatRate(config.minConversionRate)}）`,
    `ACOS ${group.spend.toFixed(2)}/${group.sales.toFixed(2)}=${formatNullableRate(acos)}（目标 ${formatRate(config.targetAcos)}，盈亏平衡 ${formatRate(config.breakEvenAcos)}）`,
    `CPC ${formatMoney(cpc)}，ROAS ${roas === null ? "-" : roas.toFixed(2)}`,
    `${group.rowCount} 行 / ${group.campaigns.size} 个 Campaign / ${group.targetings.size} 个 Targeting`
  ].join("；");
  return {
    storeId: group.storeId,
    asin: group.asin,
    sku: group.sku,
    searchTerm: group.searchTerm,
    kind,
    priority: opportunityPriority(kind, group.spend, acos, config),
    confidence: opportunityConfidence(group, config),
    impressions: group.impressions,
    clicks: group.clicks,
    ctr: roundRateOrNull(ctr),
    spend: roundMoney(group.spend),
    cpc: roundMoneyOrNull(cpc),
    orders: group.orders,
    sales: roundMoney(group.sales),
    conversionRate: roundRateOrNull(conversionRate),
    acos: roundRateOrNull(acos),
    roas: roundRateOrNull(roas),
    campaignCount: group.campaigns.size,
    targetingCount: group.targetings.size,
    rowCount: group.rowCount,
    thresholds: {
      targetAcos: config.targetAcos,
      breakEvenAcos: config.breakEvenAcos,
      minCtr: config.minCtr,
      minConversionRate: config.minConversionRate,
      minClicks: config.minClicks,
      minSpend: config.minSpend,
      minOrders: config.minOrdersForBidIncrease
    },
    evidence,
    recommendedAction: opportunityAction(kind),
    requiresHumanConfirmation: true,
    autoApplyAllowed: false
  };
}

function classifyOpportunity(
  group: SearchTermGroup,
  metrics: { ctr: number | null; conversionRate: number | null; acos: number | null },
  config: AmazonMonitorConfig
): AmazonKeywordOpportunityKind {
  if (group.orders >= config.minOrdersForBidIncrease
    && (metrics.conversionRate || 0) >= config.minConversionRate
    && metrics.acos !== null
    && metrics.acos <= config.targetAcos) return "harvest";
  if (group.orders > 0 && metrics.acos !== null && metrics.acos > config.breakEvenAcos) return "high-acos";
  if (group.clicks >= config.minClicks && (metrics.conversionRate || 0) < config.minConversionRate) {
    if (group.orders === 0 && group.spend >= config.minSpend && (metrics.ctr || 0) < config.minCtr) return "waste";
    return "conversion-gap";
  }
  const minimumRelevanceImpressions = Math.ceil(config.minClicks / Math.max(config.minCtr, 0.001));
  if (group.impressions >= minimumRelevanceImpressions && (metrics.ctr || 0) < config.minCtr) return "low-relevance";
  return "observe";
}

function opportunityPriority(kind: AmazonKeywordOpportunityKind, spend: number, acos: number | null, config: AmazonMonitorConfig) {
  if (kind === "high-acos" && (spend >= config.minSpend * 2 || (acos || 0) >= config.breakEvenAcos * 1.5)) return "P0" as const;
  if (["harvest", "high-acos", "conversion-gap", "waste"].includes(kind)) return "P1" as const;
  return "P2" as const;
}

function opportunityConfidence(group: SearchTermGroup, config: AmazonMonitorConfig) {
  if (group.orders >= config.minOrdersForBidIncrease * 2 || group.clicks >= config.minClicks * 2) return "high" as const;
  if (group.orders >= config.minOrdersForBidIncrease || group.clicks >= config.minClicks || group.spend >= config.minSpend) return "medium" as const;
  return "low" as const;
}

function opportunityAction(kind: AmazonKeywordOpportunityKind) {
  const actions: Record<AmazonKeywordOpportunityKind, string> = {
    harvest: "人工核对搜索意图后，候选新建精准匹配或独立广告组；保留原投放观察增量，预算调整仍需人工确认。",
    "high-acos": "人工检查查询相关性、Listing 转化和利润边界；候选收紧匹配或降低竞价，不自动改预算或否词。",
    "conversion-gap": "流量已有点击但转化不足，优先人工检查主图、价格、优惠、Review 痛点和 Listing 承接，再决定竞价或否词。",
    waste: "人工核对搜索意图后列入否定精准候选；系统不自动添加否词，也不自动暂停活动。",
    "low-relevance": "人工检查匹配方式与查询意图，必要时加入否词候选或重构关键词分组。",
    observe: "继续积累点击、订单和销售额，未达到动作阈值前不调整。"
  };
  return actions[kind];
}

function selectDominantWindow(rows: AmazonSearchTermSnapshot[]) {
  const dated = rows.filter((row) => row.startDate && row.endDate);
  if (dated.length === 0) return { rows, status: "undated" as const, label: "日期缺失", excludedRows: 0 };
  const windows = new Map<string, AmazonSearchTermSnapshot[]>();
  for (const row of dated) {
    const key = `${row.startDate}:${row.endDate}`;
    windows.set(key, [...(windows.get(key) || []), row]);
  }
  const selected = [...windows.entries()].sort((a, b) => b[1].length - a[1].length || b[0].localeCompare(a[0]))[0];
  const [startDate, endDate] = selected[0].split(":");
  const excludedRows = rows.length - selected[1].length;
  return {
    rows: selected[1],
    status: excludedRows > 0 ? "mixed" as const : "exact" as const,
    label: startDate === endDate ? startDate : `${startDate} - ${endDate}`,
    excludedRows
  };
}

function compareOpportunities(a: AmazonKeywordOpportunity, b: AmazonKeywordOpportunity) {
  const priority = { P0: 0, P1: 1, P2: 2 };
  const kind = { "high-acos": 0, waste: 1, "conversion-gap": 2, harvest: 3, "low-relevance": 4, observe: 5 };
  return priority[a.priority] - priority[b.priority]
    || kind[a.kind] - kind[b.kind]
    || b.spend - a.spend
    || a.searchTerm.localeCompare(b.searchTerm);
}

function emptyOpportunityCounts(): Record<AmazonKeywordOpportunityKind, number> {
  return { harvest: 0, "high-acos": 0, "conversion-gap": 0, waste: 0, "low-relevance": 0, observe: 0 };
}

function mapSearchTermSnapshot(row: Record<string, unknown>): AmazonSearchTermSnapshot {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    storeId: String(row.store_id),
    marketplace: String(row.marketplace),
    asin: String(row.asin),
    sku: String(row.sku),
    campaignId: String(row.campaign_id),
    campaignName: String(row.campaign_name),
    adGroupName: String(row.ad_group_name),
    targeting: String(row.targeting),
    matchType: String(row.match_type),
    searchTerm: String(row.search_term),
    startDate: String(row.start_date),
    endDate: String(row.end_date),
    impressions: Number(row.impressions),
    clicks: Number(row.clicks),
    spend: Number(row.spend),
    orders: Number(row.orders),
    sales: Number(row.sales),
    rawJson: String(row.raw_json),
    source: String(row.source) as AmazonCollectionSource,
    collectedAt: String(row.collected_at)
  };
}

function pick(row: Record<string, string>, ...keys: string[]) {
  for (const key of keys) {
    const value = row[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") return String(value);
  }
  return "";
}

function normalizeDateOnly(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(trimmed);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (us) return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  return "";
}

function nonNegativeNumber(value: string) {
  const parsed = Number(value.replace(/[$,%\s]/g, "").replace(/,/g, ""));
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

function nonNegativeInt(value: string) {
  return Math.round(nonNegativeNumber(value));
}

function normalizeKeyword(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function snapshotOrder(row: AmazonSearchTermSnapshot) {
  return `${row.collectedAt}:${row.runId}:${row.id}`;
}

function formatRate(value: number) {
  return `${(value * 100).toFixed(2)}%`;
}

function formatNullableRate(value: number | null) {
  return value === null || !Number.isFinite(value) ? "不可计算" : formatRate(value);
}

function formatRatio(numerator: number, denominator: number, value: number | null) {
  return `${numerator}/${denominator}=${formatNullableRate(value)}`;
}

function formatMoney(value: number | null) {
  return value === null || !Number.isFinite(value) ? "-" : value.toFixed(2);
}

function roundMoney(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function roundMoneyOrNull(value: number | null) {
  return value === null || !Number.isFinite(value) ? null : roundMoney(value);
}

function roundRateOrNull(value: number | null) {
  return value === null || !Number.isFinite(value) ? null : Math.round(value * 1_000_000) / 1_000_000;
}
