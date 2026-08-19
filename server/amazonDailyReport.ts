import { randomUUID } from "node:crypto";
import { db, getFeishuConfig } from "./db";
import { sendFeishuText } from "./feishuService";
import { buildAmazonActionImpactReviews } from "./amazonActionImpact";
import { emptyAmazonDataQualityGate, getAmazonDataQualityGate } from "./amazonDataQuality";
import { emptyAmazonKeywordOpportunityResult } from "./amazonKeywordOpportunities";
import { emptyAmazonConversionRootCauseResult } from "./amazonConversionRootCauses";
import { emptyAmazonReviewInsightsResult, reviewThemeLabel } from "./amazonReviewInsights";
import { getAmazonTrendAnalysis } from "./amazonTrends";
import {
  AMAZON_DECISION_REQUIRED_REPORT_KINDS,
  AMAZON_OPERATIONAL_REPORT_KINDS,
  analyzeAmazonMonitor,
  collectAmazonData,
  getActiveAmazonStoreId,
  getAmazonConversionRootCauses,
  getAmazonMonitorConfig,
  getAmazonMetrics,
  getAmazonKeywordOpportunities,
  getAmazonReviewInsights,
  getAmazonSnapshots,
  optimizeAmazonAds,
  resolveAmazonMonitorConfig
} from "./amazonMonitor";
import type { AmazonAiRunOptions } from "./amazonMonitor";
import type {
  AmazonAdOptimizationReport,
  AmazonActionImpactResult,
  AmazonActionImpactReview,
  AmazonAutomationAction,
  AmazonCollectInput,
  AmazonCollectionCoverage,
  AmazonConversionRootCauseItem,
  AmazonConversionRootCauseResult,
  AmazonDataQualityGate,
  AmazonDailyReport,
  AmazonDailyReportMetrics,
  AmazonDailyReportRunInput,
  AmazonKeywordOpportunityResult,
  AmazonRecommendation,
  AmazonReviewInsightsResult,
  AmazonMetricsSummary,
  AmazonSnapshotsResult,
  AmazonTrendAnalysis,
  FeishuConfig
} from "./types";
import { getZiniaoSession } from "./ziniaoSession";
import { toTimeZoneDateOnly } from "./dateUtils";
import { emitEvent } from "./events";

db.exec(`
  CREATE TABLE IF NOT EXISTS amazon_daily_reports (
    id TEXT PRIMARY KEY,
    report_date TEXT NOT NULL,
    store_id TEXT NOT NULL,
    marketplace TEXT NOT NULL,
    source TEXT NOT NULL,
    data_window TEXT NOT NULL,
    analysis_mode TEXT NOT NULL,
    optimization_mode TEXT NOT NULL,
    metrics_json TEXT NOT NULL,
    threshold_violations_json TEXT NOT NULL,
    listing_alerts_json TEXT NOT NULL,
    inventory_alerts_json TEXT NOT NULL,
    ad_alerts_json TEXT NOT NULL,
    action_plan_json TEXT NOT NULL,
    automation_audit_json TEXT NOT NULL,
    action_impact_json TEXT NOT NULL DEFAULT '{}',
    markdown TEXT NOT NULL,
    feishu_status TEXT NOT NULL,
    feishu_message TEXT NOT NULL,
    created_at TEXT NOT NULL,
    sent_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_amazon_daily_reports_date_store
  ON amazon_daily_reports(report_date, store_id);

  CREATE TABLE IF NOT EXISTS amazon_daily_scheduler_runs (
    report_date TEXT NOT NULL,
    store_id TEXT NOT NULL,
    status TEXT NOT NULL,
    attempt_count INTEGER NOT NULL,
    last_attempt_at TEXT NOT NULL,
    next_attempt_at TEXT,
    last_error TEXT NOT NULL,
    report_id TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (report_date, store_id)
  );
`);

ensureDailyReportColumn(
  "collection_coverage_json",
  `TEXT NOT NULL DEFAULT '{"coverageStatus":"unknown","decisionReady":false,"missingRequiredKinds":[],"missingOperationalKinds":[]}'`
);
ensureDailyReportColumn("action_impact_json", "TEXT NOT NULL DEFAULT '{}'");
ensureDailyReportColumn("data_quality_json", "TEXT NOT NULL DEFAULT '{}'");
ensureDailyReportColumn("keyword_opportunities_json", "TEXT NOT NULL DEFAULT '{}'");
ensureDailyReportColumn("conversion_root_causes_json", "TEXT NOT NULL DEFAULT '{}'");
ensureDailyReportColumn("review_insights_json", "TEXT NOT NULL DEFAULT '{}'");

const schedulerMaxAttempts = 3;
const schedulerRetryMinutes = [5, 15, 60];
let schedulerRunning = false;

function ensureDailyReportColumn(name: string, definition: string) {
  const columns = db.prepare("PRAGMA table_info(amazon_daily_reports)").all() as Array<{ name: string }>;
  if (!columns.some((column) => column.name === name)) {
    db.exec(`ALTER TABLE amazon_daily_reports ADD COLUMN ${name} ${definition}`);
  }
}

export async function runAmazonDailyReport(input: AmazonDailyReportRunInput = {}): Promise<AmazonDailyReport> {
  const collect = input.collect ?? true;
  let scopedStoreId = input.storeId || input.collectInput?.storeId || "";
  if (collect) {
    const collection = await collectAmazonData(input.collectInput || defaultDailyCollectInput());
    scopedStoreId = collection.run.storeId || scopedStoreId;
  }
  scopedStoreId ||= getActiveAmazonStoreId();
  if (!scopedStoreId) throw new Error("没有可用于日报的 Amazon 店铺，请先连接紫鸟店铺或导入数据。");

  const snapshots = getAmazonSnapshots(scopedStoreId);
  if (
    snapshots.listings.length === 0
    && snapshots.adTargets.length === 0
    && snapshots.inventory.length === 0
    && snapshots.businessReports.length === 0
  ) {
    throw new Error(`店铺 ${scopedStoreId} 没有可用于日报的运营快照，请先完成真实采集或 CSV 导入。`);
  }
  const { analysis, optimization } = await runDailyAnalysisAndOptimization(scopedStoreId);
  const metricsSummary = getAmazonMetrics(scopedStoreId);
  const trendAnalysis = getAmazonTrendAnalysis(scopedStoreId);
  const dataQuality = getAmazonDataQualityGate(scopedStoreId, metricsSummary.windowDays);
  const keywordOpportunities = getAmazonKeywordOpportunities(scopedStoreId);
  const conversionRootCauses = getAmazonConversionRootCauses(scopedStoreId, metricsSummary.windowDays);
  const reviewInsights = getAmazonReviewInsights(scopedStoreId, 30);
  const report = buildAmazonDailyReportFromData({
    snapshots,
    optimization,
    recommendations: analysis.recommendations,
    analysisMode: analysis.mode,
    metricsSummary,
    trendAnalysis,
    dataQuality,
    keywordOpportunities,
    conversionRootCauses,
    reviewInsights
  });

  insertDailyReport(report);

  if (input.sendFeishu) {
    return sendAmazonDailyReportToFeishu(report.id, true);
  }
  return report;
}

type DailyAnalysisDependencies = {
  analyze: typeof analyzeAmazonMonitor;
  optimize: typeof optimizeAmazonAds;
};

const dailyProviderOptions: AmazonAiRunOptions = {
  maxRetries: 0,
  timeoutMs: 90_000
};

export async function runDailyAnalysisAndOptimization(
  storeId: string,
  dependencies: DailyAnalysisDependencies = {
    analyze: analyzeAmazonMonitor,
    optimize: optimizeAmazonAds
  }
) {
  const [analysisResult, optimizationResult] = await Promise.allSettled([
    dependencies.analyze(storeId, dailyProviderOptions),
    dependencies.optimize(storeId, { useProvider: false })
  ]);

  const analysis = analysisResult.status === "fulfilled"
    ? analysisResult.value
    : await fallbackDailyAnalysis(storeId, dependencies.analyze, "AI 诊断");
  const optimization = optimizationResult.status === "fulfilled"
    ? optimizationResult.value
    : await fallbackDailyOptimization(storeId, dependencies.optimize, "广告优化");

  return { analysis, optimization };
}

