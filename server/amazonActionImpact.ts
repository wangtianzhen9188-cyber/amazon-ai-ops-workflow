import { addDays, toTimeZoneDateOnly } from "./dateUtils";
import { selectLatestSnapshotBatchPerDate } from "./amazonSnapshotSelection";
import type {
  AmazonActionImpactResult,
  AmazonActionImpactReview,
  AmazonActionImpactWindow,
  AmazonAdTargetSnapshot,
  AmazonAutomationAction,
  AmazonMonitorConfig,
  AmazonSnapshotsResult
} from "./types";

const maximumWindowDays = 7;

export type AmazonActionImpactConfigResolver = (
  storeId: string,
  asin: string,
  baseConfig: AmazonMonitorConfig
) => AmazonMonitorConfig;

export type AmazonBidCooldownGuard = {
  blocked: boolean;
  status: "clear" | "pending" | "degraded" | "confounded";
  ruleCode: "ADS_ACTION_IMPACT_PENDING" | "ADS_ACTION_IMPACT_DEGRADED" | "ADS_ACTION_IMPACT_CONFOUNDED" | null;
  message: string;
  review: AmazonActionImpactReview | null;
};

const useBaseConfig: AmazonActionImpactConfigResolver = (_storeId, _asin, baseConfig) => baseConfig;

export function buildAmazonActionImpactReviews(
  snapshots: AmazonSnapshotsResult,
  baseConfig: AmazonMonitorConfig,
  now = new Date(),
  configResolver: AmazonActionImpactConfigResolver = useBaseConfig
): AmazonActionImpactResult {
  const storeId = inferStoreId(snapshots);
  const minimumPostDays = Math.max(2, baseConfig.requireConsecutiveDays);
  const dailySnapshots = selectLatestSnapshotBatchPerDate(
    snapshots.adTargets.filter(hasExplicitDailyDate)
  );
  const reviews = snapshots.actions
    .filter((action) => action.status === "applied" && action.executionMode === "live" && action.newValue !== action.originalValue)
    .sort((left, right) => actionOrderKey(right).localeCompare(actionOrderKey(left)))
    .map((action) => buildReview(action, snapshots, dailySnapshots, baseConfig, now, configResolver));
  const counts = reviews.reduce<AmazonActionImpactResult["counts"]>((result, item) => {
    result[item.status] += 1;
    return result;
  }, { pending: 0, improved: 0, stable: 0, degraded: 0, confounded: 0 });
  return {
    storeId,
    generatedAt: now.toISOString(),
    minimumPostDays,
    maximumWindowDays,
    summary: reviews.length === 0
      ? "暂无可复盘的 Live 竞价动作。"
      : `复盘 ${reviews.length} 条 Live 竞价动作：改善 ${counts.improved}，稳定 ${counts.stable}，恶化 ${counts.degraded}，待观察 ${counts.pending}，受干扰 ${counts.confounded}。`,
    counts,
    reviews,
    automationBoundary: "效果复盘只生成证据和人工回滚建议；系统不自动回滚、不自动再次调价。"
  };
}

export function buildAmazonBidCooldownGuard(
  snapshots: AmazonSnapshotsResult,
  ad: AmazonAdTargetSnapshot,
  baseConfig: AmazonMonitorConfig,
  now = new Date(),
  configResolver: AmazonActionImpactConfigResolver = useBaseConfig
): AmazonBidCooldownGuard {
  return resolveAmazonBidCooldownGuard(
    buildAmazonActionImpactReviews(snapshots, baseConfig, now, configResolver),
    ad
  );
}

export function resolveAmazonBidCooldownGuard(
  impact: AmazonActionImpactResult,
  ad: Pick<AmazonAdTargetSnapshot, "storeId" | "targetId">
): AmazonBidCooldownGuard {
  const review = impact.reviews.find((item) => item.storeId === ad.storeId && item.targetId === ad.targetId) || null;
  if (!review || review.status === "improved" || review.status === "stable") {
    return { blocked: false, status: "clear", ruleCode: null, message: "该目标没有未完成的竞价效果冷却。", review };
  }
  if (review.status === "pending") {
    return {
      blocked: true,
      status: "pending",
      ruleCode: "ADS_ACTION_IMPACT_PENDING",
      message: `上一轮调价仍在观察期（动作日 ${review.actionDate}）；等待完整后置窗口，期间禁止再次自动调价。`,
      review
    };
  }
  if (review.status === "degraded") {
    return {
      blocked: true,
      status: "degraded",
      ruleCode: "ADS_ACTION_IMPACT_DEGRADED",
      message: `上一轮调价效果恶化（动作日 ${review.actionDate}）；等待人工决定是否回滚，禁止再次自动调价。`,
      review
    };
  }
  return {
    blocked: true,
    status: "confounded",
    ruleCode: "ADS_ACTION_IMPACT_CONFOUNDED",
    message: `上一轮调价复盘受其他竞价值干扰（动作日 ${review.actionDate}）；等待无干扰窗口或人工核对，禁止自动调价。`,
    review
  };
}

