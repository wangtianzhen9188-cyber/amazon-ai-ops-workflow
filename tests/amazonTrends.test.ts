import { describe, expect, it } from "vitest";
import { collectAmazonData, defaultAmazonMonitorConfig, saveAmazonMetricPolicy } from "../server/amazonMonitor";
import { buildAmazonTrendAnalysis, getAmazonTrendAnalysis } from "../server/amazonTrends";
import { db } from "../server/db";
import type { AmazonMetricsSummary } from "../server/types";

function metrics(overrides: Partial<AmazonMetricsSummary> = {}): AmazonMetricsSummary {
  return {
    storeId: "trend-store",
    marketplace: "Amazon US",
    windowDays: 7,
    windowStartDate: "2026-07-14",
    windowEndDate: "2026-07-20",
    attributionLagDays: 2,
    dataWindow: "2026-07-14 - 2026-07-20",
    totalSales: 1000,
    adSales: 400,
    adSpend: 100,
    impressions: 10_000,
    clicks: 300,
    adOrders: 30,
    sessions: 500,
    unitsOrdered: 50,
    cpc: 0.33,
    productCost: 200,
    amazonFees: 100,
    otherCosts: 20,
    totalCost: 420,
    estimatedProfit: 580,
    ctr: 0.03,
    adConversionRate: 0.1,
    listingConversionRate: 0.1,
    acos: 0.25,
    tacos: 0.1,
    roas: 4,
    productCostRate: 0.2,
    totalCostRate: 0.42,
    estimatedProfitRate: 0.58,
    dataCompleteness: "complete",
    missingData: [],
    thresholdViolations: [],
    ...overrides
  };
}

