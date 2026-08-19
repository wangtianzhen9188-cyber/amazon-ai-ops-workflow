import { describe, expect, it } from "vitest";
import { collectAmazonData, defaultAmazonMonitorConfig, saveAmazonMetricPolicy } from "../server/amazonMonitor";
import { simulateAmazonStoreWhatIf, simulateAmazonWhatIf } from "../server/amazonWhatIf";
import { db } from "../server/db";
import type { AmazonMetricsSummary } from "../server/types";

function metrics(overrides: Partial<AmazonMetricsSummary> = {}): AmazonMetricsSummary {
  return {
    storeId: "what-if-store",
    marketplace: "Amazon US",
    windowDays: 7,
    windowStartDate: "2026-07-14",
    windowEndDate: "2026-07-20",
    attributionLagDays: 2,
    dataWindow: "2026-07-14 - 2026-07-20",
    totalSales: 1000,
    adSales: 400,
    adSpend: 120,
    impressions: 10_000,
    clicks: 200,
    adOrders: 20,
    sessions: 500,
    unitsOrdered: 40,
    cpc: 0.6,
    productCost: 200,
    amazonFees: 100,
    otherCosts: 20,
    totalCost: 440,
    estimatedProfit: 560,
    ctr: 0.02,
    adConversionRate: 0.1,
    listingConversionRate: 0.08,
    acos: 0.3,
    tacos: 0.12,
    roas: 3.3333,
    productCostRate: 0.2,
    totalCostRate: 0.44,
    estimatedProfitRate: 0.56,
    dataCompleteness: "complete",
    missingData: [],
    thresholdViolations: [],
    ...overrides
  };
}

describe("Amazon what-if simulator", () => {
  it("projects a complete-cost scenario without crossing configured limits", () => {
    const result = simulateAmazonWhatIf(metrics(), defaultAmazonMonitorConfig, {
      trafficDeltaPercent: 10,
      ctrDeltaPercent: 20,
      conversionDeltaPercent: 25,
      cpcDeltaPercent: 10
    });

    expect(result.status).toBe("within-threshold");
    expect(result.scenario).toMatchObject({
      impressions: 11_000,
      clicks: 264,
      orders: 33,
      adSpend: 174.24,
      adSales: 660,
      totalSales: 1260,
      ctr: 0.024,
      conversionRate: 0.125,
      cpc: 0.66,
      acos: 0.264,
      tacos: 0.1383,
      estimatedProfitRate: 0.5417
    });
    expect(result.delta).toEqual({ orders: 13, adSales: 260, totalSales: 260, adSpend: 54.24 });
    expect(result.violations).toEqual([]);
  });

  it("does not invent total cost or profit rates when exact costs are incomplete", () => {
    const result = simulateAmazonWhatIf(metrics({
      dataCompleteness: "partial",
      totalCostRate: null,
      estimatedProfitRate: null,
      missingData: ["缺少 Amazon/FBA 费用"]
    }), defaultAmazonMonitorConfig, {
      trafficDeltaPercent: 5,
      ctrDeltaPercent: 0,
      conversionDeltaPercent: 0,
      cpcDeltaPercent: 0
    });

    expect(result.status).toBe("cost-incomplete");
    expect(result.scenario.totalCostRate).toBeNull();
    expect(result.scenario.estimatedProfitRate).toBeNull();
    expect(result.assumptions.join(" ")).toContain("成本数据不完整");
  });

  it("reports CTR, CVR, ACOS and TACOS threshold violations", () => {
    const result = simulateAmazonWhatIf(metrics(), {
      ...defaultAmazonMonitorConfig,
      minCtr: 0.03,
      minConversionRate: 0.15,
      targetAcos: 0.2,
      maxAdCostPercent: 0.1
    }, {
      trafficDeltaPercent: 0,
      ctrDeltaPercent: 0,
      conversionDeltaPercent: 0,
      cpcDeltaPercent: 0
    });

    expect(result.status).toBe("over-limit");
    expect(result.violations.join(" ")).toContain("CTR");
    expect(result.violations.join(" ")).toContain("广告 CVR");
    expect(result.violations.join(" ")).toContain("ACOS");
    expect(result.violations.join(" ")).toContain("TACOS");
  });

  it("marks scenarios without an order and sales baseline as insufficient", () => {
    const result = simulateAmazonWhatIf(metrics({ adOrders: 0, adSales: 0, acos: null, roas: 0 }), defaultAmazonMonitorConfig, {
      trafficDeltaPercent: 20,
      ctrDeltaPercent: 20,
      conversionDeltaPercent: 20,
      cpcDeltaPercent: 20
    });

    expect(result.status).toBe("insufficient-data");
    expect(result.violations.join(" ")).toContain("广告订单");
    expect(result.scenario).toEqual(result.baseline);
    expect(result.delta).toEqual({ orders: 0, adSales: 0, totalSales: 0, adSpend: 0 });
  });

  it("blocks a scenario when attributed ad sales exceed total store sales", () => {
    const result = simulateAmazonWhatIf(metrics({ totalSales: 300, adSales: 400 }), defaultAmazonMonitorConfig, {
      trafficDeltaPercent: 10,
      ctrDeltaPercent: 10,
      conversionDeltaPercent: 10,
      cpcDeltaPercent: 10
    });

    expect(result.status).toBe("insufficient-data");
    expect(result.violations.join(" ")).toContain("广告销售额高于总销售额");
    expect(result.scenario).toEqual(result.baseline);
    expect(result.delta).toEqual({ orders: 0, adSales: 0, totalSales: 0, adSpend: 0 });
  });

  it("normalizes invalid and out-of-range percentages", () => {
    const result = simulateAmazonWhatIf(metrics(), defaultAmazonMonitorConfig, {
      trafficDeltaPercent: -500,
      ctrDeltaPercent: 500,
      conversionDeltaPercent: Number.NaN,
      cpcDeltaPercent: -10
    });

    expect(result.input).toMatchObject({
      storeId: "what-if-store",
      windowDays: 7,
      trafficDeltaPercent: -90,
      ctrDeltaPercent: 200,
      conversionDeltaPercent: 0,
      cpcDeltaPercent: -10
    });
  });

  it("uses the store policy rather than an ASIN override for a store scenario", async () => {
    const storeId = `what-if-store-policy-${Date.now()}`;
    const asin = "B0WHATIFPOLICY";
    saveAmazonMetricPolicy({ storeId, asin: "*", targetAcos: 0.15 });
    saveAmazonMetricPolicy({ storeId, asin, targetAcos: 0.9 });

    try {
      await collectAmazonData({
        source: "manual",
        storeId,
        seedHistory: false,
        adTargets: [{
          id: `${storeId}-ad`,
          storeId,
          asin,
          sku: "SKU-WHAT-IF",
          targetId: "target-what-if",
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
          sku: "SKU-WHAT-IF",
          date: "2026-07-08",
          sessions: 100,
          unitsOrdered: 10,
          orderedProductSales: 500
        }]
      });

      const result = simulateAmazonStoreWhatIf({
        storeId,
        windowDays: 7,
        trafficDeltaPercent: 0,
        ctrDeltaPercent: 0,
        conversionDeltaPercent: 0,
        cpcDeltaPercent: 0
      }, new Date("2026-07-10T20:00:00.000Z"));

      expect(result.status).toBe("over-limit");
      expect(result.violations.join(" ")).toContain("ACOS 20.00% 超出目标 15.00%");
      expect(result.violations.join(" ")).not.toContain("90.00%");
    } finally {
      db.prepare("DELETE FROM amazon_metric_policies WHERE store_id = ?").run(storeId);
    }
  });
});
