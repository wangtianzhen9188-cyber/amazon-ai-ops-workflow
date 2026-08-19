import { describe, expect, it } from "vitest";
import {
  buildAmazonDailyReportFromData,
  formatAmazonDailyReportText,
  getAmazonDailyReport,
  hasReportForDate,
  isTransientSchedulerFailure,
  listAmazonDailyReports,
  nextSchedulerRetryAt,
  runDailyAnalysisAndOptimization,
  runAmazonDailyReport,
  shouldRunDailyReportScheduler
} from "../server/amazonDailyReport";
import { collectAmazonData, defaultAmazonMonitorConfig, saveAmazonMetricPolicy } from "../server/amazonMonitor";
import { buildAmazonDataQualityGate } from "../server/amazonDataQuality";
import { buildAmazonReviewInsights } from "../server/amazonReviewInsights";
import { db } from "../server/db";
import { addDays, toTimeZoneDateOnly } from "../server/dateUtils";
import type {
  AmazonAdOptimizationReport,
  AmazonActionImpactResult,
  AmazonAutomationAction,
  AmazonConversionRootCauseResult,
  AmazonKeywordOpportunityResult,
  AmazonRecommendation,
  AmazonReviewSnapshot,
  AmazonSnapshotsResult
} from "../server/types";

describe("amazon daily report", () => {
  it("summarizes exact ad, conversion, sales, and cost percentages", () => {
    const snapshots: AmazonSnapshotsResult = {
      config: defaultAmazonMonitorConfig,
      listings: [{
        id: "listing-1",
        storeId: "store-us",
        marketplace: "Amazon US",
        asin: "B0REPORT1",
        sku: "SKU-1",
        title: "Rattan Stool",
        bullets: "",
        description: "",
        aplusStatus: "enabled",
        imageCount: 7,
        price: 100,
        status: "Active",
        buyBoxStatus: "Won",
        sellableStatus: "Sellable",
        rawJson: "{}",
        source: "manual",
        screenshotPath: null,
        collectedAt: "2026-07-08T00:00:00.000Z"
      }],
      adTargets: [],
      inventory: [],
      businessReports: [],
      runs: [],
      actions: [automationAction()]
    };
    const recommendations = [recommendation("P0", "高花费无转化"), recommendation("P1", "库存风险")];
    const report = buildAmazonDailyReportFromData({
      snapshots,
      recommendations,
      optimization: optimizationReport(),
      analysisMode: "rules",
      now: new Date("2026-07-08T01:00:00.000Z")
    });

    expect(report.storeId).toBe("store-us");
    expect(report.metrics.totalSales).toBe(300);
    expect(report.metrics.totalAdSpend).toBe(60);
    expect(report.metrics.totalOrders).toBe(5);
    expect(report.metrics.ctr).toBe(0.025);
    expect(report.metrics.conversionRate).toBe(0.1);
    expect(report.metrics.cpc).toBe(1.2);
    expect(report.metrics.acos).toBe(0.2);
    expect(report.metrics.roas).toBe(5);
    expect(report.metrics.productCostRate).toBe(0.4667);
    expect(report.metrics.adCostRate).toBe(0.2);
    expect(report.metrics.totalCostRate).toBe(0.6667);
    expect(report.metrics.estimatedProfitRate).toBe(0.3333);
    expect(report.thresholdViolations.join(" ")).toContain("广告成本占比");
    expect(report.actionPlan[0].priority).toBe("P0");
    expect(report.markdown).toContain("Amazon AI 运营日报");
    expect(report.markdown).toContain("CTR 2.50%");
  });

  it("formats report text with boundary and audit details", () => {
    const report = buildAmazonDailyReportFromData({
      snapshots: {
        config: defaultAmazonMonitorConfig,
        listings: [],
        adTargets: [],
        inventory: [],
        businessReports: [],
        runs: [],
        actions: [automationAction()]
      },
      recommendations: [recommendation("P2", "低 ACOS 放量候选")],
      optimization: optimizationReport(),
      analysisMode: "api",
      now: new Date("2026-07-08T01:00:00.000Z")
    });
    const text = formatAmazonDailyReportText(report);

    expect(text).toContain("预算、否词、Listing、价格、库存采购、合规动作必须人工确认");
    expect(text).toContain("dry-run");
    expect(text).toContain("低 ACOS 放量候选");
    expect(text).toContain("数据质量：受限");
    expect(text).toContain("Live 竞价 阻断");
  });

  it("adds the Search Term matrix to Feishu text and human-only actions", () => {
    const keywordOpportunities = keywordOpportunityResult();
    const report = buildAmazonDailyReportFromData({
      snapshots: {
        config: defaultAmazonMonitorConfig,
        listings: [],
        adTargets: [],
        inventory: [],
        businessReports: [],
        runs: [],
        actions: []
      },
      recommendations: [],
      optimization: optimizationReport(),
      analysisMode: "rules",
      keywordOpportunities,
      now: new Date("2026-07-22T01:00:00.000Z")
    });
    const keywordTask = report.actionPlan.find((item) => item.ruleCode === "SEARCH_TERM_HIGH_ACOS");
    const text = formatAmazonDailyReportText(report);

    expect(report.keywordOpportunities).toBe(keywordOpportunities);
    expect(keywordTask).toMatchObject({
      type: "keyword",
      allowAutoApply: false,
      requiresHumanConfirmation: true,
      issue: "搜索词高 ACOS：expensive rattan stool"
    });
    expect(text).toContain("Search Term 机会矩阵");
    expect(text).toContain("expensive rattan stool");
    expect(text).toContain("人工检查相关性与利润边界");
  });

  it("adds conversion root cause candidates to Feishu text and human-only actions", () => {
    const conversionRootCauses = conversionRootCauseResult();
    const report = buildAmazonDailyReportFromData({
      snapshots: {
        config: defaultAmazonMonitorConfig,
        listings: [],
        adTargets: [],
        inventory: [],
        businessReports: [],
        runs: [],
        actions: []
      },
      recommendations: [],
      optimization: optimizationReport(),
      analysisMode: "rules",
      conversionRootCauses,
      now: new Date("2026-07-22T01:00:00.000Z")
    });
    const task = report.actionPlan.find((item) => item.ruleCode === "CONVERSION_ROOT_CAUSE_LISTING_CONVERSION_GAP");
    const text = formatAmazonDailyReportText(report);

    expect(report.conversionRootCauses).toBe(conversionRootCauses);
    expect(task).toMatchObject({
      type: "listing",
      allowAutoApply: false,
      requiresHumanConfirmation: true,
      issue: "转化根因候选：Listing 转化缺口 / expensive rattan stool"
    });
    expect(text).toContain("转化根因候选");
    expect(text).toContain("缺少持久化 Review/Q&A 证据");
    expect(text).toContain("人工核对买家原话");
  });

  it("adds Review pain points and buyer quotes to Feishu text and human-only actions", () => {
    const reviewRows = ["review-1", "review-2", "review-3"].map((evidenceId, index): AmazonReviewSnapshot => ({
      id: `id-${evidenceId}`,
      runId: "review-run",
      storeId: "store-us",
      marketplace: "Amazon US",
      asin: "B0REPORT1",
      sku: "SKU-1",
      evidenceId,
      kind: "review",
      rating: 2,
      title: "Assembly issue",
      text: `Assembly instructions are unclear ${index + 1}`,
      date: `2026-07-${18 + index}`,
      verifiedPurchase: true,
      rawJson: "{}",
      source: "csv",
      collectedAt: "2026-07-22T00:00:00.000Z"
    }));
    const reviewInsights = buildAmazonReviewInsights(reviewRows, {
      storeId: "store-us",
      marketplace: "Amazon US",
      windowDays: 30,
      now: new Date("2026-07-22T00:00:00.000Z")
    });
    const report = buildAmazonDailyReportFromData({
      snapshots: {
        config: defaultAmazonMonitorConfig,
        listings: [],
        adTargets: [],
        inventory: [],
        businessReports: [],
        runs: [],
        actions: []
      },
      recommendations: [],
      optimization: optimizationReport(),
      analysisMode: "rules",
      reviewInsights,
      now: new Date("2026-07-22T01:00:00.000Z")
    });
    const task = report.actionPlan.find((item) => item.ruleCode === "REVIEW_ASSEMBLY");
    const text = formatAmazonDailyReportText(report);

    expect(task).toMatchObject({ type: "listing", priority: "P1", allowAutoApply: false, requiresHumanConfirmation: true });
    expect(text).toContain("Review/Q&A 证据");
    expect(text).toContain("Assembly instructions are unclear");
    expect(report.reviewInsights).toBe(reviewInsights);
  });

  it("adds degraded bid impact to the Feishu text and human-only action plan", () => {
    const impact = degradedActionImpact();
    const report = buildAmazonDailyReportFromData({
      snapshots: {
        config: defaultAmazonMonitorConfig,
        listings: [],
        adTargets: [],
        inventory: [],
        businessReports: [],
        runs: [],
        actions: []
      },
      recommendations: [],
      optimization: optimizationReport(),
      analysisMode: "rules",
      actionImpact: impact,
      now: new Date("2026-07-15T01:00:00.000Z")
    });
    const remediation = report.actionPlan.find((item) => item.ruleCode === "ACTION_IMPACT_DEGRADED");

    expect(report.actionImpact).toBe(impact);
    expect(remediation).toMatchObject({
      priority: "P1",
      allowAutoApply: false,
      requiresHumanConfirmation: true,
      originalValue: 1.05,
      recommendedValue: 1
    });
    expect(report.markdown).toContain("竞价效果复盘：改善 0 | 稳定 0 | 恶化 1");
    expect(report.markdown).toContain("ACOS 20.00% -> 45.00%");
    expect(report.markdown).toContain("建议人工评估回滚至 1.00");
    expect(report.markdown).toContain("系统不自动回滚");
    expect(report.actionImpact.reviews.every((item) => !item.autoRollbackAllowed)).toBe(true);
  });

  it("keeps stale snapshot remediation in the daily action plan", () => {
    const staleSnapshot = {
      ...recommendation("P0", "运营快照已过期"),
      ruleCode: "SNAPSHOT_STALE",
      evidence: "广告=48.0 小时前",
      recommendedAction: "重新连接紫鸟并采集最新报表"
    };
    const report = buildAmazonDailyReportFromData({
      snapshots: {
        config: defaultAmazonMonitorConfig,
        listings: [],
        adTargets: [],
        inventory: [],
        businessReports: [],
        runs: [],
        actions: []
      },
      recommendations: [staleSnapshot],
      optimization: optimizationReport(),
      analysisMode: "rules",
      now: new Date("2026-07-24T12:00:00.000Z")
    });

    expect(report.actionPlan.find((item) => item.ruleCode === "SNAPSHOT_STALE")).toBeDefined();
    expect(report.markdown).toContain("重新连接紫鸟并采集最新报表");
  });

  it("records partial collection coverage and creates a human-only remediation task", () => {
    const report = buildAmazonDailyReportFromData({
      snapshots: {
        config: defaultAmazonMonitorConfig,
        listings: [],
        adTargets: [],
        inventory: [],
        businessReports: [],
        runs: [{
          id: "coverage-run",
          status: "succeeded",
          startedAt: "2026-07-08T00:00:00.000Z",
          finishedAt: "2026-07-08T00:01:00.000Z",
          summary: "partial",
          errors: [],
          snapshotCounts: { listings: 1, adTargets: 1, inventory: 0, businessReports: 0 },
          storeId: "store-us",
          marketplace: "Amazon US",
          source: "csv",
          reportKinds: ["listing", "ads-targeting"],
          keywordAssetCount: 0,
          coverageStatus: "partial",
          decisionReady: false,
          missingRequiredKinds: ["inventory", "business-report"],
          missingOperationalKinds: ["ads-campaign", "ads-search-term", "inventory", "business-report"]
        }],
        actions: []
      },
      recommendations: [],
      optimization: optimizationReport(),
      analysisMode: "rules",
      now: new Date("2026-07-08T01:00:00.000Z")
    });

    expect(report.collectionCoverage).toMatchObject({ coverageStatus: "partial", decisionReady: false });
    expect(report.actionPlan.find((item) => item.ruleCode === "COLLECTION_COVERAGE_INCOMPLETE")).toMatchObject({
      priority: "P0",
      allowAutoApply: false,
      requiresHumanConfirmation: true
    });
    expect(report.markdown).toContain("核心决策：未就绪");
    expect(report.markdown).toContain("库存、Business Reports");
  });

  it("adds cross-period risks to the report and Feishu action plan as human-only tasks", () => {
    const report = buildAmazonDailyReportFromData({
      snapshots: {
        config: defaultAmazonMonitorConfig,
        listings: [],
        adTargets: [],
        inventory: [],
        businessReports: [],
        runs: [],
        actions: []
      },
      recommendations: [],
      optimization: optimizationReport(),
      analysisMode: "rules",
      trendAnalysis: {
        storeId: "store-us",
        generatedAt: "2026-07-08T01:00:00.000Z",
        status: "declining",
        summary: "趋势恶化",
        windows: [],
        signals: [{
          id: "7-SPEND_UP_SALES_DOWN",
          windowDays: 7,
          priority: "P0",
          code: "SPEND_UP_SALES_DOWN",
          issue: "广告花费上涨但总销售额下降",
          evidence: "广告花费 +30.00%；总销售额 -20.00%",
          recommendedAction: "人工检查高花费目标。",
          requiresHumanConfirmation: true
        }],
        automationBoundary: "只生成建议"
      },
      now: new Date("2026-07-08T01:00:00.000Z")
    });

    expect(report.thresholdViolations.join(" ")).toContain("7 天趋势");
    expect(report.actionPlan[0]).toMatchObject({
      ruleCode: "TREND_SPEND_UP_SALES_DOWN",
      allowAutoApply: false,
      requiresHumanConfirmation: true
    });
    expect(report.markdown).toContain("广告花费上涨但总销售额下降");
  });

  it("marks cost and profit percentages as unconfirmed when cost data is partial", () => {
    const optimization = optimizationReport();
    optimization.precisionMetrics = optimization.precisionMetrics.map((item) => ({
      ...item,
      dataCompleteness: "partial",
      productCostRate: null,
      totalCostRate: null,
      estimatedProfitRate: null
    }));
    const report = buildAmazonDailyReportFromData({
      snapshots: {
        config: defaultAmazonMonitorConfig,
        listings: [],
        adTargets: [],
        inventory: [],
        businessReports: [],
        runs: [],
        actions: []
      },
      recommendations: [],
      optimization,
      analysisMode: "rules",
      now: new Date("2026-07-08T01:00:00.000Z")
    });

    expect(report.metrics.productCostRate).toBeNull();
    expect(report.metrics.totalCostRate).toBeNull();
    expect(report.metrics.estimatedProfitRate).toBeNull();
    expect(report.markdown).toContain("成本待补齐");
    expect(report.markdown).toContain("缺失数据");
  });

  it("shows a confirmed product cost rate while keeping incomplete total cost and profit withheld", () => {
    const report = buildAmazonDailyReportFromData({
      snapshots: {
        config: defaultAmazonMonitorConfig,
        listings: [],
        adTargets: [],
        inventory: [],
        businessReports: [],
        runs: [],
        actions: []
      },
      recommendations: [],
      optimization: optimizationReport(),
      analysisMode: "rules",
      now: new Date("2026-07-08T01:00:00.000Z")
    });
    report.metrics = {
      ...report.metrics,
      dataCompleteness: "partial",
      productCostRate: 0.4,
      totalCostRate: null,
      estimatedProfitRate: null,
      missingData: ["Amazon/FBA 费用待补齐"]
    };

    const text = formatAmazonDailyReportText(report);

    expect(text).toContain("产品成本占比 40.00%");
    expect(text).toContain("总成本占比 成本待补齐");
    expect(text).toContain("预估利润率 成本待补齐");
  });

  it("does not duplicate Business Reports sales across multiple ad targets for one ASIN", () => {
    const optimization = optimizationReport();
    optimization.precisionMetrics = optimization.precisionMetrics.map((item) => ({
      ...item,
      totalSales: 500,
      listingConversionRate: 0.1,
      dataCompleteness: "complete"
    }));
    const report = buildAmazonDailyReportFromData({
      snapshots: {
        config: defaultAmazonMonitorConfig,
        listings: [],
        adTargets: [],
        inventory: [],
        businessReports: [],
        runs: [],
        actions: []
      },
      recommendations: [],
      optimization,
      analysisMode: "rules",
      now: new Date("2026-07-08T01:00:00.000Z")
    });

    expect(report.metrics.totalSales).toBe(500);
    expect(report.metrics.totalAdSales).toBe(300);
    expect(report.metrics.acos).toBe(0.2);
    expect(report.metrics.tacos).toBe(0.12);
  });

  it("does not run the scheduler twice on the same day", () => {
    const due = shouldRunDailyReportScheduler({
      enabled: true,
      configured: true,
      sendTime: "09:00",
      now: new Date("2026-07-08T09:01:00"),
      alreadyRanToday: false
    });
    const duplicate = shouldRunDailyReportScheduler({
      enabled: true,
      configured: true,
      sendTime: "09:00",
      now: new Date("2026-07-08T09:02:00"),
      alreadyRanToday: true
    });

    expect(due).toBe(true);
    expect(duplicate).toBe(false);
  });

  it("retries only transient scheduler failures with bounded backoff", () => {
    expect(isTransientSchedulerFailure("飞书 Webhook 返回 HTTP 429: too many requests")).toBe(true);
    expect(isTransientSchedulerFailure("fetch failed: ECONNRESET")).toBe(true);
    expect(isTransientSchedulerFailure("Amazon 页面等待超时")).toBe(true);
    expect(isTransientSchedulerFailure("Amazon 登录态不可用：需要验证码")).toBe(false);
    expect(isTransientSchedulerFailure("ChromeDriver 主版本不匹配")).toBe(false);
    expect(isTransientSchedulerFailure("真实采集没有获得任何数据")).toBe(false);

    const now = new Date("2026-07-08T01:00:00.000Z");
    expect(nextSchedulerRetryAt(now, 1)).toBe("2026-07-08T01:05:00.000Z");
    expect(nextSchedulerRetryAt(now, 2)).toBe("2026-07-08T01:15:00.000Z");
    expect(nextSchedulerRetryAt(now, 3)).toBe("2026-07-08T02:00:00.000Z");
  });

  it("checks automatic report duplicates by date and store", () => {
    const id = `daily-report-store-test-${Date.now()}`;
    db.prepare(`
      INSERT INTO amazon_daily_reports (
        id, report_date, store_id, marketplace, source, data_window, analysis_mode, optimization_mode,
        metrics_json, threshold_violations_json, listing_alerts_json, inventory_alerts_json,
        ad_alerts_json, action_plan_json, automation_audit_json, markdown, feishu_status,
        feishu_message, created_at, sent_at
      ) VALUES (
        @id, '2099-01-01', 'store-a', 'Amazon US', 'manual', '2099-01-01',
        'rules', 'rules', '{}', '[]', '[]', '[]', '[]', '[]', '[]', '',
        'pending', '', '2099-01-01T00:00:00.000Z', NULL
      )
    `).run({ id });

    try {
      expect(hasReportForDate("2099-01-01", "store-a")).toBe(true);
      expect(hasReportForDate("2099-01-01", "store-b")).toBe(false);
      expect(getAmazonDailyReport(id)?.actionImpact).toMatchObject({
        storeId: "store-a",
        counts: { pending: 0, improved: 0, stable: 0, degraded: 0, confounded: 0 },
        reviews: []
      });
      expect(getAmazonDailyReport(id)?.dataQuality).toMatchObject({
        overall: "warning",
        capabilities: { liveBid: { status: "blocked" } }
      });
      expect(getAmazonDailyReport(id)?.keywordOpportunities).toMatchObject({
        storeId: "store-a",
        dataCompleteness: "missing",
        totalRows: 0,
        items: [],
        counts: { harvest: 0, "high-acos": 0, "conversion-gap": 0, waste: 0, "low-relevance": 0, observe: 0 }
      });
      expect(getAmazonDailyReport(id)?.conversionRootCauses).toMatchObject({
        storeId: "store-a",
        dataCompleteness: "missing",
        windowAlignment: "missing",
        items: [],
        counts: {
          "data-gap": 0,
          "availability-blocker": 0,
          "traffic-relevance": 0,
          "click-through-gap": 0,
          "listing-conversion-gap": 0,
          "profit-pressure": 0,
          "scale-ready": 0,
          observe: 0
        }
      });
    } finally {
      db.prepare("DELETE FROM amazon_daily_reports WHERE id = ?").run(id);
    }
  });

  it("refuses to generate a report for a store without scoped snapshots", async () => {
    await expect(runAmazonDailyReport({
      collect: false,
      sendFeishu: false,
      storeId: `empty-report-store-${Date.now()}`
    })).rejects.toThrow("没有可用于日报的运营快照");
  });

  it("generates an existing-snapshot report only for the requested store", async () => {
    const suffix = Date.now();
    const storeA = `daily-scope-a-${suffix}`;
    const storeB = `daily-scope-b-${suffix}`;
    const date = addDays(toTimeZoneDateOnly(new Date(), defaultAmazonMonitorConfig.marketplaceTimeZone), -defaultAmazonMonitorConfig.dataLagDays);
    await collectAmazonData({
      source: "manual",
      storeId: storeA,
      seedHistory: false,
      businessReports: [{ asin: "B0DAILY-A", sku: "SKU-A", date, sessions: 100, unitsOrdered: 5, orderedProductSales: 500 }],
      searchTermCsv: [
        "Start Date,End Date,Advertised ASIN,Advertised SKU,Campaign ID,Campaign Name,Ad Group Name,Targeting,Customer Search Term,Impressions,Clicks,Spend,7 Day Total Orders (#),7 Day Total Sales",
        `${date},${date},B0DAILY-A,SKU-A,campaign-a,Campaign A,Group A,rattan stools,profitable rattan stool,1000,20,20,2,200`
      ].join("\n")
    });
    await collectAmazonData({
      source: "manual",
      storeId: storeB,
      seedHistory: false,
      businessReports: [{ asin: "B0DAILY-B", sku: "SKU-B", date, sessions: 100, unitsOrdered: 9, orderedProductSales: 900 }]
    });

    const report = await runAmazonDailyReport({ collect: false, sendFeishu: false, storeId: storeA });

    expect(report.storeId).toBe(storeA);
    expect(report.metrics.totalSales).toBe(500);
    expect(report.collectionCoverage.decisionReady).toBe(false);
    expect(listAmazonDailyReports(storeA).find((item) => item.id === report.id)?.collectionCoverage).toEqual(report.collectionCoverage);
    expect(getAmazonDailyReport(report.id)?.dataQuality).toEqual(report.dataQuality);
    expect(report.keywordOpportunities.items[0]).toMatchObject({ searchTerm: "profitable rattan stool", kind: "harvest" });
    expect(getAmazonDailyReport(report.id)?.keywordOpportunities).toEqual(report.keywordOpportunities);
    expect(getAmazonDailyReport(report.id)?.conversionRootCauses).toEqual(report.conversionRootCauses);
  });

  it("records a structured data-quality violation in the report", () => {
    const dataQuality = buildAmazonDataQualityGate({
      storeId: "store-us",
      evaluatedAt: "2026-07-08T01:00:00.000Z",
      dataWindow: "2026-07-01 - 2026-07-07",
      snapshotCounts: { listing: 1, targeting: 1, inventory: 1, businessReport: 1 },
      coverage: { coverageStatus: "complete", decisionReady: true, missingRequiredKinds: [], missingOperationalKinds: [] },
      allRequiredFresh: true,
      freshnessMessage: "新鲜",
      allRequiredCoherent: true,
      batchMessage: "同批次",
      allRequiredReal: true,
      provenanceMessage: "ziniao-page",
      metricsConsistent: false,
      metricConsistencyMessage: "广告销售额 350.00 高于总销售额 300.00。",
      dataCompleteness: "complete",
      whatIfBlockers: ["广告销售额高于总销售额"]
    });
    const report = buildAmazonDailyReportFromData({
      snapshots: {
        config: defaultAmazonMonitorConfig,
        listings: [],
        adTargets: [],
        inventory: [],
        businessReports: [],
        runs: [],
        actions: []
      },
      recommendations: [],
      optimization: optimizationReport(),
      analysisMode: "rules",
      dataQuality,
      now: new Date("2026-07-08T01:00:00.000Z")
    });

    expect(report.thresholdViolations).toContain("数据质量 指标口径一致性：广告销售额 350.00 高于总销售额 300.00。");
    expect(report.markdown).toContain("What-if 阻断");
    expect(report.markdown).toContain("Live 竞价 阻断");
  });

  it("carries the effective store threshold violation into the saved daily report", async () => {
    const storeId = `daily-store-policy-${Date.now()}`;
    const asin = "B0DAILYPOLICY";
    const date = addDays(toTimeZoneDateOnly(new Date(), defaultAmazonMonitorConfig.marketplaceTimeZone), -defaultAmazonMonitorConfig.dataLagDays);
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
          sku: "SKU-DAILY-POLICY",
          targetId: "target-daily-policy",
          date,
          impressions: 1000,
          clicks: 20,
          spend: 50,
          orders: 5,
          sales: 250
        }],
        businessReports: [{
          storeId,
          asin,
          sku: "SKU-DAILY-POLICY",
          date,
          sessions: 100,
          unitsOrdered: 10,
          orderedProductSales: 500
        }]
      });

      const report = await runAmazonDailyReport({ collect: false, sendFeishu: false, storeId });
      const stored = getAmazonDailyReport(report.id);

      expect(report.thresholdViolations.join(" ")).toContain("广告成本占比 10.00% 超出 5.00%");
      expect(stored?.thresholdViolations).toContain("广告成本占比 10.00% 超出 5.00%");
      expect(report.thresholdViolations.join(" ")).not.toContain("90.00%");
    } finally {
      db.prepare("DELETE FROM amazon_metric_policies WHERE store_id = ?").run(storeId);
    }
  });

  it("starts AI diagnosis and ad optimization concurrently", async () => {
    const started: string[] = [];
    const modes: Array<boolean | undefined> = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const analysis = {
      mode: "api" as const,
      summary: "analysis",
      recommendations: [],
      keywordAssets: []
    };
    const optimization = optimizationReport();
    const pending = runDailyAnalysisAndOptimization("daily-concurrent", {
      analyze: async (_storeId, options) => {
        started.push("analysis");
        modes.push(options?.useProvider);
        await gate;
        return analysis;
      },
      optimize: async (_storeId, options) => {
        started.push("optimization");
        modes.push(options?.useProvider);
        await gate;
        return optimization;
      }
    });

    await Promise.resolve();
    expect(started).toEqual(["analysis", "optimization"]);
    expect(modes).toEqual([undefined, false]);
    release();
    await expect(pending).resolves.toEqual({ analysis, optimization });
  });

  it("falls back only the failed daily AI branch to local rules", async () => {
    const optimization = optimizationReport();
    const analysisCalls: Array<boolean | undefined> = [];
    const result = await runDailyAnalysisAndOptimization("daily-fallback", {
      analyze: async (_storeId, options) => {
        analysisCalls.push(options?.useProvider);
        if (options?.useProvider !== false) throw new Error("provider unavailable");
        return { mode: "rules", summary: "local", recommendations: [], keywordAssets: [] };
      },
      optimize: async () => optimization
    });

    expect(analysisCalls).toEqual([undefined, false]);
    expect(result.analysis.mode).toBe("rules");
    expect(result.optimization).toBe(optimization);
  });
});

