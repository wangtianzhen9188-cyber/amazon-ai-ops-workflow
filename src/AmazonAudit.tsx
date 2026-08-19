import { useEffect, useMemo, useState } from "react";
import type * as React from "react";
import { Clipboard, Download, Loader2, Play, PlugZap, Plus, RefreshCw, RotateCcw, Save, Trash2 } from "lucide-react";
import { getProviderConfig, runAmazonAudit, saveProviderConfig, testProviderConfig } from "./api";
import { AmazonMonitor } from "./AmazonMonitor";
import { AmazonListingCopy } from "./AmazonListingCopy";
import { ZiniaoWorkflow } from "./ZiniaoWorkflow";
import type {
  AmazonAuditInput,
  AmazonAuditReport,
  AmazonCompetitorInput,
  AmazonInventoryInput,
  AmazonListingInput,
  AmazonProductInfo,
  AmazonReportRow,
  ProviderConfigInput,
  PublicProviderConfig
} from "./types";
import { cx } from "./utils";

type ReportModule = Exclude<keyof AmazonAuditReport, "summary">;

const defaultProductInfo: AmazonProductInfo = {
  asin: "B0TEST1234",
  productName: "High Back Rattan Bar Stool",
  marketplace: "Amazon US",
  targetPrice: "$129.99",
  productCost: "$45",
  category: "Patio Furniture",
  lifecycleStage: "新品上架前"
};

const defaultCompetitors: AmazonCompetitorInput[] = [
  { asin: "B0COMP1", price: "$139.99", rating: "4.4", reviewCount: "520", url: "", notes: "图片有尺寸图和场景图" },
  { asin: "B0COMP2", price: "$119.99", rating: "4.2", reviewCount: "310", url: "", notes: "差评提到安装困难" },
  { asin: "B0COMP3", price: "$149.99", rating: "4.6", reviewCount: "900", url: "", notes: "A+ 有对比模块" }
];

const defaultListing: AmazonListingInput = {
  title: "Rattan Bar Stools Set of 2 Counter Height Chairs",
  bullets: "Durable frame\nEasy assembly\nComfortable seat",
  description: "High back rattan bar stools for kitchen island.",
  aplus: ""
};

const defaultInventory: AmazonInventoryInput = {
  available: 80,
  dailySales: 5,
  inbound: 50,
  leadTimeDays: 35,
  purchaseCost: 45
};

const defaultProviderForm: ProviderConfigInput = {
  providerType: "openai-compatible",
  baseURL: "https://api.openai.com/v1",
  apiKey: "",
  textModel: "gpt-5.5",
  imageModel: "gpt-image-2"
};

const sampleReviews = [
  "B0COMP2 | 2 | 2026-06-01 | hard to assemble and instructions are unclear",
  "B0COMP1 | 3 | 2026-06-05 | smaller than expected",
  "B0COMP3 | 1 | 2026-06-07 | arrived damaged package"
].join("\n");

const samplePpc = [
  "搜索词,曝光,点击,花费,订单,销售额,ACOS",
  "rattan bar stools,1000,40,55,0,0,",
  "counter height bar stools,800,25,35,3,390,",
  "cheap office chair,300,12,15,0,0,"
].join("\n");

const moduleTabs: Array<{ key: ReportModule; label: string }> = [
  { key: "competitor_audit", label: "竞品分析" },
  { key: "review_painpoints", label: "Review 挖掘" },
  { key: "keyword_map", label: "关键词地图" },
  { key: "listing_audit", label: "Listing 审计" },
  { key: "image_aplus_brief", label: "图片/A+" },
  { key: "ppc_cleanup", label: "PPC 清洗" },
  { key: "inventory_risk", label: "库存风险" },
  { key: "compliance_screening", label: "合规初筛" },
  { key: "action_plan", label: "行动清单" }
];

