import type {
  AmazonMetricsSummary,
  AmazonMonitorConfig,
  AmazonWhatIfInput,
  AmazonWhatIfMetrics,
  AmazonWhatIfResult
} from "./types";
import { getAmazonMetrics, resolveAmazonStoreMonitorConfig } from "./amazonMonitor";

export function simulateAmazonStoreWhatIf(input: Partial<AmazonWhatIfInput>, now = new Date()): AmazonWhatIfResult {
  const requestedStoreId = typeof input.storeId === "string" ? input.storeId : undefined;
  const metrics = getAmazonMetrics(requestedStoreId, input.windowDays, now);
  const config = resolveAmazonStoreMonitorConfig(metrics.storeId);
  return simulateAmazonWhatIf(metrics, config, input);
}

export function simulateAmazonWhatIf(
  metrics: AmazonMetricsSummary,
  config: AmazonMonitorConfig,
  input: Partial<AmazonWhatIfInput>
): AmazonWhatIfResult {
  const normalized: AmazonWhatIfInput = {
    storeId: metrics.storeId,
    windowDays: metrics.windowDays,
    trafficDeltaPercent: clampPercent(input.trafficDeltaPercent, -90, 200),
    ctrDeltaPercent: clampPercent(input.ctrDeltaPercent, -90, 200),
    conversionDeltaPercent: clampPercent(input.conversionDeltaPercent, -90, 200),
    cpcDeltaPercent: clampPercent(input.cpcDeltaPercent, -90, 200)
  };
  const baseline = toBaseline(metrics);
  const averageOrderValue = metrics.adOrders > 0 ? metrics.adSales / metrics.adOrders : 0;
  const blockers = buildAmazonWhatIfBlockers(metrics, averageOrderValue);
  if (blockers.length > 0) {
    return {
      storeId: metrics.storeId,
      dataWindow: metrics.dataWindow,
      input: normalized,
      baseline,
      scenario: { ...baseline },
      delta: { orders: 0, adSales: 0, totalSales: 0, adSpend: 0 },
      status: "insufficient-data",
      violations: blockers,
      assumptions: [
        "基线数据未通过完整性或一致性检查，本次不计算场景结果。",
        "补齐同一数据窗口的 Amazon Ads、Business Reports 与成本资料后重新模拟。",
        "模拟结果只用于人工决策，不触发预算、竞价、否词或 Listing 修改。"
      ]
    };
  }

  const trafficFactor = 1 + normalized.trafficDeltaPercent / 100;
  const ctr = clampRate(metrics.ctr * (1 + normalized.ctrDeltaPercent / 100));
  const conversionRate = clampRate(metrics.adConversionRate * (1 + normalized.conversionDeltaPercent / 100));
  const cpc = metrics.cpc === null ? null : Math.max(0, metrics.cpc * (1 + normalized.cpcDeltaPercent / 100));
  const impressions = Math.max(0, Math.round(metrics.impressions * trafficFactor));
  const clicks = roundCount(impressions * ctr);
  const orders = roundCount(clicks * conversionRate);
  const adSpend = roundMoney(cpc === null ? 0 : clicks * cpc);
  const adSales = roundMoney(orders * averageOrderValue);
  const organicSales = Math.max(0, metrics.totalSales - metrics.adSales);
  const totalSales = roundMoney(organicSales + adSales);
  const acos = adSales > 0 ? adSpend / adSales : null;
  const tacos = totalSales > 0 ? adSpend / totalSales : null;
  const roas = adSpend > 0 ? adSales / adSpend : null;
  const confirmedCostRate = metrics.dataCompleteness === "complete" && metrics.totalSales > 0
    ? (metrics.productCost + metrics.amazonFees + metrics.otherCosts) / metrics.totalSales
    : null;
  const totalCost = confirmedCostRate === null ? null : totalSales * confirmedCostRate + adSpend;
  const totalCostRate = totalCost === null || totalSales <= 0 ? null : totalCost / totalSales;
  const estimatedProfitRate = totalCostRate === null ? null : 1 - totalCostRate;
  const scenario: AmazonWhatIfMetrics = {
    impressions,
    clicks,
    orders,
    adSales,
    totalSales,
    adSpend,
    ctr: roundRate(ctr),
    conversionRate: roundRate(conversionRate),
    cpc: cpc === null ? null : roundMoney(cpc),
    acos: acos === null ? null : roundRate(acos),
    tacos: tacos === null ? null : roundRate(tacos),
    roas: roas === null ? null : roundRate(roas),
    totalCostRate: totalCostRate === null ? null : roundRate(totalCostRate),
    estimatedProfitRate: estimatedProfitRate === null ? null : roundRate(estimatedProfitRate)
  };
  const violations = buildViolations(scenario, config);
  const status: AmazonWhatIfResult["status"] = violations.length > 0
    ? "over-limit"
    : metrics.dataCompleteness !== "complete"
      ? "cost-incomplete"
      : "within-threshold";

  return {
    storeId: metrics.storeId,
    dataWindow: metrics.dataWindow,
    input: normalized,
    baseline,
    scenario,
    delta: {
      orders: roundCount(scenario.orders - baseline.orders),
      adSales: roundMoney(scenario.adSales - baseline.adSales),
      totalSales: roundMoney(scenario.totalSales - baseline.totalSales),
      adSpend: roundMoney(scenario.adSpend - baseline.adSpend)
    },
    status,
    violations,
    assumptions: [
      "自然销售额保持基线不变，广告客单价沿用当前完整日窗口。",
      "流量、CTR、广告 CVR 和 CPC 按输入比例独立变化，不代表 Amazon 实际承诺。",
      metrics.dataCompleteness === "complete"
        ? "非广告成本率沿用基线完整成本口径。"
        : "成本数据不完整，场景利润率和总成本率不输出。",
      "模拟结果只用于人工决策，不触发预算、竞价、否词或 Listing 修改。"
    ]
  };
}

