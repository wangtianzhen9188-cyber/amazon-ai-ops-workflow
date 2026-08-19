import { describe, expect, it } from "vitest";
import { defaultWorkflowControl, normalizeWorkflowControl } from "../server/workflowControl";

describe("workflow control", () => {
  it("normalizes boolean-like enabled values", () => {
    expect(normalizeWorkflowControl({ enabled: false }).enabled).toBe(false);
    expect(normalizeWorkflowControl({ enabled: "off" }).enabled).toBe(false);
    expect(normalizeWorkflowControl({ enabled: "enabled" }).enabled).toBe(true);
    expect(normalizeWorkflowControl({ enabled: 0 }).enabled).toBe(false);
  });

  it("falls back to current values when input is invalid", () => {
    const fallback = { ...defaultWorkflowControl, enabled: false, updatedBy: "operator" };
    const normalized = normalizeWorkflowControl({ enabled: "invalid", updatedBy: "" }, fallback);

    expect(normalized.enabled).toBe(false);
    expect(normalized.updatedBy).toBe("operator");
  });
});
