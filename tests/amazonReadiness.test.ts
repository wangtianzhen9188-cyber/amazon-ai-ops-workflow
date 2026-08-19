import { describe, expect, it } from "vitest";
import { buildAmazonWorkflowReadiness } from "../server/amazonReadiness";
import type { AmazonDataQualityGate } from "../server/types";

const readyDataQuality: AmazonDataQualityGate = {
  storeId: "store-us",
  evaluatedAt: "2026-07-28T00:00:00.000Z",
  dataWindow: "2026-07-20 - 2026-07-26",
  overall: "ready",
  summary: "数据质量通过。",
  checks: [
    { id: "snapshot-provenance", label: "真实采集来源", status: "ready", message: "四类核心快照均来自 ziniao-page。" },
    { id: "metric-consistency", label: "指标口径一致性", status: "ready", message: "销售口径一致。" }
  ],
  capabilities: {
    diagnosis: { status: "ready", reasons: [] },
    whatIf: { status: "ready", reasons: [] },
    dailyReport: { status: "ready", reasons: [] },
    liveBid: { status: "ready", reasons: [] }
  }
};

const baseInput = {
  workflowEnabled: true,
  providerConfigured: true,
  providerConnection: { ok: true, message: "Connected" },
  ziniaoClientPathConfigured: true,
  ziniaoClientExists: true,
  ziniaoCredentialsConfigured: true,
  ziniaoMissingConfig: [],
  ziniaoServiceReachable: true,
  ziniaoServiceMessage: "reachable",
  sessionStatus: "ready" as const,
  sessionReadOnlyMode: false,
  executionMode: "live" as const,
  autoBidEnabled: true,
  snapshotCounts: { listings: 1, ads: 4, inventory: 1, businessReports: 1 },
  snapshotFreshness: {
    listingsFresh: true,
    adsFresh: true,
    inventoryFresh: true,
    businessReportsFresh: true,
    allRequiredFresh: true,
    message: "全部快照新鲜"
  },
  snapshotBatchConsistency: {
    allRequiredCoherent: true,
    message: "全部快照来自同一批次"
  },
  collectionCoverage: {
    coverageStatus: "complete" as const,
    decisionReady: true,
    missingRequiredKinds: [],
    missingOperationalKinds: []
  },
  dataCompleteness: "complete" as const,
  dataQuality: readyDataQuality,
  feishuConfigured: true,
  deepChecked: true
};

