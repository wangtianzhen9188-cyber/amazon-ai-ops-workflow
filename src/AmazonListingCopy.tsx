import { Clipboard, Loader2, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import type * as React from "react";
import { generateAmazonListingCopy } from "./api";
import type { AmazonListingCopyInput, AmazonListingCopyResult, AmazonListingInput, AmazonProductInfo } from "./types";
import { cx } from "./utils";

type Props = {
  productInfo: AmazonProductInfo;
  listingCurrent: AmazonListingInput;
};

export function AmazonListingCopy({ productInfo, listingCurrent }: Props) {
  const [form, setForm] = useState<AmazonListingCopyInput>(() => buildDefaultInput(productInfo, listingCurrent));
  const [primaryText, setPrimaryText] = useState("rattan bar stools\ncounter height bar stools");
  const [secondaryText, setSecondaryText] = useState("kitchen island chairs\nhigh back stools\neasy assembly");
  const [backendText, setBackendText] = useState("woven stool patio chair dining island seating");
  const [forbiddenText, setForbiddenText] = useState("best\nperfect\nguaranteed\nfree shipping\ncure\ntreat");
  const [competitorText, setCompetitorText] = useState("");
  const [result, setResult] = useState<AmazonListingCopyResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const requestInput = useMemo<AmazonListingCopyInput>(() => ({
    ...form,
    primaryKeywords: splitLines(primaryText),
    secondaryKeywords: splitLines(secondaryText),
    backendKeywords: splitLines(backendText),
    forbiddenTerms: splitLines(forbiddenText),
    competitorBrands: splitLines(competitorText)
  }), [backendText, competitorText, forbiddenText, form, primaryText, secondaryText]);

  const runCopy = async () => {
    setBusy(true);
    setError("");
    try {
      const next = await generateAmazonListingCopy(requestInput);
      setResult(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const syncAuditInput = () => {
    setForm((current) => ({
      ...current,
      productInfo,
      listingCurrent,
      productType: current.productType || productInfo.productName,
      productFacts: [listingCurrent.title, listingCurrent.bullets, listingCurrent.description].filter(Boolean).join("\n")
    }));
  };

  const copyDraft = async () => {
    if (!result) return;
    await navigator.clipboard.writeText(formatListingDraft(result));
  };

  return (
    <section className="listing-copy-panel" id="listing-copy-workspace">
      <header className="listing-copy-header">
        <div>
          <span><ShieldCheck size={15} />Listing 合规文案</span>
          <h2>五大要素 / 产品细节 / 关键词埋入</h2>
          <p>只写可被产品事实支撑的文案；商标、专利、认证和类目限制强制人工复核。</p>
        </div>
        <div className="listing-copy-actions">
          <button className="outline" onClick={syncAuditInput}><RefreshCw size={14} />同步体检资料</button>
          <button className="green" onClick={copyDraft} disabled={!result}><Clipboard size={14} />复制草稿</button>
          <button className="purple" onClick={runCopy} disabled={busy}>
            {busy ? <Loader2 className="spin" size={15} /> : <Sparkles size={15} />}
            生成合规文案
          </button>
        </div>
      </header>

      {error && <div className="error-banner">{error}</div>}

      <div className="listing-copy-grid">
        <div className="listing-copy-inputs">
          <section className="audit-panel">
            <header><h2>产品事实</h2></header>
            <div className="amazon-form-grid two">
              <TextField label="品牌名" value={form.brandName} onChange={(value) => updateForm("brandName", value, setForm)} />
              <TextField label="产品类型" value={form.productType} onChange={(value) => updateForm("productType", value, setForm)} />
              <TextField label="材质" value={form.material} onChange={(value) => updateForm("material", value, setForm)} />
              <TextField label="尺寸/规格" value={form.dimensions} onChange={(value) => updateForm("dimensions", value, setForm)} />
              <TextField label="颜色" value={form.color} onChange={(value) => updateForm("color", value, setForm)} />
              <TextField label="包装清单" value={form.packageIncludes} onChange={(value) => updateForm("packageIncludes", value, setForm)} />
              <TextField label="适配范围" value={form.compatibility} onChange={(value) => updateForm("compatibility", value, setForm)} />
              <TextField label="认证/证书" value={form.certifications} onChange={(value) => updateForm("certifications", value, setForm)} />
            </div>
            <TextareaField label="目标人群" value={form.targetAudience} onChange={(value) => updateForm("targetAudience", value, setForm)} />
            <TextareaField label="使用场景" value={form.useCases} onChange={(value) => updateForm("useCases", value, setForm)} />
            <TextareaField label="产品细节事实" value={form.productFacts} onChange={(value) => updateForm("productFacts", value, setForm)} />
          </section>

          <section className="audit-panel">
            <header><h2>关键词与安全边界</h2></header>
            <div className="amazon-form-grid two">
              <TextareaField label="主关键词" value={primaryText} onChange={setPrimaryText} />
              <TextareaField label="长尾/场景词" value={secondaryText} onChange={setSecondaryText} />
              <TextareaField label="后台词候选" value={backendText} onChange={setBackendText} />
              <TextareaField label="禁用词" value={forbiddenText} onChange={setForbiddenText} />
              <TextareaField label="竞品品牌/未授权词" value={competitorText} onChange={setCompetitorText} />
              <TextareaField label="合规备注" value={form.complianceNotes} onChange={(value) => updateForm("complianceNotes", value, setForm)} />
            </div>
          </section>
        </div>

        <div className="listing-copy-output">
          {!result ? (
            <div className="amazon-empty tall-empty">填写产品事实和关键词后生成 Listing 五大要素草稿。</div>
          ) : (
            <>
              <section className="audit-panel">
                <header>
                  <h2>五大要素草稿</h2>
                  <span className={cx("mode-badge", result.mode === "api" && "api")}>{result.mode === "api" ? "API 模式" : "规则模式"}</span>
                </header>
                <div className="listing-draft-card">
                  <small>标题 / {result.draft.title.length} 字符</small>
                  <strong>{result.draft.title}</strong>
                </div>
                <div className="listing-bullets">
                  {result.draft.bullets.map((bullet, index) => (
                    <article key={`${index}-${bullet}`}>
                      <span>{index + 1}</span>
                      <p>{bullet}</p>
                    </article>
                  ))}
                </div>
                <div className="listing-draft-card">
                  <small>描述</small>
                  <p>{result.draft.description}</p>
                </div>
                <div className="listing-draft-card">
                  <small>后台 Search Terms / {byteLength(result.draft.backendSearchTerms)} bytes</small>
                  <code>{result.draft.backendSearchTerms || "-"}</code>
                </div>
              </section>

              <section className="audit-panel">
                <header><h2>产品细节字段</h2></header>
                <SimpleTable rows={result.draft.productDetails} />
              </section>

              <section className="audit-panel">
                <header><h2>关键词埋入</h2></header>
                <SimpleTable rows={result.keywordPlacements} />
              </section>

              <section className="audit-panel">
                <header><h2>合规与侵权初筛</h2></header>
                <div className="compliance-list">
                  {result.complianceChecks.map((item, index) => (
                    <article className={cx("compliance-item", item.severity)} key={`${item.field}-${index}`}>
                      <strong>{item.field} · {item.issue}</strong>
                      <p>{item.evidence}</p>
                      <span>{item.action}</span>
                    </article>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function buildDefaultInput(productInfo: AmazonProductInfo, listingCurrent: AmazonListingInput): AmazonListingCopyInput {
  return {
    productInfo,
    listingCurrent,
    brandName: "",
    productType: productInfo.productName || "Rattan Bar Stool",
    targetAudience: "Home kitchen island, apartment dining area, indoor counter seating",
    useCases: "Kitchen island, dining counter, home bar, covered patio",
    productFacts: [listingCurrent.title, listingCurrent.bullets, listingCurrent.description].filter(Boolean).join("\n"),
    material: "Rattan backrest, metal frame, upholstered seat",
    dimensions: "Confirm exact seat height, width, depth, and weight capacity",
    color: "",
    packageIncludes: "Set of 2 chairs, hardware kit, instruction sheet",
    compatibility: "Counter-height tables and kitchen islands; confirm exact height before publishing",
    certifications: "",
    primaryKeywords: [],
    secondaryKeywords: [],
    backendKeywords: [],
    forbiddenTerms: [],
    competitorBrands: [],
    complianceNotes: "Do not mention competitor brands, cure/treat claims, free shipping, warranty, refund, Prime, or unverified certifications."
  };
}

function TextField(props: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="audit-field">
      <span>{props.label}</span>
      <input value={props.value} onChange={(event) => props.onChange(event.target.value)} />
    </label>
  );
}

function TextareaField(props: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="audit-field">
      <span>{props.label}</span>
      <textarea className="amazon-textarea compact-textarea" value={props.value} onChange={(event) => props.onChange(event.target.value)} />
    </label>
  );
}

function SimpleTable({ rows }: { rows: Array<Record<string, unknown>> }) {
  if (!rows.length) return <div className="amazon-empty compact-empty">暂无数据</div>;
  const columns = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
  return (
    <div className="report-table-wrap compact-table-wrap">
      <table className="report-table">
        <thead>
          <tr>{columns.map((column) => <th key={column}>{labelFor(column)}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {columns.map((column) => <td key={column}>{String(row[column] ?? "")}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function updateForm<K extends keyof AmazonListingCopyInput>(
  key: K,
  value: AmazonListingCopyInput[K],
  setForm: React.Dispatch<React.SetStateAction<AmazonListingCopyInput>>
) {
  setForm((current) => ({ ...current, [key]: value }));
}

function splitLines(value: string) {
  return value.split(/[\n,，;；]/).map((item) => item.trim()).filter(Boolean);
}

function byteLength(value: string) {
  return new TextEncoder().encode(value).length;
}

function labelFor(value: string) {
  const labels: Record<string, string> = {
    field: "字段",
    value: "值",
    evidence: "依据",
    keyword: "关键词",
    placement: "埋入位置",
    reason: "原因",
    risk: "风险",
    severity: "级别",
    issue: "问题",
    action: "动作"
  };
  return labels[value] || value;
}

function formatListingDraft(result: AmazonListingCopyResult) {
  return [
    `Title:\n${result.draft.title}`,
    `Bullets:\n${result.draft.bullets.map((item, index) => `${index + 1}. ${item}`).join("\n")}`,
    `Description:\n${result.draft.description}`,
    `Backend Search Terms:\n${result.draft.backendSearchTerms}`,
    `Product Details:\n${result.draft.productDetails.map((item) => `${item.field}: ${item.value}`).join("\n")}`,
    `Compliance Checks:\n${result.complianceChecks.map((item) => `${item.severity} ${item.field}: ${item.issue} - ${item.action}`).join("\n")}`
  ].join("\n\n");
}