async function fallbackDailyAnalysis(
  storeId: string,
  analyze: typeof analyzeAmazonMonitor,
  label: string
) {
  emitEvent({
    type: "log",
    phase: "daily-report",
    level: "warning",
    message: `${label}分支异常，日报已回退到本地确定性规则。`
  });
  return analyze(storeId, { useProvider: false });
}

async function fallbackDailyOptimization(
  storeId: string,
  optimize: typeof optimizeAmazonAds,
  label: string
) {
  emitEvent({
    type: "log",
    phase: "daily-report",
    level: "warning",
    message: `${label}分支异常，日报已回退到本地确定性规则。`
  });
  return optimize(storeId, { useProvider: false });
}

export function buildAmazonDailyReportFromData(input: {
  snapshots: AmazonSnapshotsResult;
  optimization: AmazonAdOptimizationReport;
  recommendations: AmazonRecommendation[];
  analysisMode: "api" | "rules";
  metricsSummary?: AmazonMetricsSummary;
  trendAnalysis?: AmazonTrendAnalysis;
  dataQuality?: AmazonDataQualityGate;
  keywordOpportunities?: AmazonKeywordOpportunityResult;
  conversionRootCauses?: AmazonConversionRootCauseResult;
  reviewInsights?: AmazonReviewInsightsResult;
  actionImpact?: AmazonActionImpactResult;
  now?: Date;
}): AmazonDailyReport {
  const now = input.now || new Date();
  const reportDate = toTimeZoneDateOnly(now, input.snapshots.config.marketplaceTimeZone);
  const storeId = inferStoreId(input.snapshots);
  const source = inferSource(input.snapshots);
  const collectionCoverage = inferCollectionCoverage(input.snapshots);
  const dataQuality = input.dataQuality || emptyAmazonDataQualityGate(storeId, input.optimization.dataWindow, now.toISOString());
  const keywordOpportunities = input.keywordOpportunities || emptyAmazonKeywordOpportunityResult(storeId, input.snapshots.config.marketplace, now.toISOString());
  const conversionRootCauses = input.conversionRootCauses || emptyAmazonConversionRootCauseResult(storeId, now.toISOString());
  const reviewInsights = input.reviewInsights || emptyAmazonReviewInsightsResult(storeId, input.snapshots.config.marketplace, 30, now.toISOString());
  const actionImpact = input.actionImpact
    || buildAmazonActionImpactReviews(input.snapshots, input.snapshots.config, now, resolveAmazonMonitorConfig);
  const trendRecommendations = input.trendAnalysis ? buildTrendRecommendations(input.trendAnalysis, now) : [];
  const coverageRecommendations = buildCoverageRecommendations(collectionCoverage, storeId, now);
  const impactRecommendations = buildActionImpactRecommendations(actionImpact, now);
  const keywordRecommendations = buildKeywordOpportunityRecommendations(keywordOpportunities, now);
  const rootCauseRecommendations = buildConversionRootCauseRecommendations(conversionRootCauses, now);
  const reviewRecommendations = buildReviewInsightRecommendations(reviewInsights, now);
  const actionPlan = [...input.recommendations, ...impactRecommendations, ...keywordRecommendations, ...rootCauseRecommendations, ...reviewRecommendations, ...trendRecommendations, ...coverageRecommendations]
    .slice()
    .sort((a, b) => priorityScore(a.priority) - priorityScore(b.priority))
    .slice(0, 24);
  const listingAlerts = actionPlan.filter((item) => item.type === "listing");
  const inventoryAlerts = actionPlan.filter((item) => item.type === "inventory");
  const adAlerts = actionPlan.filter((item) => item.type === "ads" || item.type === "keyword");
  const automationAudit = input.snapshots.actions.slice(0, 10);
  const metrics = input.metricsSummary
    ? dailyMetricsFromSummary(input.metricsSummary)
    : buildDailyMetrics(input.optimization);
  const thresholdViolations = [...new Set([
    ...buildThresholdViolations(input.optimization),
    ...(input.metricsSummary?.thresholdViolations || []),
    ...(input.trendAnalysis?.signals
      .filter((item) => item.priority === "P0" || item.priority === "P1")
      .map((item) => `${item.windowDays} 天趋势 ${item.issue}：${item.evidence}`) || []),
    ...(collectionCoverage.coverageStatus !== "unknown" && collectionCoverage.coverageStatus !== "complete"
      ? [`采集覆盖 ${collectionCoverage.coverageStatus}：${collectionCoverage.decisionReady ? "核心决策已就绪，但完整运营报表仍有缺口" : `核心决策缺少 ${formatCoverageKinds(collectionCoverage.missingRequiredKinds)}`}`]
      : []),
    ...dataQuality.checks
      .filter((check) => check.status === "blocked")
      .map((check) => `数据质量 ${check.label}：${check.message}`),
    ...(metrics.totalAdSpend > 0 && metrics.totalAdSales === 0 ? ["广告已有花费但广告销售额为 0，ACOS 不可计算"] : [])
  ])];
  const report: AmazonDailyReport = {
    id: randomUUID(),
    reportDate,
    storeId,
    marketplace: input.snapshots.config.marketplace,
    source,
    dataWindow: input.optimization.dataWindow,
    analysisMode: input.analysisMode,
    optimizationMode: input.optimization.mode,
    collectionCoverage,
    dataQuality,
    keywordOpportunities,
    conversionRootCauses,
    reviewInsights,
    metrics,
    thresholdViolations,
    listingAlerts,
    inventoryAlerts,
    adAlerts,
    actionPlan,
    automationAudit,
    actionImpact,
    markdown: "",
    feishuStatus: "pending",
    feishuMessage: "",
    createdAt: now.toISOString(),
    sentAt: null
  };
  report.markdown = formatAmazonDailyReportText(report);
  return report;
}

function buildReviewInsightRecommendations(
  result: AmazonReviewInsightsResult,
  now: Date
): AmazonRecommendation[] {
  return result.items
    .filter((item) => item.negativeCount > 0 || item.questionCount > 0)
    .slice(0, 8)
    .map((item) => ({
      id: randomUUID(),
      storeId: result.storeId,
      type: "listing" as const,
      priority: item.confidence === "high" && item.negativeCount >= 3 ? "P1" as const : "P2" as const,
      asin: item.asin,
      sku: item.sku,
      issue: `Review/Q&A 痛点：${reviewThemeLabel(item.theme)}`,
      evidence: `${result.dataWindow}；${item.summary}${item.quotes.length > 0 ? `；买家原话：${item.quotes.slice(0, 2).map((quote) => `“${quote.quote}”`).join("；")}` : ""}`,
      recommendedAction: `人工核对 Listing、图片和产品事实是否回应“${reviewThemeLabel(item.theme)}”，确认后形成改版任务。`,
      expectedImpact: "用可追溯买家证据改善 Listing 转化承接，并减少泛化改版。",
      riskLevel: item.confidence === "high" ? "中" : "低",
      allowAutoApply: false,
      requiresHumanConfirmation: true,
      originalValue: null,
      recommendedValue: null,
      ruleCode: `REVIEW_${item.theme.replace(/-/g, "_").toUpperCase()}`,
      status: "open" as const,
      sourceSnapshotId: null,
      createdAt: now.toISOString()
    }));
}

