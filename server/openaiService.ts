import fs from "node:fs";
import OpenAI from "openai";
import { qualityToOpenAi, ratioToImageSize } from "./defaults";
import { getProviderConfig } from "./db";
import { buildAnalysisPrompt, buildMockAnalysis, buildMockPlans, buildPlanPrompt, composeImagePrompt } from "./prompt";
import type { ImagePlan, ProductAnalysis, ProductInput, ProviderConfig, WorkbenchSettings } from "./types";

const forcedMock = process.env.MOCK_OPENAI === "true";

export function getProviderRuntime() {
  const config = getProviderConfig();
  return {
    config,
    configured: Boolean(config.apiKey),
    mockMode: forcedMock || !config.apiKey
  };
}

export function isMockMode() {
  return getProviderRuntime().mockMode;
}

export function hasApiKey() {
  return getProviderRuntime().configured;
}

export type ProviderErrorKind = "authentication" | "permission" | "rate-limit" | "not-found" | "bad-request" | "transient" | "unknown";

export function classifyProviderError(error: unknown): { kind: ProviderErrorKind; retryable: boolean; message: string } {
  const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const nested = record.error && typeof record.error === "object" ? record.error as Record<string, unknown> : {};
  const status = Number(record.status || nested.status || 0);
  const code = String(record.code || nested.code || "").toLowerCase();
  const rawMessage = String(record.message || nested.message || error || "").toLowerCase();
  const contains = (pattern: RegExp) => pattern.test(`${code} ${rawMessage}`);

  if (status === 401 || contains(/invalid[_ -]?api[_ -]?key|authentication|unauthorized|鉴权|密钥/)) {
    return { kind: "authentication", retryable: false, message: "中转站鉴权失败，请检查 API Key。" };
  }
  if (status === 403 || contains(/permission|forbidden|无权限/)) {
    return { kind: "permission", retryable: false, message: "中转站拒绝访问，请检查账号或模型权限。" };
  }
  if (status === 429 || contains(/rate.?limit|too many requests|qps|qpm|限流/)) {
    return { kind: "rate-limit", retryable: true, message: "中转站触发频率限制，请降低并发后重试。" };
  }
  if (status === 404 || contains(/model[_ -]?not[_ -]?found|route[_ -]?not[_ -]?found|not found|不存在/)) {
    return { kind: "not-found", retryable: false, message: "中转站接口路径或模型不存在，请检查 Base URL 和模型名。" };
  }
  if (status === 400 || contains(/bad request|invalid request|参数|格式/)) {
    return { kind: "bad-request", retryable: false, message: "中转站不接受当前请求格式或模型参数。" };
  }
  if (status === 408 || status >= 500 || contains(/timeout|timed out|abort|econnreset|econnrefused|etimedout|eai_again|fetch failed|network|socket|temporar|超时|连接重置|服务暂时/)) {
    return { kind: "transient", retryable: true, message: "中转站暂时不可用或响应超时，已按有限重试策略处理。" };
  }
  return { kind: "unknown", retryable: false, message: "中转站请求失败，请检查接口配置和服务端运行日志。" };
}

export function createProviderClient(
  config: ProviderConfig,
  options: { maxRetries?: number; timeoutMs?: number } = {}
) {
  return new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    maxRetries: options.maxRetries ?? 2,
    timeout: options.timeoutMs ?? 120_000
  });
}

export async function analyzeProduct(input: ProductInput, referenceImagePath?: string | null): Promise<ProductAnalysis> {
  const runtime = getProviderRuntime();
  if (runtime.mockMode) {
    return buildMockAnalysis(input);
  }

  const content: Array<OpenAI.Chat.Completions.ChatCompletionContentPart> = [
    {
      type: "text",
      text: buildAnalysisPrompt(input)
    }
  ];

  if (referenceImagePath && fs.existsSync(referenceImagePath)) {
    const mime = referenceImagePath.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
    const b64 = fs.readFileSync(referenceImagePath).toString("base64");
    content.push({
      type: "image_url",
      image_url: {
        url: `data:${mime};base64,${b64}`,
        detail: "auto"
      }
    });
  }

  const response = await createProviderClient(runtime.config).chat.completions.create({
    model: runtime.config.textModel || input.settings.textModel,
    messages: [{ role: "user", content }],
    temperature: 0.3
  });

  return parseJson<ProductAnalysis>(response.choices[0]?.message?.content || "", buildMockAnalysis(input));
}

export async function planImages(
  analysis: ProductAnalysis,
  settings: WorkbenchSettings,
  count = 6
): Promise<ImagePlan[]> {
  const runtime = getProviderRuntime();
  if (runtime.mockMode) {
    return buildMockPlans(analysis, settings, count);
  }

  const response = await createProviderClient(runtime.config).chat.completions.create({
    model: runtime.config.textModel || settings.textModel,
    messages: [{ role: "user", content: buildPlanPrompt(analysis, settings, count) }],
    temperature: 0.5
  });

  const parsed = parseJson<Omit<ImagePlan, "id">[]>(response.choices[0]?.message?.content || "", []);
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return buildMockPlans(analysis, settings, count);
  }

  return parsed.slice(0, count).map((plan, index) => ({
    id: `plan-${index + 1}`,
    title: plan.title || `Plan ${index + 1}`,
    angle: plan.angle || "front view",
    composition: plan.composition || "center composition",
    productPlacement: plan.productPlacement || "product centered",
    background: plan.background || "clean ecommerce background",
    lighting: plan.lighting || "soft studio light",
    copywriting: plan.copywriting || "highlight key selling point",
    prompt: plan.prompt || analysis.heroPrompt,
    negativePrompt: plan.negativePrompt || analysis.negativePrompt
  }));
}

