// @vitest-environment node
import { describe, expect, it } from "vitest";
import { classifyProviderError, createProviderClient } from "../server/openaiService";

describe("provider resilience", () => {
  it("classifies authentication and permission failures as non-retryable", () => {
    expect(classifyProviderError({ status: 401, message: "invalid_api_key" })).toMatchObject({ kind: "authentication", retryable: false });
    expect(classifyProviderError({ status: 403, message: "forbidden" })).toMatchObject({ kind: "permission", retryable: false });
  });

  it("classifies rate limits and upstream timeouts as retryable", () => {
    expect(classifyProviderError({ status: 429, message: "rate limit" })).toMatchObject({ kind: "rate-limit", retryable: true });
    expect(classifyProviderError({ status: 503, message: "upstream timeout" })).toMatchObject({ kind: "transient", retryable: true });
  });

  it("classifies model and request errors without exposing raw details", () => {
    const missing = classifyProviderError({ status: 404, message: "model_not_found: private-model-name" });
    const invalid = classifyProviderError({ status: 400, message: "invalid request with secret payload" });

    expect(missing).toMatchObject({ kind: "not-found", retryable: false });
    expect(invalid).toMatchObject({ kind: "bad-request", retryable: false });
    expect(missing.message).not.toContain("private-model-name");
    expect(invalid.message).not.toContain("secret payload");
  });

  it("uses bounded retries and timeout for every compatible provider client", () => {
    const client = createProviderClient({
      providerType: "openai-compatible",
      baseURL: "https://example.invalid/v1",
      apiKey: "test-key",
      textModel: "test-text",
      imageModel: "test-image"
    });

    expect(client.maxRetries).toBe(2);
    expect(client.timeout).toBe(120_000);
  });

  it("allows workflows to enforce a shorter no-retry provider budget", () => {
    const client = createProviderClient({
      providerType: "openai-compatible",
      baseURL: "https://example.invalid/v1",
      apiKey: "test-key",
      textModel: "test-text",
      imageModel: "test-image"
    }, { maxRetries: 0, timeoutMs: 90_000 });

    expect(client.maxRetries).toBe(0);
    expect(client.timeout).toBe(90_000);
  });
});