function optimizationReport(): AmazonAdOptimizationReport {
  return {
    mode: "rules",
    summary: "report",
    dataWindow: "2026-07-07 - 2026-07-08",
    precisionMetrics: [
      {
        asin: "B0REPORT1",
        sku: "SKU-1",
        targetId: "kw-1",
        targetText: "rattan stool",
        matchType: "exact",
        state: "active",
        currentBid: 1,
        suggestedBid: 1.2,
        impressions: 1000,
        clicks: 20,
        ctr: 0.02,
        spend: 30,
        cpc: 1.5,
        orders: 2,
        sales: 100,
        totalSales: 100,
        salesShareRate: 0.3333,
        conversionRate: 0.1,
        listingConversionRate: null,
        acos: 0.3,
        tacos: 0.3,
        roas: 3.3333,
        productCost: 40,
        productCostRate: 0.4,
        adCostRate: 0.3,
        totalCostRate: 0.7,
        estimatedProfit: 30,
        estimatedProfitRate: 0.3,
        amazonFees: 0,
        otherCosts: 0,
        dataCompleteness: "complete",
        safeBidCeiling: 1,
        status: "over-limit",
        violations: ["广告成本占比 30.00% 超出上限 25.00%"]
      },
      {
        asin: "B0REPORT1",
        sku: "SKU-1",
        targetId: "kw-2",
        targetText: "counter height stool",
        matchType: "exact",
        state: "active",
        currentBid: 1,
        suggestedBid: 1.2,
        impressions: 1000,
        clicks: 30,
        ctr: 0.03,
        spend: 30,
        cpc: 1,
        orders: 3,
        sales: 200,
        totalSales: 200,
        salesShareRate: 0.6667,
        conversionRate: 0.1,
        listingConversionRate: null,
        acos: 0.15,
        tacos: 0.15,
        roas: 6.6667,
        productCost: 100,
        productCostRate: 0.5,
        adCostRate: 0.15,
        totalCostRate: 0.65,
        estimatedProfit: 70,
        estimatedProfitRate: 0.35,
        amazonFees: 0,
        otherCosts: 0,
        dataCompleteness: "complete",
        safeBidCeiling: 2,
        status: "ok",
        violations: []
      }
    ],
    bidAdjustments: [],
    keywordActions: [],
    conversionActions: [],
    budgetGuidance: [],
    sevenDayPlan: [],
    guardrails: [],
    missingData: []
  };
}

