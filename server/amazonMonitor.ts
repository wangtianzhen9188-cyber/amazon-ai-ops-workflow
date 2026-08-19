import { randomUUID } from "node:crypto";
import { applyBidThroughAmazonPage, collectFromAmazonBrowser, inspectBidTargetThroughAmazonPage } from "./amazonBrowserExecutor";
import {
  buildAmazonActionImpactReviews,
  buildAmazonBidCooldownGuard,
  resolveAmazonBidCooldownGuard,
  type AmazonBidCooldownGuard
} from "./amazonActionImpact";
import { addDays, toDateOnly, toTimeZoneDateOnly } from "./dateUtils";
import { db } from "./db";
import { emitEvent } from "./events";
import {
  getAmazonKeywordOpportunityMatrix as getPersistedAmazonKeywordOpportunityMatrix,
  insertAmazonSearchTermSnapshots,
  parseAmazonSearchTermSnapshots
} from "./amazonKeywordOpportunities";
import { buildAmazonConversionRootCauseMatrix } from "./amazonConversionRootCauses";
import {
  getAmazonReviewInsights as getPersistedAmazonReviewInsights,
  importAmazonReviewCsv,
  insertAmazonReviewSnapshots,
  listAmazonReviewSnapshots,
  parseAmazonReviewCsv
} from "./amazonReviewInsights";
import { classifyProviderError, createProviderClient, getProviderRuntime } from "./openaiService";
import { selectLatestSnapshotBatchPerDate, snapshotOrderKey } from "./amazonSnapshotSelection";
import { isWorkflowControlEnabled } from "./workflowControl";
import { getZiniaoSession, requireReadyZiniaoSession, requireWritableZiniaoSession, setZiniaoSessionStatus } from "./ziniaoSession";
import type {
  AmazonAdTargetSnapshot,
  AmazonActionPreview,
  AmazonAdOptimizationItem,
  AmazonAdOptimizationReport,
  AmazonAdPrecisionMetric,
  AmazonAsinDiagnostic,
  AmazonAsinDiagnosticsResult,
  AmazonAsinDiagnosticSignal,
  AmazonAutomationAction,
  AmazonBusinessReportSnapshot,
  AmazonCollectInput,
  AmazonCollectResult,
  AmazonCollectionCoverage,
  AmazonCollectionReportKind,
  AmazonCollectionSource,
  AmazonConversionRootCauseResult,
  AmazonInventoryForecastItem,
  AmazonInventoryForecastResult,
  AmazonInventorySnapshot,
  AmazonKeywordAsset,
  AmazonKeywordOpportunityResult,
  AmazonListingSnapshot,
  AmazonMonitorAnalysisResult,
  AmazonMonitorConfig,
  AmazonMonitorRun,
  AmazonMetricPolicy,
  AmazonMetricsSummary,
  AmazonRawArtifact,
  AmazonRecommendation,
  AmazonReviewImportInput,
  AmazonReviewImportResult,
  AmazonReviewInsightsResult,
  AmazonSkuCost,
  AmazonStoreContext,
  AmazonStoreRecord,
  AmazonStoreSource,
  AmazonSnapshotsResult
} from "./types";

export { selectLatestSnapshotBatchPerDate } from "./amazonSnapshotSelection";

export const defaultAmazonMonitorConfig: AmazonMonitorConfig = {
  marketplace: "Amazon US",
  currency: "USD",
  marketplaceTimeZone: "America/Los_Angeles",
  dailyRunTime: "09:00",
  targetAcos: 0.3,
  breakEvenAcos: 0.42,
  grossMarginPercent: 0.45,
  maxProductCostPercent: 0.45,
  maxAdCostPercent: 0.3,
  maxTotalCostPercent: 0.75,
  minCtr: 0.02,
  minConversionRate: 0.08,
  autoBidEnabled: true,
  maxBidChangePercent: 0.1,
  requireConsecutiveDays: 2,
  minClicks: 10,
  minSpend: 10,
  minOrdersForBidIncrease: 2,
  dataLagDays: 2,
  maxSnapshotAgeHours: 36,
  executionMode: "dry-run"
};

const activeAmazonStoreSettingKey = "amazon_active_store_id";

export const AMAZON_DECISION_REQUIRED_REPORT_KINDS: AmazonCollectionReportKind[] = [
  "listing",
  "ads-targeting",
  "inventory",
  "business-report"
];

export const AMAZON_OPERATIONAL_REPORT_KINDS: AmazonCollectionReportKind[] = [
  "listing",
  "ads-campaign",
  "ads-targeting",
  "ads-search-term",
  "inventory",
  "business-report"
];

const operationalReportKindSet = new Set<string>(AMAZON_OPERATIONAL_REPORT_KINDS);

export function buildAmazonCollectionCoverage(
  reportKinds: readonly string[],
  coverageKnown = true
): AmazonCollectionCoverage {
  const coveredKinds = new Set(reportKinds.filter((kind) => operationalReportKindSet.has(kind)));
  const missingRequiredKinds = AMAZON_DECISION_REQUIRED_REPORT_KINDS.filter((kind) => !coveredKinds.has(kind));
  const missingOperationalKinds = AMAZON_OPERATIONAL_REPORT_KINDS.filter((kind) => !coveredKinds.has(kind));
  return {
    coverageStatus: !coverageKnown
      ? "unknown"
      : coveredKinds.size === 0
        ? "empty"
        : missingOperationalKinds.length === 0
          ? "complete"
          : "partial",
    decisionReady: coverageKnown && missingRequiredKinds.length === 0,
    missingRequiredKinds,
    missingOperationalKinds
  };
}

db.exec(`
  CREATE TABLE IF NOT EXISTS amazon_stores (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    marketplace TEXT NOT NULL,
    currency TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'unknown',
    last_collected_at TEXT NOT NULL DEFAULT '',
    archived_at TEXT,
    raw_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS listing_snapshots (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL,
    marketplace TEXT NOT NULL,
    asin TEXT NOT NULL,
    sku TEXT NOT NULL,
    title TEXT NOT NULL,
    bullets TEXT NOT NULL,
    description TEXT NOT NULL,
    aplus_status TEXT NOT NULL,
    image_count INTEGER NOT NULL,
    price REAL NOT NULL,
    status TEXT NOT NULL,
    buy_box_status TEXT NOT NULL,
    sellable_status TEXT NOT NULL,
    raw_json TEXT NOT NULL,
    source TEXT NOT NULL,
    screenshot_path TEXT,
    collected_at TEXT NOT NULL,
    run_id TEXT
  );

  CREATE TABLE IF NOT EXISTS ad_target_snapshots (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL,
    marketplace TEXT NOT NULL,
    asin TEXT NOT NULL,
    sku TEXT NOT NULL,
    campaign_id TEXT NOT NULL,
    campaign_name TEXT NOT NULL,
    ad_group_name TEXT NOT NULL,
    target_id TEXT NOT NULL,
    target_text TEXT NOT NULL,
    match_type TEXT NOT NULL,
    state TEXT NOT NULL,
    suggested_bid REAL NOT NULL,
    current_bid REAL NOT NULL,
    impressions INTEGER NOT NULL,
    clicks INTEGER NOT NULL,
    ctr REAL NOT NULL,
    spend REAL NOT NULL,
    cpc REAL NOT NULL,
    orders INTEGER NOT NULL,
    sales REAL NOT NULL,
    acos REAL NOT NULL,
    roas REAL NOT NULL,
    date TEXT NOT NULL,
    raw_json TEXT NOT NULL,
    source TEXT NOT NULL,
    screenshot_path TEXT,
    collected_at TEXT NOT NULL,
    run_id TEXT
  );

  CREATE TABLE IF NOT EXISTS inventory_snapshots (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL,
    marketplace TEXT NOT NULL,
    asin TEXT NOT NULL,
    sku TEXT NOT NULL,
    available INTEGER NOT NULL,
    reserved INTEGER NOT NULL,
    inbound INTEGER NOT NULL,
    daily_sales REAL NOT NULL,
    lead_time_days INTEGER NOT NULL,
    purchase_cost REAL NOT NULL,
    coverage_days REAL NOT NULL,
    estimated_stockout_date TEXT NOT NULL,
    cash_tied REAL NOT NULL,
    risk_level TEXT NOT NULL,
    raw_json TEXT NOT NULL,
    source TEXT NOT NULL,
    screenshot_path TEXT,
    collected_at TEXT NOT NULL,
    run_id TEXT
  );

  CREATE TABLE IF NOT EXISTS recommendations (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL,
    priority TEXT NOT NULL,
    asin TEXT NOT NULL,
    sku TEXT NOT NULL,
    target_id TEXT,
    issue TEXT NOT NULL,
    evidence TEXT NOT NULL,
    recommended_action TEXT NOT NULL,
    expected_impact TEXT NOT NULL,
    risk_level TEXT NOT NULL,
    allow_auto_apply INTEGER NOT NULL,
    requires_human_confirmation INTEGER NOT NULL,
    original_value REAL,
    recommended_value REAL,
    rule_code TEXT NOT NULL,
    status TEXT NOT NULL,
    source_snapshot_id TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS automation_actions (
    id TEXT PRIMARY KEY,
    recommendation_id TEXT NOT NULL,
    store_id TEXT NOT NULL DEFAULT '',
    source_snapshot_id TEXT,
    execution_mode TEXT,
    action_type TEXT NOT NULL,
    status TEXT NOT NULL,
    original_value REAL NOT NULL,
    new_value REAL NOT NULL,
    rule TEXT NOT NULL,
    before_screenshot TEXT,
    after_screenshot TEXT,
    result_message TEXT NOT NULL,
    operator TEXT NOT NULL,
    created_at TEXT NOT NULL,
    applied_at TEXT
  );

  CREATE TABLE IF NOT EXISTS automation_action_claims (
    source_snapshot_id TEXT NOT NULL,
    rule_code TEXT NOT NULL,
    execution_mode TEXT NOT NULL,
    action_id TEXT NOT NULL,
    action_status TEXT NOT NULL,
    claimed_at TEXT NOT NULL,
    PRIMARY KEY (source_snapshot_id, rule_code, execution_mode)
  );

  CREATE TABLE IF NOT EXISTS monitor_runs (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    summary TEXT NOT NULL,
    errors_json TEXT NOT NULL,
    snapshot_counts_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS keyword_assets (
    id TEXT PRIMARY KEY,
    asin TEXT NOT NULL,
    keyword TEXT NOT NULL,
    type TEXT NOT NULL,
    source TEXT NOT NULL,
    evidence TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS business_report_snapshots (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL,
    marketplace TEXT NOT NULL,
    asin TEXT NOT NULL,
    sku TEXT NOT NULL,
    date TEXT NOT NULL,
    sessions INTEGER NOT NULL,
    page_views INTEGER NOT NULL,
    buy_box_percent REAL,
    units_ordered INTEGER NOT NULL,
    unit_session_percent REAL,
    ordered_product_sales REAL NOT NULL,
    total_order_items INTEGER NOT NULL,
    amazon_fees REAL NOT NULL,
    other_costs REAL NOT NULL,
    raw_json TEXT NOT NULL,
    source TEXT NOT NULL,
    collected_at TEXT NOT NULL,
    run_id TEXT
  );

  CREATE TABLE IF NOT EXISTS amazon_raw_artifacts (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    file_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    data_window TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS amazon_metric_policies (
    store_id TEXT NOT NULL,
    asin TEXT NOT NULL,
    policy_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (store_id, asin)
  );

  CREATE TABLE IF NOT EXISTS sku_costs (
    store_id TEXT NOT NULL,
    asin TEXT NOT NULL,
    sku TEXT NOT NULL,
    landed_unit_cost REAL NOT NULL,
    amazon_fee_per_unit REAL NOT NULL,
    other_cost_per_unit REAL NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (store_id, asin, sku)
  );
`);

ensureColumn("automation_actions", "run_id", "TEXT");
ensureColumn("automation_actions", "verification_json", "TEXT");
ensureColumn("automation_actions", "store_id", "TEXT NOT NULL DEFAULT ''");
ensureColumn("automation_actions", "source_snapshot_id", "TEXT");
ensureColumn("automation_actions", "execution_mode", "TEXT");
ensureColumn("recommendations", "store_id", "TEXT NOT NULL DEFAULT ''");
ensureColumn("monitor_runs", "store_id", "TEXT NOT NULL DEFAULT ''");
ensureColumn("monitor_runs", "marketplace", "TEXT NOT NULL DEFAULT ''");
ensureColumn("monitor_runs", "source", "TEXT NOT NULL DEFAULT ''");
ensureColumn("monitor_runs", "report_kinds_json", "TEXT NOT NULL DEFAULT '[]'");
ensureColumn("monitor_runs", "keyword_asset_count", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("monitor_runs", "coverage_status", "TEXT NOT NULL DEFAULT 'unknown'");
ensureColumn("monitor_runs", "decision_ready", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("monitor_runs", "missing_required_kinds_json", "TEXT NOT NULL DEFAULT '[]'");
ensureColumn("monitor_runs", "missing_operational_kinds_json", "TEXT NOT NULL DEFAULT '[]'");
ensureColumn("keyword_assets", "store_id", "TEXT NOT NULL DEFAULT ''");
ensureColumn("keyword_assets", "run_id", "TEXT");
ensureColumn("listing_snapshots", "run_id", "TEXT");
ensureColumn("ad_target_snapshots", "run_id", "TEXT");
ensureColumn("inventory_snapshots", "run_id", "TEXT");
ensureColumn("business_report_snapshots", "run_id", "TEXT");
ensureColumn("amazon_stores", "source", "TEXT NOT NULL DEFAULT 'unknown'");
ensureColumn("amazon_stores", "last_collected_at", "TEXT NOT NULL DEFAULT ''");
ensureColumn("amazon_stores", "archived_at", "TEXT");
db.exec(`
  UPDATE automation_actions
  SET store_id = COALESCE((
    SELECT recommendations.store_id
    FROM recommendations
    WHERE recommendations.id = automation_actions.recommendation_id
  ), '')
  WHERE store_id = '';

  UPDATE automation_actions
  SET source_snapshot_id = (
    SELECT recommendations.source_snapshot_id
    FROM recommendations
    WHERE recommendations.id = automation_actions.recommendation_id
  )
  WHERE source_snapshot_id IS NULL;

  UPDATE automation_actions
  SET execution_mode = CASE
    WHEN status = 'dry-run' THEN 'dry-run'
    WHEN status IN ('applied', 'verification_failed', 'failed') THEN 'live'
    ELSE execution_mode
  END
  WHERE execution_mode IS NULL;

  DELETE FROM keyword_assets
  WHERE rowid NOT IN (
    SELECT MAX(rowid)
    FROM keyword_assets
    GROUP BY store_id, UPPER(TRIM(asin)), LOWER(TRIM(keyword)), type, LOWER(TRIM(source))
  );

  INSERT OR IGNORE INTO automation_action_claims (
    source_snapshot_id, rule_code, execution_mode, action_id, action_status, claimed_at
  )
  SELECT source_snapshot_id, rule, execution_mode, id, status, created_at
  FROM automation_actions
  WHERE source_snapshot_id IS NOT NULL
    AND execution_mode IN ('dry-run', 'live');
`);
db.exec("CREATE INDEX IF NOT EXISTS idx_recommendations_store_status ON recommendations(store_id, status, created_at)");
db.exec("CREATE INDEX IF NOT EXISTS idx_monitor_runs_store_started ON monitor_runs(store_id, started_at)");
db.exec("CREATE INDEX IF NOT EXISTS idx_keyword_assets_store_created ON keyword_assets(store_id, created_at)");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_keyword_assets_identity ON keyword_assets(store_id, UPPER(TRIM(asin)), LOWER(TRIM(keyword)), type, LOWER(TRIM(source)))");
db.exec("CREATE INDEX IF NOT EXISTS idx_automation_actions_store_created ON automation_actions(store_id, created_at)");

export function normalizeAmazonMonitorConfig(input: Partial<AmazonMonitorConfig> = {}): AmazonMonitorConfig {
  return {
    marketplace: stringOr(input.marketplace, defaultAmazonMonitorConfig.marketplace),
    currency: stringOr(input.currency, defaultAmazonMonitorConfig.currency),
    marketplaceTimeZone: stringOr(input.marketplaceTimeZone, defaultAmazonMonitorConfig.marketplaceTimeZone),
    dailyRunTime: /^\d{2}:\d{2}$/.test(String(input.dailyRunTime || "")) ? String(input.dailyRunTime) : defaultAmazonMonitorConfig.dailyRunTime,
    targetAcos: clampNumber(input.targetAcos, defaultAmazonMonitorConfig.targetAcos, 0.01, 5),
    breakEvenAcos: clampNumber(input.breakEvenAcos, defaultAmazonMonitorConfig.breakEvenAcos, 0.01, 5),
    grossMarginPercent: clampNumber(input.grossMarginPercent, defaultAmazonMonitorConfig.grossMarginPercent, 0.01, 1),
    maxProductCostPercent: clampNumber(input.maxProductCostPercent, defaultAmazonMonitorConfig.maxProductCostPercent, 0.01, 1),
    maxAdCostPercent: clampNumber(input.maxAdCostPercent, defaultAmazonMonitorConfig.maxAdCostPercent, 0.01, 1),
    maxTotalCostPercent: clampNumber(input.maxTotalCostPercent, defaultAmazonMonitorConfig.maxTotalCostPercent, 0.01, 1),
    minCtr: clampNumber(input.minCtr, defaultAmazonMonitorConfig.minCtr, 0, 1),
    minConversionRate: clampNumber(input.minConversionRate, defaultAmazonMonitorConfig.minConversionRate, 0, 1),
    autoBidEnabled: typeof input.autoBidEnabled === "boolean" ? input.autoBidEnabled : defaultAmazonMonitorConfig.autoBidEnabled,
    maxBidChangePercent: clampNumber(input.maxBidChangePercent, defaultAmazonMonitorConfig.maxBidChangePercent, 0.01, 0.1),
    requireConsecutiveDays: clampInt(input.requireConsecutiveDays, defaultAmazonMonitorConfig.requireConsecutiveDays, 2, 14),
    minClicks: clampInt(input.minClicks, defaultAmazonMonitorConfig.minClicks, 1, 200),
    minSpend: clampNumber(input.minSpend, defaultAmazonMonitorConfig.minSpend, 0, 10000),
    minOrdersForBidIncrease: clampInt(input.minOrdersForBidIncrease, defaultAmazonMonitorConfig.minOrdersForBidIncrease, 1, 100),
    dataLagDays: clampInt(input.dataLagDays, defaultAmazonMonitorConfig.dataLagDays, 0, 7),
    maxSnapshotAgeHours: clampInt(input.maxSnapshotAgeHours, defaultAmazonMonitorConfig.maxSnapshotAgeHours, 1, 168),
    executionMode: input.executionMode === "live" ? "live" : "dry-run"
  };
}

export function getAmazonMonitorConfig(): AmazonMonitorConfig {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get("amazon_monitor_config") as { value: string } | undefined;
  if (!row) return defaultAmazonMonitorConfig;
  return normalizeAmazonMonitorConfig(JSON.parse(row.value));
}

export function saveAmazonMonitorConfig(input: Partial<AmazonMonitorConfig>) {
  const next = normalizeAmazonMonitorConfig({ ...getAmazonMonitorConfig(), ...input });
  db.prepare(`
    INSERT INTO app_settings (key, value)
    VALUES ('amazon_monitor_config', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(JSON.stringify(next));
  return next;
}

export function listAmazonMetricPolicies(): AmazonMetricPolicy[] {
  const rows = db.prepare("SELECT store_id, asin, policy_json, updated_at FROM amazon_metric_policies ORDER BY store_id, asin").all() as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    storeId: String(row.store_id),
    asin: String(row.asin),
    ...JSON.parse(String(row.policy_json || "{}")),
    updatedAt: String(row.updated_at)
  }));
}

export function saveAmazonMetricPolicy(input: Partial<AmazonMetricPolicy>) {
  const storeId = stringOr(input.storeId, "amazon-us-store");
  const asin = stringOr(input.asin, "*").toUpperCase();
  const policy = normalizeMetricPolicy(input);
  const updatedAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO amazon_metric_policies (store_id, asin, policy_json, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(store_id, asin) DO UPDATE SET policy_json = excluded.policy_json, updated_at = excluded.updated_at
  `).run(storeId, asin, JSON.stringify(policy), updatedAt);
  return { storeId, asin, ...policy, updatedAt } as AmazonMetricPolicy;
}

export function listAmazonSkuCosts(): AmazonSkuCost[] {
  const rows = db.prepare("SELECT * FROM sku_costs ORDER BY store_id, asin, sku").all() as Array<Record<string, unknown>>;
  return rows.map(mapSkuCost);
}

export function saveAmazonSkuCost(input: Partial<AmazonSkuCost>) {
  const item: AmazonSkuCost = {
    storeId: stringOr(input.storeId, "amazon-us-store"),
    asin: stringOr(input.asin, "B0UNKNOWN").toUpperCase(),
    sku: stringOr(input.sku, "SKU-UNKNOWN"),
    landedUnitCost: Math.max(0, toNumber(input.landedUnitCost)),
    amazonFeePerUnit: Math.max(0, toNumber(input.amazonFeePerUnit)),
    otherCostPerUnit: Math.max(0, toNumber(input.otherCostPerUnit)),
    updatedAt: new Date().toISOString()
  };
  db.prepare(`
    INSERT INTO sku_costs (store_id, asin, sku, landed_unit_cost, amazon_fee_per_unit, other_cost_per_unit, updated_at)
    VALUES (@storeId, @asin, @sku, @landedUnitCost, @amazonFeePerUnit, @otherCostPerUnit, @updatedAt)
    ON CONFLICT(store_id, asin, sku) DO UPDATE SET landed_unit_cost = excluded.landed_unit_cost,
      amazon_fee_per_unit = excluded.amazon_fee_per_unit, other_cost_per_unit = excluded.other_cost_per_unit,
      updated_at = excluded.updated_at
  `).run(item);
  return item;
}

export function resolveAmazonMonitorConfig(storeId: string, asin: string, base = getAmazonMonitorConfig()) {
  const policies = listAmazonMetricPolicies();
  const storePolicy = policies.find((item) => item.storeId === storeId && item.asin === "*");
  const asinPolicy = policies.find((item) => item.storeId === storeId && item.asin === asin.toUpperCase());
  return normalizeAmazonMonitorConfig({ ...base, ...storePolicy, ...asinPolicy });
}

export function resolveAmazonStoreMonitorConfig(storeId: string, base = getAmazonMonitorConfig()) {
  return resolveAmazonMonitorConfig(storeId, "*", base);
}

export async function collectAmazonData(input: AmazonCollectInput = {}): Promise<AmazonCollectResult> {
  const config = getAmazonMonitorConfig();
  const now = new Date().toISOString();
  const source = input.source || inferSource(input);
  const run: AmazonMonitorRun = {
    id: randomUUID(),
    status: "running",
    startedAt: now,
    summary: "采集中",
    errors: [],
    snapshotCounts: { listings: 0, adTargets: 0, inventory: 0, businessReports: 0 },
    storeId: input.storeId || "",
    marketplace: input.marketplace || config.marketplace,
    source,
    reportKinds: [],
    keywordAssetCount: 0,
    coverageStatus: "unknown",
    decisionReady: false,
    missingRequiredKinds: [...AMAZON_DECISION_REQUIRED_REPORT_KINDS],
    missingOperationalKinds: [...AMAZON_OPERATIONAL_REPORT_KINDS]
  };
  insertRun(run);
  let effectiveInput = { ...input };
  const artifacts: AmazonRawArtifact[] = [];
  let ziniaoCollectionStarted = false;
  emitEvent({ type: "log", message: `Amazon 采集开始：${source}`, runId: run.id, phase: "collect", level: "info" });

  try {
    if (source === "ziniao-page") {
      const session = requireReadyZiniaoSession();
      setZiniaoSessionStatus("collecting", "正在从 Amazon 页面和下载目录采集报表。");
      ziniaoCollectionStarted = true;
      const browserData = await collectFromAmazonBrowser(run.id, {
        assistedAdsExport: effectiveInput.assistedAdsExport === true
      });
      effectiveInput = {
        ...effectiveInput,
        storeId: effectiveInput.storeId || session.browserId || session.browserOauth,
        storeName: effectiveInput.storeName || session.browserName,
        marketplace: effectiveInput.marketplace || session.marketplace,
        debuggingPort: session.debuggingPort,
        listingCsv: browserData.listingCsv,
        adCsv: browserData.adCsv,
        campaignCsv: browserData.campaignCsv,
        targetingCsv: browserData.targetingCsv,
        searchTermCsv: browserData.searchTermCsv,
        inventoryCsv: browserData.inventoryCsv,
        businessReportCsv: browserData.businessReportCsv
      };
      artifacts.push(...browserData.artifacts);
      run.errors.push(...browserData.missing);
    }

    const storeId = stringOr(effectiveInput.storeId, source === "sample" ? "amazon-us-demo" : "amazon-us-store");
    const marketplace = stringOr(effectiveInput.marketplace, config.marketplace);
    const currency = stringOr(effectiveInput.currency, config.currency);

    const parsedListings = parseListingInput(effectiveInput, source, storeId, marketplace, now);
    const parsedAds = parseAdInput(effectiveInput, source, storeId, marketplace, now);
    const parsedInventory = parseInventoryInput(effectiveInput, source, storeId, marketplace, now);
    const parsedBusiness = parseBusinessReportInput(effectiveInput, source, storeId, marketplace, now);
    const campaignRows = parseCsv(effectiveInput.campaignCsv).filter(isUsableCampaignRow);
    const searchTermRows = parseCsv(effectiveInput.searchTermCsv).filter(isUsableSearchTermRow);
    const keywordAssets = buildSearchTermKeywordAssets(effectiveInput.searchTermCsv, config, storeId);
    const searchTerms = parseAmazonSearchTermSnapshots(searchTermRows, {
      runId: run.id,
      storeId,
      marketplace,
      source,
      collectedAt: now
    });
    const reviews = parseAmazonReviewCsv(effectiveInput.reviewCsv, {
      runId: run.id,
      storeId,
      marketplace,
      source,
      collectedAt: now
    });
    const noData = parsedListings.length === 0
      && parsedAds.length === 0
      && parsedInventory.length === 0
      && parsedBusiness.length === 0
      && keywordAssets.length === 0
      && campaignRows.length === 0
      && searchTermRows.length === 0
      && reviews.length === 0;
    if (noData && source !== "sample") {
      throw new Error("真实采集没有获得任何 Listing、广告、库存或 Business Reports 数据；未使用样例数据兜底。");
    }

    const sampleDataDate = addDays(toTimeZoneDateOnly(new Date(now), config.marketplaceTimeZone), -config.dataLagDays);
    const sample = source === "sample" && noData ? buildSampleSnapshots(storeId, marketplace, now, source, sampleDataDate) : null;
    const listings = (sample?.listings || parsedListings).map((item) => ({ ...item, runId: run.id }));
    const adTargets = (sample?.adTargets || parsedAds).map((item) => ({ ...item, runId: run.id }));
    const inventory = (sample?.inventory || parsedInventory).map((item) => ({ ...item, runId: run.id }));
    const businessReports = (sample?.businessReports || parsedBusiness).map((item) => ({ ...item, runId: run.id }));
    const reportKinds = collectUsableReportKinds({
      listings: listings.length,
      adTargets: adTargets.length,
      inventory: inventory.length,
      businessReports: businessReports.length,
      campaignRows: campaignRows.length,
      searchTermRows: searchTermRows.length
    });
    const coverage = buildAmazonCollectionCoverage(reportKinds);
    const seedHistory = effectiveInput.seedHistory ?? (source === "sample");
    const previousAds = seedHistory ? seedPreviousAdHistory(adTargets, source) : [];
    const allAds = [...previousAds, ...adTargets];
    const scopedKeywordAssets = keywordAssets.map((item) => ({ ...item, storeId, runId: run.id }));

    upsertStore(storeId, stringOr(effectiveInput.storeName, "Amazon US 店铺"), marketplace, currency, source, effectiveInput);
    persistActiveAmazonStoreId(storeId);

    for (const item of listings) insertListingSnapshot(item);
    for (const item of allAds) insertAdTargetSnapshot(item);
    for (const item of inventory) insertInventorySnapshot(item);
    for (const item of businessReports) insertBusinessReportSnapshot(item);
    for (const item of scopedKeywordAssets) insertKeywordAsset(item);
    insertAmazonSearchTermSnapshots(searchTerms);
    insertAmazonReviewSnapshots(reviews);
    for (const item of artifacts) insertRawArtifact(item);

    run.status = "succeeded";
    run.finishedAt = new Date().toISOString();
    run.snapshotCounts = {
      listings: listings.length,
      adTargets: allAds.length,
      inventory: inventory.length,
      businessReports: businessReports.length,
      searchTerms: searchTerms.length,
      reviews: reviews.length
    };
    run.storeId = storeId;
    run.marketplace = marketplace;
    run.source = source;
    run.reportKinds = reportKinds;
    run.keywordAssetCount = scopedKeywordAssets.length;
    run.coverageStatus = coverage.coverageStatus;
    run.decisionReady = coverage.decisionReady;
    run.missingRequiredKinds = coverage.missingRequiredKinds;
    run.missingOperationalKinds = coverage.missingOperationalKinds;
    run.summary = `采集完成：Listing ${listings.length} 条，Targeting ${allAds.length} 条，Search Term ${searchTerms.length} 行 / 资产 ${keywordAssets.length} 条，Review/Q&A ${reviews.length} 条，库存 ${inventory.length} 条，Business Reports ${businessReports.length} 条；核心决策${coverage.decisionReady ? "已就绪" : `未就绪（缺少 ${coverage.missingRequiredKinds.join(" / ") || "未知"}）`}；运营覆盖 ${coverage.coverageStatus}。`;
    updateRun(run);
    if (ziniaoCollectionStarted) setZiniaoSessionStatus("ready", run.summary);
    for (const warning of run.errors) {
      emitEvent({ type: "log", message: warning, runId: run.id, phase: "collect", level: "warning" });
    }
    emitEvent({ type: "log", message: run.summary, runId: run.id, phase: "collect", level: run.errors.length || coverage.coverageStatus !== "complete" ? "warning" : "info" });
    return {
      run,
      listings,
      adTargets: allAds,
      inventory,
      businessReports,
      keywordAssets: scopedKeywordAssets,
      searchTerms,
      reviews,
      reportKinds,
      mode: source,
      message: source === "sample" ? "已显式生成样例快照，用于测试闭环。" : "真实/导入数据已保存为历史快照。"
    };
  } catch (error) {
    run.status = "failed";
    run.finishedAt = new Date().toISOString();
    const message = error instanceof Error ? error.message : String(error);
    run.errors.push(message);
    run.summary = `采集失败：${message}`;
    updateRun(run);
    if (ziniaoCollectionStarted) setZiniaoSessionStatus("ready", run.summary);
    emitEvent({ type: "log", message: run.summary, runId: run.id, phase: "collect", level: "error" });
    throw error;
  }
}

export type AmazonAiRunOptions = {
  useProvider?: boolean;
  maxRetries?: number;
  timeoutMs?: number;
};

export async function analyzeAmazonMonitor(
  storeId?: string,
  options: AmazonAiRunOptions = {}
): Promise<AmazonMonitorAnalysisResult> {
  const config = getAmazonMonitorConfig();
  const snapshots = getAmazonSnapshots(storeId);
  const scopedStoreId = storeId || inferSnapshotStoreId(snapshots) || getActiveAmazonStoreId();
  const candidateRecommendations = buildRuleRecommendations(snapshots, config);
  const recommendations = suppressRepeatedBidRecommendations(candidateRecommendations, config.executionMode);
  const keywordAssets = buildKeywordAssets(snapshots.adTargets, config);
  const suppressedCount = candidateRecommendations.length - recommendations.length;
  let summary = `规则分析完成：${recommendations.length} 条当前建议，${keywordAssets.length} 个关键词资产${suppressedCount > 0 ? `，已抑制 ${suppressedCount} 条重复竞价建议` : ""}。`;
  let mode: AmazonMonitorAnalysisResult["mode"] = "rules";

  const runtime = getProviderRuntime();
  if (!runtime.mockMode && options.useProvider !== false) {
    try {
      const response = await createProviderClient(runtime.config, options).chat.completions.create({
        model: runtime.config.textModel,
        temperature: 0.2,
        max_tokens: 600,
        messages: [{ role: "user", content: buildMonitorPrompt(snapshots, recommendations, config) }]
      });
      const text = response.choices[0]?.message?.content?.trim();
      if (text) {
        summary = text.slice(0, 900);
        mode = "api";
      }
    } catch (error) {
      const failure = classifyProviderError(error);
      emitEvent({ type: "log", phase: "provider", level: "warning", message: `${failure.message} 店铺诊断已回退到本地规则。` });
      mode = "rules";
    }
  }

  if (scopedStoreId) db.prepare("DELETE FROM recommendations WHERE store_id = ? AND status = 'open'").run(scopedStoreId);
  for (const item of recommendations) insertRecommendation(item);
  for (const asset of keywordAssets) insertKeywordAsset({ ...asset, storeId: scopedStoreId });

  return { mode, summary, recommendations, keywordAssets };
}

export async function optimizeAmazonAds(
  storeId?: string,
  options: AmazonAiRunOptions = {}
): Promise<AmazonAdOptimizationReport> {
  const config = getAmazonMonitorConfig();
  const snapshots = getAmazonSnapshots(storeId);
  const baseReport = buildRuleAdOptimizationReport(snapshots, config);
  const runtime = getProviderRuntime();

  if (runtime.mockMode || options.useProvider === false) {
    return baseReport;
  }

  try {
    const response = await createProviderClient(runtime.config, options).chat.completions.create({
      model: runtime.config.textModel,
      temperature: 0.2,
      max_tokens: 2_500,
      messages: [{ role: "user", content: buildAdOptimizerPrompt(snapshots, baseReport, config) }]
    });
    const parsed = parseJson<Partial<AmazonAdOptimizationReport>>(response.choices[0]?.message?.content || "", {});
    const normalized = normalizeAdOptimizationReport({ ...baseReport, ...parsed, mode: "api", precisionMetrics: baseReport.precisionMetrics });
    normalized.bidAdjustments = enforceLocalBidAutomationBoundary(normalized.bidAdjustments, baseReport.bidAdjustments);
    normalized.keywordActions = normalized.keywordActions.map(forceHumanConfirmation);
    normalized.conversionActions = normalized.conversionActions.map(forceHumanConfirmation);
    normalized.budgetGuidance = normalized.budgetGuidance.map(forceHumanConfirmation);
    return normalized;
  } catch (error) {
    const failure = classifyProviderError(error);
    emitEvent({ type: "log", phase: "provider", level: "warning", message: `${failure.message} 广告优化已回退到本地规则。` });
    return baseReport;
  }
}

export function getAmazonSnapshots(storeId?: string): AmazonSnapshotsResult {
  const scopedStoreId = storeId || getActiveAmazonStoreId();
  const inScope = <T extends { storeId: string }>(items: T[]) => scopedStoreId ? items.filter((item) => item.storeId === scopedStoreId) : [];
  const actions = listAutomationActions(scopedStoreId);
  const adTargets = inScope(listAdTargetSnapshots());
  const knownAdIds = new Set(adTargets.map((item) => item.id));
  for (const action of actions) {
    if (!action.sourceSnapshotId || knownAdIds.has(action.sourceSnapshotId)) continue;
    const source = getAdSnapshotById(action.sourceSnapshotId);
    if (!source || source.storeId !== scopedStoreId) continue;
    adTargets.push(source);
    knownAdIds.add(source.id);
  }
  return {
    config: getAmazonMonitorConfig(),
    listings: inScope(listListingSnapshots()),
    adTargets,
    inventory: inScope(listInventorySnapshots()),
    businessReports: inScope(listBusinessReportSnapshots()),
    runs: listMonitorRuns(scopedStoreId),
    actions,
    keywordAssets: listKeywordAssets(scopedStoreId),
    reviews: scopedStoreId ? listAmazonReviewSnapshots(scopedStoreId) : []
  };
}

export function getAmazonReviewInsights(
  requestedStoreId?: string,
  requestedWindowDays: unknown = 90,
  now = new Date()
): AmazonReviewInsightsResult {
  const storeId = requestedStoreId || getActiveAmazonStoreId();
  const store = listAmazonStores(true).find((item) => item.id === storeId);
  return getPersistedAmazonReviewInsights({
    storeId,
    marketplace: store?.marketplace || getAmazonMonitorConfig().marketplace,
    windowDays: requestedWindowDays,
    timeZone: getAmazonMonitorConfig().marketplaceTimeZone,
    now
  });
}

export function importAmazonReviews(input: AmazonReviewImportInput): AmazonReviewImportResult {
  const store = listAmazonStores(true).find((item) => item.id === input.storeId);
  if (!store) throw new Error(`Amazon 店铺 ${input.storeId} 不存在，请先完成店铺采集或选择已有店铺。`);
  return importAmazonReviewCsv({
    ...input,
    marketplace: input.marketplace || store?.marketplace || getAmazonMonitorConfig().marketplace,
    source: "csv"
  });
}

export function getActiveAmazonStoreId() {
  return getAmazonStoreContext().activeStoreId;
}

export function getAmazonKeywordOpportunities(requestedStoreId?: string): AmazonKeywordOpportunityResult {
  const storeId = requestedStoreId || getActiveAmazonStoreId();
  const marketplace = listAmazonStores(true).find((store) => store.id === storeId)?.marketplace || getAmazonMonitorConfig().marketplace;
  return getPersistedAmazonKeywordOpportunityMatrix({
    storeId,
    marketplace,
    resolveConfig: (scopedStoreId, asin) => resolveAmazonMonitorConfig(scopedStoreId, asin)
  });
}

export function getAmazonConversionRootCauses(
  requestedStoreId?: string,
  requestedWindowDays: unknown = 7,
  now = new Date()
): AmazonConversionRootCauseResult {
  const storeId = requestedStoreId || getActiveAmazonStoreId();
  return buildAmazonConversionRootCauseMatrix(
    getAmazonKeywordOpportunities(storeId),
    getAmazonAsinDiagnostics(storeId, requestedWindowDays, now),
    now,
    getAmazonReviewInsights(storeId, 30, now)
  );
}

export function listAmazonStores(includeArchived = false): AmazonStoreRecord[] {
  const rows = db.prepare(`
    SELECT id, name, marketplace, currency, source, last_collected_at, archived_at, updated_at
    FROM amazon_stores
    ${includeArchived ? "" : "WHERE archived_at IS NULL"}
    ORDER BY COALESCE(NULLIF(last_collected_at, ''), updated_at) DESC
  `).all() as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: String(row.id),
    name: String(row.name),
    marketplace: String(row.marketplace),
    currency: String(row.currency),
    source: normalizeStoreSource(row.source),
    lastCollectedAt: String(row.last_collected_at || row.updated_at),
    archivedAt: row.archived_at ? String(row.archived_at) : null,
    updatedAt: String(row.updated_at)
  }));
}

