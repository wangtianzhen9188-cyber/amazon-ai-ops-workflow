import { describe, expect, it } from "vitest";
import { buildAmazonListingCopyPrompt, buildRuleListingCopy } from "../server/amazonListingCopy";
import type { AmazonListingCopyInput } from "../server/types";

const sampleInput: AmazonListingCopyInput = {
  productInfo: {
    asin: "B0TEST1234",
    productName: "High Back Rattan Bar Stool",
    marketplace: "Amazon US",
    targetPrice: "$129.99",
    productCost: "$45",
    category: "Patio Furniture",
    lifecycleStage: "new launch"
  },
  listingCurrent: {
    title: "Rattan Bar Stools Set of 2 Counter Height Chairs",
    bullets: "Durable frame\nEasy assembly\nComfortable seat",
    description: "High back rattan bar stools for kitchen island.",
    aplus: ""
  },
  brandName: "TestHome",
  productType: "Rattan Bar Stool Set",
  targetAudience: "Home kitchen island and dining counter shoppers",
  useCases: "Kitchen island, dining counter, covered patio",
  productFacts: "Set of 2 chairs with rattan backrest, metal frame, and upholstered seat.",
  material: "Rattan backrest, metal frame, upholstered seat",
  dimensions: "24 inch seat height",
  color: "Natural and beige",
  packageIncludes: "2 chairs, hardware kit, instruction sheet",
  compatibility: "Counter-height kitchen islands",
  certifications: "",
  primaryKeywords: ["rattan bar stools", "counter height bar stools"],
  secondaryKeywords: ["kitchen island chairs", "high back stools", "easy assembly"],
  backendKeywords: ["woven stool", "patio chair", "dining island seating"],
  forbiddenTerms: ["best", "perfect", "guaranteed", "free shipping", "cure", "treat"],
  competitorBrands: ["Nike", "Ikea"],
  complianceNotes: "No competitor brands or unverified certifications."
};

describe("amazon listing copy", () => {
  it("builds a strict listing prompt with Amazon safety boundaries", () => {
    const prompt = buildAmazonListingCopyPrompt(sampleInput);

    expect(prompt).toContain("严格 JSON");
    expect(prompt).toContain("title 不超过 75 字符");
    expect(prompt).toContain("竞品品牌");
    expect(prompt).toContain("backendSearchTerms");
  });

  it("generates five compliant listing elements from rules mode", () => {
    const result = buildRuleListingCopy(sampleInput);

    expect(result.mode).toBe("rules");
    expect(result.draft.title.length).toBeLessThanOrEqual(75);
    expect(result.draft.bullets).toHaveLength(5);
    expect(result.draft.bullets.every((item) => item.length <= 220)).toBe(true);
    expect(Buffer.byteLength(result.draft.backendSearchTerms, "utf8")).toBeLessThanOrEqual(249);
    expect(result.draft.productDetails.length).toBeGreaterThanOrEqual(5);
    expect(result.keywordPlacements.some((item) => item.placement === "title")).toBe(true);
    expect(result.humanReviewRequired).toBe(true);
  });

  it("blocks risky claims and competitor brands from final copy", () => {
    const result = buildRuleListingCopy({
      ...sampleInput,
      productFacts: "Best guaranteed cure for back pain with Nike style comfort.",
      primaryKeywords: ["best rattan bar stools", "Nike kitchen chair"],
      competitorBrands: ["Nike"]
    });
    const fullDraft = [
      result.draft.title,
      ...result.draft.bullets,
      result.draft.description,
      result.draft.backendSearchTerms
    ].join(" ");

    expect(fullDraft).not.toMatch(/\b(best|guaranteed|cure|Nike)\b/i);
    expect(result.keywordPlacements.some((item) => item.keyword.includes("Nike") && item.placement === "unused")).toBe(true);
    expect(result.complianceChecks.some((item) => item.field === "ip" && item.requiresHumanConfirmation)).toBe(true);
  });
});
