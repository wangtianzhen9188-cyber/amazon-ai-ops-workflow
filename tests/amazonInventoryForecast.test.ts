import { describe, expect, it } from "vitest";
import { buildAmazonDailyReportFromData } from "../server/amazonDailyReport";
import {
  buildAmazonInventoryForecast,
  buildRuleRecommendations,
  defaultAmazonMonitorConfig
} from "../server/amazonMonitor";
import { addDays } from "../server/dateUtils";
import type {
  AmazonAdOptimizationReport,
  AmazonBusinessReportSnapshot,
  AmazonInventorySnapshot,
  AmazonSnapshotsResult
} from "../server/types";

const now = new Date("2026-07-20T20:00:00.000Z");
const windowEndDate = "2026-07-18";
const config = { ...defaultAmazonMonitorConfig, dataLagDays: 2 };

function inventory(
  asin: string,
  sku: string,
  overrides: Partial<AmazonInventorySnapshot> = {}
): AmazonInventorySnapshot {
  return {
    id: `inventory-${asin}`,
    runId: "forecast-run",
    storeId: "forecast-store",
    marketplace: "Amazon US",
    asin,
    sku,
    available: 40,
    reserved: 0,
    inbound: 20,
    dailySales: 3,
    leadTimeDays: 10,
    purchaseCost: 20,
    coverageDays: 20,
    estimatedStockoutDate: "2026-07-30",
    cashTied: 800,
    riskLevel: "P1",
    rawJson: "{}",
    source: "manual",
    screenshotPath: null,
    collectedAt: "2026-07-20T19:00:00.000Z",
    ...overrides
  };
}

function businessRows(
  asin: string,
  sku: string,
  unitsByOldestDate: number[]
): AmazonBusinessReportSnapshot[] {
  const firstDate = addDays(windowEndDate, 1 - unitsByOldestDate.length);
  return unitsByOldestDate.map((units, index) => ({
    id: `business-${asin}-${index}`,
    runId: `business-run-${index}`,
    storeId: "forecast-store",
    marketplace: "Amazon US",
    asin,
    sku,
    date: addDays(firstDate, index),
    sessions: units * 20,
    pageViews: units * 24,
    buyBoxPercent: 0.95,
    unitsOrdered: units,
    unitSessionPercent: 0.05,
    orderedProductSales: units * 100,
    totalOrderItems: units,
    amazonFees: units * 20,
    otherCosts: 0,
    rawJson: JSON.stringify({ _tokenlinkDailyDate: true }),
    source: "manual",
    collectedAt: `2026-07-20T${String(index).padStart(2, "0")}:00:00.000Z`
  }));
}

function snapshots(
  inventoryItems: AmazonInventorySnapshot[],
  reports: AmazonBusinessReportSnapshot[]
): AmazonSnapshotsResult {
  return {
    config,
    listings: [],
    adTargets: [],
    inventory: inventoryItems,
    businessReports: reports,
    runs: [],
    actions: []
  };
}

function emptyOptimization(): AmazonAdOptimizationReport {
  return {
    mode: "rules",
    summary: "库存预测日报测试",
    dataWindow: "2026-07-05 - 2026-07-18",
    precisionMetrics: [],
    bidAdjustments: [],
    keywordActions: [],
    conversionActions: [],
    budgetGuidance: [],
    sevenDayPlan: [],
    guardrails: [],
    missingData: []
  };
}