export function getAmazonStoreContext(): AmazonStoreContext {
  const session = getZiniaoSession();
  const allStores = listAmazonStores(true);
  const stores = allStores.filter((item) => !item.archivedAt);
  const archivedStores = allStores.filter((item) => Boolean(item.archivedAt));
  if (["ready", "collecting", "executing", "amazon_login_required"].includes(session.status)) {
    const sessionStoreId = session.browserId || session.browserOauth;
    if (sessionStoreId) {
      if (!stores.some((item) => item.id === sessionStoreId)) {
        stores.unshift({
          id: sessionStoreId,
          name: session.browserName || "当前紫鸟店铺",
          marketplace: session.marketplace || "Amazon US",
          currency: "USD",
          source: "ziniao-page",
          lastCollectedAt: session.updatedAt,
          archivedAt: null,
          updatedAt: session.updatedAt
        });
      }
      return { stores, archivedStores, activeStoreId: sessionStoreId, selectionMode: "ziniao-session", lockedBySession: true, sessionStoreId };
    }
  }
  const selectedStoreId = readPersistedActiveAmazonStoreId();
  if (selectedStoreId && stores.some((item) => item.id === selectedStoreId)) {
    return { stores, archivedStores, activeStoreId: selectedStoreId, selectionMode: "selected", lockedBySession: false, sessionStoreId: "" };
  }
  const latestStoreId = stores[0]?.id || "";
  return {
    stores,
    archivedStores,
    activeStoreId: latestStoreId,
    selectionMode: latestStoreId ? "latest" : "none",
    lockedBySession: false,
    sessionStoreId: ""
  };
}

export function setActiveAmazonStore(storeId: string): AmazonStoreContext {
  const normalized = storeId.trim();
  if (!normalized) throw new Error("请选择有效的 Amazon 店铺。");
  const current = getAmazonStoreContext();
  if (current.lockedBySession && current.sessionStoreId !== normalized) {
    throw new Error(`紫鸟会话已锁定店铺 ${current.sessionStoreId}，请断开会话后再切换数据店铺。`);
  }
  if (!current.stores.some((item) => item.id === normalized)) {
    throw new Error(`Amazon 店铺不存在：${normalized}`);
  }
  persistActiveAmazonStoreId(normalized);
  return getAmazonStoreContext();
}

export function setAmazonStoreArchived(storeId: string, archived: boolean): AmazonStoreContext {
  const normalized = storeId.trim();
  if (!normalized) throw new Error("请选择有效的 Amazon 店铺。");
  const store = listAmazonStores(true).find((item) => item.id === normalized);
  if (!store) throw new Error(`Amazon 店铺不存在：${normalized}`);

  const session = getZiniaoSession();
  const sessionStoreId = session.browserId || session.browserOauth;
  if (archived && ["ready", "collecting", "executing", "amazon_login_required"].includes(session.status) && sessionStoreId === normalized) {
    throw new Error("当前紫鸟会话正在使用此店铺，请先断开会话再隐藏。");
  }

  const changedAt = new Date().toISOString();
  db.prepare("UPDATE amazon_stores SET archived_at = ?, updated_at = ? WHERE id = ?")
    .run(archived ? changedAt : null, changedAt, normalized);
  if (archived && readPersistedActiveAmazonStoreId() === normalized) {
    const replacement = listAmazonStores().find((item) => item.id !== normalized)?.id || "";
    persistActiveAmazonStoreId(replacement);
  }
  return getAmazonStoreContext();
}

function inferSnapshotStoreId(snapshots: AmazonSnapshotsResult) {
  return snapshots.listings[0]?.storeId
    || snapshots.adTargets[0]?.storeId
    || snapshots.inventory[0]?.storeId
    || snapshots.businessReports[0]?.storeId
    || "";
}

export function listRecommendations(status?: string, storeId?: string): AmazonRecommendation[] {
  const scopedStoreId = storeId || getActiveAmazonStoreId();
  if (!scopedStoreId) return [];
  const rows = status
    ? db.prepare("SELECT * FROM recommendations WHERE store_id = ? AND status = ? ORDER BY created_at DESC").all(scopedStoreId, status)
    : db.prepare("SELECT * FROM recommendations WHERE store_id = ? ORDER BY created_at DESC").all(scopedStoreId);
  return (rows as RecommendationRow[]).map(mapRecommendation);
}

type AmazonExecutionMode = AmazonMonitorConfig["executionMode"];

type ActionAttempt = {
  status: string;
  executionMode: AmazonExecutionMode | "legacy";
};

function suppressRepeatedBidRecommendations(
  recommendations: AmazonRecommendation[],
  executionMode: AmazonExecutionMode
) {
  return recommendations.filter((recommendation) => (
    !recommendation.allowAutoApply
    || !recommendation.sourceSnapshotId
    || !getActionOneShotBlock(recommendation, executionMode)
  ));
}

function getActionOneShotBlock(
  recommendation: AmazonRecommendation,
  executionMode: AmazonExecutionMode
): string | null {
  if (!recommendation.sourceSnapshotId) return null;
  const attempts = listActionAttempts(recommendation);
  const terminalAttempt = attempts.find((attempt) => ["applied", "verification_failed", "failed", "blocked"].includes(attempt.status));
  if (terminalAttempt) {
    return `该采集快照已经产生 ${terminalAttempt.status} 终态，必须重新采集并分析后才能再次执行。`;
  }
  if (executionMode === "dry-run" && attempts.some((attempt) => attempt.executionMode === "dry-run")) {
    return "该采集快照已经完成 dry-run 演练，禁止重复记录；切换 Live 前请人工复核。";
  }
  if (executionMode === "live" && attempts.some((attempt) => attempt.executionMode === "live")) {
    return "该采集快照已经发起过 Live 写回，必须重新采集并分析后才能再次执行。";
  }
  return null;
}

function listActionAttempts(recommendation: AmazonRecommendation): ActionAttempt[] {
  if (!recommendation.sourceSnapshotId) return [];
  const rows = db.prepare(`
    SELECT actions.status, actions.execution_mode
    FROM automation_actions actions
    LEFT JOIN recommendations source_recommendation
      ON source_recommendation.id = actions.recommendation_id
    WHERE COALESCE(NULLIF(actions.store_id, ''), source_recommendation.store_id) = @storeId
      AND COALESCE(actions.source_snapshot_id, source_recommendation.source_snapshot_id) = @sourceSnapshotId
      AND COALESCE(NULLIF(actions.rule, ''), source_recommendation.rule_code) = @ruleCode
    UNION ALL
    SELECT claims.action_status AS status, claims.execution_mode
    FROM automation_action_claims claims
    WHERE claims.source_snapshot_id = @sourceSnapshotId
      AND claims.rule_code = @ruleCode
  `).all({
    storeId: recommendation.storeId,
    sourceSnapshotId: recommendation.sourceSnapshotId,
    ruleCode: recommendation.ruleCode
  }) as Array<Record<string, unknown>>;

  const unique = new Map<string, ActionAttempt>();
  for (const row of rows) {
    const status = String(row.status || "claimed");
    const storedMode = String(row.execution_mode || "");
    const executionMode: ActionAttempt["executionMode"] = storedMode === "dry-run" || storedMode === "live"
      ? storedMode
      : status === "dry-run"
        ? "dry-run"
        : ["applied", "verification_failed", "failed"].includes(status)
          ? "live"
          : "legacy";
    unique.set(`${status}:${executionMode}`, { status, executionMode });
  }
  return [...unique.values()];
}