describe("Amazon cross-period trends", () => {
  it("flags spend growth with falling sales and conversion as declining", () => {
    const previous = metrics({ dataWindow: "2026-07-07 - 2026-07-13" });
    const current = metrics({
      dataWindow: "2026-07-14 - 2026-07-20",
      totalSales: 700,
      adSales: 200,
      adSpend: 150,
      clicks: 150,
      adOrders: 7,
      ctr: 0.015,
      adConversionRate: 0.0467,
      listingConversionRate: 0.05,
      acos: 0.75,
      tacos: 0.2143,
      roas: 1.3333
    });
    const result = buildAmazonTrendAnalysis([{ windowDays: 7, current, previous }], defaultAmazonMonitorConfig, "2026-07-23T00:00:00.000Z");
    const codes = result.signals.map((item) => item.code);

    expect(result.status).toBe("declining");
    expect(codes).toContain("SPEND_UP_SALES_DOWN");
    expect(codes).toContain("SALES_DECLINE");
    expect(codes).toContain("CTR_DECLINE");
    expect(codes).toContain("AD_CVR_DECLINE");
    expect(codes).toContain("LISTING_CVR_DECLINE");
    expect(codes).toContain("ACOS_DETERIORATION");
    expect(result.signals.every((item) => item.requiresHumanConfirmation)).toBe(true);
  });

  it("marks controlled sales growth as an improvement opportunity", () => {
    const previous = metrics({ adSpend: 120, adOrders: 25, acos: 0.3, roas: 3.3333 });
    const current = metrics({ totalSales: 1200, adSales: 500, adSpend: 100, adOrders: 35, acos: 0.2, tacos: 0.0833, roas: 5 });
    const result = buildAmazonTrendAnalysis([{ windowDays: 7, current, previous }], defaultAmazonMonitorConfig);

    expect(result.status).toBe("improving");
    expect(result.signals).toHaveLength(1);
    expect(result.signals[0]).toMatchObject({ code: "CONTROLLED_GROWTH", priority: "P2", requiresHumanConfirmation: true });
  });

  it("does not invent a trend when the previous period has no comparable data", () => {
    const previous = metrics({
      totalSales: 0,
      adSales: 0,
      adSpend: 0,
      impressions: 0,
      clicks: 0,
      adOrders: 0,
      sessions: 0,
      unitsOrdered: 0,
      cpc: null,
      dataCompleteness: "missing",
      missingData: ["缺少上一期报表"]
    });
    const result = buildAmazonTrendAnalysis([{ windowDays: 7, current: metrics(), previous }], defaultAmazonMonitorConfig);

    expect(result.status).toBe("insufficient-data");
    expect(result.signals).toEqual([]);
    expect(result.windows[0].missingData.join(" ")).toContain("上一期");
  });

  it("keeps change rate unknown when a non-zero current value has a zero baseline", () => {
    const previous = metrics({ adSpend: 0 });
    const result = buildAmazonTrendAnalysis([{ windowDays: 7, current: metrics({ adSpend: 100 }), previous }], defaultAmazonMonitorConfig);
    const adSpend = result.windows[0].metrics.find((item) => item.key === "adSpend");

    expect(adSpend?.changeRate).toBeNull();
  });

  it("uses adjacent non-overlapping periods with the configured attribution lag", async () => {
    const storeId = `trend-window-${Date.now()}`;
    await collectAmazonData({
      source: "manual",
      storeId,
      seedHistory: false,
      adTargets: [
        { id: `${storeId}-current`, storeId, targetId: "target-current", date: "2026-07-08", impressions: 1000, clicks: 30, spend: 30, orders: 3, sales: 300 },
        { id: `${storeId}-previous`, storeId, targetId: "target-previous", date: "2026-07-01", impressions: 800, clicks: 20, spend: 20, orders: 2, sales: 200 }
      ],
      businessReports: [
        { storeId, asin: "B0TREND", sku: "SKU-TREND", date: "2026-07-08", sessions: 100, unitsOrdered: 5, orderedProductSales: 500 },
        { storeId, asin: "B0TREND", sku: "SKU-TREND", date: "2026-07-01", sessions: 80, unitsOrdered: 4, orderedProductSales: 400 }
      ]
    });

    const result = getAmazonTrendAnalysis(storeId, new Date("2026-07-10T20:00:00.000Z"));
    const sevenDay = result.windows.find((item) => item.windowDays === 7);

    expect(sevenDay?.currentWindow).toBe("2026-07-02 - 2026-07-08");
    expect(sevenDay?.previousWindow).toBe("2026-06-25 - 2026-07-01");
    expect(sevenDay?.status).not.toBe("insufficient-data");
  });

  it("uses the store policy rather than an ASIN override for trend thresholds", async () => {
    const storeId = `trend-store-policy-${Date.now()}`;
    const asin = "B0TRENDPOLICY";
    saveAmazonMetricPolicy({ storeId, asin: "*", minCtr: 0.04 });
    saveAmazonMetricPolicy({ storeId, asin, minCtr: 0.001 });

    try {
      await collectAmazonData({
        source: "manual",
        storeId,
        seedHistory: false,
        adTargets: [
          { id: `${storeId}-current`, storeId, asin, sku: "SKU-TREND-POLICY", targetId: "target-current", date: "2026-07-08", impressions: 1000, clicks: 30, spend: 30, orders: 3, sales: 300 },
          { id: `${storeId}-previous`, storeId, asin, sku: "SKU-TREND-POLICY", targetId: "target-previous", date: "2026-07-01", impressions: 800, clicks: 50, spend: 40, orders: 5, sales: 400 }
        ],
        businessReports: [
          { storeId, asin, sku: "SKU-TREND-POLICY", date: "2026-07-08", sessions: 100, unitsOrdered: 5, orderedProductSales: 500 },
          { storeId, asin, sku: "SKU-TREND-POLICY", date: "2026-07-01", sessions: 100, unitsOrdered: 5, orderedProductSales: 500 }
        ]
      });

      const result = getAmazonTrendAnalysis(storeId, new Date("2026-07-10T20:00:00.000Z"));
      const ctrSignal = result.signals.find((item) => item.code === "CTR_DECLINE" && item.windowDays === 7);

      expect(ctrSignal?.evidence).toContain("最低阈值 4.00%");
      expect(ctrSignal?.evidence).not.toContain("0.10%");
    } finally {
      db.prepare("DELETE FROM amazon_metric_policies WHERE store_id = ?").run(storeId);
    }
  });
});