function buildConversionRootCauseRecommendations(
  result: AmazonConversionRootCauseResult,
  now: Date
): AmazonRecommendation[] {
  return result.items
    .filter((item) => item.kind !== "observe")
    .slice(0, 12)
    .map((item) => ({
      id: randomUUID(),
      storeId: result.storeId,
      type: conversionRootCauseRecommendationType(item),
      priority: item.priority,
      asin: item.asin,
      sku: item.sku,
      issue: `转化根因候选：${conversionRootCauseLabel(item.kind)}${item.searchTerm ? ` / ${item.searchTerm}` : ""}`,
      evidence: `${result.dataWindow}；${item.evidence.join("；")}`,
      recommendedAction: item.recommendedActions.join(" "),
      expectedImpact: conversionRootCauseExpectedImpact(item.kind),
      riskLevel: item.priority === "P0" ? "高" : item.priority === "P1" ? "中" : "低",
      allowAutoApply: false,
      requiresHumanConfirmation: true,
      originalValue: null,
      recommendedValue: null,
      ruleCode: `CONVERSION_ROOT_CAUSE_${item.kind.replace(/-/g, "_").toUpperCase()}`,
      status: "open" as const,
      sourceSnapshotId: null,
      createdAt: now.toISOString()
    }));
}

function conversionRootCauseRecommendationType(item: AmazonConversionRootCauseItem): AmazonRecommendation["type"] {
  if (item.kind === "traffic-relevance") return "keyword";
  if (item.kind === "profit-pressure" || item.kind === "scale-ready") return "ads";
  return "listing";
}

function conversionRootCauseExpectedImpact(kind: AmazonConversionRootCauseItem["kind"]) {
  if (kind === "availability-blocker") return "先恢复商品可售与承接条件，避免广告流量继续浪费。";
  if (kind === "traffic-relevance" || kind === "click-through-gap") return "改善流量相关性或首屏点击承接。";
  if (kind === "listing-conversion-gap") return "通过人工验证素材、价格和买家证据后改善 Listing 转化。";
  if (kind === "profit-pressure") return "在利润边界内降低无效广告成本。";
  if (kind === "scale-ready") return "在库存、Buy Box 和利润健康时扩大可控高转化流量。";
  return "补齐同一窗口的数据证据后再做决策。";
}

function buildKeywordOpportunityRecommendations(
  result: AmazonKeywordOpportunityResult,
  now: Date
): AmazonRecommendation[] {
  return result.items
    .filter((item) => item.kind !== "observe")
    .slice(0, 12)
    .map((item) => ({
      id: randomUUID(),
      storeId: result.storeId,
      type: "keyword" as const,
      priority: item.priority,
      asin: item.asin,
      sku: item.sku,
      issue: `搜索词${keywordOpportunityLabel(item.kind)}：${item.searchTerm}`,
      evidence: `${result.dataWindow}；${item.evidence}`,
      recommendedAction: item.recommendedAction,
      expectedImpact: item.kind === "harvest"
        ? "沉淀已验证搜索词并提高可控流量占比。"
        : "降低无效花费或改善搜索意图与 Listing 的转化承接。",
      riskLevel: item.priority === "P0" ? "高" : item.priority === "P1" ? "中" : "低",
      allowAutoApply: false,
      requiresHumanConfirmation: true,
      originalValue: null,
      recommendedValue: null,
      ruleCode: `SEARCH_TERM_${item.kind.replace(/-/g, "_").toUpperCase()}`,
      status: "open" as const,
      sourceSnapshotId: null,
      createdAt: now.toISOString()
    }));
}

function buildActionImpactRecommendations(
  actionImpact: AmazonActionImpactResult,
  now: Date
): AmazonRecommendation[] {
  return actionImpact.reviews
    .filter((review) => review.status === "degraded" || review.status === "confounded")
    .map((review) => ({
      id: randomUUID(),
      storeId: review.storeId,
      type: "ads" as const,
      priority: review.status === "degraded" ? "P1" as const : "P2" as const,
      asin: review.asin,
      sku: review.sku,
      targetId: review.targetId,
      issue: review.status === "degraded" ? "竞价调整后效果恶化" : "竞价效果受其他调价干扰",
      evidence: review.evidence.join("；"),
      recommendedAction: review.recommendation,
      expectedImpact: review.status === "degraded"
        ? "避免继续维持效果恶化的竞价，并由人工核对是否回滚。"
        : "恢复可归因的等长观察窗口后再决定是否调整。",
      riskLevel: review.status === "degraded" ? "中" : "低",
      allowAutoApply: false,
      requiresHumanConfirmation: true,
      originalValue: review.newBid,
      recommendedValue: review.status === "degraded" ? review.originalBid : null,
      ruleCode: review.status === "degraded" ? "ACTION_IMPACT_DEGRADED" : "ACTION_IMPACT_CONFOUNDED",
      status: "open" as const,
      sourceSnapshotId: null,
      createdAt: now.toISOString()
    }));
}

function buildTrendRecommendations(analysis: AmazonTrendAnalysis, now: Date): AmazonRecommendation[] {
  return analysis.signals.map((signal) => ({
    id: randomUUID(),
    storeId: analysis.storeId,
    type: signal.code === "LISTING_CVR_DECLINE" || signal.code === "CTR_DECLINE" ? "listing" : "ads",
    priority: signal.priority,
    asin: "*",
    sku: "*",
    issue: `${signal.windowDays} 天趋势：${signal.issue}`,
    evidence: signal.evidence,
    recommendedAction: signal.recommendedAction,
    expectedImpact: "恢复广告效率、销售趋势或 Listing 转化表现。",
    riskLevel: signal.priority === "P0" ? "高" : signal.priority === "P1" ? "中" : "低",
    allowAutoApply: false,
    requiresHumanConfirmation: true,
    originalValue: null,
    recommendedValue: null,
    ruleCode: `TREND_${signal.code}`,
    status: "open",
    sourceSnapshotId: null,
    createdAt: now.toISOString()
  }));
}

function buildCoverageRecommendations(
  coverage: AmazonCollectionCoverage,
  storeId: string,
  now: Date
): AmazonRecommendation[] {
  if (coverage.coverageStatus === "unknown" || coverage.coverageStatus === "complete") return [];
  const missing = coverage.decisionReady ? coverage.missingOperationalKinds : coverage.missingRequiredKinds;
  return [{
    id: randomUUID(),
    storeId,
    type: "ads",
    priority: coverage.decisionReady ? "P1" : "P0",
    asin: "*",
    sku: "*",
    issue: coverage.decisionReady ? "完整运营报表覆盖不足" : "核心决策报表覆盖不足",
    evidence: `采集覆盖=${coverage.coverageStatus}；缺少 ${formatCoverageKinds(missing)}`,
    recommendedAction: coverage.decisionReady
      ? "补采 Campaign 和 Search Term 报表，完善活动层诊断与关键词资产；不扩大自动执行边界。"
      : "补采 Listing、Targeting、库存和 Business Reports 中的缺失项，再重新运行诊断。",
    expectedImpact: "恢复可追溯的广告、转化、库存和利润判断。",
    riskLevel: coverage.decisionReady ? "中" : "高",
    allowAutoApply: false,
    requiresHumanConfirmation: true,
    originalValue: null,
    recommendedValue: null,
    ruleCode: "COLLECTION_COVERAGE_INCOMPLETE",
    status: "open",
    sourceSnapshotId: null,
    createdAt: now.toISOString()
  }];
}

export function listAmazonDailyReports(storeId?: string): AmazonDailyReport[] {
  const rows = (storeId
    ? db.prepare("SELECT * FROM amazon_daily_reports WHERE store_id = ? ORDER BY created_at DESC LIMIT 60").all(storeId)
    : db.prepare("SELECT * FROM amazon_daily_reports ORDER BY created_at DESC LIMIT 60").all()) as DailyReportRow[];
  return rows.map(mapDailyReport);
}

export function getAmazonDailyReport(id: string): AmazonDailyReport | null {
  const row = db.prepare("SELECT * FROM amazon_daily_reports WHERE id = ?").get(id) as DailyReportRow | undefined;
  return row ? mapDailyReport(row) : null;
}