export async function generateImageAsset(
  plan: ImagePlan,
  settings: WorkbenchSettings
): Promise<{ b64: string; extension: "png" | "svg" }> {
  const runtime = getProviderRuntime();
  if (runtime.mockMode) {
    return {
      b64: createMockSvgBase64(plan, settings),
      extension: "svg"
    };
  }

  const result = await createProviderClient(runtime.config).images.generate({
    model: runtime.config.imageModel || settings.imageModel,
    prompt: composeImagePrompt(plan, settings),
    size: ratioToImageSize[settings.ratio] || "1024x1024",
    quality: qualityToOpenAi[settings.quality] || "medium",
    n: 1
  });

  const image = result.data?.[0];
  if (!image?.b64_json) {
    throw new Error("Image API did not return base64 image data");
  }
  return {
    b64: image.b64_json,
    extension: "png"
  };
}

export async function testProviderConnection(config?: ProviderConfig) {
  const runtimeConfig = config || getProviderConfig();
  if (!runtimeConfig.apiKey) {
    return {
      ok: false,
      message: "API Key is not configured"
    };
  }

  try {
    const response = await createProviderClient(runtimeConfig).chat.completions.create({
      model: runtimeConfig.textModel,
      messages: [{ role: "user", content: "Reply with OK only." }],
      temperature: 0
    });
    const text = response.choices[0]?.message?.content?.trim();
    return {
      ok: true,
      message: text ? `Connected: ${text}` : "Connected"
    };
  } catch (error) {
    const failure = classifyProviderError(error);
    return {
      ok: false,
      message: failure.message
    };
  }
}

export function buildChatCompletionRequest(model: string, content: string) {
  return {
    model,
    messages: [{ role: "user" as const, content }],
    temperature: 0.3
  };
}

function parseJson<T>(text: string | undefined, fallback: T): T {
  if (!text) {
    return fallback;
  }

  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const candidate = fenced || trimmed;

  try {
    return JSON.parse(candidate) as T;
  } catch {
    const firstBrace = candidate.indexOf("{");
    const firstBracket = candidate.indexOf("[");
    const start = firstBracket >= 0 && (firstBracket < firstBrace || firstBrace < 0) ? firstBracket : firstBrace;
    const end = candidate.lastIndexOf(candidate[start] === "[" ? "]" : "}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1)) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

function createMockSvgBase64(plan: ImagePlan, settings: WorkbenchSettings) {
  const safeTitle = escapeXml(plan.title);
  const safeCopy = escapeXml(plan.copywriting);
  const safePlatform = escapeXml(`${settings.platform} ${settings.visualStyle}`);
  const gradientId = `g${Buffer.from(plan.id).toString("hex").slice(0, 8)}`;
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
      <defs>
        <linearGradient id="${gradientId}" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0%" stop-color="#111827"/>
          <stop offset="48%" stop-color="#15343a"/>
          <stop offset="100%" stop-color="#0b0f17"/>
        </linearGradient>
        <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="24" stdDeviation="22" flood-color="#000" flood-opacity="0.45"/>
        </filter>
      </defs>
      <rect width="1024" height="1024" fill="url(#${gradientId})"/>
      <rect x="70" y="70" width="884" height="884" rx="32" fill="#f7fbf7" opacity="0.94"/>
      <circle cx="792" cy="214" r="96" fill="#10b981" opacity="0.18"/>
      <circle cx="218" cy="782" r="132" fill="#f59e0b" opacity="0.16"/>
      <g filter="url(#shadow)">
        <rect x="260" y="250" width="504" height="444" rx="68" fill="#ffffff"/>
        <rect x="324" y="330" width="376" height="240" rx="54" fill="#d7f4ec"/>
        <rect x="374" y="392" width="276" height="92" rx="46" fill="#10b981"/>
        <rect x="420" y="514" width="184" height="32" rx="16" fill="#0f766e" opacity="0.75"/>
      </g>
      <text x="512" y="154" text-anchor="middle" font-family="Arial, sans-serif" font-size="46" font-weight="700" fill="#111827">${safeTitle}</text>
      <text x="512" y="764" text-anchor="middle" font-family="Arial, sans-serif" font-size="36" font-weight="700" fill="#0f172a">${safeCopy}</text>
      <text x="512" y="824" text-anchor="middle" font-family="Arial, sans-serif" font-size="25" fill="#475569">${safePlatform}</text>
      <text x="512" y="878" text-anchor="middle" font-family="Arial, sans-serif" font-size="22" fill="#64748b">Test mode preview - configure API for real generation</text>
    </svg>
  `;

  return Buffer.from(svg).toString("base64");
}

function escapeXml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
