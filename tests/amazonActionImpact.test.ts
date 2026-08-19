import { describe, expect, it } from "vitest";
import {
  buildAmazonActionImpactReviews,
  buildAmazonBidCooldownGuard
} from "../server/amazonActionImpact";
import { defaultAmazonMonitorConfig } from "../server/amazonMonitor";
import type {
  AmazonAdTargetSnapshot,
  AmazonAutomationAction,
  AmazonSnapshotsResult
} from "../server/types";

const storeId = "impact-store";
const targetId = "impact-target";

function ad(
  date: string,
  currentBid: number,
  overrides: Partial<AmazonAdTargetSnapshot> = {}
): AmazonAdTargetSnapshot {
  return {
    id: `ad-${date}`,
    runId: `run-${date}`,
    storeId,
    marketplace: "Amazon US",
    asin: "B0IMPACT01",
    sku: "SKU-IMPACT-1",
    campaignId: "campaign-impact",
    campaignName: "Impact Campaign",
    adGroupName: "Impact Ad Group",
    targetId,
    targetText: "rattan bar stools",
    matchType: "Exact",
    state: "正在投放",
    suggestedBid: 1.2,
    currentBid,
    impressions: 1_000,
    clicks: 20,
    ctr: 0.02,
    spend: 40,
    cpc: 2,
    orders: 4,
    sales: 100,
    acos: 0.4,
    roas: 2.5,
    date,
    rawJson: JSON.stringify({ _tokenlinkDailyDate: true }),
    source: "manual",
    screenshotPath: null,
    collectedAt: `${date}T20:00:00.000Z`,
    ...overrides
  };
}

function action(overrides: Partial<AmazonAutomationAction> = {}): AmazonAutomationAction {
  return {
    id: "action-impact",
    recommendationId: "recommendation-impact",
    storeId,
    sourceSnapshotId: "ad-2026-07-09",
    executionMode: "live",
    actionType: "bid-adjustment",
    status: "applied",
    originalValue: 1,
    newValue: 0.9,
    rule: "ADS_HIGH_ACOS",
    beforeScreenshot: "before.png",
    afterScreenshot: "after.png",
    resultMessage: "verified",
    operator: "test-operator",
    createdAt: "2026-07-10T20:00:00.000Z",
    appliedAt: "2026-07-10T20:00:00.000Z",
    runId: "run-action",
    verificationJson: "{}",
    ...overrides
  };
}

function snapshots(adTargets: AmazonAdTargetSnapshot[], actions = [action()]): AmazonSnapshotsResult {
  return {
    config: { ...defaultAmazonMonitorConfig, dataLagDays: 0, requireConsecutiveDays: 2 },
    listings: [],
    adTargets,
    inventory: [],
    businessReports: [],
    runs: [],
    actions
  };
}

const config = { ...defaultAmazonMonitorConfig, dataLagDays: 0, requireConsecutiveDays: 2 };
const now = new Date("2026-07-13T20:00:00.000Z");