export async function sendAmazonDailyReportToFeishu(id: string, ignoreEnabled = false): Promise<AmazonDailyReport> {
  const report = getAmazonDailyReport(id);
  if (!report) {
    throw new Error("日报不存在。");
  }
  const config = getFeishuConfig();
  if (!ignoreEnabled && !config.dailyReportEnabled) {
    const next = {
      ...report,
      feishuStatus: "disabled" as const,
      feishuMessage: "飞书日报未开启。"
    };
    updateDailyReportFeishuState(next);
    return next;
  }

  const result = await sendFeishuText(config, report.markdown);
  const next = {
    ...report,
    feishuStatus: result.status,
    feishuMessage: result.message,
    sentAt: result.sentAt || null
  };
  updateDailyReportFeishuState(next);
  return next;
}

export async function testFeishuDailyReport(config: FeishuConfig) {
  const text = [
    "Amazon AI 运营日报测试",
    `时间：${new Date().toLocaleString("zh-CN", { hour12: false })}`,
    "如果你看到这条消息，说明飞书 Webhook 已接通。"
  ].join("\n");
  return sendFeishuText(config, text);
}

export function shouldRunDailyReportScheduler(input: {
  enabled: boolean;
  configured: boolean;
  sendTime: string;
  now: Date;
  alreadyRanToday: boolean;
}) {
  if (!input.enabled || !input.configured || input.alreadyRanToday) return false;
  const current = `${String(input.now.getHours()).padStart(2, "0")}:${String(input.now.getMinutes()).padStart(2, "0")}`;
  return current >= input.sendTime;
}

export async function runScheduledDailyReportIfDue(now = new Date()) {
  const feishu = getFeishuConfig();
  const monitor = getAmazonMonitorConfig();
  const sendTime = feishu.sendTime || monitor.dailyRunTime;
  const reportDate = toTimeZoneDateOnly(now, monitor.marketplaceTimeZone);
  const collectInput = defaultDailyCollectInput();
  const storeId = collectInput.storeId || "amazon-us-demo";
  const existingReport = getReportForDate(reportDate, storeId);
  if (!shouldRunDailyReportScheduler({
    enabled: feishu.dailyReportEnabled,
    configured: Boolean(feishu.webhookUrl),
    sendTime,
    now,
    alreadyRanToday: existingReport?.feishuStatus === "sent"
  })) {
    return null;
  }
  if (schedulerRunning) return null;

  const state = getSchedulerRun(reportDate, storeId);
  if (!canAttemptScheduledRun(state, now)) return null;
  if (existingReport && existingReport.feishuStatus !== "send_failed") return null;
  if (existingReport?.feishuStatus === "send_failed" && !isTransientSchedulerFailure(existingReport.feishuMessage)) {
    saveSchedulerRun({
      reportDate,
      storeId,
      status: "failed",
      attemptCount: Math.max(1, state?.attemptCount || 1),
      lastAttemptAt: state?.lastAttemptAt || now.toISOString(),
      nextAttemptAt: null,
      lastError: existingReport.feishuMessage,
      reportId: existingReport.id,
      updatedAt: now.toISOString()
    });
    return null;
  }

  schedulerRunning = true;
  const attemptCount = (state?.attemptCount || 0) + 1;
  saveSchedulerRun({
    reportDate,
    storeId,
    status: "running",
    attemptCount,
    lastAttemptAt: now.toISOString(),
    nextAttemptAt: null,
    lastError: "",
    reportId: existingReport?.id || null,
    updatedAt: now.toISOString()
  });
  emitEvent({
    type: "log",
    message: `自动日报调度开始：${reportDate} / ${storeId} / 第 ${attemptCount} 次`,
    runId: existingReport?.id || `daily-${reportDate}-${storeId}`,
    phase: "scheduler",
    level: "info"
  });

  try {
    const report = existingReport
      ? await sendAmazonDailyReportToFeishu(existingReport.id, false)
      : await runAmazonDailyReport({ collect: true, sendFeishu: true, automatic: true, collectInput });
    if (report.feishuStatus === "sent") {
      saveSchedulerRun({
        reportDate,
        storeId,
        status: "succeeded",
        attemptCount,
        lastAttemptAt: now.toISOString(),
        nextAttemptAt: null,
        lastError: "",
        reportId: report.id,
        updatedAt: new Date().toISOString()
      });
      return report;
    }
    recordSchedulerFailure({ reportDate, storeId, attemptCount, message: report.feishuMessage, reportId: report.id, now });
    return report;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    recordSchedulerFailure({ reportDate, storeId, attemptCount, message, reportId: existingReport?.id || null, now });
    throw error;
  } finally {
    schedulerRunning = false;
  }
}

