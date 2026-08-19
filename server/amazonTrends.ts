import { addDays } from "./dateUtils";
import { getAmazonMetrics, resolveAmazonStoreMonitorConfig } from "./amazonMonitor";
import type {
  AmazonMetricsSummary,
  AmazonMonitorConfig,
  AmazonTrendAnalysis,
  AmazonTrendMetric,
  AmazonTrendSignal,
  AmazonTrendStatus,
  AmazonTrendWindow
} from "./types";

const TREND_ALERT_RATE = 0.15;
const TREND_SEVERE_RATE = 0.3;
const WINDOWS = [7, 14, 30] as const;

type TrendPair = {
  windowDays: 7 | 14 | 30;
  current: AmazonMetricsSummary;
  previous: AmazonMetricsSummary;
};

export function getAmazonTrendAnalysis(storeId?: string, now = new Date()): AmazonTrendAnalysis {
  const pairs = WINDOWS.map((windowDays) => {
    const current = getAmazonMetrics(storeId, windowDays, now);
    const previousEndDate = addDays(current.windowStartDate, -1);
    const previous = getAmazonMetrics(storeId, windowDays, now, previousEndDate);
    return { windowDays, current, previous };
  });
  const resolvedStoreId = pairs[0]?.current.storeId || pairs[0]?.previous.storeId || storeId || "amazon-us-store";
  const config = resolveAmazonStoreMonitorConfig(resolvedStoreId);
  return buildAmazonTrendAnalysis(pairs, config, now.toISOString());
}

export function buildAmazonTrendAnalysis(
  pairs: TrendPair[],
  config: AmazonMonitorConfig,
  generatedAt = new Date().toISOString()
): AmazonTrendAnalysis {
  const windows = pairs.map((pair) => buildTrendWindow(pair, config));
  const signals = windows.flatMap((window) => window.signals).sort(compareSignals);
  const usableWindows = windows.filter((window) => window.status !== "insufficient-data");
  const status: AmazonTrendStatus = usableWindows.length === 0
    ? "insufficient-data"
    : usableWindows.some((window) => window.status === "declining")
      ? "declining"
      : usableWindows.some((window) => window.status === "improving")
        ? "improving"
        : "stable";
  const storeId = pairs[0]?.current.storeId || pairs[0]?.previous.storeId || "amazon-us-store";
  const summary = status === "insufficient-data"
    ? "历史快照不足，至少需要当前期和上一等长周期的数据才能形成趋势诊断。"
    : status === "declining"
      ? `跨周期诊断发现 ${signals.filter((item) => item.priority === "P0" || item.priority === "P1").length} 项效率或转化风险。`
      : status === "improving"
        ? "销售或广告效率出现改善信号，扩量前仍需人工检查库存、Buy Box 和利润边界。"
        : "当前可比较周期未发现达到 15% 诊断阈值的明显恶化或改善。";

  return {
    storeId,
    generatedAt,
    status,
    summary,
    windows,
    signals,
    automationBoundary: "趋势诊断只生成证据和人工任务，不授予竞价、预算、否词或 Listing 自动执行资格。"
  };
}

function buildTrendWindow(pair: TrendPair, config: AmazonMonitorConfig): AmazonTrendWindow {
  const metrics = buildTrendMetrics(pair.current, pair.previous);
  const missingData = [...new Set([
    ...pair.current.missingData.map((item) => `当前期：${item}`),
    ...pair.previous.missingData.map((item) => `上一期：${item}`)
  ])];
  const hasCurrentData = hasComparableData(pair.current);
  const hasPreviousData = hasComparableData(pair.previous);
  const hasInconsistentWindow = [...pair.current.thresholdViolations, ...pair.previous.thresholdViolations]
    .some((item) => item.includes("禁止用于自动决策"));
  if (!hasCurrentData || !hasPreviousData || hasInconsistentWindow) {
    return {
      windowDays: pair.windowDays,
      currentWindow: pair.current.dataWindow,
      previousWindow: pair.previous.dataWindow,
      status: "insufficient-data",
      dataCompleteness: combineCompleteness(pair.current, pair.previous),
      metrics,
      signals: [],
      missingData: hasInconsistentWindow
        ? [...missingData, "当前期或上一期存在 Ads 与 Business Reports 窗口/归因口径冲突，趋势已阻断。"]
        : missingData
    };
  }

  const signals = buildTrendSignals(pair, metrics, config);
  const status: AmazonTrendStatus = signals.some((item) => item.priority === "P0" || item.priority === "P1")
    ? "declining"
    : signals.some((item) => item.priority === "P2")
      ? "improving"
      : "stable";
  return {
    windowDays: pair.windowDays,
    currentWindow: pair.current.dataWindow,
    previousWindow: pair.previous.dataWindow,
    status,
    dataCompleteness: combineCompleteness(pair.current, pair.previous),
    metrics,
    signals,
    missingData
  };
}