function buildReview(
  action: AmazonAutomationAction,
  snapshots: AmazonSnapshotsResult,
  dailySnapshots: AmazonAdTargetSnapshot[],
  baseConfig: AmazonMonitorConfig,
  now: Date,
  configResolver: AmazonActionImpactConfigResolver
): AmazonActionImpactReview {
  const source = snapshots.adTargets.find((item) => item.id === action.sourceSnapshotId);
  const actionAt = parseDate(action.appliedAt || action.createdAt);
  const effectiveConfig = source
    ? configResolver(source.storeId, source.asin, baseConfig)
    : baseConfig;
  const actionDate = toTimeZoneDateOnly(actionAt, effectiveConfig.marketplaceTimeZone);
  const minimumPostDays = Math.max(2, effectiveConfig.requireConsecutiveDays);
  const latestCompleteDate = addDays(
    toTimeZoneDateOnly(now, effectiveConfig.marketplaceTimeZone),
    -effectiveConfig.dataLagDays
  );
  const direction: AmazonActionImpactReview["direction"] = action.newValue > action.originalValue ? "increase" : "decrease";
  const empty = emptyReview(action, source, actionDate, direction);
  if (!source) {
    return {
      ...empty,
      evidence: ["找不到动作绑定的源广告快照，无法确认目标和调价前数据。"],
      recommendation: "保留动作审计，重新采集后人工核对；不生成自动回滚动作。"
    };
  }

  const targetRows = latestByDate(dailySnapshots.filter((item) =>
    item.storeId === source.storeId && item.targetId === source.targetId && item.date <= latestCompleteDate
  ));
  const postRows = consecutiveRows(targetRows, actionDate, 1, maximumWindowDays);
  const comparisonDays = Math.min(postRows.length, maximumWindowDays);
  const preRows = comparisonDays > 0
    ? consecutiveRowsEndingAt(targetRows, source.date, comparisonDays)
    : [];
  const preWindow = preRows.length > 0 ? aggregateWindow(preRows) : null;
  const postWindow = postRows.length > 0 ? aggregateWindow(postRows) : null;
  const evidence = [
    `动作 ${direction === "increase" ? "加价" : "降价"}：${action.originalValue.toFixed(2)} -> ${action.newValue.toFixed(2)}，动作日 ${actionDate}。`
  ];

  if (postRows.length < minimumPostDays) {
    evidence.push(`调价后只有 ${postRows.length}/${minimumPostDays} 个连续完整业务日，尚不能判断效果。`);
    return {
      ...empty,
      preWindow,
      postWindow,
      evidence,
      recommendation: `继续采集，至少补齐 ${minimumPostDays} 个调价后连续完整业务日；期间不重复调价。`
    };
  }
  if (preRows.length !== comparisonDays) {
    evidence.push(`调价前只有 ${preRows.length}/${comparisonDays} 个连续完整业务日，无法形成等长对照。`);
    return {
      ...empty,
      preWindow,
      postWindow,
      evidence,
      recommendation: "补齐调价前历史报表后重新复盘；当前不生成回滚结论。"
    };
  }

  const bidConflict = preRows.some((item) => !sameBid(item.currentBid, action.originalValue))
    || postRows.some((item) => !sameBid(item.currentBid, action.newValue));
  if (bidConflict) {
    evidence.push("对照窗口内出现其他竞价值，效果已被再次调价或报表口径干扰。 ");
    return {
      ...empty,
      status: "confounded",
      confidence: confidenceForDays(comparisonDays),
      preWindow,
      postWindow,
      evidence,
      recommendation: "人工核对期间的竞价变更记录，重新选择无干扰的等长窗口；系统不自动回滚。"
    };
  }

  const before = aggregateWindow(preRows);
  const after = aggregateWindow(postRows.slice(0, comparisonDays));
  const deltas = buildDeltas(before, after);
  const status = classifyImpact(direction, before, after, deltas, effectiveConfig);
  evidence.push(
    `等长窗口 ${before.startDate} - ${before.endDate} 对 ${after.startDate} - ${after.endDate}，各 ${comparisonDays} 天。`,
    `日均花费 ${before.averageDailySpend.toFixed(2)} -> ${after.averageDailySpend.toFixed(2)}，日均销售额 ${before.averageDailySales.toFixed(2)} -> ${after.averageDailySales.toFixed(2)}，日均订单 ${before.averageDailyOrders.toFixed(2)} -> ${after.averageDailyOrders.toFixed(2)}。`,
    `CTR ${formatRate(before.ctr)} -> ${formatRate(after.ctr)}，CVR ${formatRate(before.conversionRate)} -> ${formatRate(after.conversionRate)}，ACOS ${formatNullableRate(before.acos)} -> ${formatNullableRate(after.acos)}。`
  );
  return {
    ...empty,
    status,
    confidence: confidenceForDays(comparisonDays),
    preWindow: before,
    postWindow: after,
    deltas,
    evidence,
    recommendation: impactRecommendation(status, action.originalValue),
  };
}