const columnLabels: Record<string, string> = {
  competitorAsin: "竞品 ASIN",
  reviewCount: "Review 数",
  coreSellingPoint: "卖点/观察",
  imageStructure: "图片结构",
  obviousWeakness: "短板",
  painPoint: "痛点",
  buyerQuote: "买家原话",
  problemType: "问题类型",
  improvement: "改良方向",
  sourceAsin: "来源 ASIN",
  keywordType: "关键词类型",
  placement: "位置",
  checkItem: "检查项",
  hasIssue: "有问题",
  suggestion: "建议",
  image: "图片",
  goal: "目标",
  content: "内容",
  copyFocus: "文案重点",
  searchTerm: "搜索词",
  type: "类型",
  suggestedAction: "处理建议",
  riskItem: "风险项",
  riskLevel: "风险等级",
  requiredMaterial: "所需材料",
  priority: "优先级",
  issue: "问题",
  evidence: "证据",
  recommendedAction: "建议动作",
  owner: "负责人",
  requiresHumanConfirmation: "人工确认",
  expectedImpact: "预计影响",
  dueDate: "截止时间",
  asin: "ASIN",
  productName: "产品名",
  marketplace: "站点",
  targetPrice: "目标售价",
  productCost: "产品成本",
  category: "类目",
  lifecycleStage: "当前阶段"
};

