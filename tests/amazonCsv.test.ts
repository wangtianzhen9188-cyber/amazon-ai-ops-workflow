import { describe, expect, it } from "vitest";
import { getAmazonCsvCoreCoverage } from "../src/amazonCsv";

describe("Amazon CSV core coverage", () => {
  it("requires all four decision reports before enabling collection", () => {
    expect(getAmazonCsvCoreCoverage({
      listingCsv: "listing",
      targetingCsv: "targeting",
      inventoryCsv: "inventory",
      businessReportCsv: ""
    })).toEqual({ count: 3, total: 4, ready: false });
  });

  it("ignores whitespace-only report content", () => {
    expect(getAmazonCsvCoreCoverage({
      listingCsv: "listing",
      targetingCsv: "targeting",
      inventoryCsv: "inventory",
      businessReportCsv: "  \n  "
    }).ready).toBe(false);
  });

  it("marks the CSV workflow ready when all core reports are present", () => {
    expect(getAmazonCsvCoreCoverage({
      listingCsv: "listing",
      targetingCsv: "targeting",
      inventoryCsv: "inventory",
      businessReportCsv: "business"
    })).toEqual({ count: 4, total: 4, ready: true });
  });
});
