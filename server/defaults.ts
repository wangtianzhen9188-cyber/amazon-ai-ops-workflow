import type { WorkbenchSettings } from "./types";

export const defaultSettings: WorkbenchSettings = {
  language: "简体中文",
  country: "美国",
  platform: "Amazon",
  ratio: "1:1 正方形",
  quality: "1K 标准",
  visualStyle: "亚马逊合规",
  taskStyle: "Amazon Listing 体检",
  density: "L2 标准卖点",
  batchSize: 9,
  concurrency: 5,
  delayRangeMs: [4000, 8000],
  textModel: process.env.OPENAI_TEXT_MODEL || "gpt-5.5",
  imageModel: process.env.OPENAI_IMAGE_MODEL || "gpt-image-2"
};

export const settingsOptions = {
  ratio: ["1:1 正方形", "3:4 竖图", "4:3 横图", "16:9 横图"],
  quality: ["1K 标准", "2K 高清", "4K 超清"],
  language: ["简体中文", "繁体中文", "English"],
  country: ["美国", "英国", "德国", "加拿大", "日本"],
  platform: ["Amazon"],
  visualStyle: ["亚马逊合规", "白底主图", "场景副图", "A+ 模块"],
  taskStyle: ["Amazon Listing 体检", "Review 痛点挖掘", "PPC 搜索词清洗", "合规初筛"],
  density: ["L1 少量卖点", "L2 标准卖点", "L3 高密信息"]
};

export function normalizeWorkbenchSettings(value: Partial<WorkbenchSettings> = {}): WorkbenchSettings {
  return {
    ...defaultSettings,
    ...value,
    language: pickOption(value.language, settingsOptions.language, defaultSettings.language),
    country: pickOption(value.country, settingsOptions.country, defaultSettings.country),
    platform: pickOption(value.platform, settingsOptions.platform, defaultSettings.platform),
    ratio: pickOption(value.ratio, settingsOptions.ratio, defaultSettings.ratio),
    quality: pickOption(value.quality, settingsOptions.quality, defaultSettings.quality),
    visualStyle: pickOption(value.visualStyle, settingsOptions.visualStyle, defaultSettings.visualStyle),
    taskStyle: pickOption(value.taskStyle, settingsOptions.taskStyle, defaultSettings.taskStyle),
    density: pickOption(value.density, settingsOptions.density, defaultSettings.density),
    batchSize: clampInt(value.batchSize, defaultSettings.batchSize, 1, 24),
    concurrency: clampInt(value.concurrency, defaultSettings.concurrency, 1, 8),
    delayRangeMs: normalizeDelayRange(value.delayRangeMs),
    textModel: value.textModel || process.env.OPENAI_TEXT_MODEL || defaultSettings.textModel,
    imageModel: value.imageModel || process.env.OPENAI_IMAGE_MODEL || defaultSettings.imageModel
  };
}

export const ratioToImageSize: Record<string, "1024x1024" | "1024x1536" | "1536x1024" | "auto"> = {
  "1:1 正方形": "1024x1024",
  "3:4 竖图": "1024x1536",
  "4:3 横图": "1536x1024",
  "16:9 横图": "1536x1024"
};

export const qualityToOpenAi: Record<string, "low" | "medium" | "high" | "auto"> = {
  "1K 标准": "medium",
  "2K 高清": "high",
  "4K 超清": "high"
};

function pickOption(value: string | undefined, allowed: string[], fallback: string) {
  return value && allowed.includes(value) ? value : fallback;
}

function clampInt(value: unknown, fallback: number, min: number, max: number) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, number));
}

function normalizeDelayRange(value: unknown): [number, number] {
  if (!Array.isArray(value) || value.length !== 2) {
    return defaultSettings.delayRangeMs;
  }
  const min = Number(value[0]);
  const max = Number(value[1]);
  return [
    Math.max(0, Number.isFinite(min) ? min : defaultSettings.delayRangeMs[0]),
    Math.max(0, Number.isFinite(max) ? max : defaultSettings.delayRangeMs[1])
  ];
}