function emptyReview(
  action: AmazonAutomationAction,
  source: AmazonAdTargetSnapshot | undefined,
  actionDate: string,
  direction: AmazonActionImpactReview["direction"]
): AmazonActionImpactReview {
  return {
    actionId: action.id,
    storeId: source?.storeId || action.storeId || "",
    asin: source?.asin || "UNKNOWN",
    sku: source?.sku || "UNKNOWN",
    targetId: source?.targetId || "",
    targetText: source?.targetText || "未知投放目标",
    actionDate,
    direction,
    originalBid: action.originalValue,
    newBid: action.newValue,
    status: "pending",
    confidence: "low",
    preWindow: null,
    postWindow: null,
    deltas: emptyDeltas(),
    evidence: [],
    recommendation: "等待完整数据。",
    requiresHumanConfirmation: true,
    autoRollbackAllowed: false
  };
}

function aggregateWindow(rows: AmazonAdTargetSnapshot[]): AmazonActionImpactWindow {
  const impressions = rows.reduce((sum, item) => sum + Math.max(0, item.impressions), 0);
  const clicks = rows.reduce((sum, item) => sum + Math.max(0, item.clicks), 0);
  const orders = rows.reduce((sum, item) => sum + Math.max(0, item.orders), 0);
  const spend = rows.reduce((sum, item) => sum + Math.max(0, item.spend), 0);
  const sales = rows.reduce((sum, item) => sum + Math.max(0, item.sales), 0);
  return {
    startDate: rows[0].date,
    endDate: rows[rows.length - 1].date,
    days: rows.length,
    impressions,
    clicks,
    orders,
    spend: round(spend),
    sales: round(sales),
    averageDailySpend: round(spend / rows.length),
    averageDailySales: round(sales / rows.length),
    averageDailyOrders: round(orders / rows.length),
    ctr: ratio(clicks, impressions) ?? 0,
    conversionRate: ratio(orders, clicks) ?? 0,
    cpc: ratio(spend, clicks),
    acos: ratio(spend, sales),
    roas: ratio(sales, spend)
  };
}

function buildDeltas(before: AmazonActionImpactWindow, after: AmazonActionImpactWindow): AmazonActionImpactReview["deltas"] {
  return {
    spendPerDayRate: relativeDelta(before.averageDailySpend, after.averageDailySpend),
    salesPerDayRate: relativeDelta(before.averageDailySales, after.averageDailySales),
    ordersPerDayRate: relativeDelta(before.averageDailyOrders, after.averageDailyOrders),
    ctrPoints: pointDelta(before.ctr, after.ctr),
    conversionRatePoints: pointDelta(before.conversionRate, after.conversionRate),
    acosPoints: before.acos === null || after.acos === null ? null : pointDelta(before.acos, after.acos)
  };
}

