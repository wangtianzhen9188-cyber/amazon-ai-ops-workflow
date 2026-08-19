import { describe, expect, it } from "vitest";
import { databasePath } from "../server/db";
import { qualityToOpenAi, ratioToImageSize } from "../server/defaults";

describe("settings mapping", () => {
  it("maps UI ratios to supported image sizes", () => {
    expect(ratioToImageSize["1:1 正方形"]).toBe("1024x1024");
    expect(ratioToImageSize["3:4 竖图"]).toBe("1024x1536");
  });

  it("maps UI quality to image API quality", () => {
    expect(qualityToOpenAi["1K 标准"]).toBe("medium");
    expect(qualityToOpenAi["4K 超清"]).toBe("high");
  });

  it("uses an isolated in-memory database during tests", () => {
    expect(databasePath).toBe(":memory:");
  });
});
