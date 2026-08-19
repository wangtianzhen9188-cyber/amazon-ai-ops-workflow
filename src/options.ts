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
  textModel: "gpt-5.5",
  imageModel: "gpt-image-2"
};

export const options = {
  ratio: ["1:1 正方形", "3:4 竖图", "4:3 横图", "16:9 横图"],
  quality: ["1K 标准", "2K 高清", "4K 超清"],
  language: ["简体中文", "繁体中文", "English"],
  country: ["美国", "英国", "德国", "加拿大", "日本"],
  platform: ["Amazon"],
  visualStyle: ["亚马逊合规", "白底主图", "场景副图", "A+ 模块"],
  taskStyle: ["Amazon Listing 体检", "Review 痛点挖掘", "PPC 搜索词清洗", "合规初筛"],
  density: ["L1 少量卖点", "L2 标准卖点", "L3 高密信息"]
};
