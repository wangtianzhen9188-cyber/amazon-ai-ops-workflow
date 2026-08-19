import { describe, expect, it } from "vitest";
import { buildAmazonConversionRootCauseMatrix } from "../server/amazonConversionRootCauses";
import { buildAmazonReviewInsights } from "../server/amazonReviewInsights";
import type {
  AmazonAsinDiagnostic,
  AmazonAsinDiagnosticSignal,
  AmazonAsinDiagnosticsResult,
  AmazonKeywordOpportunity,
  AmazonKeywordOpportunityKind,
  AmazonKeywordOpportunityResult,
  AmazonReviewSnapshot
} from "../server/types";

const generatedAt = "2026-07-29T00:00:00.000Z";
const dataWindow = "2026-07-14 - 2026-07-20";

function keyword(
  kind: AmazonKeywordOpportunityKind,
  overrides: Partial<AmazonKeywordOpportunity> = {}
): AmazonKeywordOpportunity {
  const suffix = overrides.asin || kind;
  return {
    storeId: "root-store",
    asin: `B0-${suffix}`,
    sku: `SKU-${suffix}`,
    searchTerm: `term ${kind}`,
    kind,
    priority: kind === "waste" ? "P1" : "P2",
    confidence: "high",
    impressions: 1_000,
    clicks: 40,
    ctr: 0.04,
    spend: 20,
    cpc: 0.5,
    orders: 4,
    sales: 200,
    conversionRate: 0.1,
    acos: 0.1,
    roas: 10,
    campaignCount: 1,
    targetingCount: 1,
    rowCount: 1,
    thresholds: {
      targetAcos: 0.3,
      breakEvenAcos: 0.42,
      minCtr: 0.0035,
      minConversionRate: 0.08,
      minClicks: 12,
      minSpend: 20,
      minOrders: 2
    },
    evidence: "完整 Search Term 原子指标",
    recommendedAction: "人工复核",
    requiresHumanConfirmation: true,
    autoApplyAllowed: false,
    ...overrides
  };
}

function signal(
  code: string,
  category: AmazonAsinDiagnosticSignal["category"],
  priority: AmazonAsinDiagnosticSignal["priority"] = "P1"
): AmazonAsinDiagnosticSignal {
  return {
    code,
    category,
    priority,
    issue: `${code} issue`,
    evidence: `${code} evidence`,
    recommendedAction: `${code} action`,
    requiresHumanConfirmation: true
  };
}

function diagnostic(overrides: Partial<AmazonAsinDiagnostic> = {}): AmazonAsinDiagnostic {
  const asin = overrides.asin || "B0-observe";
  return {
    storeId: "root-store",
    asin,
    sku: overrides.sku ?? `SKU-${asin.replace(/^B0-/, "")}`,
    windowDays: 7,
    dataWindow,
    sessions: 500,
    unitsOrdered: 50,
    totalSales: 2_000,
    listingConversionRate: 0.1,
    adImpressions: 1_000,
    adClicks: 40,
    adOrders: 4,
    adSpend: 20,
    adSales: 200,
    ctr: 0.04,
    adConversionRate: 0.1,
    cpc: 0.5,
    acos: 0.1,
    tacos: 0.01,
    roas: 10,
    productCostRate: 0.2,
    totalCostRate: 0.45,
    estimatedProfitRate: 0.55,
    listingStatus: "active",
    buyBoxStatus: "won",
    imageCount: 7,
    aplusStatus: "active",
    inventoryCoverageDays: 45,
    inventoryRiskLevel: "P2",
    dataCompleteness: "complete",
    missingData: [],
    thresholds: {
      targetAcos: 0.3,
      maxProductCostPercent: 0.35,
      maxAdCostPercent: 0.15,
      maxTotalCostPercent: 0.7,
      minCtr: 0.0035,
      minConversionRate: 0.08
    },
    status: "healthy",
    signals: [],
    ...overrides
  };
}

function keywordResult(items: AmazonKeywordOpportunity[], window = dataWindow): AmazonKeywordOpportunityResult {
  return {
    storeId: "root-store",
    marketplace: "Amazon US",
    runId: "run-root",
    generatedAt,
    dataWindow: window,
    reportWindowStatus: "exact",
    source: "csv",
    dataCompleteness: items.length ? "complete" : "missing",
    totalRows: items.length,
    analyzedRows: items.length,
    excludedRows: 0,
    summary: "keyword summary",
    counts: {
      harvest: 0,
      "high-acos": 0,
      "conversion-gap": 0,
      waste: 0,
      "low-relevance": 0,
      observe: 0
    },
    items,
    automationBoundary: "human only"
  };
}