export function formatAmazonDailyReportText(report: AmazonDailyReport) {
  const p = (value: number | null) => value === null || value === undefined || !Number.isFinite(value) ? "-" : `${(value * 100).toFixed(2)}%`;
  const m = (value: number | null) => value === null || value === undefined || !Number.isFinite(value) ? "-" : value.toFixed(2);
  const costRate = (value: number | null) => value === null || value === undefined || !Number.isFinite(value) ? "成本待补齐" : p(value);
  const actionLines = report.actionPlan.slice(0, 8).map((item) => `${item.priority} ${item.issue} - ${item.recommendedAction}`);
  const violationLines = report.thresholdViolations.slice(0, 8);
  const auditLines = report.automationAudit.slice(0, 5).map((item) => `${item.status}: ${item.originalValue.toFixed(2)} -> ${item.newValue.toFixed(2)} (${item.rule})`);
  const impactLines = report.actionImpact.reviews.slice(0, 5).map((item) => formatActionImpactLine(item, p));
  const keywordLines = report.keywordOpportunities.items
    .filter((item) => item.kind !== "observe")
    .slice(0, 5)
    .map((item) => `${item.priority} ${keywordOpportunityLabel(item.kind)} ${item.searchTerm} - ${item.recommendedAction}`);
  const rootCauseLines = report.conversionRootCauses.items
    .filter((item) => item.kind !== "observe")
    .slice(0, 5)
    .map((item) => `${item.priority} ${conversionRootCauseLabel(item.kind)} ${item.searchTerm || `${item.asin}/${item.sku || "SKU 未映射"}`} - ${item.recommendedActions[0] || "人工复核证据"}`);
  const reviewLines = report.reviewInsights.items
    .filter((item) => item.negativeCount > 0 || item.questionCount > 0)
    .slice(0, 5)
    .map((item) => `${item.asin}/${item.sku || "SKU 未映射"} ${reviewThemeLabel(item.theme)} - 负面 ${item.negativeCount} / 问题 ${item.questionCount}${item.quotes[0] ? ` - “${item.quotes[0].quote}”` : ""}`);
  const acosText = report.metrics.acos === null && report.metrics.totalAdSpend > 0 && report.metrics.totalAdSales === 0
    ? "不可计算（广告销售额为 0）"
    : p(report.metrics.acos);
  return [
    `Amazon AI 运营日报 | ${report.reportDate}`,
    `店铺：${report.storeId} | 站点：${report.marketplace} | 数据窗口：${report.dataWindow}`,
    `来源：${report.source} | 诊断：${report.analysisMode} | 广告优化：${report.optimizationMode}`,
    `采集覆盖：${coverageStatusLabel(report.collectionCoverage.coverageStatus)} | 核心决策：${report.collectionCoverage.decisionReady ? "已就绪" : "未就绪"}${report.collectionCoverage.missingOperationalKinds.length > 0 ? ` | 缺失：${formatCoverageKinds(report.collectionCoverage.missingOperationalKinds)}` : ""}`,
    `数据质量：${dataQualityStatusLabel(report.dataQuality.overall)} | AI 诊断 ${capabilityStatusLabel(report.dataQuality.capabilities.diagnosis.status)} | What-if ${capabilityStatusLabel(report.dataQuality.capabilities.whatIf.status)} | 日报 ${capabilityStatusLabel(report.dataQuality.capabilities.dailyReport.status)} | Live 竞价 ${capabilityStatusLabel(report.dataQuality.capabilities.liveBid.status)}`,
    report.dataQuality.summary,
    "",
    "核心指标",
    `销售额 ${m(report.metrics.totalSales)} | 广告花费 ${m(report.metrics.totalAdSpend)} | 广告订单 ${report.metrics.totalOrders}`,
    `CTR ${p(report.metrics.ctr)} | 广告 CVR ${p(report.metrics.adConversionRate)} | Listing CVR ${p(report.metrics.listingConversionRate)} | CPC ${m(report.metrics.cpc)}`,
    `ACOS ${acosText} | TACOS ${p(report.metrics.tacos)} | ROAS ${m(report.metrics.roas)} | 数据完整度 ${report.metrics.dataCompleteness}`,
    `产品成本占比 ${costRate(report.metrics.productCostRate)} | 广告成本占比 ${p(report.metrics.adCostRate)} | 总成本占比 ${costRate(report.metrics.totalCostRate)} | 预估利润率 ${costRate(report.metrics.estimatedProfitRate)}`,
    ...(report.metrics.missingData.length > 0 ? [`缺失数据：${report.metrics.missingData.join("；")}`] : []),
    "",
    `Search Term 机会矩阵：${report.keywordOpportunities.dataWindow} | ${report.keywordOpportunities.dataCompleteness} | 收割 ${report.keywordOpportunities.counts.harvest} | 高 ACOS ${report.keywordOpportunities.counts["high-acos"]} | 转化缺口 ${report.keywordOpportunities.counts["conversion-gap"]} | 浪费 ${report.keywordOpportunities.counts.waste}`,
    report.keywordOpportunities.summary,
    ...(keywordLines.length > 0 ? keywordLines.map((item) => `- ${item}`) : ["- 暂无达到人工动作阈值的搜索词。"]),
    "",
    `转化根因候选：${report.conversionRootCauses.dataWindow} | ${report.conversionRootCauses.dataCompleteness} | 可用性阻断 ${report.conversionRootCauses.counts["availability-blocker"]} | 流量相关性 ${report.conversionRootCauses.counts["traffic-relevance"]} | 点击缺口 ${report.conversionRootCauses.counts["click-through-gap"]} | Listing 转化 ${report.conversionRootCauses.counts["listing-conversion-gap"]} | 利润压力 ${report.conversionRootCauses.counts["profit-pressure"]} | 可放量 ${report.conversionRootCauses.counts["scale-ready"]}`,
    report.conversionRootCauses.summary,
    ...(rootCauseLines.length > 0 ? rootCauseLines.map((item) => `- ${item}`) : ["- 暂无达到人工动作阈值的转化根因候选。"]),
    ...(report.conversionRootCauses.missingEvidence.length > 0 ? [`证据缺口：${report.conversionRootCauses.missingEvidence.join("；")}`] : []),
    "",
    `Review/Q&A 证据：${report.reviewInsights.dataWindow} | ${report.reviewInsights.dataCompleteness} | 证据 ${report.reviewInsights.totalEvidence} | ASIN ${report.reviewInsights.asinCount} | 质量耐用 ${report.reviewInsights.counts["quality-durability"]} | 尺寸适配 ${report.reviewInsights.counts["fit-size"]} | 安装 ${report.reviewInsights.counts.assembly}`,
    report.reviewInsights.summary,
    ...(reviewLines.length > 0 ? reviewLines.map((item) => `- ${item}`) : ["- 暂无可用于 Listing 改版的 Review/Q&A 痛点证据。"]),
    ...(report.reviewInsights.missingEvidence.length > 0 ? [`Review 证据缺口：${report.reviewInsights.missingEvidence.join("；")}`] : []),
    "",
    `超限项：${violationLines.length ? "" : "暂无"}`,
    ...violationLines.map((item) => `- ${item}`),
    "",
    `P0/P1/P2 行动清单：${actionLines.length ? "" : "暂无"}`,
    ...actionLines.map((item) => `- ${item}`),
    "",
    `自动化审计：${auditLines.length ? "" : "暂无"}`,
    ...auditLines.map((item) => `- ${item}`),
    "",
    `竞价效果复盘：改善 ${report.actionImpact.counts.improved} | 稳定 ${report.actionImpact.counts.stable} | 恶化 ${report.actionImpact.counts.degraded} | 待观察 ${report.actionImpact.counts.pending} | 受干扰 ${report.actionImpact.counts.confounded}`,
    ...(impactLines.length > 0 ? impactLines.map((item) => `- ${item}`) : ["- 暂无已应用且可复盘的 Live 竞价动作。"]),
    "",
    "边界：GPT 只给建议；预算、否词、Listing、价格、库存采购、合规动作必须人工确认；竞价回滚只给人工建议，系统不自动回滚。"
  ].join("\n");
}

function formatActionImpactLine(
  review: AmazonActionImpactReview,
  percent: (value: number | null) => string
) {
  const beforeAcos = review.preWindow?.acos ?? null;
  const afterAcos = review.postWindow?.acos ?? null;
  const windows = review.preWindow && review.postWindow
    ? `${review.preWindow.startDate}-${review.preWindow.endDate} 对 ${review.postWindow.startDate}-${review.postWindow.endDate}`
    : "完整窗口待补齐";
  return `[${actionImpactStatusLabel(review.status)}] ${review.asin}/${review.targetText} | 竞价 ${review.originalBid.toFixed(2)} -> ${review.newBid.toFixed(2)} | ACOS ${percent(beforeAcos)} -> ${percent(afterAcos)} | ${windows} | ${review.recommendation}`;
}

function actionImpactStatusLabel(status: AmazonActionImpactReview["status"]) {
  if (status === "improved") return "改善";
  if (status === "degraded") return "恶化";
  if (status === "stable") return "稳定";
  if (status === "confounded") return "受干扰";
  return "待观察";
}

function buildDailyMetrics(report: AmazonAdOptimizationReport): AmazonDailyReportMetrics {
  const metrics = report.precisionMetrics;
  const totalAdSales = roundMoney(metrics.reduce((sum, item) => sum + item.sales, 0));
  const hasBusinessData = metrics.some((item) => item.listingConversionRate !== null || Math.abs(item.totalSales - item.sales) > 0.005);
  const salesByAsin = new Map<string, number>();
  const listingCvrByAsin = new Map<string, number>();
  for (const item of metrics) {
    salesByAsin.set(`${item.asin}:${item.sku}`, Math.max(salesByAsin.get(`${item.asin}:${item.sku}`) || 0, item.totalSales));
    if (item.listingConversionRate !== null) listingCvrByAsin.set(`${item.asin}:${item.sku}`, item.listingConversionRate);
  }
  const totalSales = roundMoney(hasBusinessData
    ? Array.from(salesByAsin.values()).reduce((sum, value) => sum + value, 0)
    : totalAdSales);
  const totalAdSpend = roundMoney(metrics.reduce((sum, item) => sum + item.spend, 0));
  const totalOrders = metrics.reduce((sum, item) => sum + item.orders, 0);
  const totalClicks = metrics.reduce((sum, item) => sum + item.clicks, 0);
  const totalImpressions = metrics.reduce((sum, item) => sum + item.impressions, 0);
  const productCost = roundMoney(metrics.reduce((sum, item) => sum + item.productCost, 0));
  const amazonFees = roundMoney(metrics.reduce((sum, item) => sum + item.amazonFees, 0));
  const otherCosts = roundMoney(metrics.reduce((sum, item) => sum + item.otherCosts, 0));
  const totalCost = roundMoney(productCost + totalAdSpend + amazonFees + otherCosts);
  const estimatedProfit = roundMoney(totalSales - totalCost);
  const adConversionRate = roundRate(totalClicks > 0 ? totalOrders / totalClicks : 0);
  const listingConversionRate = listingCvrByAsin.size > 0
    ? roundRate(Array.from(listingCvrByAsin.values()).reduce((sum, value) => sum + value, 0) / listingCvrByAsin.size)
    : null;
  const dataCompleteness = metrics.length === 0
    ? "missing"
    : metrics.every((item) => item.dataCompleteness === "complete")
      ? "complete"
      : "partial";
  const confirmedCosts = dataCompleteness === "complete";
  return {
    totalSales,
    totalAdSales,
    totalAdSpend,
    totalOrders,
    totalClicks,
    totalImpressions,
    ctr: roundRate(totalImpressions > 0 ? totalClicks / totalImpressions : 0),
    conversionRate: adConversionRate,
    adConversionRate,
    listingConversionRate,
    cpc: roundMoney(totalClicks > 0 ? totalAdSpend / totalClicks : 0),
    acos: totalAdSales > 0 ? roundRate(totalAdSpend / totalAdSales) : null,
    tacos: totalSales > 0 ? roundRate(totalAdSpend / totalSales) : null,
    roas: roundRate(totalAdSpend > 0 ? totalAdSales / totalAdSpend : 0),
    productCost,
    productCostRate: confirmedCosts && totalSales > 0 ? roundRate(productCost / totalSales) : null,
    adCostRate: totalSales > 0 ? roundRate(totalAdSpend / totalSales) : null,
    totalCostRate: confirmedCosts && totalSales > 0 ? roundRate(totalCost / totalSales) : null,
    estimatedProfit,
    estimatedProfitRate: confirmedCosts && totalSales > 0 ? roundRate(estimatedProfit / totalSales) : null,
    amazonFees,
    otherCosts,
    dataCompleteness,
    missingData: report.missingData.length > 0
      ? [...report.missingData]
      : confirmedCosts ? [] : ["成本数据不完整，产品成本占比、总成本占比和利润率不可确认。"]
  };
}

