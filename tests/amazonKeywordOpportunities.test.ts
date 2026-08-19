import { describe, expect, it } from "vitest";
import { buildAmazonKeywordOpportunityMatrix } from "../server/amazonKeywordOpportunities";
import { defaultAmazonMonitorConfig } from "../server/amazonMonitor";
import type { AmazonMonitorConfig, AmazonSearchTermSnapshot } from "../server/types";

function searchTerm(overrides: Partial<AmazonSearchTermSnapshot> = {}): AmazonSearchTermSnapshot {
  return {
    id: overrides.id || `search-${Math.random()}`,
    runId: "run-latest",
    storeId: "keyword-store",
    marketplace: "Amazon US",
    asin: "B0KEYWORD1",
    sku: "SKU-1",
    campaignId: "campaign-1",
    campaignName: "Campaign 1",
    adGroupName: "Ad Group 1",
    targeting: "rattan stools",
    matchType: "Broad",
    searchTerm: "rattan counter stools",
    startDate: "2026-07-14",
    endDate: "2026-07-20",
    impressions: 1000,
    clicks: 20,
    spend: 20,
    orders: 2,
    sales: 100,
    rawJson: "{}",
    source: "csv",
    collectedAt: "2026-07-21T08:00:00.000Z",
    ...overrides
  };
}

function build(rows: AmazonSearchTermSnapshot[], configs: Record<string, Partial<AmazonMonitorConfig>> = {}) {
  return buildAmazonKeywordOpportunityMatrix(rows, {
    storeId: "keyword-store",
    marketplace: "Amazon US",
    now: new Date("2026-07-22T00:00:00.000Z"),
    resolveConfig: (_storeId, asin) => ({ ...defaultAmazonMonitorConfig, ...(configs[asin] || {}) })
  });
}

describe("Amazon Search Term keyword opportunity matrix", () => {
  it("aggregates the same normalized search term across campaigns", () => {
    const result = build([
      searchTerm({
        id: "aggregate-1",
        campaignId: "campaign-1",
        targeting: "rattan stools",
        searchTerm: "Rattan Counter Stools",
        impressions: 600,
        clicks: 30,
        spend: 12,
        orders: 2,
        sales: 100
      }),
      searchTerm({
        id: "aggregate-2",
        campaignId: "campaign-2",
        campaignName: "Campaign 2",
        targeting: "counter stools",
        searchTerm: "  rattan   counter stools ",
        impressions: 400,
        clicks: 20,
        spend: 8,
        orders: 3,
        sales: 100
      })
    ]);

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      impressions: 1000,
      clicks: 50,
      spend: 20,
      orders: 5,
      sales: 200,
      campaignCount: 2,
      targetingCount: 2,
      rowCount: 2,
      ctr: 0.05,
      conversionRate: 0.1,
      acos: 0.1,
      roas: 10,
      kind: "harvest"
    });
  });

  it("uses only the newest traceable collection batch", () => {
    const result = build([
      searchTerm({
        id: "old-row",
        runId: "run-old",
        searchTerm: "old search term",
        collectedAt: "2026-07-20T08:00:00.000Z"
      }),
      searchTerm({
        id: "new-row",
        runId: "run-new",
        searchTerm: "new search term",
        collectedAt: "2026-07-21T08:00:00.000Z"
      })
    ]);

    expect(result.runId).toBe("run-new");
    expect(result.totalRows).toBe(1);
    expect(result.items.map((item) => item.searchTerm)).toEqual(["new search term"]);
  });

  it("selects the dominant report window and marks excluded rows as partial", () => {
    const result = build([
      searchTerm({ id: "window-main-1", searchTerm: "main one" }),
      searchTerm({ id: "window-main-2", searchTerm: "main two" }),
      searchTerm({
        id: "window-other",
        searchTerm: "overlapping old window",
        startDate: "2026-07-07",
        endDate: "2026-07-13"
      })
    ]);

    expect(result.reportWindowStatus).toBe("mixed");
    expect(result.dataWindow).toBe("2026-07-14 - 2026-07-20");
    expect(result.dataCompleteness).toBe("partial");
    expect(result.totalRows).toBe(3);
    expect(result.analyzedRows).toBe(2);
    expect(result.excludedRows).toBe(1);
    expect(result.items.map((item) => item.searchTerm)).not.toContain("overlapping old window");
  });

  it("classifies harvest, high ACOS, conversion gap, waste, low relevance, and observe", () => {
    const result = build([
      searchTerm({ id: "kind-harvest", searchTerm: "harvest", impressions: 1000, clicks: 50, spend: 20, orders: 5, sales: 200 }),
      searchTerm({ id: "kind-high-acos", searchTerm: "high acos", impressions: 1000, clicks: 30, spend: 60, orders: 2, sales: 100 }),
      searchTerm({ id: "kind-gap", searchTerm: "conversion gap", impressions: 1000, clicks: 20, spend: 8, orders: 1, sales: 80 }),
      searchTerm({ id: "kind-waste", searchTerm: "waste", impressions: 2000, clicks: 20, spend: 20, orders: 0, sales: 0 }),
      searchTerm({ id: "kind-low", searchTerm: "low relevance", impressions: 1000, clicks: 5, spend: 4, orders: 0, sales: 0 }),
      searchTerm({ id: "kind-observe", searchTerm: "observe", impressions: 100, clicks: 1, spend: 1, orders: 0, sales: 0 })
    ]);
    const byTerm = Object.fromEntries(result.items.map((item) => [item.searchTerm, item.kind]));

    expect(byTerm).toEqual({
      "harvest": "harvest",
      "high acos": "high-acos",
      "conversion gap": "conversion-gap",
      "waste": "waste",
      "low relevance": "low-relevance",
      "observe": "observe"
    });
    expect(result.counts).toEqual({
      harvest: 1,
      "high-acos": 1,
      "conversion-gap": 1,
      waste: 1,
      "low-relevance": 1,
      observe: 1
    });
  });

  it("keeps every keyword action human-only", () => {
    const result = build([
      searchTerm({ id: "boundary-harvest", searchTerm: "harvest", impressions: 1000, clicks: 50, spend: 20, orders: 5, sales: 200 }),
      searchTerm({ id: "boundary-waste", searchTerm: "waste", impressions: 2000, clicks: 20, spend: 20, orders: 0, sales: 0 })
    ]);

    expect(result.items.every((item) => item.requiresHumanConfirmation)).toBe(true);
    expect(result.items.some((item) => item.autoApplyAllowed)).toBe(false);
    expect(result.automationBoundary).toContain("不自动执行");
  });

  it("resolves ASIN-level thresholds independently", () => {
    const result = build([
      searchTerm({ id: "policy-a", asin: "B0STRICT", sku: "SKU-A", searchTerm: "same metrics strict", impressions: 1000, clicks: 20, spend: 25, orders: 2, sales: 100 }),
      searchTerm({ id: "policy-b", asin: "B0DEFAULT", sku: "SKU-B", searchTerm: "same metrics default", impressions: 1000, clicks: 20, spend: 25, orders: 2, sales: 100 })
    ], {
      B0STRICT: { targetAcos: 0.15, breakEvenAcos: 0.2 }
    });
    const strict = result.items.find((item) => item.asin === "B0STRICT");
    const standard = result.items.find((item) => item.asin === "B0DEFAULT");

    expect(strict).toMatchObject({ kind: "high-acos", thresholds: { targetAcos: 0.15, breakEvenAcos: 0.2 } });
    expect(standard).toMatchObject({ kind: "harvest", thresholds: { targetAcos: 0.3, breakEvenAcos: 0.42 } });
  });
});