function diagnosticResult(diagnostics: AmazonAsinDiagnostic[], window = dataWindow): AmazonAsinDiagnosticsResult {
  return {
    storeId: "root-store",
    generatedAt,
    windowDays: 7,
    dataWindow: window,
    summary: "diagnostic summary",
    diagnostics,
    signalCounts: { P0: 0, P1: 0, P2: 0 },
    automationBoundary: "human only"
  };
}

function reviewEvidenceResult(sku = "SKU-CVR") {
  const rows = ["r1", "r2", "r3"].map((evidenceId, index): AmazonReviewSnapshot => ({
    id: `id-${evidenceId}`,
    runId: "review-run",
    storeId: "root-store",
    marketplace: "Amazon US",
    asin: "B0-CVR",
    sku,
    evidenceId,
    kind: "review",
    rating: 2,
    title: "Assembly problem",
    text: `Assembly instructions are unclear and screw ${index + 1} does not align`,
    date: `2026-07-${18 + index}`,
    verifiedPurchase: true,
    rawJson: "{}",
    source: "csv",
    collectedAt: generatedAt
  }));
  return buildAmazonReviewInsights(rows, {
    storeId: "root-store",
    marketplace: "Amazon US",
    windowDays: 30,
    now: new Date(generatedAt)
  });
}