function dailyMetricsFromSummary(summary: AmazonMetricsSummary): AmazonDailyReportMetrics {
  return {
    totalSales: summary.totalSales,
    totalAdSales: summary.adSales,
    totalAdSpend: summary.adSpend,
    totalOrders: summary.adOrders,
    totalClicks: summary.clicks,
    totalImpressions: summary.impressions,
    ctr: summary.ctr,
    conversionRate: summary.adConversionRate,
    adConversionRate: summary.adConversionRate,
    listingConversionRate: summary.listingConversionRate,
    cpc: summary.cpc || 0,
    acos: summary.acos,
    tacos: summary.tacos,
    roas: summary.roas || 0,
    productCost: summary.productCost,
    productCostRate: summary.productCostRate,
    adCostRate: summary.tacos,
    totalCostRate: summary.totalCostRate,
    estimatedProfit: summary.estimatedProfit,
    estimatedProfitRate: summary.estimatedProfitRate,
    amazonFees: summary.amazonFees,
    otherCosts: summary.otherCosts,
    dataCompleteness: summary.dataCompleteness,
    missingData: [...summary.missingData]
  };
}

function buildThresholdViolations(report: AmazonAdOptimizationReport) {
  return report.precisionMetrics.flatMap((item) =>
    item.violations.map((violation) => `${item.asin}/${item.sku}/${item.targetText || item.targetId}: ${violation}`)
  ).slice(0, 50);
}

function insertDailyReport(report: AmazonDailyReport) {
  db.prepare(`
    INSERT INTO amazon_daily_reports (
      id, report_date, store_id, marketplace, source, data_window, analysis_mode, optimization_mode,
      collection_coverage_json, data_quality_json, keyword_opportunities_json, conversion_root_causes_json, review_insights_json, metrics_json, threshold_violations_json, listing_alerts_json, inventory_alerts_json,
      ad_alerts_json, action_plan_json, automation_audit_json, action_impact_json, markdown, feishu_status,
      feishu_message, created_at, sent_at
    ) VALUES (
      @id, @reportDate, @storeId, @marketplace, @source, @dataWindow, @analysisMode, @optimizationMode,
      @collectionCoverageJson, @dataQualityJson, @keywordOpportunitiesJson, @conversionRootCausesJson, @reviewInsightsJson, @metricsJson, @thresholdViolationsJson, @listingAlertsJson, @inventoryAlertsJson,
      @adAlertsJson, @actionPlanJson, @automationAuditJson, @actionImpactJson, @markdown, @feishuStatus,
      @feishuMessage, @createdAt, @sentAt
    )
  `).run(toDailyReportRowParams(report));
}

function updateDailyReportFeishuState(report: AmazonDailyReport) {
  db.prepare(`
    UPDATE amazon_daily_reports
    SET feishu_status = @feishuStatus,
        feishu_message = @feishuMessage,
        sent_at = @sentAt
    WHERE id = @id
  `).run({
    id: report.id,
    feishuStatus: report.feishuStatus,
    feishuMessage: report.feishuMessage,
    sentAt: report.sentAt || null
  });
}

export function hasReportForDate(reportDate: string, storeId: string) {
  const row = db.prepare("SELECT id FROM amazon_daily_reports WHERE report_date = ? AND store_id = ? LIMIT 1").get(reportDate, storeId) as { id: string } | undefined;
  return Boolean(row);
}

export function isTransientSchedulerFailure(message: string) {
  return /(?:HTTP\s*(?:429|5\d\d)|429|rate.?limit|限流|too many requests|timeout|timed out|超时|abort|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket|temporar|连接中断|连接重置|服务暂时)/i.test(message);
}

export function nextSchedulerRetryAt(now: Date, attemptCount: number) {
  const index = Math.max(0, Math.min(attemptCount - 1, schedulerRetryMinutes.length - 1));
  return new Date(now.getTime() + schedulerRetryMinutes[index] * 60_000).toISOString();
}

function getReportForDate(reportDate: string, storeId: string) {
  const row = db.prepare(`
    SELECT * FROM amazon_daily_reports
    WHERE report_date = ? AND store_id = ?
    ORDER BY created_at DESC
    LIMIT 1
  `).get(reportDate, storeId) as DailyReportRow | undefined;
  return row ? mapDailyReport(row) : null;
}

function getSchedulerRun(reportDate: string, storeId: string): DailySchedulerRun | null {
  const row = db.prepare(`
    SELECT report_date, store_id, status, attempt_count, last_attempt_at, next_attempt_at,
      last_error, report_id, updated_at
    FROM amazon_daily_scheduler_runs
    WHERE report_date = ? AND store_id = ?
  `).get(reportDate, storeId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    reportDate: String(row.report_date),
    storeId: String(row.store_id),
    status: String(row.status) as DailySchedulerRun["status"],
    attemptCount: Number(row.attempt_count),
    lastAttemptAt: String(row.last_attempt_at),
    nextAttemptAt: row.next_attempt_at ? String(row.next_attempt_at) : null,
    lastError: String(row.last_error || ""),
    reportId: row.report_id ? String(row.report_id) : null,
    updatedAt: String(row.updated_at)
  };
}

function canAttemptScheduledRun(state: DailySchedulerRun | null, now: Date) {
  if (!state) return true;
  if (state.status === "succeeded" || state.status === "failed" || state.status === "exhausted") return false;
  if (state.attemptCount >= schedulerMaxAttempts) return false;
  if (state.status === "running") {
    const staleAt = new Date(state.lastAttemptAt).getTime() + 15 * 60_000;
    return Number.isFinite(staleAt) && now.getTime() >= staleAt;
  }
  if (!state.nextAttemptAt) return true;
  const next = new Date(state.nextAttemptAt).getTime();
  return Number.isFinite(next) && now.getTime() >= next;
}