function buildTrendMetrics(current: AmazonMetricsSummary, previous: AmazonMetricsSummary): AmazonTrendMetric[] {
  return [
    trendMetric("totalSales", "总销售额", "currency", current.totalSales, previous.totalSales, "up"),
    trendMetric("adSales", "广告销售额", "currency", current.adSales, previous.adSales, "up"),
    trendMetric("adSpend", "广告花费", "currency", current.adSpend, previous.adSpend, "neutral"),
    trendMetric("adOrders", "广告订单", "number", current.adOrders, previous.adOrders, "up"),
    trendMetric("ctr", "CTR", "percent", current.ctr, previous.ctr, "up"),
    trendMetric("adConversionRate", "广告 CVR", "percent", current.adConversionRate, previous.adConversionRate, "up"),
    trendMetric("listingConversionRate", "Listing CVR", "percent", current.listingConversionRate, previous.listingConversionRate, "up"),
    trendMetric("acos", "ACOS", "percent", current.acos, previous.acos, "down"),
    trendMetric("tacos", "TACOS", "percent", current.tacos, previous.tacos, "down"),
    trendMetric("roas", "ROAS", "ratio", current.roas, previous.roas, "up"),
    trendMetric("estimatedProfitRate", "利润率", "percent", current.estimatedProfitRate, previous.estimatedProfitRate, "up")
  ];
}

function trendMetric(
  key: AmazonTrendMetric["key"],
  label: string,
  format: AmazonTrendMetric["format"],
  current: number | null,
  previous: number | null,
  favorableDirection: "up" | "down" | "neutral"
): AmazonTrendMetric {
  if (current === null || previous === null || !Number.isFinite(current) || !Number.isFinite(previous)) {
    return { key, label, format, previous, current, absoluteDelta: null, changeRate: null, direction: "unknown", impact: "unknown" };
  }
  const absoluteDelta = round(format === "currency" ? 2 : 4, current - previous);
  const changeRate = previous === 0 ? (current === 0 ? 0 : null) : round(4, (current - previous) / Math.abs(previous));
  const direction = Math.abs(absoluteDelta) < 0.0001 ? "flat" : absoluteDelta > 0 ? "up" : "down";
  const impact = direction === "flat" || favorableDirection === "neutral"
    ? "neutral"
    : direction === favorableDirection
      ? "positive"
      : "negative";
  return { key, label, format, previous, current, absoluteDelta, changeRate, direction, impact };
}

