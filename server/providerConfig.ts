import type { ProviderConfig, PublicProviderConfig } from "./types";

export const defaultProviderConfig: ProviderConfig = {
  providerType: "openai-compatible",
  baseURL: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
  apiKey: process.env.OPENAI_API_KEY || "",
  textModel: process.env.OPENAI_TEXT_MODEL || "gpt-5.5",
  imageModel: process.env.OPENAI_IMAGE_MODEL || "gpt-image-2"
};

export function normalizeBaseURL(value: string | undefined) {
  const baseURL = (value || defaultProviderConfig.baseURL).trim();
  return baseURL.replace(/\/+$/, "");
}

export function normalizeProviderConfig(value: Partial<ProviderConfig>, existing?: ProviderConfig): ProviderConfig {
  return {
    providerType: "openai-compatible",
    baseURL: normalizeBaseURL(value.baseURL || existing?.baseURL),
    apiKey: value.apiKey && value.apiKey.trim().length > 0 ? value.apiKey.trim() : existing?.apiKey || "",
    textModel: (value.textModel || existing?.textModel || defaultProviderConfig.textModel).trim(),
    imageModel: (value.imageModel || existing?.imageModel || defaultProviderConfig.imageModel).trim()
  };
}

export function toPublicProviderConfig(config: ProviderConfig): PublicProviderConfig {
  return {
    providerType: config.providerType,
    baseURL: config.baseURL,
    apiKeyConfigured: config.apiKey.length > 0,
    apiKeyMasked: maskApiKey(config.apiKey),
    textModel: config.textModel,
    imageModel: config.imageModel
  };
}

export function maskApiKey(apiKey: string) {
  if (!apiKey) {
    return "";
  }
  if (apiKey.length <= 8) {
    return `${apiKey.slice(0, 2)}****${apiKey.slice(-2)}`;
  }
  return `${apiKey.slice(0, 6)}****${apiKey.slice(-4)}`;
}