describe("Amazon conversion root cause candidate matrix", () => {
  it("classifies all eight candidate kinds and gives availability blockers precedence", () => {
    const definitions = [
      { asin: "availability", keywordKind: "observe" as const, signals: [signal("ASIN_BUY_BOX_LOST", "buy-box", "P0")], expected: "availability-blocker" },
      { asin: "traffic", keywordKind: "waste" as const, signals: [], expected: "traffic-relevance" },
      { asin: "click", keywordKind: "observe" as const, signals: [signal("ASIN_CTR_BELOW_TARGET", "traffic")], expected: "click-through-gap" },
      { asin: "conversion", keywordKind: "conversion-gap" as const, signals: [signal("LISTING_CVR_BELOW_TARGET", "conversion")], expected: "listing-conversion-gap" },
      { asin: "profit", keywordKind: "high-acos" as const, signals: [signal("ASIN_ACOS_ABOVE_TARGET", "ads")], expected: "profit-pressure" },
      { asin: "scale", keywordKind: "harvest" as const, signals: [], expected: "scale-ready" },
      { asin: "gap", keywordKind: "harvest" as const, signals: [signal("ASIN_DATA_INCOMPLETE", "data")], completeness: "partial" as const, expected: "data-gap" },
      { asin: "observe", keywordKind: "observe" as const, signals: [], expected: "observe" }
    ];
    const keywords = definitions.map((item) => keyword(item.keywordKind, {
      asin: `B0-${item.asin}`,
      sku: `SKU-${item.asin}`,
      searchTerm: `term ${item.asin}`
    }));
    const diagnostics = definitions.map((item) => diagnostic({
      asin: `B0-${item.asin}`,
      sku: `SKU-${item.asin}`,
      dataCompleteness: item.completeness || "complete",
      signals: item.signals,
      status: item.signals.length ? "warning" : "healthy"
    }));
    const result = buildAmazonConversionRootCauseMatrix(keywordResult(keywords), diagnosticResult(diagnostics));
    const kinds = Object.fromEntries(result.items.map((item) => [item.searchTerm, item.kind]));

    for (const item of definitions) expect(kinds[`term ${item.asin}`]).toBe(item.expected);
    expect(result.counts["availability-blocker"]).toBe(1);
    expect(result.items.find((item) => item.searchTerm === "term availability")?.priority).toBe("P0");
  });

  it("caps listing conversion confidence at medium without Review evidence", () => {
    const item = keyword("conversion-gap", { asin: "B0-CVR", sku: "SKU-CVR" });
    const result = buildAmazonConversionRootCauseMatrix(
      keywordResult([item]),
      diagnosticResult([diagnostic({ asin: "B0-CVR", sku: "SKU-CVR", signals: [signal("LISTING_CVR_BELOW_TARGET", "conversion")] })])
    );

    expect(result.items[0]).toMatchObject({ kind: "listing-conversion-gap", confidence: "medium", reviewEvidenceStatus: "not-collected" });
    expect(result.items[0].evidence.join(" ")).toContain("Review/Q&A");
  });

  it("raises listing conversion confidence only with three matched negative reviews", () => {
    const result = buildAmazonConversionRootCauseMatrix(
      keywordResult([keyword("conversion-gap", { asin: "B0-CVR", sku: "SKU-CVR" })]),
      diagnosticResult([diagnostic({ asin: "B0-CVR", sku: "SKU-CVR", signals: [signal("LISTING_CVR_BELOW_TARGET", "conversion")] })]),
      new Date(generatedAt),
      reviewEvidenceResult()
    );

    expect(result.items[0]).toMatchObject({
      kind: "listing-conversion-gap",
      confidence: "high",
      reviewEvidenceStatus: "corroborated",
      reviewEvidence: { theme: "assembly", negativeCount: 3, evidenceCount: 3 }
    });
    expect(result.items[0].evidence.join(" ")).toContain("买家原话[r1]");
    expect(result.items[0].autoApplyAllowed).toBe(false);
  });

  it("does not attach Review evidence from another SKU variant", () => {
    const result = buildAmazonConversionRootCauseMatrix(
      keywordResult([keyword("conversion-gap", { asin: "B0-CVR", sku: "SKU-CVR" })]),
      diagnosticResult([diagnostic({ asin: "B0-CVR", sku: "SKU-CVR", signals: [signal("LISTING_CVR_BELOW_TARGET", "conversion")] })]),
      new Date(generatedAt),
      reviewEvidenceResult("SKU-OTHER")
    );

    expect(result.items[0]).toMatchObject({ confidence: "medium", reviewEvidenceStatus: "no-match" });
    expect(result.items[0].reviewEvidence.quotes).toEqual([]);
  });

  it("does not cross-match different SKUs under the same ASIN", () => {
    const result = buildAmazonConversionRootCauseMatrix(
      keywordResult([keyword("harvest", { asin: "B0-VARIANT", sku: "SKU-A" })]),
      diagnosticResult([diagnostic({ asin: "B0-VARIANT", sku: "SKU-B" })])
    );

    expect(result.items).toHaveLength(2);
    expect(result.items.find((item) => item.source === "search-term")).toMatchObject({ sku: "SKU-A", kind: "data-gap" });
    expect(result.items.find((item) => item.source === "asin-diagnostic")).toMatchObject({ sku: "SKU-B", kind: "observe" });
  });

  it("uses ASIN fallback only when SKU is missing and the candidate is unique", () => {
    const result = buildAmazonConversionRootCauseMatrix(
      keywordResult([keyword("harvest", { asin: "B0-NOSKU", sku: "" })]),
      diagnosticResult([diagnostic({ asin: "B0-NOSKU", sku: "SKU-ONLY" })])
    );

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ source: "search-term", kind: "scale-ready" });
  });

  it("marks mixed windows partial and refuses deterministic attribution", () => {
    const result = buildAmazonConversionRootCauseMatrix(
      keywordResult([keyword("observe")], "2026-07-14 - 2026-07-20"),
      diagnosticResult([diagnostic()], "2026-07-07 - 2026-07-13")
    );

    expect(result).toMatchObject({ windowAlignment: "mixed", dataCompleteness: "partial" });
    expect(result.missingEvidence.join(" ")).toContain("窗口不一致");
  });

  it("falls back to ASIN diagnostics when Search Term data is absent", () => {
    const result = buildAmazonConversionRootCauseMatrix(
      keywordResult([]),
      diagnosticResult([diagnostic({ asin: "B0-ASIN-ONLY", sku: "SKU-ASIN-ONLY", signals: [signal("ASIN_INVENTORY_P0", "inventory", "P0")] })])
    );

    expect(result.items[0]).toMatchObject({ source: "asin-diagnostic", kind: "availability-blocker", priority: "P0" });
    expect(result.windowAlignment).toBe("missing");
  });

  it("keeps every root cause action human-only", () => {
    const result = buildAmazonConversionRootCauseMatrix(
      keywordResult([keyword("waste")]),
      diagnosticResult([diagnostic({ asin: "B0-waste", sku: "SKU-waste" })])
    );

    expect(result.items.every((item) => item.requiresHumanConfirmation)).toBe(true);
    expect(result.items.some((item) => item.autoApplyAllowed)).toBe(false);
    expect(result.automationBoundary).toContain("不授予任何新的竞价自动资格");
  });
});