function recordSchedulerFailure(input: {
  reportDate: string;
  storeId: string;
  attemptCount: number;
  message: string;
  reportId: string | null;
  now: Date;
}) {
  const retryable = isTransientSchedulerFailure(input.message);
  const exhausted = input.attemptCount >= schedulerMaxAttempts;
  const status: DailySchedulerRun["status"] = retryable && !exhausted ? "retry_wait" : exhausted ? "exhausted" : "failed";
  const nextAttemptAt = status === "retry_wait" ? nextSchedulerRetryAt(input.now, input.attemptCount) : null;
  saveSchedulerRun({
    reportDate: input.reportDate,
    storeId: input.storeId,
    status,
    attemptCount: input.attemptCount,
    lastAttemptAt: input.now.toISOString(),
    nextAttemptAt,
    lastError: input.message,
    reportId: input.reportId,
    updatedAt: new Date().toISOString()
  });
  emitEvent({
    type: "log",
    message: retryable && !exhausted
      ? `自动日报瞬时失败，将在 ${nextAttemptAt} 后重试：${input.message}`
      : `自动日报停止重试：${input.message}`,
    runId: input.reportId || `daily-${input.reportDate}-${input.storeId}`,
    phase: "scheduler",
    level: retryable && !exhausted ? "warning" : "error"
  });
}

function saveSchedulerRun(item: DailySchedulerRun) {
  db.prepare(`
    INSERT INTO amazon_daily_scheduler_runs (
      report_date, store_id, status, attempt_count, last_attempt_at, next_attempt_at,
      last_error, report_id, updated_at
    ) VALUES (
      @reportDate, @storeId, @status, @attemptCount, @lastAttemptAt, @nextAttemptAt,
      @lastError, @reportId, @updatedAt
    )
    ON CONFLICT(report_date, store_id) DO UPDATE SET
      status = excluded.status,
      attempt_count = excluded.attempt_count,
      last_attempt_at = excluded.last_attempt_at,
      next_attempt_at = excluded.next_attempt_at,
      last_error = excluded.last_error,
      report_id = excluded.report_id,
      updated_at = excluded.updated_at
  `).run(item);
}

function inferStoreId(snapshots: AmazonSnapshotsResult) {
  return snapshots.listings[0]?.storeId
    || snapshots.adTargets[0]?.storeId
    || snapshots.inventory[0]?.storeId
    || snapshots.businessReports[0]?.storeId
    || "amazon-us-demo";
}

function inferCollectionCoverage(snapshots: AmazonSnapshotsResult): AmazonCollectionCoverage {
  const latestRun = snapshots.runs[0];
  if (!latestRun) return unknownCollectionCoverage();
  return {
    coverageStatus: latestRun.coverageStatus,
    decisionReady: latestRun.decisionReady,
    missingRequiredKinds: [...latestRun.missingRequiredKinds],
    missingOperationalKinds: [...latestRun.missingOperationalKinds]
  };
}

function inferSource(snapshots: AmazonSnapshotsResult) {
  return snapshots.listings[0]?.source
    || snapshots.adTargets[0]?.source
    || snapshots.inventory[0]?.source
    || snapshots.businessReports[0]?.source
    || "unknown";
}

function defaultDailyCollectInput(): AmazonCollectInput {
  const session = getZiniaoSession();
  return {
    source: "ziniao-page",
    storeId: session.browserId || session.browserOauth || "amazon-us-store",
    storeName: session.browserName || "Amazon US 店铺",
    marketplace: session.marketplace || "Amazon US",
    seedHistory: false
  };
}

function toDailyReportRowParams(report: AmazonDailyReport) {
  return {
    ...report,
    collectionCoverageJson: JSON.stringify(report.collectionCoverage),
    dataQualityJson: JSON.stringify(report.dataQuality),
    keywordOpportunitiesJson: JSON.stringify(report.keywordOpportunities),
    conversionRootCausesJson: JSON.stringify(report.conversionRootCauses),
    reviewInsightsJson: JSON.stringify(report.reviewInsights),
    metricsJson: JSON.stringify(report.metrics),
    thresholdViolationsJson: JSON.stringify(report.thresholdViolations),
    listingAlertsJson: JSON.stringify(report.listingAlerts),
    inventoryAlertsJson: JSON.stringify(report.inventoryAlerts),
    adAlertsJson: JSON.stringify(report.adAlerts),
    actionPlanJson: JSON.stringify(report.actionPlan),
    automationAuditJson: JSON.stringify(report.automationAudit),
    actionImpactJson: JSON.stringify(report.actionImpact),
    sentAt: report.sentAt || null
  };
}

function mapDailyReport(row: DailyReportRow): AmazonDailyReport {
  return {
    id: row.id,
    reportDate: row.report_date,
    storeId: row.store_id,
    marketplace: row.marketplace,
    source: row.source,
    dataWindow: row.data_window,
    analysisMode: row.analysis_mode as "api" | "rules",
    optimizationMode: row.optimization_mode as "api" | "rules",
    collectionCoverage: parseCollectionCoverage(row.collection_coverage_json),
    dataQuality: parseDataQuality(row.data_quality_json, row.store_id, row.data_window, row.created_at),
    keywordOpportunities: parseKeywordOpportunities(row.keyword_opportunities_json, row.store_id, row.marketplace, row.created_at),
    conversionRootCauses: parseConversionRootCauses(row.conversion_root_causes_json, row.store_id, row.created_at),
    reviewInsights: parseReviewInsights(row.review_insights_json, row.store_id, row.marketplace, row.created_at),
    metrics: JSON.parse(row.metrics_json) as AmazonDailyReportMetrics,
    thresholdViolations: JSON.parse(row.threshold_violations_json) as string[],
    listingAlerts: JSON.parse(row.listing_alerts_json) as AmazonRecommendation[],
    inventoryAlerts: JSON.parse(row.inventory_alerts_json) as AmazonRecommendation[],
    adAlerts: JSON.parse(row.ad_alerts_json) as AmazonRecommendation[],
    actionPlan: JSON.parse(row.action_plan_json) as AmazonRecommendation[],
    automationAudit: JSON.parse(row.automation_audit_json) as AmazonAutomationAction[],
    actionImpact: parseActionImpact(row.action_impact_json, row.store_id, row.created_at),
    markdown: row.markdown,
    feishuStatus: row.feishu_status as AmazonDailyReport["feishuStatus"],
    feishuMessage: row.feishu_message,
    createdAt: row.created_at,
    sentAt: row.sent_at
  };
}

function parseReviewInsights(
  raw: string | null | undefined,
  storeId: string,
  marketplace: string,
  generatedAt: string
): AmazonReviewInsightsResult {
  const fallback = emptyAmazonReviewInsightsResult(storeId, marketplace, 30, generatedAt);
  try {
    const parsed = JSON.parse(raw || "{}") as Partial<AmazonReviewInsightsResult>;
    if (!Array.isArray(parsed.items) || !parsed.counts || typeof parsed.counts !== "object") return fallback;
    return {
      ...fallback,
      ...parsed,
      storeId: parsed.storeId || storeId,
      marketplace: parsed.marketplace || marketplace,
      generatedAt: parsed.generatedAt || generatedAt,
      counts: { ...fallback.counts, ...parsed.counts },
      items: parsed.items,
      missingEvidence: Array.isArray(parsed.missingEvidence) ? parsed.missingEvidence : fallback.missingEvidence
    } as AmazonReviewInsightsResult;
  } catch {
    return fallback;
  }
}

function parseActionImpact(
  raw: string | null | undefined,
  storeId: string,
  generatedAt: string
): AmazonActionImpactResult {
  const fallback = emptyActionImpact(storeId, generatedAt);
  try {
    const parsed = JSON.parse(raw || "{}") as Partial<AmazonActionImpactResult>;
    if (!Array.isArray(parsed.reviews) || !parsed.counts || typeof parsed.counts !== "object") return fallback;
    return {
      ...fallback,
      ...parsed,
      storeId: parsed.storeId || storeId,
      generatedAt: parsed.generatedAt || generatedAt,
      counts: {
        ...fallback.counts,
        ...parsed.counts
      },
      reviews: parsed.reviews
    } as AmazonActionImpactResult;
  } catch {
    return fallback;
  }
}