describe("amazon workflow readiness", () => {
  it("marks every workflow profile ready only when all production gates pass", () => {
    const result = buildAmazonWorkflowReadiness(baseInput);

    expect(result.overall).toBe("ready");
    expect(result.blockerCount).toBe(0);
    expect(result.profiles.every((profile) => profile.status === "ready")).toBe(true);
  });

  it("reports concrete blockers without pretending the real collection chain is ready", () => {
    const result = buildAmazonWorkflowReadiness({
      ...baseInput,
      providerConfigured: false,
      providerConnection: undefined,
      ziniaoClientPathConfigured: false,
      ziniaoClientExists: false,
      ziniaoCredentialsConfigured: false,
      ziniaoMissingConfig: ["公司名", "专用自动化成员用户名", "专用自动化成员密码"],
      ziniaoServiceReachable: undefined,
      sessionStatus: "idle",
      executionMode: "dry-run",
      snapshotCounts: { listings: 0, ads: 0, inventory: 0, businessReports: 0 },
      collectionCoverage: {
        coverageStatus: "empty",
        decisionReady: false,
        missingRequiredKinds: ["listing", "ads-targeting", "inventory", "business-report"],
        missingOperationalKinds: ["listing", "ads-campaign", "ads-targeting", "ads-search-term", "inventory", "business-report"]
      },
      dataCompleteness: "missing",
      feishuConfigured: false,
      deepChecked: false
    });

    expect(result.overall).toBe("blocked");
    expect(result.blockerCount).toBeGreaterThan(0);
    expect(result.profiles.find((profile) => profile.id === "real-collection")?.status).toBe("blocked");
    expect(result.checks.find((check) => check.id === "ziniao-config")?.action).toContain("补齐");
  });

  it("separates an installed client from missing account configuration and an unreachable local service", () => {
    const result = buildAmazonWorkflowReadiness({
      ...baseInput,
      ziniaoClientExists: true,
      ziniaoCredentialsConfigured: false,
      ziniaoMissingConfig: ["公司名", "专用自动化成员用户名"],
      ziniaoServiceReachable: false,
      ziniaoServiceMessage: "connect ECONNREFUSED 127.0.0.1:1888",
      sessionStatus: "idle"
    });

    expect(result.overall).toBe("blocked");
    expect(result.checks.find((check) => check.id === "ziniao-client")).toMatchObject({
      status: "ready",
      message: "紫鸟客户端程序已找到。"
    });
    expect(result.checks.find((check) => check.id === "ziniao-config")).toMatchObject({
      status: "blocked",
      message: "缺少：公司名、专用自动化成员用户名。"
    });
    expect(result.checks.find((check) => check.id === "ziniao-service")).toMatchObject({
      status: "blocked",
      message: expect.stringContaining("127.0.0.1:1888")
    });
    expect(result.profiles.find((profile) => profile.id === "real-collection")?.message).toContain("公司名");
  });

  it("blocks live bidding when the connected Purplebird session is read-only", () => {
    const result = buildAmazonWorkflowReadiness({
      ...baseInput,
      sessionReadOnlyMode: true
    });

    expect(result.profiles.find((profile) => profile.id === "live-bid")?.status).toBe("blocked");
    expect(result.checks.find((check) => check.id === "session-access-mode")?.status).toBe("blocked");
    expect(result.checks.find((check) => check.id === "session-access-mode")?.action).toContain("重新连接");
  });

  it("blocks live bidding when operational snapshots are stale", () => {
    const result = buildAmazonWorkflowReadiness({
      ...baseInput,
      snapshotFreshness: {
        ...baseInput.snapshotFreshness,
        adsFresh: false,
        allRequiredFresh: false,
        message: "广告=48.0 小时前"
      }
    });

    expect(result.profiles.find((profile) => profile.id === "live-bid")?.status).toBe("blocked");
    expect(result.checks.find((check) => check.id === "snapshot-freshness")?.status).toBe("blocked");
    expect(result.checks.find((check) => check.id === "snapshot-freshness")?.action).toContain("重新连接紫鸟");
  });

  it("blocks live bidding when snapshots come from different collection runs", () => {
    const result = buildAmazonWorkflowReadiness({
      ...baseInput,
      snapshotBatchConsistency: {
        allRequiredCoherent: false,
        message: "Listing=run-a，广告=run-b"
      }
    });

    expect(result.profiles.find((profile) => profile.id === "live-bid")?.status).toBe("blocked");
    expect(result.checks.find((check) => check.id === "snapshot-batch-consistency")?.status).toBe("blocked");
    expect(result.checks.find((check) => check.id === "snapshot-batch-consistency")?.action).toContain("完整采集");
  });

  it("keeps live bidding eligible when only Campaign and Search Term are missing", () => {
    const result = buildAmazonWorkflowReadiness({
      ...baseInput,
      collectionCoverage: {
        coverageStatus: "partial",
        decisionReady: true,
        missingRequiredKinds: [],
        missingOperationalKinds: ["ads-campaign", "ads-search-term"]
      }
    });

    expect(result.profiles.find((profile) => profile.id === "live-bid")?.status).toBe("ready");
    expect(result.checks.find((check) => check.id === "collection-coverage")?.status).toBe("warning");
    expect(result.overall).toBe("warning");
  });

  it("blocks live bidding when a core decision report is missing", () => {
    const result = buildAmazonWorkflowReadiness({
      ...baseInput,
      collectionCoverage: {
        coverageStatus: "partial",
        decisionReady: false,
        missingRequiredKinds: ["inventory"],
        missingOperationalKinds: ["inventory", "ads-search-term"]
      }
    });

    expect(result.profiles.find((profile) => profile.id === "live-bid")?.status).toBe("blocked");
    expect(result.checks.find((check) => check.id === "collection-coverage")?.status).toBe("blocked");
    expect(result.checks.find((check) => check.id === "collection-coverage")?.message).toContain("库存");
  });

  it("shows imported or synthetic provenance as a Live blocker", () => {
    const dataQuality: AmazonDataQualityGate = {
      ...readyDataQuality,
      overall: "warning",
      checks: readyDataQuality.checks.map((check) => check.id === "snapshot-provenance"
        ? { ...check, status: "warning", message: "核心快照来源：Listing=manual，Targeting=manual。" }
        : check),
      capabilities: {
        ...readyDataQuality.capabilities,
        diagnosis: { status: "limited", reasons: ["不是紫鸟真实采集"] },
        dailyReport: { status: "limited", reasons: ["不是紫鸟真实采集"] },
        liveBid: { status: "blocked", reasons: ["核心快照不是紫鸟真实采集"] }
      }
    };
    const result = buildAmazonWorkflowReadiness({ ...baseInput, dataQuality });

    expect(result.checks.find((check) => check.id === "snapshot-provenance")?.status).toBe("blocked");
    expect(result.profiles.find((profile) => profile.id === "ai-diagnosis")?.status).toBe("warning");
    expect(result.profiles.find((profile) => profile.id === "live-bid")?.status).toBe("blocked");
  });

  it("blocks What-if and Live readiness when sales metrics conflict", () => {
    const dataQuality: AmazonDataQualityGate = {
      ...readyDataQuality,
      overall: "blocked",
      checks: readyDataQuality.checks.map((check) => check.id === "metric-consistency"
        ? { ...check, status: "blocked", message: "广告销售额高于总销售额。" }
        : check),
      capabilities: {
        ...readyDataQuality.capabilities,
        diagnosis: { status: "limited", reasons: ["销售口径冲突"] },
        whatIf: { status: "blocked", reasons: ["广告销售额高于总销售额"] },
        dailyReport: { status: "limited", reasons: ["销售口径冲突"] },
        liveBid: { status: "blocked", reasons: ["销售口径冲突"] }
      }
    };
    const result = buildAmazonWorkflowReadiness({ ...baseInput, dataQuality });

    expect(result.checks.find((check) => check.id === "metric-consistency")?.status).toBe("blocked");
    expect(result.dataQuality.capabilities.whatIf.status).toBe("blocked");
    expect(result.profiles.find((profile) => profile.id === "live-bid")?.status).toBe("blocked");
  });
});