export function previewAmazonRecommendation(id: string): AmazonActionPreview {
  const recommendation = getRecommendation(id);
  if (!recommendation) {
    return { allowed: false, message: "建议不存在", recommendation: null, originalValue: 0, newValue: 0, executionMode: getAmazonMonitorConfig().executionMode };
  }
  const activeStoreId = getActiveAmazonStoreId();
  if (!recommendation.storeId || recommendation.storeId !== activeStoreId) {
    return { allowed: false, message: "建议不属于当前店铺，已阻止执行。", recommendation, originalValue: Number(recommendation.originalValue || 0), newValue: Number(recommendation.recommendedValue || 0), executionMode: getAmazonMonitorConfig().executionMode };
  }
  if (recommendation.type !== "ads" || !recommendation.allowAutoApply) {
    return { allowed: false, message: "自动执行边界拒绝：第一版只允许规则标记的广告竞价微调。", recommendation, originalValue: Number(recommendation.originalValue || 0), newValue: Number(recommendation.recommendedValue || 0), executionMode: getAmazonMonitorConfig().executionMode };
  }
  if (recommendation.requiresHumanConfirmation && recommendation.ruleCode !== "ADS_BID_GUARDED") {
    return { allowed: false, message: "该建议需要人工确认，不能自动执行。", recommendation, originalValue: Number(recommendation.originalValue || 0), newValue: Number(recommendation.recommendedValue || 0), executionMode: getAmazonMonitorConfig().executionMode };
  }
  const original = Number(recommendation.originalValue || 0);
  const next = Number(recommendation.recommendedValue || 0);
  const sourceAd = getAdSnapshotById(recommendation.sourceSnapshotId);
  if (!sourceAd) {
    return { allowed: false, message: "缺少广告原始快照。", recommendation, originalValue: original, newValue: next, executionMode: getAmazonMonitorConfig().executionMode };
  }
  const storeMetrics = getAmazonMetrics(sourceAd.storeId);
  if (storeMetrics.totalSales > 0 && storeMetrics.adSales > storeMetrics.totalSales) {
    return {
      allowed: false,
      message: `店铺级数据质量阻断：广告销售额 ${storeMetrics.adSales.toFixed(2)} 高于总销售额 ${storeMetrics.totalSales.toFixed(2)}，请核对同一归因窗口后重新采集。`,
      recommendation,
      originalValue: original,
      newValue: next,
      executionMode: getAmazonMonitorConfig().executionMode
    };
  }
  const config = resolveAmazonMonitorConfig(sourceAd.storeId, sourceAd.asin);
  const oneShotBlock = getActionOneShotBlock(recommendation, config.executionMode);
  if (oneShotBlock) {
    return { allowed: false, message: oneShotBlock, recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
  }
  const snapshots = getAmazonSnapshots(sourceAd.storeId);
  const cooldown = buildAmazonBidCooldownGuard(snapshots, sourceAd, config, new Date(), resolveAmazonMonitorConfig);
  if (cooldown.blocked) {
    return { allowed: false, message: cooldown.message, recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
  }
  const sourceGuard = buildBidGuard(snapshots, sourceAd, config);
  if (sourceGuard.adSnapshotFresh === false) {
    return { allowed: false, message: sourceGuard.freshnessMessage || "广告快照已过期，请重新采集和分析。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
  }
  if (sourceGuard.collectionDecisionReady === false) {
    return { allowed: false, message: sourceGuard.coverageMessage || "来源采集批次缺少核心决策报表，请完成采集后重新分析。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
  }
  if (sourceGuard.adSnapshotTraceable === false) {
    return { allowed: false, message: sourceGuard.batchMessage || "广告快照缺少采集批次标识，请重新采集和分析。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
  }
  if (config.executionMode === "live") {
    if (sourceAd.source !== "ziniao-page") {
      return { allowed: false, message: `Live 写回只接受当前紫鸟真实采集快照；当前数据来源为 ${sourceAd.source}，仅可用于诊断和 Dry-run。`, recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
    }
    if (!config.autoBidEnabled) {
      return { allowed: false, message: "自动调价开关已关闭，已阻止 Live 写回。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
    }
    const session = getZiniaoSession();
    if (session.status !== "ready") {
      return { allowed: false, message: "Amazon 店铺会话未就绪，已阻止 Live 写回。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
    }
    if (session.readOnlyMode) {
      return { allowed: false, message: "当前紫鸟会话为只读采集模式，必须断开后以受控写回权限重新连接。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
    }
  }
  const maxDelta = original * config.maxBidChangePercent + 0.000001;
  if (!original || !next || Math.abs(next - original) > maxDelta) {
    return { allowed: false, message: `自动执行边界拒绝：调价幅度超过 ${(config.maxBidChangePercent * 100).toFixed(1)}% 或原值异常。`, recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
  }
  const latestAd = getLatestAdSnapshot(sourceAd.storeId, sourceAd.targetId);
  if (!latestAd || Math.abs(latestAd.currentBid - original) > 0.011) {
    return { allowed: false, message: "最新广告快照竞价与建议原值不一致，需要重新采集和分析。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
  }
  if (latestAd.id !== sourceAd.id || latestAd.runId !== sourceAd.runId) {
    return { allowed: false, message: "广告目标已有更新的采集批次，旧建议已失效；请基于最新数据重新运行分析。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
  }
  if (!/正在投放|enabled|active|投放中/i.test(latestAd.state)) {
    return { allowed: false, message: "该广告目标当前不是正在投放状态。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
  }
  const latestGuard = buildBidGuard(snapshots, latestAd, config);
  if (latestGuard.adSnapshotFresh === false) {
    return { allowed: false, message: latestGuard.freshnessMessage || "最新广告快照已过期，请重新采集和分析。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
  }
  if (latestGuard.adSnapshotTraceable === false) {
    return { allowed: false, message: latestGuard.batchMessage || "最新广告快照缺少采集批次标识，请重新采集和分析。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
  }
  if (latestGuard.collectionDecisionReady === false) {
    return { allowed: false, message: latestGuard.coverageMessage || "最新采集批次缺少核心决策报表，请完成采集后重新分析。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
  }
  if (next > original) {
    const guard = latestGuard;
    if (guard.supportingSnapshotsFresh === false) {
      return { allowed: false, message: guard.freshnessMessage || "Listing、库存或 Business Reports 快照已过期，禁止自动加价。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
    }
    if (guard.supportingSnapshotsSameRun === false) {
      return { allowed: false, message: guard.batchMessage || "Listing、库存或 Business Reports 与广告不属于同一次采集，禁止自动加价。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
    }
    if (guard.listingActive === false || guard.buyBoxWon === false || guard.inventorySafe === false || guard.costComplete === false) {
      return { allowed: false, message: "Listing、Buy Box、库存或成本完整度未通过，禁止自动加价。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
    }
    const knownNonAdCost = buildKnownNonAdCostResolver(snapshots, config)(sourceAd);
    const safeBidCeiling = calculateSafeBidCeiling(sourceAd, knownNonAdCost, config);
    if (safeBidCeiling !== null && next > safeBidCeiling + 0.000001) {
      return { allowed: false, message: `建议竞价 ${next.toFixed(2)} 超过安全上限 ${safeBidCeiling.toFixed(2)}。`, recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
    }
  }
  return { allowed: true, message: config.executionMode === "live" ? "规则校验通过，可进入紫鸟页面写回。" : "规则校验通过，当前仅执行 dry-run。", recommendation, originalValue: original, newValue: next, executionMode: config.executionMode };
}

export async function previewAmazonRecommendationPage(id: string): Promise<AmazonActionPreview> {
  const preview = previewAmazonRecommendation(id);
  if (!preview.allowed || !preview.recommendation || preview.executionMode === "dry-run") {
    return { ...preview, pagePreflight: null };
  }
  try {
    requireWritableZiniaoSession();
    const sourceAd = getAdSnapshotById(preview.recommendation.sourceSnapshotId);
    if (!sourceAd) return { ...preview, allowed: false, message: "缺少广告原始快照。", pagePreflight: null };
    const pagePreflight = await inspectBidTargetThroughAmazonPage({
      targetId: sourceAd.targetId,
      targetText: sourceAd.targetText,
      expectedBid: preview.originalValue
    });
    return {
      ...preview,
      allowed: pagePreflight.ready,
      message: pagePreflight.ready
        ? `${preview.message} ${pagePreflight.message}`
        : `Amazon Ads 页面预检未通过：${pagePreflight.message}`,
      pagePreflight
    };
  } catch (error) {
    return {
      ...preview,
      allowed: false,
      message: `Amazon Ads 页面预检未通过：${error instanceof Error ? error.message : String(error)}`,
      pagePreflight: null
    };
  }
}

export async function applyAmazonRecommendation(id: string, operator = "local-operator"): Promise<AmazonAutomationAction> {
  let preview = previewAmazonRecommendation(id);
  if (!preview.allowed || !preview.recommendation) return blockedAction(id, preview.message, operator, preview.recommendation || undefined);
  if (!isWorkflowControlEnabled()) return blockedAction(id, "总控已关闭，竞价写回已阻止。", operator, preview.recommendation);
  const now = new Date().toISOString();
  if (preview.executionMode === "dry-run") {
    const action: AmazonAutomationAction = {
      id: randomUUID(), recommendationId: id, actionType: "bid-adjustment", status: "dry-run",
      storeId: preview.recommendation.storeId, sourceSnapshotId: preview.recommendation.sourceSnapshotId,
      executionMode: "dry-run",
      originalValue: preview.originalValue, newValue: preview.newValue, rule: preview.recommendation.ruleCode,
      beforeScreenshot: null, afterScreenshot: null, resultMessage: "规则校验通过并记录为 dry-run；未修改 Amazon 后台。",
      operator, createdAt: now, appliedAt: now, runId: null, verificationJson: JSON.stringify(preview)
    };
    const persisted = db.transaction(() => {
      if (!claimActionAttempt(preview.recommendation!, "dry-run", action)) return false;
      insertAutomationAction(action);
      db.prepare("UPDATE recommendations SET status = 'skipped' WHERE id = ?").run(id);
      return true;
    })();
    if (!persisted) return duplicateActionResult(preview.recommendation, "dry-run", operator);
    return action;
  }

  preview = await previewAmazonRecommendationPage(id);
  if (!preview.allowed || !preview.recommendation) {
    return blockedAction(id, preview.message, operator, preview.recommendation || undefined);
  }

  const pagePreflight = preview.pagePreflight;
  const finalPreview = previewAmazonRecommendation(id);
  if (!finalPreview.allowed || !finalPreview.recommendation) {
    return blockedAction(id, `最终提交前复检未通过：${finalPreview.message}`, operator, finalPreview.recommendation || preview.recommendation);
  }
  const recommendation = finalPreview.recommendation;
  preview = { ...finalPreview, recommendation, pagePreflight };

  const session = requireWritableZiniaoSession();
  const actionId = randomUUID();
  if (!claimActionAttempt(recommendation, "live", {
    id: actionId,
    status: "claimed"
  })) {
    return duplicateActionResult(recommendation, "live", operator);
  }
  setZiniaoSessionStatus("executing", `正在写回广告目标 ${recommendation.targetId || ""} 的竞价。`);
  try {
    const sourceAd = getAdSnapshotById(recommendation.sourceSnapshotId);
    if (!sourceAd) throw new Error("广告原始快照已丢失。");
    const result = await applyBidThroughAmazonPage({
      runId: session.id,
      actionId,
      targetId: sourceAd.targetId,
      targetText: sourceAd.targetText,
      expectedBid: preview.originalValue,
      newBid: preview.newValue
    });
    const action: AmazonAutomationAction = {
      id: actionId, recommendationId: id, actionType: "bid-adjustment",
      storeId: recommendation.storeId, sourceSnapshotId: recommendation.sourceSnapshotId,
      executionMode: "live",
      status: result.verified ? "applied" : "verification_failed",
      originalValue: preview.originalValue, newValue: preview.newValue, rule: recommendation.ruleCode,
      beforeScreenshot: result.beforeScreenshot, afterScreenshot: result.afterScreenshot,
      resultMessage: result.verified ? `Amazon 竞价已写回并回读确认：${result.actualBid.toFixed(2)}。` : `页面已提交，但回读值 ${result.actualBid} 与目标值不一致。`,
      operator, createdAt: now, appliedAt: new Date().toISOString(), runId: session.id, verificationJson: JSON.stringify(result)
    };
    insertAutomationAction(action);
    updateActionClaim(action);
    db.prepare("UPDATE recommendations SET status = ? WHERE id = ?").run(action.status === "applied" ? "applied" : "skipped", id);
    setZiniaoSessionStatus("ready", action.resultMessage);
    emitEvent({ type: "log", message: action.resultMessage, runId: session.id, phase: "bid-write", level: action.status === "applied" ? "info" : "error" });
    return action;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const action: AmazonAutomationAction = {
      id: actionId, recommendationId: id, actionType: "bid-adjustment", status: "failed",
      storeId: recommendation.storeId, sourceSnapshotId: recommendation.sourceSnapshotId,
      executionMode: "live",
      originalValue: preview.originalValue, newValue: preview.newValue, rule: recommendation.ruleCode,
      beforeScreenshot: null, afterScreenshot: null, resultMessage: `竞价写回失败：${message}`,
      operator, createdAt: now, appliedAt: null, runId: session.id, verificationJson: JSON.stringify({ error: message })
    };
    insertAutomationAction(action);
    updateActionClaim(action);
    db.prepare("UPDATE recommendations SET status = 'skipped' WHERE id = ?").run(id);
    setZiniaoSessionStatus("ready", action.resultMessage);
    emitEvent({ type: "log", message: action.resultMessage, runId: session.id, phase: "bid-write", level: "error" });
    return action;
  }
}

export function buildRuleRecommendations(snapshots: AmazonSnapshotsResult, config: AmazonMonitorConfig, nowDate = new Date()): AmazonRecommendation[] {
  const now = new Date().toISOString();
  const items: AmazonRecommendation[] = [];
  const knownNonAdCostForAd = buildKnownNonAdCostResolver(snapshots, config);
  const actionImpact = buildAmazonActionImpactReviews(snapshots, config, nowDate, resolveAmazonMonitorConfig);
  const storeIds = new Set([
    ...snapshots.listings.map((item) => item.storeId),
    ...snapshots.adTargets.map((item) => item.storeId),
    ...snapshots.inventory.map((item) => item.storeId),
    ...snapshots.businessReports.map((item) => item.storeId)
  ].filter(Boolean));
  for (const storeId of storeIds) {
    const freshness = buildAmazonSnapshotFreshness(snapshots, config, nowDate, storeId);
    if (freshness.staleKinds.length > 0) {
      const adsStale = freshness.staleKinds.includes("广告");
      items.push(makeRecommendation(
        storeId,
        adsStale ? "ads" : "listing",
        adsStale ? "P0" : "P1",
        "*",
        "*",
        "运营快照已过期",
        freshness.message,
        "重新连接紫鸟并采集 Listing、广告、库存和 Business Reports；过期数据仅供查看，不参与自动调价。",
        "恢复可验证的决策数据窗口",
        adsStale ? "高" : "中",
        false,
        true,
        "SNAPSHOT_STALE"
      ));
    }
    const batch = buildAmazonSnapshotBatchConsistency(snapshots, storeId);
    if (freshness.staleKinds.length === 0 && batch.missingKinds.length === 0 && !batch.allRequiredCoherent) {
      items.push(makeRecommendation(
        storeId,
        "ads",
        "P0",
        "*",
        "*",
        "采集批次不一致",
        batch.message,
        "执行一次包含 Listing、Targeting、库存和 Business Reports 的完整采集；不同批次数据只用于人工诊断。",
        "避免跨批次指标污染和错误加价",
        "高",
        false,
        true,
        "SNAPSHOT_BATCH_MISMATCH"
      ));
    }
  }
  for (const listing of latestCurrentByKey(snapshots.listings, (item) => `${item.storeId}:${item.asin}:${item.sku}`)) {
    if (listing.status && !/active|在线|正常/i.test(listing.status)) {
      items.push(makeRecommendation(listing.storeId, "listing", "P0", listing.asin, listing.sku, "Listing 状态异常", `状态=${listing.status}`, "人工检查是否被抑制、下架或审核中。", "恢复可售状态", "高", false, true, "LISTING_STATUS", listing.id));
    }
    if (!/won|有|yes|true/i.test(listing.buyBoxStatus)) {
      items.push(makeRecommendation(listing.storeId, "listing", "P1", listing.asin, listing.sku, "Buy Box 可能丢失", `Buy Box=${listing.buyBoxStatus || "未知"}`, "人工检查价格、配送、库存和账号健康。", "恢复转化入口", "中", false, true, "BUY_BOX_CHECK", listing.id));
    }
    if (listing.imageCount < 7 || !/active|已启用|yes/i.test(listing.aplusStatus)) {
      items.push(makeRecommendation(listing.storeId, "listing", "P1", listing.asin, listing.sku, "图片/A+ 资产不足", `图片数=${listing.imageCount}，A+=${listing.aplusStatus}`, "补齐主图、副图、尺寸图、场景图、对比图、安装图和 A+。", "提升转化率", "中", false, true, "LISTING_CREATIVE_GAP", listing.id));
    }
  }

  const latestAds = latestCurrentByKey(snapshots.adTargets, (item) => `${item.storeId}:${item.targetId}`);
  for (const ad of latestAds) {
    const effectiveConfig = resolveAmazonMonitorConfig(ad.storeId, ad.asin, config);
    const decision = applyActionImpactCooldown(
      evaluateBidAutomation(ad, snapshots.adTargets, effectiveConfig, knownNonAdCostForAd(ad), buildBidGuard(snapshots, ad, effectiveConfig, nowDate), nowDate),
      resolveAmazonBidCooldownGuard(actionImpact, ad)
    );
    if (decision.issue) {
      items.push({
        id: randomUUID(),
        storeId: ad.storeId,
        type: "ads",
        priority: decision.priority,
        asin: ad.asin,
        sku: ad.sku,
        targetId: ad.targetId,
        issue: decision.issue,
        evidence: decision.evidence,
        recommendedAction: decision.recommendedAction,
        expectedImpact: decision.expectedImpact,
        riskLevel: decision.riskLevel,
        allowAutoApply: decision.allowAutoApply,
        requiresHumanConfirmation: !decision.allowAutoApply,
        originalValue: ad.currentBid,
        recommendedValue: decision.recommendedBid,
        ruleCode: decision.allowAutoApply ? "ADS_BID_GUARDED" : decision.ruleCode,
        status: "open",
        sourceSnapshotId: ad.id,
        createdAt: now
      });
    }
  }

  const inventoryForecast = buildAmazonInventoryForecast(snapshots, 14, nowDate);
  for (const forecast of inventoryForecast.items) {
    const coverageEvidence = forecast.availableCoverageDays === null
      ? "可售覆盖不可计算"
      : `可售覆盖 ${forecast.availableCoverageDays.toFixed(1)} 天，总覆盖 ${forecast.totalCoverageDays?.toFixed(1) ?? "-"} 天`;
    const demandEvidence = `预测日销 ${forecast.forecastDailyDemand ?? "不可计算"}，补货周期 ${forecast.leadTimeDays ?? "缺失"} 天，置信度 ${forecast.confidence}`;
    const reorderEvidence = forecast.recommendedOrderDate && forecast.recommendedReorderQuantity !== null
      ? `建议下单日 ${forecast.recommendedOrderDate}，建议数量 ${forecast.recommendedReorderQuantity}`
      : "下单日期或建议数量不可计算";
    if (forecast.riskLevel === "P0") {
      items.push(makeRecommendation(
        forecast.storeId,
        "inventory",
        "P0",
        forecast.asin,
        forecast.sku,
        "预计断货早于补货到达",
        `${coverageEvidence}；${demandEvidence}；预计断货日 ${forecast.projectedStockoutDate || "未知"}；${reorderEvidence}`,
        `人工核对在途到达时间、运输方案和广告降速；${reorderEvidence}；系统不自动下采购单。`,
        "降低断货和广告浪费风险",
        "高",
        false,
        true,
        "INVENTORY_FORECAST_STOCKOUT",
        forecast.sourceInventorySnapshotId || undefined
      ));
    } else if (forecast.riskLevel === "P1") {
      const overstock = Number(forecast.totalCoverageDays || 0) > 120;
      items.push(makeRecommendation(
        forecast.storeId,
        "inventory",
        "P1",
        forecast.asin,
        forecast.sku,
        overstock ? "库存覆盖过高或现金占用偏高" : "库存已进入补货安全期",
        `${coverageEvidence}；${demandEvidence}；${reorderEvidence}`,
        overstock
          ? `人工复盘销量趋势、促销和后续采购节奏；${reorderEvidence}。`
          : `人工确认补货周期和在途计划；${reorderEvidence}；决定是否创建采购任务。`,
        overstock ? "降低现金占用" : "在断货前完成补货决策",
        "中",
        false,
        true,
        overstock ? "INVENTORY_FORECAST_OVERSTOCK" : "INVENTORY_FORECAST_REORDER",
        forecast.sourceInventorySnapshotId || undefined
      ));
    } else if (forecast.riskLevel === "UNKNOWN") {
      items.push(makeRecommendation(
        forecast.storeId,
        "inventory",
        "P1",
        forecast.asin,
        forecast.sku,
        "库存预测数据不完整",
        forecast.missingData.join("；") || "缺少库存预测所需字段",
        "补齐可售、在途、日销、补货周期和逐日 Business Reports 后重新预测。",
        "避免使用不完整数据做采购判断",
        "中",
        false,
        true,
        "INVENTORY_FORECAST_INCOMPLETE",
        forecast.sourceInventorySnapshotId || undefined
      ));
    }
  }

  const diagnosticRecommendationCodes = new Set([
    "ASIN_DATA_WINDOW_MISMATCH",
    "LISTING_ZERO_CONVERSION",
    "LISTING_CVR_BELOW_TARGET",
    "ASIN_AD_CVR_BELOW_TARGET",
    "ASIN_CTR_BELOW_TARGET",
    "ASIN_TACOS_ABOVE_LIMIT",
    "ASIN_PRODUCT_COST_ABOVE_LIMIT",
    "ASIN_TOTAL_COST_ABOVE_LIMIT"
  ]);
  const asinDiagnostics = buildAmazonAsinDiagnostics(snapshots, 7, nowDate);
  for (const diagnostic of asinDiagnostics.diagnostics) {
    for (const signal of diagnostic.signals) {
      if (!diagnosticRecommendationCodes.has(signal.code)) continue;
      items.push(makeRecommendation(
        diagnostic.storeId,
        signal.category === "conversion" || signal.category === "listing" ? "listing" : "ads",
        signal.priority,
        diagnostic.asin,
        diagnostic.sku,
        signal.issue,
        signal.evidence,
        signal.recommendedAction,
        signal.category === "cost" ? "守住利润和成本阈值" : "提升流量质量与 Listing 转化",
        signal.priority === "P0" ? "高" : "中",
        false,
        true,
        signal.code
      ));
    }
  }

  return items;
}

type BidGuardContext = {
  listingActive?: boolean;
  buyBoxWon?: boolean;
  inventorySafe?: boolean;
  costComplete?: boolean;
  adSnapshotFresh?: boolean;
  adSnapshotTraceable?: boolean;
  supportingSnapshotsFresh?: boolean;
  supportingSnapshotsSameRun?: boolean;
  collectionDecisionReady?: boolean;
  businessReportDailyGrain?: boolean;
  freshnessMessage?: string;
  batchMessage?: string;
  coverageMessage?: string;
  dataGrainMessage?: string;
};

type BidRuleMatch = "high-spend-no-conversion" | "high-acos" | "low-acos";

type BidAutomationDecision = {
  issue: string;
  evidence: string;
  recommendedAction: string;
  expectedImpact: string;
  riskLevel: string;
  priority: "P0" | "P1" | "P2";
  allowAutoApply: boolean;
  recommendedBid: number | null;
  ruleCode: string;
};

function applyActionImpactCooldown(
  decision: BidAutomationDecision,
  cooldown: AmazonBidCooldownGuard
): BidAutomationDecision {
  if (!decision.allowAutoApply || !cooldown.blocked || !cooldown.ruleCode || !cooldown.review) return decision;
  const priority = decision.priority === "P0" || cooldown.status === "degraded" ? "P0" : "P1";
  const evidence = [
    decision.evidence,
    cooldown.message,
    ...cooldown.review.evidence.slice(-2)
  ].filter(Boolean).join("；");
  return {
    ...decision,
    issue: `${decision.issue}（竞价效果冷却）`,
    evidence,
    recommendedAction: cooldown.status === "degraded"
      ? `${cooldown.message} ${cooldown.review.recommendation}`
      : cooldown.message,
    expectedImpact: "避免连续累积调价，保留可归因的前后效果窗口。",
    riskLevel: cooldown.status === "pending" ? "中" : "高",
    priority,
    allowAutoApply: false,
    ruleCode: cooldown.ruleCode
  };
}

export function evaluateBidAutomation(ad: AmazonAdTargetSnapshot, history: AmazonAdTargetSnapshot[], config: AmazonMonitorConfig, productCost?: number | null, guard: BidGuardContext = {}, nowDate = new Date()): BidAutomationDecision {
  const active = /正在投放|enabled|active|投放中/i.test(ad.state);
  if (!active || ad.currentBid <= 0) {
    return emptyDecision("ADS_NOT_ACTIVE");
  }
  const performance = deriveAdPerformance(ad);
  const matchedRule = classifyBidRule(ad, config);
  const dailyAttributionData = hasExplicitDailyAttributionDate(ad);
  const consecutive = matchedRule ? countConsecutiveRuleDays(ad, history, config, matchedRule, nowDate) : 0;
  const enoughHistory = consecutive >= config.requireConsecutiveDays;

  if (matchedRule === "high-spend-no-conversion") {
    return enforceDailyAttributionBoundary(ad, bidDecision(ad, config, "P0", "高花费无转化", `连续 ${consecutive} 天命中；点击 ${ad.clicks}，花费 ${ad.spend}，订单 0`, -1, enoughHistory, "降低无效点击浪费", productCost, guard), dailyAttributionData);
  }
  if (matchedRule === "high-acos") {
    return enforceDailyAttributionBoundary(ad, bidDecision(ad, config, "P1", "ACOS 高于目标", `连续 ${consecutive} 天命中；ACOS ${formatRate(performance.acos ?? 0)}，目标 ${formatRate(config.targetAcos)}`, -1, enoughHistory, "控制广告成本", productCost, guard), dailyAttributionData);
  }
  if (matchedRule === "low-acos") {
    return enforceDailyAttributionBoundary(ad, bidDecision(ad, config, "P2", "低 ACOS 且有稳定订单", `连续 ${consecutive} 天命中；ACOS ${formatRate(performance.acos ?? 0)}，订单 ${ad.orders}`, 1, enoughHistory, "扩大有效流量", productCost, guard), dailyAttributionData);
  }
  if (performance.ctr >= Math.max(0.06, config.minCtr) && ad.impressions < 100 && ad.orders > 0) {
    return {
      issue: "低曝光潜力词",
      evidence: `CTR ${formatRate(performance.ctr)}，曝光 ${ad.impressions}，订单 ${ad.orders}`,
      recommendedAction: "人工考虑提高预算或拆独立广告组；第一版不自动改预算。",
      expectedImpact: "提升潜力词曝光",
      riskLevel: "低",
      priority: "P2" as const,
      allowAutoApply: false,
      recommendedBid: null,
      ruleCode: "ADS_LOW_EXPOSURE"
    };
  }
  return emptyDecision("ADS_NO_RULE");
}

function classifyBidRule(ad: AmazonAdTargetSnapshot, config: AmazonMonitorConfig): BidRuleMatch | null {
  const performance = deriveAdPerformance(ad);
  if (ad.clicks >= config.minClicks && ad.orders === 0 && ad.spend >= config.minSpend) {
    return "high-spend-no-conversion";
  }
  if (ad.orders > 0 && performance.acos !== null && performance.acos > config.targetAcos) {
    return "high-acos";
  }
  if (ad.orders >= config.minOrdersForBidIncrease
    && performance.conversionRate >= config.minConversionRate
    && performance.acos !== null
    && performance.acos <= config.targetAcos * 0.65) {
    return "low-acos";
  }
  return null;
}

function bidDecision(ad: AmazonAdTargetSnapshot, config: AmazonMonitorConfig, priority: "P0" | "P1" | "P2", issue: string, evidence: string, direction: 1 | -1, enoughHistory: boolean, expectedImpact: string, productCost?: number | null, guard: BidGuardContext = {}) {
  const observedAcos = deriveAdPerformance(ad).acos;
  const ratio = direction > 0
    ? Math.min(0.05, config.maxBidChangePercent)
    : issue === "ACOS 高于目标" && observedAcos !== null
      ? Math.min(config.maxBidChangePercent, Math.max(0.03, 1 - config.targetAcos / observedAcos))
      : config.maxBidChangePercent;
  const proposed = roundMoney(ad.currentBid * (1 + direction * ratio));
  const safeBidCeiling = direction > 0 && ad.sales > 0 && ad.clicks > 0
    ? calculateSafeBidCeiling(ad, productCost ?? estimateProductCostFromGrossMargin(ad, config), config)
    : null;
  const blockedByCostCeiling = direction > 0 && safeBidCeiling !== null && safeBidCeiling <= ad.currentBid;
  const blockedByStaleSnapshot = guard.adSnapshotFresh === false || (direction > 0 && guard.supportingSnapshotsFresh === false);
  const blockedByBatchMismatch = guard.adSnapshotTraceable === false || (direction > 0 && guard.supportingSnapshotsSameRun === false);
  const blockedByCollectionCoverage = guard.collectionDecisionReady === false;
  const blockedByBusinessReportGrain = direction > 0 && guard.businessReportDailyGrain === false;
  const blockedByOperationalGuard = direction > 0 && (
    guard.listingActive === false || guard.buyBoxWon === false || guard.inventorySafe === false || guard.costComplete === false || blockedByBusinessReportGrain
  );
  const next = blockedByCostCeiling ? ad.currentBid : safeBidCeiling === null ? proposed : Math.min(proposed, safeBidCeiling);
  const withinConfiguredPercent = direction < 0 || safeBidCeiling === null || next > ad.currentBid;
  const allowAutoApply = Boolean(config.autoBidEnabled && enoughHistory && next > 0 && withinConfiguredPercent && !blockedByOperationalGuard && !blockedByStaleSnapshot && !blockedByBatchMismatch && !blockedByCollectionCoverage);
  return {
    issue,
    evidence: [evidence, blockedByStaleSnapshot ? guard.freshnessMessage : "", blockedByBatchMismatch ? guard.batchMessage : "", blockedByCollectionCoverage ? guard.coverageMessage : "", blockedByBusinessReportGrain ? guard.dataGrainMessage : ""].filter(Boolean).join("；"),
    recommendedAction: allowAutoApply
      ? `规则允许自动小步调价：${ad.currentBid.toFixed(2)} -> ${next.toFixed(2)}。`
      : blockedByStaleSnapshot
        ? `${guard.freshnessMessage || "运营快照已过期"}。请重新采集后再评估；当前只保留人工建议。`
        : blockedByBatchMismatch
          ? `${guard.batchMessage || "采集批次不一致或不可追溯"}。请执行一次完整采集后再评估；当前只保留人工建议。`
          : blockedByCollectionCoverage
            ? `${guard.coverageMessage || "采集批次缺少核心决策报表"}。当前只保留人工建议。`
        : blockedByOperationalGuard
        ? blockedByBusinessReportGrain
          ? `${guard.dataGrainMessage || "Business Reports 缺少明确的单日 Date"}；只保留人工建议，禁止自动加价。`
          : "Listing、Buy Box、库存或成本完整度未通过，禁止自动加价。"
        : safeBidCeiling !== null && !withinConfiguredPercent
        ? `不建议继续加价；按广告成本、产品成本和总成本阈值计算，安全竞价上限为 ${safeBidCeiling.toFixed(2)}。`
        : `建议调价到 ${next.toFixed(2)}，但连续天数不足或自动调价未开启，需人工确认。`,
    expectedImpact,
    riskLevel: priority === "P0" ? "高" : priority === "P1" ? "中" : "低",
    priority,
    allowAutoApply,
    recommendedBid: next,
    ruleCode: blockedByStaleSnapshot ? "ADS_STALE_DATA" : blockedByBatchMismatch ? "ADS_BATCH_MISMATCH" : blockedByCollectionCoverage ? "ADS_COLLECTION_INCOMPLETE" : !enoughHistory ? "ADS_HISTORY_REQUIRED" : blockedByOperationalGuard ? "ADS_OPERATION_GUARD" : blockedByCostCeiling ? "ADS_THRESHOLD_CAP" : "ADS_BID_CANDIDATE"
  };
}

function enforceDailyAttributionBoundary(
  ad: AmazonAdTargetSnapshot,
  decision: ReturnType<typeof bidDecision>,
  dailyAttributionData: boolean
) {
  if (dailyAttributionData) return decision;
  return {
    ...decision,
    allowAutoApply: false,
    recommendedAction: `当前 ${ad.source} 快照没有明确的单日 Date 字段，可能是区间汇总；只保留建议，禁止用于连续两天自动调价。`,
    ruleCode: "ADS_DAILY_GRAIN_REQUIRED"
  };
}

function hasExplicitDailyAttributionDate(ad: AmazonAdTargetSnapshot) {
  return hasExplicitDailySnapshotDate(ad.date, ad.rawJson, ad.source);
}

function hasExplicitDailyBusinessReportDate(report: AmazonBusinessReportSnapshot) {
  return hasExplicitDailySnapshotDate(report.date, report.rawJson, report.source);
}

function hasExplicitDailySnapshotDate(date: string, rawJson: string, source: AmazonCollectionSource) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  try {
    const raw = JSON.parse(rawJson || "{}") as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(raw, "_tokenlinkDailyDate")) {
      return raw._tokenlinkDailyDate === true;
    }
  } catch {
    // Legacy manual snapshots did not persist the grain marker.
  }
  return source === "manual" || source === "sample";
}

function countConsecutiveRuleDays(ad: AmazonAdTargetSnapshot, history: AmazonAdTargetSnapshot[], config: AmazonMonitorConfig, matchedRule: BidRuleMatch, nowDate = new Date()) {
  const latestCompleteDate = addDays(toTimeZoneDateOnly(nowDate, config.marketplaceTimeZone), -config.dataLagDays);
  const latestByDate = new Map<string, AmazonAdTargetSnapshot>();
  for (const item of history) {
    if (item.storeId !== ad.storeId || item.targetId !== ad.targetId || item.date > latestCompleteDate || !hasExplicitDailyAttributionDate(item)) continue;
    const existing = latestByDate.get(item.date);
    if (!existing || item.collectedAt.localeCompare(existing.collectedAt) > 0) {
      latestByDate.set(item.date, item);
    }
  }
  let count = 0;
  for (let offset = 0; offset < config.requireConsecutiveDays; offset += 1) {
    const item = latestByDate.get(addDays(latestCompleteDate, -offset));
    if (!item) break;
    if (classifyBidRule(item, config) !== matchedRule) break;
    count += 1;
  }
  return count;
}

function parseListingInput(input: AmazonCollectInput, source: AmazonCollectionSource, storeId: string, marketplace: string, collectedAt: string) {
  const rows = [
    ...(input.listings || []).filter((row) => hasDataValue(row.asin) || hasDataValue(row.sku)),
    ...parseCsv(input.listingCsv).filter(isUsableListingRow).map((row) => listingFromCsv(row))
  ];
  return rows.map((row, index) => normalizeListingSnapshot(row, source, storeId, marketplace, collectedAt, index));
}

function parseAdInput(input: AmazonCollectInput, source: AmazonCollectionSource, storeId: string, marketplace: string, collectedAt: string) {
  const targetingCsv = input.targetingCsv || input.adCsv;
  const rows = [
    ...(input.adTargets || []).filter((row) => hasDataValue(row.targetId) || hasDataValue(row.targetText)),
    ...parseCsv(targetingCsv).filter(isUsableTargetingRow).map((row) => adFromCsv(row))
  ];
  return rows.map((row, index) => normalizeAdSnapshot(row, source, storeId, marketplace, collectedAt, index));
}

function parseInventoryInput(input: AmazonCollectInput, source: AmazonCollectionSource, storeId: string, marketplace: string, collectedAt: string) {
  const rows = [
    ...(input.inventory || []).filter((row) => hasDataValue(row.asin) && hasDataValue(row.sku)),
    ...parseCsv(input.inventoryCsv).filter(isUsableInventoryRow).map((row) => inventoryFromCsv(row))
  ];
  return rows.map((row, index) => normalizeInventorySnapshot(row, source, storeId, marketplace, collectedAt, index));
}

function parseBusinessReportInput(input: AmazonCollectInput, source: AmazonCollectionSource, storeId: string, marketplace: string, collectedAt: string) {
  const rows = [
    ...(input.businessReports || []).filter(isUsableBusinessReportInput),
    ...parseCsv(input.businessReportCsv).filter(isUsableBusinessReportRow).map((row) => businessReportFromCsv(row))
  ];
  return rows.map((row, index) => normalizeBusinessReportSnapshot(row, source, storeId, marketplace, collectedAt, index));
}

function hasDataValue(value: unknown) {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number") return Number.isFinite(value);
  return true;
}

function isUsableListingRow(row: Record<string, string>) {
  return hasDataValue(pick(row, "asin", "ASIN", "asin1")) || hasDataValue(pick(row, "sku", "SKU", "seller-sku"));
}

function isUsableTargetingRow(row: Record<string, string>) {
  return hasDataValue(pick(row, "Targeting ID", "Target ID", "Keyword ID", "targetId", "投放ID"))
    || hasDataValue(pick(row, "Targeting", "Keyword Text", "Keyword", "targetText", "关键词", "投放"));
}

function isUsableInventoryRow(row: Record<string, string>) {
  return hasDataValue(pick(row, "asin", "ASIN", "asin1")) && hasDataValue(pick(row, "sku", "SKU", "seller-sku"));
}

function isUsableBusinessReportInput(row: Partial<AmazonBusinessReportSnapshot>) {
  if (hasDataValue(row.asin) || hasDataValue(row.sku)) return true;
  return [
    row.sessions,
    row.pageViews,
    row.buyBoxPercent,
    row.unitsOrdered,
    row.unitSessionPercent,
    row.orderedProductSales,
    row.totalOrderItems,
    row.amazonFees,
    row.otherCosts
  ].some(hasDataValue);
}

function isUsableBusinessReportRow(row: Record<string, string>) {
  if (hasDataValue(pick(row, "asin", "ASIN", "(Parent) ASIN", "(Child) ASIN")) || hasDataValue(pick(row, "sku", "SKU"))) {
    return true;
  }
  return [
    pick(row, "sessions", "Sessions", "会话"),
    pick(row, "pageViews", "Page Views", "页面浏览量"),
    pick(row, "buyBoxPercent", "Buy Box Percentage", "Buy Box 百分比"),
    pick(row, "unitsOrdered", "Units Ordered", "已订购商品数量"),
    pick(row, "unitSessionPercent", "Unit Session Percentage", "单位会话百分比"),
    pick(row, "orderedProductSales", "Ordered Product Sales", "已订购商品销售额"),
    pick(row, "totalOrderItems", "Total Order Items", "订单商品种类数"),
    pick(row, "amazonFees", "Amazon Fees", "亚马逊费用", "FBA Fees"),
    pick(row, "otherCosts", "Other Costs", "其他成本")
  ].some(hasDataValue);
}

function isUsableCampaignRow(row: Record<string, string>) {
  return hasDataValue(pick(row, "Campaign ID", "Campaign Id", "campaignId", "广告活动ID"))
    || hasDataValue(pick(row, "Campaign Name", "campaign", "广告活动"));
}

function isUsableSearchTermRow(row: Record<string, string>) {
  return hasDataValue(pick(row, "Customer Search Term", "Search Term", "Query", "客户搜索词", "搜索词"));
}

function collectUsableReportKinds(counts: {
  listings: number;
  adTargets: number;
  inventory: number;
  businessReports: number;
  campaignRows: number;
  searchTermRows: number;
}) {
  const kinds: AmazonCollectionReportKind[] = [];
  if (counts.listings > 0) kinds.push("listing");
  if (counts.campaignRows > 0) kinds.push("ads-campaign");
  if (counts.adTargets > 0) kinds.push("ads-targeting");
  if (counts.searchTermRows > 0) kinds.push("ads-search-term");
  if (counts.inventory > 0) kinds.push("inventory");
  if (counts.businessReports > 0) kinds.push("business-report");
  return kinds;
}

function buildSampleSnapshots(storeId: string, marketplace: string, collectedAt: string, source: AmazonCollectionSource, dataDate: string) {
  const listing = normalizeListingSnapshot({
    asin: "B0TEST1234",
    sku: "RATTAN-STOOL-2PK",
    title: "Rattan Bar Stools Set of 2 Counter Height Chairs",
    bullets: "Durable frame\nEasy assembly\nComfortable seat",
    description: "High back rattan bar stools for kitchen island.",
    aplusStatus: "未启用",
    imageCount: 5,
    price: 129.99,
    status: "Active",
    buyBoxStatus: "Won",
    sellableStatus: "Sellable"
  }, source, storeId, marketplace, collectedAt, 0);
  const ads = [
    normalizeAdSnapshot({ asin: listing.asin, sku: listing.sku, targetId: "kw-rattan-bar-stools", targetText: "rattan bar stools", matchType: "精准", state: "正在投放", suggestedBid: 1.5, currentBid: 0.9, impressions: 1000, clicks: 40, ctr: 0.04, spend: 55, cpc: 1.38, orders: 0, sales: 0, acos: 0, roas: 0, date: dataDate }, source, storeId, marketplace, collectedAt, 0),
    normalizeAdSnapshot({ asin: listing.asin, sku: listing.sku, targetId: "kw-counter-height", targetText: "counter height bar stools", matchType: "精准", state: "正在投放", suggestedBid: 1.52, currentBid: 0.82, impressions: 800, clicks: 25, ctr: 0.031, spend: 35, cpc: 1.4, orders: 3, sales: 390, acos: 0.09, roas: 11.14, date: dataDate }, source, storeId, marketplace, collectedAt, 1)
  ];
  const inventory = normalizeInventorySnapshot({ asin: listing.asin, sku: listing.sku, available: 80, reserved: 5, inbound: 50, dailySales: 5, leadTimeDays: 35, purchaseCost: 45 }, source, storeId, marketplace, collectedAt, 0);
  const business = normalizeBusinessReportSnapshot({
    asin: listing.asin,
    sku: listing.sku,
    date: dataDate,
    sessions: 120,
    pageViews: 156,
    unitsOrdered: 5,
    unitSessionPercent: 0.0417,
    orderedProductSales: 649.95,
    totalOrderItems: 5,
    amazonFees: 97.5,
    otherCosts: 0
  }, source, storeId, marketplace, collectedAt, 0);
  return { listings: [listing], adTargets: ads, inventory: [inventory], businessReports: [business] };
}

function seedPreviousAdHistory(ads: AmazonAdTargetSnapshot[], source: AmazonCollectionSource) {
  return ads.map((ad, index) => ({
    ...ad,
    id: randomUUID(),
    date: addDays(ad.date, -1),
    collectedAt: new Date(new Date(ad.collectedAt).getTime() - 86400000).toISOString(),
    source,
    rawJson: JSON.stringify({ ...JSON.parse(ad.rawJson || "{}"), seededHistory: true, index })
  }));
}

function buildKeywordAssets(ads: AmazonAdTargetSnapshot[], config: AmazonMonitorConfig) {
  const assets: AmazonKeywordAsset[] = [];
  for (const ad of latestCurrentByKey(ads, (item) => `${item.storeId}:${item.targetId}`)) {
    const effectiveConfig = resolveAmazonMonitorConfig(ad.storeId, ad.asin, config);
    const performance = deriveAdPerformance(ad);
    if (ad.orders >= effectiveConfig.minOrdersForBidIncrease
      && performance.conversionRate >= effectiveConfig.minConversionRate
      && performance.acos !== null
      && performance.acos <= effectiveConfig.targetAcos) {
      assets.push(makeKeywordAsset(ad.asin, ad.targetText, "high-converting", "广告快照", `订单 ${ad.orders}，CVR ${formatRate(performance.conversionRate)}，ACOS ${formatRate(performance.acos)}，目标 ${formatRate(effectiveConfig.targetAcos)}`));
    } else if (ad.clicks >= effectiveConfig.minClicks && ad.orders === 0 && ad.spend >= effectiveConfig.minSpend) {
      assets.push(makeKeywordAsset(ad.asin, ad.targetText, "waste", "广告快照", `点击 ${ad.clicks}，花费 ${ad.spend}，订单 0`));
      assets.push(makeKeywordAsset(ad.asin, ad.targetText, "negative-candidate", "广告快照", "仅作为否词候选，必须人工确认"));
    } else if (ad.orders > 0) {
      assets.push(makeKeywordAsset(ad.asin, ad.targetText, "listing-core", "广告快照", `订单 ${ad.orders}，CVR ${formatRate(performance.conversionRate)}，ACOS ${performance.acos === null ? "不可计算" : formatRate(performance.acos)}；未同时达到高转化资产阈值。`));
    }
  }
  return assets;
}

export function buildSearchTermKeywordAssets(csv: string | undefined, config = getAmazonMonitorConfig(), storeId = "") {
  const assets = new Map<string, AmazonKeywordAsset>();
  for (const row of parseCsv(csv)) {
    const keyword = pick(row, "Customer Search Term", "Search Term", "Query", "客户搜索词", "搜索词").trim();
    if (!keyword) continue;
    const asin = pick(row, "Advertised ASIN", "ASIN", "商品 ASIN", "商品ASIN") || "UNMAPPED";
    const clicks = toInt(pick(row, "Clicks", "点击量", "点击"));
    const spend = toNumber(pick(row, "Spend", "Cost", "花费", "总成本"));
    const orders = toInt(pick(row, "7 Day Total Orders (#)", "14 Day Total Orders (#)", "Orders", "Purchases", "购买量", "订单"));
    const sales = toNumber(pick(row, "7 Day Total Sales", "14 Day Total Sales", "Sales", "销售额"));
    const effectiveConfig = storeId ? resolveAmazonMonitorConfig(storeId, asin, config) : config;
    const conversionRate = clicks > 0 ? orders / clicks : 0;
    const acos = sales > 0 ? spend / sales : null;
    const evidence = `Search Term 报表：点击 ${clicks}，花费 ${spend.toFixed(2)}，订单 ${orders}，销售额 ${sales.toFixed(2)}，CVR ${formatRate(conversionRate)}，ACOS ${acos === null ? "不可计算" : formatRate(acos)}`;
    const add = (type: AmazonKeywordAsset["type"], detail = evidence) => {
      const key = `${asin}:${keyword.toLowerCase()}:${type}`;
      assets.set(key, makeKeywordAsset(asin, keyword, type, "Amazon Ads Search Term", detail));
    };

    if (orders >= effectiveConfig.minOrdersForBidIncrease
      && conversionRate >= effectiveConfig.minConversionRate
      && acos !== null
      && acos <= effectiveConfig.targetAcos) {
      add("high-converting");
    } else if (clicks >= effectiveConfig.minClicks && orders === 0 && spend >= effectiveConfig.minSpend) {
      add("waste");
      add("negative-candidate", `${evidence}；仅列为否词候选，必须人工确认，系统禁止自动添加否定关键词。`);
    } else if (orders > 0) {
      add("listing-core", `${evidence}；有成交但效率未达到高转化标准，建议人工核对 Listing 相关性与匹配方式。`);
    }
  }
  return [...assets.values()];
}

function buildRuleAdOptimizationReport(snapshots: AmazonSnapshotsResult, config: AmazonMonitorConfig, nowDate = new Date()): AmazonAdOptimizationReport {
  const latestAds = latestCurrentByKey(snapshots.adTargets, (item) => `${item.storeId}:${item.targetId}`);
  const latestListings = latestCurrentByKey(snapshots.listings, (item) => `${item.storeId}:${item.asin}:${item.sku}`);
  const latestInventory = selectLatestSnapshotBatch(snapshots.inventory);
  const precisionMetrics = buildAdPrecisionMetrics(snapshots, config);
  const knownNonAdCostForAd = buildKnownNonAdCostResolver(snapshots, config);
  const actionImpact = buildAmazonActionImpactReviews(snapshots, config, nowDate, resolveAmazonMonitorConfig);
  const missingData: string[] = [];
  const bidAdjustments: AmazonAdOptimizationItem[] = [];
  const keywordActions: AmazonAdOptimizationItem[] = [];
  const conversionActions: AmazonAdOptimizationItem[] = [];
  const budgetGuidance: AmazonAdOptimizationItem[] = [];

  if (latestAds.length === 0) missingData.push("缺少 Amazon Ads 搜索词/投放目标数据，无法判断调价和关键词动作。");
  if (latestListings.length === 0) missingData.push("缺少 Listing 快照，无法判断广告转化差是否由主图、标题、A+ 或 Buy Box 引起。");
  if (latestInventory.length === 0) missingData.push("缺少库存快照，放量前无法判断断货风险。");
  if (snapshots.businessReports.some((item) => !hasExplicitDailyBusinessReportDate(item))) {
    missingData.push("部分 Business Reports 缺少明确的单日 Date，仅保留审计，不进入精确时间窗口或自动加价判断。");
  }

  for (const ad of latestAds) {
    const effectiveConfig = resolveAmazonMonitorConfig(ad.storeId, ad.asin, config);
    const performance = deriveAdPerformance(ad);
    const cvr = performance.conversionRate;
    const decision = applyActionImpactCooldown(
      evaluateBidAutomation(ad, snapshots.adTargets, effectiveConfig, knownNonAdCostForAd(ad), buildBidGuard(snapshots, ad, effectiveConfig, nowDate), nowDate),
      resolveAmazonBidCooldownGuard(actionImpact, ad)
    );
    const autoEligible = Boolean(decision.allowAutoApply && decision.recommendedBid);
    const relevanceIssue = ad.impressions >= 300 && performance.ctr < effectiveConfig.minCtr;
    const conversionIssue = ad.clicks >= effectiveConfig.minClicks && cvr < effectiveConfig.minConversionRate;

    if (decision.issue) {
      bidAdjustments.push(makeAdOptimizationItem({
        priority: decision.priority,
        category: "bid",
        ad,
        issue: decision.issue,
        evidence: `${decision.evidence}；CTR ${formatRate(performance.ctr)}，CVR ${formatRate(cvr)}，CPC ${performance.cpc.toFixed(2)}`,
        adjustment: decision.allowAutoApply
          ? `按规则小步调价 ${ad.currentBid.toFixed(2)} -> ${Number(decision.recommendedBid).toFixed(2)}；先 dry-run 记录，再人工复核效果。`
          : `${decision.recommendedAction}；先观察连续天数和利润边界。`,
        expectedImpact: decision.expectedImpact,
        risk: decision.riskLevel,
        autoEligible,
        requiresHumanConfirmation: !autoEligible,
        originalBid: ad.currentBid,
        suggestedBid: decision.recommendedBid
      }));
    }

    if (ad.clicks >= effectiveConfig.minClicks && ad.orders === 0 && ad.spend >= effectiveConfig.minSpend) {
      keywordActions.push(makeAdOptimizationItem({
        priority: "P0",
        category: "keyword",
        ad,
        issue: "浪费词/低相关投放目标候选",
        evidence: `点击 ${ad.clicks}，花费 ${ad.spend.toFixed(2)}，订单 0，搜索词/目标：${ad.targetText}`,
        adjustment: "GPT 先判断搜索意图是否匹配产品；若不匹配，加入否词候选清单，但必须人工确认后再提交。",
        expectedImpact: "减少无效点击，把预算释放给高转化词。",
        risk: "高",
        autoEligible: false,
        requiresHumanConfirmation: true
      }));
    }

    if (ad.orders >= effectiveConfig.minOrdersForBidIncrease
      && performance.conversionRate >= effectiveConfig.minConversionRate
      && performance.acos !== null
      && performance.acos <= effectiveConfig.targetAcos * 0.65) {
      keywordActions.push(makeAdOptimizationItem({
        priority: "P2",
        category: "keyword",
        ad,
        issue: "高转化关键词资产",
        evidence: `订单 ${ad.orders}，ACOS ${formatRate(performance.acos)}，ROAS ${(performance.roas ?? 0).toFixed(2)}，目标 ${formatRate(effectiveConfig.targetAcos)}`,
        adjustment: "沉淀到 ASIN 关键词库；人工考虑拆独立广告组、提高精准匹配覆盖，预算动作不自动执行。",
        expectedImpact: "提高优质流量占比。",
        risk: "低",
        autoEligible: false,
        requiresHumanConfirmation: true
      }));
    }

    if (relevanceIssue) {
      keywordActions.push(makeAdOptimizationItem({
        priority: "P1",
        category: "keyword",
        ad,
        issue: "低 CTR 相关性不足",
        evidence: `曝光 ${ad.impressions}，点击 ${ad.clicks}，CTR ${formatRate(performance.ctr)}，最低阈值 ${formatRate(effectiveConfig.minCtr)}`,
        adjustment: "检查搜索词意图、主图首屏吸引力和投放匹配方式；不要直接加预算。",
        expectedImpact: "提升点击率，避免曝光被低效消耗。",
        risk: "中",
        autoEligible: false,
        requiresHumanConfirmation: true
      }));
    }

    if (conversionIssue) {
      conversionActions.push(makeAdOptimizationItem({
        priority: ad.orders === 0 ? "P0" : "P1",
        category: "conversion",
        ad,
        issue: "点击后转化不足",
        evidence: `点击 ${ad.clicks}，订单 ${ad.orders}，CVR ${formatRate(cvr)}，最低阈值 ${formatRate(effectiveConfig.minConversionRate)}，ACOS ${performance.acos === null ? "不可计算" : formatRate(performance.acos)}`,
        adjustment: "优先检查价格、Coupon、Review 星级、主图卖点、五点是否覆盖搜索词意图；GPT 生成 Listing/图片 Brief，人工确认后修改。",
        expectedImpact: "提高 CVR 后，同样广告花费可带来更多订单。",
        risk: "高",
        autoEligible: false,
        requiresHumanConfirmation: true
      }));
    }

    if (ad.orders >= effectiveConfig.minOrdersForBidIncrease
      && performance.conversionRate >= effectiveConfig.minConversionRate
      && performance.acos !== null
      && performance.acos < effectiveConfig.targetAcos
      && ad.impressions < 1000) {
      budgetGuidance.push(makeAdOptimizationItem({
        priority: "P2",
        category: "budget",
        ad,
        issue: "低 ACOS 放量候选",
        evidence: `ACOS ${formatRate(performance.acos)} 低于目标 ${formatRate(effectiveConfig.targetAcos)}，曝光 ${ad.impressions}`,
        adjustment: "人工评估预算、库存覆盖和排名目标；第一版不自动提高预算。",
        expectedImpact: "在利润边界内扩大有效流量。",
        risk: "低",
        autoEligible: false,
        requiresHumanConfirmation: true
      }));
    }
  }

  for (const listing of latestListings) {
    if (listing.imageCount < 7 || !/active|yes|enabled|已启用/i.test(listing.aplusStatus)) {
      conversionActions.push({
        priority: "P1",
        category: "listing",
        asin: listing.asin,
        sku: listing.sku,
        issue: "Listing 转化素材不足",
        evidence: `图片数 ${listing.imageCount}，A+ ${listing.aplusStatus || "未知"}，标题：${listing.title || "缺失"}`,
        adjustment: "GPT 生成主图、副图、尺寸图、对比图、场景图和 A+ Brief；人工审核后制作与提交。",
        expectedImpact: "降低广告点击后的跳失，提高 CVR。",
        risk: "中",
        autoEligible: false,
        requiresHumanConfirmation: true
      });
    }
    if (!/won|yes|true|有/i.test(listing.buyBoxStatus)) {
      conversionActions.push({
        priority: "P0",
        category: "conversion",
        asin: listing.asin,
        sku: listing.sku,
        issue: "Buy Box 可能影响广告转化",
        evidence: `Buy Box=${listing.buyBoxStatus || "未知"}，可售=${listing.sellableStatus || "未知"}，价格=${listing.price}`,
        adjustment: "人工检查价格、配送、库存、账号健康和跟卖情况；不要自动调价。",
        expectedImpact: "恢复广告点击后的购买入口。",
        risk: "高",
        autoEligible: false,
        requiresHumanConfirmation: true
      });
    }
  }

  const summary = latestAds.length
    ? `已读取 ${latestAds.length} 个广告目标。建议先处理高花费无转化和高 ACOS，再把低 ACOS 词沉淀为关键词资产；提升转化率优先看主图/A+、Buy Box、价格和 Review 承接。`
    : "还没有广告数据。请先通过紫鸟读取 Amazon Ads，或粘贴 Search Term/Targeting CSV。";

  return normalizeAdOptimizationReport({
    mode: "rules",
    summary,
    dataWindow: describeAdDataWindow(snapshots.adTargets),
    precisionMetrics,
    bidAdjustments,
    keywordActions,
    conversionActions,
    budgetGuidance,
    sevenDayPlan: [
      "第 1 天：导入广告 Search Term/Targeting、Listing、库存快照，让 GPT 先分组浪费词、高转化词和转化问题。",
      "第 2 天：只对连续命中规则的广告目标做不超过 10% 的竞价 dry-run；否词和预算只列候选。",
      "第 3-4 天：复查点击、订单、ACOS、CVR；高花费无转化继续降竞价或人工确认否词。",
      "第 5 天：把低 ACOS 高转化词拆到关键词资产库，人工考虑精准广告组和预算倾斜。",
      "第 6-7 天：用 GPT 生成 Listing/图片/A+ 改版 Brief，优先修复广告点击后的转化承接。"
    ],
    guardrails: [
      "GPT 只解释原因和生成候选动作，不直接修改 Amazon 后台。",
      "自动执行只允许广告关键词/投放目标竞价小步调价，单次不超过 10%。",
      "预算、否词、Listing、价格、库存采购、合规动作必须人工确认。",
      "放量前必须检查库存覆盖天数和盈亏平衡 ACOS。"
    ],
    missingData
  }, { trustLocalAutomation: true });
}

function buildProductCostResolver(snapshots: AmazonSnapshotsResult, config: AmazonMonitorConfig) {
  const latestInventory = latestCurrentByKey(snapshots.inventory, (item) => `${item.storeId}:${item.asin}:${item.sku}`);
  const latestListings = latestCurrentByKey(snapshots.listings, (item) => `${item.storeId}:${item.asin}:${item.sku}`);
  const inventoryBySku = new Map(latestInventory.map((item) => [`${item.storeId}:${item.asin}:${item.sku}`, item]));
  const listingBySku = new Map(latestListings.map((item) => [`${item.storeId}:${item.asin}:${item.sku}`, item]));
  const configuredCosts = new Map(listAmazonSkuCosts().map((item) => [`${item.storeId}:${item.asin}:${item.sku}`, item]));
  return (ad: AmazonAdTargetSnapshot) => {
    const key = `${ad.storeId}:${ad.asin}:${ad.sku}`;
    const inventory = inventoryBySku.get(key);
    const listing = listingBySku.get(key);
    const configured = configuredCosts.get(key);
    const averageSellingPrice = ad.orders > 0 && ad.sales > 0 ? ad.sales / ad.orders : 0;
    const unitCost =
      configured?.landedUnitCost ||
      inventory?.purchaseCost ||
      (listing?.price ? listing.price * (1 - config.grossMarginPercent) : 0) ||
      (averageSellingPrice ? averageSellingPrice * (1 - config.grossMarginPercent) : 0);
    return roundMoney(unitCost * ad.orders);
  };
}

function buildKnownNonAdCostResolver(snapshots: AmazonSnapshotsResult, config: AmazonMonitorConfig) {
  const productCostForAd = buildProductCostResolver(snapshots, config);
  const configuredCosts = new Map(listAmazonSkuCosts().map((item) => [`${item.storeId}:${item.asin}:${item.sku}`, item]));
  return (ad: AmazonAdTargetSnapshot) => {
    const configured = configuredCosts.get(`${ad.storeId}:${ad.asin}:${ad.sku}`);
    const perUnitAdditionalCost = (configured?.amazonFeePerUnit || 0) + (configured?.otherCostPerUnit || 0);
    return roundMoney(productCostForAd(ad) + perUnitAdditionalCost * ad.orders);
  };
}

type SnapshotWithCollectedAt = { storeId: string; collectedAt: string; runId?: string | null };

function latestCollectedSnapshot<T extends SnapshotWithCollectedAt>(items: T[], storeId?: string) {
  const scoped = items.filter((item) => !storeId || item.storeId === storeId);
  return scoped.reduce<T | null>((current, item) => {
    if (!current) return item;
    const currentTime = Date.parse(current.collectedAt);
    const itemTime = Date.parse(item.collectedAt);
    if (!Number.isFinite(currentTime)) return Number.isFinite(itemTime) ? item : current;
    if (!Number.isFinite(itemTime)) return current;
    return itemTime > currentTime ? item : current;
  }, null);
}

export function isAmazonSnapshotFresh(collectedAt: string, config: AmazonMonitorConfig, nowDate = new Date()) {
  const timestamp = Date.parse(collectedAt);
  if (!Number.isFinite(timestamp)) return false;
  const ageMs = nowDate.getTime() - timestamp;
  const maxAgeMs = config.maxSnapshotAgeHours * 60 * 60 * 1000;
  return ageMs >= -5 * 60 * 1000 && ageMs <= maxAgeMs;
}

export function buildAmazonSnapshotFreshness(snapshots: AmazonSnapshotsResult, config: AmazonMonitorConfig, nowDate = new Date(), storeId = inferSnapshotStoreId(snapshots)) {
  const latestStatus = (items: SnapshotWithCollectedAt[]) => {
    const latest = latestCollectedSnapshot(items, storeId);
    if (!latest) return { present: false, fresh: false, collectedAt: "", ageHours: null as number | null };
    const timestamp = Date.parse(latest.collectedAt);
    return {
      present: true,
      fresh: isAmazonSnapshotFresh(latest.collectedAt, config, nowDate),
      collectedAt: latest.collectedAt,
      ageHours: Number.isFinite(timestamp) ? Math.max(0, Math.round(((nowDate.getTime() - timestamp) / 3_600_000) * 10) / 10) : null
    };
  };
  const categories = {
    "Listing": latestStatus(snapshots.listings),
    "广告": latestStatus(snapshots.adTargets),
    "库存": latestStatus(snapshots.inventory),
    "Business Reports": latestStatus(snapshots.businessReports)
  };
  const staleKinds = Object.entries(categories).filter(([, status]) => status.present && !status.fresh).map(([label]) => label);
  const missingKinds = Object.entries(categories).filter(([, status]) => !status.present).map(([label]) => label);
  const detail = Object.entries(categories).map(([label, status]) => {
    if (!status.present) return `${label}=未采集`;
    if (status.ageHours === null) return `${label}=采集时间无效`;
    return `${label}=${status.ageHours.toFixed(1)} 小时前`;
  }).join("，");
  return {
    storeId,
    maxAgeHours: config.maxSnapshotAgeHours,
    listingsFresh: categories.Listing.fresh,
    adsFresh: categories["广告"].fresh,
    inventoryFresh: categories["库存"].fresh,
    businessReportsFresh: categories["Business Reports"].fresh,
    allRequiredFresh: Object.values(categories).every((status) => status.present && status.fresh),
    staleKinds,
    missingKinds,
    message: `快照有效期 ${config.maxSnapshotAgeHours} 小时；${detail}`
  };
}

export function buildAmazonSnapshotBatchConsistency(snapshots: AmazonSnapshotsResult, storeId = inferSnapshotStoreId(snapshots)) {
  const categories = {
    "Listing": latestCollectedSnapshot(snapshots.listings, storeId),
    "广告": latestCollectedSnapshot(snapshots.adTargets, storeId),
    "库存": latestCollectedSnapshot(snapshots.inventory, storeId),
    "Business Reports": latestCollectedSnapshot(snapshots.businessReports, storeId)
  };
  const missingKinds = Object.entries(categories).filter(([, item]) => !item).map(([label]) => label);
  const untraceableKinds = Object.entries(categories).filter(([, item]) => item && !item.runId).map(([label]) => label);
  const runIds = Object.values(categories).map((item) => item?.runId).filter((value): value is string => Boolean(value));
  const uniqueRunIds = [...new Set(runIds)];
  const mismatchedKinds = uniqueRunIds.length <= 1
    ? []
    : Object.entries(categories).filter(([, item]) => item?.runId !== categories["广告"]?.runId).map(([label]) => label);
  const allRequiredCoherent = missingKinds.length === 0 && untraceableKinds.length === 0 && uniqueRunIds.length === 1;
  const detail = Object.entries(categories).map(([label, item]) => {
    if (!item) return `${label}=未采集`;
    return `${label}=${item.runId ? item.runId.slice(0, 8) : "旧数据无批次"}`;
  }).join("，");
  return {
    storeId,
    allRequiredCoherent,
    runId: allRequiredCoherent ? uniqueRunIds[0] : null,
    missingKinds,
    untraceableKinds,
    mismatchedKinds,
    message: `采集批次：${detail}`
  };
}

export function buildBidGuard(snapshots: AmazonSnapshotsResult, ad: AmazonAdTargetSnapshot, config: AmazonMonitorConfig, nowDate = new Date()): BidGuardContext {
  const listing = latestCurrentByKey(snapshots.listings, (item) => `${item.storeId}:${item.asin}:${item.sku}`)
    .find((item) => item.storeId === ad.storeId && item.asin === ad.asin && item.sku === ad.sku);
  const inventory = latestCurrentByKey(snapshots.inventory, (item) => `${item.storeId}:${item.asin}:${item.sku}`)
    .find((item) => item.storeId === ad.storeId && item.asin === ad.asin && item.sku === ad.sku);
  const businessReport = latestCurrentByKey(snapshots.businessReports || [], (item) => `${item.storeId}:${item.asin}:${item.sku}`)
    .find((item) => item.storeId === ad.storeId && (item.asin === ad.asin || item.asin === "STORE-TOTAL") && (!item.sku || !ad.sku || item.sku === ad.sku || item.asin === "STORE-TOTAL"));
  const hasConfiguredCost = listAmazonSkuCosts().some((item) =>
    item.storeId === ad.storeId && item.asin === ad.asin && item.sku === ad.sku
    && item.landedUnitCost > 0 && item.amazonFeePerUnit > 0
  );
  const collectionRun = ad.runId ? snapshots.runs.find((run) => run.id === ad.runId) : undefined;
  const staleSupportingKinds = [
    listing && !isAmazonSnapshotFresh(listing.collectedAt, config, nowDate) ? "Listing" : "",
    inventory && !isAmazonSnapshotFresh(inventory.collectedAt, config, nowDate) ? "库存" : "",
    businessReport && !isAmazonSnapshotFresh(businessReport.collectedAt, config, nowDate) ? "Business Reports" : ""
  ].filter(Boolean);
  const adSnapshotFresh = isAmazonSnapshotFresh(ad.collectedAt, config, nowDate);
  const allSupportingPresent = Boolean(listing && inventory && businessReport);
  const businessReportDailyGrain = Boolean(businessReport && hasExplicitDailyBusinessReportDate(businessReport));
  const supportingSnapshotsSameRun = allSupportingPresent
    ? Boolean(ad.runId && listing?.runId === ad.runId && inventory?.runId === ad.runId && businessReport?.runId === ad.runId)
    : undefined;
  const mismatchedBatchKinds = [
    listing && listing.runId !== ad.runId ? "Listing" : "",
    inventory && inventory.runId !== ad.runId ? "库存" : "",
    businessReport && businessReport.runId !== ad.runId ? "Business Reports" : ""
  ].filter(Boolean);
  const freshnessProblems = [
    !adSnapshotFresh ? "广告" : "",
    ...staleSupportingKinds
  ].filter(Boolean);
  return {
    listingActive: Boolean(listing && /active|在线|正常/i.test(listing.status) && /sellable|可售|正常/i.test(listing.sellableStatus)),
    buyBoxWon: Boolean(listing && /won|有|yes|true/i.test(listing.buyBoxStatus)),
    inventorySafe: Boolean(inventory && inventory.riskLevel !== "P0" && inventory.coverageDays >= inventory.leadTimeDays + 14),
    costComplete: hasConfiguredCost && businessReportDailyGrain && Boolean(businessReport && businessReport.orderedProductSales > 0),
    adSnapshotFresh,
    adSnapshotTraceable: Boolean(ad.runId),
    supportingSnapshotsFresh: staleSupportingKinds.length === 0,
    supportingSnapshotsSameRun,
    collectionDecisionReady: collectionRun?.coverageStatus === "unknown" ? undefined : collectionRun?.decisionReady,
    businessReportDailyGrain,
    freshnessMessage: freshnessProblems.length > 0
      ? `${freshnessProblems.join("、")}快照超过 ${config.maxSnapshotAgeHours} 小时有效期`
      : "",
    batchMessage: !ad.runId
      ? "广告快照属于旧数据，缺少采集批次标识"
      : mismatchedBatchKinds.length > 0
        ? `${mismatchedBatchKinds.join("、")}与广告不属于同一次采集`
        : "",
    coverageMessage: collectionRun && !collectionRun.decisionReady
      ? `采集批次缺少核心报表：${collectionRun.missingRequiredKinds.join("、") || "未知"}`
      : "",
    dataGrainMessage: businessReport && !businessReportDailyGrain
      ? "Business Reports 缺少明确的单日 Date，可能是区间汇总"
      : ""
  };
}

function estimateProductCostFromGrossMargin(ad: AmazonAdTargetSnapshot, config: AmazonMonitorConfig) {
  if (ad.sales <= 0) return 0;
  return roundMoney(ad.sales * (1 - config.grossMarginPercent));
}

export function buildAdPrecisionMetrics(snapshots: AmazonSnapshotsResult, config: AmazonMonitorConfig): AmazonAdPrecisionMetric[] {
  const latestAds = latestCurrentByKey(snapshots.adTargets, (item) => `${item.storeId}:${item.targetId}`);
  const latestBusiness = latestCurrentByKey(snapshots.businessReports || [], (item) => `${item.storeId}:${item.asin}:${item.sku}`)
    .filter(hasExplicitDailyBusinessReportDate);
  const productCostForAd = buildProductCostResolver(snapshots, config);
  const storeTotalSales = latestBusiness.reduce((sum, item) => sum + Math.max(0, item.orderedProductSales), 0)
    || latestAds.reduce((sum, item) => sum + Math.max(0, item.sales), 0);
  const configuredCosts = new Map(listAmazonSkuCosts().map((item) => [`${item.storeId}:${item.asin}:${item.sku}`, item]));

  return latestAds.map((ad) => {
    const effectiveConfig = resolveAmazonMonitorConfig(ad.storeId, ad.asin, config);
    const performance = deriveAdPerformance(ad);
    const exactBusinessRows = latestBusiness.filter((item) =>
      item.storeId === ad.storeId && item.asin === ad.asin && (!item.sku || !ad.sku || item.sku === ad.sku)
    );
    const storeTotalRows = latestBusiness.filter((item) => item.storeId === ad.storeId && item.asin === "STORE-TOTAL");
    const businessRows = exactBusinessRows.length > 0 ? exactBusinessRows : storeTotalRows;
    const businessSales = businessRows.reduce((sum, item) => sum + Math.max(0, item.orderedProductSales), 0);
    const totalSales = businessSales || ad.sales;
    const sessions = businessRows.reduce((sum, item) => sum + Math.max(0, item.sessions), 0);
    const unitsOrdered = businessRows.reduce((sum, item) => sum + Math.max(0, item.unitsOrdered), 0);
    const listingConversionRate = sessions > 0 ? unitsOrdered / sessions : null;
    const productCost = productCostForAd(ad);
    const ctr = performance.ctr;
    const conversionRate = performance.conversionRate;
    const adCostRate = totalSales > 0 ? ad.spend / totalSales : ad.spend > 0 ? Infinity : 0;
    const allocationRate = businessSales > 0 ? Math.min(1, Math.max(0, ad.sales / businessSales)) : 0;
    const configuredCost = configuredCosts.get(`${ad.storeId}:${ad.asin}:${ad.sku}`);
    const amazonFees = roundMoney(
      businessRows.reduce((sum, item) => sum + item.amazonFees, 0) * allocationRate
      || (configuredCost?.amazonFeePerUnit || 0) * ad.orders
    );
    const otherCosts = roundMoney(
      businessRows.reduce((sum, item) => sum + item.otherCosts, 0) * allocationRate
      || (configuredCost?.otherCostPerUnit || 0) * ad.orders
    );
    const totalCost = productCost + ad.spend + amazonFees + otherCosts;
    const estimatedProfit = roundMoney(ad.sales - totalCost);
    const salesShareRate = storeTotalSales > 0 ? ad.sales / storeTotalSales : 0;
    const hasExactBusiness = exactBusinessRows.length > 0 && businessSales > 0;
    const hasExactProductCost = Number(configuredCost?.landedUnitCost || 0) > 0;
    const hasAmazonFeeData = businessRows.some((item) => item.amazonFees > 0)
      || Number(configuredCost?.amazonFeePerUnit || 0) > 0;
    const dataCompleteness = hasExactBusiness && hasExactProductCost && hasAmazonFeeData
      ? "complete"
      : businessRows.length > 0 || hasExactProductCost || hasAmazonFeeData
        ? "partial"
        : "missing";
    const productCostRate = dataCompleteness === "complete" && ad.sales > 0 ? productCost / ad.sales : null;
    const totalCostRate = dataCompleteness === "complete" && ad.sales > 0 ? totalCost / ad.sales : null;
    const estimatedProfitRate = dataCompleteness === "complete" && ad.sales > 0 ? estimatedProfit / ad.sales : null;
    const safeBidCeiling = dataCompleteness === "complete"
      ? calculateSafeBidCeiling(ad, productCost + amazonFees + otherCosts, effectiveConfig)
      : null;
    const violations = buildPrecisionViolations({
      ctr,
      conversionRate,
      adCostRate,
      productCostRate,
      totalCostRate,
      sales: ad.sales,
      spend: ad.spend,
      config: effectiveConfig
    });
    if (dataCompleteness !== "complete") violations.push("成本或 Business Reports 不完整，禁止自动加价");

    return {
      asin: ad.asin,
      sku: ad.sku,
      targetId: ad.targetId,
      targetText: ad.targetText,
      matchType: ad.matchType,
      state: ad.state,
      currentBid: ad.currentBid,
      suggestedBid: ad.suggestedBid,
      impressions: ad.impressions,
      clicks: ad.clicks,
      ctr: roundRate(ctr),
      spend: roundMoney(ad.spend),
      cpc: roundMoney(performance.cpc),
      orders: ad.orders,
      sales: roundMoney(ad.sales),
      totalSales: roundMoney(totalSales),
      salesShareRate: roundRate(salesShareRate),
      conversionRate: roundRate(conversionRate),
      listingConversionRate: listingConversionRate === null ? null : roundRate(listingConversionRate),
      acos: performance.acos === null ? null : roundRate(performance.acos),
      tacos: totalSales > 0 ? roundRate(ad.spend / totalSales) : null,
      roas: roundRate(performance.roas ?? 0),
      productCost,
      productCostRate: productCostRate === null ? null : roundRate(productCostRate),
      adCostRate: Number.isFinite(adCostRate) ? roundRate(adCostRate) : null,
      totalCostRate: totalCostRate === null ? null : roundRate(totalCostRate),
      estimatedProfit,
      estimatedProfitRate: estimatedProfitRate === null ? null : roundRate(estimatedProfitRate),
      amazonFees,
      otherCosts,
      dataCompleteness,
      safeBidCeiling,
      status: violations.some((item) => item.includes("超出") || item.includes("为 0")) ? "over-limit" : violations.length > 0 ? "warning" : "ok",
      violations
    };
  });
}

export function getAmazonAsinDiagnostics(
  requestedStoreId?: string,
  requestedWindowDays: unknown = 7,
  now = new Date()
): AmazonAsinDiagnosticsResult {
  return buildAmazonAsinDiagnostics(getAmazonSnapshots(requestedStoreId), requestedWindowDays, now);
}

export function buildAmazonAsinDiagnostics(
  snapshots: AmazonSnapshotsResult,
  requestedWindowDays: unknown = 7,
  now = new Date()
): AmazonAsinDiagnosticsResult {
  const config = snapshots.config;
  const windowDays = normalizeMetricWindowDays(requestedWindowDays);
  const windowEndDate = addDays(toTimeZoneDateOnly(now, config.marketplaceTimeZone), -config.dataLagDays);
  const windowStartDate = addDays(windowEndDate, 1 - windowDays);
  const dataWindow = `${windowStartDate} - ${windowEndDate}`;
  const inWindow = (date: string) => Boolean(date && date >= windowStartDate && date <= windowEndDate);
  const listings = latestCurrentByKey(snapshots.listings, (item) => `${item.storeId}:${item.asin}:${item.sku}`);
  const inventory = latestCurrentByKey(snapshots.inventory, (item) => `${item.storeId}:${item.asin}:${item.sku}`);
  const businessCandidates = latestByKey(
    selectLatestSnapshotBatchPerDate(snapshots.businessReports.filter((item) => inWindow(item.date) && item.asin !== "STORE-TOTAL")),
    (item) => `${item.storeId}:${item.asin}:${item.sku}:${item.date}`
  );
  const business = businessCandidates.filter(hasExplicitDailyBusinessReportDate);
  const ads = latestByKey(
    selectLatestSnapshotBatchPerDate(snapshots.adTargets.filter((item) => inWindow(item.date))),
    (item) => `${item.storeId}:${item.targetId}:${item.date}`
  );
  const snapshotStoreIds = new Set([
    ...snapshots.listings,
    ...snapshots.adTargets,
    ...snapshots.inventory,
    ...snapshots.businessReports
  ].map((item) => item.storeId).filter(Boolean));
  const costs = listAmazonSkuCosts().filter((item) => snapshotStoreIds.has(item.storeId));
  const keyFor = (item: { storeId: string; asin: string; sku: string }) => `${item.storeId}:${item.asin}:${item.sku}`;
  const keys = new Map<string, { storeId: string; asin: string; sku: string }>();
  for (const item of [...listings, ...inventory, ...businessCandidates, ...ads, ...costs]) {
    if (!item.storeId || !item.asin || item.asin === "STORE-TOTAL") continue;
    keys.set(keyFor(item), { storeId: item.storeId, asin: item.asin, sku: item.sku });
  }

  const diagnostics = Array.from(keys.values()).map((identity): AmazonAsinDiagnostic => {
    const key = keyFor(identity);
    const listing = listings.find((item) => keyFor(item) === key) || null;
    const stock = inventory.find((item) => keyFor(item) === key) || null;
    const businessCandidateRows = businessCandidates.filter((item) => keyFor(item) === key);
    const businessRows = business.filter((item) => keyFor(item) === key);
    const adRows = ads.filter((item) => keyFor(item) === key);
    const configuredCost = costs.find((item) => keyFor(item) === key) || null;
    const effectiveConfig = resolveAmazonMonitorConfig(identity.storeId, identity.asin, config);
    const sessions = businessRows.reduce((sum, item) => sum + Math.max(0, item.sessions), 0);
    const unitsOrdered = businessRows.reduce((sum, item) => sum + Math.max(0, item.unitsOrdered), 0);
    const totalSales = roundMoney(businessRows.reduce((sum, item) => sum + Math.max(0, item.orderedProductSales), 0));
    const adImpressions = adRows.reduce((sum, item) => sum + Math.max(0, item.impressions), 0);
    const adClicks = adRows.reduce((sum, item) => sum + Math.max(0, item.clicks), 0);
    const adOrders = adRows.reduce((sum, item) => sum + Math.max(0, item.orders), 0);
    const adSpend = roundMoney(adRows.reduce((sum, item) => sum + Math.max(0, item.spend), 0));
    const adSales = roundMoney(adRows.reduce((sum, item) => sum + Math.max(0, item.sales), 0));
    const listingConversionRate = sessions > 0 ? roundRate(unitsOrdered / sessions) : null;
    const ctr = adImpressions > 0 ? roundRate(adClicks / adImpressions) : null;
    const adConversionRate = adClicks > 0 ? roundRate(adOrders / adClicks) : null;
    const cpc = adClicks > 0 ? roundMoney(adSpend / adClicks) : null;
    const acos = adSales > 0 ? roundRate(adSpend / adSales) : null;
    const tacos = totalSales > 0 ? roundRate(adSpend / totalSales) : null;
    const roas = adSpend > 0 ? roundRate(adSales / adSpend) : null;
    const productCost = roundMoney((configuredCost?.landedUnitCost || 0) * unitsOrdered);
    const amazonFeesFromReport = roundMoney(businessRows.reduce((sum, item) => sum + Math.max(0, item.amazonFees), 0));
    const otherCostsFromReport = roundMoney(businessRows.reduce((sum, item) => sum + Math.max(0, item.otherCosts), 0));
    const amazonFees = amazonFeesFromReport || roundMoney((configuredCost?.amazonFeePerUnit || 0) * unitsOrdered);
    const otherCosts = otherCostsFromReport || roundMoney((configuredCost?.otherCostPerUnit || 0) * unitsOrdered);
    const hasBusiness = businessRows.length > 0;
    const hasAds = adRows.length > 0;
    const hasLandedCost = Number(configuredCost?.landedUnitCost || 0) > 0;
    const hasAmazonFees = amazonFeesFromReport > 0 || Number(configuredCost?.amazonFeePerUnit || 0) > 0;
    const windowMismatch = totalSales > 0 && adSales > totalSales;
    const costComplete = hasBusiness && hasAds && hasLandedCost && hasAmazonFees && !windowMismatch;
    const totalCost = roundMoney(productCost + adSpend + amazonFees + otherCosts);
    const productCostRate = costComplete && totalSales > 0 ? roundRate(productCost / totalSales) : null;
    const totalCostRate = costComplete && totalSales > 0 ? roundRate(totalCost / totalSales) : null;
    const estimatedProfitRate = costComplete && totalSales > 0 ? roundRate((totalSales - totalCost) / totalSales) : null;
    const missingData: string[] = [];
    if (!hasBusiness) {
      missingData.push(businessCandidateRows.length > 0
        ? "当前窗口的 ASIN Business Reports 缺少明确的单日 Date，仅保留审计，Listing CVR 和总销售额不可确认。"
        : "缺少当前窗口的 ASIN Business Reports，Listing CVR 和总销售额不可确认。");
    }
    if (!hasAds) missingData.push("缺少当前窗口的 ASIN Targeting 数据，广告 CTR、CVR、ACOS 不可确认。");
    if (!hasLandedCost) missingData.push("缺少 SKU 到岸成本。");
    if (!hasAmazonFees) missingData.push("缺少 Amazon/FBA 费用。");
    if (!listing) missingData.push("缺少 Listing 状态、Buy Box 和图片/A+ 快照。");
    if (!stock) missingData.push("缺少库存快照。");
    if (windowMismatch) missingData.push("广告销售额高于总销售额，Ads 与 Business Reports 窗口或归因口径不一致。");
    const signals: AmazonAsinDiagnosticSignal[] = [];
    const addSignal = (
      code: string,
      category: AmazonAsinDiagnosticSignal["category"],
      priority: AmazonAsinDiagnosticSignal["priority"],
      issue: string,
      evidence: string,
      recommendedAction: string
    ) => signals.push({ code, category, priority, issue, evidence, recommendedAction, requiresHumanConfirmation: true });

    if (windowMismatch) {
      addSignal("ASIN_DATA_WINDOW_MISMATCH", "data", "P0", "广告与总销售额口径冲突", `窗口 ${dataWindow}：广告销售额 ${adSales.toFixed(2)} > 总销售额 ${totalSales.toFixed(2)}`, "核对 Ads 与 Business Reports 的站点、时区、归因窗口和币种；修正前禁止利润判断和自动加价。");
    }
    if (listing && !/active|在线|正常/i.test(listing.status)) {
      addSignal("ASIN_LISTING_INACTIVE", "listing", "P0", "Listing 状态异常", `状态=${listing.status || "未知"}`, "人工检查抑制、下架、审核、合规和账号健康状态。");
    }
    if (stock?.riskLevel === "P0") {
      addSignal("ASIN_INVENTORY_P0", "inventory", "P0", "库存可能早于补货周期耗尽", `覆盖 ${stock.coverageDays.toFixed(1)} 天，补货周期 ${stock.leadTimeDays} 天`, "人工确认补货、运输和广告降速方案，不自动下采购单。");
    }
    if (sessions >= 30 && unitsOrdered === 0) {
      addSignal("LISTING_ZERO_CONVERSION", "conversion", "P0", "ASIN 有流量但 0 转化", `${dataWindow}：Units Ordered / Sessions = 0 / ${sessions} = 0.00%`, "按搜索词相关性、价格/Coupon、主图、Review、标题五点、A+、Buy Box 和库存顺序排查，人工确认改版。");
    } else if (sessions >= 30 && listingConversionRate !== null && listingConversionRate < effectiveConfig.minConversionRate) {
      addSignal("LISTING_CVR_BELOW_TARGET", "conversion", "P1", "Listing CVR 低于设置下限", `${dataWindow}：${unitsOrdered} / ${sessions} = ${formatRate(listingConversionRate)}，下限 ${formatRate(effectiveConfig.minConversionRate)}`, "先核对广告搜索词与页面承接，再检查价格、主图、Review、五点、A+、Buy Box 和库存；只生成改版任务，不自动提交。");
    }
    if (listing && !/won|有|yes|true/i.test(listing.buyBoxStatus)) {
      addSignal("ASIN_BUY_BOX_LOST", "buy-box", "P1", "Buy Box 可能影响转化", `Buy Box=${listing.buyBoxStatus || "未知"}`, "人工检查价格、配送、库存、账号健康和跟卖情况。");
    }
    if (adClicks >= effectiveConfig.minClicks && adSpend >= effectiveConfig.minSpend && adSales === 0) {
      addSignal("ASIN_AD_SPEND_ZERO_SALES", "ads", "P1", "广告花费已达阈值但销售额为 0", `${dataWindow}：点击 ${adClicks}，花费 ${adSpend.toFixed(2)}，广告销售额 0`, "先检查搜索词相关性和 Listing 承接，再生成降竞价或否词候选；否词仍需人工确认。");
    } else if (adClicks >= effectiveConfig.minClicks && adConversionRate !== null && adConversionRate < effectiveConfig.minConversionRate) {
      addSignal("ASIN_AD_CVR_BELOW_TARGET", "ads", "P1", "广告 CVR 低于设置下限", `${dataWindow}：${adOrders} / ${adClicks} = ${formatRate(adConversionRate)}，下限 ${formatRate(effectiveConfig.minConversionRate)}`, "拆分搜索词意图、匹配方式与 Listing 承接，优先处理高点击低转化流量。");
    }
    if (adImpressions >= 100 && ctr !== null && ctr < effectiveConfig.minCtr) {
      addSignal("ASIN_CTR_BELOW_TARGET", "traffic", "P1", "广告 CTR 低于设置下限", `${dataWindow}：${adClicks} / ${adImpressions} = ${formatRate(ctr)}，下限 ${formatRate(effectiveConfig.minCtr)}`, "检查主图首屏吸引力、关键词相关性和广告位，不直接扩大预算。");
    }
    if (acos !== null && acos > effectiveConfig.targetAcos) {
      addSignal("ASIN_ACOS_ABOVE_TARGET", "ads", "P1", "ASIN ACOS 高于目标", `${dataWindow}：${formatRate(acos)} > ${formatRate(effectiveConfig.targetAcos)}`, "按目标 ACOS 生成保守降竞价候选，并同步检查 Listing 转化；执行仍受本地竞价守卫约束。");
    }
    if (tacos !== null && tacos > effectiveConfig.maxAdCostPercent) {
      addSignal("ASIN_TACOS_ABOVE_LIMIT", "cost", "P1", "ASIN 广告成本占比超限", `${dataWindow}：广告花费 / 总销售额 = ${adSpend.toFixed(2)} / ${totalSales.toFixed(2)} = ${formatRate(tacos)}，上限 ${formatRate(effectiveConfig.maxAdCostPercent)}`, "降低低效流量并检查自然销售承接，不自动调整预算。");
    }
    if (productCostRate !== null && productCostRate > effectiveConfig.maxProductCostPercent) {
      addSignal("ASIN_PRODUCT_COST_ABOVE_LIMIT", "cost", "P1", "ASIN 产品成本占比超限", `${formatRate(productCostRate)} > ${formatRate(effectiveConfig.maxProductCostPercent)}`, "人工核对到岸成本、售价和促销结构；系统不自动改价。");
    }
    if (totalCostRate !== null && totalCostRate > effectiveConfig.maxTotalCostPercent) {
      addSignal("ASIN_TOTAL_COST_ABOVE_LIMIT", "cost", "P0", "ASIN 总成本占比超限", `${formatRate(totalCostRate)} > ${formatRate(effectiveConfig.maxTotalCostPercent)}，预估利润率 ${formatRate(estimatedProfitRate || 0)}`, "立即人工复核广告、成本、售价和费用口径；停止自动加价，不自动改预算或价格。");
    }
    if (listing && (listing.imageCount < 7 || !/active|已启用|yes/i.test(listing.aplusStatus))) {
      addSignal("ASIN_CREATIVE_GAP", "listing", "P2", "图片或 A+ 资产不足", `图片数=${listing.imageCount}，A+=${listing.aplusStatus || "未知"}`, "生成主图、副图、尺寸图、对比图、场景图和 A+ Brief，人工审核后制作。");
    }
    if (missingData.length > 0 && !windowMismatch) {
      addSignal("ASIN_DATA_INCOMPLETE", "data", "P2", "ASIN 诊断数据不完整", missingData.join("；"), "补齐缺失报表和成本后再做利润判断；当前禁止自动加价。");
    }

    const nonDataSignals = signals.filter((item) => item.category !== "data");
    const status: AmazonAsinDiagnostic["status"] = signals.some((item) => item.priority === "P0")
      ? "critical"
      : nonDataSignals.length > 0
        ? "warning"
        : missingData.length > 0
          ? "insufficient-data"
          : "healthy";
    const dataCompleteness: AmazonAsinDiagnostic["dataCompleteness"] = costComplete
      ? "complete"
      : hasBusiness || hasAds
        ? "partial"
        : "missing";
    return {
      ...identity,
      windowDays,
      dataWindow,
      sessions,
      unitsOrdered,
      totalSales,
      listingConversionRate,
      adImpressions,
      adClicks,
      adOrders,
      adSpend,
      adSales,
      ctr,
      adConversionRate,
      cpc,
      acos,
      tacos,
      roas,
      productCostRate,
      totalCostRate,
      estimatedProfitRate,
      listingStatus: listing?.status || "未知",
      buyBoxStatus: listing?.buyBoxStatus || "未知",
      imageCount: listing?.imageCount ?? null,
      aplusStatus: listing?.aplusStatus || "未知",
      inventoryCoverageDays: stock?.coverageDays ?? null,
      inventoryRiskLevel: stock?.riskLevel || "MISSING",
      dataCompleteness,
      missingData,
      thresholds: {
        targetAcos: effectiveConfig.targetAcos,
        maxProductCostPercent: effectiveConfig.maxProductCostPercent,
        maxAdCostPercent: effectiveConfig.maxAdCostPercent,
        maxTotalCostPercent: effectiveConfig.maxTotalCostPercent,
        minCtr: effectiveConfig.minCtr,
        minConversionRate: effectiveConfig.minConversionRate
      },
      status,
      signals
    };
  }).sort((a, b) => diagnosticStatusScore(a.status) - diagnosticStatusScore(b.status) || a.asin.localeCompare(b.asin));

  const signalCounts = diagnostics.reduce((counts, item) => {
    for (const signal of item.signals) counts[signal.priority] += 1;
    return counts;
  }, { P0: 0, P1: 0, P2: 0 });
  const storeId = diagnostics[0]?.storeId
    || snapshots.listings[0]?.storeId
    || snapshots.adTargets[0]?.storeId
    || snapshots.inventory[0]?.storeId
    || snapshots.businessReports[0]?.storeId
    || "";
  return {
    storeId,
    generatedAt: now.toISOString(),
    windowDays,
    dataWindow,
    summary: diagnostics.length === 0
      ? "当前窗口没有可诊断的 ASIN 数据。"
      : `诊断 ${diagnostics.length} 个 ASIN：P0 ${signalCounts.P0}，P1 ${signalCounts.P1}，P2 ${signalCounts.P2}。`,
    diagnostics,
    signalCounts,
    automationBoundary: "ASIN 诊断只生成证据和人工任务；竞价自动资格仍只能由本地广告规则守卫产生。"
  };
}

function diagnosticStatusScore(status: AmazonAsinDiagnostic["status"]) {
  return status === "critical" ? 0 : status === "warning" ? 1 : status === "insufficient-data" ? 2 : 3;
}

export function normalizeMetricWindowDays(value: unknown): 7 | 14 | 30 {
  const parsed = Number(value);
  return parsed === 14 || parsed === 30 ? parsed : 7;
}

const inventoryForecastSafetyStockDays = 14;

export function getAmazonInventoryForecast(
  requestedStoreId?: string,
  requestedWindowDays: unknown = 14,
  now = new Date()
): AmazonInventoryForecastResult {
  return buildAmazonInventoryForecast(getAmazonSnapshots(requestedStoreId), requestedWindowDays, now);
}

export function buildAmazonInventoryForecast(
  snapshots: AmazonSnapshotsResult,
  requestedWindowDays: unknown = 14,
  now = new Date()
): AmazonInventoryForecastResult {
  const config = snapshots.config;
  const windowDays = normalizeMetricWindowDays(requestedWindowDays);
  const currentDate = toTimeZoneDateOnly(now, config.marketplaceTimeZone);
  const windowEndDate = addDays(currentDate, -config.dataLagDays);
  const windowStartDate = addDays(windowEndDate, 1 - windowDays);
  const dataWindow = `${windowStartDate} - ${windowEndDate}`;
  const inWindow = (date: string) => Boolean(date && date >= windowStartDate && date <= windowEndDate);
  const inventory = latestCurrentByKey(
    snapshots.inventory,
    (item) => `${item.storeId}:${item.asin}:${item.sku}`
  );
  const business = latestByKey(
    selectLatestSnapshotBatchPerDate(
      snapshots.businessReports.filter((item) => inWindow(item.date) && item.asin !== "STORE-TOTAL")
    ),
    (item) => `${item.storeId}:${item.asin}:${item.sku}:${item.date}`
  ).filter(hasExplicitDailyBusinessReportDate);
  const keyFor = (item: { storeId: string; asin: string; sku: string }) => `${item.storeId}:${item.asin}:${item.sku}`;
  const inventoryByKey = new Map(inventory.map((item) => [keyFor(item), item]));
  const identities = new Map<string, { storeId: string; marketplace: string; asin: string; sku: string }>();
  for (const item of [...inventory, ...business]) {
    if (!item.storeId || !item.asin || item.asin === "STORE-TOTAL") continue;
    identities.set(keyFor(item), {
      storeId: item.storeId,
      marketplace: item.marketplace || config.marketplace,
      asin: item.asin,
      sku: item.sku
    });
  }

  const recentStartDate = addDays(windowEndDate, -6);
  const previousStartDate = addDays(windowEndDate, -13);
  const previousEndDate = addDays(windowEndDate, -7);
  const items = Array.from(identities.values()).map((identity): AmazonInventoryForecastItem => {
    const key = keyFor(identity);
    const stock = inventoryByKey.get(key) || null;
    const rows = business.filter((item) => keyFor(item) === key);
    const dailyUnits = new Map<string, number>();
    for (const row of rows) {
      dailyUnits.set(row.date, (dailyUnits.get(row.date) || 0) + Math.max(0, row.unitsOrdered));
    }
    const observedDays = dailyUnits.size;
    const observedUnits = Array.from(dailyUnits.values()).reduce((sum, value) => sum + value, 0);
    const observedDailyDemand = observedDays > 0 ? roundRate(observedUnits / observedDays) : null;
    const recentValues = Array.from(dailyUnits.entries())
      .filter(([date]) => date >= recentStartDate && date <= windowEndDate)
      .map(([, value]) => value);
    const recentObservedDays = recentValues.length;
    const recent7DailyDemand = recentObservedDays > 0
      ? roundRate(recentValues.reduce((sum, value) => sum + value, 0) / recentObservedDays)
      : null;
    const previousValues = Array.from(dailyUnits.entries())
      .filter(([date]) => date >= previousStartDate && date <= previousEndDate)
      .map(([, value]) => value);
    const previousDailyDemand = previousValues.length > 0
      ? previousValues.reduce((sum, value) => sum + value, 0) / previousValues.length
      : null;
    const velocityTrendPercent = recent7DailyDemand !== null && previousDailyDemand !== null && previousDailyDemand > 0
      ? roundRate((recent7DailyDemand - previousDailyDemand) / previousDailyDemand)
      : null;
    const reportedDailySales = stock && stock.dailySales > 0 ? roundRate(stock.dailySales) : null;
    const demandCandidates = [reportedDailySales, observedDailyDemand, recent7DailyDemand]
      .filter((value): value is number => value !== null && Number.isFinite(value) && value > 0);
    const forecastDailyDemand = demandCandidates.length > 0 ? roundRate(Math.max(...demandCandidates)) : null;
    const available = stock ? Math.max(0, stock.available) : null;
    const reserved = stock ? Math.max(0, stock.reserved) : null;
    const inbound = stock ? Math.max(0, stock.inbound) : null;
    const leadTimeDays = stock && stock.leadTimeDays > 0 ? stock.leadTimeDays : null;
    const availableCoverageDays = available !== null && forecastDailyDemand
      ? roundRate(available / forecastDailyDemand)
      : null;
    const totalCoverageDays = available !== null && inbound !== null && forecastDailyDemand
      ? roundRate((available + inbound) / forecastDailyDemand)
      : null;
    const targetCoverageDays = leadTimeDays === null ? null : leadTimeDays + inventoryForecastSafetyStockDays;
    const projectedStockoutDate = availableCoverageDays === null
      ? null
      : addDays(currentDate, Math.floor(availableCoverageDays));
    const recommendedOrderDate = availableCoverageDays === null || leadTimeDays === null
      ? null
      : addDays(currentDate, Math.floor(availableCoverageDays - leadTimeDays - inventoryForecastSafetyStockDays));
    const recommendedReorderQuantity = forecastDailyDemand === null || available === null || inbound === null || targetCoverageDays === null
      ? null
      : Math.ceil(Math.max(0, forecastDailyDemand * targetCoverageDays - available - inbound));
    let riskLevel: AmazonInventoryForecastItem["riskLevel"] = "UNKNOWN";
    if (availableCoverageDays !== null && totalCoverageDays !== null && leadTimeDays !== null && targetCoverageDays !== null) {
      riskLevel = availableCoverageDays <= leadTimeDays
        ? "P0"
        : availableCoverageDays <= targetCoverageDays || totalCoverageDays > 120
          ? "P1"
          : "P2";
    }
    const missingData: string[] = [];
    if (!stock) missingData.push("缺少当前库存快照");
    if (leadTimeDays === null) missingData.push("缺少有效补货周期");
    if (forecastDailyDemand === null) missingData.push("缺少有效日销，不能计算断货和补货建议");
    if (observedDays < windowDays) missingData.push(`Business Reports 仅覆盖 ${observedDays}/${windowDays} 个完整业务日`);
    if (recentObservedDays < Math.min(7, windowDays)) missingData.push(`最近 7 天仅覆盖 ${recentObservedDays}/${Math.min(7, windowDays)} 个完整业务日`);
    const confidence: AmazonInventoryForecastItem["confidence"] = forecastDailyDemand === null
      ? "low"
      : stock && leadTimeDays !== null && observedDays >= windowDays
      ? "high"
      : stock && leadTimeDays !== null && observedDays >= 7
        ? "medium"
        : "low";
    const evidence = [
      `库存：可售 ${available ?? "缺失"}，在途 ${inbound ?? "缺失"}，补货周期 ${leadTimeDays ?? "缺失"} 天`,
      `日销：库存报告 ${reportedDailySales ?? "缺失"}，窗口均值 ${observedDailyDemand ?? "缺失"}，最近 7 天 ${recent7DailyDemand ?? "缺失"}`,
      `预测取三种有效日销最大值：${forecastDailyDemand ?? "不可计算"}`
    ];
    return {
      ...identity,
      windowDays,
      dataWindow,
      sourceInventorySnapshotId: stock?.id || null,
      sourceRunId: stock?.runId || null,
      available,
      reserved,
      inbound,
      leadTimeDays,
      reportedDailySales,
      observedDailyDemand,
      recent7DailyDemand,
      forecastDailyDemand,
      observedDays,
      recentObservedDays,
      velocityTrendPercent,
      availableCoverageDays,
      totalCoverageDays,
      projectedStockoutDate,
      recommendedOrderDate,
      recommendedReorderQuantity,
      targetCoverageDays,
      riskLevel,
      confidence,
      missingData,
      evidence,
      requiresHumanConfirmation: true
    };
  }).sort((left, right) => {
    const score = { P0: 0, P1: 1, UNKNOWN: 2, P2: 3 } as const;
    return score[left.riskLevel] - score[right.riskLevel]
      || left.asin.localeCompare(right.asin)
      || left.sku.localeCompare(right.sku);
  });
  const riskCounts = items.reduce((counts, item) => {
    counts[item.riskLevel] += 1;
    return counts;
  }, { P0: 0, P1: 0, P2: 0, UNKNOWN: 0 });
  const storeId = items[0]?.storeId || inferSnapshotStoreId(snapshots) || "amazon-us-store";
  const marketplace = items[0]?.marketplace || config.marketplace;
  return {
    storeId,
    marketplace,
    generatedAt: now.toISOString(),
    windowDays,
    windowStartDate,
    windowEndDate,
    dataWindow,
    safetyStockDays: inventoryForecastSafetyStockDays,
    summary: items.length === 0
      ? "当前店铺没有可用于库存预测的库存或 Business Reports 数据。"
      : `预测 ${items.length} 个 SKU：P0 ${riskCounts.P0}，P1 ${riskCounts.P1}，正常 ${riskCounts.P2}，数据未知 ${riskCounts.UNKNOWN}。`,
    riskCounts,
    items,
    automationBoundary: "库存预测只生成证据、日期和建议数量；采购、补货计划和页面提交始终需要人工确认。"
  };
}

export function getAmazonMetrics(requestedStoreId?: string, requestedWindowDays: unknown = 7, now = new Date(), requestedWindowEndDate?: string): AmazonMetricsSummary {
  const snapshots = getAmazonSnapshots(requestedStoreId);
  const storeId = requestedStoreId || inferSnapshotStoreId(snapshots) || getActiveAmazonStoreId() || "amazon-us-store";
  const config = resolveAmazonStoreMonitorConfig(storeId, snapshots.config);
  const windowDays = normalizeMetricWindowDays(requestedWindowDays);
  const explicitWindowEndDate = normalizeMetricWindowEndDate(requestedWindowEndDate);
  const windowEndDate = explicitWindowEndDate || addDays(toTimeZoneDateOnly(now, config.marketplaceTimeZone), -config.dataLagDays);
  const windowStartDate = addDays(windowEndDate, 1 - windowDays);
  const inWindow = (date: string) => Boolean(date && date >= windowStartDate && date <= windowEndDate);
  const ads = latestByKey(
    selectLatestSnapshotBatchPerDate(snapshots.adTargets.filter((item) => inWindow(item.date))),
    (item) => `${item.storeId}:${item.targetId}:${item.date}`
  );
  const businessCandidates = latestByKey(
    selectLatestSnapshotBatchPerDate((snapshots.businessReports || []).filter((item) => inWindow(item.date))),
    (item) => `${item.storeId}:${item.asin}:${item.sku}:${item.date}`
  );
  const allBusiness = businessCandidates.filter(hasExplicitDailyBusinessReportDate);
  const excludedBusinessCount = businessCandidates.length - allBusiness.length;
  const detailedBusiness = allBusiness.filter((item) => item.asin !== "STORE-TOTAL");
  const business = detailedBusiness.length > 0 ? detailedBusiness : allBusiness;
  const marketplace = business[0]?.marketplace || businessCandidates[0]?.marketplace || ads[0]?.marketplace || config.marketplace;
  const costs = listAmazonSkuCosts();
  const inventory = latestCurrentByKey(snapshots.inventory, (item) => `${item.storeId}:${item.asin}:${item.sku}`);
  const inventoryMap = new Map(inventory.map((item) => [`${item.storeId}:${item.asin}:${item.sku}`, item]));
  const costMap = new Map(costs.map((item) => [`${item.storeId}:${item.asin}:${item.sku}`, item]));
  const missingData: string[] = [];

  const adSales = ads.reduce((sum, item) => sum + Math.max(0, item.sales), 0);
  const adSpend = ads.reduce((sum, item) => sum + Math.max(0, item.spend), 0);
  const impressions = ads.reduce((sum, item) => sum + Math.max(0, item.impressions), 0);
  const clicks = ads.reduce((sum, item) => sum + Math.max(0, item.clicks), 0);
  const adOrders = ads.reduce((sum, item) => sum + Math.max(0, item.orders), 0);
  const businessSales = business.reduce((sum, item) => sum + Math.max(0, item.orderedProductSales), 0);
  const totalSales = businessSales || adSales;
  const sessions = business.reduce((sum, item) => sum + Math.max(0, item.sessions), 0);
  const units = business.reduce((sum, item) => sum + Math.max(0, item.unitsOrdered), 0);

  let productCost = 0;
  let amazonFees = 0;
  let otherCosts = 0;
  let missingExactCost = false;
  let missingAmazonFee = false;
  for (const row of business) {
    const key = `${row.storeId}:${row.asin}:${row.sku}`;
    const configured = costMap.get(key);
    const unitsOrdered = Math.max(0, row.unitsOrdered);
    const estimatedUnitCost = configured?.landedUnitCost || inventoryMap.get(key)?.purchaseCost || 0;
    productCost += estimatedUnitCost * unitsOrdered;
    if (unitsOrdered > 0 && !configured?.landedUnitCost) missingExactCost = true;

    const reportedAmazonFees = Math.max(0, row.amazonFees);
    if (reportedAmazonFees > 0) {
      amazonFees += reportedAmazonFees;
    } else if (unitsOrdered > 0 && Number(configured?.amazonFeePerUnit || 0) > 0) {
      amazonFees += Number(configured?.amazonFeePerUnit) * unitsOrdered;
    } else if (unitsOrdered > 0) {
      missingAmazonFee = true;
    }

    const reportedOtherCosts = Math.max(0, row.otherCosts);
    otherCosts += reportedOtherCosts > 0
      ? reportedOtherCosts
      : Number(configured?.otherCostPerUnit || 0) * unitsOrdered;
  }
  if (excludedBusinessCount > 0) missingData.push("已采集的 Business Reports 缺少明确的单日 Date，仅保留审计，不进入精确时间窗口。");
  if (business.length === 0) missingData.push(`${windowDays} 天完整日窗口内缺少可用于精确计算的 Business Reports，Listing 转化率和总销售额只能使用广告数据兜底。`);
  if (ads.length === 0) missingData.push(`${windowDays} 天完整日窗口内缺少 Amazon Ads 报表。`);
  if (businessSales > 0 && adSales > businessSales) missingData.push("广告销售额高于总销售额，Amazon Ads 与 Business Reports 的窗口或归因口径不一致。");
  if (businessSales > 0 && units <= 0) missingData.push("Business Reports 有销售额但销量为 0，产品成本占比不可确认。");
  if (missingExactCost || business.length === 0) missingData.push("缺少完整 SKU 到岸成本，利润为估算值。");
  if (missingAmazonFee || amazonFees <= 0) missingData.push("缺少完整 Amazon/FBA 费用，总成本占比和利润率不可确认。");

  productCost = roundMoney(productCost);
  amazonFees = roundMoney(amazonFees);
  otherCosts = roundMoney(otherCosts);
  const totalCost = roundMoney(productCost + adSpend + amazonFees + otherCosts);
  const estimatedProfit = roundMoney(totalSales - totalCost);
  const ctr = impressions > 0 ? clicks / impressions : 0;
  const adConversionRate = clicks > 0 ? adOrders / clicks : 0;
  const listingConversionRate = sessions > 0 ? units / sessions : null;
  const acos = adSales > 0 ? adSpend / adSales : null;
  const tacos = totalSales > 0 ? adSpend / totalSales : null;
  const roas = adSpend > 0 ? adSales / adSpend : null;
  const productCostConfirmed = business.length > 0 && businessSales > 0 && units > 0 && !missingExactCost;
  const allCostRatesConfirmed = productCostConfirmed && !missingAmazonFee && amazonFees > 0 && ads.length > 0;
  const productCostRate = productCostConfirmed ? productCost / totalSales : null;
  const totalCostRate = allCostRatesConfirmed ? totalCost / totalSales : null;
  const estimatedProfitRate = allCostRatesConfirmed ? estimatedProfit / totalSales : null;
  const thresholdViolations: string[] = [];
  if (ads.length > 0 && adSpend > 0 && adSales === 0) thresholdViolations.push(`广告花费 ${adSpend.toFixed(2)}，广告销售额为 0，ACOS 不可计算`);
  if (businessSales > 0 && adSales > businessSales) thresholdViolations.push(`广告销售额 ${roundMoney(adSales).toFixed(2)} 高于总销售额 ${roundMoney(businessSales).toFixed(2)}，禁止用于自动决策`);
  if (productCostRate !== null && productCostRate > config.maxProductCostPercent) thresholdViolations.push(`产品成本占比 ${formatRate(productCostRate)} 超出 ${formatRate(config.maxProductCostPercent)}`);
  if (tacos !== null && tacos > config.maxAdCostPercent) thresholdViolations.push(`广告成本占比 ${formatRate(tacos)} 超出 ${formatRate(config.maxAdCostPercent)}`);
  if (totalCostRate !== null && totalCostRate > config.maxTotalCostPercent) thresholdViolations.push(`总成本占比 ${formatRate(totalCostRate)} 超出 ${formatRate(config.maxTotalCostPercent)}`);
  if (ads.length > 0 && impressions > 0 && ctr < config.minCtr) thresholdViolations.push(`广告 CTR ${formatRate(ctr)} 低于 ${formatRate(config.minCtr)}`);
  if (listingConversionRate !== null && listingConversionRate < config.minConversionRate) thresholdViolations.push(`Listing CVR ${formatRate(listingConversionRate)} 低于 ${formatRate(config.minConversionRate)}`);
  if (totalSales > 0 && !productCostConfirmed) thresholdViolations.push("产品成本占比不可确认：请补齐全部 SKU 到岸成本");
  if (totalSales > 0 && !allCostRatesConfirmed) thresholdViolations.push("总成本占比和利润率不可确认：请补齐广告、到岸成本及 Amazon/FBA 费用");
  return {
    storeId,
    marketplace,
    windowDays,
    windowStartDate,
    windowEndDate,
    attributionLagDays: config.dataLagDays,
    dataWindow: `${windowStartDate} - ${windowEndDate}`,
    totalSales: roundMoney(totalSales),
    adSales: roundMoney(adSales),
    adSpend: roundMoney(adSpend),
    impressions,
    clicks,
    adOrders,
    sessions,
    unitsOrdered: units,
    cpc: clicks > 0 ? roundMoney(adSpend / clicks) : null,
    productCost,
    amazonFees,
    otherCosts,
    totalCost,
    estimatedProfit,
    ctr: roundRate(ctr),
    adConversionRate: roundRate(adConversionRate),
    listingConversionRate: listingConversionRate === null ? null : roundRate(listingConversionRate),
    acos: acos === null ? null : roundRate(acos),
    tacos: tacos === null ? null : roundRate(tacos),
    roas: roas === null ? null : roundRate(roas),
    productCostRate: productCostRate === null ? null : roundRate(productCostRate),
    totalCostRate: totalCostRate === null ? null : roundRate(totalCostRate),
    estimatedProfitRate: estimatedProfitRate === null ? null : roundRate(estimatedProfitRate),
    dataCompleteness: allCostRatesConfirmed && missingData.length === 0 ? "complete" : business.length > 0 || ads.length > 0 ? "partial" : "missing",
    missingData,
    thresholdViolations
  };
}

function normalizeMetricWindowEndDate(value: unknown) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  return Number.isNaN(new Date(`${text}T00:00:00.000Z`).getTime()) ? "" : text;
}

function buildPrecisionViolations(input: {
  ctr: number;
  conversionRate: number;
  adCostRate: number;
  productCostRate: number | null;
  totalCostRate: number | null;
  sales: number;
  spend: number;
  config: AmazonMonitorConfig;
}) {
  const items: string[] = [];
  if (input.sales <= 0 && input.spend > 0) {
    items.push("销售额为 0，广告成本占比不可承受");
  }
  if (input.productCostRate !== null && Number.isFinite(input.productCostRate) && input.productCostRate > input.config.maxProductCostPercent) {
    items.push(`产品成本占比 ${formatRate(input.productCostRate)} 超出上限 ${formatRate(input.config.maxProductCostPercent)}`);
  }
  if (Number.isFinite(input.adCostRate) && input.adCostRate > input.config.maxAdCostPercent) {
    items.push(`广告成本占比 ${formatRate(input.adCostRate)} 超出上限 ${formatRate(input.config.maxAdCostPercent)}`);
  }
  if (input.totalCostRate !== null && Number.isFinite(input.totalCostRate) && input.totalCostRate > input.config.maxTotalCostPercent) {
    items.push(`总成本占比 ${formatRate(input.totalCostRate)} 超出上限 ${formatRate(input.config.maxTotalCostPercent)}`);
  }
  if (input.ctr < input.config.minCtr) {
    items.push(`点击率 ${formatRate(input.ctr)} 低于最低 ${formatRate(input.config.minCtr)}`);
  }
  if (input.conversionRate < input.config.minConversionRate) {
    items.push(`转化率 ${formatRate(input.conversionRate)} 低于最低 ${formatRate(input.config.minConversionRate)}`);
  }
  return items;
}

export function calculateSafeBidCeiling(ad: AmazonAdTargetSnapshot, productCost: number, config: AmazonMonitorConfig) {
  if (ad.sales <= 0 || ad.clicks <= 0) {
    return null;
  }
  const maxSpendByAcos = ad.sales * config.maxAdCostPercent;
  const maxSpendByTotalCost = ad.sales * config.maxTotalCostPercent - productCost;
  const maxSpend = Math.min(maxSpendByAcos, maxSpendByTotalCost);
  if (maxSpend <= 0) {
    return 0;
  }
  return roundMoney(maxSpend / ad.clicks);
}

export function buildAdOptimizerPrompt(snapshots: AmazonSnapshotsResult, baseReport: AmazonAdOptimizationReport, config: AmazonMonitorConfig) {
  const latestListings = latestCurrentByKey(snapshots.listings, (item) => `${item.storeId}:${item.asin}:${item.sku}`);
  const latestInventory = latestCurrentByKey(snapshots.inventory, (item) => `${item.storeId}:${item.asin}:${item.sku}`);
  return [
    "你是 Amazon Ads 优化顾问。请基于输入数据输出严格 JSON，不要 Markdown。",
    "目标：回答如何用 GPT 优化广告、怎么调价、怎么更有效、怎么提升转化率。",
    "边界：GPT 只能给建议。自动执行只允许广告关键词/投放目标竞价小步调整，预算、否词、Listing、价格、库存、合规必须人工确认。",
    "JSON 字段必须包含：summary,dataWindow,bidAdjustments,keywordActions,conversionActions,budgetGuidance,sevenDayPlan,guardrails,missingData。",
    "每个 action 必须包含 priority,category,asin,sku,issue,evidence,adjustment,expectedImpact,risk,autoEligible,requiresHumanConfirmation。autoEligible 只能用于规则已允许的竞价调整。",
    JSON.stringify({
      policy: compactMonitorPolicy(config),
      latestListings: latestListings.slice(0, 10).map(compactListingForProvider),
      latestInventory: latestInventory.slice(0, 10).map(compactInventoryForProvider),
      localRuleReport: {
        summary: baseReport.summary,
        dataWindow: baseReport.dataWindow,
        precisionMetrics: baseReport.precisionMetrics.slice(0, 30).map(compactPrecisionMetricForProvider),
        bidAdjustments: baseReport.bidAdjustments.slice(0, 12),
        keywordActions: baseReport.keywordActions.slice(0, 12),
        conversionActions: baseReport.conversionActions.slice(0, 12),
        budgetGuidance: baseReport.budgetGuidance.slice(0, 12),
        missingData: baseReport.missingData
      }
    }, null, 2)
  ].join("\n");
}

export function normalizeAdOptimizationReport(
  input: Partial<AmazonAdOptimizationReport>,
  options: { trustLocalAutomation?: boolean } = {}
): AmazonAdOptimizationReport {
  return {
    mode: input.mode === "api" ? "api" : "rules",
    summary: stringOr(input.summary, "广告优化报告已生成。"),
    dataWindow: stringOr(input.dataWindow, "未知数据窗口"),
    precisionMetrics: normalizePrecisionMetrics(input.precisionMetrics),
    bidAdjustments: normalizeAdOptimizationItems(input.bidAdjustments, "bid", Boolean(options.trustLocalAutomation)),
    keywordActions: normalizeAdOptimizationItems(input.keywordActions, "keyword", false),
    conversionActions: normalizeAdOptimizationItems(input.conversionActions, "conversion", false),
    budgetGuidance: normalizeAdOptimizationItems(input.budgetGuidance, "budget", false),
    sevenDayPlan: normalizeStringArray(input.sevenDayPlan),
    guardrails: normalizeStringArray(input.guardrails),
    missingData: normalizeStringArray(input.missingData)
  };
}

function normalizeAdOptimizationItems(items: unknown, fallbackCategory: AmazonAdOptimizationItem["category"], trustLocalAutomation: boolean) {
  if (!Array.isArray(items)) return [];
  return items.slice(0, 24).map((raw) => {
    const item = raw && typeof raw === "object" ? raw as Partial<AmazonAdOptimizationItem> : {};
    const category = item.category || fallbackCategory;
    const autoEligible = trustLocalAutomation && category === "bid" && Boolean(item.autoEligible);
    return {
      priority: item.priority === "P0" || item.priority === "P1" || item.priority === "P2" ? item.priority : "P2",
      category,
      asin: stringOr(item.asin, "B0UNKNOWN"),
      sku: stringOr(item.sku, "SKU-UNKNOWN"),
      targetId: item.targetId ? String(item.targetId) : undefined,
      targetText: item.targetText ? String(item.targetText) : undefined,
      issue: stringOr(item.issue, "待检查事项"),
      evidence: stringOr(item.evidence, "缺少证据，需补充数据。"),
      adjustment: stringOr(item.adjustment, "人工复核后处理。"),
      expectedImpact: stringOr(item.expectedImpact, "提升广告效率。"),
      risk: stringOr(item.risk, "中"),
      autoEligible,
      requiresHumanConfirmation: category === "bid" ? !autoEligible || Boolean(item.requiresHumanConfirmation) : true,
      originalBid: item.originalBid ?? null,
      suggestedBid: item.suggestedBid ?? null
    };
  });
}

export function enforceLocalBidAutomationBoundary(
  aiItems: AmazonAdOptimizationItem[],
  localItems: AmazonAdOptimizationItem[]
) {
  const localByTarget = new Map(localItems.filter((item) => item.targetId).map((item) => [String(item.targetId), item]));
  return aiItems.map((item) => {
    const local = item.targetId ? localByTarget.get(String(item.targetId)) : undefined;
    const autoEligible = Boolean(local?.autoEligible);
    return {
      ...item,
      autoEligible,
      requiresHumanConfirmation: !autoEligible,
      originalBid: autoEligible ? local?.originalBid ?? null : item.originalBid ?? null,
      suggestedBid: autoEligible ? local?.suggestedBid ?? null : item.suggestedBid ?? null
    };
  });
}

function forceHumanConfirmation(item: AmazonAdOptimizationItem): AmazonAdOptimizationItem {
  return { ...item, autoEligible: false, requiresHumanConfirmation: true };
}

function normalizePrecisionMetrics(items: unknown): AmazonAdPrecisionMetric[] {
  if (!Array.isArray(items)) return [];
  return items.slice(0, 100).map((raw) => {
    const item = raw && typeof raw === "object" ? raw as Partial<AmazonAdPrecisionMetric> : {};
    const status = item.status === "over-limit" || item.status === "warning" || item.status === "ok" ? item.status : "warning";
    return {
      asin: stringOr(item.asin, "B0UNKNOWN"),
      sku: stringOr(item.sku, "SKU-UNKNOWN"),
      targetId: stringOr(item.targetId, ""),
      targetText: stringOr(item.targetText, ""),
      matchType: stringOr(item.matchType, ""),
      state: stringOr(item.state, ""),
      currentBid: toNumber(item.currentBid),
      suggestedBid: toNumber(item.suggestedBid),
      impressions: toInt(item.impressions),
      clicks: toInt(item.clicks),
      ctr: roundRate(toNumber(item.ctr)),
      spend: roundMoney(toNumber(item.spend)),
      cpc: roundMoney(toNumber(item.cpc)),
      orders: toInt(item.orders),
      sales: roundMoney(toNumber(item.sales)),
      totalSales: roundMoney(toNumber(item.totalSales)),
      salesShareRate: roundRate(toNumber(item.salesShareRate)),
      conversionRate: roundRate(toNumber(item.conversionRate)),
      listingConversionRate: item.listingConversionRate === null || item.listingConversionRate === undefined ? null : roundRate(toNumber(item.listingConversionRate)),
      acos: item.acos === null || item.acos === undefined ? null : roundRate(toNumber(item.acos)),
      tacos: item.tacos === null || item.tacos === undefined ? null : roundRate(toNumber(item.tacos)),
      roas: roundRate(toNumber(item.roas)),
      productCost: roundMoney(toNumber(item.productCost)),
      productCostRate: item.productCostRate === null || item.productCostRate === undefined ? null : roundRate(toNumber(item.productCostRate)),
      adCostRate: item.adCostRate === null || item.adCostRate === undefined ? null : roundRate(toNumber(item.adCostRate)),
      totalCostRate: item.totalCostRate === null || item.totalCostRate === undefined ? null : roundRate(toNumber(item.totalCostRate)),
      estimatedProfit: roundMoney(toNumber(item.estimatedProfit)),
      estimatedProfitRate: item.estimatedProfitRate === null || item.estimatedProfitRate === undefined ? null : roundRate(toNumber(item.estimatedProfitRate)),
      amazonFees: roundMoney(toNumber(item.amazonFees)),
      otherCosts: roundMoney(toNumber(item.otherCosts)),
      dataCompleteness: item.dataCompleteness === "complete" || item.dataCompleteness === "partial" ? item.dataCompleteness : "missing",
      safeBidCeiling: item.safeBidCeiling === null || item.safeBidCeiling === undefined ? null : roundMoney(toNumber(item.safeBidCeiling)),
      status,
      violations: normalizeStringArray(item.violations)
    };
  });
}

function makeAdOptimizationItem(input: {
  priority: "P0" | "P1" | "P2";
  category: AmazonAdOptimizationItem["category"];
  ad: AmazonAdTargetSnapshot;
  issue: string;
  evidence: string;
  adjustment: string;
  expectedImpact: string;
  risk: string;
  autoEligible: boolean;
  requiresHumanConfirmation: boolean;
  originalBid?: number | null;
  suggestedBid?: number | null;
}): AmazonAdOptimizationItem {
  return {
    priority: input.priority,
    category: input.category,
    asin: input.ad.asin,
    sku: input.ad.sku,
    targetId: input.ad.targetId,
    targetText: input.ad.targetText,
    issue: input.issue,
    evidence: input.evidence,
    adjustment: input.adjustment,
    expectedImpact: input.expectedImpact,
    risk: input.risk,
    autoEligible: input.autoEligible,
    requiresHumanConfirmation: input.requiresHumanConfirmation,
    originalBid: input.originalBid ?? null,
    suggestedBid: input.suggestedBid ?? null
  };
}

function describeAdDataWindow(ads: AmazonAdTargetSnapshot[]) {
  const dates = [...new Set(ads.map((item) => item.date).filter(Boolean))].sort();
  if (dates.length === 0) return "无广告日期";
  return dates.length === 1 ? dates[0] : `${dates[0]} - ${dates[dates.length - 1]}`;
}

function normalizeStringArray(items: unknown) {
  return Array.isArray(items) ? items.map((item) => String(item)).filter(Boolean).slice(0, 12) : [];
}

function parseJson<T>(text: string | undefined, fallback: T): T {
  if (!text) return fallback;
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const candidate = fenced || trimmed;
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const firstBrace = candidate.indexOf("{");
    const firstBracket = candidate.indexOf("[");
    const start = firstBracket >= 0 && (firstBracket < firstBrace || firstBrace < 0) ? firstBracket : firstBrace;
    const end = candidate.lastIndexOf(start >= 0 && candidate[start] === "[" ? "]" : "}");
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

export function buildMonitorPrompt(snapshots: AmazonSnapshotsResult, recommendations: AmazonRecommendation[], config: AmazonMonitorConfig) {
  const latestListings = latestCurrentByKey(snapshots.listings, (item) => `${item.storeId}:${item.asin}:${item.sku}`);
  const latestAds = latestCurrentByKey(snapshots.adTargets, (item) => `${item.storeId}:${item.targetId}`);
  const latestInventory = latestCurrentByKey(snapshots.inventory, (item) => `${item.storeId}:${item.asin}:${item.sku}`);
  return [
    "你是 Amazon 运营诊断助手。请基于快照和规则建议，输出简短中文监控摘要。",
    "边界：不能要求自动修改 Listing、预算、否词、库存采购；广告竞价也必须以规则引擎为准。",
    "必须提到 P0 风险、广告转化、库存风险、Listing 缺口和人工确认事项。",
    JSON.stringify({
      policy: compactMonitorPolicy(config),
      latestListings: latestListings.slice(0, 5).map(compactListingForProvider),
      latestAds: latestAds.slice(0, 12).map(compactAdForProvider),
      latestInventory: latestInventory.slice(0, 5).map(compactInventoryForProvider),
      ruleRecommendations: recommendations.slice(0, 12).map((item) => ({
        type: item.type,
        priority: item.priority,
        asin: item.asin,
        sku: item.sku,
        issue: item.issue,
        evidence: item.evidence,
        recommendedAction: item.recommendedAction,
        riskLevel: item.riskLevel,
        requiresHumanConfirmation: item.requiresHumanConfirmation
      }))
    }, null, 2)
  ].join("\n");
}

function compactMonitorPolicy(config: AmazonMonitorConfig) {
  return {
    marketplace: config.marketplace,
    marketplaceTimeZone: config.marketplaceTimeZone,
    targetAcos: config.targetAcos,
    maxProductCostPercent: config.maxProductCostPercent,
    maxAdCostPercent: config.maxAdCostPercent,
    maxTotalCostPercent: config.maxTotalCostPercent,
    minCtr: config.minCtr,
    minConversionRate: config.minConversionRate,
    maxBidChangePercent: config.maxBidChangePercent,
    minClicks: config.minClicks,
    minSpend: config.minSpend,
    minOrdersForBidIncrease: config.minOrdersForBidIncrease,
    requireConsecutiveDays: config.requireConsecutiveDays,
    attributionLagDays: config.dataLagDays
  };
}

function compactListingForProvider(item: AmazonListingSnapshot) {
  return {
    asin: item.asin,
    sku: item.sku,
    title: trimProviderText(item.title, 300),
    bullets: trimProviderText(item.bullets, 800),
    description: trimProviderText(item.description, 600),
    aplusStatus: item.aplusStatus,
    imageCount: item.imageCount,
    price: item.price,
    status: item.status,
    buyBoxStatus: item.buyBoxStatus,
    sellableStatus: item.sellableStatus
  };
}

function compactAdForProvider(item: AmazonAdTargetSnapshot) {
  const performance = deriveAdPerformance(item);
  return {
    asin: item.asin,
    sku: item.sku,
    campaignId: item.campaignId,
    campaignName: trimProviderText(item.campaignName, 160),
    adGroupName: trimProviderText(item.adGroupName, 160),
    targetId: item.targetId,
    targetText: trimProviderText(item.targetText, 240),
    matchType: item.matchType,
    state: item.state,
    suggestedBid: item.suggestedBid,
    currentBid: item.currentBid,
    impressions: item.impressions,
    clicks: item.clicks,
    ctr: performance.ctr,
    spend: item.spend,
    cpc: performance.cpc,
    orders: item.orders,
    sales: item.sales,
    acos: performance.acos,
    roas: performance.roas,
    date: item.date
  };
}

function compactInventoryForProvider(item: AmazonInventorySnapshot) {
  return {
    asin: item.asin,
    sku: item.sku,
    available: item.available,
    reserved: item.reserved,
    inbound: item.inbound,
    dailySales: item.dailySales,
    leadTimeDays: item.leadTimeDays,
    coverageDays: item.coverageDays,
    estimatedStockoutDate: item.estimatedStockoutDate,
    riskLevel: item.riskLevel
  };
}

function compactPrecisionMetricForProvider(item: AmazonAdPrecisionMetric) {
  return {
    asin: item.asin,
    sku: item.sku,
    targetId: item.targetId,
    targetText: trimProviderText(item.targetText, 240),
    matchType: item.matchType,
    state: item.state,
    currentBid: item.currentBid,
    impressions: item.impressions,
    clicks: item.clicks,
    ctr: item.ctr,
    spend: item.spend,
    cpc: item.cpc,
    orders: item.orders,
    sales: item.sales,
    totalSales: item.totalSales,
    conversionRate: item.conversionRate,
    listingConversionRate: item.listingConversionRate,
    acos: item.acos,
    tacos: item.tacos,
    roas: item.roas,
    productCostRate: item.productCostRate,
    adCostRate: item.adCostRate,
    totalCostRate: item.totalCostRate,
    estimatedProfitRate: item.estimatedProfitRate,
    dataCompleteness: item.dataCompleteness,
    safeBidCeiling: item.safeBidCeiling,
    status: item.status,
    violations: item.violations
  };
}

function trimProviderText(value: string, maxLength: number) {
  const text = String(value || "").trim();
  return text.length <= maxLength ? text : `${text.slice(0, maxLength)}...`;
}

function normalizeListingSnapshot(input: Partial<AmazonListingSnapshot>, source: AmazonCollectionSource, storeId: string, marketplace: string, collectedAt: string, index: number): AmazonListingSnapshot {
  return {
    id: input.id || randomUUID(),
    storeId,
    marketplace,
    asin: stringOr(input.asin, "B0UNKNOWN"),
    sku: stringOr(input.sku, `SKU-${index + 1}`),
    title: stringOr(input.title, ""),
    bullets: stringOr(input.bullets, ""),
    description: stringOr(input.description, ""),
    aplusStatus: stringOr(input.aplusStatus, "未知"),
    imageCount: toInt(input.imageCount),
    price: toNumber(input.price),
    status: stringOr(input.status, "未知"),
    buyBoxStatus: stringOr(input.buyBoxStatus, "未知"),
    sellableStatus: stringOr(input.sellableStatus, "未知"),
    rawJson: JSON.stringify(input),
    source,
    screenshotPath: input.screenshotPath || null,
    collectedAt
  };
}

function deriveAdPerformance(input: Pick<AmazonAdTargetSnapshot, "impressions" | "clicks" | "spend" | "orders" | "sales">) {
  const impressions = Math.max(0, toInt(input.impressions));
  const clicks = Math.max(0, toInt(input.clicks));
  const spend = Math.max(0, toNumber(input.spend));
  const orders = Math.max(0, toInt(input.orders));
  const sales = Math.max(0, toNumber(input.sales));
  return {
    ctr: impressions > 0 ? clicks / impressions : 0,
    conversionRate: clicks > 0 ? orders / clicks : 0,
    cpc: clicks > 0 ? spend / clicks : 0,
    acos: sales > 0 ? spend / sales : null,
    roas: spend > 0 ? sales / spend : null
  };
}

function normalizeAdSnapshot(input: Partial<AmazonAdTargetSnapshot>, source: AmazonCollectionSource, storeId: string, marketplace: string, collectedAt: string, index: number): AmazonAdTargetSnapshot {
  const spend = toNumber(input.spend);
  const sales = toNumber(input.sales);
  const clicks = toInt(input.clicks);
  const impressions = toInt(input.impressions);
  const orders = toInt(input.orders);
  const performance = deriveAdPerformance({ impressions, clicks, spend, orders, sales });
  const explicitDate = normalizeReportDate(input.date);
  return {
    id: input.id || randomUUID(),
    storeId,
    marketplace,
    asin: stringOr(input.asin, "B0UNKNOWN"),
    sku: stringOr(input.sku, "SKU-UNKNOWN"),
    campaignId: stringOr(input.campaignId, "campaign-demo"),
    campaignName: stringOr(input.campaignName, "Amazon Ads Campaign"),
    adGroupName: stringOr(input.adGroupName, "Default Ad Group"),
    targetId: stringOr(input.targetId, `target-${index + 1}`),
    targetText: stringOr(input.targetText, `keyword-${index + 1}`),
    matchType: stringOr(input.matchType, "精准"),
    state: stringOr(input.state, "正在投放"),
    suggestedBid: toNumber(input.suggestedBid),
    currentBid: toNumber(input.currentBid),
    impressions,
    clicks,
    ctr: performance.ctr,
    spend,
    cpc: performance.cpc,
    orders,
    sales,
    acos: performance.acos ?? 0,
    roas: performance.roas ?? 0,
    date: explicitDate || toDateOnly(collectedAt),
    rawJson: JSON.stringify({ ...input, _tokenlinkDailyDate: Boolean(explicitDate), _tokenlinkRawDate: input.date || "" }),
    source,
    screenshotPath: input.screenshotPath || null,
    collectedAt
  };
}

function normalizeInventorySnapshot(input: Partial<AmazonInventorySnapshot>, source: AmazonCollectionSource, storeId: string, marketplace: string, collectedAt: string, index: number): AmazonInventorySnapshot {
  const available = toInt(input.available);
  const inbound = toInt(input.inbound);
  const dailySales = toNumber(input.dailySales);
  const leadTimeDays = toInt(input.leadTimeDays);
  const purchaseCost = toNumber(input.purchaseCost);
  const coverageDays = input.coverageDays !== undefined ? toNumber(input.coverageDays) : dailySales > 0 ? (available + inbound) / dailySales : 0;
  const riskLevel = dailySales <= 0 ? "UNKNOWN" : coverageDays < leadTimeDays ? "P0" : coverageDays > 120 ? "P1" : "P2";
  return {
    id: input.id || randomUUID(),
    storeId,
    marketplace,
    asin: stringOr(input.asin, "B0UNKNOWN"),
    sku: stringOr(input.sku, `SKU-${index + 1}`),
    available,
    reserved: toInt(input.reserved),
    inbound,
    dailySales,
    leadTimeDays,
    purchaseCost,
    coverageDays,
    estimatedStockoutDate: input.estimatedStockoutDate || (dailySales > 0 ? addDays(toDateOnly(collectedAt), Math.floor(available / dailySales)) : "未知"),
    cashTied: input.cashTied !== undefined ? toNumber(input.cashTied) : (available + inbound) * purchaseCost,
    riskLevel,
    rawJson: JSON.stringify(input),
    source,
    screenshotPath: input.screenshotPath || null,
    collectedAt
  };
}

function normalizeBusinessReportSnapshot(input: Partial<AmazonBusinessReportSnapshot>, source: AmazonCollectionSource, storeId: string, marketplace: string, collectedAt: string, index: number): AmazonBusinessReportSnapshot {
  const sessions = toInt(input.sessions);
  const unitsOrdered = toInt(input.unitsOrdered);
  const explicitDate = normalizeReportDate(input.date);
  return {
    id: input.id || randomUUID(),
    storeId,
    marketplace,
    asin: stringOr(input.asin, "STORE-TOTAL"),
    sku: stringOr(input.sku, `STORE-${index + 1}`),
    date: explicitDate || toDateOnly(collectedAt),
    sessions,
    pageViews: toInt(input.pageViews),
    buyBoxPercent: input.buyBoxPercent == null ? null : normalizeRatio(input.buyBoxPercent),
    unitsOrdered,
    unitSessionPercent: input.unitSessionPercent == null
      ? sessions > 0 ? unitsOrdered / sessions : null
      : normalizeRatio(input.unitSessionPercent),
    orderedProductSales: toNumber(input.orderedProductSales),
    totalOrderItems: toInt(input.totalOrderItems),
    amazonFees: toNumber(input.amazonFees),
    otherCosts: toNumber(input.otherCosts),
    rawJson: JSON.stringify({ ...input, _tokenlinkDailyDate: Boolean(explicitDate), _tokenlinkRawDate: input.date || "" }),
    source,
    collectedAt
  };
}

function listingFromCsv(row: Record<string, string>): Partial<AmazonListingSnapshot> {
  return {
    asin: pick(row, "asin", "ASIN", "asin1"),
    sku: pick(row, "sku", "SKU", "seller-sku"),
    title: pick(row, "title", "标题", "item-name"),
    bullets: pick(row, "bullets", "五点"),
    description: pick(row, "description", "描述", "item-description"),
    aplusStatus: pick(row, "aplus", "A+", "A+状态"),
    imageCount: toNumber(pick(row, "imageCount", "图片数")),
    price: toNumber(pick(row, "price", "价格")),
    status: pick(row, "status", "状态"),
    buyBoxStatus: pick(row, "buyBox", "Buy Box"),
    sellableStatus: pick(row, "sellable", "可售状态")
  };
}

function adFromCsv(row: Record<string, string>): Partial<AmazonAdTargetSnapshot> {
  const targetText = pick(row, "Targeting", "Keyword Text", "Keyword", "targetText", "关键词", "投放") || "unknown target";
  const targetId = pick(row, "Targeting ID", "Target ID", "Keyword ID", "targetId", "投放ID") || targetText;
  return {
    asin: pick(row, "Advertised ASIN", "asin", "ASIN", "商品ASIN"),
    sku: pick(row, "Advertised SKU", "sku", "SKU", "商品SKU"),
    campaignId: pick(row, "Campaign ID", "Campaign Id", "campaignId", "广告活动ID"),
    campaignName: pick(row, "Campaign Name", "campaign", "广告活动"),
    adGroupName: pick(row, "Ad Group Name", "adGroup", "广告组"),
    targetId,
    targetText,
    matchType: pick(row, "Match Type", "matchType", "投放匹配", "匹配类型"),
    state: pick(row, "Status", "State", "state", "投放状态", "状态"),
    suggestedBid: toNumber(pick(row, "Suggested Bid", "suggestedBid", "建议竞价")),
    currentBid: toNumber(pick(row, "Bid", "currentBid", "关键词竞价", "当前竞价", "竞价")),
    impressions: toNumber(pick(row, "Impressions", "impressions", "展示量", "曝光")),
    clicks: toNumber(pick(row, "Clicks", "clicks", "点击量", "点击")),
    ctr: normalizeRatio(pick(row, "Click-Thru Rate (CTR)", "CTR", "ctr", "点击率")),
    spend: toNumber(pick(row, "Spend", "Cost", "spend", "总成本", "花费")),
    cpc: toNumber(pick(row, "Cost Per Click (CPC)", "CPC", "cpc", "单次点击成本")),
    orders: toNumber(pick(row, "7 Day Total Orders (#)", "14 Day Total Orders (#)", "Orders", "orders", "购买量", "订单")),
    sales: toNumber(pick(row, "7 Day Total Sales", "14 Day Total Sales", "Sales", "sales", "销售额")),
    acos: normalizeRatio(pick(row, "Total Advertising Cost of Sales (ACOS)", "ACOS", "acos", "广告投入产出比")),
    roas: toNumber(pick(row, "Total Return on Advertising Spend (ROAS)", "ROAS", "roas")),
    // Start/End Date describe an aggregate window and must never satisfy the daily automation guard.
    date: pick(row, "Date", "日期")
  };
}

function normalizeReportDate(value: unknown) {
  const text = String(value || "").trim();
  if (!text) return "";
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return text;
  const us = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
}

function inventoryFromCsv(row: Record<string, string>): Partial<AmazonInventorySnapshot> {
  const inbound = pick(row, "inbound", "在途");
  const fbaInbound = [
    "afn-inbound-working-quantity",
    "afn-inbound-shipped-quantity",
    "afn-inbound-receiving-quantity"
  ].reduce((sum, key) => sum + toNumber(pick(row, key)), 0);
  return {
    asin: pick(row, "asin", "ASIN", "asin1"),
    sku: pick(row, "sku", "SKU", "seller-sku"),
    available: toNumber(pick(row, "available", "可售库存", "afn-fulfillable-quantity", "mfn-fulfillable-quantity", "quantity")),
    reserved: toNumber(pick(row, "reserved", "预留", "afn-reserved-quantity")),
    inbound: hasDataValue(inbound) ? toNumber(inbound) : fbaInbound,
    dailySales: toNumber(pick(row, "dailySales", "日均销量")),
    leadTimeDays: toNumber(pick(row, "leadTimeDays", "补货周期")),
    purchaseCost: toNumber(pick(row, "purchaseCost", "采购成本"))
  };
}

function businessReportFromCsv(row: Record<string, string>): Partial<AmazonBusinessReportSnapshot> {
  return {
    asin: pick(row, "asin", "ASIN", "(Parent) ASIN", "(Child) ASIN"),
    sku: pick(row, "sku", "SKU"),
    date: pick(row, "date", "日期"),
    sessions: toNumber(pick(row, "sessions", "Sessions", "Sessions - Total", "Sessions – Total", "会话")),
    pageViews: toNumber(pick(row, "pageViews", "Page Views", "Page Views - Total", "Page Views – Total", "页面浏览量")),
    buyBoxPercent: normalizeRatio(pick(row, "buyBoxPercent", "Buy Box Percentage", "Buy Box 百分比")),
    unitsOrdered: toNumber(pick(row, "unitsOrdered", "Units Ordered", "已订购商品数量")),
    unitSessionPercent: normalizeRatio(pick(row, "unitSessionPercent", "Unit Session Percentage", "单位会话百分比")),
    orderedProductSales: toNumber(pick(row, "orderedProductSales", "Ordered Product Sales", "已订购商品销售额")),
    totalOrderItems: toNumber(pick(row, "totalOrderItems", "Total Order Items", "订单商品种类数")),
    amazonFees: toNumber(pick(row, "amazonFees", "Amazon Fees", "亚马逊费用", "FBA Fees")),
    otherCosts: toNumber(pick(row, "otherCosts", "Other Costs", "其他成本"))
  };
}

function parseCsv(value?: string) {
  if (!value?.trim()) return [];
  const lines = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const delimiter = countDelimiter(lines[0], "\t") > countDelimiter(lines[0], ",") ? "\t" : ",";
  const headers = splitDelimitedLine(lines[0], delimiter).map((item, index) => (index === 0 ? item.replace(/^\uFEFF/, "") : item).trim());
  if (!headers.some(Boolean)) return [];
  return lines.slice(1).map((line) => {
    const cells = splitDelimitedLine(line, delimiter);
    return Object.fromEntries(headers.flatMap((header, index) => header ? [[header, cells[index] ?? ""]] : []));
  }).filter((row) => Object.values(row).some(hasDataValue));
}

function countDelimiter(line: string, delimiter: string) {
  let count = 0;
  let quoted = false;
  for (const char of line) {
    if (char === "\"") quoted = !quoted;
    else if (char === delimiter && !quoted) count += 1;
  }
  return count;
}

function splitDelimitedLine(line: string, delimiter = ",") {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of line) {
    if (char === "\"") quoted = !quoted;
    else if (char === delimiter && !quoted) {
      cells.push(current.trim());
      current = "";
    } else current += char;
  }
  cells.push(current.trim());
  return cells;
}

function insertListingSnapshot(item: AmazonListingSnapshot) {
  db.prepare(`
    INSERT INTO listing_snapshots (
      id, store_id, marketplace, asin, sku, title, bullets, description, aplus_status,
      image_count, price, status, buy_box_status, sellable_status, raw_json, source,
      screenshot_path, collected_at, run_id
    ) VALUES (
      @id, @storeId, @marketplace, @asin, @sku, @title, @bullets, @description, @aplusStatus,
      @imageCount, @price, @status, @buyBoxStatus, @sellableStatus, @rawJson, @source, @screenshotPath, @collectedAt, @runId
    )
  `).run({ ...item, runId: item.runId || null });
}

function insertAdTargetSnapshot(item: AmazonAdTargetSnapshot) {
  db.prepare(`
    INSERT INTO ad_target_snapshots (
      id, store_id, marketplace, asin, sku, campaign_id, campaign_name, ad_group_name, target_id,
      target_text, match_type, state, suggested_bid, current_bid, impressions, clicks, ctr, spend,
      cpc, orders, sales, acos, roas, date, raw_json, source, screenshot_path, collected_at, run_id
    ) VALUES (
      @id, @storeId, @marketplace, @asin, @sku, @campaignId, @campaignName, @adGroupName, @targetId,
      @targetText, @matchType, @state, @suggestedBid, @currentBid, @impressions, @clicks, @ctr, @spend,
      @cpc, @orders, @sales, @acos, @roas, @date, @rawJson, @source, @screenshotPath, @collectedAt, @runId
    )
  `).run({ ...item, runId: item.runId || null });
}

function insertInventorySnapshot(item: AmazonInventorySnapshot) {
  db.prepare(`
    INSERT INTO inventory_snapshots (
      id, store_id, marketplace, asin, sku, available, reserved, inbound, daily_sales,
      lead_time_days, purchase_cost, coverage_days, estimated_stockout_date, cash_tied, risk_level,
      raw_json, source, screenshot_path, collected_at, run_id
    ) VALUES (
      @id, @storeId, @marketplace, @asin, @sku, @available, @reserved, @inbound, @dailySales,
      @leadTimeDays, @purchaseCost, @coverageDays, @estimatedStockoutDate, @cashTied, @riskLevel,
      @rawJson, @source, @screenshotPath, @collectedAt, @runId
    )
  `).run({ ...item, runId: item.runId || null });
}

function insertBusinessReportSnapshot(item: AmazonBusinessReportSnapshot) {
  db.prepare(`
    INSERT INTO business_report_snapshots (
      id, store_id, marketplace, asin, sku, date, sessions, page_views, buy_box_percent,
      units_ordered, unit_session_percent, ordered_product_sales, total_order_items, amazon_fees,
      other_costs, raw_json, source, collected_at, run_id
    ) VALUES (
      @id, @storeId, @marketplace, @asin, @sku, @date, @sessions, @pageViews, @buyBoxPercent,
      @unitsOrdered, @unitSessionPercent, @orderedProductSales, @totalOrderItems, @amazonFees,
      @otherCosts, @rawJson, @source, @collectedAt, @runId
    )
  `).run({ ...item, runId: item.runId || null });
}

function insertRawArtifact(item: AmazonRawArtifact) {
  db.prepare(`
    INSERT OR REPLACE INTO amazon_raw_artifacts (
      id, run_id, kind, file_path, sha256, data_window, source, created_at
    ) VALUES (@id, @runId, @kind, @filePath, @sha256, @dataWindow, @source, @createdAt)
  `).run(item);
}

function insertRecommendation(item: AmazonRecommendation) {
  db.prepare(`
    INSERT INTO recommendations (
      id, store_id, type, priority, asin, sku, target_id, issue, evidence, recommended_action,
      expected_impact, risk_level, allow_auto_apply, requires_human_confirmation, original_value,
      recommended_value, rule_code, status, source_snapshot_id, created_at
    ) VALUES (
      @id, @storeId, @type, @priority, @asin, @sku, @targetId, @issue, @evidence, @recommendedAction,
      @expectedImpact, @riskLevel, @allowAutoApply, @requiresHumanConfirmation, @originalValue,
      @recommendedValue, @ruleCode, @status, @sourceSnapshotId, @createdAt
    )
  `).run({
    ...item,
    allowAutoApply: item.allowAutoApply ? 1 : 0,
    requiresHumanConfirmation: item.requiresHumanConfirmation ? 1 : 0,
    targetId: item.targetId || null,
    originalValue: item.originalValue ?? null,
    recommendedValue: item.recommendedValue ?? null,
    sourceSnapshotId: item.sourceSnapshotId || null
  });
}

function insertAutomationAction(item: AmazonAutomationAction) {
  db.prepare(`
    INSERT INTO automation_actions (
      id, recommendation_id, store_id, source_snapshot_id, execution_mode,
      action_type, status, original_value, new_value, rule,
      before_screenshot, after_screenshot, result_message, operator, created_at, applied_at,
      run_id, verification_json
    ) VALUES (
      @id, @recommendationId, @storeId, @sourceSnapshotId, @executionMode,
      @actionType, @status, @originalValue, @newValue, @rule,
      @beforeScreenshot, @afterScreenshot, @resultMessage, @operator, @createdAt, @appliedAt,
      @runId, @verificationJson
    )
  `).run({
    ...item,
    storeId: item.storeId || "",
    sourceSnapshotId: item.sourceSnapshotId || null,
    executionMode: item.executionMode || null,
    runId: item.runId || null,
    verificationJson: item.verificationJson || null
  });
}

function insertKeywordAsset(item: AmazonKeywordAsset) {
  const normalized = {
    ...item,
    storeId: (item.storeId || "").trim(),
    runId: item.runId || null,
    asin: item.asin.trim().toUpperCase(),
    keyword: item.keyword.trim().replace(/\s+/g, " "),
    source: item.source.trim()
  };
  db.prepare(`
    INSERT INTO keyword_assets (
      id, asin, keyword, type, source, evidence, created_at, store_id, run_id
    ) VALUES (
      @id, @asin, @keyword, @type, @source, @evidence, @createdAt, @storeId, @runId
    )
    ON CONFLICT DO UPDATE SET
      evidence = excluded.evidence,
      created_at = excluded.created_at,
      run_id = COALESCE(excluded.run_id, keyword_assets.run_id)
  `).run(normalized);
}

function insertRun(run: AmazonMonitorRun) {
  db.prepare(`
    INSERT INTO monitor_runs (
      id, status, started_at, finished_at, summary, errors_json, snapshot_counts_json,
      store_id, marketplace, source, report_kinds_json, keyword_asset_count,
      coverage_status, decision_ready, missing_required_kinds_json, missing_operational_kinds_json
    ) VALUES (
      @id, @status, @startedAt, @finishedAt, @summary, @errorsJson, @snapshotCountsJson,
      @storeId, @marketplace, @source, @reportKindsJson, @keywordAssetCount,
      @coverageStatus, @decisionReady, @missingRequiredKindsJson, @missingOperationalKindsJson
    )
  `).run(runToDb(run));
}

function updateRun(run: AmazonMonitorRun) {
  db.prepare(`
    UPDATE monitor_runs SET status = @status, finished_at = @finishedAt, summary = @summary,
      errors_json = @errorsJson, snapshot_counts_json = @snapshotCountsJson, store_id = @storeId,
      marketplace = @marketplace, source = @source, report_kinds_json = @reportKindsJson,
      keyword_asset_count = @keywordAssetCount, coverage_status = @coverageStatus,
      decision_ready = @decisionReady, missing_required_kinds_json = @missingRequiredKindsJson,
      missing_operational_kinds_json = @missingOperationalKindsJson WHERE id = @id
  `).run(runToDb(run));
}

function upsertStore(id: string, name: string, marketplace: string, currency: string, source: AmazonCollectionSource, raw: unknown) {
  const collectedAt = new Date().toISOString();
  db.prepare(`
    INSERT INTO amazon_stores (
      id, name, marketplace, currency, source, last_collected_at, archived_at, raw_json, updated_at
    ) VALUES (
      @id, @name, @marketplace, @currency, @source, @collectedAt, NULL, @rawJson, @collectedAt
    )
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, marketplace = excluded.marketplace,
      currency = excluded.currency, source = excluded.source, last_collected_at = excluded.last_collected_at,
      archived_at = NULL, raw_json = excluded.raw_json, updated_at = excluded.updated_at
  `).run({ id, name, marketplace, currency, source, rawJson: JSON.stringify(raw), collectedAt });
}

function readPersistedActiveAmazonStoreId() {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(activeAmazonStoreSettingKey) as { value: string } | undefined;
  if (!row) return "";
  try {
    const parsed = JSON.parse(row.value);
    return typeof parsed === "string" ? parsed.trim() : "";
  } catch {
    return row.value.trim();
  }
}

function persistActiveAmazonStoreId(storeId: string) {
  db.prepare(`
    INSERT INTO app_settings (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(activeAmazonStoreSettingKey, JSON.stringify(storeId));
}

function listListingSnapshots(): AmazonListingSnapshot[] {
  return (db.prepare("SELECT * FROM listing_snapshots ORDER BY collected_at DESC LIMIT 200").all() as ListingRow[]).map(mapListing);
}

function listAdTargetSnapshots(): AmazonAdTargetSnapshot[] {
  return (db.prepare("SELECT * FROM ad_target_snapshots ORDER BY date DESC, collected_at DESC LIMIT 500").all() as AdRow[]).map(mapAd);
}

function listInventorySnapshots(): AmazonInventorySnapshot[] {
  return (db.prepare("SELECT * FROM inventory_snapshots ORDER BY collected_at DESC LIMIT 200").all() as InventoryRow[]).map(mapInventory);
}

function listBusinessReportSnapshots(): AmazonBusinessReportSnapshot[] {
  return (db.prepare("SELECT * FROM business_report_snapshots ORDER BY date DESC, collected_at DESC LIMIT 500").all() as BusinessReportRow[]).map(mapBusinessReport);
}

function listMonitorRuns(storeId?: string): AmazonMonitorRun[] {
  const rows = storeId
    ? db.prepare("SELECT * FROM monitor_runs WHERE store_id = ? ORDER BY started_at DESC LIMIT 50").all(storeId)
    : db.prepare("SELECT * FROM monitor_runs ORDER BY started_at DESC LIMIT 50").all();
  return (rows as RunRow[]).map(mapRun);
}

function listKeywordAssets(storeId?: string): AmazonKeywordAsset[] {
  if (!storeId) return [];
  const rows = db.prepare(`
    SELECT id, store_id, run_id, asin, keyword, type, source, evidence, created_at
    FROM keyword_assets
    WHERE store_id = ?
    ORDER BY created_at DESC
    LIMIT 200
  `).all(storeId) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: String(row.id),
    storeId: String(row.store_id),
    runId: row.run_id ? String(row.run_id) : null,
    asin: String(row.asin),
    keyword: String(row.keyword),
    type: String(row.type) as AmazonKeywordAsset["type"],
    source: String(row.source),
    evidence: String(row.evidence),
    createdAt: String(row.created_at)
  }));
}

function listAutomationActions(storeId?: string): AmazonAutomationAction[] {
  if (!storeId) return [];
  return (db.prepare(`
    SELECT actions.*
    FROM automation_actions actions
    LEFT JOIN recommendations recommendations ON recommendations.id = actions.recommendation_id
    WHERE COALESCE(NULLIF(actions.store_id, ''), recommendations.store_id) = ?
    ORDER BY actions.created_at DESC
    LIMIT 100
  `).all(storeId) as ActionRow[]).map(mapAction);
}

function getAdSnapshotById(id?: string | null) {
  if (!id) return null;
  const row = db.prepare("SELECT * FROM ad_target_snapshots WHERE id = ?").get(id) as AdRow | undefined;
  return row ? mapAd(row) : null;
}

function getLatestAdSnapshot(storeId: string, targetId: string) {
  const row = db.prepare(`
    SELECT * FROM ad_target_snapshots
    WHERE store_id = ? AND target_id = ?
    ORDER BY date DESC, collected_at DESC
    LIMIT 1
  `).get(storeId, targetId) as AdRow | undefined;
  return row ? mapAd(row) : null;
}

function getRecommendation(id: string) {
  const row = db.prepare("SELECT * FROM recommendations WHERE id = ?").get(id) as RecommendationRow | undefined;
  return row ? mapRecommendation(row) : null;
}

function blockedAction(id: string, message: string, operator: string, recommendation?: AmazonRecommendation): AmazonAutomationAction {
  const now = new Date().toISOString();
  const executionMode = getAmazonMonitorConfig().executionMode;
  const action: AmazonAutomationAction = {
    id: randomUUID(),
    recommendationId: id,
    storeId: recommendation?.storeId || "",
    sourceSnapshotId: recommendation?.sourceSnapshotId || null,
    executionMode,
    actionType: "bid-adjustment",
    status: "blocked",
    originalValue: Number(recommendation?.originalValue || 0),
    newValue: Number(recommendation?.recommendedValue || 0),
    rule: recommendation?.ruleCode || "BOUNDARY_BLOCKED",
    beforeScreenshot: null,
    afterScreenshot: null,
    resultMessage: message,
    operator,
    createdAt: now,
    appliedAt: null
  };
  if (recommendation?.sourceSnapshotId && !claimActionAttempt(recommendation, executionMode, action)) {
    return duplicateActionResult(recommendation, executionMode, operator);
  }
  insertAutomationAction(action);
  updateActionClaim(action);
  db.prepare("UPDATE recommendations SET status = 'skipped' WHERE id = ? AND status = 'open'").run(id);
  return action;
}

function claimActionAttempt(
  recommendation: AmazonRecommendation,
  executionMode: AmazonExecutionMode,
  action: { id: string; status: string }
) {
  if (!recommendation.sourceSnapshotId) return false;
  const result = db.prepare(`
    INSERT OR IGNORE INTO automation_action_claims (
      source_snapshot_id, rule_code, execution_mode, action_id, action_status, claimed_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    recommendation.sourceSnapshotId,
    recommendation.ruleCode,
    executionMode,
    action.id,
    action.status,
    new Date().toISOString()
  );
  return result.changes === 1;
}

function updateActionClaim(action: AmazonAutomationAction) {
  if (!action.sourceSnapshotId || !action.executionMode) return;
  db.prepare(`
    UPDATE automation_action_claims
    SET action_status = ?, action_id = ?
    WHERE source_snapshot_id = ? AND rule_code = ? AND execution_mode = ?
  `).run(action.status, action.id, action.sourceSnapshotId, action.rule, action.executionMode);
}

function duplicateActionResult(
  recommendation: AmazonRecommendation,
  executionMode: AmazonExecutionMode,
  operator: string
): AmazonAutomationAction {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    recommendationId: recommendation.id,
    storeId: recommendation.storeId,
    sourceSnapshotId: recommendation.sourceSnapshotId || null,
    executionMode,
    actionType: "bid-adjustment",
    status: "blocked",
    originalValue: Number(recommendation.originalValue || 0),
    newValue: Number(recommendation.recommendedValue || 0),
    rule: recommendation.ruleCode,
    beforeScreenshot: null,
    afterScreenshot: null,
    resultMessage: getActionOneShotBlock(recommendation, executionMode) || "相同快照的动作已被其他请求占用，禁止重复执行。",
    operator,
    createdAt: now,
    appliedAt: null
  };
}

function makeRecommendation(storeId: string, type: AmazonRecommendation["type"], priority: AmazonRecommendation["priority"], asin: string, sku: string, issue: string, evidence: string, recommendedAction: string, expectedImpact: string, riskLevel: string, allowAutoApply: boolean, requiresHumanConfirmation: boolean, ruleCode: string, sourceSnapshotId?: string): AmazonRecommendation {
  return {
    id: randomUUID(),
    storeId,
    type,
    priority,
    asin,
    sku,
    issue,
    evidence,
    recommendedAction,
    expectedImpact,
    riskLevel,
    allowAutoApply,
    requiresHumanConfirmation,
    originalValue: null,
    recommendedValue: null,
    ruleCode,
    status: "open",
    sourceSnapshotId: sourceSnapshotId || null,
    createdAt: new Date().toISOString()
  };
}

function makeKeywordAsset(asin: string, keyword: string, type: AmazonKeywordAsset["type"], source: string, evidence: string): AmazonKeywordAsset {
  return { id: randomUUID(), asin, keyword, type, source, evidence, createdAt: new Date().toISOString() };
}

function latestByKey<T>(items: T[], keyFn: (item: T) => string) {
  const map = new Map<string, T>();
  for (const item of items) {
    const key = keyFn(item);
    const current = map.get(key);
    if (!current || snapshotOrderKey(item).localeCompare(snapshotOrderKey(current)) > 0) map.set(key, item);
  }
  return Array.from(map.values());
}

function latestCurrentByKey<T extends SnapshotBatchItem>(items: T[], keyFn: (item: T) => string) {
  return latestByKey(selectLatestSnapshotBatch(items), keyFn);
}

type SnapshotBatchItem = {
  id: string;
  storeId: string;
  collectedAt: string;
  runId?: string | null;
};

export function selectLatestSnapshotBatch<T extends SnapshotBatchItem>(items: T[]) {
  const selectedBatchByStore = new Map<string, { batchId: string; orderKey: string }>();
  for (const item of items) {
    const batchId = item.runId ? `run:${item.runId}` : `legacy:${item.collectedAt}`;
    const orderKey = collectionOrderKey(item);
    const current = selectedBatchByStore.get(item.storeId);
    if (!current || orderKey.localeCompare(current.orderKey) > 0) {
      selectedBatchByStore.set(item.storeId, { batchId, orderKey });
    }
  }
  return items.filter((item) => {
    const selected = selectedBatchByStore.get(item.storeId);
    const batchId = item.runId ? `run:${item.runId}` : `legacy:${item.collectedAt}`;
    return selected?.batchId === batchId;
  });
}

function collectionOrderKey(item: SnapshotBatchItem) {
  return `${item.collectedAt}\u0000${item.runId || ""}\u0000${item.id}`;
}

function inferSource(input: AmazonCollectInput): AmazonCollectionSource {
  if (input.listingCsv || input.adCsv || input.inventoryCsv || input.businessReportCsv) return "csv";
  if (input.debuggingPort) return "ziniao-page";
  if (input.listings || input.adTargets || input.inventory || input.businessReports) return "manual";
  return "ziniao-page";
}

function normalizeStoreSource(value: unknown): AmazonStoreSource {
  return ["sample", "manual", "csv", "ziniao-page"].includes(String(value))
    ? String(value) as AmazonCollectionSource
    : "unknown";
}

function ensureColumn(table: string, column: string, definition: string) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!columns.some((item) => item.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function emptyDecision(ruleCode: string) {
  return {
    issue: "",
    evidence: "",
    recommendedAction: "",
    expectedImpact: "",
    riskLevel: "",
    priority: "P2" as const,
    allowAutoApply: false,
    recommendedBid: null,
    ruleCode
  };
}

function runToDb(run: AmazonMonitorRun) {
  return {
    id: run.id,
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt || null,
    summary: run.summary,
    errorsJson: JSON.stringify(run.errors),
    snapshotCountsJson: JSON.stringify(run.snapshotCounts),
    storeId: run.storeId || "",
    marketplace: run.marketplace || "",
    source: run.source || "",
    reportKindsJson: JSON.stringify(run.reportKinds || []),
    keywordAssetCount: run.keywordAssetCount || 0,
    coverageStatus: run.coverageStatus,
    decisionReady: run.decisionReady ? 1 : 0,
    missingRequiredKindsJson: JSON.stringify(run.missingRequiredKinds),
    missingOperationalKindsJson: JSON.stringify(run.missingOperationalKinds)
  };
}

type ListingRow = Record<string, unknown>;
type AdRow = Record<string, unknown>;
type InventoryRow = Record<string, unknown>;
type BusinessReportRow = Record<string, unknown>;
type RecommendationRow = Record<string, unknown>;
type RunRow = Record<string, unknown>;
type ActionRow = Record<string, unknown>;

function mapListing(row: ListingRow): AmazonListingSnapshot {
  return {
    id: String(row.id),
    runId: row.run_id ? String(row.run_id) : null,
    storeId: String(row.store_id),
    marketplace: String(row.marketplace),
    asin: String(row.asin),
    sku: String(row.sku),
    title: String(row.title),
    bullets: String(row.bullets),
    description: String(row.description),
    aplusStatus: String(row.aplus_status),
    imageCount: Number(row.image_count),
    price: Number(row.price),
    status: String(row.status),
    buyBoxStatus: String(row.buy_box_status),
    sellableStatus: String(row.sellable_status),
    rawJson: String(row.raw_json),
    source: String(row.source) as AmazonCollectionSource,
    screenshotPath: row.screenshot_path ? String(row.screenshot_path) : null,
    collectedAt: String(row.collected_at)
  };
}

function mapAd(row: AdRow): AmazonAdTargetSnapshot {
  return {
    id: String(row.id),
    runId: row.run_id ? String(row.run_id) : null,
    storeId: String(row.store_id),
    marketplace: String(row.marketplace),
    asin: String(row.asin),
    sku: String(row.sku),
    campaignId: String(row.campaign_id),
    campaignName: String(row.campaign_name),
    adGroupName: String(row.ad_group_name),
    targetId: String(row.target_id),
    targetText: String(row.target_text),
    matchType: String(row.match_type),
    state: String(row.state),
    suggestedBid: Number(row.suggested_bid),
    currentBid: Number(row.current_bid),
    impressions: Number(row.impressions),
    clicks: Number(row.clicks),
    ctr: Number(row.ctr),
    spend: Number(row.spend),
    cpc: Number(row.cpc),
    orders: Number(row.orders),
    sales: Number(row.sales),
    acos: Number(row.acos),
    roas: Number(row.roas),
    date: String(row.date),
    rawJson: String(row.raw_json),
    source: String(row.source) as AmazonCollectionSource,
    screenshotPath: row.screenshot_path ? String(row.screenshot_path) : null,
    collectedAt: String(row.collected_at)
  };
}

function mapInventory(row: InventoryRow): AmazonInventorySnapshot {
  return {
    id: String(row.id),
    runId: row.run_id ? String(row.run_id) : null,
    storeId: String(row.store_id),
    marketplace: String(row.marketplace),
    asin: String(row.asin),
    sku: String(row.sku),
    available: Number(row.available),
    reserved: Number(row.reserved),
    inbound: Number(row.inbound),
    dailySales: Number(row.daily_sales),
    leadTimeDays: Number(row.lead_time_days),
    purchaseCost: Number(row.purchase_cost),
    coverageDays: Number(row.coverage_days),
    estimatedStockoutDate: String(row.estimated_stockout_date),
    cashTied: Number(row.cash_tied),
    riskLevel: String(row.risk_level) as AmazonInventorySnapshot["riskLevel"],
    rawJson: String(row.raw_json),
    source: String(row.source) as AmazonCollectionSource,
    screenshotPath: row.screenshot_path ? String(row.screenshot_path) : null,
    collectedAt: String(row.collected_at)
  };
}

function mapBusinessReport(row: BusinessReportRow): AmazonBusinessReportSnapshot {
  return {
    id: String(row.id),
    runId: row.run_id ? String(row.run_id) : null,
    storeId: String(row.store_id),
    marketplace: String(row.marketplace),
    asin: String(row.asin),
    sku: String(row.sku),
    date: String(row.date),
    sessions: Number(row.sessions),
    pageViews: Number(row.page_views),
    buyBoxPercent: row.buy_box_percent == null ? null : Number(row.buy_box_percent),
    unitsOrdered: Number(row.units_ordered),
    unitSessionPercent: row.unit_session_percent == null ? null : Number(row.unit_session_percent),
    orderedProductSales: Number(row.ordered_product_sales),
    totalOrderItems: Number(row.total_order_items),
    amazonFees: Number(row.amazon_fees),
    otherCosts: Number(row.other_costs),
    rawJson: String(row.raw_json),
    source: String(row.source) as AmazonCollectionSource,
    collectedAt: String(row.collected_at)
  };
}

function mapRecommendation(row: RecommendationRow): AmazonRecommendation {
  return {
    id: String(row.id),
    storeId: String(row.store_id || ""),
    type: String(row.type) as AmazonRecommendation["type"],
    priority: String(row.priority) as AmazonRecommendation["priority"],
    asin: String(row.asin),
    sku: String(row.sku),
    targetId: row.target_id ? String(row.target_id) : undefined,
    issue: String(row.issue),
    evidence: String(row.evidence),
    recommendedAction: String(row.recommended_action),
    expectedImpact: String(row.expected_impact),
    riskLevel: String(row.risk_level),
    allowAutoApply: Boolean(row.allow_auto_apply),
    requiresHumanConfirmation: Boolean(row.requires_human_confirmation),
    originalValue: row.original_value === null || row.original_value === undefined ? null : Number(row.original_value),
    recommendedValue: row.recommended_value === null || row.recommended_value === undefined ? null : Number(row.recommended_value),
    ruleCode: String(row.rule_code),
    status: String(row.status) as AmazonRecommendation["status"],
    sourceSnapshotId: row.source_snapshot_id ? String(row.source_snapshot_id) : null,
    createdAt: String(row.created_at)
  };
}

function mapRun(row: RunRow): AmazonMonitorRun {
  const reportKinds = JSON.parse(String(row.report_kinds_json || "[]")) as AmazonRawArtifact["kind"][];
  const storedCoverageStatus = String(row.coverage_status || "unknown");
  const derivedCoverage = buildAmazonCollectionCoverage(reportKinds, reportKinds.length > 0);
  const coverageStatus = storedCoverageStatus === "complete"
    || storedCoverageStatus === "partial"
    || storedCoverageStatus === "empty"
    ? storedCoverageStatus
    : derivedCoverage.coverageStatus;
  return {
    id: String(row.id),
    status: String(row.status) as AmazonMonitorRun["status"],
    startedAt: String(row.started_at),
    finishedAt: row.finished_at ? String(row.finished_at) : null,
    summary: String(row.summary),
    errors: JSON.parse(String(row.errors_json || "[]")),
    snapshotCounts: JSON.parse(String(row.snapshot_counts_json || "{\"listings\":0,\"adTargets\":0,\"inventory\":0}")),
    storeId: String(row.store_id || ""),
    marketplace: String(row.marketplace || ""),
    source: String(row.source || "") as AmazonCollectionSource,
    reportKinds,
    keywordAssetCount: Number(row.keyword_asset_count || 0),
    coverageStatus,
    decisionReady: storedCoverageStatus === "unknown" ? derivedCoverage.decisionReady : Boolean(row.decision_ready),
    missingRequiredKinds: storedCoverageStatus === "unknown"
      ? derivedCoverage.missingRequiredKinds
      : JSON.parse(String(row.missing_required_kinds_json || "[]")) as AmazonCollectionReportKind[],
    missingOperationalKinds: storedCoverageStatus === "unknown"
      ? derivedCoverage.missingOperationalKinds
      : JSON.parse(String(row.missing_operational_kinds_json || "[]")) as AmazonCollectionReportKind[]
  };
}

function mapAction(row: ActionRow): AmazonAutomationAction {
  return {
    id: String(row.id),
    recommendationId: String(row.recommendation_id),
    storeId: String(row.store_id || ""),
    sourceSnapshotId: row.source_snapshot_id ? String(row.source_snapshot_id) : null,
    executionMode: row.execution_mode === "dry-run" || row.execution_mode === "live" ? row.execution_mode : null,
    actionType: "bid-adjustment",
    status: String(row.status) as AmazonAutomationAction["status"],
    originalValue: Number(row.original_value),
    newValue: Number(row.new_value),
    rule: String(row.rule),
    beforeScreenshot: row.before_screenshot ? String(row.before_screenshot) : null,
    afterScreenshot: row.after_screenshot ? String(row.after_screenshot) : null,
    resultMessage: String(row.result_message),
    operator: String(row.operator),
    createdAt: String(row.created_at),
    appliedAt: row.applied_at ? String(row.applied_at) : null,
    runId: row.run_id ? String(row.run_id) : null,
    verificationJson: row.verification_json ? String(row.verification_json) : null
  };
}

function pick(row: Record<string, string>, ...keys: string[]) {
  const normalized = new Map(Object.entries(row).map(([key, value]) => [key.toLowerCase().replace(/\s+/g, ""), value]));
  for (const key of keys) {
    const value = normalized.get(key.toLowerCase().replace(/\s+/g, ""));
    if (value !== undefined) return value;
  }
  return "";
}

function normalizeMetricPolicy(input: Partial<AmazonMetricPolicy>) {
  const result: Partial<AmazonMetricPolicy> = {};
  if (input.targetAcos !== undefined) result.targetAcos = clampNumber(input.targetAcos, defaultAmazonMonitorConfig.targetAcos, 0.01, 5);
  if (input.maxProductCostPercent !== undefined) result.maxProductCostPercent = clampNumber(input.maxProductCostPercent, defaultAmazonMonitorConfig.maxProductCostPercent, 0.01, 1);
  if (input.maxAdCostPercent !== undefined) result.maxAdCostPercent = clampNumber(input.maxAdCostPercent, defaultAmazonMonitorConfig.maxAdCostPercent, 0.01, 1);
  if (input.maxTotalCostPercent !== undefined) result.maxTotalCostPercent = clampNumber(input.maxTotalCostPercent, defaultAmazonMonitorConfig.maxTotalCostPercent, 0.01, 1);
  if (input.minCtr !== undefined) result.minCtr = clampNumber(input.minCtr, defaultAmazonMonitorConfig.minCtr, 0, 1);
  if (input.minConversionRate !== undefined) result.minConversionRate = clampNumber(input.minConversionRate, defaultAmazonMonitorConfig.minConversionRate, 0, 1);
  if (input.maxBidChangePercent !== undefined) result.maxBidChangePercent = clampNumber(input.maxBidChangePercent, defaultAmazonMonitorConfig.maxBidChangePercent, 0.01, 0.1);
  return result;
}

function mapSkuCost(row: Record<string, unknown>): AmazonSkuCost {
  return {
    storeId: String(row.store_id),
    asin: String(row.asin),
    sku: String(row.sku),
    landedUnitCost: Number(row.landed_unit_cost),
    amazonFeePerUnit: Number(row.amazon_fee_per_unit),
    otherCostPerUnit: Number(row.other_cost_per_unit),
    updatedAt: String(row.updated_at)
  };
}

function stringOr(value: unknown, fallback: string): string {
  if (Array.isArray(value)) {
    const text = normalizeStringArray(value).join("；");
    return text || fallback;
  }
  if (value && typeof value === "object") {
    const data = value as Record<string, unknown>;
    const preferred = data.summary ?? data.text ?? data.message ?? data.content ?? data.title ?? data.value;
    if (preferred !== undefined) {
      return stringOr(preferred, fallback);
    }
    const parts: string[] = [
      data.overallDiagnosis,
      data.overallAssessment,
      data.diagnosis,
      data.assessment,
      data.recommendation,
      data.conclusion,
      data.howGPTHelps,
      data.howToUseGpt
    ].map((item) => stringOr(item, "")).filter(Boolean);
    if (Array.isArray(data.topPriorities)) {
      const priorities = normalizeStringArray(data.topPriorities).join("；");
      if (priorities) parts.push(priorities);
    }
    if (parts.length > 0) {
      return parts.join(" ");
    }
    try {
      const text = JSON.stringify(value);
      return text === "{}" ? fallback : text;
    } catch {
      return fallback;
    }
  }
  const string = String(value ?? "").trim();
  return string || fallback;
}

function toNumber(value: unknown) {
  const number = Number(String(value ?? "").replace(/[$,%\s,]/g, ""));
  return Number.isFinite(number) ? number : 0;
}

function toInt(value: unknown) {
  return Math.trunc(toNumber(value));
}

function normalizeRatio(value: unknown) {
  const number = toNumber(value);
  return number > 1 ? number / 100 : number;
}

function clampNumber(value: unknown, fallback: number, min: number, max: number) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function clampInt(value: unknown, fallback: number, min: number, max: number) {
  return Math.trunc(clampNumber(value, fallback, min, max));
}

function roundMoney(value: number) {
  return Number(value.toFixed(2));
}

function roundRate(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(4));
}

function formatRate(value: number) {
  if (!Number.isFinite(value)) return "不可计算";
  return `${(value * 100).toFixed(2)}%`;
}
