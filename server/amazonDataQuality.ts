import {
  buildAmazonSnapshotBatchConsistency,
  buildAmazonSnapshotFreshness,
  getActiveAmazonStoreId,
  getAmazonMetrics,
  getAmazonSnapshots,
  resolveAmazonStoreMonitorConfig,
  selectLatestSnapshotBatch
} from "./amazonMonitor";
import { buildAmazonWhatIfBlockers } from "./amazonWhatIf";
import type {
  AmazonCollectionCoverage,
  AmazonCollectionSource,
  AmazonDataQualityCapability,
  AmazonDataQualityCheck,
  AmazonDataQualityGate,
  AmazonMetricsSummary,
  AmazonSnapshotsResult
} from "./types";

type QualityInput = {
  storeId: string;
  evaluatedAt: string;
  dataWindow: string;
  snapshotCounts: Record<"listing" | "targeting" | "inventory" | "businessReport", number>;
  coverage: AmazonCollectionCoverage;
  allRequiredFresh: boolean;
  freshnessMessage: string;
  allRequiredCoherent: boolean;
  batchMessage: string;
  allRequiredReal: boolean;
  provenanceMessage: string;
  metricsConsistent: boolean;
  metricConsistencyMessage: string;
  dataCompleteness: AmazonMetricsSummary["dataCompleteness"];
  whatIfBlockers: string[];
};

export function getAmazonDataQualityGate(
  requestedStoreId?: string,
  requestedWindowDays: unknown = 7,
  now = new Date()
): AmazonDataQualityGate {
  const snapshots = getAmazonSnapshots(requestedStoreId);
  const storeId = requestedStoreId || inferStoreId(snapshots) || getActiveAmazonStoreId() || "amazon-us-store";
  const metrics = getAmazonMetrics(storeId, requestedWindowDays, now);
  const config = resolveAmazonStoreMonitorConfig(storeId, snapshots.config);
  const freshness = buildAmazonSnapshotFreshness(snapshots, config, now, storeId);
  const batch = buildAmazonSnapshotBatchConsistency(snapshots, storeId);
  const current = {
    listing: selectLatestSnapshotBatch(snapshots.listings.filter((item) => item.storeId === storeId)),
    targeting: selectLatestSnapshotBatch(snapshots.adTargets.filter((item) => item.storeId === storeId)),
    inventory: selectLatestSnapshotBatch(snapshots.inventory.filter((item) => item.storeId === storeId)),
    businessReport: selectLatestSnapshotBatch(snapshots.businessReports.filter((item) => item.storeId === storeId))
  };
  const latestRun = snapshots.runs.find((run) => run.storeId === storeId) || snapshots.runs[0];
  const coverage = latestRun ? {
    coverageStatus: latestRun.coverageStatus,
    decisionReady: latestRun.decisionReady,
    missingRequiredKinds: latestRun.missingRequiredKinds,
    missingOperationalKinds: latestRun.missingOperationalKinds
  } : unknownCoverage();
  const provenance = buildProvenance(current);
  const metricConflict = metrics.totalSales > 0 && metrics.adSales > metrics.totalSales;
  const metricConsistencyMessage = metricConflict
    ? `广告销售额 ${metrics.adSales.toFixed(2)} 高于总销售额 ${metrics.totalSales.toFixed(2)}，Ads 与 Business Reports 窗口或归因口径不一致。`
    : metrics.totalSales <= 0
      ? "当前窗口缺少可核对的总销售额，指标口径尚不能确认。"
      : "广告销售额未超过总销售额，当前窗口未发现销售口径冲突。";

  return buildAmazonDataQualityGate({
    storeId,
    evaluatedAt: now.toISOString(),
    dataWindow: metrics.dataWindow,
    snapshotCounts: {
      listing: current.listing.length,
      targeting: current.targeting.length,
      inventory: current.inventory.length,
      businessReport: current.businessReport.length
    },
    coverage,
    allRequiredFresh: freshness.allRequiredFresh,
    freshnessMessage: freshness.message,
    allRequiredCoherent: batch.allRequiredCoherent,
    batchMessage: batch.message,
    allRequiredReal: provenance.allRequiredReal,
    provenanceMessage: provenance.message,
    metricsConsistent: !metricConflict && metrics.totalSales > 0,
    metricConsistencyMessage,
    dataCompleteness: metrics.dataCompleteness,
    whatIfBlockers: buildAmazonWhatIfBlockers(metrics)
  });
}

