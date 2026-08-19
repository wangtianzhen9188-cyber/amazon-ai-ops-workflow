import { describe, expect, it } from "vitest";
import {
  analyzeAmazonMonitor,
  applyAmazonRecommendation,
  buildAdOptimizerPrompt,
  buildAmazonSnapshotBatchConsistency,
  buildAmazonCollectionCoverage,
  buildAmazonSnapshotFreshness,
  buildBidGuard,
  buildMonitorPrompt,
  buildAdPrecisionMetrics,
  buildAmazonAsinDiagnostics,
  buildRuleRecommendations,
  buildSearchTermKeywordAssets,
  calculateSafeBidCeiling,
  collectAmazonData,
  defaultAmazonMonitorConfig,
  enforceLocalBidAutomationBoundary,
  evaluateBidAutomation,
  getAmazonStoreContext,
  getAmazonAsinDiagnostics,
  getAmazonMetrics,
  getAmazonMonitorConfig,
  getAmazonKeywordOpportunities,
  importAmazonReviews,
  getAmazonSnapshots,
  listRecommendations,
  normalizeAmazonMonitorConfig,
  normalizeAdOptimizationReport,
  optimizeAmazonAds,
  previewAmazonRecommendation,
  saveAmazonMetricPolicy,
  saveAmazonMonitorConfig,
  saveAmazonSkuCost,
  selectLatestSnapshotBatch,
  setActiveAmazonStore,
  setAmazonStoreArchived
} from "../server/amazonMonitor";
import { classifyAmazonCsv } from "../server/amazonBrowserExecutor";
import { db } from "../server/db";
import { addDays, toDateOnly, toTimeZoneDateOnly } from "../server/dateUtils";
import type { AmazonAdOptimizationItem, AmazonAdTargetSnapshot, AmazonInventorySnapshot, AmazonSnapshotsResult } from "../server/types";

function ad(overrides: Partial<AmazonAdTargetSnapshot> = {}): AmazonAdTargetSnapshot {
  return {
    id: `ad-${overrides.date || "today"}`,
    storeId: "test-store",
    marketplace: "Amazon US",
    asin: "B0TEST1234",
    sku: "SKU-1",
    campaignId: "camp-1",
    campaignName: "Campaign",
    adGroupName: "Ad Group",
    targetId: "kw-rattan",
    targetText: "rattan bar stools",
    matchType: "精准",
    state: "正在投放",
    suggestedBid: 1.5,
    currentBid: 1,
    impressions: 1000,
    clicks: 20,
    ctr: 0.02,
    spend: 25,
    cpc: 1.25,
    orders: 0,
    sales: 0,
    acos: 0,
    roas: 0,
    date: "2026-07-02",
    rawJson: "{}",
    source: "manual",
    screenshotPath: null,
    collectedAt: "2026-07-02T00:00:00.000Z",
    ...overrides
  };
}

async function collectGuardedBidFixture(storeId: string) {
  const latestDate = toTimeZoneDateOnly(new Date(), defaultAmazonMonitorConfig.marketplaceTimeZone);
  return collectAmazonData({
    source: "manual",
    storeId,
    seedHistory: true,
    listings: [{
      asin: "B0TEST1234",
      sku: "SKU-1",
      status: "Active",
      buyBoxStatus: "Won",
      sellableStatus: "Sellable",
      price: 100,
      imageCount: 7,
      aplusStatus: "Active"
    }],
    adTargets: [ad({
      id: `guarded-ad-${storeId}`,
      storeId,
      targetId: `guarded-target-${storeId}`,
      date: latestDate,
      collectedAt: new Date().toISOString(),
      clicks: 20,
      spend: 25,
      orders: 0,
      sales: 0
    })],
    inventory: [{
      asin: "B0TEST1234",
      sku: "SKU-1",
      available: 100,
      dailySales: 2,
      leadTimeDays: 20,
      purchaseCost: 25
    }],
    businessReports: [{
      asin: "B0TEST1234",
      sku: "SKU-1",
      date: latestDate,
      sessions: 100,
      unitsOrdered: 5,
      orderedProductSales: 500
    }]
  });
}