function classifyImpact(
  direction: AmazonActionImpactReview["direction"],
  before: AmazonActionImpactWindow,
  after: AmazonActionImpactWindow,
  deltas: AmazonActionImpactReview["deltas"],
  config: AmazonMonitorConfig
): AmazonActionImpactReview["status"] {
  const acosImproved = deltas.acosPoints !== null && deltas.acosPoints <= -0.02;
  const acosDegraded = after.acos !== null
    && after.acos > config.targetAcos
    && (before.acos === null || after.acos >= before.acos + 0.02);
  const cvrProtected = after.conversionRate >= before.conversionRate * 0.9;
  if (direction === "increase") {
    if ((deltas.salesPerDayRate ?? -1) >= 0.05 && !acosDegraded && cvrProtected) return "improved";
    if (acosDegraded || ((deltas.spendPerDayRate ?? 0) >= 0.1 && (deltas.ordersPerDayRate ?? -1) <= 0)) return "degraded";
    return "stable";
  }
  const ordersProtected = before.averageDailyOrders === 0
    ? after.averageDailyOrders >= 0
    : (deltas.ordersPerDayRate ?? -1) >= -0.1;
  if (acosImproved || ((deltas.spendPerDayRate ?? 0) <= -0.1 && ordersProtected)) return "improved";
  if ((deltas.ordersPerDayRate ?? 0) <= -0.2 && !acosImproved) return "degraded";
  return "stable";
}

function impactRecommendation(status: AmazonActionImpactReview["status"], originalBid: number) {
  if (status === "improved") return "保持当前竞价并继续观察，不连续重复调价。";
  if (status === "degraded") return `建议人工评估回滚至 ${originalBid.toFixed(2)}；系统只生成回滚建议，不自动提交。`;
  return "当前效果没有达到明确改善或恶化门槛，保持竞价并继续采集。";
}

function consecutiveRows(rows: Map<string, AmazonAdTargetSnapshot>, anchorDate: string, startOffset: number, limit: number) {
  const result: AmazonAdTargetSnapshot[] = [];
  for (let offset = startOffset; offset < startOffset + limit; offset += 1) {
    const row = rows.get(addDays(anchorDate, offset));
    if (!row) break;
    result.push(row);
  }
  return result;
}

function consecutiveRowsEndingAt(rows: Map<string, AmazonAdTargetSnapshot>, endDate: string, count: number) {
  const result: AmazonAdTargetSnapshot[] = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const row = rows.get(addDays(endDate, -offset));
    if (!row) return result;
    result.push(row);
  }
  return result;
}

function latestByDate(rows: AmazonAdTargetSnapshot[]) {
  const result = new Map<string, AmazonAdTargetSnapshot>();
  for (const row of rows) {
    const current = result.get(row.date);
    if (!current || row.collectedAt.localeCompare(current.collectedAt) > 0) result.set(row.date, row);
  }
  return result;
}

function hasExplicitDailyDate(item: AmazonAdTargetSnapshot) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(item.date)) return false;
  try {
    const raw = JSON.parse(item.rawJson || "{}") as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(raw, "_tokenlinkDailyDate")) return raw._tokenlinkDailyDate === true;
  } catch {
    return false;
  }
  return item.source === "manual" || item.source === "sample";
}

function inferStoreId(snapshots: AmazonSnapshotsResult) {
  return snapshots.actions.find((item) => item.storeId)?.storeId
    || snapshots.adTargets[0]?.storeId
    || "";
}

function parseDate(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function actionOrderKey(action: AmazonAutomationAction) {
  return `${action.appliedAt || action.createdAt}\u0000${action.createdAt}\u0000${action.id}`;
}

function sameBid(left: number, right: number) {
  return Math.abs(left - right) < 0.005;
}

function confidenceForDays(days: number): AmazonActionImpactReview["confidence"] {
  return days >= 7 ? "high" : days >= 3 ? "medium" : "low";
}

function relativeDelta(before: number, after: number) {
  return before > 0 ? roundRate((after - before) / before) : null;
}

function pointDelta(before: number, after: number) {
  return roundRate(after - before);
}

function ratio(numerator: number, denominator: number) {
  return denominator > 0 ? roundRate(numerator / denominator) : null;
}

function emptyDeltas(): AmazonActionImpactReview["deltas"] {
  return { spendPerDayRate: null, salesPerDayRate: null, ordersPerDayRate: null, ctrPoints: null, conversionRatePoints: null, acosPoints: null };
}

function round(value: number) {
  return Number(value.toFixed(4));
}

function roundRate(value: number) {
  return Number(value.toFixed(6));
}

function formatRate(value: number) {
  return `${(value * 100).toFixed(2)}%`;
}

function formatNullableRate(value: number | null) {
  return value === null ? "不可计算" : formatRate(value);
}