export function buildAmazonDataQualityGate(input: QualityInput): AmazonDataQualityGate {
  const hasAnyData = Object.values(input.snapshotCounts).some((count) => count > 0);
  const hasDiagnosisCore = input.snapshotCounts.listing > 0 && input.snapshotCounts.targeting > 0;
  const hasDecisionCore = Object.values(input.snapshotCounts).every((count) => count > 0);
  const coverageReady = input.coverage.decisionReady;
  const coverageComplete = input.coverage.coverageStatus === "complete";
  const costsComplete = input.dataCompleteness === "complete";
  const checks: AmazonDataQualityCheck[] = [
    {
      id: "core-snapshots",
      label: "核心快照",
      status: hasDecisionCore ? "ready" : "blocked",
      message: hasDecisionCore
        ? "Listing、Targeting、库存和 Business Reports 均有当前批次数据。"
        : `缺少核心快照：${missingSnapshotLabels(input.snapshotCounts).join("、") || "全部"}。`
    },
    {
      id: "collection-coverage",
      label: "采集覆盖",
      status: coverageReady ? coverageComplete ? "ready" : "warning" : "blocked",
      message: coverageReady
        ? coverageComplete ? "核心决策与完整运营报表均已覆盖。" : "核心决策报表已覆盖，Campaign 或 Search Term 等运营报表仍有缺口。"
        : `核心决策报表未覆盖：${input.coverage.missingRequiredKinds.join("、") || "覆盖记录未知"}。`
    },
    {
      id: "snapshot-freshness",
      label: "快照新鲜度",
      status: input.allRequiredFresh ? "ready" : "warning",
      message: input.freshnessMessage
    },
    {
      id: "snapshot-batch-consistency",
      label: "批次一致性",
      status: input.allRequiredCoherent ? "ready" : "warning",
      message: input.batchMessage
    },
    {
      id: "snapshot-provenance",
      label: "真实采集来源",
      status: input.allRequiredReal ? "ready" : "warning",
      message: input.provenanceMessage
    },
    {
      id: "metric-consistency",
      label: "指标口径一致性",
      status: input.metricsConsistent ? "ready" : "blocked",
      message: input.metricConsistencyMessage
    },
    {
      id: "cost-completeness",
      label: "成本完整度",
      status: costsComplete ? "ready" : input.dataCompleteness === "partial" ? "warning" : "blocked",
      message: costsComplete ? "到岸成本、Amazon/FBA 费用和广告数据足以计算完整利润。" : "成本或费用不完整，利润与安全加价上限不能确认。"
    }
  ];

  const diagnosisReasons = compactReasons([
    !hasDiagnosisCore ? "缺少 Listing 或 Targeting" : "",
    !hasDecisionCore ? "库存或 Business Reports 不完整" : "",
    !coverageReady ? "核心决策报表覆盖不足" : "",
    !input.allRequiredFresh ? "快照过期" : "",
    !input.allRequiredCoherent ? "采集批次不一致" : "",
    !input.metricsConsistent ? "销售口径冲突" : "",
    !costsComplete ? "成本不完整" : "",
    !input.allRequiredReal ? "不是紫鸟真实采集" : ""
  ]);
  const whatIfReasons = compactReasons([
    ...input.whatIfBlockers,
    !costsComplete ? "成本不完整，场景利润率受限" : ""
  ]);
  const reportReasons = compactReasons([
    !hasAnyData ? "缺少日报数据" : "",
    !coverageComplete ? "运营报表覆盖不完整" : "",
    !input.metricsConsistent ? "销售口径冲突" : "",
    !costsComplete ? "成本不完整" : "",
    !input.allRequiredReal ? "不是紫鸟真实采集" : ""
  ]);
  const liveBidReasons = compactReasons([
    !hasDecisionCore ? "缺少核心决策快照" : "",
    !coverageReady ? "核心决策报表覆盖不足" : "",
    !input.allRequiredFresh ? "快照过期" : "",
    !input.allRequiredCoherent ? "采集批次不一致" : "",
    !input.allRequiredReal ? "核心快照不是紫鸟真实采集" : "",
    !input.metricsConsistent ? "销售口径冲突" : "",
    !costsComplete ? "成本不完整" : ""
  ]);
  const capabilities = {
    diagnosis: capability(!hasDiagnosisCore ? "blocked" : diagnosisReasons.length > 0 ? "limited" : "ready", diagnosisReasons),
    whatIf: capability(input.whatIfBlockers.length > 0 ? "blocked" : costsComplete ? "ready" : "limited", whatIfReasons),
    dailyReport: capability(!hasAnyData ? "blocked" : reportReasons.length > 0 ? "limited" : "ready", reportReasons),
    liveBid: capability(liveBidReasons.length > 0 ? "blocked" : "ready", liveBidReasons)
  };
  const overall = checks.some((check) => check.status === "blocked")
    ? "blocked"
    : checks.some((check) => check.status === "warning")
      ? "warning"
      : "ready";
  const summary = overall === "ready"
    ? "当前数据通过覆盖、新鲜度、批次、来源、口径和成本检查。"
    : `数据质量${overall === "blocked" ? "存在阻断" : "受限"}：${checks.filter((check) => check.status !== "ready").map((check) => check.label).join("、")}。`;

  return {
    storeId: input.storeId,
    evaluatedAt: input.evaluatedAt,
    dataWindow: input.dataWindow,
    overall,
    summary,
    checks,
    capabilities
  };
}