function keywordOpportunityResult(): AmazonKeywordOpportunityResult {
  return {
    storeId: "store-us",
    marketplace: "Amazon US",
    runId: "search-run-1",
    generatedAt: "2026-07-22T00:00:00.000Z",
    dataWindow: "2026-07-14 - 2026-07-20",
    reportWindowStatus: "exact",
    source: "csv",
    dataCompleteness: "complete",
    totalRows: 1,
    analyzedRows: 1,
    excludedRows: 0,
    summary: "分析 1/1 行 Search Term，形成 1 个关键词机会。",
    counts: { harvest: 0, "high-acos": 1, "conversion-gap": 0, waste: 0, "low-relevance": 0, observe: 0 },
    items: [{
      storeId: "store-us",
      asin: "B0REPORT1",
      sku: "SKU-1",
      searchTerm: "expensive rattan stool",
      kind: "high-acos",
      priority: "P1",
      confidence: "medium",
      impressions: 1000,
      clicks: 20,
      ctr: 0.02,
      spend: 60,
      cpc: 3,
      orders: 2,
      sales: 100,
      conversionRate: 0.1,
      acos: 0.6,
      roas: 1.666667,
      campaignCount: 1,
      targetingCount: 1,
      rowCount: 1,
      thresholds: {
        targetAcos: 0.3,
        breakEvenAcos: 0.42,
        minCtr: 0.02,
        minConversionRate: 0.08,
        minClicks: 10,
        minSpend: 10,
        minOrders: 2
      },
      evidence: "ACOS 60.00/100.00=60.00%（目标 30.00%）",
      recommendedAction: "人工检查相关性与利润边界，不自动改预算或否词。",
      requiresHumanConfirmation: true,
      autoApplyAllowed: false
    }],
    automationBoundary: "关键词动作全部需要人工确认，系统不自动执行。"
  };
}

