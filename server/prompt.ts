import type { ImagePlan, ProductAnalysis, ProductInput, WorkbenchSettings } from "./types";

const clean = (value: string | undefined, fallback: string) => {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : fallback;
};

export function buildAnalysisPrompt(input: ProductInput) {
  return [
    "你是资深电商视觉策略师，请根据商品标题、卖点和本地化设置输出主图生成策略。",
    "输出必须是严格 JSON，字段为 targetAudience, coreSellingPoints, visualDirection, sceneSuggestions, complianceNotes, heroPrompt, negativePrompt, summary。",
    "每个数组字段输出 3-5 条中文短句，heroPrompt 应适合直接用于电商商品主图生图。",
    "",
    `商品标题：${clean(input.title, "未命名商品")}`,
    `卖点信息：${clean(input.sellingPoints, "强调质感、场景价值、清晰主体和平台合规表达")}`,
    `创意提示词：${clean(input.creativePrompt, "按商品特点自动规划")}`,
    `负面提示词：${clean(input.negativePrompt, "避免夸大疗效、侵权品牌、模糊变形、低质水印")}`,
    settingLine(input.settings)
  ].join("\n");
}

export function buildPlanPrompt(analysis: ProductAnalysis, settings: WorkbenchSettings, count = 6) {
  return [
    "你是电商主图创意总监，请基于产品分析生成多组可执行生图方案。",
    `输出严格 JSON 数组，共 ${count} 组。每组字段：title, angle, composition, productPlacement, background, lighting, copywriting, prompt, negativePrompt。`,
    "prompt 要包含主体、构图、场景、材质、光线、平台风格和画质要求；negativePrompt 要包含变形、低清、侵权、过度文字等规避项。",
    settingLine(settings),
    "",
    `产品分析：${JSON.stringify(analysis, null, 2)}`
  ].join("\n");
}

export function composeImagePrompt(plan: ImagePlan, settings: WorkbenchSettings) {
  return [
    plan.prompt,
    `电商平台：${settings.platform}，销售国家：${settings.country}，语言：${settings.language}。`,
    `画面比例：${settings.ratio}，质感：${settings.visualStyle}，信息密度：${settings.density}。`,
    "要求主体清晰，商品真实可购买，背景干净，适合电商主图，避免过度文字和虚假功效暗示。"
  ].join("\n");
}

export function buildMockAnalysis(input: ProductInput): ProductAnalysis {
  const title = clean(input.title, "商品");
  const sellingPoints = clean(input.sellingPoints, "高颜值、实用、适合日常场景");

  return {
    targetAudience: [
      "关注品质与颜值的电商用户",
      "需要快速理解产品价值的移动端买家",
      "偏好真实场景和清晰卖点的人群"
    ],
    coreSellingPoints: sellingPoints
      .split(/[，,。；;\n]/)
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 5)
      .concat(["主体突出", "平台合规表达"])
      .slice(0, 5),
    visualDirection: [
      `${input.settings.visualStyle}电商摄影风格`,
      "产品居中，留出少量卖点信息空间",
      "用场景道具表达使用价值，避免杂乱"
    ],
    sceneSuggestions: [
      "干净棚拍背景突出产品轮廓",
      "生活化场景展示使用方式",
      "近景特写强调材质、细节和高级感"
    ],
    complianceNotes: [
      "避免绝对化用语和夸大功效",
      "不出现未授权品牌、平台 Logo 或明星肖像",
      "文字面积克制，优先以画面表达卖点"
    ],
    heroPrompt: `${title} 电商主图，${sellingPoints}，${input.settings.visualStyle}，${input.settings.ratio}，主体清晰，商业摄影，柔和布光，干净背景，适合${input.settings.platform}`,
    negativePrompt: clean(input.negativePrompt, "模糊，变形，低清晰度，多余手指，侵权品牌，水印，过度文字，虚假功效"),
    summary: `围绕「${title}」建立清晰主体、强卖点、合规表达的主图生成方案。`
  };
}

export function buildMockPlans(analysis: ProductAnalysis, settings: WorkbenchSettings, count = 6): ImagePlan[] {
  const concepts = [
    ["爆款首图", "正面平视", "中心构图，商品占画面 70%", "商品居中，周围留白", "高级浅色渐变棚拍背景", "大面积柔光 + 边缘轮廓光"],
    ["细节质感图", "微距特写", "局部细节放大，辅以完整商品小图", "前景展示材质细节", "深浅对比的质感台面", "侧逆光突出纹理"],
    ["场景种草图", "生活场景视角", "商品置于真实使用场景中央", "商品靠前，场景道具弱化", "符合目标人群的日常空间", "自然窗光"],
    ["卖点信息图", "轻俯视", "商品主体 + 简洁卖点区", "商品在左，右侧留文案空间", "干净电商背景", "均匀棚拍光"],
    ["套装陈列图", "45 度视角", "多件组合形成层次", "主商品最高，配件环绕", "高级品牌感陈列台", "柔和顶光"],
    ["冲击力点击图", "低角度近景", "主体放大，形成强视觉焦点", "商品前压，背景有速度感", "明亮高对比背景", "轮廓光增强点击感"]
  ];

  return Array.from({ length: count }, (_, index) => {
    const concept = concepts[index % concepts.length];
    const prompt = [
      analysis.heroPrompt,
      concept[1],
      concept[2],
      concept[3],
      concept[4],
      concept[5],
      `${settings.platform}爆款主图，${settings.visualStyle}，${settings.density}`
    ].join("，");

    return {
      id: `plan-${index + 1}`,
      title: concept[0],
      angle: concept[1],
      composition: concept[2],
      productPlacement: concept[3],
      background: concept[4],
      lighting: concept[5],
      copywriting: analysis.coreSellingPoints[index % analysis.coreSellingPoints.length] || "突出核心卖点",
      prompt,
      negativePrompt: analysis.negativePrompt
    };
  });
}

function settingLine(settings: WorkbenchSettings) {
  return `本地化设置：语言=${settings.language}，国家=${settings.country}，平台=${settings.platform}，比例=${settings.ratio}，质量=${settings.quality}，视觉=${settings.visualStyle}，任务=${settings.taskStyle}，密度=${settings.density}`;
}
