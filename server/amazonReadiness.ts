import fs from "node:fs";
import { getFeishuConfig, getZiniaoConfig } from "./db";
import { getProviderRuntime, testProviderConnection } from "./openaiService";
import { buildAmazonSnapshotBatchConsistency, buildAmazonSnapshotFreshness, getAmazonMetrics, getAmazonMonitorConfig, getAmazonSnapshots, selectLatestSnapshotBatch } from "./amazonMonitor";
import { getWorkflowControl } from "./workflowControl";
import { getZiniaoSession } from "./ziniaoSession";
import { pingZiniao } from "./ziniaoService";
import { getAmazonDataQualityGate } from "./amazonDataQuality";
import type { AmazonCollectionCoverage, AmazonDataQualityGate, AmazonReadinessCheck, AmazonReadinessProfile, AmazonWorkflowReadiness, ZiniaoSessionStatus } from "./types";

type ReadinessInput = {
  workflowEnabled: boolean;
  providerConfigured: boolean;
  providerConnection?: { ok: boolean; message: string };
  ziniaoClientPathConfigured: boolean;
  ziniaoClientExists: boolean;
  ziniaoCredentialsConfigured: boolean;
  ziniaoMissingConfig: string[];
  ziniaoServiceReachable?: boolean;
  ziniaoServiceMessage?: string;
  sessionStatus: ZiniaoSessionStatus;
  sessionReadOnlyMode: boolean;
  executionMode: "dry-run" | "live";
  autoBidEnabled: boolean;
  snapshotCounts: {
    listings: number;
    ads: number;
    inventory: number;
    businessReports: number;
  };
  snapshotFreshness: {
    listingsFresh: boolean;
    adsFresh: boolean;
    inventoryFresh: boolean;
    businessReportsFresh: boolean;
    allRequiredFresh: boolean;
    message: string;
  };
  snapshotBatchConsistency: {
    allRequiredCoherent: boolean;
    message: string;
  };
  collectionCoverage: AmazonCollectionCoverage;
  dataCompleteness: "complete" | "partial" | "missing";
  dataQuality: AmazonDataQualityGate;
  feishuConfigured: boolean;
  deepChecked: boolean;
};

export async function getAmazonWorkflowReadiness(deepCheck = false): Promise<AmazonWorkflowReadiness> {
  const provider = getProviderRuntime();
  const ziniaoConfig = getZiniaoConfig();
  const ziniaoClientPathConfigured = Boolean(ziniaoConfig.clientPath);
  const ziniaoClientExists = ziniaoClientPathConfigured && fs.existsSync(ziniaoConfig.clientPath);
  const ziniaoMissingConfig = [
    !ziniaoConfig.company ? "公司名" : "",
    !ziniaoConfig.username ? "专用自动化成员用户名" : "",
    !ziniaoConfig.password ? "专用自动化成员密码" : ""
  ].filter(Boolean);
  const ziniaoCredentialsConfigured = ziniaoMissingConfig.length === 0;
  const session = getZiniaoSession();
  const config = getAmazonMonitorConfig();
  const snapshots = getAmazonSnapshots();
  const currentSnapshots = {
    listings: selectLatestSnapshotBatch(snapshots.listings),
    ads: selectLatestSnapshotBatch(snapshots.adTargets),
    inventory: selectLatestSnapshotBatch(snapshots.inventory),
    businessReports: selectLatestSnapshotBatch(snapshots.businessReports)
  };
  const snapshotFreshness = buildAmazonSnapshotFreshness(snapshots, config);
  const snapshotBatchConsistency = buildAmazonSnapshotBatchConsistency(snapshots);
  const latestRun = snapshots.runs[0];
  const metrics = getAmazonMetrics();
  const dataQuality = getAmazonDataQualityGate(metrics.storeId, metrics.windowDays);
  const feishu = getFeishuConfig();

  const [providerConnection, ziniaoPing] = deepCheck
    ? await Promise.all([
      provider.configured ? testProviderConnection(provider.config) : Promise.resolve(undefined),
      pingZiniao(ziniaoConfig)
    ])
    : [undefined, undefined];

  return buildAmazonWorkflowReadiness({
    workflowEnabled: getWorkflowControl().enabled,
    providerConfigured: provider.configured,
    providerConnection,
    ziniaoClientPathConfigured,
    ziniaoClientExists,
    ziniaoCredentialsConfigured,
    ziniaoMissingConfig,
    ziniaoServiceReachable: ziniaoPing ? Boolean(ziniaoPing.ok || ziniaoPing.reachable) : session.status === "ready" ? true : undefined,
    ziniaoServiceMessage: ziniaoPing?.msg || ziniaoPing?.err,
    sessionStatus: session.status,
    sessionReadOnlyMode: session.readOnlyMode,
    executionMode: config.executionMode,
    autoBidEnabled: config.autoBidEnabled,
    snapshotCounts: {
      listings: currentSnapshots.listings.length,
      ads: currentSnapshots.ads.length,
      inventory: currentSnapshots.inventory.length,
      businessReports: currentSnapshots.businessReports.length
    },
    snapshotFreshness,
    snapshotBatchConsistency,
    collectionCoverage: latestRun ? {
      coverageStatus: latestRun.coverageStatus,
      decisionReady: latestRun.decisionReady,
      missingRequiredKinds: latestRun.missingRequiredKinds,
      missingOperationalKinds: latestRun.missingOperationalKinds
    } : {
      coverageStatus: "unknown",
      decisionReady: false,
      missingRequiredKinds: [],
      missingOperationalKinds: []
    },
    dataCompleteness: metrics.dataCompleteness,
    dataQuality,
    feishuConfigured: Boolean(feishu.webhookUrl),
    deepChecked: deepCheck
  });
}