describe("amazon action impact review", () => {
  it("marks a bid decrease as improved when ACOS falls in equal complete-day windows", () => {
    const result = buildAmazonActionImpactReviews(snapshots([
      ad("2026-07-08", 1),
      ad("2026-07-09", 1),
      ad("2026-07-11", 0.9, { spend: 20, cpc: 1, sales: 100, acos: 0.2, roas: 5 }),
      ad("2026-07-12", 0.9, { spend: 20, cpc: 1, sales: 100, acos: 0.2, roas: 5 })
    ]), config, now);

    expect(result.reviews).toHaveLength(1);
    expect(result.reviews[0]).toMatchObject({
      status: "improved",
      direction: "decrease",
      confidence: "low",
      requiresHumanConfirmation: true,
      autoRollbackAllowed: false
    });
    expect(result.reviews[0].preWindow).toMatchObject({ startDate: "2026-07-08", endDate: "2026-07-09", days: 2, acos: 0.4 });
    expect(result.reviews[0].postWindow).toMatchObject({ startDate: "2026-07-11", endDate: "2026-07-12", days: 2, acos: 0.2 });
    expect(result.reviews[0].deltas.acosPoints).toBe(-0.2);
  });

  it("marks a bid increase as degraded when spend rises without more orders", () => {
    const increased = action({ originalValue: 1, newValue: 1.05, rule: "ADS_LOW_ACOS" });
    const result = buildAmazonActionImpactReviews(snapshots([
      ad("2026-07-08", 1, { spend: 10, cpc: 0.5, orders: 2, sales: 100, acos: 0.1, roas: 10 }),
      ad("2026-07-09", 1, { spend: 10, cpc: 0.5, orders: 2, sales: 100, acos: 0.1, roas: 10 }),
      ad("2026-07-11", 1.05, { spend: 15, cpc: 0.75, orders: 2, sales: 100, acos: 0.15, roas: 6.6667 }),
      ad("2026-07-12", 1.05, { spend: 15, cpc: 0.75, orders: 2, sales: 100, acos: 0.15, roas: 6.6667 })
    ], [increased]), config, now);

    expect(result.reviews[0]).toMatchObject({ status: "degraded", direction: "increase", autoRollbackAllowed: false });
    expect(result.reviews[0].deltas.spendPerDayRate).toBe(0.5);
    expect(result.reviews[0].deltas.ordersPerDayRate).toBe(0);
    expect(result.reviews[0].recommendation).toContain("人工评估回滚");
  });

  it("keeps the review pending until enough consecutive post-action days exist", () => {
    const result = buildAmazonActionImpactReviews(snapshots([
      ad("2026-07-08", 1),
      ad("2026-07-09", 1),
      ad("2026-07-11", 0.9, { spend: 20, sales: 100 })
    ]), config, now);

    expect(result.reviews[0]).toMatchObject({ status: "pending", autoRollbackAllowed: false });
    expect(result.reviews[0].preWindow).toMatchObject({ days: 1, startDate: "2026-07-09", endDate: "2026-07-09" });
    expect(result.reviews[0].postWindow).toMatchObject({ days: 1, startDate: "2026-07-11", endDate: "2026-07-11" });
    expect(result.reviews[0].evidence.join(" ")).toContain("1/2 个连续完整业务日");
  });

  it("marks the review as confounded when the bid changes again inside the comparison window", () => {
    const result = buildAmazonActionImpactReviews(snapshots([
      ad("2026-07-08", 1),
      ad("2026-07-09", 1),
      ad("2026-07-11", 0.9, { spend: 20, sales: 100 }),
      ad("2026-07-12", 0.85, { spend: 18, sales: 100 })
    ]), config, now);

    expect(result.reviews[0]).toMatchObject({ status: "confounded", autoRollbackAllowed: false });
    expect(result.reviews[0].evidence.join(" ")).toContain("出现其他竞价值");
    expect(result.reviews[0].recommendation).toContain("系统不自动回滚");
  });

  it("never grants automatic rollback permission for any review status", () => {
    const result = buildAmazonActionImpactReviews(snapshots([
      ad("2026-07-08", 1),
      ad("2026-07-09", 1),
      ad("2026-07-11", 0.9, { spend: 20, sales: 100 }),
      ad("2026-07-12", 0.9, { spend: 20, sales: 100 })
    ], [
      action(),
      action({ id: "dry-run", status: "dry-run", executionMode: "dry-run" }),
      action({ id: "failed", status: "failed" })
    ]), config, now);

    expect(result.reviews).toHaveLength(1);
    expect(result.reviews.every((item) => item.requiresHumanConfirmation && !item.autoRollbackAllowed)).toBe(true);
    expect(result.automationBoundary).toContain("不自动回滚");
  });

  it("blocks another bid change while the latest action is pending", () => {
    const source = snapshots([
      ad("2026-07-08", 1),
      ad("2026-07-09", 1),
      ad("2026-07-11", 0.9, { spend: 20, sales: 100 })
    ]);
    const guard = buildAmazonBidCooldownGuard(source, source.adTargets[2], config, now);

    expect(guard).toMatchObject({
      blocked: true,
      status: "pending",
      ruleCode: "ADS_ACTION_IMPACT_PENDING"
    });
    expect(guard.message).toContain("等待完整后置窗口");
  });

  it("blocks degraded and confounded targets but clears improved targets", () => {
    const degradedAction = action({ originalValue: 1, newValue: 1.05, rule: "ADS_LOW_ACOS" });
    const degradedSnapshots = snapshots([
      ad("2026-07-08", 1, { spend: 10, orders: 2, sales: 100 }),
      ad("2026-07-09", 1, { spend: 10, orders: 2, sales: 100 }),
      ad("2026-07-11", 1.05, { spend: 15, orders: 2, sales: 100 }),
      ad("2026-07-12", 1.05, { spend: 15, orders: 2, sales: 100 })
    ], [degradedAction]);
    const confoundedSnapshots = snapshots([
      ad("2026-07-08", 1),
      ad("2026-07-09", 1),
      ad("2026-07-11", 0.9, { spend: 20, sales: 100 }),
      ad("2026-07-12", 0.85, { spend: 18, sales: 100 })
    ]);
    const improvedSnapshots = snapshots([
      ad("2026-07-08", 1),
      ad("2026-07-09", 1),
      ad("2026-07-11", 0.9, { spend: 20, sales: 100 }),
      ad("2026-07-12", 0.9, { spend: 20, sales: 100 })
    ]);
    const stableSnapshots = snapshots([
      ad("2026-07-08", 1),
      ad("2026-07-09", 1),
      ad("2026-07-11", 0.9, { spend: 39, sales: 100 }),
      ad("2026-07-12", 0.9, { spend: 39, sales: 100 })
    ]);

    expect(buildAmazonBidCooldownGuard(degradedSnapshots, degradedSnapshots.adTargets[3], config, now)).toMatchObject({
      blocked: true,
      status: "degraded",
      ruleCode: "ADS_ACTION_IMPACT_DEGRADED"
    });
    expect(buildAmazonBidCooldownGuard(confoundedSnapshots, confoundedSnapshots.adTargets[3], config, now)).toMatchObject({
      blocked: true,
      status: "confounded",
      ruleCode: "ADS_ACTION_IMPACT_CONFOUNDED"
    });
    expect(buildAmazonBidCooldownGuard(improvedSnapshots, improvedSnapshots.adTargets[3], config, now)).toMatchObject({
      blocked: false,
      status: "clear",
      ruleCode: null,
      review: { status: "improved" }
    });
    expect(buildAmazonBidCooldownGuard(stableSnapshots, stableSnapshots.adTargets[3], config, now)).toMatchObject({
      blocked: false,
      status: "clear",
      ruleCode: null,
      review: { status: "stable" }
    });
  });

  it("uses the target-level policy when deciding whether the observation window is complete", () => {
    const source = snapshots([
      ad("2026-07-08", 1),
      ad("2026-07-09", 1),
      ad("2026-07-11", 0.9, { spend: 20, sales: 100 }),
      ad("2026-07-12", 0.9, { spend: 20, sales: 100 })
    ]);
    const result = buildAmazonActionImpactReviews(source, config, now, (_storeId, _asin, base) => ({
      ...base,
      requireConsecutiveDays: 3
    }));

    expect(result.reviews[0].status).toBe("pending");
    expect(result.reviews[0].evidence.join(" ")).toContain("2/3 个连续完整业务日");
  });
});
