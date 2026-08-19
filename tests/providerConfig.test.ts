import { describe, expect, it } from "vitest";
import { buildChatCompletionRequest } from "../server/openaiService";
import { maskApiKey, normalizeBaseURL, normalizeProviderConfig, toPublicProviderConfig } from "../server/providerConfig";

describe("provider config", () => {
  it("normalizes base URL and preserves existing key when input key is empty", () => {
    const config = normalizeProviderConfig(
      {
        baseURL: "https://example.com/v1///",
        apiKey: "",
        textModel: "text-model",
        imageModel: "image-model"
      },
      {
        providerType: "openai-compatible",
        baseURL: "https://old.example/v1",
        apiKey: "sk-existing-key",
        textModel: "old-text",
        imageModel: "old-image"
      }
    );

    expect(config.baseURL).toBe("https://example.com/v1");
    expect(config.apiKey).toBe("sk-existing-key");
    expect(config.textModel).toBe("text-model");
  });

  it("masks provider API keys for public responses", () => {
    const publicConfig = toPublicProviderConfig({
      providerType: "openai-compatible",
      baseURL: normalizeBaseURL("https://api.example.com/v1/"),
      apiKey: "sk-1234567890",
      textModel: "gpt-test",
      imageModel: "image-test"
    });

    expect(publicConfig.apiKeyConfigured).toBe(true);
    expect(publicConfig.apiKeyMasked).toBe(maskApiKey("sk-1234567890"));
    expect(publicConfig.apiKeyMasked).not.toContain("123456");
  });

  it("builds an OpenAI-compatible chat completion payload", () => {
    expect(buildChatCompletionRequest("gpt-test", "hello")).toEqual({
      model: "gpt-test",
      messages: [{ role: "user", content: "hello" }],
      temperature: 0.3
    });
  });
});
