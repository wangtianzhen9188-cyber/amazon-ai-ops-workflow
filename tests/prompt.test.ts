import { describe, expect, it } from "vitest";
import { defaultSettings } from "../server/defaults";
import { buildAnalysisPrompt, buildMockAnalysis, buildMockPlans, composeImagePrompt } from "../server/prompt";

describe("prompt helpers", () => {
  it("builds an analysis prompt with product and localization context", () => {
    const prompt = buildAnalysisPrompt({
      title: "便携榨汁杯",
      sellingPoints: "无线便携，易清洗",
      settings: defaultSettings
    });

    expect(prompt).toContain("便携榨汁杯");
    expect(prompt).toContain("无线便携");
    expect(prompt).toContain("Amazon");
    expect(prompt).toContain("严格 JSON");
  });

  it("creates mock analysis and multiple image plans", () => {
    const analysis = buildMockAnalysis({
      title: "桌面小风扇",
      sellingPoints: "静音，长续航，强风力",
      settings: defaultSettings
    });
    const plans = buildMockPlans(analysis, defaultSettings, 4);

    expect(analysis.coreSellingPoints).toContain("静音");
    expect(plans).toHaveLength(4);
    expect(plans[0].prompt).toContain("桌面小风扇");
  });

  it("composes final image prompt with platform rules", () => {
    const analysis = buildMockAnalysis({
      title: "护眼台灯",
      sellingPoints: "柔光，无频闪",
      settings: defaultSettings
    });
    const plan = buildMockPlans(analysis, defaultSettings, 1)[0];
    const prompt = composeImagePrompt(plan, defaultSettings);

    expect(prompt).toContain("电商平台：Amazon");
    expect(prompt).toContain("适合电商主图");
  });
});