describe("amazon monitor workflow", () => {
  it("upserts keyword assets when the same snapshots are analyzed repeatedly", async () => {
    const storeId = `keyword-idempotent-${Date.now()}`;
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [ad({
        id: `keyword-ad-${storeId}`,
        storeId,
        targetId: `keyword-target-${storeId}`,
        orders: 3,
        sales: 150,
        spend: 15,
        acos: 0.1,
        roas: 10
      })]
    });

    await analyzeAmazonMonitor(storeId, { useProvider: false });
    const firstAssets = getAmazonSnapshots(storeId).keywordAssets || [];
    await analyzeAmazonMonitor(storeId, { useProvider: false });
    const secondAssets = getAmazonSnapshots(storeId).keywordAssets || [];

    expect(firstAssets).toHaveLength(1);
    expect(secondAssets).toHaveLength(1);
    expect(secondAssets[0].id).toBe(firstAssets[0].id);
    expect(secondAssets[0]).toMatchObject({
      storeId,
      asin: "B0TEST1234",
      keyword: "rattan bar stools",
      type: "high-converting"
    });
  });

  it("allows one dry-run per snapshot and exposes only current open recommendations", async () => {
    const previousConfig = getAmazonMonitorConfig();
    const previousStoreId = getAmazonStoreContext().activeStoreId;
    const storeId = `dry-run-one-shot-${Date.now()}`;
    try {
      saveAmazonMonitorConfig({
        ...previousConfig,
        dataLagDays: 0,
        requireConsecutiveDays: 2,
        maxSnapshotAgeHours: 36,
        autoBidEnabled: true,
        executionMode: "dry-run"
      });
      await collectGuardedBidFixture(storeId);
      const firstAnalysis = await analyzeAmazonMonitor(storeId, { useProvider: false });
      const recommendation = firstAnalysis.recommendations.find((item) => item.allowAutoApply && item.sourceSnapshotId);
      expect(recommendation).toBeDefined();

      const action = await applyAmazonRecommendation(String(recommendation?.id), "test-operator");
      expect(action).toMatchObject({
        status: "dry-run",
        storeId,
        sourceSnapshotId: recommendation?.sourceSnapshotId,
        executionMode: "dry-run"
      });
      expect(previewAmazonRecommendation(String(recommendation?.id))).toMatchObject({
        allowed: false,
        message: expect.stringContaining("已经完成 dry-run")
      });

      const secondAnalysis = await analyzeAmazonMonitor(storeId, { useProvider: false });
      expect(secondAnalysis.recommendations.some((item) => item.allowAutoApply && item.sourceSnapshotId === recommendation?.sourceSnapshotId)).toBe(false);
      expect(listRecommendations("open", storeId).every((item) => item.status === "open")).toBe(true);
      expect(listRecommendations(undefined, storeId).some((item) => item.id === recommendation?.id && item.status === "skipped")).toBe(true);
      expect(getAmazonSnapshots(storeId).actions.filter((item) => item.sourceSnapshotId === recommendation?.sourceSnapshotId)).toHaveLength(1);
    } finally {
      saveAmazonMonitorConfig(previousConfig);
      if (previousStoreId) setActiveAmazonStore(previousStoreId);
    }
  });

  it("cools a target across newer snapshots and rechecks an already-persisted recommendation", async () => {
    const previousConfig = getAmazonMonitorConfig();
    const previousStoreId = getAmazonStoreContext().activeStoreId;
    const storeId = `impact-cooldown-${Date.now()}`;
    const targetId = `impact-cooldown-target-${Date.now()}`;
    const latestDate = toTimeZoneDateOnly(new Date(), defaultAmazonMonitorConfig.marketplaceTimeZone);
    const oldRecommendationId = `impact-cooldown-recommendation-${Date.now()}`;
    try {
      saveAmazonMonitorConfig({
        ...previousConfig,
        dataLagDays: 0,
        requireConsecutiveDays: 2,
        maxSnapshotAgeHours: 36,
        autoBidEnabled: true,
        executionMode: "dry-run"
      });
      await collectAmazonData({
        source: "manual",
        storeId,
        seedHistory: true,
        listings: [{ asin: "B0TEST1234", sku: "SKU-1", status: "Active", buyBoxStatus: "Won", sellableStatus: "Sellable", price: 100 }],
        adTargets: [ad({
          id: `impact-cooldown-source-${storeId}`,
          storeId,
          targetId,
          date: latestDate,
          currentBid: 1,
          clicks: 20,
          spend: 25,
          orders: 0,
          sales: 0
        })],
        inventory: [{ asin: "B0TEST1234", sku: "SKU-1", available: 100, dailySales: 2, leadTimeDays: 20, purchaseCost: 25 }],
        businessReports: [{ asin: "B0TEST1234", sku: "SKU-1", date: latestDate, sessions: 100, unitsOrdered: 5, orderedProductSales: 500 }]
      });
      const firstSource = getAmazonSnapshots(storeId).adTargets.find((item) => item.targetId === targetId && item.date === latestDate);
      expect(firstSource).toBeDefined();

      await collectAmazonData({
        source: "manual",
        storeId,
        seedHistory: false,
        listings: [{ asin: "B0TEST1234", sku: "SKU-1", status: "Active", buyBoxStatus: "Won", sellableStatus: "Sellable", price: 100 }],
        adTargets: [ad({
          id: `impact-cooldown-latest-${storeId}`,
          storeId,
          targetId,
          date: latestDate,
          currentBid: 0.9,
          clicks: 20,
          spend: 25,
          orders: 0,
          sales: 0
        })],
        inventory: [{ asin: "B0TEST1234", sku: "SKU-1", available: 100, dailySales: 2, leadTimeDays: 20, purchaseCost: 25 }],
        businessReports: [{ asin: "B0TEST1234", sku: "SKU-1", date: latestDate, sessions: 100, unitsOrdered: 5, orderedProductSales: 500 }]
      });
      setActiveAmazonStore(storeId);
      const latestSource = getAmazonSnapshots(storeId).adTargets
        .filter((item) => item.targetId === targetId && item.date === latestDate)
        .sort((left, right) => right.collectedAt.localeCompare(left.collectedAt))[0];
      expect(latestSource.id).not.toBe(firstSource?.id);

      db.prepare(`
        INSERT INTO recommendations (
          id, store_id, type, priority, asin, sku, target_id, issue, evidence,
          recommended_action, expected_impact, risk_level, allow_auto_apply,
          requires_human_confirmation, original_value, recommended_value,
          rule_code, status, source_snapshot_id, created_at
        ) VALUES (?, ?, 'ads', 'P0', ?, ?, ?, ?, ?, ?, ?, '高', 1, 0, ?, ?, 'ADS_BID_GUARDED', 'open', ?, ?)
      `).run(
        oldRecommendationId,
        storeId,
        latestSource.asin,
        latestSource.sku,
        targetId,
        "高花费无转化",
        "旧建议生成时尚无效果冷却",
        "小步降低竞价",
        "降低浪费",
        latestSource.currentBid,
        Number((latestSource.currentBid * 0.9).toFixed(2)),
        latestSource.id,
        new Date().toISOString()
      );
      expect(previewAmazonRecommendation(oldRecommendationId).allowed).toBe(true);

      const appliedAt = new Date().toISOString();
      db.prepare(`
        INSERT INTO automation_actions (
          id, recommendation_id, store_id, source_snapshot_id, execution_mode,
          action_type, status, original_value, new_value, rule, before_screenshot,
          after_screenshot, result_message, operator, created_at, applied_at,
          run_id, verification_json
        ) VALUES (?, ?, ?, ?, 'live', 'bid-adjustment', 'applied', 1, 0.9,
          'ADS_BID_GUARDED', 'before.png', 'after.png', 'verified', 'test-operator', ?, ?, 'test-run', '{}')
      `).run(
        `impact-cooldown-action-${Date.now()}`,
        `source-recommendation-${Date.now()}`,
        storeId,
        firstSource?.id,
        appliedAt,
        appliedAt
      );

      const cooledRecommendations = buildRuleRecommendations(getAmazonSnapshots(storeId), getAmazonMonitorConfig());
      const cooled = cooledRecommendations.find((item) => item.targetId === targetId && item.sourceSnapshotId === latestSource.id);
      expect(cooled).toMatchObject({
        allowAutoApply: false,
        requiresHumanConfirmation: true,
        ruleCode: "ADS_ACTION_IMPACT_PENDING"
      });
      expect(cooled?.evidence).toContain("上一轮调价仍在观察期");

      const optimization = await optimizeAmazonAds(storeId, { useProvider: false });
      const localBidItem = optimization.bidAdjustments.find((item) => item.targetId === targetId);
      expect(localBidItem).toMatchObject({ autoEligible: false, requiresHumanConfirmation: true });
      expect(localBidItem?.issue).toContain("竞价效果冷却");
      const maliciousAiItem = { ...localBidItem!, autoEligible: true, requiresHumanConfirmation: false };
      expect(enforceLocalBidAutomationBoundary([maliciousAiItem], optimization.bidAdjustments)[0]).toMatchObject({
        autoEligible: false,
        requiresHumanConfirmation: true
      });

      expect(previewAmazonRecommendation(oldRecommendationId)).toMatchObject({
        allowed: false,
        message: expect.stringContaining("等待完整后置窗口")
      });
      expect(await applyAmazonRecommendation(oldRecommendationId, "test-operator")).toMatchObject({
        status: "blocked",
        resultMessage: expect.stringContaining("等待完整后置窗口")
      });
    } finally {
      saveAmazonMonitorConfig(previousConfig);
      if (previousStoreId) setActiveAmazonStore(previousStoreId);
    }
  });

  it("allows a reviewed dry-run to upgrade once to Live for the same snapshot", async () => {
    const previousConfig = getAmazonMonitorConfig();
    const previousStoreId = getAmazonStoreContext().activeStoreId;
    const storeId = `dry-live-upgrade-${Date.now()}`;
    try {
      saveAmazonMonitorConfig({
        ...previousConfig,
        dataLagDays: 0,
        requireConsecutiveDays: 2,
        maxSnapshotAgeHours: 36,
        autoBidEnabled: true,
        executionMode: "dry-run"
      });
      await collectGuardedBidFixture(storeId);
      const dryAnalysis = await analyzeAmazonMonitor(storeId, { useProvider: false });
      const dryRecommendation = dryAnalysis.recommendations.find((item) => item.allowAutoApply && item.sourceSnapshotId);
      expect(dryRecommendation).toBeDefined();
      expect((await applyAmazonRecommendation(String(dryRecommendation?.id), "test-operator")).status).toBe("dry-run");

      saveAmazonMonitorConfig({ ...getAmazonMonitorConfig(), executionMode: "live" });
      const liveAnalysis = await analyzeAmazonMonitor(storeId, { useProvider: false });
      const liveRecommendation = liveAnalysis.recommendations.find((item) => (
        item.allowAutoApply && item.sourceSnapshotId === dryRecommendation?.sourceSnapshotId
      ));

      expect(liveRecommendation).toBeDefined();
      expect(liveRecommendation?.status).toBe("open");
    } finally {
      saveAmazonMonitorConfig(previousConfig);
      if (previousStoreId) setActiveAmazonStore(previousStoreId);
    }
  });

  it.each(["applied", "verification_failed", "blocked", "failed"] as const)(
    "suppresses a repeated bid after a %s terminal action",
    async (terminalStatus) => {
      const previousConfig = getAmazonMonitorConfig();
      const previousStoreId = getAmazonStoreContext().activeStoreId;
      const storeId = `terminal-${terminalStatus}-${Date.now()}`;
      try {
        saveAmazonMonitorConfig({
          ...previousConfig,
          dataLagDays: 0,
          requireConsecutiveDays: 2,
          maxSnapshotAgeHours: 36,
          autoBidEnabled: true,
          executionMode: "live"
        });
        await collectGuardedBidFixture(storeId);
        const analysis = await analyzeAmazonMonitor(storeId, { useProvider: false });
        const recommendation = analysis.recommendations.find((item) => item.allowAutoApply && item.sourceSnapshotId);
        expect(recommendation).toBeDefined();

        const now = new Date().toISOString();
        db.prepare(`
          INSERT INTO automation_actions (
            id, recommendation_id, store_id, source_snapshot_id, execution_mode,
            action_type, status, original_value, new_value, rule,
            before_screenshot, after_screenshot, result_message, operator, created_at,
            applied_at, run_id, verification_json
          ) VALUES (?, ?, ?, ?, 'live', 'bid-adjustment', ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, NULL, NULL)
        `).run(
          `terminal-action-${terminalStatus}-${Date.now()}`,
          recommendation?.id,
          storeId,
          recommendation?.sourceSnapshotId,
          terminalStatus,
          recommendation?.originalValue,
          recommendation?.recommendedValue,
          recommendation?.ruleCode,
          `terminal ${terminalStatus}`,
          "test-operator",
          now,
          now
        );

        const nextAnalysis = await analyzeAmazonMonitor(storeId, { useProvider: false });
        expect(nextAnalysis.recommendations.some((item) => (
          item.allowAutoApply && item.sourceSnapshotId === recommendation?.sourceSnapshotId
        ))).toBe(false);
      } finally {
        saveAmazonMonitorConfig(previousConfig);
        if (previousStoreId) setActiveAmazonStore(previousStoreId);
      }
    }
  );

  it("classifies Campaign, Targeting and Search Term reports without crossing automation boundaries", () => {
    const campaign = "Campaign Name,Targeting Type,Status,Impressions,Clicks,Spend,Top-of-search IS\nCampaign A,Manual,Enabled,100,10,12,20%";
    const targeting = "Date,Campaign Name,Ad Group Name,Targeting,Match Type,Bid,Impressions,Clicks,Spend,7 Day Total Orders (#),7 Day Total Sales\n2026-07-20,Campaign A,Group A,rattan stools,Exact,1.00,100,10,12,1,50";
    const searchTerm = "Start Date,End Date,Campaign Name,Ad Group Name,Targeting,Customer Search Term,Impressions,Clicks,Spend,7 Day Total Orders (#),7 Day Total Sales\n2026-07-14,2026-07-20,Campaign A,Group A,rattan stools,wicker counter stool,100,10,12,1,50";

    expect(classifyAmazonCsv(campaign)).toBe("ads-campaign");
    expect(classifyAmazonCsv(targeting)).toBe("ads-targeting");
    expect(classifyAmazonCsv(searchTerm)).toBe("ads-search-term");
  });

  it("uses Targeting only for bid snapshots and Search Term only for keyword assets", async () => {
    const storeId = `three-report-${Date.now()}`;
    const campaignCsv = "Campaign Name,Targeting Type,Status,Impressions,Clicks,Spend\nCampaign A,Manual,Enabled,1000,40,55";
    const targetingCsv = [
      "Date,Advertised ASIN,Advertised SKU,Campaign ID,Campaign Name,Ad Group Name,Targeting ID,Targeting,Match Type,Status,Bid,Impressions,Clicks,Spend,7 Day Total Orders (#),7 Day Total Sales",
      "2026-07-20,B0TEST1234,SKU-1,camp-1,Campaign A,Group A,target-1,rattan bar stools,Exact,Enabled,0.90,1000,40,55,0,0"
    ].join("\n");
    const searchTermCsv = [
      "Start Date,End Date,Advertised ASIN,Advertised SKU,Campaign Name,Ad Group Name,Targeting,Customer Search Term,Impressions,Clicks,Spend,7 Day Total Orders (#),7 Day Total Sales,ACOS",
      "2026-07-14,2026-07-20,B0TEST1234,SKU-1,Campaign A,Group A,rattan bar stools,cheap wicker chair,500,20,30,0,0,0%"
    ].join("\n");

    const result = await collectAmazonData({
      source: "csv",
      storeId,
      seedHistory: false,
      campaignCsv,
      targetingCsv,
      searchTermCsv
    });

    expect(result.adTargets).toHaveLength(1);
    expect(result.adTargets[0].targetId).toBe("target-1");
    expect(result.adTargets[0].targetText).toBe("rattan bar stools");
    expect(result.adTargets.some((item) => item.targetText === "cheap wicker chair")).toBe(false);
    expect(result.keywordAssets.map((item) => item.type).sort()).toEqual(["negative-candidate", "waste"]);
    expect(result.keywordAssets.every((item) => item.keyword === "cheap wicker chair")).toBe(true);
    expect(result.keywordAssets.find((item) => item.type === "negative-candidate")?.evidence).toContain("必须人工确认");
    expect(result.reportKinds).toEqual(expect.arrayContaining(["ads-campaign", "ads-targeting", "ads-search-term"]));

    const persisted = getAmazonSnapshots(storeId);
    expect(persisted.runs[0].reportKinds).toEqual(expect.arrayContaining(["ads-campaign", "ads-targeting", "ads-search-term"]));
    expect(persisted.runs[0].keywordAssetCount).toBe(2);
    expect(persisted.runs[0].coverageStatus).toBe("partial");
    expect(persisted.runs[0].decisionReady).toBe(false);
    expect(persisted.runs[0].missingRequiredKinds).toEqual(expect.arrayContaining(["listing", "inventory", "business-report"]));
    expect(persisted.keywordAssets?.map((item) => item.keyword)).toEqual(["cheap wicker chair", "cheap wicker chair"]);
    expect(persisted.keywordAssets?.every((item) => item.runId === result.run.id)).toBe(true);
    const keywordOpportunities = getAmazonKeywordOpportunities(storeId);
    expect(result.searchTerms).toHaveLength(1);
    expect(keywordOpportunities).toMatchObject({
      storeId,
      runId: result.run.id,
      source: "csv",
      totalRows: 1,
      analyzedRows: 1,
      excludedRows: 0
    });
    expect(keywordOpportunities.items[0]).toMatchObject({
      searchTerm: "cheap wicker chair",
      kind: "conversion-gap",
      requiresHumanConfirmation: true,
      autoApplyAllowed: false
    });
  });

  it("separates core decision readiness from complete operational report coverage", () => {
    const coreOnly = buildAmazonCollectionCoverage([
      "listing",
      "ads-targeting",
      "inventory",
      "business-report"
    ]);
    const complete = buildAmazonCollectionCoverage([
      "listing",
      "ads-campaign",
      "ads-targeting",
      "ads-search-term",
      "inventory",
      "business-report"
    ]);

    expect(coreOnly).toMatchObject({
      coverageStatus: "partial",
      decisionReady: true,
      missingRequiredKinds: []
    });
    expect(coreOnly.missingOperationalKinds).toEqual(["ads-campaign", "ads-search-term"]);
    expect(complete).toMatchObject({
      coverageStatus: "complete",
      decisionReady: true,
      missingRequiredKinds: [],
      missingOperationalKinds: []
    });
  });

  it("rejects header-only CSV files instead of treating report names as coverage", async () => {
    const storeId = `header-only-${Date.now()}`;

    await expect(collectAmazonData({
      source: "csv",
      storeId,
      seedHistory: false,
      listingCsv: "ASIN,SKU,Title",
      campaignCsv: "Campaign ID,Campaign Name",
      targetingCsv: "Targeting ID,Targeting",
      searchTermCsv: "Customer Search Term,Clicks",
      inventoryCsv: "ASIN,SKU,available",
      businessReportCsv: "ASIN,SKU,Sessions"
    })).rejects.toThrow("没有获得任何");
  });

  it("drops CSV rows whose data cells are all blank", async () => {
    const storeId = `blank-rows-${Date.now()}`;

    await expect(collectAmazonData({
      source: "csv",
      storeId,
      seedHistory: false,
      listingCsv: "ASIN,SKU\n,\n\"\",\"\"",
      targetingCsv: "Targeting ID,Targeting\n,",
      inventoryCsv: "ASIN,SKU,available\n,,",
      businessReportCsv: "ASIN,SKU,Sessions\n,,"
    })).rejects.toThrow("没有获得任何");

    for (const table of ["listing_snapshots", "ad_target_snapshots", "inventory_snapshots", "business_report_snapshots"]) {
      const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE store_id = ?`).get(storeId) as { count: number };
      expect(row.count).toBe(0);
    }
  });

  it("rejects unrecognized CSV columns without creating fallback pseudo snapshots", async () => {
    const storeId = `wrong-columns-${Date.now()}`;
    const invalidCsv = "Unknown A,Unknown B\nvalue-a,value-b";

    await expect(collectAmazonData({
      source: "csv",
      storeId,
      seedHistory: false,
      listingCsv: invalidCsv,
      campaignCsv: invalidCsv,
      targetingCsv: invalidCsv,
      searchTermCsv: invalidCsv,
      inventoryCsv: invalidCsv,
      businessReportCsv: invalidCsv
    })).rejects.toThrow("没有获得任何");

    expect(db.prepare("SELECT COUNT(*) AS count FROM listing_snapshots WHERE store_id = ? AND asin = 'B0UNKNOWN'").get(storeId))
      .toMatchObject({ count: 0 });
    expect(db.prepare("SELECT COUNT(*) AS count FROM ad_target_snapshots WHERE store_id = ? AND target_id LIKE 'target-%'").get(storeId))
      .toMatchObject({ count: 0 });
  });

  it("accepts a recognized zero-value Business Report row", async () => {
    const storeId = `zero-business-${Date.now()}`;
    const result = await collectAmazonData({
      source: "csv",
      storeId,
      seedHistory: false,
      businessReportCsv: [
        "Sessions,Page Views,Units Ordered,Ordered Product Sales",
        "0,0,0,0"
      ].join("\n")
    });

    expect(result.businessReports).toHaveLength(1);
    expect(result.businessReports[0]).toMatchObject({
      asin: "STORE-TOTAL",
      sessions: 0,
      pageViews: 0,
      unitsOrdered: 0,
      orderedProductSales: 0
    });
    expect(result.reportKinds).toEqual(["business-report"]);
    expect(result.run.coverageStatus).toBe("partial");
    expect(result.run.decisionReady).toBe(false);
  });

  it("allows core-ready sample bid rules without Campaign/Search Term but blocks missing core reports", async () => {
    const coreStore = `coverage-core-${Date.now()}`;
    const coreResult = await collectAmazonData({ source: "sample", storeId: coreStore, seedHistory: true });
    const coreSnapshots = getAmazonSnapshots(coreStore);
    const latestCoreAd = coreResult.adTargets.find((item) => item.targetId === "kw-rattan-bar-stools" && item.date === coreResult.businessReports[0].date)!;
    const coreDecision = evaluateBidAutomation(
      latestCoreAd,
      coreSnapshots.adTargets,
      defaultAmazonMonitorConfig,
      null,
      buildBidGuard(coreSnapshots, latestCoreAd, defaultAmazonMonitorConfig)
    );

    expect(coreResult.run.coverageStatus).toBe("partial");
    expect(coreResult.run.decisionReady).toBe(true);
    expect(coreDecision.allowAutoApply).toBe(true);

    const incompleteStore = `coverage-incomplete-${Date.now()}`;
    const completeDate = addDays(toTimeZoneDateOnly(new Date(), defaultAmazonMonitorConfig.marketplaceTimeZone), -defaultAmazonMonitorConfig.dataLagDays);
    const incompleteResult = await collectAmazonData({
      source: "manual",
      storeId: incompleteStore,
      seedHistory: true,
      adTargets: [{
        asin: "B0COVERAGE",
        sku: "SKU-COVERAGE",
        targetId: "target-coverage",
        targetText: "coverage keyword",
        state: "正在投放",
        currentBid: 1,
        impressions: 1000,
        clicks: 20,
        spend: 25,
        orders: 0,
        sales: 0,
        date: completeDate
      }]
    });
    const incompleteSnapshots = getAmazonSnapshots(incompleteStore);
    const latestIncompleteAd = incompleteResult.adTargets.find((item) => item.date === completeDate)!;
    const incompleteDecision = evaluateBidAutomation(
      latestIncompleteAd,
      incompleteSnapshots.adTargets,
      defaultAmazonMonitorConfig,
      null,
      buildBidGuard(incompleteSnapshots, latestIncompleteAd, defaultAmazonMonitorConfig)
    );

    expect(incompleteResult.run.decisionReady).toBe(false);
    expect(incompleteDecision.allowAutoApply).toBe(false);
    expect(incompleteDecision.ruleCode).toBe("ADS_COLLECTION_INCOMPLETE");
  });

  it("maps Search Term outcomes to high-converting and listing-core assets", () => {
    const assets = buildSearchTermKeywordAssets([
      "Advertised ASIN,Customer Search Term,Clicks,Spend,7 Day Total Orders (#),7 Day Total Sales,ACOS",
      "B0TEST1234,winning term,20,10,3,100,10%",
      "B0TEST1234,needs listing review,20,45,1,100,45%",
      "B0TEST1234,atomic values win,20,40,2,100,10%",
      "B0TEST1234,low acos but low conversion,100,5,2,100,5%"
    ].join("\n"), { ...defaultAmazonMonitorConfig, targetAcos: 0.3 });

    expect(assets.find((item) => item.keyword === "winning term")?.type).toBe("high-converting");
    expect(assets.find((item) => item.keyword === "needs listing review")?.type).toBe("listing-core");
    expect(assets.find((item) => item.keyword === "atomic values win")?.type).toBe("listing-core");
    expect(assets.find((item) => item.keyword === "low acos but low conversion")?.type).toBe("listing-core");
  });

  it("blocks automatic bids when a Targeting report has only an aggregate Start/End Date window", async () => {
    const result = await collectAmazonData({
      source: "csv",
      storeId: `range-report-${Date.now()}`,
      seedHistory: false,
      targetingCsv: [
        "Start Date,End Date,Advertised ASIN,Advertised SKU,Campaign Name,Ad Group Name,Targeting,Status,Bid,Impressions,Clicks,Spend,7 Day Total Orders (#),7 Day Total Sales",
        "2026-07-14,2026-07-20,B0TEST1234,SKU-1,Campaign A,Group A,rattan stools,Enabled,1.00,1000,20,30,0,0"
      ].join("\n")
    });
    const current = result.adTargets[0];
    const decision = evaluateBidAutomation(current, [current], { ...defaultAmazonMonitorConfig, dataLagDays: 0 });

    expect(decision.allowAutoApply).toBe(false);
    expect(decision.ruleCode).toBe("ADS_DAILY_GRAIN_REQUIRED");
    expect(decision.recommendedAction).toContain("区间汇总");
  });

  it("keeps undated Business Reports for audit but excludes them from precise time-window metrics", async () => {
    const undatedStore = `undated-business-${Date.now()}`;
    const today = toDateOnly(new Date());
    const undated = await collectAmazonData({
      source: "csv",
      storeId: undatedStore,
      seedHistory: false,
      businessReportCsv: [
        "ASIN,SKU,Sessions,Units Ordered,Ordered Product Sales",
        "B0UNDATED1,SKU-UNDATED,100,5,500"
      ].join("\n")
    });

    const undatedMetrics = getAmazonMetrics(undatedStore, 7, new Date(), today);

    expect(undated.businessReports).toHaveLength(1);
    expect(undated.reportKinds).toContain("business-report");
    expect(undatedMetrics.totalSales).toBe(0);
    expect(undatedMetrics.listingConversionRate).toBeNull();
    expect(undatedMetrics.missingData.join(" ")).toContain("明确的单日 Date");

    const datedStore = `dated-business-${Date.now()}`;
    await collectAmazonData({
      source: "csv",
      storeId: datedStore,
      seedHistory: false,
      businessReportCsv: [
        "Date,ASIN,SKU,Sessions,Units Ordered,Ordered Product Sales",
        `${today},B0DATED001,SKU-DATED,100,5,500`
      ].join("\n")
    });
    expect(getAmazonMetrics(datedStore, 7, new Date(), today).totalSales).toBe(500);
  });

  it("blocks automatic bid increases when Business Reports lack explicit daily grain", async () => {
    const storeId = `business-grain-${Date.now()}`;
    const now = new Date();
    const config = { ...defaultAmazonMonitorConfig, dataLagDays: 0 };
    const date = toTimeZoneDateOnly(now, config.marketplaceTimeZone);
    saveAmazonSkuCost({ storeId, asin: "B0GRAIN001", sku: "SKU-GRAIN", landedUnitCost: 25, amazonFeePerUnit: 10, otherCostPerUnit: 0 });
    const result = await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: true,
      listings: [{ asin: "B0GRAIN001", sku: "SKU-GRAIN", status: "Active", buyBoxStatus: "Won", sellableStatus: "Sellable", price: 100 }],
      adTargets: [ad({
        id: `grain-ad-${storeId}`,
        storeId,
        asin: "B0GRAIN001",
        sku: "SKU-GRAIN",
        targetId: "grain-target",
        date,
        clicks: 20,
        orders: 4,
        spend: 10,
        sales: 100,
        acos: 0.1,
        roas: 10
      })],
      inventory: [{ asin: "B0GRAIN001", sku: "SKU-GRAIN", available: 100, dailySales: 2, leadTimeDays: 20, purchaseCost: 25 }],
      businessReports: [{ asin: "B0GRAIN001", sku: "SKU-GRAIN", sessions: 100, unitsOrdered: 5, orderedProductSales: 500, amazonFees: 50 }]
    });
    const snapshots = getAmazonSnapshots(storeId);
    const current = result.adTargets.find((item) => item.date === date)!;
    const guard = buildBidGuard(snapshots, current, config, now);
    const decision = evaluateBidAutomation(current, snapshots.adTargets, config, 100, guard, now);

    expect(guard.businessReportDailyGrain).toBe(false);
    expect(decision.allowAutoApply).toBe(false);
    expect(decision.ruleCode).toBe("ADS_OPERATION_GUARD");
    expect(decision.recommendedAction).toContain("Business Reports");
  });

  it("normalizes conservative monitor config boundaries", () => {
    const config = normalizeAmazonMonitorConfig({
      targetAcos: 9,
      maxBidChangePercent: 0.8,
      requireConsecutiveDays: 1,
      maxSnapshotAgeHours: 999,
      executionMode: "live"
    });

    expect(config.targetAcos).toBe(5);
    expect(config.maxBidChangePercent).toBe(0.1);
    expect(config.requireConsecutiveDays).toBe(2);
    expect(config.maxSnapshotAgeHours).toBe(168);
    expect(normalizeAmazonMonitorConfig({ maxSnapshotAgeHours: 0 }).maxSnapshotAgeHours).toBe(1);
    expect(config.executionMode).toBe("live");
  });

  it("blocks bid increases and decreases when the ad snapshot is stale", () => {
    const now = new Date("2026-07-24T12:00:00.000Z");
    const config = { ...defaultAmazonMonitorConfig, dataLagDays: 0, maxSnapshotAgeHours: 36 };
    const latestDate = toTimeZoneDateOnly(now, config.marketplaceTimeZone);
    const decrease = ad({ date: latestDate, collectedAt: "2026-07-22T00:00:00.000Z" });
    const decreasePrevious = ad({ ...decrease, id: "stale-down-previous", date: addDays(latestDate, -1) });
    const increase = ad({
      id: "stale-up-current",
      date: latestDate,
      collectedAt: "2026-07-22T00:00:00.000Z",
      clicks: 20,
      orders: 4,
      spend: 10,
      sales: 100,
      acos: 0.1,
      roas: 10
    });
    const increasePrevious = ad({ ...increase, id: "stale-up-previous", date: addDays(latestDate, -1) });

    const downDecision = evaluateBidAutomation(decrease, [decrease, decreasePrevious], config, 0, { adSnapshotFresh: false, supportingSnapshotsFresh: true, freshnessMessage: "广告快照超过 36 小时有效期" }, now);
    const upDecision = evaluateBidAutomation(increase, [increase, increasePrevious], config, 40, { adSnapshotFresh: false, supportingSnapshotsFresh: true, freshnessMessage: "广告快照超过 36 小时有效期" }, now);

    expect(downDecision.allowAutoApply).toBe(false);
    expect(downDecision.ruleCode).toBe("ADS_STALE_DATA");
    expect(upDecision.allowAutoApply).toBe(false);
    expect(upDecision.ruleCode).toBe("ADS_STALE_DATA");
  });

  it("allows a guarded decrease but blocks an increase when supporting snapshots are stale", () => {
    const now = new Date("2026-07-24T12:00:00.000Z");
    const config = { ...defaultAmazonMonitorConfig, dataLagDays: 0, maxSnapshotAgeHours: 36 };
    const latestDate = toTimeZoneDateOnly(now, config.marketplaceTimeZone);
    const decrease = ad({ date: latestDate, collectedAt: now.toISOString() });
    const decreasePrevious = ad({ ...decrease, id: "support-down-previous", date: addDays(latestDate, -1) });
    const increase = ad({
      id: "support-up-current",
      date: latestDate,
      collectedAt: now.toISOString(),
      clicks: 20,
      orders: 4,
      spend: 10,
      sales: 100,
      acos: 0.1,
      roas: 10
    });
    const increasePrevious = ad({ ...increase, id: "support-up-previous", date: addDays(latestDate, -1) });
    const guard = { adSnapshotFresh: true, supportingSnapshotsFresh: false, freshnessMessage: "库存快照超过 36 小时有效期", listingActive: true, buyBoxWon: true, inventorySafe: true, costComplete: true };

    expect(evaluateBidAutomation(decrease, [decrease, decreasePrevious], config, 0, guard, now).allowAutoApply).toBe(true);
    const upDecision = evaluateBidAutomation(increase, [increase, increasePrevious], config, 40, guard, now);
    expect(upDecision.allowAutoApply).toBe(false);
    expect(upDecision.ruleCode).toBe("ADS_STALE_DATA");
  });

  it("requires traceable ad data and same-run supporting snapshots for automatic bids", () => {
    const now = new Date("2026-07-24T12:00:00.000Z");
    const config = { ...defaultAmazonMonitorConfig, dataLagDays: 0 };
    const latestDate = toTimeZoneDateOnly(now, config.marketplaceTimeZone);
    const decrease = ad({ date: latestDate, collectedAt: now.toISOString(), runId: "run-ads" });
    const decreasePrevious = ad({ ...decrease, id: "batch-down-previous", date: addDays(latestDate, -1) });
    const increase = ad({
      id: "batch-up-current",
      runId: "run-ads",
      date: latestDate,
      collectedAt: now.toISOString(),
      clicks: 20,
      orders: 4,
      spend: 10,
      sales: 100,
      acos: 0.1,
      roas: 10
    });
    const increasePrevious = ad({ ...increase, id: "batch-up-previous", date: addDays(latestDate, -1) });
    const mismatchedGuard = {
      adSnapshotFresh: true,
      adSnapshotTraceable: true,
      supportingSnapshotsFresh: true,
      supportingSnapshotsSameRun: false,
      batchMessage: "库存与广告不属于同一次采集",
      listingActive: true,
      buyBoxWon: true,
      inventorySafe: true,
      costComplete: true
    };

    expect(evaluateBidAutomation(decrease, [decrease, decreasePrevious], config, 0, mismatchedGuard, now).allowAutoApply).toBe(true);
    const increaseDecision = evaluateBidAutomation(increase, [increase, increasePrevious], config, 40, mismatchedGuard, now);
    expect(increaseDecision.allowAutoApply).toBe(false);
    expect(increaseDecision.ruleCode).toBe("ADS_BATCH_MISMATCH");

    const untraceableDecision = evaluateBidAutomation(decrease, [decrease, decreasePrevious], config, 0, {
      ...mismatchedGuard,
      adSnapshotTraceable: false,
      supportingSnapshotsSameRun: true,
      batchMessage: "广告快照属于旧数据，缺少采集批次标识"
    }, now);
    expect(untraceableDecision.allowAutoApply).toBe(false);
    expect(untraceableDecision.ruleCode).toBe("ADS_BATCH_MISMATCH");
  });

  it("creates a human-only action when the latest store snapshots are stale", () => {
    const now = new Date("2026-07-24T12:00:00.000Z");
    const config = { ...defaultAmazonMonitorConfig, maxSnapshotAgeHours: 36 };
    const staleAd = ad({ collectedAt: "2026-07-22T00:00:00.000Z" });
    const snapshots: AmazonSnapshotsResult = {
      config,
      listings: [],
      adTargets: [staleAd],
      inventory: [],
      businessReports: [],
      runs: [],
      actions: []
    };

    const freshness = buildAmazonSnapshotFreshness(snapshots, config, now);
    const recommendation = buildRuleRecommendations(snapshots, config, now).find((item) => item.ruleCode === "SNAPSHOT_STALE");

    expect(freshness.adsFresh).toBe(false);
    expect(freshness.staleKinds).toContain("广告");
    expect(recommendation).toMatchObject({ allowAutoApply: false, requiresHumanConfirmation: true, priority: "P0" });
    expect(recommendation?.recommendedAction).toContain("重新连接紫鸟");
  });

  it("rechecks snapshot freshness immediately before executing a persisted recommendation", async () => {
    const previousConfig = getAmazonMonitorConfig();
    const previousStoreId = getAmazonStoreContext().activeStoreId;
    const storeId = `stale-preview-${Date.now()}`;
    const now = new Date();
    const latestDate = toTimeZoneDateOnly(now, defaultAmazonMonitorConfig.marketplaceTimeZone);
    try {
      saveAmazonMonitorConfig({
        ...previousConfig,
        dataLagDays: 0,
        requireConsecutiveDays: 2,
        autoBidEnabled: true,
        maxSnapshotAgeHours: 36,
        executionMode: "dry-run"
      });
      await collectAmazonData({
        source: "manual",
        storeId,
        seedHistory: true,
        listings: [{ asin: "B0TEST1234", sku: "SKU-1", status: "Active", buyBoxStatus: "Won", sellableStatus: "Sellable", price: 100 }],
        adTargets: [ad({
          id: `preview-ad-${storeId}`,
          storeId,
          targetId: `preview-target-${storeId}`,
          date: latestDate,
          clicks: 20,
          spend: 25,
          orders: 0,
          sales: 0
        })],
        inventory: [{ asin: "B0TEST1234", sku: "SKU-1", available: 100, dailySales: 2, leadTimeDays: 20, purchaseCost: 25 }],
        businessReports: [{ asin: "B0TEST1234", sku: "SKU-1", date: latestDate, sessions: 100, unitsOrdered: 5, orderedProductSales: 500 }]
      });
      const analysis = await analyzeAmazonMonitor(storeId, { useProvider: false });
      const recommendation = analysis.recommendations.find((item) => item.allowAutoApply && item.sourceSnapshotId);
      expect(recommendation).toBeDefined();

      db.prepare("UPDATE ad_target_snapshots SET collected_at = ? WHERE id = ?")
        .run("2000-01-01T00:00:00.000Z", recommendation?.sourceSnapshotId);
      const preview = previewAmazonRecommendation(String(recommendation?.id));

      expect(preview.allowed).toBe(false);
      expect(preview.message).toContain("广告快照超过");

      db.prepare("UPDATE ad_target_snapshots SET collected_at = ?, run_id = NULL WHERE id = ?")
        .run(new Date().toISOString(), recommendation?.sourceSnapshotId);
      const untraceablePreview = previewAmazonRecommendation(String(recommendation?.id));
      expect(untraceablePreview.allowed).toBe(false);
      expect(untraceablePreview.message).toContain("缺少采集批次标识");
    } finally {
      saveAmazonMonitorConfig(previousConfig);
      if (previousStoreId) setActiveAmazonStore(previousStoreId);
    }
  });

  it("invalidates a persisted bid recommendation after a newer collection batch", async () => {
    const previousConfig = getAmazonMonitorConfig();
    const previousStoreId = getAmazonStoreContext().activeStoreId;
    const storeId = `stale-batch-preview-${Date.now()}`;
    const latestDate = toTimeZoneDateOnly(new Date(), defaultAmazonMonitorConfig.marketplaceTimeZone);
    const targetId = `stale-batch-target-${Date.now()}`;
    try {
      saveAmazonMonitorConfig({
        ...previousConfig,
        dataLagDays: 0,
        requireConsecutiveDays: 2,
        autoBidEnabled: true,
        maxSnapshotAgeHours: 36,
        executionMode: "dry-run"
      });
      await collectAmazonData({
        source: "manual",
        storeId,
        seedHistory: true,
        listings: [{ asin: "B0TEST1234", sku: "SKU-1", status: "Active", buyBoxStatus: "Won", sellableStatus: "Sellable", price: 100 }],
        adTargets: [ad({
          id: `stale-batch-source-${storeId}`,
          storeId,
          targetId,
          date: latestDate,
          clicks: 20,
          spend: 25,
          orders: 0,
          sales: 0
        })],
        inventory: [{ asin: "B0TEST1234", sku: "SKU-1", available: 100, dailySales: 2, leadTimeDays: 20, purchaseCost: 25 }],
        businessReports: [{ asin: "B0TEST1234", sku: "SKU-1", date: latestDate, sessions: 100, unitsOrdered: 5, orderedProductSales: 500 }]
      });
      const analysis = await analyzeAmazonMonitor(storeId, { useProvider: false });
      const recommendation = analysis.recommendations.find((item) => item.allowAutoApply && item.sourceSnapshotId);
      expect(recommendation).toBeDefined();
      expect(previewAmazonRecommendation(String(recommendation?.id)).allowed).toBe(true);

      await collectAmazonData({
        source: "manual",
        storeId,
        seedHistory: false,
        adTargets: [ad({
          id: `stale-batch-latest-${storeId}`,
          storeId,
          targetId,
          date: latestDate,
          currentBid: Number(recommendation?.originalValue),
          clicks: 20,
          spend: 10,
          orders: 4,
          sales: 100,
          acos: 0.1,
          roas: 10
        })]
      });

      const preview = previewAmazonRecommendation(String(recommendation?.id));
      expect(preview.allowed).toBe(false);
      expect(preview.message).toContain("更新的采集批次");
      expect(preview.message).toContain("重新运行分析");
    } finally {
      saveAmazonMonitorConfig(previousConfig);
      if (previousStoreId) setActiveAmazonStore(previousStoreId);
    }
  });

  it("parses Amazon Ads CSV fallback columns", async () => {
    const result = await collectAmazonData({
      source: "csv",
      storeId: "test-csv-store",
      seedHistory: false,
      adCsv: [
        "ASIN,SKU,关键词,投放匹配,投放状态,建议竞价,关键词竞价,展示量,点击量,点击率,总成本,CPC,购买量,销售额,ACOS,ROAS",
        "B0TEST1234,SKU-1,rattan bar stools,精准,正在投放,1.50,0.90,1000,40,4.00%,$55.00,$1.38,0,$0,0%,0"
      ].join("\n"),
      inventoryCsv: [
        "ASIN,SKU,可售库存,预留,在途,日均销量,补货周期,采购成本",
        "B0TEST1234,SKU-1,80,5,50,5,35,45"
      ].join("\n")
    });

    expect(result.adTargets).toHaveLength(1);
    expect(result.adTargets[0].targetText).toBe("rattan bar stools");
    expect(result.adTargets[0].asin).toBe("B0TEST1234");
    expect(result.adTargets[0].currentBid).toBe(0.9);
    expect(result.adTargets[0].spend).toBe(55);
    expect(result.inventory).toHaveLength(1);
    expect(result.inventory[0].purchaseCost).toBe(45);
  });

  it("parses official Amazon listing, FBA inventory and Business Report TSV fields", async () => {
    const storeId = `official-report-${Date.now()}`;
    const result = await collectAmazonData({
      source: "csv",
      storeId,
      seedHistory: false,
      listingCsv: [
        "item-name\titem-description\tseller-sku\tprice\tasin1\tstatus",
        "Rattan Bar Stool\tCounter-height woven chair\tSKU-RATTAN-1\t129.99\tB0RATTAN01\tActive"
      ].join("\n"),
      inventoryCsv: [
        "seller-sku\tasin\tafn-fulfillable-quantity\tafn-reserved-quantity\tafn-inbound-working-quantity\tafn-inbound-shipped-quantity\tafn-inbound-receiving-quantity",
        "SKU-RATTAN-1\tB0RATTAN01\t80\t5\t10\t20\t4"
      ].join("\n"),
      businessReportCsv: [
        "Date\t(Child) ASIN\tSKU\tSessions - Total\tPage Views - Total\tUnits Ordered\tOrdered Product Sales",
        "2026-07-20\tB0RATTAN01\tSKU-RATTAN-1\t100\t130\t8\t1039.92"
      ].join("\n")
    });

    expect(result.listings[0]).toMatchObject({
      asin: "B0RATTAN01",
      sku: "SKU-RATTAN-1",
      title: "Rattan Bar Stool",
      description: "Counter-height woven chair",
      price: 129.99,
      status: "Active"
    });
    expect(result.inventory[0]).toMatchObject({
      asin: "B0RATTAN01",
      sku: "SKU-RATTAN-1",
      available: 80,
      reserved: 5,
      inbound: 34
    });
    expect(result.businessReports[0]).toMatchObject({
      asin: "B0RATTAN01",
      sku: "SKU-RATTAN-1",
      date: "2026-07-20",
      sessions: 100,
      pageViews: 130,
      unitsOrdered: 8,
      orderedProductSales: 1039.92
    });
  });

  it("requires two consecutive days before auto bid adjustment", () => {
    const config = { ...defaultAmazonMonitorConfig, dataLagDays: 0 };
    const latestCompleteDate = toTimeZoneDateOnly(new Date(), config.marketplaceTimeZone);
    const today = ad({ date: latestCompleteDate, collectedAt: `${latestCompleteDate}T20:00:00.000Z` });
    const yesterdayDate = addDays(latestCompleteDate, -1);
    const yesterday = ad({ id: "ad-yesterday", date: yesterdayDate, collectedAt: `${yesterdayDate}T20:00:00.000Z` });

    const noHistory = evaluateBidAutomation(today, [today], config);
    expect(noHistory.allowAutoApply).toBe(false);
    expect(noHistory.ruleCode).toBe("ADS_HISTORY_REQUIRED");

    const withHistory = evaluateBidAutomation(today, [today, yesterday], config);
    expect(withHistory.allowAutoApply).toBe(true);
    expect(withHistory.recommendedBid).toBe(0.9);
    expect(withHistory.issue).toBe("高花费无转化");
  });

  it("aggregates 7/14 day complete windows and excludes attribution-lag dates", async () => {
    const storeId = `window-store-${Date.now()}`;
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [
        ad({ id: "window-current", targetId: "window-target", date: "2026-07-13", sales: 80, spend: 8, orders: 2 }),
        ad({ id: "window-older", targetId: "window-target", date: "2026-07-06", sales: 160, spend: 16, orders: 4 }),
        ad({ id: "window-lagged", targetId: "window-target", date: "2026-07-14", sales: 999, spend: 999, orders: 9 })
      ],
      businessReports: [
        { asin: "B0TEST1234", sku: "SKU-1", date: "2026-07-13", sessions: 50, unitsOrdered: 2, orderedProductSales: 100 },
        { asin: "B0TEST1234", sku: "SKU-1", date: "2026-07-06", sessions: 100, unitsOrdered: 4, orderedProductSales: 200 },
        { asin: "B0TEST1234", sku: "SKU-1", date: "2026-07-14", sessions: 999, unitsOrdered: 9, orderedProductSales: 999 }
      ]
    });
    const now = new Date("2026-07-15T20:00:00.000Z");

    const sevenDays = getAmazonMetrics(storeId, 7, now);
    const fourteenDays = getAmazonMetrics(storeId, 14, now);

    expect(sevenDays.windowStartDate).toBe("2026-07-07");
    expect(sevenDays.windowEndDate).toBe("2026-07-13");
    expect(sevenDays.totalSales).toBe(100);
    expect(sevenDays.adSales).toBe(80);
    expect(fourteenDays.totalSales).toBe(300);
    expect(fourteenDays.adSales).toBe(240);
    expect(fourteenDays.totalSales).not.toBe(1299);

    const emptyWindow = getAmazonMetrics(storeId, 7, new Date("2026-08-15T20:00:00.000Z"));
    expect(emptyWindow.dataCompleteness).toBe("missing");
    expect(emptyWindow.thresholdViolations.some((item) => item.includes("CTR"))).toBe(false);
  });

  it("places sample snapshots on the latest attributable complete day", async () => {
    const storeId = `sample-window-${Date.now()}`;
    const result = await collectAmazonData({ source: "sample", storeId, seedHistory: true });
    const expectedEndDate = addDays(toTimeZoneDateOnly(new Date(), defaultAmazonMonitorConfig.marketplaceTimeZone), -defaultAmazonMonitorConfig.dataLagDays);
    const dates = [...new Set(result.adTargets.map((item) => item.date))].sort();
    const currentSnapshots = getAmazonSnapshots(storeId);

    expect(dates).toEqual([addDays(expectedEndDate, -1), expectedEndDate]);
    expect(result.businessReports[0].date).toBe(expectedEndDate);
    expect([
      ...result.listings,
      ...result.adTargets,
      ...result.inventory,
      ...result.businessReports
    ].every((item) => item.runId === result.run.id)).toBe(true);
    expect(buildAmazonSnapshotBatchConsistency(currentSnapshots, storeId)).toMatchObject({
      allRequiredCoherent: true,
      runId: result.run.id
    });

    const currentAd = currentSnapshots.adTargets.find((item) => item.date === expectedEndDate);
    expect(currentAd).toBeDefined();
    expect(buildBidGuard(currentSnapshots, currentAd!, currentSnapshots.config).supportingSnapshotsSameRun).toBe(true);
    const mismatchedSnapshots = {
      ...currentSnapshots,
      inventory: currentSnapshots.inventory.map((item) => ({ ...item, runId: "different-run" }))
    };
    expect(buildAmazonSnapshotBatchConsistency(mismatchedSnapshots, storeId).allRequiredCoherent).toBe(false);
    expect(buildBidGuard(mismatchedSnapshots, currentAd!, currentSnapshots.config).supportingSnapshotsSameRun).toBe(false);
    expect(buildRuleRecommendations(mismatchedSnapshots, currentSnapshots.config).some((item) => item.ruleCode === "SNAPSHOT_BATCH_MISMATCH")).toBe(true);
  });

  it("marks ACOS as unavailable and raises an explicit violation when ad spend has zero ad sales", async () => {
    const storeId = `zero-ad-sales-${Date.now()}`;
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [ad({ storeId, targetId: "zero-sales", date: "2026-07-20", spend: 30, sales: 0, orders: 0 })],
      businessReports: [{ asin: "B0TEST1234", sku: "SKU-1", date: "2026-07-20", sessions: 50, unitsOrdered: 2, orderedProductSales: 200 }]
    });

    const metrics = getAmazonMetrics(storeId, 7, new Date("2026-07-22T20:00:00.000Z"));
    expect(metrics.acos).toBeNull();
    expect(metrics.thresholdViolations.join(" ")).toContain("广告销售额为 0");
    expect(metrics.thresholdViolations.join(" ")).toContain("ACOS 不可计算");
  });

  it("builds exact ASIN conversion and profit diagnostics from aligned windows", () => {
    const storeId = `asin-diagnostic-${Date.now()}`;
    const config = { ...defaultAmazonMonitorConfig, dataLagDays: 0 };
    const date = "2026-07-11";
    saveAmazonSkuCost({ storeId, asin: "B0DIAG1234", sku: "SKU-DIAG", landedUnitCost: 30, amazonFeePerUnit: 10, otherCostPerUnit: 0 });
    const target = ad({
      id: "asin-diagnostic-ad",
      storeId,
      asin: "B0DIAG1234",
      sku: "SKU-DIAG",
      targetId: "asin-diagnostic-target",
      date,
      impressions: 1000,
      clicks: 20,
      spend: 50,
      orders: 1,
      sales: 100,
      acos: 0.5,
      roas: 2
    });
    const snapshots: AmazonSnapshotsResult = {
      config,
      listings: [{
        id: "asin-diagnostic-listing",
        storeId,
        marketplace: "Amazon US",
        asin: "B0DIAG1234",
        sku: "SKU-DIAG",
        title: "Diagnostic product",
        bullets: "Feature one",
        description: "Description",
        aplusStatus: "未启用",
        imageCount: 5,
        price: 100,
        status: "Active",
        buyBoxStatus: "Won",
        sellableStatus: "Sellable",
        rawJson: "{}",
        source: "manual",
        screenshotPath: null,
        collectedAt: `${date}T20:00:00.000Z`
      }],
      adTargets: [target],
      inventory: [{
        id: "asin-diagnostic-inventory",
        storeId,
        marketplace: "Amazon US",
        asin: "B0DIAG1234",
        sku: "SKU-DIAG",
        available: 100,
        reserved: 0,
        inbound: 50,
        dailySales: 2,
        leadTimeDays: 20,
        purchaseCost: 30,
        coverageDays: 50,
        estimatedStockoutDate: "2026-08-30",
        cashTied: 4500,
        riskLevel: "P2",
        rawJson: "{}",
        source: "manual",
        screenshotPath: null,
        collectedAt: `${date}T20:00:00.000Z`
      }],
      businessReports: [{
        id: "asin-diagnostic-business",
        storeId,
        marketplace: "Amazon US",
        asin: "B0DIAG1234",
        sku: "SKU-DIAG",
        date,
        sessions: 100,
        pageViews: 120,
        buyBoxPercent: 1,
        unitsOrdered: 4,
        unitSessionPercent: 0.04,
        orderedProductSales: 400,
        totalOrderItems: 4,
        amazonFees: 40,
        otherCosts: 0,
        rawJson: "{}",
        source: "manual",
        collectedAt: `${date}T20:00:00.000Z`
      }],
      runs: [],
      actions: []
    };

    const result = buildAmazonAsinDiagnostics(snapshots, 7, new Date("2026-07-11T20:00:00.000Z"));
    const diagnostic = result.diagnostics[0];

    expect(result.diagnostics).toHaveLength(1);
    expect(diagnostic.listingConversionRate).toBe(0.04);
    expect(diagnostic.adConversionRate).toBe(0.05);
    expect(diagnostic.ctr).toBe(0.02);
    expect(diagnostic.acos).toBe(0.5);
    expect(diagnostic.tacos).toBe(0.125);
    expect(diagnostic.productCostRate).toBe(0.3);
    expect(diagnostic.totalCostRate).toBe(0.525);
    expect(diagnostic.estimatedProfitRate).toBe(0.475);
    expect(diagnostic.dataCompleteness).toBe("complete");
    expect(diagnostic.status).toBe("warning");
    expect(diagnostic.signals.map((item) => item.code)).toEqual(expect.arrayContaining([
      "LISTING_CVR_BELOW_TARGET",
      "ASIN_AD_CVR_BELOW_TARGET",
      "ASIN_ACOS_ABOVE_TARGET",
      "ASIN_CREATIVE_GAP"
    ]));
    expect(diagnostic.signals.every((item) => item.requiresHumanConfirmation)).toBe(true);
  });

  it("blocks ASIN profit decisions when Ads sales exceed Business Reports sales", () => {
    const storeId = `asin-window-mismatch-${Date.now()}`;
    const config = { ...defaultAmazonMonitorConfig, dataLagDays: 0 };
    const date = "2026-07-11";
    const snapshots: AmazonSnapshotsResult = {
      config,
      listings: [],
      adTargets: [ad({
        id: "asin-mismatch-ad",
        storeId,
        asin: "B0MISMATCH",
        sku: "SKU-MISMATCH",
        targetId: "asin-mismatch-target",
        date,
        impressions: 500,
        clicks: 20,
        spend: 50,
        orders: 3,
        sales: 300,
        acos: 1 / 6,
        roas: 6
      })],
      inventory: [],
      businessReports: [{
        id: "asin-mismatch-business",
        storeId,
        marketplace: "Amazon US",
        asin: "B0MISMATCH",
        sku: "SKU-MISMATCH",
        date,
        sessions: 50,
        pageViews: 60,
        buyBoxPercent: 1,
        unitsOrdered: 2,
        unitSessionPercent: 0.04,
        orderedProductSales: 200,
        totalOrderItems: 2,
        amazonFees: 20,
        otherCosts: 0,
        rawJson: "{}",
        source: "manual",
        collectedAt: `${date}T20:00:00.000Z`
      }],
      runs: [],
      actions: []
    };
    const now = new Date("2026-07-11T20:00:00.000Z");
    const result = buildAmazonAsinDiagnostics(snapshots, 7, now);
    const diagnostic = result.diagnostics[0];
    const recommendations = buildRuleRecommendations(snapshots, config, now);

    expect(diagnostic.status).toBe("critical");
    expect(diagnostic.dataCompleteness).toBe("partial");
    expect(diagnostic.productCostRate).toBeNull();
    expect(diagnostic.totalCostRate).toBeNull();
    expect(diagnostic.estimatedProfitRate).toBeNull();
    expect(diagnostic.missingData.join(" ")).toContain("归因口径不一致");
    expect(diagnostic.signals.find((item) => item.code === "ASIN_DATA_WINDOW_MISMATCH")?.priority).toBe("P0");
    const recommendation = recommendations.find((item) => item.ruleCode === "ASIN_DATA_WINDOW_MISMATCH");
    expect(recommendation?.allowAutoApply).toBe(false);
    expect(recommendation?.requiresHumanConfirmation).toBe(true);
  });

  it("does not count duplicate snapshots or date gaps as consecutive rule days", () => {
    const config = { ...defaultAmazonMonitorConfig, dataLagDays: 0 };
    const latestCompleteDate = toTimeZoneDateOnly(new Date(), config.marketplaceTimeZone);
    const current = ad({ date: latestCompleteDate, collectedAt: `${latestCompleteDate}T20:00:00.000Z` });
    const duplicate = ad({ id: "duplicate", date: latestCompleteDate, collectedAt: `${latestCompleteDate}T21:00:00.000Z` });
    const gapDate = addDays(latestCompleteDate, -2);
    const gap = ad({ id: "gap", date: gapDate, collectedAt: `${gapDate}T20:00:00.000Z` });

    expect(evaluateBidAutomation(current, [current, duplicate], config).allowAutoApply).toBe(false);
    expect(evaluateBidAutomation(current, [current, gap], config).allowAutoApply).toBe(false);
  });

  it("does not combine opposite bid rules into one consecutive streak", () => {
    const config = { ...defaultAmazonMonitorConfig, dataLagDays: 0 };
    const latestCompleteDate = toTimeZoneDateOnly(new Date(), config.marketplaceTimeZone);
    const current = ad({
      id: "high-acos-current",
      date: latestCompleteDate,
      collectedAt: `${latestCompleteDate}T20:00:00.000Z`,
      clicks: 20,
      orders: 2,
      spend: 50,
      sales: 100
    });
    const previousDate = addDays(latestCompleteDate, -1);
    const previous = ad({
      ...current,
      id: "low-acos-previous",
      date: previousDate,
      collectedAt: `${previousDate}T20:00:00.000Z`,
      orders: 4,
      spend: 10,
      sales: 100
    });

    const decision = evaluateBidAutomation(current, [current, previous], config);

    expect(decision.issue).toBe("ACOS 高于目标");
    expect(decision.evidence).toContain("连续 1 天命中");
    expect(decision.allowAutoApply).toBe(false);
    expect(decision.ruleCode).toBe("ADS_HISTORY_REQUIRED");
  });

  it("blocks bid increases when exact costs or operational guards are incomplete", () => {
    const config = normalizeAmazonMonitorConfig({ ...defaultAmazonMonitorConfig, dataLagDays: 0 });
    const latestCompleteDate = toTimeZoneDateOnly(new Date(), config.marketplaceTimeZone);
    const current = ad({ date: latestCompleteDate, collectedAt: `${latestCompleteDate}T20:00:00.000Z`, orders: 4, clicks: 20, sales: 200, spend: 20, acos: 0.1, roas: 10 });
    const previousDate = addDays(latestCompleteDate, -1);
    const previous = ad({ ...current, id: "previous", date: previousDate, collectedAt: `${previousDate}T20:00:00.000Z` });
    const decision = evaluateBidAutomation(current, [current, previous], config, 60, {
      listingActive: true,
      buyBoxWon: true,
      inventorySafe: true,
      costComplete: false
    });

    expect(decision.allowAutoApply).toBe(false);
    expect(decision.ruleCode).toBe("ADS_OPERATION_GUARD");
    expect(decision.recommendedAction).toContain("成本完整度");
  });

  it("never falls back to sample data when collection source is omitted", async () => {
    await expect(collectAmazonData({})).rejects.toThrow("只有 ready 状态");
  });

  it("never allows imported or synthetic snapshots to enter Live bid writeback", async () => {
    const previousConfig = getAmazonMonitorConfig();
    const previousStoreId = getAmazonStoreContext().activeStoreId;
    const storeId = `live-source-guard-${Date.now()}`;
    try {
      saveAmazonMonitorConfig({
        ...previousConfig,
        dataLagDays: 0,
        requireConsecutiveDays: 2,
        autoBidEnabled: true,
        executionMode: "dry-run"
      });
      await collectGuardedBidFixture(storeId);
      const analysis = await analyzeAmazonMonitor(storeId, { useProvider: false });
      const recommendation = analysis.recommendations.find((item) => item.allowAutoApply && item.sourceSnapshotId);
      expect(recommendation).toBeDefined();

      saveAmazonMonitorConfig({ ...getAmazonMonitorConfig(), executionMode: "live" });
      const preview = previewAmazonRecommendation(String(recommendation?.id));

      expect(preview.allowed).toBe(false);
      expect(preview.message).toContain("Live 写回只接受当前紫鸟真实采集快照");
      expect(preview.message).toContain("manual");
    } finally {
      saveAmazonMonitorConfig(previousConfig);
      if (previousStoreId) setActiveAmazonStore(previousStoreId);
    }
  });

  it("rejects a persisted bid recommendation when Ads sales exceed Business Reports sales", async () => {
    const previousConfig = getAmazonMonitorConfig();
    const previousStoreId = getAmazonStoreContext().activeStoreId;
    const storeId = `metric-conflict-preview-${Date.now()}`;
    try {
      saveAmazonMonitorConfig({
        ...previousConfig,
        dataLagDays: 0,
        requireConsecutiveDays: 2,
        maxSnapshotAgeHours: 36,
        autoBidEnabled: true,
        executionMode: "dry-run"
      });
      await collectGuardedBidFixture(storeId);
      const analysis = await analyzeAmazonMonitor(storeId, { useProvider: false });
      const recommendation = analysis.recommendations.find((item) => item.allowAutoApply && item.sourceSnapshotId);
      expect(recommendation).toBeDefined();
      expect(previewAmazonRecommendation(String(recommendation?.id)).allowed).toBe(true);

      db.prepare("UPDATE ad_target_snapshots SET sales = 600, orders = 6 WHERE store_id = ?").run(storeId);
      const preview = previewAmazonRecommendation(String(recommendation?.id));

      expect(preview.allowed).toBe(false);
      expect(preview.message).toContain("店铺级数据质量阻断");
      expect(preview.message).toContain("广告销售额");
      expect(preview.message).toContain("高于总销售额");
    } finally {
      saveAmazonMonitorConfig(previousConfig);
      if (previousStoreId) setActiveAmazonStore(previousStoreId);
    }
  });

  it("scopes store metrics so historical stores cannot inflate sales", async () => {
    const suffix = Date.now();
    const storeA = `scope-a-${suffix}`;
    const storeB = `scope-b-${suffix}`;
    const collectedAt = "2026-07-10T12:00:00.000Z";
    await collectAmazonData({
      source: "manual",
      storeId: storeA,
      seedHistory: false,
      adTargets: [ad({ id: `a-${suffix}`, storeId: storeA, targetId: `target-a-${suffix}`, sales: 100, spend: 20, orders: 2, clicks: 10, impressions: 100, date: "2026-07-08", collectedAt })],
      businessReports: [{ asin: "B0TEST1234", sku: "SKU-1", date: "2026-07-08", sessions: 50, unitsOrdered: 4, orderedProductSales: 200 }]
    });
    await collectAmazonData({
      source: "manual",
      storeId: storeB,
      seedHistory: false,
      adTargets: [ad({ id: `b-${suffix}`, storeId: storeB, targetId: `target-b-${suffix}`, sales: 999, spend: 999, orders: 9, clicks: 20, impressions: 100, date: "2026-07-08", collectedAt })],
      businessReports: [{ asin: "B0TEST1234", sku: "SKU-1", date: "2026-07-08", sessions: 100, unitsOrdered: 10, orderedProductSales: 999 }]
    });

    const metrics = getAmazonMetrics(storeA, 7, new Date("2026-07-10T12:00:00.000Z"));
    expect(metrics.storeId).toBe(storeA);
    expect(metrics.totalSales).toBe(200);
    expect(metrics.adSales).toBe(100);
    expect(metrics.adSpend).toBe(20);
    expect(metrics.tacos).toBe(0.1);

    expect(getAmazonStoreContext().activeStoreId).toBe(storeB);
    const selected = setActiveAmazonStore(storeA);
    expect(selected.activeStoreId).toBe(storeA);
    expect(selected.selectionMode).toBe("selected");
    expect(getAmazonSnapshots().adTargets.every((item) => item.storeId === storeA)).toBe(true);
    expect(() => setActiveAmazonStore(`missing-${suffix}`)).toThrow("店铺不存在");
  });

  it("uses one latest collection batch per business date instead of mixing partial reruns", async () => {
    const storeId = `daily-batch-${Date.now()}`;
    const date = "2026-07-08";
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [
        ad({ id: `${storeId}-old-a`, storeId, targetId: `${storeId}-target-a`, asin: "B0BATCHA", sku: "SKU-A", date, spend: 10, sales: 50, clicks: 10, impressions: 100, orders: 1 }),
        ad({ id: `${storeId}-old-b`, storeId, targetId: `${storeId}-target-b`, asin: "B0BATCHB", sku: "SKU-B", date, spend: 20, sales: 100, clicks: 20, impressions: 200, orders: 2 })
      ],
      businessReports: [
        { id: `${storeId}-old-business-a`, asin: "B0BATCHA", sku: "SKU-A", date, sessions: 50, unitsOrdered: 2, orderedProductSales: 100 },
        { id: `${storeId}-old-business-b`, asin: "B0BATCHB", sku: "SKU-B", date, sessions: 80, unitsOrdered: 3, orderedProductSales: 200 }
      ]
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [
        ad({ id: `${storeId}-new-a`, storeId, targetId: `${storeId}-target-a`, asin: "B0BATCHA", sku: "SKU-A", date, spend: 5, sales: 25, clicks: 5, impressions: 50, orders: 1 })
      ],
      businessReports: [
        { id: `${storeId}-new-business-a`, asin: "B0BATCHA", sku: "SKU-A", date, sessions: 40, unitsOrdered: 1, orderedProductSales: 80 }
      ]
    });

    const metrics = getAmazonMetrics(storeId, 7, new Date("2026-07-10T12:00:00.000Z"));
    const diagnostics = getAmazonAsinDiagnostics(storeId, 7, new Date("2026-07-10T12:00:00.000Z"));

    expect(metrics.adSpend).toBe(5);
    expect(metrics.adSales).toBe(25);
    expect(metrics.clicks).toBe(5);
    expect(metrics.impressions).toBe(50);
    expect(metrics.totalSales).toBe(80);
    expect(metrics.sessions).toBe(40);
    expect(metrics.unitsOrdered).toBe(1);
    expect(diagnostics.diagnostics).toHaveLength(1);
    expect(diagnostics.diagnostics[0]).toMatchObject({ asin: "B0BATCHA", adSpend: 5, totalSales: 80, sessions: 40 });
  });

  it("uses only the latest current batch instead of restoring targets omitted by a partial rerun", async () => {
    const storeId = `current-batch-${Date.now()}`;
    const targetA = `${storeId}-target-a`;
    const targetB = `${storeId}-target-b`;
    const first = await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [
        ad({ id: `${storeId}-old-a`, storeId, targetId: targetA, targetText: "current target", date: "2026-07-20" }),
        ad({ id: `${storeId}-old-b`, storeId, targetId: targetB, targetText: "omitted old target", date: "2026-07-20" })
      ]
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [
        ad({ id: `${storeId}-new-a`, storeId, targetId: targetA, targetText: "current target", date: "2026-07-20", spend: 30 })
      ]
    });

    const snapshots = getAmazonSnapshots(storeId);
    const currentBatch = selectLatestSnapshotBatch(snapshots.adTargets);
    const recommendations = buildRuleRecommendations(snapshots, defaultAmazonMonitorConfig);
    const optimization = await optimizeAmazonAds(storeId, { useProvider: false });
    const monitorPrompt = buildMonitorPrompt(snapshots, recommendations, defaultAmazonMonitorConfig);
    const optimizerPrompt = buildAdOptimizerPrompt(snapshots, optimization, defaultAmazonMonitorConfig);

    expect(first.run.id).not.toBe(second.run.id);
    expect(currentBatch).toHaveLength(1);
    expect(currentBatch[0]).toMatchObject({ targetId: targetA, runId: second.run.id });
    expect(recommendations.some((item) => item.targetId === targetB)).toBe(false);
    expect(optimization.precisionMetrics.map((item) => item.targetId)).toEqual([targetA]);
    expect(optimization.bidAdjustments.some((item) => item.targetId === targetB)).toBe(false);
    expect(optimization.summary).toContain("1 个广告目标");
    expect(monitorPrompt).not.toContain("omitted old target");
    expect(optimizerPrompt).not.toContain("omitted old target");
  });

  it("persists Review CSV with collection and keeps Review-only imports out of core runs", async () => {
    const storeId = `review-collect-${Date.now()}`;
    const reviewCsv = [
      "ASIN,SKU,Review ID,Rating,Review Body,Review Date",
      "B0REVIEW01,SKU-R,R-1,2,Assembly instructions are unclear,2026-07-20"
    ].join("\n");
    const collection = await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [ad({ id: `review-ad-${storeId}`, storeId, targetId: `review-target-${storeId}` })],
      reviewCsv
    });
    const runCount = getAmazonSnapshots(storeId).runs.length;
    const imported = importAmazonReviews({
      storeId,
      csv: [
        "ASIN,SKU,Review ID,Rating,Review Body,Review Date",
        "B0REVIEW01,SKU-R,R-2,1,Screw holes do not align,2026-07-21"
      ].join("\n")
    });
    const snapshots = getAmazonSnapshots(storeId);

    expect(collection.reviews).toHaveLength(1);
    expect(collection.run.snapshotCounts.reviews).toBe(1);
    expect(imported.imported).toBe(1);
    expect(snapshots.reviews).toHaveLength(2);
    expect(snapshots.runs).toHaveLength(runCount);
  });

  it("flags mismatched Ads and Business Report sales windows", async () => {
    const storeId = `sales-window-mismatch-${Date.now()}`;
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [ad({
        id: `mismatch-ad-${storeId}`,
        storeId,
        targetId: `mismatch-target-${storeId}`,
        sales: 300,
        spend: 30,
        orders: 3,
        date: "2026-07-08"
      })],
      businessReports: [{
        asin: "B0TEST1234",
        sku: "SKU-1",
        date: "2026-07-08",
        sessions: 50,
        unitsOrdered: 2,
        orderedProductSales: 200
      }]
    });

    const result = getAmazonMetrics(storeId, 7, new Date("2026-07-10T12:00:00.000Z"));
    expect(result.dataCompleteness).toBe("partial");
    expect(result.missingData.join(" ")).toContain("窗口或归因口径不一致");
    expect(result.thresholdViolations.join(" ")).toContain("禁止用于自动决策");
  });

  it("labels store provenance and archives stores without deleting scoped snapshots", async () => {
    const storeId = `archive-store-${Date.now()}`;
    await collectAmazonData({
      source: "manual",
      storeId,
      storeName: "Archive Test Store",
      seedHistory: false,
      adTargets: [ad({ id: `archive-ad-${storeId}`, storeId, targetId: `archive-target-${storeId}` })]
    });

    const before = getAmazonStoreContext();
    const visible = before.stores.find((item) => item.id === storeId);
    expect(visible?.source).toBe("manual");
    expect(visible?.archivedAt).toBeNull();
    expect(Number.isNaN(new Date(visible?.lastCollectedAt || "").getTime())).toBe(false);

    const archived = setAmazonStoreArchived(storeId, true);
    expect(archived.stores.some((item) => item.id === storeId)).toBe(false);
    expect(archived.archivedStores.find((item) => item.id === storeId)?.archivedAt).toBeTruthy();
    expect(getAmazonSnapshots(storeId).adTargets).toHaveLength(1);

    const restored = setAmazonStoreArchived(storeId, false);
    expect(restored.stores.find((item) => item.id === storeId)?.source).toBe("manual");
    expect(restored.archivedStores.some((item) => item.id === storeId)).toBe(false);
  });

  it("aggregates configured per-unit fees across every SKU", async () => {
    const storeId = `cost-store-${Date.now()}`;
    saveAmazonSkuCost({ storeId, asin: "B0COSTA", sku: "SKU-A", landedUnitCost: 10, amazonFeePerUnit: 5, otherCostPerUnit: 1 });
    saveAmazonSkuCost({ storeId, asin: "B0COSTB", sku: "SKU-B", landedUnitCost: 20, amazonFeePerUnit: 7, otherCostPerUnit: 2 });
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      businessReports: [
        { asin: "B0COSTA", sku: "SKU-A", date: "2026-07-08", sessions: 20, unitsOrdered: 2, orderedProductSales: 100 },
        { asin: "B0COSTB", sku: "SKU-B", date: "2026-07-08", sessions: 30, unitsOrdered: 3, orderedProductSales: 200 }
      ]
    });

    const metrics = getAmazonMetrics(storeId, 7, new Date("2026-07-10T12:00:00.000Z"));
    expect(metrics.productCost).toBe(80);
    expect(metrics.amazonFees).toBe(31);
    expect(metrics.otherCosts).toBe(8);
    expect(metrics.totalCost).toBe(119);
  });

  it("blocks bid increases that would exceed the configured total cost ceiling", () => {
    const config = normalizeAmazonMonitorConfig({
      ...defaultAmazonMonitorConfig,
      targetAcos: 0.3,
      maxAdCostPercent: 0.3,
      maxTotalCostPercent: 0.7,
      requireConsecutiveDays: 2,
      dataLagDays: 0
    });
    const latestCompleteDate = toTimeZoneDateOnly(new Date(), config.marketplaceTimeZone);
    const today = ad({
      id: "ad-low-acos-today",
      date: latestCompleteDate,
      collectedAt: `${latestCompleteDate}T20:00:00.000Z`,
      currentBid: 1,
      impressions: 1000,
      clicks: 20,
      ctr: 0.02,
      spend: 10,
      cpc: 0.5,
      orders: 4,
      sales: 100,
      acos: 0.1,
      roas: 10
    });
    const yesterday = ad({
      ...today,
      id: "ad-low-acos-yesterday",
      date: addDays(latestCompleteDate, -1),
      collectedAt: `${addDays(latestCompleteDate, -1)}T20:00:00.000Z`
    });

    const decision = evaluateBidAutomation(today, [today, yesterday], config, 90);

    expect(decision.issue).toBe("低 ACOS 且有稳定订单");
    expect(decision.allowAutoApply).toBe(false);
    expect(decision.ruleCode).toBe("ADS_THRESHOLD_CAP");
    expect(decision.recommendedBid).toBe(1);
    expect(decision.recommendedAction).toContain("安全竞价上限");
  });

  it("includes all known non-ad costs in the safe CPC ceiling", () => {
    const config = normalizeAmazonMonitorConfig({
      ...defaultAmazonMonitorConfig,
      maxAdCostPercent: 0.3,
      maxTotalCostPercent: 0.7
    });
    const target = ad({ sales: 100, clicks: 20, orders: 2 });

    expect(calculateSafeBidCeiling(target, 50, config)).toBe(1);
    expect(calculateSafeBidCeiling(target, 60, config)).toBe(0.5);
  });

  it("calculates exact ad percentages and flags configured threshold violations", () => {
    const config = normalizeAmazonMonitorConfig({
      ...defaultAmazonMonitorConfig,
      maxProductCostPercent: 0.45,
      maxAdCostPercent: 0.3,
      maxTotalCostPercent: 0.7,
      minCtr: 0.03,
      minConversionRate: 0.08
    });
    const storeId = `exact-metric-${Date.now()}`;
    const target = ad({
      storeId,
      impressions: 1000,
      clicks: 20,
      ctr: 0.02,
      spend: 40,
      cpc: 2,
      orders: 1,
      sales: 100,
      acos: 0.4,
      roas: 2.5
    });
    const inventory: AmazonInventorySnapshot = {
      id: "inv-1",
      storeId: target.storeId,
      marketplace: target.marketplace,
      asin: target.asin,
      sku: target.sku,
      available: 10,
      reserved: 0,
      inbound: 0,
      dailySales: 1,
      leadTimeDays: 30,
      purchaseCost: 50,
      coverageDays: 10,
      estimatedStockoutDate: "2026-07-12",
      cashTied: 500,
      riskLevel: "P0",
      rawJson: "{}",
      source: "manual",
      screenshotPath: null,
      collectedAt: target.collectedAt
    };
    saveAmazonSkuCost({
      storeId,
      asin: target.asin,
      sku: target.sku,
      landedUnitCost: 50,
      amazonFeePerUnit: 10,
      otherCostPerUnit: 0
    });
    const snapshots: AmazonSnapshotsResult = {
      config,
      listings: [],
      adTargets: [target],
      inventory: [inventory],
      businessReports: [{
        id: "business-exact-1",
        storeId,
        marketplace: target.marketplace,
        asin: target.asin,
        sku: target.sku,
        date: target.date,
        sessions: 20,
        pageViews: 25,
        buyBoxPercent: 1,
        unitsOrdered: 1,
        unitSessionPercent: 0.05,
        orderedProductSales: 100,
        totalOrderItems: 1,
        amazonFees: 0,
        otherCosts: 0,
        rawJson: "{}",
        source: "manual",
        collectedAt: target.collectedAt
      }],
      runs: [],
      actions: []
    };

    const [metric] = buildAdPrecisionMetrics(snapshots, config);
    const recommendations = buildRuleRecommendations(snapshots, config);

    expect(metric.ctr).toBe(0.02);
    expect(metric.conversionRate).toBe(0.05);
    expect(metric.salesShareRate).toBe(1);
    expect(metric.adCostRate).toBe(0.4);
    expect(metric.productCostRate).toBe(0.5);
    expect(metric.totalCostRate).toBe(1);
    expect(metric.estimatedProfitRate).toBe(0);
    expect(metric.safeBidCeiling).toBe(0.5);
    expect(metric.dataCompleteness).toBe("complete");
    expect(metric.status).toBe("over-limit");
    expect(metric.violations.join(" ")).toContain("广告成本占比");
    expect(metric.violations.join(" ")).toContain("转化率");
    expect(recommendations.length).toBeGreaterThan(0);
    expect(recommendations.every((item) => item.storeId === target.storeId)).toBe(true);
  });

  it("uses the store policy for aggregate thresholds without leaking an ASIN override", async () => {
    const storeId = `store-policy-metrics-${Date.now()}`;
    const asin = "B0STOREPOLICY";
    saveAmazonMetricPolicy({ storeId, asin: "*", maxAdCostPercent: 0.05 });
    saveAmazonMetricPolicy({ storeId, asin, maxAdCostPercent: 0.9 });

    try {
      await collectAmazonData({
        source: "manual",
        storeId,
        seedHistory: false,
        adTargets: [{
          id: `${storeId}-ad`,
          storeId,
          asin,
          sku: "SKU-STORE-POLICY",
          targetId: "target-store-policy",
          date: "2026-07-08",
          impressions: 1000,
          clicks: 20,
          spend: 50,
          orders: 5,
          sales: 250
        }],
        businessReports: [{
          storeId,
          asin,
          sku: "SKU-STORE-POLICY",
          date: "2026-07-08",
          sessions: 100,
          unitsOrdered: 10,
          orderedProductSales: 500
        }]
      });

      const metrics = getAmazonMetrics(storeId, 7, new Date("2026-07-10T20:00:00.000Z"));

      expect(metrics.tacos).toBe(0.1);
      expect(metrics.thresholdViolations.join(" ")).toContain("广告成本占比 10.00% 超出 5.00%");
      expect(metrics.thresholdViolations.join(" ")).not.toContain("90.00%");
    } finally {
      db.prepare("DELETE FROM amazon_metric_policies WHERE store_id = ?").run(storeId);
    }
  });

  it("does not publish precise cost or profit rates when landed cost and FBA fees are incomplete", async () => {
    const storeId = `partial-cost-${Date.now()}`;
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [ad({
        id: `partial-ad-${storeId}`,
        storeId,
        targetId: `partial-target-${storeId}`,
        impressions: 1000,
        clicks: 20,
        spend: 30,
        orders: 2,
        sales: 100,
        date: "2026-07-08"
      })],
      businessReports: [{
        asin: "B0TEST1234",
        sku: "SKU-1",
        date: "2026-07-08",
        sessions: 100,
        unitsOrdered: 5,
        orderedProductSales: 500
      }]
    });

    const metrics = getAmazonMetrics(storeId, 7, new Date("2026-07-10T12:00:00.000Z"));
    expect(metrics.tacos).toBe(0.06);
    expect(metrics.acos).toBe(0.3);
    expect(metrics.productCostRate).toBeNull();
    expect(metrics.totalCostRate).toBeNull();
    expect(metrics.estimatedProfitRate).toBeNull();
    expect(metrics.dataCompleteness).toBe("partial");
    expect(metrics.thresholdViolations.join(" ")).toContain("利润率不可确认");
  });

  it("publishes an exact product cost rate without overstating total cost or profit completeness", async () => {
    const storeId = `product-cost-only-${Date.now()}`;
    saveAmazonSkuCost({
      storeId,
      asin: "B0PRODUCT01",
      sku: "SKU-PRODUCT-1",
      landedUnitCost: 40,
      amazonFeePerUnit: 0,
      otherCostPerUnit: 0
    });
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      businessReports: [{
        asin: "B0PRODUCT01",
        sku: "SKU-PRODUCT-1",
        date: "2026-07-08",
        sessions: 100,
        unitsOrdered: 4,
        orderedProductSales: 400,
        amazonFees: 0
      }]
    });

    const metrics = getAmazonMetrics(storeId, 7, new Date("2026-07-10T12:00:00.000Z"));

    expect(metrics.productCost).toBe(160);
    expect(metrics.productCostRate).toBe(0.4);
    expect(metrics.totalCostRate).toBeNull();
    expect(metrics.estimatedProfitRate).toBeNull();
    expect(metrics.dataCompleteness).toBe("partial");
  });

  it("combines reported and configured Amazon fees per SKU without dropping either source", async () => {
    const storeId = `mixed-fees-${Date.now()}`;
    saveAmazonSkuCost({ storeId, asin: "B0FEE00001", sku: "SKU-FEE-1", landedUnitCost: 20, amazonFeePerUnit: 0, otherCostPerUnit: 0 });
    saveAmazonSkuCost({ storeId, asin: "B0FEE00002", sku: "SKU-FEE-2", landedUnitCost: 30, amazonFeePerUnit: 5, otherCostPerUnit: 0 });
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [
        ad({ id: `fee-ad-1-${storeId}`, storeId, asin: "B0FEE00001", sku: "SKU-FEE-1", targetId: "fee-target-1", date: "2026-07-08", spend: 10, orders: 1, sales: 50 }),
        ad({ id: `fee-ad-2-${storeId}`, storeId, asin: "B0FEE00002", sku: "SKU-FEE-2", targetId: "fee-target-2", date: "2026-07-08", spend: 10, orders: 1, sales: 50 })
      ],
      businessReports: [
        { asin: "B0FEE00001", sku: "SKU-FEE-1", date: "2026-07-08", sessions: 50, unitsOrdered: 1, orderedProductSales: 100, amazonFees: 10 },
        { asin: "B0FEE00002", sku: "SKU-FEE-2", date: "2026-07-08", sessions: 50, unitsOrdered: 1, orderedProductSales: 100, amazonFees: 0 }
      ]
    });

    const metrics = getAmazonMetrics(storeId, 7, new Date("2026-07-10T12:00:00.000Z"));

    expect(metrics.amazonFees).toBe(15);
    expect(metrics.productCost).toBe(50);
    expect(metrics.totalCost).toBe(85);
    expect(metrics.productCostRate).toBe(0.25);
    expect(metrics.totalCostRate).toBe(0.425);
    expect(metrics.estimatedProfitRate).toBe(0.575);
    expect(metrics.dataCompleteness).toBe("complete");
  });

  it("does not claim an exact product cost rate when sales exist but units ordered are missing", async () => {
    const storeId = `missing-units-${Date.now()}`;
    saveAmazonSkuCost({ storeId, asin: "B0UNITS001", sku: "SKU-UNITS-1", landedUnitCost: 40, amazonFeePerUnit: 10, otherCostPerUnit: 0 });
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [ad({ id: `units-ad-${storeId}`, storeId, asin: "B0UNITS001", sku: "SKU-UNITS-1", targetId: "units-target", date: "2026-07-08", spend: 20, orders: 1, sales: 100 })],
      businessReports: [{ asin: "B0UNITS001", sku: "SKU-UNITS-1", date: "2026-07-08", sessions: 100, unitsOrdered: 0, orderedProductSales: 200, amazonFees: 20 }]
    });

    const metrics = getAmazonMetrics(storeId, 7, new Date("2026-07-10T12:00:00.000Z"));

    expect(metrics.productCostRate).toBeNull();
    expect(metrics.totalCostRate).toBeNull();
    expect(metrics.dataCompleteness).toBe("partial");
    expect(metrics.missingData.join(" ")).toContain("销量为 0");
  });

  it("selects the newest snapshot explicitly even when input rows are unordered", () => {
    const older = ad({ id: "older", date: "2026-07-01", collectedAt: "2026-07-01T20:00:00.000Z", sales: 100, spend: 40, orders: 1 });
    const newer = ad({ id: "newer", date: "2026-07-02", collectedAt: "2026-07-02T20:00:00.000Z", sales: 200, spend: 20, orders: 2 });
    const snapshots: AmazonSnapshotsResult = {
      config: defaultAmazonMonitorConfig,
      listings: [],
      adTargets: [older, newer],
      inventory: [],
      businessReports: [],
      runs: [],
      actions: []
    };

    const [metric] = buildAdPrecisionMetrics(snapshots, defaultAmazonMonitorConfig);

    expect(metric.sales).toBe(200);
    expect(metric.spend).toBe(20);
    expect(metric.orders).toBe(2);
  });

  it("keeps automatic bid eligibility and values under local rule control", () => {
    const item = (targetId: string, suggestedBid: number): AmazonAdOptimizationItem => ({
      priority: "P1",
      category: "bid",
      asin: "B0TEST1234",
      sku: "SKU-1",
      targetId,
      targetText: targetId,
      issue: "GPT suggestion",
      evidence: "GPT evidence",
      adjustment: "GPT adjustment",
      expectedImpact: "GPT impact",
      risk: "中",
      autoEligible: true,
      requiresHumanConfirmation: false,
      originalBid: 1,
      suggestedBid
    });
    const local = item("local-target", 1.05);
    const result = enforceLocalBidAutomationBoundary(
      [item("local-target", 99), item("unknown-target", 88)],
      [local]
    );

    expect(result[0].autoEligible).toBe(true);
    expect(result[0].suggestedBid).toBe(1.05);
    expect(result[0].originalBid).toBe(1);
    expect(result[1].autoEligible).toBe(false);
    expect(result[1].requiresHumanConfirmation).toBe(true);
  });

  it("recomputes CTR, CPC, ACOS, and ROAS from atomic report values", async () => {
    const storeId = `derived-ad-metrics-${Date.now()}`;
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [ad({
        id: `derived-ad-${storeId}`,
        storeId,
        impressions: 1_000,
        clicks: 20,
        spend: 30,
        orders: 2,
        sales: 100,
        ctr: 0.99,
        cpc: 99,
        acos: 0.99,
        roas: 0.01
      })]
    });

    const snapshot = getAmazonSnapshots(storeId).adTargets[0];
    expect(snapshot.ctr).toBe(0.02);
    expect(snapshot.cpc).toBe(1.5);
    expect(snapshot.acos).toBe(0.3);
    expect(snapshot.roas).toBeCloseTo(3.333333, 5);
  });

  it("uses ASIN-over-store policy thresholds in conversion and CTR guidance", async () => {
    const storeId = `policy-guidance-${Date.now()}`;
    saveAmazonMetricPolicy({ storeId, asin: "*", minCtr: 0.04, minConversionRate: 0.08, targetAcos: 0.3 });
    saveAmazonMetricPolicy({ storeId, asin: "B0OVERRIDE", minCtr: 0.02, minConversionRate: 0.05 });
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [
        ad({ id: `policy-base-${storeId}`, storeId, asin: "B0BASE0001", sku: "SKU-BASE", targetId: "policy-base", impressions: 1_000, clicks: 30, spend: 10, orders: 2, sales: 100 }),
        ad({ id: `policy-override-${storeId}`, storeId, asin: "B0OVERRIDE", sku: "SKU-OVERRIDE", targetId: "policy-override", impressions: 1_000, clicks: 30, spend: 10, orders: 2, sales: 100 })
      ]
    });

    const report = await optimizeAmazonAds(storeId, { useProvider: false });
    const analysis = await analyzeAmazonMonitor(storeId, { useProvider: false });
    const ctrActions = report.keywordActions.filter((item) => item.issue === "低 CTR 相关性不足");
    const conversionActions = report.conversionActions.filter((item) => item.issue === "点击后转化不足");

    expect(ctrActions.map((item) => item.asin)).toEqual(["B0BASE0001"]);
    expect(ctrActions[0].evidence).toContain("最低阈值 4.00%");
    expect(conversionActions.map((item) => item.asin)).toEqual(["B0BASE0001"]);
    expect(conversionActions[0].evidence).toContain("最低阈值 8.00%");
    expect(analysis.keywordAssets.find((item) => item.asin === "B0BASE0001")?.type).toBe("listing-core");
    expect(analysis.keywordAssets.find((item) => item.asin === "B0OVERRIDE")?.type).toBe("high-converting");
  });

  it("builds a guarded ad optimization report with conversion guidance", async () => {
    await collectAmazonData({ source: "sample", storeId: "optimizer-store", seedHistory: true });
    const report = await optimizeAmazonAds();

    expect(report.summary.length).toBeGreaterThan(10);
    expect(report.precisionMetrics.length).toBeGreaterThan(0);
    expect(report.bidAdjustments.length).toBeGreaterThan(0);
    expect(report.keywordActions.length).toBeGreaterThan(0);
    expect(report.conversionActions.length).toBeGreaterThan(0);
    expect(report.sevenDayPlan.length).toBeGreaterThan(0);
    expect(report.guardrails.join(" ")).toContain("10%");
    expect(report.keywordActions.every((item) => item.requiresHumanConfirmation)).toBe(true);
    expect(report.budgetGuidance.every((item) => !item.autoEligible)).toBe(true);
  });

  it("sends only compact operational fields to the GPT provider", () => {
    const rawMarker = "RAW-JSON-MUST-STAY-LOCAL";
    const screenshotMarker = "C:/private/before.png";
    const snapshots: AmazonSnapshotsResult = {
      config: defaultAmazonMonitorConfig,
      listings: [{
        id: "listing-private",
        storeId: "test-store",
        marketplace: "Amazon US",
        asin: "B0TEST1234",
        sku: "SKU-1",
        title: "Rattan bar stool",
        bullets: "Stable frame",
        description: "Counter-height seating",
        aplusStatus: "enabled",
        imageCount: 7,
        price: 89.99,
        status: "active",
        buyBoxStatus: "won",
        sellableStatus: "sellable",
        rawJson: rawMarker,
        source: "ziniao-page",
        screenshotPath: screenshotMarker,
        collectedAt: "2026-07-20T00:00:00.000Z"
      }],
      adTargets: [ad({ rawJson: rawMarker, screenshotPath: screenshotMarker })],
      inventory: [{
        id: "inventory-private",
        storeId: "test-store",
        marketplace: "Amazon US",
        asin: "B0TEST1234",
        sku: "SKU-1",
        available: 40,
        reserved: 2,
        inbound: 20,
        dailySales: 3,
        leadTimeDays: 30,
        purchaseCost: 25,
        coverageDays: 13.33,
        estimatedStockoutDate: "2026-08-02",
        cashTied: 1000,
        riskLevel: "P0",
        rawJson: rawMarker,
        source: "ziniao-page",
        screenshotPath: screenshotMarker,
        collectedAt: "2026-07-20T00:00:00.000Z"
      }],
      businessReports: [],
      runs: [],
      actions: []
    };
    const recommendations = buildRuleRecommendations(snapshots, defaultAmazonMonitorConfig);
    const baseReport = normalizeAdOptimizationReport({
      mode: "rules",
      dataWindow: "2026-07-20",
      precisionMetrics: buildAdPrecisionMetrics(snapshots, defaultAmazonMonitorConfig)
    });
    const prompts = [
      buildMonitorPrompt(snapshots, recommendations, defaultAmazonMonitorConfig),
      buildAdOptimizerPrompt(snapshots, baseReport, defaultAmazonMonitorConfig)
    ];

    for (const prompt of prompts) {
      expect(prompt).toContain("B0TEST1234");
      expect(prompt).not.toContain(rawMarker);
      expect(prompt).not.toContain(screenshotMarker);
      expect(prompt).not.toContain("collectedAt");
    }
  });

  it("normalizes object-shaped GPT summary without leaking object markers to the UI", () => {
    const report = normalizeAdOptimizationReport({
      mode: "api",
      summary: {
        overallDiagnosis: "广告优化摘要",
        howGPTHelps: "用 GPT 辅助识别浪费词。",
        topPriorities: ["先处理高花费无转化"]
      } as unknown as string,
      dataWindow: { message: "2026-07-01 - 2026-07-02" } as unknown as string
    });

    expect(report.summary).toContain("广告优化摘要");
    expect(report.summary).toContain("用 GPT 辅助识别浪费词");
    expect(report.summary).toContain("先处理高花费无转化");
    expect(report.dataWindow).toBe("2026-07-01 - 2026-07-02");
    expect(report.summary).not.toBe("[object Object]");
  });
});