export function buildAmazonWhatIfBlockers(
  metrics: AmazonMetricsSummary,
  averageOrderValue = metrics.adOrders > 0 ? metrics.adSales / metrics.adOrders : 0
) {
  const blockers: string[] = [];
  if (metrics.impressions <= 0 || metrics.clicks <= 0) blockers.push("缺少有效广告曝光或点击基线");
  if (metrics.adOrders <= 0 || metrics.adSales <= 0 || averageOrderValue <= 0) blockers.push("缺少有效广告订单或广告销售额基线");
  if (metrics.totalSales <= 0) blockers.push("缺少有效总销售额基线");
  if (metrics.totalSales > 0 && metrics.adSales > metrics.totalSales) {
    blockers.push("广告销售额高于总销售额，报表窗口或归因口径不一致");
  }
  if (metrics.cpc === null) blockers.push("缺少有效 CPC 基线");
  return blockers;
}

function toBaseline(metrics: AmazonMetricsSummary): AmazonWhatIfMetrics {
  return {
    impressions: metrics.impressions,
    clicks: metrics.clicks,
    orders: metrics.adOrders,
    adSales: metrics.adSales,
    totalSales: metrics.totalSales,
    adSpend: metrics.adSpend,
    ctr: metrics.ctr,
    conversionRate: metrics.adConversionRate,
    cpc: metrics.cpc,
    acos: metrics.acos,
    tacos: metrics.tacos,
    roas: metrics.roas,
    totalCostRate: metrics.totalCostRate,
    estimatedProfitRate: metrics.estimatedProfitRate
  };
}

function buildViolations(metrics: AmazonWhatIfMetrics, config: AmazonMonitorConfig) {
  const violations: string[] = [];
  if (metrics.ctr < config.minCtr) violations.push(`场景 CTR ${formatRate(metrics.ctr)} 低于 ${formatRate(config.minCtr)}`);
  if (metrics.conversionRate < config.minConversionRate) violations.push(`场景广告 CVR ${formatRate(metrics.conversionRate)} 低于 ${formatRate(config.minConversionRate)}`);
  if (metrics.acos !== null && metrics.acos > config.targetAcos) violations.push(`场景 ACOS ${formatRate(metrics.acos)} 超出目标 ${formatRate(config.targetAcos)}`);
  if (metrics.tacos !== null && metrics.tacos > config.maxAdCostPercent) violations.push(`场景 TACOS ${formatRate(metrics.tacos)} 超出广告成本上限 ${formatRate(config.maxAdCostPercent)}`);
  if (metrics.totalCostRate !== null && metrics.totalCostRate > config.maxTotalCostPercent) violations.push(`场景总成本占比 ${formatRate(metrics.totalCostRate)} 超出 ${formatRate(config.maxTotalCostPercent)}`);
  if (metrics.estimatedProfitRate !== null && metrics.estimatedProfitRate < 0) violations.push(`场景利润率 ${formatRate(metrics.estimatedProfitRate)} 低于 0%`);
  return violations;
}

function clampPercent(value: unknown, min: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(max, Math.max(min, parsed));
}

function clampRate(value: number) {
  return Math.min(1, Math.max(0, value));
}

function roundMoney(value: number) {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

function roundRate(value: number) {
  return Math.round((Number.isFinite(value) ? value : 0) * 10_000) / 10_000;
}

function roundCount(value: number) {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

function formatRate(value: number) {
  return `${(value * 100).toFixed(2)}%`;
}