describe("amazon inventory forecast", () => {
  it("calculates demand, coverage, stockout, reorder date and quantity from a complete 14-day window", () => {
    const source = snapshots(
      [inventory("B0FORECAST1", "SKU-1")],
      businessRows("B0FORECAST1", "SKU-1", Array(14).fill(4))
    );
    const result = buildAmazonInventoryForecast(source, 14, now);
    const item = result.items[0];

    expect(result.dataWindow).toBe("2026-07-05 - 2026-07-18");
    expect(item).toMatchObject({
      reportedDailySales: 3,
      observedDailyDemand: 4,
      recent7DailyDemand: 4,
      forecastDailyDemand: 4,
      observedDays: 14,
      recentObservedDays: 7,
      velocityTrendPercent: 0,
      availableCoverageDays: 10,
      totalCoverageDays: 15,
      projectedStockoutDate: "2026-07-30",
      recommendedOrderDate: "2026-07-06",
      recommendedReorderQuantity: 36,
      targetCoverageDays: 24,
      riskLevel: "P0",
      confidence: "high",
      requiresHumanConfirmation: true
    });
    expect(item.missingData).toEqual([]);
  });

  it("uses the recent seven-day demand when sales accelerate", () => {
    const source = snapshots(
      [inventory("B0FORECAST2", "SKU-2", { available: 90, inbound: 0 })],
      businessRows("B0FORECAST2", "SKU-2", [...Array(7).fill(2), ...Array(7).fill(6)])
    );
    const item = buildAmazonInventoryForecast(source, 14, now).items[0];

    expect(item.observedDailyDemand).toBe(4);
    expect(item.recent7DailyDemand).toBe(6);
    expect(item.forecastDailyDemand).toBe(6);
    expect(item.velocityTrendPercent).toBe(2);
    expect(item.availableCoverageDays).toBe(15);
    expect(item.riskLevel).toBe("P1");
  });

  it("marks incomplete Business Reports as low confidence without hiding the partial forecast", () => {
    const source = snapshots(
      [inventory("B0FORECAST3", "SKU-3", { dailySales: 2 })],
      businessRows("B0FORECAST3", "SKU-3", Array(5).fill(4))
    );
    const item = buildAmazonInventoryForecast(source, 14, now).items[0];

    expect(item.forecastDailyDemand).toBe(4);
    expect(item.confidence).toBe("low");
    expect(item.missingData.join(" ")).toContain("5/14");
    expect(item.requiresHumanConfirmation).toBe(true);
  });

  it("does not invent dates or reorder quantities when effective demand is unavailable", () => {
    const source = snapshots(
      [inventory("B0FORECAST4", "SKU-4", { dailySales: 0 })],
      businessRows("B0FORECAST4", "SKU-4", Array(14).fill(0))
    );
    const item = buildAmazonInventoryForecast(source, 14, now).items[0];

    expect(item.forecastDailyDemand).toBeNull();
    expect(item.availableCoverageDays).toBeNull();
    expect(item.projectedStockoutDate).toBeNull();
    expect(item.recommendedOrderDate).toBeNull();
    expect(item.recommendedReorderQuantity).toBeNull();
    expect(item.riskLevel).toBe("UNKNOWN");
    expect(item.missingData.join(" ")).toContain("缺少有效日销");
  });

  it("classifies normal and overstock inventory without granting automation", () => {
    const source = snapshots(
      [
        inventory("B0FORECAST5", "SKU-5", { available: 80, inbound: 0, dailySales: 2 }),
        inventory("B0FORECAST6", "SKU-6", { available: 300, inbound: 0, dailySales: 2 })
      ],
      [
        ...businessRows("B0FORECAST5", "SKU-5", Array(14).fill(2)),
        ...businessRows("B0FORECAST6", "SKU-6", Array(14).fill(2))
      ]
    );
    const result = buildAmazonInventoryForecast(source, 14, now);

    expect(result.items.find((item) => item.asin === "B0FORECAST5")?.riskLevel).toBe("P2");
    expect(result.items.find((item) => item.asin === "B0FORECAST6")?.riskLevel).toBe("P1");
    expect(result.items.every((item) => item.requiresHumanConfirmation)).toBe(true);
  });

  it("adds forecast risks to the daily report as human-only inventory tasks", () => {
    const source = snapshots(
      [inventory("B0FORECAST7", "SKU-7")],
      businessRows("B0FORECAST7", "SKU-7", Array(14).fill(4))
    );
    const recommendations = buildRuleRecommendations(source, config, now);
    const forecastRisk = recommendations.find((item) => item.ruleCode === "INVENTORY_FORECAST_STOCKOUT");

    expect(forecastRisk).toMatchObject({
      type: "inventory",
      priority: "P0",
      allowAutoApply: false,
      requiresHumanConfirmation: true
    });
    expect(forecastRisk?.evidence).toContain("预测日销 4");

    const report = buildAmazonDailyReportFromData({
      snapshots: source,
      recommendations,
      optimization: emptyOptimization(),
      analysisMode: "rules",
      now
    });
    expect(report.inventoryAlerts.some((item) => item.ruleCode === "INVENTORY_FORECAST_STOCKOUT")).toBe(true);
    expect(report.inventoryAlerts.every((item) => !item.allowAutoApply && item.requiresHumanConfirmation)).toBe(true);
    expect(report.markdown).toContain("建议下单日");
  });
});