function buildTrendSignals(pair: TrendPair, metrics: AmazonTrendMetric[], config: AmazonMonitorConfig) {
  const signals: AmazonTrendSignal[] = [];
  const metric = (key: AmazonTrendMetric["key"]) => metrics.find((item) => item.key === key);
  const sales = metric("totalSales");
  const adSales = metric("adSales");
  const spend = metric("adSpend");
  const orders = metric("adOrders");
  const ctr = metric("ctr");
  const adCvr = metric("adConversionRate");
  const listingCvr = metric("listingConversionRate");
  const acos = metric("acos");
  const tacos = metric("tacos");

  if ((spend?.changeRate || 0) >= TREND_ALERT_RATE && (sales?.changeRate || 0) <= -0.1) {
    signals.push(signal(pair.windowDays, "SPEND_UP_SALES_DOWN", "P0", "广告花费上涨但总销售额下降", `${formatChange(spend)}；${formatChange(sales)}`, "检查高花费无转化目标、Listing 转化阻力和流量相关性；预算与否词仍需人工确认。"));
  }
  if ((sales?.changeRate || 0) <= -TREND_ALERT_RATE) {
    signals.push(signal(pair.windowDays, "SALES_DECLINE", (sales?.changeRate || 0) <= -TREND_SEVERE_RATE ? "P0" : "P1", "总销售额跨周期下降", formatChange(sales), "按流量、转化、Buy Box、价格和库存拆分根因，先确认数据窗口再制定恢复动作。"));
  }
  if (ctr?.current !== null && ctr?.current !== undefined && ctr.current < config.minCtr && (ctr.changeRate || 0) <= -0.1) {
    signals.push(signal(pair.windowDays, "CTR_DECLINE", "P1", "CTR 低于阈值且继续下降", `${formatCurrentPrevious(ctr)}；最低阈值 ${formatRate(config.minCtr)}`, "人工检查主图、标题相关性、搜索词匹配和展示位置，不自动修改 Listing。"));
  }
  if (adCvr?.current !== null && adCvr?.current !== undefined && adCvr.current < config.minConversionRate && (adCvr.changeRate || 0) <= -0.1) {
    signals.push(signal(pair.windowDays, "AD_CVR_DECLINE", "P1", "广告 CVR 低于阈值且继续下降", `${formatCurrentPrevious(adCvr)}；最低阈值 ${formatRate(config.minConversionRate)}`, "检查搜索词意图、落地 Listing、价格、Review 痛点和库存状态。"));
  }
  if (listingCvr?.current !== null && listingCvr?.current !== undefined && listingCvr.current < config.minConversionRate && (listingCvr.changeRate || 0) <= -0.1) {
    signals.push(signal(pair.windowDays, "LISTING_CVR_DECLINE", "P1", "Listing CVR 低于阈值且继续下降", `${formatCurrentPrevious(listingCvr)}；最低阈值 ${formatRate(config.minConversionRate)}`, "生成主图、五点、A+、价格与评论问题的人工优化任务，不自动提交页面。"));
  }
  if (pair.current.adSpend > 0 && pair.current.adSales === 0) {
    signals.push(signal(pair.windowDays, "SPEND_WITHOUT_SALES", "P0", "当前周期广告有花费但无广告销售额", `广告花费 ${pair.current.adSpend.toFixed(2)}，广告销售额 0`, "立即人工检查投放相关性与归因延迟；只允许规则守卫内的小步降价。"));
  } else if (acos?.current !== null && acos?.current !== undefined && acos.current > config.targetAcos && ((acos.changeRate || 0) >= 0.1 || (acos.previous || 0) <= config.targetAcos)) {
    const priority = acos.current > config.breakEvenAcos ? "P0" : "P1";
    signals.push(signal(pair.windowDays, "ACOS_DETERIORATION", priority, "ACOS 超出目标并恶化", `${formatCurrentPrevious(acos)}；目标 ${formatRate(config.targetAcos)}，盈亏平衡 ${formatRate(config.breakEvenAcos)}`, "按目标级数据核对竞价和转化；自动调价仍受连续两天、10% 上限与成本完整度守卫。"));
  }
  if (tacos?.current !== null && tacos?.current !== undefined && tacos.current > config.maxAdCostPercent && (tacos.changeRate || 0) >= 0.1) {
    signals.push(signal(pair.windowDays, "TACOS_DETERIORATION", "P1", "TACOS 超出广告成本上限并恶化", `${formatCurrentPrevious(tacos)}；上限 ${formatRate(config.maxAdCostPercent)}`, "检查广告增量是否带来总销售增长；预算调整必须人工确认。"));
  }
  if ((sales?.changeRate || 0) >= TREND_ALERT_RATE
    && (adSales?.changeRate || 0) >= 0
    && (orders?.changeRate || 0) > 0
    && pair.current.acos !== null
    && pair.current.acos <= config.targetAcos) {
    signals.push(signal(pair.windowDays, "CONTROLLED_GROWTH", "P2", "销售增长且广告效率在目标内", `${formatChange(sales)}；ACOS ${formatRate(pair.current.acos)}`, "检查库存覆盖、Buy Box、利润率和评价趋势后，人工评估是否扩量。"));
  }
  return signals;
}

function signal(windowDays: 7 | 14 | 30, code: string, priority: "P0" | "P1" | "P2", issue: string, evidence: string, recommendedAction: string): AmazonTrendSignal {
  return { id: `${windowDays}-${code}`, windowDays, priority, code, issue, evidence, recommendedAction, requiresHumanConfirmation: true };
}

function hasComparableData(metrics: AmazonMetricsSummary) {
  return metrics.totalSales > 0 || metrics.impressions > 0 || metrics.adSpend > 0 || metrics.sessions > 0;
}

function combineCompleteness(current: AmazonMetricsSummary, previous: AmazonMetricsSummary) {
  if (current.dataCompleteness === "missing" || previous.dataCompleteness === "missing") return "missing" as const;
  return current.dataCompleteness === "complete" && previous.dataCompleteness === "complete" ? "complete" as const : "partial" as const;
}

function formatCurrentPrevious(metric: AmazonTrendMetric) {
  return `当前 ${formatMetricValue(metric.current, metric.format)}，上一期 ${formatMetricValue(metric.previous, metric.format)}，变化 ${formatChangeRate(metric.changeRate)}`;
}

function formatChange(metric: AmazonTrendMetric | undefined) {
  return metric ? `${metric.label} ${formatChangeRate(metric.changeRate)}` : "指标不可比较";
}

function formatMetricValue(value: number | null, format: AmazonTrendMetric["format"]) {
  if (value === null || !Number.isFinite(value)) return "不可计算";
  if (format === "currency") return value.toFixed(2);
  if (format === "percent") return formatRate(value);
  if (format === "ratio") return value.toFixed(2);
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function formatChangeRate(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "不可比较";
  return `${value >= 0 ? "+" : ""}${(value * 100).toFixed(2)}%`;
}

function formatRate(value: number) {
  return `${(value * 100).toFixed(2)}%`;
}

function round(digits: number, value: number) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function compareSignals(left: AmazonTrendSignal, right: AmazonTrendSignal) {
  const rank = { P0: 0, P1: 1, P2: 2 } as const;
  return rank[left.priority] - rank[right.priority] || left.windowDays - right.windowDays;
}
