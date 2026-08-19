import { describe, expect, it } from "vitest";
import { buildAmazonAuditPrompt, buildMockAmazonAuditReport } from "../server/amazonAudit";
import type { AmazonAuditInput } from "../server/types";

const sampleInput: AmazonAuditInput = {
  productInfo: {
    asin: "B0TEST1234",
    productName: "High Back Rattan Bar Stool",
    marketplace: "Amazon US",
    targetPrice: "$129.99",
    productCost: "$45",
    category: "Patio Furniture",
    lifecycleStage: "新品上架前"
  },
  competitors: [
    { asin: "B0COMP1", price: "$139.99", rating: "4.4", reviewCount: "520", url: "", notes: "图片有尺寸图和场景图" },
    { asin: "B0COMP2", price: "$119.99", rating: "4.2", reviewCount: "310", url: "", notes: "差评提到安装困难" },
    { asin: "B0COMP3", price: "$149.99", rating: "4.6", reviewCount: "900", url: "", notes: "A+ 有对比模块" }
  ],
  listingCurrent: {
    title: "Rattan Bar Stools Set of 2 Counter Height Chairs",
    bullets: "Durable frame\nEasy assembly\nComfortable seat",
    description: "High back rattan bar stools for kitchen island.",
    aplus: ""
  },
  reviews: [
    { sourceAsin: "B0COMP2", rating: "2", text: "hard to assemble and instructions are unclear", date: "2026-06-01" },
    { sourceAsin: "B0COMP1", rating: "3", text: "smaller than expected", date: "2026-06-05" },
    { sourceAsin: "B0COMP3", rating: "1", text: "arrived damaged package", date: "2026-06-07" }
  ],
  ppcSearchTerms: [
    { term: "rattan bar stools", impressions: 1000, clicks: 40, spend: 55, orders: 0, sales: 0 },
    { term: "counter height bar stools", impressions: 800, clicks: 25, spend: 35, orders: 3, sales: 390 },
    { term: "cheap office chair", impressions: 300, clicks: 12, spend: 15, orders: 0, sales: 0 }
  ],
  inventory: {
    available: 80,
    dailySales: 5,
    inbound: 50,
    leadTimeDays: 35,
    purchaseCost: 45
  }
};

describe("amazon audit", () => {
  it("builds a strict JSON prompt with human confirmation boundary", () => {
    const prompt = buildAmazonAuditPrompt(sampleInput);

    expect(prompt).toContain("严格 JSON");
    expect(prompt).toContain("requiresHumanConfirmation");
    expect(prompt).toContain("必须由人工执行");
    expect(prompt).toContain("B0TEST1234");
  });

  it("returns all module tables and action plan rows from mock mode", () => {
    const report = buildMockAmazonAuditReport(sampleInput);

    expect(report.summary.missingInputs).toEqual([]);
    expect(report.competitor_audit).toHaveLength(3);
    expect(report.review_painpoints.length).toBeGreaterThanOrEqual(3);
    expect(report.keyword_map.length).toBeGreaterThanOrEqual(7);
    expect(report.image_aplus_brief.length).toBeGreaterThanOrEqual(8);
    expect(report.action_plan.length).toBeGreaterThan(0);
    expect(report.action_plan.every((row) => row.requiresHumanConfirmation === true)).toBe(true);
  });

  it("classifies PPC waste and inventory stockout risk", () => {
    const report = buildMockAmazonAuditReport(sampleInput);

    expect(report.ppc_cleanup.some((row) => row.searchTerm === "rattan bar stools" && row.type === "高花费无转化")).toBe(true);
    expect(report.inventory_risk[0].riskLevel).toBe("P0 断货风险");
    expect(report.action_plan.some((row) => String(row.issue).includes("PPC 异常"))).toBe(true);
    expect(report.action_plan.some((row) => String(row.issue).includes("断货风险"))).toBe(true);
  });

  it("does not invent conclusions when required inputs are missing", () => {
    const report = buildMockAmazonAuditReport({
      ...sampleInput,
      productInfo: { ...sampleInput.productInfo, asin: "", productName: "" },
      competitors: [],
      reviews: [],
      ppcSearchTerms: [],
      inventory: { available: 0, dailySales: 0, inbound: 0, leadTimeDays: 0, purchaseCost: 0 }
    });

    expect(report.summary.missingInputs).toContain("自己 ASIN");
    expect(report.summary.missingInputs).toContain("Review/Q&A");
    expect(report.competitor_audit[0].competitorAsin).toBe("缺少竞品");
    expect(report.ppc_cleanup[0].type).toBe("资料缺失");
    expect(report.action_plan.some((row) => row.priority === "P0" && String(row.issue).includes("缺少资料"))).toBe(true);
  });
});