function parseDataQuality(
  raw: string | null | undefined,
  storeId: string,
  dataWindow: string,
  evaluatedAt: string
) {
  const fallback = emptyAmazonDataQualityGate(storeId, dataWindow, evaluatedAt);
  try {
    const parsed = JSON.parse(raw || "{}") as Partial<AmazonDataQualityGate>;
    if (!parsed.capabilities || !Array.isArray(parsed.checks)) return fallback;
    return {
      ...fallback,
      ...parsed,
      storeId: parsed.storeId || storeId,
      dataWindow: parsed.dataWindow || dataWindow,
      evaluatedAt: parsed.evaluatedAt || evaluatedAt
    } as AmazonDataQualityGate;
  } catch {
    return fallback;
  }
}

function parseKeywordOpportunities(
  raw: string | null | undefined,
  storeId: string,
  marketplace: string,
  generatedAt: string
) {
  const fallback = emptyAmazonKeywordOpportunityResult(storeId, marketplace, generatedAt);
  try {
    const parsed = JSON.parse(raw || "{}") as Partial<AmazonKeywordOpportunityResult>;
    if (!Array.isArray(parsed.items) || !parsed.counts) return fallback;
    return {
      ...fallback,
      ...parsed,
      storeId: parsed.storeId || storeId,
      marketplace: parsed.marketplace || marketplace,
      generatedAt: parsed.generatedAt || generatedAt,
      counts: { ...fallback.counts, ...parsed.counts },
      items: parsed.items
    } as AmazonKeywordOpportunityResult;
  } catch {
    return fallback;
  }
}

function parseConversionRootCauses(
  raw: string | null | undefined,
  storeId: string,
  generatedAt: string
): AmazonConversionRootCauseResult {
  const fallback = emptyAmazonConversionRootCauseResult(storeId, generatedAt);
  try {
    const parsed = JSON.parse(raw || "{}") as Partial<AmazonConversionRootCauseResult>;
    if (!Array.isArray(parsed.items) || !parsed.counts || typeof parsed.counts !== "object") return fallback;
    return {
      ...fallback,
      ...parsed,
      storeId: parsed.storeId || storeId,
      generatedAt: parsed.generatedAt || generatedAt,
      counts: { ...fallback.counts, ...parsed.counts },
      items: parsed.items.map(normalizeStoredRootCauseItem),
      missingEvidence: Array.isArray(parsed.missingEvidence) ? parsed.missingEvidence : fallback.missingEvidence
    } as AmazonConversionRootCauseResult;
  } catch {
    return fallback;
  }
}

function normalizeStoredRootCauseItem(item: AmazonConversionRootCauseItem): AmazonConversionRootCauseItem {
  const status = item.reviewEvidenceStatus || "not-collected";
  return {
    ...item,
    reviewEvidenceStatus: status,
    reviewEvidence: item.reviewEvidence || {
      status,
      dataWindow: "无 Review/Q&A 数据",
      theme: null,
      evidenceCount: 0,
      negativeCount: 0,
      confidence: "low",
      summary: "历史日报未保存 Review/Q&A 结构化证据。",
      quotes: []
    }
  };
}

function keywordOpportunityLabel(kind: AmazonKeywordOpportunityResult["items"][number]["kind"]) {
  return ({
    harvest: "收割候选",
    "high-acos": "高 ACOS",
    "conversion-gap": "转化缺口",
    waste: "浪费词",
    "low-relevance": "低相关",
    observe: "观察"
  } as const)[kind];
}

function conversionRootCauseLabel(kind: AmazonConversionRootCauseItem["kind"]) {
  return ({
    "data-gap": "数据缺口",
    "availability-blocker": "可用性阻断",
    "traffic-relevance": "流量相关性",
    "click-through-gap": "点击缺口",
    "listing-conversion-gap": "Listing 转化缺口",
    "profit-pressure": "利润压力",
    "scale-ready": "人工放量候选",
    observe: "继续观察"
  } as const)[kind];
}

function dataQualityStatusLabel(status: AmazonDataQualityGate["overall"]) {
  return status === "ready" ? "通过" : status === "blocked" ? "阻断" : "受限";
}

function capabilityStatusLabel(status: AmazonDataQualityGate["capabilities"]["diagnosis"]["status"]) {
  return status === "ready" ? "可用" : status === "blocked" ? "阻断" : "受限";
}

function emptyActionImpact(storeId: string, generatedAt: string): AmazonActionImpactResult {
  return {
    storeId,
    generatedAt,
    minimumPostDays: 2,
    maximumWindowDays: 7,
    summary: "暂无可复盘的 Live 竞价动作。",
    counts: { pending: 0, improved: 0, stable: 0, degraded: 0, confounded: 0 },
    reviews: [],
    automationBoundary: "效果复盘只生成证据和人工回滚建议；系统不自动回滚、不自动再次调价。"
  };
}

function priorityScore(priority: AmazonRecommendation["priority"]) {
  return priority === "P0" ? 0 : priority === "P1" ? 1 : 2;
}

function roundMoney(value: number) {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

function roundRate(value: number) {
  return Math.round((Number.isFinite(value) ? value : 0) * 10000) / 10000;
}

function parseCollectionCoverage(raw: string | null | undefined): AmazonCollectionCoverage {
  try {
    const parsed = JSON.parse(raw || "{}") as Partial<AmazonCollectionCoverage>;
    if (
      parsed.coverageStatus === "unknown"
      || parsed.coverageStatus === "complete"
      || parsed.coverageStatus === "partial"
      || parsed.coverageStatus === "empty"
    ) {
      return {
        coverageStatus: parsed.coverageStatus,
        decisionReady: Boolean(parsed.decisionReady),
        missingRequiredKinds: Array.isArray(parsed.missingRequiredKinds) ? parsed.missingRequiredKinds : [],
        missingOperationalKinds: Array.isArray(parsed.missingOperationalKinds) ? parsed.missingOperationalKinds : []
      };
    }
  } catch {
    // Legacy or malformed rows remain explicitly unknown.
  }
  return unknownCollectionCoverage();
}

function unknownCollectionCoverage(): AmazonCollectionCoverage {
  return {
    coverageStatus: "unknown",
    decisionReady: false,
    missingRequiredKinds: [...AMAZON_DECISION_REQUIRED_REPORT_KINDS],
    missingOperationalKinds: [...AMAZON_OPERATIONAL_REPORT_KINDS]
  };
}

function coverageStatusLabel(status: AmazonCollectionCoverage["coverageStatus"]) {
  if (status === "complete") return "完整";
  if (status === "partial") return "部分";
  if (status === "empty") return "空";
  return "未知";
}

function formatCoverageKinds(kinds: readonly string[]) {
  const labels: Record<string, string> = {
    listing: "Listing",
    "ads-campaign": "Campaign",
    "ads-targeting": "Targeting",
    "ads-search-term": "Search Term",
    inventory: "库存",
    "business-report": "Business Reports"
  };
  return kinds.length > 0 ? kinds.map((kind) => labels[kind] || kind).join("、") : "无";
}

type DailyReportRow = {
  id: string;
  report_date: string;
  store_id: string;
  marketplace: string;
  source: string;
  data_window: string;
  analysis_mode: string;
  optimization_mode: string;
  collection_coverage_json: string;
  data_quality_json: string;
  keyword_opportunities_json: string;
  conversion_root_causes_json: string;
  review_insights_json: string;
  metrics_json: string;
  threshold_violations_json: string;
  listing_alerts_json: string;
  inventory_alerts_json: string;
  ad_alerts_json: string;
  action_plan_json: string;
  automation_audit_json: string;
  action_impact_json: string;
  markdown: string;
  feishu_status: string;
  feishu_message: string;
  created_at: string;
  sent_at: string | null;
};

type DailySchedulerRun = {
  reportDate: string;
  storeId: string;
  status: "running" | "retry_wait" | "succeeded" | "failed" | "exhausted";
  attemptCount: number;
  lastAttemptAt: string;
  nextAttemptAt: string | null;
  lastError: string;
  reportId: string | null;
  updatedAt: string;
};