export function emptyAmazonDataQualityGate(storeId: string, dataWindow: string, evaluatedAt: string): AmazonDataQualityGate {
  const reason = "历史日报未保存结构化数据质量门禁。";
  return {
    storeId,
    dataWindow,
    evaluatedAt,
    overall: "warning",
    summary: reason,
    checks: [],
    capabilities: {
      diagnosis: capability("limited", [reason]),
      whatIf: capability("limited", [reason]),
      dailyReport: capability("limited", [reason]),
      liveBid: capability("blocked", [reason])
    }
  };
}

function buildProvenance(current: Record<string, Array<{ source: AmazonCollectionSource }>>) {
  const labels: Record<string, string> = {
    listing: "Listing",
    targeting: "Targeting",
    inventory: "库存",
    businessReport: "Business Reports"
  };
  const detail = Object.entries(current).map(([kind, items]) => {
    const sources = [...new Set(items.map((item) => item.source))];
    return `${labels[kind]}=${sources.length > 0 ? sources.join("/") : "未采集"}`;
  });
  return {
    allRequiredReal: Object.values(current).every((items) => items.length > 0 && items.every((item) => item.source === "ziniao-page")),
    message: `核心快照来源：${detail.join("，")}`
  };
}

function inferStoreId(snapshots: AmazonSnapshotsResult) {
  return snapshots.listings[0]?.storeId
    || snapshots.adTargets[0]?.storeId
    || snapshots.inventory[0]?.storeId
    || snapshots.businessReports[0]?.storeId
    || "";
}

function unknownCoverage(): AmazonCollectionCoverage {
  return {
    coverageStatus: "unknown",
    decisionReady: false,
    missingRequiredKinds: [],
    missingOperationalKinds: []
  };
}

function capability(status: AmazonDataQualityCapability["status"], reasons: string[]): AmazonDataQualityCapability {
  return { status, reasons };
}

function compactReasons(items: string[]) {
  return [...new Set(items.filter(Boolean))];
}

function missingSnapshotLabels(counts: QualityInput["snapshotCounts"]) {
  const labels: Record<keyof QualityInput["snapshotCounts"], string> = {
    listing: "Listing",
    targeting: "Targeting",
    inventory: "库存",
    businessReport: "Business Reports"
  };
  return (Object.keys(counts) as Array<keyof QualityInput["snapshotCounts"]>)
    .filter((kind) => counts[kind] <= 0)
    .map((kind) => labels[kind]);
}