export function AmazonAudit() {
  const [productInfo, setProductInfo] = useState<AmazonProductInfo>(defaultProductInfo);
  const [competitors, setCompetitors] = useState<AmazonCompetitorInput[]>(defaultCompetitors);
  const [listingCurrent, setListingCurrent] = useState<AmazonListingInput>(defaultListing);
  const [reviewsText, setReviewsText] = useState(sampleReviews);
  const [ppcText, setPpcText] = useState(samplePpc);
  const [inventory, setInventory] = useState<AmazonInventoryInput>(defaultInventory);
  const [selectedModule, setSelectedModule] = useState<ReportModule>("competitor_audit");
  const [report, setReport] = useState<AmazonAuditReport | null>(null);
  const [mode, setMode] = useState<"api" | "test" | null>(null);
  const [provider, setProvider] = useState<PublicProviderConfig | null>(null);
  const [providerForm, setProviderForm] = useState<ProviderConfigInput>(defaultProviderForm);
  const [providerMessage, setProviderMessage] = useState("");
  const [providerBusy, setProviderBusy] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    getProviderConfig()
      .then((config) => {
        setProvider(config);
        setProviderForm({
          providerType: config.providerType,
          baseURL: config.baseURL,
          apiKey: "",
          textModel: config.textModel,
          imageModel: config.imageModel || defaultProviderForm.imageModel
        });
      })
      .catch((err) => setProviderMessage(err instanceof Error ? err.message : String(err)));
  }, []);

  const auditInput = useMemo<AmazonAuditInput>(() => ({
    productInfo,
    competitors: competitors.filter((item) => item.asin.trim() || item.notes.trim()),
    listingCurrent,
    reviews: parseReviews(reviewsText),
    ppcSearchTerms: parsePpc(ppcText),
    inventory
  }), [competitors, inventory, listingCurrent, ppcText, productInfo, reviewsText]);

  const selectedRows = report ? report[selectedModule] : [];

  const runAudit = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await runAmazonAudit(auditInput);
      setReport(result.report);
      setMode(result.mode);
      setSelectedModule("action_plan");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const resetSample = () => {
    setProductInfo(defaultProductInfo);
    setCompetitors(defaultCompetitors);
    setListingCurrent(defaultListing);
    setReviewsText(sampleReviews);
    setPpcText(samplePpc);
    setInventory(defaultInventory);
    setReport(null);
    setMode(null);
    setError("");
  };

  const copyReport = async () => {
    if (!report) return;
    await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
  };

  const downloadReport = () => {
    if (!report) return;
    const blob = new Blob([JSON.stringify({ input: auditInput, report }, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `amazon-audit-${productInfo.asin || "asin"}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const saveAiProvider = async () => {
    setProviderBusy("save");
    setProviderMessage("");
    try {
      const saved = await saveProviderConfig(providerForm);
      setProvider(saved);
      setProviderForm((current) => ({ ...current, apiKey: "" }));
      setProviderMessage("AI 接口已保存");
    } catch (err) {
      setProviderMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProviderBusy("");
    }
  };

  const testAiProvider = async () => {
    setProviderBusy("test");
    setProviderMessage("");
    try {
      const result = await testProviderConfig(providerForm);
      setProviderMessage(result.ok ? result.message : `连接失败：${result.message}`);
    } catch (err) {
      setProviderMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setProviderBusy("");
    }
  };

  return (
    <section className="amazon-page">
      <header className="amazon-header">
        <div>
          <h1>亚马逊 AI 运营体检</h1>
          <p>单 ASIN / 3-5 个竞品 / 8 模块 / P0-P2 行动清单</p>
        </div>
        <div className="amazon-header-actions">
          <button className="outline" onClick={resetSample}><RotateCcw size={15} />样例数据</button>
          <button className="blue" onClick={copyReport} disabled={!report}><Clipboard size={15} />复制报告</button>
          <button className="green" onClick={downloadReport} disabled={!report}><Download size={15} />导出 JSON</button>
          <button className="purple" onClick={runAudit} disabled={busy}>
            {busy ? <Loader2 className="spin" size={16} /> : <Play size={16} />}
            运行体检
          </button>
        </div>
      </header>

      {error && <div className="error-banner">{error}</div>}

      <ZiniaoWorkflow />

      <AmazonMonitor />

      <AmazonListingCopy productInfo={productInfo} listingCurrent={listingCurrent} />

      <div id="ai-provider">
        <AuditPanel
          title="AI 接口"
          actions={
            <span className={cx("mode-badge", provider?.apiKeyConfigured && "api")}>
              {provider?.apiKeyConfigured ? "API 已配置" : "测试模式"}
            </span>
          }
        >
          <form className="amazon-api-panel" onSubmit={(event) => event.preventDefault()}>
            <input type="text" autoComplete="username" value="openai-compatible" readOnly hidden />
            <div className="amazon-form-grid three">
              <TextField
                label="Base URL"
                value={providerForm.baseURL}
                autoComplete="off"
                onChange={(value) => setProviderForm((current) => ({ ...current, baseURL: value }))}
              />
              <TextField
                label="Text Model"
                value={providerForm.textModel}
                autoComplete="off"
                onChange={(value) => setProviderForm((current) => ({ ...current, textModel: value }))}
              />
              <TextField
                label="Image Model"
                value={providerForm.imageModel}
                autoComplete="off"
                onChange={(value) => setProviderForm((current) => ({ ...current, imageModel: value }))}
              />
              <label className="audit-field">
                <span>API Key</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={providerForm.apiKey || ""}
                  placeholder={provider?.apiKeyConfigured ? `保留已配置：${provider.apiKeyMasked}` : "sk-..."}
                  onChange={(event) => setProviderForm((current) => ({ ...current, apiKey: event.target.value }))}
                />
              </label>
            </div>
            <div className="amazon-api-actions">
              <button type="button" className="green" onClick={saveAiProvider} disabled={Boolean(providerBusy)}>
                {providerBusy === "save" ? <Loader2 className="spin" size={14} /> : <Save size={14} />}
                保存接口
              </button>
              <button type="button" className="outline" onClick={testAiProvider} disabled={Boolean(providerBusy)}>
                {providerBusy === "test" ? <Loader2 className="spin" size={14} /> : <RefreshCw size={14} />}
                测试连接
              </button>
              <span><PlugZap size={13} />{providerMessage || (provider?.apiKeyConfigured ? `当前：${provider.baseURL}` : "未配置 API 时使用测试模式")}</span>
            </div>
          </form>
        </AuditPanel>
      </div>

      <div className="amazon-grid">
        <div className="amazon-inputs">
          <AuditPanel title="产品信息">
            <div className="amazon-form-grid two">
              <TextField label="自己 ASIN" value={productInfo.asin} onChange={(value) => updateProduct("asin", value, setProductInfo)} />
              <TextField label="站点" value={productInfo.marketplace} onChange={(value) => updateProduct("marketplace", value, setProductInfo)} />
              <TextField label="产品名称" value={productInfo.productName} onChange={(value) => updateProduct("productName", value, setProductInfo)} />
              <TextField label="类目" value={productInfo.category} onChange={(value) => updateProduct("category", value, setProductInfo)} />
              <TextField label="目标售价" value={productInfo.targetPrice} onChange={(value) => updateProduct("targetPrice", value, setProductInfo)} />
              <TextField label="产品成本" value={productInfo.productCost} onChange={(value) => updateProduct("productCost", value, setProductInfo)} />
              <TextField label="当前阶段" value={productInfo.lifecycleStage} onChange={(value) => updateProduct("lifecycleStage", value, setProductInfo)} />
            </div>
          </AuditPanel>

          <AuditPanel
            title="竞品 ASIN"
            actions={<button className="outline compact" onClick={() => setCompetitors((items) => [...items, emptyCompetitor()])}><Plus size={14} />新增</button>}
          >
            <div className="competitor-editor">
              {competitors.map((item, index) => (
                <div className="competitor-row" key={index}>
                  <input value={item.asin} placeholder="ASIN" onChange={(event) => updateCompetitor(index, "asin", event.target.value, setCompetitors)} />
                  <input value={item.price} placeholder="价格" onChange={(event) => updateCompetitor(index, "price", event.target.value, setCompetitors)} />
                  <input value={item.rating} placeholder="评分" onChange={(event) => updateCompetitor(index, "rating", event.target.value, setCompetitors)} />
                  <input value={item.reviewCount} placeholder="Review 数" onChange={(event) => updateCompetitor(index, "reviewCount", event.target.value, setCompetitors)} />
                  <input value={item.notes} placeholder="卖点/图片/短板备注" onChange={(event) => updateCompetitor(index, "notes", event.target.value, setCompetitors)} />
                  <button className="icon-button" title="删除" onClick={() => setCompetitors((items) => items.filter((_, rowIndex) => rowIndex !== index))}><Trash2 size={14} /></button>
                </div>
              ))}
            </div>
          </AuditPanel>

          <AuditPanel title="库存补货">
            <div className="amazon-form-grid five">
              <NumberField label="可售库存" value={inventory.available} onChange={(value) => updateInventory("available", value, setInventory)} />
              <NumberField label="日均销量" value={inventory.dailySales} onChange={(value) => updateInventory("dailySales", value, setInventory)} />
              <NumberField label="在途数量" value={inventory.inbound} onChange={(value) => updateInventory("inbound", value, setInventory)} />
              <NumberField label="补货周期" value={inventory.leadTimeDays} onChange={(value) => updateInventory("leadTimeDays", value, setInventory)} />
              <NumberField label="采购成本" value={inventory.purchaseCost} onChange={(value) => updateInventory("purchaseCost", value, setInventory)} />
            </div>
          </AuditPanel>
        </div>

        <div className="amazon-inputs">
          <AuditPanel title="当前 Listing">
            <TextField label="标题" value={listingCurrent.title} onChange={(value) => updateListing("title", value, setListingCurrent)} />
            <TextareaField label="五点" value={listingCurrent.bullets} onChange={(value) => updateListing("bullets", value, setListingCurrent)} />
            <TextareaField label="描述" value={listingCurrent.description} onChange={(value) => updateListing("description", value, setListingCurrent)} />
            <TextareaField label="A+ 文案" value={listingCurrent.aplus} onChange={(value) => updateListing("aplus", value, setListingCurrent)} />
          </AuditPanel>

          <AuditPanel title="Review / Q&A">
            <textarea className="amazon-textarea code" value={reviewsText} onChange={(event) => setReviewsText(event.target.value)} />
            <div className="amazon-countline">已解析 {auditInput.reviews.length} 条 Review</div>
          </AuditPanel>

          <AuditPanel title="PPC Search Term Report">
            <textarea className="amazon-textarea code" value={ppcText} onChange={(event) => setPpcText(event.target.value)} />
            <div className="amazon-countline">已解析 {auditInput.ppcSearchTerms.length} 条搜索词</div>
          </AuditPanel>
        </div>

        <div className="amazon-report">
          <AuditPanel title="体检摘要" actions={mode && <span className={cx("mode-badge", mode === "api" && "api")}>{mode === "api" ? "API 模式" : "测试模式"}</span>}>
            {!report ? (
              <div className="amazon-empty">运行体检后生成摘要、8 模块表和行动清单。</div>
            ) : (
              <div className="summary-card">
                <div className="summary-meta">
                  <span>{report.summary.asin}</span>
                  <span>{report.summary.productName}</span>
                  <span>{report.summary.marketplace}</span>
                </div>
                {report.summary.missingInputs.length > 0 && (
                  <div className="missing-list">
                    <strong>缺失资料</strong>
                    {report.summary.missingInputs.map((item) => <span key={item}>{item}</span>)}
                  </div>
                )}
                <ul>
                  {report.summary.topFindings.map((item) => <li key={item}>{item}</li>)}
                </ul>
                <p>{report.summary.boundary}</p>
              </div>
            )}
          </AuditPanel>

          <AuditPanel title="8 模块分析表">
            <div className="module-tabs">
              {moduleTabs.map((tab) => (
                <button
                  key={tab.key}
                  className={cx(selectedModule === tab.key && "active")}
                  onClick={() => setSelectedModule(tab.key)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <ReportTable rows={selectedRows} />
          </AuditPanel>
        </div>
      </div>
    </section>
  );
}

function AuditPanel(props: { title: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="audit-panel">
      <header>
        <h2>{props.title}</h2>
        {props.actions}
      </header>
      {props.children}
    </section>
  );
}

function TextField(props: { label: string; value: string; autoComplete?: string; onChange: (value: string) => void }) {
  return (
    <label className="audit-field">
      <span>{props.label}</span>
      <input value={props.value} autoComplete={props.autoComplete} onChange={(event) => props.onChange(event.target.value)} />
    </label>
  );
}

function NumberField(props: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="audit-field">
      <span>{props.label}</span>
      <input type="number" value={props.value} onChange={(event) => props.onChange(Number(event.target.value))} />
    </label>
  );
}

function TextareaField(props: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="audit-field">
      <span>{props.label}</span>
      <textarea className="amazon-textarea" value={props.value} onChange={(event) => props.onChange(event.target.value)} />
    </label>
  );
}

function ReportTable({ rows }: { rows: AmazonReportRow[] }) {
  if (!rows || rows.length === 0) {
    return <div className="amazon-empty">暂无表格数据。</div>;
  }
  const columns = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
  return (
    <div className="report-table-wrap">
      <table className="report-table">
        <thead>
          <tr>
            {columns.map((column) => <th key={column}>{columnLabels[column] || column}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {columns.map((column) => <td key={column}>{formatCell(row[column])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function updateProduct<K extends keyof AmazonProductInfo>(
  key: K,
  value: AmazonProductInfo[K],
  setProductInfo: React.Dispatch<React.SetStateAction<AmazonProductInfo>>
) {
  setProductInfo((current) => ({ ...current, [key]: value }));
}

function updateListing<K extends keyof AmazonListingInput>(
  key: K,
  value: AmazonListingInput[K],
  setListingCurrent: React.Dispatch<React.SetStateAction<AmazonListingInput>>
) {
  setListingCurrent((current) => ({ ...current, [key]: value }));
}

function updateInventory<K extends keyof AmazonInventoryInput>(
  key: K,
  value: AmazonInventoryInput[K],
  setInventory: React.Dispatch<React.SetStateAction<AmazonInventoryInput>>
) {
  setInventory((current) => ({ ...current, [key]: value }));
}

function updateCompetitor<K extends keyof AmazonCompetitorInput>(
  index: number,
  key: K,
  value: AmazonCompetitorInput[K],
  setCompetitors: React.Dispatch<React.SetStateAction<AmazonCompetitorInput[]>>
) {
  setCompetitors((items) => items.map((item, rowIndex) => rowIndex === index ? { ...item, [key]: value } : item));
}

function emptyCompetitor(): AmazonCompetitorInput {
  return { asin: "", price: "", rating: "", reviewCount: "", url: "", notes: "" };
}

function parseReviews(value: string) {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split("|").map((part) => part.trim());
      if (parts.length >= 4) {
        return {
          sourceAsin: parts[0],
          rating: parts[1],
          date: parts[2],
          text: parts.slice(3).join("|").trim()
        };
      }
      return {
        sourceAsin: "",
        rating: "",
        date: "",
        text: line
      };
    })
    .filter((item) => item.text);
}

function parsePpc(value: string) {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line, index) => !(index === 0 && /搜索词|term|impressions|曝光/i.test(line)))
    .map((line) => {
      const parts = splitCsv(line);
      return {
        term: parts[0] || "",
        impressions: toNumber(parts[1]),
        clicks: toNumber(parts[2]),
        spend: toNumber(parts[3]),
        orders: toNumber(parts[4]),
        sales: toNumber(parts[5]),
        acos: parts[6] ? toNumber(parts[6].replace("%", "")) : undefined
      };
    })
    .filter((item) => item.term);
}

function splitCsv(line: string) {
  const result: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of line) {
    if (char === "\"") {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      result.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  result.push(current.trim());
  return result;
}

function toNumber(value: string | undefined) {
  const number = Number(String(value || "").replace(/[$,%\s]/g, ""));
  return Number.isFinite(number) ? number : 0;
}

function formatCell(value: string | number | boolean | undefined) {
  if (typeof value === "boolean") {
    return value ? "是" : "否";
  }
  if (value === undefined || value === null) {
    return "";
  }
  return String(value);
}