function conversionRootCauseResult(): AmazonConversionRootCauseResult {
  return {
    storeId: "store-us",
    generatedAt: "2026-07-22T00:00:00.000Z",
    dataWindow: "2026-07-14 - 2026-07-20",
    windowAlignment: "aligned",
    dataCompleteness: "complete",
    summary: "形成 1 条转化根因候选：Listing 转化 1。",
    counts: {
      "data-gap": 0,
      "availability-blocker": 0,
      "traffic-relevance": 0,
      "click-through-gap": 0,
      "listing-conversion-gap": 1,
      "profit-pressure": 0,
      "scale-ready": 0,
      observe: 0
    },
    items: [{
      storeId: "store-us",
      asin: "B0REPORT1",
      sku: "SKU-1",
      source: "search-term",
      searchTerm: "expensive rattan stool",
      keywordKind: "conversion-gap",
      kind: "listing-conversion-gap",
      funnelStage: "conversion",
      priority: "P1",
      confidence: "medium",
      dataCompleteness: "complete",
      reviewEvidenceStatus: "not-collected",
      reviewEvidence: {
        status: "not-collected",
        dataWindow: "无 Review/Q&A 数据",
        theme: null,
        evidenceCount: 0,
        negativeCount: 0,
        confidence: "low",
        summary: "缺少持久化 Review/Q&A 证据。",
        quotes: []
      },
      issue: "点击后转化承接不足",
      evidence: ["广告 CVR 低于阈值", "缺少持久化 Review/Q&A 证据，转化根因仍需人工核对买家原话。"],
      recommendedActions: ["人工核对买家原话后优化 Listing。"],
      blockedActions: ["自动修改 Listing/图片"],
      metrics: {
        ctr: 0.02,
        adConversionRate: 0.04,
        listingConversionRate: 0.03,
        acos: 0.6,
        tacos: 0.2,
        spend: 60,
        sales: 100,
        sessions: 500,
        inventoryCoverageDays: 45
      },
      requiresHumanConfirmation: true,
      autoApplyAllowed: false
    }],
    missingEvidence: ["缺少持久化 Review/Q&A 证据，转化根因仍需人工核对买家原话。"],
    automationBoundary: "只生成候选，不自动执行。"
  };
}

