import { describe, expect, it } from "vitest";
import {
  buildAmazonReviewInsights,
  insertAmazonReviewSnapshots,
  parseAmazonReviewCsv,
  getAmazonReviewInsights
} from "../server/amazonReviewInsights";
import type { AmazonReviewSnapshot } from "../server/types";

const context = {
  runId: "review-run",
  storeId: "review-store",
  marketplace: "Amazon US",
  source: "csv" as const,
  collectedAt: "2026-07-29T00:00:00.000Z"
};

function review(overrides: Partial<AmazonReviewSnapshot> = {}): AmazonReviewSnapshot {
  return {
    id: overrides.id || `review-${Math.random()}`,
    runId: "review-run",
    storeId: "review-store",
    marketplace: "Amazon US",
    asin: "B0REVIEW1",
    sku: "SKU-1",
    evidenceId: overrides.evidenceId || `evidence-${Math.random()}`,
    kind: "review",
    rating: 2,
    title: "Poor quality",
    text: "The frame broke after one week",
    date: "2026-07-20",
    verifiedPurchase: true,
    rawJson: "{}",
    source: "csv",
    collectedAt: "2026-07-29T00:00:00.000Z",
    ...overrides
  };
}

describe("Amazon Review and Q&A evidence insights", () => {
  it("parses quoted reviews plus Q&A rows with traceable fields", () => {
    const parsed = parseAmazonReviewCsv([
      "ASIN,SKU,Review ID,Rating,Review Title,Review Body,Review Date,Verified Purchase,Question,Answer",
      'B0REVIEW1,SKU-1,R-1,2,"Poor, weak frame","It broke, after one week",2026-07-20,Yes,"Will it fit a 36 inch counter?","Yes, check the dimensions"'
    ].join("\n"), context);

    expect(parsed).toHaveLength(3);
    expect(parsed.map((item) => item.kind)).toEqual(["review", "qa-question", "qa-answer"]);
    expect(parsed[0]).toMatchObject({ asin: "B0REVIEW1", rating: 2, verifiedPurchase: true, text: "It broke, after one week" });
  });

  it("classifies repeated negative themes and raises evidence confidence deterministically", () => {
    const rows = [
      review({ evidenceId: "quality-1", text: "The frame broke after one week" }),
      review({ evidenceId: "quality-2", text: "Very flimsy quality and cracked quickly" }),
      review({ evidenceId: "quality-3", text: "Not durable, one leg broke" })
    ];
    const result = buildAmazonReviewInsights(rows, {
      storeId: "review-store",
      marketplace: "Amazon US",
      windowDays: 90,
      now: new Date("2026-07-29T00:00:00.000Z")
    });

    expect(result).toMatchObject({ totalEvidence: 3, asinCount: 1, dataCompleteness: "complete" });
    expect(result.items[0]).toMatchObject({ theme: "quality-durability", negativeCount: 3, confidence: "high", autoApplyAllowed: false, requiresHumanConfirmation: true });
    expect(result.items[0].quotes).toHaveLength(3);
  });

  it("deduplicates repeated evidence IDs by the latest collected snapshot", () => {
    const result = buildAmazonReviewInsights([
      review({ id: "old", evidenceId: "same-review", text: "Old quality text", collectedAt: "2026-07-28T00:00:00.000Z" }),
      review({ id: "new", evidenceId: "same-review", text: "Updated quality text", collectedAt: "2026-07-29T00:00:00.000Z" })
    ], {
      storeId: "review-store",
      windowDays: 90,
      now: new Date("2026-07-29T00:00:00.000Z")
    });

    expect(result.totalEvidence).toBe(1);
    expect(result.items[0].quotes[0].quote).toBe("Updated quality text");
  });

  it("excludes dated evidence outside the window and marks undated evidence partial", () => {
    const result = buildAmazonReviewInsights([
      review({ evidenceId: "old-review", date: "2025-01-01" }),
      review({ evidenceId: "undated-review", date: "", text: "Assembly instructions are unclear" })
    ], {
      storeId: "review-store",
      windowDays: 30,
      now: new Date("2026-07-29T00:00:00.000Z")
    });

    expect(result).toMatchObject({ totalEvidence: 1, undatedEvidence: 1, dataCompleteness: "partial" });
    expect(result.items[0].theme).toBe("assembly");
    expect(result.missingEvidence.join(" ")).toContain("缺少日期");
  });

  it("persists review evidence with store isolation", () => {
    const suffix = Date.now();
    const storeA = `review-a-${suffix}`;
    const storeB = `review-b-${suffix}`;
    insertAmazonReviewSnapshots([
      review({ id: `a-${suffix}`, evidenceId: `a-${suffix}`, storeId: storeA }),
      review({ id: `b-${suffix}`, evidenceId: `b-${suffix}`, storeId: storeB, asin: "B0OTHER" })
    ]);

    const result = getAmazonReviewInsights({ storeId: storeA, windowDays: 90, now: new Date("2026-07-29T00:00:00.000Z") });
    expect(result.totalEvidence).toBe(1);
    expect(result.items.every((item) => item.storeId === storeA)).toBe(true);
  });
});
