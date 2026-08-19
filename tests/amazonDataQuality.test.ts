import { describe, expect, it } from "vitest";
import { buildAmazonDataQualityGate } from "../server/amazonDataQuality";
import type { AmazonCollectionCoverage } from "../server/types";

const completeCoverage: AmazonCollectionCoverage = {
  coverageStatus: "complete",
  decisionReady: true,
  missingRequiredKinds: [],
  missingOperationalKinds: []
};

const readyInput = {
  storeId: "store-us",
  evaluatedAt: "2026-07-28T00:00:00.000Z",
  dataWindow: "2026-07-20 - 2026-07-26",
  snapshotCounts: { listing: 1, targeting: 2, inventory: 1, businessReport: 1 },
  coverage: completeCoverage,
  allRequiredFresh: true,
  freshnessMessage: "四类核心快照均在有效期内。",
  allRequiredCoherent: true,
  batchMessage: "四类核心快照来自同一 runId。",
  allRequiredReal: true,
  provenanceMessage: "四类核心快照均来自 ziniao-page。",
  metricsConsistent: true,
  metricConsistencyMessage: "广告销售额未超过总销售额。",
  dataCompleteness: "complete" as const,
  whatIfBlockers: [] as string[]
};

describe("amazon data quality gate", () => {
  it("marks every capability ready only when every gate passes", () => {
    const result = buildAmazonDataQualityGate(readyInput);

    expect(result.overall).toBe("ready");
    expect(result.checks.every((check) => check.status === "ready")).toBe(true);
    expect(Object.values(result.capabilities).every((item) => item.status === "ready")).toBe(true);
  });

  it("allows limited analysis but blocks Live bidding for non-Purplebird data", () => {
    const result = buildAmazonDataQualityGate({
      ...readyInput,
      allRequiredReal: false,
      provenanceMessage: "核心快照来源：Listing=csv，Targeting=csv。"
    });

    expect(result.overall).toBe("warning");
    expect(result.capabilities.diagnosis.status).toBe("limited");
    expect(result.capabilities.whatIf.status).toBe("ready");
    expect(result.capabilities.dailyReport.status).toBe("limited");
    expect(result.capabilities.liveBid.status).toBe("blocked");
  });

  it("blocks scenario decisions when Ads sales exceed total sales", () => {
    const result = buildAmazonDataQualityGate({
      ...readyInput,
      metricsConsistent: false,
      metricConsistencyMessage: "广告销售额 120.00 高于总销售额 100.00。",
      whatIfBlockers: ["广告销售额高于总销售额，报表窗口或归因口径不一致"]
    });

    expect(result.overall).toBe("blocked");
    expect(result.capabilities.diagnosis.status).toBe("limited");
    expect(result.capabilities.whatIf.status).toBe("blocked");
    expect(result.capabilities.dailyReport.status).toBe("limited");
    expect(result.capabilities.liveBid.status).toBe("blocked");
  });

  it("limits profit simulation and blocks Live bidding when costs are partial", () => {
    const result = buildAmazonDataQualityGate({ ...readyInput, dataCompleteness: "partial" });

    expect(result.overall).toBe("warning");
    expect(result.capabilities.whatIf.status).toBe("limited");
    expect(result.capabilities.liveBid.status).toBe("blocked");
  });

  it("keeps diagnosis available but limited when inventory is missing", () => {
    const result = buildAmazonDataQualityGate({
      ...readyInput,
      snapshotCounts: { ...readyInput.snapshotCounts, inventory: 0 },
      coverage: {
        coverageStatus: "partial",
        decisionReady: false,
        missingRequiredKinds: ["inventory"],
        missingOperationalKinds: ["inventory"]
      },
      allRequiredReal: false,
      provenanceMessage: "库存未采集。"
    });

    expect(result.overall).toBe("blocked");
    expect(result.capabilities.diagnosis.status).toBe("limited");
    expect(result.capabilities.liveBid.status).toBe("blocked");
  });
});