function recommendation(priority: AmazonRecommendation["priority"], issue: string): AmazonRecommendation {
  return {
    id: `rec-${priority}-${issue}`,
    storeId: "report-store",
    type: priority === "P1" ? "inventory" : "ads",
    priority,
    asin: "B0REPORT1",
    sku: "SKU-1",
    issue,
    evidence: "evidence",
    recommendedAction: "人工确认后处理",
    expectedImpact: "impact",
    riskLevel: "中",
    allowAutoApply: false,
    requiresHumanConfirmation: true,
    ruleCode: "TEST",
    status: "open",
    sourceSnapshotId: "source-1",
    createdAt: "2026-07-08T00:00:00.000Z"
  };
}

function automationAction(): AmazonAutomationAction {
  return {
    id: "action-1",
    recommendationId: "rec-1",
    actionType: "bid-adjustment",
    status: "dry-run",
    originalValue: 1,
    newValue: 0.9,
    rule: "ADS_BID_GUARDED",
    beforeScreenshot: null,
    afterScreenshot: null,
    resultMessage: "dry-run only",
    operator: "test",
    createdAt: "2026-07-08T00:00:00.000Z",
    appliedAt: "2026-07-08T00:00:00.000Z"
  };
}

function degradedActionImpact(): AmazonActionImpactResult {
  return {
    storeId: "store-us",
    generatedAt: "2026-07-15T01:00:00.000Z",
    minimumPostDays: 2,
    maximumWindowDays: 7,
    summary: "复盘 1 条 Live 竞价动作：恶化 1。",
    counts: { pending: 0, improved: 0, stable: 0, degraded: 1, confounded: 0 },
    reviews: [{
      actionId: "impact-action-1",
      storeId: "store-us",
      asin: "B0REPORT1",
      sku: "SKU-1",
      targetId: "kw-1",
      targetText: "rattan stool",
      actionDate: "2026-07-10",
      direction: "increase",
      originalBid: 1,
      newBid: 1.05,
      status: "degraded",
      confidence: "medium",
      preWindow: {
        startDate: "2026-07-07",
        endDate: "2026-07-09",
        days: 3,
        impressions: 3_000,
        clicks: 60,
        orders: 6,
        spend: 60,
        sales: 300,
        averageDailySpend: 20,
        averageDailySales: 100,
        averageDailyOrders: 2,
        ctr: 0.02,
        conversionRate: 0.1,
        cpc: 1,
        acos: 0.2,
        roas: 5
      },
      postWindow: {
        startDate: "2026-07-11",
        endDate: "2026-07-13",
        days: 3,
        impressions: 3_300,
        clicks: 66,
        orders: 6,
        spend: 135,
        sales: 300,
        averageDailySpend: 45,
        averageDailySales: 100,
        averageDailyOrders: 2,
        ctr: 0.02,
        conversionRate: 0.090909,
        cpc: 2.045455,
        acos: 0.45,
        roas: 2.222222
      },
      deltas: {
        spendPerDayRate: 1.25,
        salesPerDayRate: 0,
        ordersPerDayRate: 0,
        ctrPoints: 0,
        conversionRatePoints: -0.009091,
        acosPoints: 0.25
      },
      evidence: ["加价后日均花费上涨，订单没有增长。"],
      recommendation: "建议人工评估回滚至 1.00；系统只生成回滚建议，不自动提交。",
      requiresHumanConfirmation: true,
      autoRollbackAllowed: false
    }],
    automationBoundary: "效果复盘只生成证据和人工回滚建议；系统不自动回滚、不自动再次调价。"
  };
}