export function buildAmazonWorkflowReadiness(input: ReadinessInput): AmazonWorkflowReadiness {
  const checks: AmazonReadinessCheck[] = [];
  const add = (check: AmazonReadinessCheck) => checks.push(check);
  const hasData = Object.values(input.snapshotCounts).some((count) => count > 0);
  const hasCoreData = input.snapshotCounts.ads > 0 && input.snapshotCounts.listings > 0;
  const providerReady = input.providerConfigured && input.providerConnection?.ok !== false;
  const ziniaoServiceReady = input.ziniaoServiceReachable === true;
  const sessionReady = input.sessionStatus === "ready";
  const snapshotsFresh = input.snapshotFreshness.allRequiredFresh;
  const snapshotsCoherent = input.snapshotBatchConsistency.allRequiredCoherent;
  const collectionDecisionReady = input.collectionCoverage.decisionReady;
  const provenanceCheck = input.dataQuality.checks.find((check) => check.id === "snapshot-provenance");
  const consistencyCheck = input.dataQuality.checks.find((check) => check.id === "metric-consistency");

  add({
    id: "workflow-control",
    phase: "execution",
    label: "总控",
    status: input.workflowEnabled ? "ready" : "blocked",
    message: input.workflowEnabled ? "总控已开启。" : "总控已关闭，调度和写操作暂停。",
    action: input.workflowEnabled ? "" : "在顶部开启总控。"
  });
  add({
    id: "provider",
    phase: "diagnosis",
    label: "GPT-5.5 中转站",
    status: !input.providerConfigured
      ? "warning"
      : input.providerConnection?.ok === false
        ? "blocked"
        : input.deepChecked && input.providerConnection?.ok === true
          ? "ready"
          : "warning",
    message: !input.providerConfigured
      ? "未配置中转站，当前只能使用本地规则。"
      : input.providerConnection?.ok === false
        ? `连接失败：${input.providerConnection.message}`
        : input.deepChecked && input.providerConnection?.ok === true ? "连接测试通过。" : "已配置，尚未执行本次深度连接测试。",
    action: !input.providerConfigured
      ? "在 AI 接口区域配置并测试连接。"
      : input.deepChecked && input.providerConnection?.ok === true
        ? ""
        : "运行深度检查。"
  });
  add({
    id: "ziniao-client",
    phase: "connection",
    label: "紫鸟客户端",
    status: input.ziniaoClientExists ? "ready" : "blocked",
    message: !input.ziniaoClientPathConfigured
      ? "尚未配置紫鸟客户端路径。"
      : input.ziniaoClientExists
        ? "紫鸟客户端程序已找到。"
        : "配置的紫鸟客户端路径不存在。",
    action: input.ziniaoClientExists ? "" : "在紫鸟工作流区域选择本机 starter.exe 或 ziniao.exe。"
  });
  add({
    id: "ziniao-config",
    phase: "connection",
    label: "紫鸟配置",
    status: input.ziniaoCredentialsConfigured ? "ready" : "blocked",
    message: input.ziniaoCredentialsConfigured
      ? "公司和专用自动化成员账号已配置。"
      : `缺少：${input.ziniaoMissingConfig.join("、") || "未知配置"}。`,
    action: input.ziniaoCredentialsConfigured ? "" : "在紫鸟工作流区域补齐缺失账号字段。"
  });
  add({
    id: "ziniao-service",
    phase: "connection",
    label: "紫鸟本机服务",
    status: ziniaoServiceReady ? "ready" : input.deepChecked ? "blocked" : "warning",
    message: ziniaoServiceReady
      ? "紫鸟本机 WebDriver 服务可达。"
      : input.deepChecked
        ? `服务不可达：${input.ziniaoServiceMessage || "本机端口未返回可用响应"}`
        : "尚未执行本次服务探测。",
    action: ziniaoServiceReady ? "" : input.ziniaoClientExists ? "点击启动客户端，再运行深度检查。" : "先修正客户端路径，再启动服务。"
  });
  add({
    id: "amazon-session",
    phase: "connection",
    label: "Amazon 登录会话",
    status: sessionReady ? "ready" : input.sessionStatus === "amazon_login_required" ? "warning" : "blocked",
    message: sessionReady ? "Amazon Seller Central / Ads 会话已就绪。" : input.sessionStatus === "amazon_login_required" ? "需要在紫鸟窗口完成人工登录或二次验证。" : `当前会话状态：${input.sessionStatus}。`,
    action: sessionReady ? "" : "连接 Amazon US 店铺并完成人工登录。"
  });
  add({
    id: "session-access-mode",
    phase: "execution",
    label: "紫鸟会话权限",
    status: input.executionMode === "dry-run" || !input.sessionReadOnlyMode ? "ready" : "blocked",
    message: input.sessionReadOnlyMode ? "当前为只读采集会话。" : "当前为受控写回会话。",
    action: input.executionMode === "live" && input.sessionReadOnlyMode ? "断开店铺后选择受控写回权限重新连接。" : ""
  });
  add({
    id: "snapshots",
    phase: "data",
    label: "运营快照",
    status: !hasData ? "blocked" : hasCoreData ? "ready" : "warning",
    message: `Listing ${input.snapshotCounts.listings} / Ads ${input.snapshotCounts.ads} / 库存 ${input.snapshotCounts.inventory} / Business Reports ${input.snapshotCounts.businessReports}。`,
    action: hasCoreData ? "" : "采集真实报表，或显式导入 CSV。"
  });
  add({
    id: "snapshot-freshness",
    phase: "data",
    label: "快照新鲜度",
    status: !hasData ? "warning" : snapshotsFresh ? "ready" : input.executionMode === "live" ? "blocked" : "warning",
    message: input.snapshotFreshness.message,
    action: snapshotsFresh ? "" : "重新连接紫鸟并采集 Listing、广告、库存和 Business Reports；过期数据只用于只读诊断。"
  });
  add({
    id: "collection-coverage",
    phase: "data",
    label: "采集覆盖",
    status: input.collectionCoverage.coverageStatus === "unknown"
      ? "warning"
      : input.collectionCoverage.coverageStatus === "empty" || !collectionDecisionReady
        ? "blocked"
        : input.collectionCoverage.coverageStatus === "complete"
          ? "ready"
          : "warning",
    message: input.collectionCoverage.coverageStatus === "unknown"
      ? "最新运行缺少可验证的覆盖记录，不能据此判断决策就绪。"
      : collectionDecisionReady
        ? input.collectionCoverage.coverageStatus === "complete"
          ? "核心决策与完整运营报表均已覆盖。"
          : `核心决策已就绪；完整运营仍缺少 ${formatCoverageKinds(input.collectionCoverage.missingOperationalKinds)}。`
        : `核心决策未就绪；缺少 ${formatCoverageKinds(input.collectionCoverage.missingRequiredKinds)}。`,
    action: input.collectionCoverage.coverageStatus === "complete"
      ? ""
      : "重新采集缺失报表；Campaign/Search Term 缺失不阻断核心竞价守卫，但会限制完整运营诊断。"
  });
  add({
    id: "snapshot-batch-consistency",
    phase: "data",
    label: "采集批次一致性",
    status: !hasData ? "warning" : snapshotsCoherent ? "ready" : input.executionMode === "live" ? "blocked" : "warning",
    message: input.snapshotBatchConsistency.message,
    action: snapshotsCoherent ? "" : "执行一次包含 Listing、Targeting、库存和 Business Reports 的完整采集；不同批次数据不参与 Live 加价。"
  });
  add({
    id: "snapshot-provenance",
    phase: "data",
    label: "真实采集来源",
    status: provenanceCheck?.status === "ready" ? "ready" : input.executionMode === "live" ? "blocked" : "warning",
    message: provenanceCheck?.message || "当前核心快照来源无法确认。",
    action: provenanceCheck?.status === "ready" ? "" : "通过紫鸟只读会话重新采集四类核心报表；CSV、Sample 和历史未知来源只用于诊断与 Dry-run。"
  });
  add({
    id: "metric-consistency",
    phase: "decision",
    label: "指标口径一致性",
    status: consistencyCheck?.status || "blocked",
    message: consistencyCheck?.message || "当前窗口的 Ads 与 Business Reports 口径无法确认。",
    action: consistencyCheck?.status === "ready" ? "" : "核对同一店铺、同一归因窗口和报表日期后重新采集；口径冲突时禁止 What-if 和自动竞价。"
  });
  add({
    id: "data-completeness",
    phase: "decision",
    label: "成本与转化数据",
    status: input.dataCompleteness === "complete" ? "ready" : input.dataCompleteness === "partial" ? "warning" : "blocked",
    message: input.dataCompleteness === "complete" ? "成本、广告和 Business Reports 数据完整。" : input.dataCompleteness === "partial" ? "数据部分缺失，禁止自动加价。" : "缺少可用于利润与转化判断的数据。",
    action: input.dataCompleteness === "complete" ? "" : "补齐 SKU 到岸成本、Amazon/FBA 费用和 Business Reports。"
  });
  add({
    id: "execution-mode",
    phase: "execution",
    label: "竞价执行模式",
    status: input.executionMode === "dry-run" ? "ready" : sessionReady && !input.sessionReadOnlyMode && input.workflowEnabled && input.dataCompleteness === "complete" && snapshotsFresh && snapshotsCoherent && collectionDecisionReady ? "ready" : "blocked",
    message: input.executionMode === "dry-run" ? "当前为 Dry-run，只写审计日志。" : "当前为 Live，写回前必须通过全部本地守卫。",
    action: input.executionMode === "dry-run" ? "先完成真实采集验收，再人工切换 Live。" : ""
  });
  add({
    id: "feishu",
    phase: "delivery",
    label: "飞书日报",
    status: input.feishuConfigured ? "ready" : "warning",
    message: input.feishuConfigured ? "飞书机器人 Webhook 已配置。" : "未配置飞书 Webhook，日报只保存在本机。",
    action: input.feishuConfigured ? "" : "配置飞书机器人并测试发送。"
  });

  const profiles: AmazonReadinessProfile[] = [
    {
      id: "ai-diagnosis",
      label: "AI 诊断",
      status: !hasCoreData || input.dataQuality.capabilities.diagnosis.status === "blocked"
        ? "blocked"
        : providerReady && input.dataQuality.capabilities.diagnosis.status === "ready"
          ? "ready"
          : "warning",
      message: !hasCoreData || input.dataQuality.capabilities.diagnosis.status === "blocked"
        ? `数据质量阻断：${[!hasCoreData ? "缺少 Listing/广告核心数据" : "", ...input.dataQuality.capabilities.diagnosis.reasons].filter(Boolean).join("、")}。`
        : providerReady
          ? input.dataQuality.capabilities.diagnosis.status === "ready" ? "可运行 GPT + 规则诊断。" : `可运行受限诊断：${input.dataQuality.capabilities.diagnosis.reasons.join("、")}。`
          : "可运行本地规则诊断，GPT 尚未就绪。"
    },
    {
      id: "real-collection",
      label: "紫鸟真实采集",
      status: input.ziniaoClientExists && input.ziniaoCredentialsConfigured && ziniaoServiceReady && sessionReady ? "ready" : "blocked",
      message: input.ziniaoClientExists && input.ziniaoCredentialsConfigured && ziniaoServiceReady && sessionReady
        ? "真实采集链路已就绪。"
        : `尚未就绪：${[
          !input.ziniaoClientExists ? "客户端路径" : "",
          !input.ziniaoCredentialsConfigured ? input.ziniaoMissingConfig.join("、") : "",
          !ziniaoServiceReady ? "本机 WebDriver 服务" : "",
          !sessionReady ? "Amazon 登录会话" : ""
        ].filter(Boolean).join("；")}。`
    },
    {
      id: "live-bid",
      label: "Live 竞价",
      status: input.executionMode === "dry-run" ? "warning" : input.workflowEnabled && input.autoBidEnabled && sessionReady && !input.sessionReadOnlyMode && input.dataCompleteness === "complete" && snapshotsFresh && snapshotsCoherent && collectionDecisionReady && input.dataQuality.capabilities.liveBid.status === "ready" ? "ready" : "blocked",
      message: input.executionMode === "dry-run"
        ? "保持安全演练模式。"
        : input.dataQuality.capabilities.liveBid.status === "ready"
          ? "店铺级数据质量已通过，仍只允许目标级本地守卫核准的竞价写回。"
          : `数据质量阻断：${input.dataQuality.capabilities.liveBid.reasons.join("、")}。`
    },
    {
      id: "daily-report",
      label: "飞书日报",
      status: !hasData || input.dataQuality.capabilities.dailyReport.status === "blocked"
        ? "blocked"
        : input.dataQuality.capabilities.dailyReport.status === "ready" && input.workflowEnabled && input.feishuConfigured
          ? "ready"
          : "warning",
      message: !hasData || input.dataQuality.capabilities.dailyReport.status === "blocked"
        ? `日报数据阻断：${[!hasData ? "缺少日报数据" : "", ...input.dataQuality.capabilities.dailyReport.reasons].filter(Boolean).join("、")}。`
        : input.dataQuality.capabilities.dailyReport.status === "ready" && input.feishuConfigured
          ? "日报可生成并推送。"
          : `日报可生成但受限：${[...input.dataQuality.capabilities.dailyReport.reasons, !input.feishuConfigured ? "飞书未配置" : ""].filter(Boolean).join("、")}。`
    }
  ];
  const blockerCount = checks.filter((item) => item.status === "blocked").length;
  const warningCount = checks.filter((item) => item.status === "warning").length;
  const readyProfiles = profiles.filter((item) => item.status === "ready").length;

  return {
    overall: readyProfiles === profiles.length && blockerCount === 0 && warningCount === 0
      ? "ready"
      : blockerCount > 0
        ? "blocked"
        : "warning",
    checkedAt: new Date().toISOString(),
    deepChecked: input.deepChecked,
    profiles,
    checks,
    dataQuality: input.dataQuality,
    blockerCount,
    warningCount
  };
}

function formatCoverageKinds(kinds: string[]) {
  const labels: Record<string, string> = {
    listing: "Listing",
    "ads-campaign": "Campaign",
    "ads-targeting": "Targeting",
    "ads-search-term": "Search Term",
    inventory: "库存",
    "business-report": "Business Reports"
  };
  return kinds.length > 0 ? kinds.map((kind) => labels[kind] || kind).join("、") : "未知报表";
}
