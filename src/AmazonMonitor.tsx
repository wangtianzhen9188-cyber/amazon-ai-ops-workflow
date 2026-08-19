import { useEffect, useMemo, useState } from "react";
import type * as React from "react";
import { Activity, AlertTriangle, Archive, ArchiveRestore, BarChart3, Bot, Database, Download, FileText, History, Loader2, Pencil, Play, RefreshCw, Save, Send, ShieldCheck, Store } from "lucide-react";
import {
  analyzeAmazonMonitor,
  applyAmazonRecommendation,
  collectAmazonData,
  getAmazonActionImpacts,
  getAmazonAsinDiagnostics,
  getAmazonConversionRootCauses,
  getAmazonDailyReports,
  getAmazonInventoryForecast,
  getAmazonKeywordOpportunities,
  getAmazonReadiness,
  getAmazonMetrics,
  getAmazonMonitorConfig,
  getAmazonPolicies,
  getAmazonRecommendations,
  getAmazonReviewInsights,
  getAmazonSkuCosts,
  getAmazonSnapshots,
  getAmazonStores,
  getAmazonTrends,
  getFeishuConfig,
  importAmazonReviews,
  optimizeAmazonAds,
  previewAmazonRecommendation,
  runAmazonDailyReport,
  saveFeishuConfig,
  saveAmazonMonitorConfig,
  saveAmazonPolicy,
  saveAmazonSkuCost,
  saveActiveAmazonStore,
  saveAmazonStoreArchived,
  sendAmazonDailyReportToFeishu,
  simulateAmazonWhatIf,
  testFeishuConfig
} from "./api";
import type { AmazonActionImpactResult, AmazonActionImpactReview, AmazonAdOptimizationItem, AmazonAdOptimizationReport, AmazonAdPrecisionMetric, AmazonAsinDiagnostic, AmazonAsinDiagnosticsResult, AmazonConversionRootCauseResult, AmazonDailyReport, AmazonInventoryForecastResult, AmazonKeywordOpportunityResult, AmazonMetricPolicy, AmazonMetricsSummary, AmazonMonitorAnalysisResult, AmazonMonitorConfig, AmazonRecommendation, AmazonReviewInsightsResult, AmazonReviewTheme, AmazonSkuCost, AmazonSnapshotsResult, AmazonStoreContext, AmazonStoreSource, AmazonTrendAnalysis, AmazonTrendMetric, AmazonWhatIfInput, AmazonWhatIfResult, AmazonWorkflowReadiness, FeishuConfigInput, PublicFeishuConfig } from "./types";
import { getAmazonCsvCoreCoverage } from "./amazonCsv";
import { cx, formatTime } from "./utils";

const defaultConfig: AmazonMonitorConfig = {
  marketplace: "Amazon US",
  currency: "USD",
  marketplaceTimeZone: "America/Los_Angeles",
  dailyRunTime: "09:00",
  targetAcos: 0.3,
  breakEvenAcos: 0.42,
  grossMarginPercent: 0.45,
  maxProductCostPercent: 0.45,
  maxAdCostPercent: 0.3,
  maxTotalCostPercent: 0.75,
  minCtr: 0.02,
  minConversionRate: 0.08,
  autoBidEnabled: true,
  maxBidChangePercent: 0.1,
  requireConsecutiveDays: 2,
  minClicks: 10,
  minSpend: 10,
  minOrdersForBidIncrease: 2,
  dataLagDays: 2,
  maxSnapshotAgeHours: 36,
  executionMode: "dry-run"
};

const defaultFeishu: PublicFeishuConfig = {
  webhookConfigured: false,
  webhookMasked: "",
  signSecretConfigured: false,
  signSecretMasked: "",
  dailyReportEnabled: false,
  sendTime: "09:00"
};

const defaultFeishuForm: FeishuConfigInput = {
  webhookUrl: "",
  signSecret: "",
  dailyReportEnabled: false,
  sendTime: "09:00"
};

const defaultCostForm: Partial<AmazonSkuCost> = {
  storeId: "amazon-us-store",
  asin: "",
  sku: "",
  landedUnitCost: 0,
  amazonFeePerUnit: 0,
  otherCostPerUnit: 0
};

const defaultPolicyForm: Partial<AmazonMetricPolicy> = {
  storeId: "amazon-us-store",
  asin: "*",
  targetAcos: 0.3,
  maxProductCostPercent: 0.45,
  maxAdCostPercent: 0.3,
  maxTotalCostPercent: 0.75,
  minCtr: 0.02,
  minConversionRate: 0.08,
  maxBidChangePercent: 0.1
};

const defaultWhatIfForm = {
  trafficDeltaPercent: 0,
  ctrDeltaPercent: 0,
  conversionDeltaPercent: 0,
  cpcDeltaPercent: 0
};

const emptyStoreContext: AmazonStoreContext = {
  stores: [],
  archivedStores: [],
  activeStoreId: "",
  selectionMode: "none",
  lockedBySession: false,
  sessionStoreId: ""
};

const sampleAdCsv = [
  "Date,Advertised ASIN,Advertised SKU,Campaign ID,Campaign Name,Ad Group Name,Targeting ID,Targeting,Match Type,Status,Suggested Bid,Bid,Impressions,Clicks,Click-Thru Rate (CTR),Spend,Cost Per Click (CPC),7 Day Total Orders (#),7 Day Total Sales,ACOS,ROAS",
  "2026-07-20,B0TLINK001,SKU-CHAIR-1,camp-1,US-SP-Exact,Core,target-1,rattan bar stools,Exact,Enabled,1.50,0.90,1000,40,4.00%,$55.00,$1.38,0,$0,0%,0",
  "2026-07-20,B0TLINK001,SKU-CHAIR-1,camp-1,US-SP-Exact,Core,target-2,counter height bar stools,Exact,Enabled,1.52,0.82,800,25,3.10%,$35.00,$1.40,3,$390.00,9.00%,11.14"
].join("\n");

const sampleListingCsv = [
  "ASIN,SKU,Title,Status,Price,Buy Box,可售状态,A+状态,图片数",
  "B0TLINK001,SKU-CHAIR-1,High Back Rattan Bar Stool,Active,129.99,Won,Sellable,Active,7"
].join("\n");

const sampleCampaignCsv = [
  "Campaign ID,Campaign Name,Targeting Type,Status,Impressions,Clicks,Spend,7 Day Total Orders (#),7 Day Total Sales",
  "camp-1,US-SP-Exact,Manual,Enabled,1800,65,$90.00,3,$390.00"
].join("\n");

const sampleSearchTermCsv = [
  "Start Date,End Date,Advertised ASIN,Advertised SKU,Campaign Name,Ad Group Name,Targeting,Customer Search Term,Impressions,Clicks,Spend,7 Day Total Orders (#),7 Day Total Sales,ACOS",
  "2026-07-14,2026-07-20,B0TLINK001,SKU-CHAIR-1,US-SP-Exact,Core,rattan bar stools,cheap wicker chair,500,20,$30.00,0,$0,0%",
  "2026-07-14,2026-07-20,B0TLINK001,SKU-CHAIR-1,US-SP-Exact,Core,counter height bar stools,best counter height stools,800,25,$35.00,3,$390.00,9.00%"
].join("\n");

const sampleReviewCsv = [
  "ASIN,SKU,Review ID,Rating,Review Title,Review Body,Review Date,Verified Purchase,Question,Answer",
  'B0TLINK001,SKU-CHAIR-1,R-1,2,Poor instructions,"Assembly instructions are unclear and the screw holes do not align",2026-07-18,Yes,"Does it include all tools?","A hex key is included"'
].join("\n");

const sampleInventoryCsv = [
  "ASIN,SKU,可售库存,预留,在途,日均销量,补货周期,采购成本",
  "B0TLINK001,SKU-CHAIR-1,80,5,50,5,35,45"
].join("\n");

const sampleBusinessReportCsv = [
  "Date,(Child) ASIN,SKU,Sessions - Total,Page Views - Total,Buy Box Percentage,Units Ordered,Unit Session Percentage,Ordered Product Sales,Total Order Items,Amazon Fees",
  "2026-07-20,B0TLINK001,SKU-CHAIR-1,1200,1500,95%,36,3%,4680,36,900"
].join("\n");

export function AmazonMonitor() {
  const [config, setConfig] = useState<AmazonMonitorConfig>(defaultConfig);
  const [storeContext, setStoreContext] = useState<AmazonStoreContext>(emptyStoreContext);
  const [snapshots, setSnapshots] = useState<AmazonSnapshotsResult | null>(null);
  const [recommendations, setRecommendations] = useState<AmazonRecommendation[]>([]);
  const [dailyReports, setDailyReports] = useState<AmazonDailyReport[]>([]);
  const [feishu, setFeishu] = useState<PublicFeishuConfig>(defaultFeishu);
  const [feishuForm, setFeishuForm] = useState<FeishuConfigInput>(defaultFeishuForm);
  const [listingCsv, setListingCsv] = useState("");
  const [campaignCsv, setCampaignCsv] = useState("");
  const [adCsv, setAdCsv] = useState("");
  const [searchTermCsv, setSearchTermCsv] = useState("");
  const [reviewCsv, setReviewCsv] = useState("");
  const [inventoryCsv, setInventoryCsv] = useState("");
  const [businessReportCsv, setBusinessReportCsv] = useState("");
  const [summary, setSummary] = useState("");
  const [optimization, setOptimization] = useState<AmazonAdOptimizationReport | null>(null);
  const [metrics, setMetrics] = useState<AmazonMetricsSummary | null>(null);
  const [inventoryForecast, setInventoryForecast] = useState<AmazonInventoryForecastResult | null>(null);
  const [keywordOpportunities, setKeywordOpportunities] = useState<AmazonKeywordOpportunityResult | null>(null);
  const [conversionRootCauses, setConversionRootCauses] = useState<AmazonConversionRootCauseResult | null>(null);
  const [reviewInsights, setReviewInsights] = useState<AmazonReviewInsightsResult | null>(null);
  const [asinDiagnostics, setAsinDiagnostics] = useState<AmazonAsinDiagnosticsResult | null>(null);
  const [trendAnalysis, setTrendAnalysis] = useState<AmazonTrendAnalysis | null>(null);
  const [actionImpacts, setActionImpacts] = useState<AmazonActionImpactResult | null>(null);
  const [metricWindowDays, setMetricWindowDays] = useState<7 | 14 | 30>(7);
  const [reviewWindowDays, setReviewWindowDays] = useState<30 | 90 | 180>(90);
  const [readiness, setReadiness] = useState<AmazonWorkflowReadiness | null>(null);
  const [whatIfForm, setWhatIfForm] = useState(defaultWhatIfForm);
  const [whatIfResult, setWhatIfResult] = useState<AmazonWhatIfResult | null>(null);
  const [skuCosts, setSkuCosts] = useState<AmazonSkuCost[]>([]);
  const [costForm, setCostForm] = useState<Partial<AmazonSkuCost>>(defaultCostForm);
  const [policies, setPolicies] = useState<AmazonMetricPolicy[]>([]);
  const [policyForm, setPolicyForm] = useState<Partial<AmazonMetricPolicy>>(defaultPolicyForm);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const csvCoreCoverage = getAmazonCsvCoreCoverage({
    listingCsv,
    targetingCsv: adCsv,
    inventoryCsv,
    businessReportCsv
  });

  const stats = useMemo(() => ({
    listings: snapshots?.listings.length || 0,
    ads: snapshots?.adTargets.length || 0,
    inventory: snapshots?.inventory.length || 0,
    keywords: snapshots?.keywordAssets?.length || 0,
    reviews: snapshots?.reviews?.length || 0,
    open: recommendations.filter((item) => item.status === "open").length,
    auto: recommendations.filter((item) => item.allowAutoApply && item.status === "open").length,
    p0: recommendations.filter((item) => item.priority === "P0" && item.status === "open").length
  }), [recommendations, snapshots]);
  const activeStore = useMemo(
    () => storeContext.stores.find((item) => item.id === storeContext.activeStoreId) || null,
    [storeContext]
  );

  useEffect(() => {
    refreshAll();
  }, []);

  const refreshAll = async (requestedStoreId?: string) => {
    setBusy("refresh");
    try {
      const nextStoreContext = await withRefreshTimeout(getAmazonStores(), "店铺列表");
      const scopedStoreId = requestedStoreId || nextStoreContext.activeStoreId;
      setStoreContext(nextStoreContext);
      const [nextConfig, nextSnapshots, nextRecommendations, nextFeishu, nextReports, nextMetrics, nextInventoryForecast, nextKeywordOpportunities, nextConversionRootCauses, nextReviewInsights, nextAsinDiagnostics, nextTrends, nextActionImpacts, nextCosts, nextPolicies, nextReadiness] = await Promise.allSettled([
        withRefreshTimeout(getAmazonMonitorConfig(), "监控配置"),
        withRefreshTimeout(getAmazonSnapshots(scopedStoreId), "历史快照"),
        withRefreshTimeout(getAmazonRecommendations("open", scopedStoreId), "建议列表"),
        withRefreshTimeout(getFeishuConfig(), "飞书配置"),
        withRefreshTimeout(getAmazonDailyReports(scopedStoreId), "日报历史"),
        withRefreshTimeout(getAmazonMetrics(metricWindowDays, scopedStoreId), "精准指标"),
        withRefreshTimeout(getAmazonInventoryForecast(metricWindowDays, scopedStoreId), "库存预测"),
        withRefreshTimeout(getAmazonKeywordOpportunities(scopedStoreId), "关键词机会矩阵"),
        withRefreshTimeout(getAmazonConversionRootCauses(metricWindowDays, scopedStoreId), "转化根因候选"),
        withRefreshTimeout(getAmazonReviewInsights(reviewWindowDays, scopedStoreId), "Review/Q&A 洞察"),
        withRefreshTimeout(getAmazonAsinDiagnostics(metricWindowDays, scopedStoreId), "ASIN 诊断"),
        withRefreshTimeout(getAmazonTrends(scopedStoreId), "跨周期诊断"),
        withRefreshTimeout(getAmazonActionImpacts(scopedStoreId), "竞价效果复盘"),
        withRefreshTimeout(getAmazonSkuCosts(), "SKU 成本"),
        withRefreshTimeout(getAmazonPolicies(), "阈值覆盖"),
        withRefreshTimeout(getAmazonReadiness(), "就绪检查")
      ]);
      const failures: string[] = [];
      applyRefreshResult(nextConfig, "监控配置", setConfig, failures);
      applyRefreshResult(nextSnapshots, "历史快照", setSnapshots, failures);
      applyRefreshResult(nextRecommendations, "建议列表", setRecommendations, failures);
      applyRefreshResult(nextReports, "日报历史", setDailyReports, failures);
      applyRefreshResult(nextMetrics, "精准指标", setMetrics, failures);
      applyRefreshResult(nextInventoryForecast, "库存预测", setInventoryForecast, failures);
      applyRefreshResult(nextKeywordOpportunities, "关键词机会矩阵", setKeywordOpportunities, failures);
      applyRefreshResult(nextConversionRootCauses, "转化根因候选", setConversionRootCauses, failures);
      applyRefreshResult(nextReviewInsights, "Review/Q&A 洞察", setReviewInsights, failures);
      applyRefreshResult(nextAsinDiagnostics, "ASIN 诊断", setAsinDiagnostics, failures);
      applyRefreshResult(nextTrends, "跨周期诊断", setTrendAnalysis, failures);
      applyRefreshResult(nextActionImpacts, "竞价效果复盘", setActionImpacts, failures);
      applyRefreshResult(nextCosts, "SKU 成本", setSkuCosts, failures);
      applyRefreshResult(nextPolicies, "阈值覆盖", setPolicies, failures);
      applyRefreshResult(nextReadiness, "就绪检查", setReadiness, failures);
      if (nextFeishu.status === "fulfilled") {
        setFeishu(nextFeishu.value);
        setFeishuForm((current) => ({
          ...current,
          dailyReportEnabled: nextFeishu.value.dailyReportEnabled,
          sendTime: nextFeishu.value.sendTime
        }));
      } else {
        failures.push(`飞书配置：${refreshFailureMessage(nextFeishu.reason)}`);
      }
      if (scopedStoreId) {
        setCostForm((current) => ({ ...current, storeId: scopedStoreId }));
        setPolicyForm((current) => ({ ...current, storeId: scopedStoreId }));
      }
      setMessage(failures.length > 0
        ? `监控数据部分刷新：${scopedStoreId || "未选择店铺"}；${failures.join("；")}`
        : scopedStoreId ? `监控数据已刷新：${scopedStoreId}` : "暂无 Amazon 店铺数据");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const saveConfig = async () => {
    setBusy("save");
    try {
      const saved = await saveAmazonMonitorConfig(config);
      setConfig(saved);
      setMessage("监控配置已保存");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const changeStore = async (storeId: string) => {
    setBusy("store-switch");
    try {
      const next = await saveActiveAmazonStore(storeId);
      setStoreContext(next);
      setOptimization(null);
      setWhatIfResult(null);
      setInventoryForecast(null);
      setKeywordOpportunities(null);
      setConversionRootCauses(null);
      setReviewInsights(null);
      setAsinDiagnostics(null);
      setTrendAnalysis(null);
      setActionImpacts(null);
      setSummary("");
      await refreshAll(next.activeStoreId);
      setMessage(`已切换数据店铺：${next.activeStoreId}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const changeStoreArchive = async (storeId: string, archived: boolean) => {
    setBusy(`store-archive:${storeId}`);
    try {
      const next = await saveAmazonStoreArchived(storeId, archived);
      setStoreContext(next);
      setOptimization(null);
      setInventoryForecast(null);
      setKeywordOpportunities(null);
      setConversionRootCauses(null);
      setReviewInsights(null);
      setAsinDiagnostics(null);
      setTrendAnalysis(null);
      setActionImpacts(null);
      setSummary("");
      await refreshAll(next.activeStoreId);
      setMessage(`已${archived ? "隐藏" : "恢复"}数据店铺：${storeId}。历史快照未删除。`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const collectSample = async () => {
    setBusy("collect");
    try {
      const result = await collectAmazonData({
        source: "sample",
        storeId: "amazon-us-demo",
        storeName: "Amazon US 演示店铺",
        seedHistory: true
      });
      setMessage(`${result.message} ${result.run.summary}`);
      await refreshAll();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const collectZiniao = async () => {
    setBusy("collect-ziniao");
    try {
      const result = await collectAmazonData({ source: "ziniao-page", seedHistory: false });
      setMessage(`${result.message} ${result.run.summary} 关键词资产 ${result.keywordAssets.length} 条。`);
      await refreshAll();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const collectZiniaoWithAssistedAdsExport = async () => {
    setBusy("collect-ziniao-assisted");
    try {
      const result = await collectAmazonData({
        source: "ziniao-page",
        assistedAdsExport: true,
        seedHistory: false
      });
      setMessage(`${result.message} ${result.run.summary} 关键词资产 ${result.keywordAssets.length} 条。`);
      await refreshAll();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const changeMetricWindow = async (windowDays: 7 | 14 | 30) => {
    setMetricWindowDays(windowDays);
    setBusy("metrics");
    try {
      const [nextMetrics, nextForecast, nextDiagnostics, nextRootCauses] = await Promise.all([
        getAmazonMetrics(windowDays, storeContext.activeStoreId),
        getAmazonInventoryForecast(windowDays, storeContext.activeStoreId),
        getAmazonAsinDiagnostics(windowDays, storeContext.activeStoreId),
        getAmazonConversionRootCauses(windowDays, storeContext.activeStoreId)
      ]);
      setMetrics(nextMetrics);
      setInventoryForecast(nextForecast);
      setAsinDiagnostics(nextDiagnostics);
      setConversionRootCauses(nextRootCauses);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const changeReviewWindow = async (windowDays: 30 | 90 | 180) => {
    setReviewWindowDays(windowDays);
    setBusy("review-window");
    try {
      setReviewInsights(await getAmazonReviewInsights(windowDays, storeContext.activeStoreId));
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const runWhatIf = async () => {
    if (!storeContext.activeStoreId) {
      setMessage("请先选择数据店铺。");
      return;
    }
    setBusy("what-if");
    try {
      const input: AmazonWhatIfInput = {
        ...whatIfForm,
        storeId: storeContext.activeStoreId,
        windowDays: metricWindowDays
      };
      const result = await simulateAmazonWhatIf(input);
      setWhatIfResult(result);
      setMessage(`What-if 模拟完成：${whatIfStatusLabel(result.status)}。`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const runReadinessCheck = async () => {
    setBusy("readiness");
    try {
      const result = await getAmazonReadiness(true);
      setReadiness(result);
      setMessage(`就绪检查完成：阻断 ${result.blockerCount} 项，提醒 ${result.warningCount} 项`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const collectCsv = async () => {
    setBusy("csv");
    try {
      const result = await collectAmazonData({
        source: "csv",
        storeId: storeContext.activeStoreId || "amazon-us-store",
        storeName: activeStore?.name || "Amazon US CSV 店铺",
        listingCsv,
        campaignCsv,
        targetingCsv: adCsv,
        searchTermCsv,
        reviewCsv,
        inventoryCsv,
        businessReportCsv,
        seedHistory: false
      });
      setMessage(`${result.message} ${result.run.summary}`);
      await refreshAll();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const analyze = async () => {
    setBusy("analyze");
    try {
      if (!storeContext.activeStoreId) throw new Error("请先选择店铺或导入 Amazon 数据。");
      const result: AmazonMonitorAnalysisResult = await analyzeAmazonMonitor(storeContext.activeStoreId);
      setSummary(result.summary);
      setRecommendations(result.recommendations);
      await refreshAll();
      setMessage(`分析完成：${result.mode === "api" ? "GPT-5.5 / 中转站" : "规则引擎"}，${result.recommendations.length} 条建议`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const applyRecommendation = async (id: string) => {
    setBusy(id);
    try {
      const preview = await previewAmazonRecommendation(id);
      if (!preview.allowed) {
        setMessage(preview.message);
        return;
      }
      if (preview.executionMode === "live") {
        const pageEvidence = preview.pagePreflight
          ? `\n匹配方式：${preview.pagePreflight.matchedBy === "target-id" ? "Target ID" : "目标词"}；页面竞价：${preview.pagePreflight.currentBid?.toFixed(2) ?? "不可读取"}`
          : "";
        if (!window.confirm(`${preview.message}${pageEvidence}\n\n确认写回 ${preview.originalValue.toFixed(2)} -> ${preview.newValue.toFixed(2)}？`)) return;
      }
      const action = await applyAmazonRecommendation(id);
      setMessage(action.resultMessage);
      await refreshAll();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const saveCost = async () => {
    setBusy("cost-save");
    try {
      if (!costForm.asin || !costForm.sku) throw new Error("请填写 ASIN 和 SKU。");
      const saved = await saveAmazonSkuCost(costForm);
      setSkuCosts(await getAmazonSkuCosts());
      setCostForm({ ...defaultCostForm, storeId: saved.storeId });
      setMetrics(await getAmazonMetrics(metricWindowDays, storeContext.activeStoreId));
      setMessage(`SKU 成本已保存：${saved.asin}/${saved.sku}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const importReviews = async () => {
    setBusy("review-import");
    try {
      if (!storeContext.activeStoreId) throw new Error("请先选择已有 Amazon 店铺。");
      if (!reviewCsv.trim()) throw new Error("请先粘贴 Review/Q&A CSV。");
      const result = await importAmazonReviews({
        storeId: storeContext.activeStoreId,
        marketplace: activeStore?.marketplace || config.marketplace,
        csv: reviewCsv
      });
      setReviewInsights(result.insights);
      setMessage(`Review/Q&A 已独立导入 ${result.imported} 条；未创建空的核心采集批次。`);
      await refreshAll(storeContext.activeStoreId);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const savePolicy = async () => {
    setBusy("policy-save");
    try {
      const saved = await saveAmazonPolicy(policyForm);
      setPolicies(await getAmazonPolicies());
      setMessage(`指标阈值已保存：${saved.storeId}/${saved.asin}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const optimizeAds = async () => {
    setBusy("optimize");
    try {
      if (!storeContext.activeStoreId) throw new Error("请先选择店铺或导入 Amazon 数据。");
      const result = await optimizeAmazonAds(storeContext.activeStoreId);
      setOptimization(result);
      setMessage(`Ad optimization ready: ${result.mode}; bid=${result.bidAdjustments.length}; conversion=${result.conversionActions.length}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const saveFeishu = async () => {
    setBusy("feishu-save");
    try {
      const saved = await saveFeishuConfig(feishuForm);
      setFeishu(saved);
      setFeishuForm((current) => ({
        ...current,
        webhookUrl: "",
        signSecret: "",
        dailyReportEnabled: saved.dailyReportEnabled,
        sendTime: saved.sendTime
      }));
      setMessage("飞书日报配置已保存");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const testFeishu = async () => {
    setBusy("feishu-test");
    try {
      const result = await testFeishuConfig(feishuForm);
      const saved = await getFeishuConfig();
      setFeishu(saved);
      setMessage(result.message);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const runDailyReport = async () => {
    setBusy("daily-report");
    try {
      if (!storeContext.activeStoreId) throw new Error("请先选择店铺或导入 Amazon 数据。");
      const report = await runAmazonDailyReport({ collect: false, sendFeishu: true, storeId: storeContext.activeStoreId });
      setDailyReports(await getAmazonDailyReports(storeContext.activeStoreId));
      setMessage(`日报已生成：飞书状态 ${report.feishuStatus}`);
      await refreshAll();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const sendReport = async (id: string) => {
    setBusy(`send-${id}`);
    try {
      const report = await sendAmazonDailyReportToFeishu(id);
      setDailyReports(await getAmazonDailyReports(storeContext.activeStoreId));
      setMessage(report.feishuMessage);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="monitor-panel" id="amazon-monitor">
      <header className="monitor-titlebar">
        <div>
          <h2><Activity size={16} />亚马逊每日监控闭环</h2>
          <p>采集层 → 标准化数据层 → AI 诊断层 → 规则决策层 → 自动化执行层 → 审计日志层</p>
          <div className="monitor-store-control">
            <label className="monitor-store-selector">
              <span><Store size={13} />当前数据店铺</span>
              <select
                aria-label="当前数据店铺"
                value={storeContext.activeStoreId}
                disabled={storeContext.lockedBySession || busy === "store-switch" || storeContext.stores.length === 0}
                onChange={(event) => changeStore(event.target.value)}
              >
                {storeContext.stores.length === 0 ? <option value="">暂无店铺</option> : null}
                {storeContext.stores.map((store) => (
                  <option value={store.id} key={store.id}>{store.name} · {store.id} · {store.marketplace} · {storeSourceLabel(store.source)}</option>
                ))}
              </select>
              <small>
                {storeContext.lockedBySession
                  ? "紫鸟会话已锁定"
                  : activeStore
                    ? `${storeSourceLabel(activeStore.source)} · 最近采集 ${formatStoreDate(activeStore.lastCollectedAt)}`
                    : "先采集或导入数据"}
              </small>
            </label>
            <button
              type="button"
              className="monitor-store-icon"
              title="隐藏当前店铺（不删除历史数据）"
              aria-label="隐藏当前店铺"
              disabled={!activeStore || storeContext.lockedBySession || Boolean(busy)}
              onClick={() => activeStore && changeStoreArchive(activeStore.id, true)}
            >
              {busy === `store-archive:${activeStore?.id}` ? <Loader2 size={14} className="spin" /> : <Archive size={14} />}
            </button>
          </div>
          {storeContext.archivedStores.length > 0 ? (
            <details className="monitor-archived-stores">
              <summary>已隐藏店铺 {storeContext.archivedStores.length}</summary>
              <div>
                {storeContext.archivedStores.map((store) => (
                  <span key={store.id}>
                    <b>{store.name}</b>
                    <small>{store.id} · {storeSourceLabel(store.source)} · {formatStoreDate(store.lastCollectedAt)}</small>
                    <button
                      type="button"
                      title="恢复店铺"
                      aria-label={`恢复店铺 ${store.name}`}
                      disabled={Boolean(busy)}
                      onClick={() => changeStoreArchive(store.id, false)}
                    >
                      {busy === `store-archive:${store.id}` ? <Loader2 size={13} className="spin" /> : <ArchiveRestore size={13} />}
                    </button>
                  </span>
                ))}
              </div>
            </details>
          ) : null}
        </div>
        <div className="monitor-actions">
          <ActionButton icon={<Save size={14} />} label="保存配置" busy={busy === "save"} onClick={saveConfig} />
          <ActionButton icon={<Database size={14} />} label="紫鸟真实采集" busy={busy === "collect-ziniao"} onClick={collectZiniao} />
          <ActionButton
            icon={<Download size={14} />}
            label="辅助 Ads 导出"
            busy={busy === "collect-ziniao-assisted"}
            title="打开 Amazon Ads 报表页并等待本轮导出文件"
            onClick={collectZiniaoWithAssistedAdsExport}
          />
          <ActionButton icon={<Database size={14} />} label="样例采集" busy={busy === "collect"} onClick={collectSample} />
          <ActionButton
            icon={<BarChart3 size={14} />}
            label="CSV采集"
            busy={busy === "csv"}
            disabled={!csvCoreCoverage.ready}
            title={csvCoreCoverage.ready ? "运行 CSV 采集" : "请先导入 Listing、Targeting、库存和 Business Reports"}
            onClick={collectCsv}
          />
          <span className="mode-badge">CSV 核心 {csvCoreCoverage.count}/{csvCoreCoverage.total}</span>
          <ActionButton icon={<Bot size={14} />} label="AI/规则分析" busy={busy === "analyze"} onClick={analyze} />
          <ActionButton icon={<Bot size={14} />} label="GPT广告优化" busy={busy === "optimize"} onClick={optimizeAds} />
          <ActionButton icon={<RefreshCw size={14} />} label="刷新" busy={busy === "refresh"} onClick={refreshAll} />
        </div>
      </header>

      <div className="monitor-stats">
        <Metric label="Listing 快照" value={stats.listings} />
        <Metric label="广告快照" value={stats.ads} />
        <Metric label="库存快照" value={stats.inventory} />
        <Metric label="关键词资产" value={stats.keywords} />
        <Metric label="Review 证据" value={stats.reviews} />
        <Metric label="P0 风险" value={stats.p0} danger={stats.p0 > 0} />
        <Metric label="可自动调价" value={stats.auto} />
      </div>

      <ReadinessPanel readiness={readiness} busy={busy === "readiness"} onCheck={runReadinessCheck} />

      <MetricsSummary metrics={metrics} windowDays={metricWindowDays} busy={busy === "metrics"} onWindowChange={changeMetricWindow} />

      <InventoryForecastPanel result={inventoryForecast} />

      <AsinDiagnosticsPanel result={asinDiagnostics} />

      <TrendAnalysisPanel analysis={trendAnalysis} />

      <WhatIfSimulator
        form={whatIfForm}
        result={whatIfResult}
        busy={busy === "what-if"}
        onChange={(field, value) => setWhatIfForm((current) => ({ ...current, [field]: value }))}
        onRun={runWhatIf}
      />

      <WorkflowPhaseStrip />

      <PersistedDataAssets snapshots={snapshots} />

      <KeywordOpportunityPanel result={keywordOpportunities} />

      <ReviewInsightsPanel
        result={reviewInsights}
        windowDays={reviewWindowDays}
        busy={busy === "review-window"}
        onWindowChange={changeReviewWindow}
      />

      <ConversionRootCausePanel result={conversionRootCauses} />

      <div className="monitor-config-grid">
        <ConfigNumber label="目标 ACOS" value={config.targetAcos} percent onChange={(value) => setConfig((current) => ({ ...current, targetAcos: value }))} />
        <ConfigNumber label="盈亏平衡 ACOS" value={config.breakEvenAcos} percent onChange={(value) => setConfig((current) => ({ ...current, breakEvenAcos: value }))} />
        <ConfigNumber label="毛利率估算" value={config.grossMarginPercent} percent onChange={(value) => setConfig((current) => ({ ...current, grossMarginPercent: value }))} />
        <ConfigNumber label="产品成本上限" value={config.maxProductCostPercent} percent onChange={(value) => setConfig((current) => ({ ...current, maxProductCostPercent: value }))} />
        <ConfigNumber label="广告成本上限" value={config.maxAdCostPercent} percent onChange={(value) => setConfig((current) => ({ ...current, maxAdCostPercent: value }))} />
        <ConfigNumber label="总成本上限" value={config.maxTotalCostPercent} percent onChange={(value) => setConfig((current) => ({ ...current, maxTotalCostPercent: value }))} />
        <ConfigNumber label="最低点击率" value={config.minCtr} percent onChange={(value) => setConfig((current) => ({ ...current, minCtr: value }))} />
        <ConfigNumber label="最低转化率" value={config.minConversionRate} percent onChange={(value) => setConfig((current) => ({ ...current, minConversionRate: value }))} />
        <ConfigNumber label="单次调价上限" value={config.maxBidChangePercent} percent onChange={(value) => setConfig((current) => ({ ...current, maxBidChangePercent: value }))} />
        <ConfigNumber label="连续天数" value={config.requireConsecutiveDays} onChange={(value) => setConfig((current) => ({ ...current, requireConsecutiveDays: value }))} />
        <ConfigNumber label="最低点击" value={config.minClicks} onChange={(value) => setConfig((current) => ({ ...current, minClicks: value }))} />
        <ConfigNumber label="最低花费" value={config.minSpend} onChange={(value) => setConfig((current) => ({ ...current, minSpend: value }))} />
        <ConfigNumber label="加价最低订单" value={config.minOrdersForBidIncrease} onChange={(value) => setConfig((current) => ({ ...current, minOrdersForBidIncrease: value }))} />
        <ConfigNumber label="归因延迟天数" value={config.dataLagDays} onChange={(value) => setConfig((current) => ({ ...current, dataLagDays: value }))} />
        <ConfigNumber label="快照有效期（小时）" value={config.maxSnapshotAgeHours} onChange={(value) => setConfig((current) => ({ ...current, maxSnapshotAgeHours: value }))} />
        <label className="audit-field">
          <span>自动调价</span>
          <select value={config.autoBidEnabled ? "on" : "off"} onChange={(event) => setConfig((current) => ({ ...current, autoBidEnabled: event.target.value === "on" }))}>
            <option value="on">开启</option>
            <option value="off">关闭</option>
          </select>
        </label>
        <label className="audit-field">
          <span>执行模式</span>
          <select value={config.executionMode} onChange={(event) => setConfig((current) => ({ ...current, executionMode: event.target.value as AmazonMonitorConfig["executionMode"] }))}>
            <option value="dry-run">Dry-run 只记日志</option>
            <option value="live">Live 真实写回</option>
          </select>
        </label>
      </div>

      <div className="daily-report-layout cost-policy-layout">
        <section className="audit-panel">
          <header><h2>SKU 精准成本</h2><span className="mode-badge">{skuCosts.length} 条</span></header>
          <div className="amazon-form-grid two">
            <TextField label="店铺 ID" value={String(costForm.storeId || "")} onChange={(value) => setCostForm((current) => ({ ...current, storeId: value }))} />
            <TextField label="ASIN" value={String(costForm.asin || "")} onChange={(value) => setCostForm((current) => ({ ...current, asin: value.toUpperCase() }))} />
            <TextField label="SKU" value={String(costForm.sku || "")} onChange={(value) => setCostForm((current) => ({ ...current, sku: value }))} />
            <PlainNumberField label="到岸成本 / 件" value={Number(costForm.landedUnitCost || 0)} onChange={(value) => setCostForm((current) => ({ ...current, landedUnitCost: value }))} />
            <PlainNumberField label="Amazon/FBA 费 / 件" value={Number(costForm.amazonFeePerUnit || 0)} onChange={(value) => setCostForm((current) => ({ ...current, amazonFeePerUnit: value }))} />
            <PlainNumberField label="其他成本 / 件" value={Number(costForm.otherCostPerUnit || 0)} onChange={(value) => setCostForm((current) => ({ ...current, otherCostPerUnit: value }))} />
          </div>
          <ActionButton icon={<Save size={14} />} label="保存 SKU 成本" busy={busy === "cost-save"} onClick={saveCost} />
          <p className="monitor-note">未配置到岸成本或 Amazon/FBA 费用时，系统标记数据不完整并禁止自动加价。</p>
        </section>

        <section className="audit-panel">
          <header><h2>店铺 / ASIN 阈值覆盖</h2><span className="mode-badge">{policies.length} 条</span></header>
          <div className="amazon-form-grid two">
            <TextField label="店铺 ID" value={String(policyForm.storeId || "")} onChange={(value) => setPolicyForm((current) => ({ ...current, storeId: value }))} />
            <TextField label="ASIN（* 表示全店）" value={String(policyForm.asin || "*")} onChange={(value) => setPolicyForm((current) => ({ ...current, asin: value.toUpperCase() }))} />
            <PercentField label="目标 ACOS" value={Number(policyForm.targetAcos || 0)} onChange={(value) => setPolicyForm((current) => ({ ...current, targetAcos: value }))} />
            <PercentField label="产品成本上限" value={Number(policyForm.maxProductCostPercent || 0)} onChange={(value) => setPolicyForm((current) => ({ ...current, maxProductCostPercent: value }))} />
            <PercentField label="广告成本上限" value={Number(policyForm.maxAdCostPercent || 0)} onChange={(value) => setPolicyForm((current) => ({ ...current, maxAdCostPercent: value }))} />
            <PercentField label="总成本上限" value={Number(policyForm.maxTotalCostPercent || 0)} onChange={(value) => setPolicyForm((current) => ({ ...current, maxTotalCostPercent: value }))} />
            <PercentField label="最低广告 CTR" value={Number(policyForm.minCtr || 0)} onChange={(value) => setPolicyForm((current) => ({ ...current, minCtr: value }))} />
            <PercentField label="最低广告 / Listing CVR" value={Number(policyForm.minConversionRate || 0)} onChange={(value) => setPolicyForm((current) => ({ ...current, minConversionRate: value }))} />
            <PercentField label="单次竞价变化上限" value={Number(policyForm.maxBidChangePercent || 0)} onChange={(value) => setPolicyForm((current) => ({ ...current, maxBidChangePercent: value }))} />
          </div>
          <ActionButton icon={<Save size={14} />} label="保存阈值覆盖" busy={busy === "policy-save"} onClick={savePolicy} />
          <p className="monitor-note">优先级：ASIN 阈值 → 店铺阈值（ASIN=*）→ 全局默认值。</p>
          {policies.length > 0 ? (
            <div className="recommendation-table-wrap policy-table-wrap">
              <table className="recommendation-table">
                <thead><tr><th>店铺 / ASIN</th><th>目标 ACOS</th><th>产品成本</th><th>广告成本</th><th>总成本</th><th>最低 CTR</th><th>最低 CVR</th><th>调价上限</th><th>编辑</th></tr></thead>
                <tbody>
                  {policies.map((item) => (
                    <tr key={`${item.storeId}:${item.asin}`}>
                      <td><strong>{item.asin}</strong><small>{item.storeId}</small></td>
                      <td>{formatPercent(item.targetAcos)}</td>
                      <td>{formatPercent(item.maxProductCostPercent)}</td>
                      <td>{formatPercent(item.maxAdCostPercent)}</td>
                      <td>{formatPercent(item.maxTotalCostPercent)}</td>
                      <td>{formatPercent(item.minCtr)}</td>
                      <td>{formatPercent(item.minConversionRate)}</td>
                      <td>{formatPercent(item.maxBidChangePercent)}</td>
                      <td><button type="button" className="outline compact" title="载入此阈值配置" onClick={() => setPolicyForm({ ...defaultPolicyForm, ...item })}><Pencil size={13} />载入</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      </div>

      <div className="daily-report-layout">
        <section className="audit-panel">
          <header>
            <h2>飞书日报接口</h2>
            <span className={cx("mode-badge", feishu.webhookConfigured && "api")}>
              {feishu.webhookConfigured ? "已配置" : "未配置"}
            </span>
          </header>
          <form onSubmit={(event) => event.preventDefault()}>
            <input type="text" autoComplete="username" value="feishu-webhook" readOnly hidden />
            <div className="amazon-form-grid two">
              <label className="audit-field">
                <span>Webhook URL</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={feishuForm.webhookUrl || ""}
                  placeholder={feishu.webhookMasked || "粘贴飞书自定义机器人 Webhook"}
                  onChange={(event) => setFeishuForm((current) => ({ ...current, webhookUrl: event.target.value }))}
                />
              </label>
              <label className="audit-field">
                <span>签名密钥</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={feishuForm.signSecret || ""}
                  placeholder={feishu.signSecretMasked || "可选，开启签名校验时填写"}
                  onChange={(event) => setFeishuForm((current) => ({ ...current, signSecret: event.target.value }))}
                />
              </label>
              <label className="audit-field">
                <span>自动日报</span>
                <select value={feishuForm.dailyReportEnabled ? "on" : "off"} onChange={(event) => setFeishuForm((current) => ({ ...current, dailyReportEnabled: event.target.value === "on" }))}>
                  <option value="on">开启</option>
                  <option value="off">关闭</option>
                </select>
              </label>
              <label className="audit-field">
                <span>发送时间</span>
                <input
                  type="time"
                  value={feishuForm.sendTime || "09:00"}
                  onChange={(event) => setFeishuForm((current) => ({ ...current, sendTime: event.target.value }))}
                />
              </label>
            </div>
            <div className="monitor-actions left-actions">
              <ActionButton icon={<Save size={14} />} label="保存飞书" busy={busy === "feishu-save"} onClick={saveFeishu} />
              <ActionButton icon={<Send size={14} />} label="测试发送" busy={busy === "feishu-test"} onClick={testFeishu} />
              <ActionButton icon={<FileText size={14} />} label="生成并推送日报" busy={busy === "daily-report"} onClick={runDailyReport} />
            </div>
          </form>
          <p className="monitor-note">Webhook 和签名密钥只保存在本机 SQLite，前端只显示掩码；飞书发送失败不会阻断本地日报保存。</p>
        </section>

        <section className="audit-panel">
          <header>
            <h2>日报历史</h2>
            <span className="mode-badge">{dailyReports.length} 份</span>
          </header>
          <div className="daily-report-list">
            {dailyReports.length === 0 ? (
              <div className="amazon-empty compact-empty">暂无日报。点击“生成并推送日报”跑一次闭环。</div>
            ) : dailyReports.slice(0, 5).map((report) => (
              <article className="daily-report-card" key={report.id}>
                <div>
                  <strong>{report.reportDate} · {report.storeId}</strong>
                  <span className={cx("precision-status", report.feishuStatus === "sent" ? "ok" : report.feishuStatus === "send_failed" ? "over-limit" : "warning")}>{report.feishuStatus}</span>
                </div>
                <p>销售额 {formatMoney(report.metrics.totalSales)} · 广告花费 {formatMoney(report.metrics.totalAdSpend)} · ACOS {formatAcos(report.metrics.acos, report.metrics.totalAdSpend, report.metrics.totalAdSales)} · TACOS {formatPercent(report.metrics.tacos)} · Listing CVR {formatPercent(report.metrics.listingConversionRate)}</p>
                <p>采集覆盖 {coverageStatusLabel(report.collectionCoverage.coverageStatus)} · 核心决策 {report.collectionCoverage.decisionReady ? "已就绪" : "未就绪"}</p>
                <p>数据质量 {qualityStatusLabel(report.dataQuality.overall)} · AI {capabilityStatusLabel(report.dataQuality.capabilities.diagnosis.status)} · What-if {capabilityStatusLabel(report.dataQuality.capabilities.whatIf.status)} · Live 竞价 {capabilityStatusLabel(report.dataQuality.capabilities.liveBid.status)}</p>
                <p>关键词矩阵 收割 {report.keywordOpportunities.counts.harvest} · 高 ACOS {report.keywordOpportunities.counts["high-acos"]} · 转化缺口 {report.keywordOpportunities.counts["conversion-gap"]} · 浪费 {report.keywordOpportunities.counts.waste} · 仅人工确认</p>
                <p>根因候选 可用性阻断 {report.conversionRootCauses.counts["availability-blocker"]} · 流量/点击 {report.conversionRootCauses.counts["traffic-relevance"] + report.conversionRootCauses.counts["click-through-gap"]} · Listing 转化 {report.conversionRootCauses.counts["listing-conversion-gap"]} · 利润压力 {report.conversionRootCauses.counts["profit-pressure"]} · 仅人工确认</p>
                <p>Review/Q&A 证据 {report.reviewInsights.totalEvidence} · ASIN {report.reviewInsights.asinCount} · 重复负面主题 {report.reviewInsights.items.filter((item) => item.negativeCount >= 2).length} · 仅人工确认</p>
                <p>竞价复盘 改善 {report.actionImpact.counts.improved} · 恶化 {report.actionImpact.counts.degraded} · 待观察 {report.actionImpact.counts.pending} · 受干扰 {report.actionImpact.counts.confounded} · 回滚仅人工确认</p>
                <small>{report.feishuMessage || "本地已保存，等待推送"}</small>
                <button className="outline compact" disabled={Boolean(busy)} onClick={() => sendReport(report.id)}>
                  {busy === `send-${report.id}` ? <Loader2 className="spin" size={13} /> : <Send size={13} />}
                  补发飞书
                </button>
              </article>
            ))}
          </div>
        </section>
      </div>

      <div className="monitor-layout">
        <section className="audit-panel">
          <CsvReportField
            title="Listing 报表"
            value={listingCsv}
            onChange={setListingCsv}
            placeholder={sampleListingCsv.split("\n")[0]}
            note="核心报表：支持 ASIN/SKU/Title，也支持 item-name、seller-sku、asin1 等 Amazon 原生列名。"
            compact
          />
          <CsvReportField
            title="Targeting 报表"
            value={adCsv}
            onChange={setAdCsv}
            placeholder={sampleAdCsv.split("\n")[0]}
            note="核心报表：只有 Targeting 形成竞价快照；自动调价必须包含明确的单日 Date。"
            subheader
          />
          <CsvReportField
            title="库存/采购成本"
            value={inventoryCsv}
            onChange={setInventoryCsv}
            placeholder={sampleInventoryCsv.split("\n")[0]}
            note="核心报表：兼容可售/预留/在途和 Amazon FBA afn-* 库存列名。"
            compact
            subheader
          />
          <CsvReportField
            title="Business Reports"
            value={businessReportCsv}
            onChange={setBusinessReportCsv}
            placeholder={sampleBusinessReportCsv.split("\n")[0]}
            note="核心报表：必须提供明确的单日 Date；无日期区间汇总只保留审计，不进入精准指标。"
            subheader
          />
          <CsvReportField
            title="Campaign 报表"
            value={campaignCsv}
            onChange={setCampaignCsv}
            placeholder={sampleCampaignCsv.split("\n")[0]}
            note="运营补充：用于活动层成本与状态核对，不形成自动竞价目标。"
            compact
            subheader
          />
          <CsvReportField
            title="Search Term 报表"
            value={searchTermCsv}
            onChange={setSearchTermCsv}
            placeholder={sampleSearchTermCsv.split("\n")[0]}
            note="运营补充：沉淀高转化词、浪费词和人工否词候选。"
            subheader
          />
          <CsvReportField
            title="Review / Q&A 证据"
            value={reviewCsv}
            onChange={setReviewCsv}
            placeholder={sampleReviewCsv.split("\n")[0]}
            note="运营证据：支持 Review、Question、Answer；缺少评分时不臆测情绪，缺少日期时降低完整度。"
            subheader
          />
          <div className="monitor-actions left-actions review-import-actions">
            <ActionButton
              icon={<Download size={14} />}
              label="独立导入 Review"
              busy={busy === "review-import"}
              disabled={!reviewCsv.trim() || !storeContext.activeStoreId}
              title="只写入 Review/Q&A 证据，不创建核心采集批次"
              onClick={importReviews}
            />
          </div>
        </section>

        <section className="audit-panel">
          <header><h2>边界状态</h2></header>
          <div className="boundary-list">
            <span><ShieldCheck size={14} />仅广告关键词/投放目标竞价允许规则自动处理</span>
            <span><AlertTriangle size={14} />Listing、预算、否词、库存采购、合规动作强制人工确认</span>
            <span><ShieldCheck size={14} />单次调价最大 10%，连续 2 天命中同一规则才允许</span>
            <span><ShieldCheck size={14} />Campaign / Search Term 不参与竞价写回，区间报表不计入连续天数</span>
            <span><ShieldCheck size={14} />Live 写回前只读预检当前 Ads 页面、唯一目标、竞价原值和提交控件</span>
            <span><ShieldCheck size={14} />当前模式：{config.executionMode === "dry-run" ? "Dry-run，不改 Amazon 后台" : "Live，仅规则竞价可写回"}</span>
          </div>
          {message && <div className="monitor-message">{message}</div>}
          {summary && <p className="monitor-summary">{summary}</p>}
        </section>
      </div>

      <section className="audit-panel ad-optimizer-panel">
        <header>
          <h2>GPT 广告优化与转化率提升</h2>
          <span className={cx("mode-badge", optimization?.mode === "api" && "api")}>
            {optimization ? (optimization.mode === "api" ? "GPT-5.5" : "规则兜底") : "待生成"}
          </span>
        </header>
        {!optimization ? (
          <div className="amazon-empty">点击“GPT广告优化”，生成调价、关键词、预算和 Listing 转化率提升方案。</div>
        ) : (
          <div className="ad-optimizer-content">
            <div className="ad-optimizer-summary">
              <strong>{optimization.summary}</strong>
              <span>数据窗口：{optimization.dataWindow}</span>
              {optimization.missingData.length > 0 && <span>缺失数据：{optimization.missingData.join("；")}</span>}
            </div>
            <PrecisionMetricTable metrics={optimization.precisionMetrics} />
            <div className="ad-optimizer-grid">
              <OptimizationList title="竞价怎么调" items={optimization.bidAdjustments} />
              <OptimizationList title="关键词怎么处理" items={optimization.keywordActions} />
              <OptimizationList title="如何提升转化率" items={optimization.conversionActions} />
              <OptimizationList title="预算与放量判断" items={optimization.budgetGuidance} />
            </div>
            <div className="ad-optimizer-bottom">
              <TextList title="7 天执行节奏" items={optimization.sevenDayPlan} />
              <TextList title="自动化边界" items={optimization.guardrails} />
            </div>
          </div>
        )}
      </section>

      <section className="audit-panel">
        <header>
          <h2>建议与自动化守卫</h2>
          <span className="mode-badge">{recommendations.length} 条</span>
        </header>
        <div className="recommendation-table-wrap">
          <table className="recommendation-table">
            <thead>
              <tr>
                <th>优先级</th>
                <th>类型</th>
                <th>问题</th>
                <th>证据</th>
                <th>动作</th>
                <th>自动</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {recommendations.length === 0 ? (
                <tr><td colSpan={7}>先采集并分析数据。</td></tr>
              ) : recommendations.slice(0, 24).map((item) => (
                <tr key={item.id}>
                  <td><span className={cx("priority-badge", item.priority.toLowerCase())}>{item.priority}</span></td>
                  <td>{item.type}</td>
                  <td>{item.issue}</td>
                  <td>{item.evidence}</td>
                  <td>{item.recommendedAction}</td>
                  <td>
                    {item.allowAutoApply ? (
                      <button className="green compact" disabled={Boolean(busy)} onClick={() => applyRecommendation(item.id)}>
                        {busy === item.id ? <Loader2 className="spin" size={13} /> : <Play size={13} />}
                        {config.executionMode === "live" ? "预检并应用" : "记录演练"}
                      </button>
                    ) : "人工确认"}
                  </td>
                  <td>{item.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <ActionImpactPanel result={actionImpacts} />

      <section className="audit-panel">
        <header><h2>最近审计日志</h2></header>
        <div className="action-log-grid">
          {(snapshots?.actions || []).slice(0, 6).map((action) => (
            <article key={action.id} className="action-log-card">
              <strong>{action.status}</strong>
              <span>{action.originalValue.toFixed(2)} → {action.newValue.toFixed(2)}</span>
              <p>{action.resultMessage}</p>
              <small>{formatTime(action.createdAt)}</small>
            </article>
          ))}
          {(snapshots?.actions || []).length === 0 && <div className="amazon-empty">暂无自动化动作日志。</div>}
        </div>
      </section>
    </section>
  );
}

function CsvReportField(props: {
  title: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  note: string;
  compact?: boolean;
  subheader?: boolean;
}) {
  const importFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    props.onChange(await readReportFile(file));
    event.currentTarget.value = "";
  };
  return (
    <>
      <header className={props.subheader ? "monitor-subheader" : undefined}>
        <h2>{props.title}</h2>
        <label className="csv-file-button" title={`导入 ${props.title} 文件`}>
          <FileText size={13} />
          导入
          <input
            aria-label={`导入 ${props.title} 文件`}
            type="file"
            accept=".csv,.txt,.tsv,text/csv,text/plain,text/tab-separated-values"
            onChange={importFile}
          />
        </label>
      </header>
      <textarea
        aria-label={`${props.title}内容`}
        className={cx("amazon-textarea", "code", "monitor-csv", props.compact && "compact-csv")}
        value={props.value}
        placeholder={props.placeholder}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <p className="monitor-note">{props.note}</p>
    </>
  );
}

async function readReportFile(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
}

function WorkflowPhaseStrip() {
  const phases = [
    {
      phase: "phase 1",
      title: "自动化底座",
      week: "week 1-2",
      depends: "依赖：Amazon 数据 + GPT 中转站 + 飞书 Webhook",
      items: ["完整自动化日报闭环", "构建异常检测引擎", "数据 pipeline 全自动化"]
    },
    {
      phase: "phase 2",
      title: "智能决策",
      week: "week 3-4",
      depends: "依赖：phase 1 完成",
      items: ["规则引擎 + 决策树", "what-if 模拟器", "跨时间周期诊断模型"]
    },
    {
      phase: "phase 3",
      title: "自主运营",
      week: "week 5-8",
      depends: "依赖：phase 2 完成",
      items: ["广告竞价安全执行", "关键词资产沉淀", "库存预测 + 评论监控"]
    }
  ];
  return (
    <section className="phase-roadmap">
      {phases.map((phase) => (
        <article className="phase-card" key={phase.phase}>
          <header>
            <span>{phase.phase}</span>
            <strong>{phase.title}</strong>
          </header>
          <small>{phase.week} · {phase.depends}</small>
          <div>
            {phase.items.map((item) => <button type="button" key={item}>{item}</button>)}
          </div>
        </article>
      ))}
    </section>
  );
}

function PersistedDataAssets(props: { snapshots: AmazonSnapshotsResult | null }) {
  const latestRun = props.snapshots?.runs[0];
  const reportKinds = new Set(latestRun?.reportKinds || []);
  const keywordAssets = props.snapshots?.keywordAssets || [];
  const expectedReports = [
    ["listing", "Listing", true],
    ["ads-campaign", "Campaign", false],
    ["ads-targeting", "Targeting", true],
    ["ads-search-term", "Search Term", false],
    ["inventory", "库存", true],
    ["business-report", "Business Reports", true]
  ] as const;

  return (
    <div className="monitor-layout persisted-assets-layout">
      <section className="audit-panel">
        <header>
          <h2>最近一次采集覆盖</h2>
          <span className={cx("mode-badge", latestRun?.coverageStatus === "complete" && "api")}>
            {latestRun ? `${runStatusLabel(latestRun.status)} · ${coverageStatusLabel(latestRun.coverageStatus)}` : "暂无运行"}
          </span>
        </header>
        {latestRun && (
          <div className="report-coverage-grid report-coverage-summary">
            <span className={cx("report-coverage-item", latestRun.decisionReady && "covered")}>
              {latestRun.decisionReady ? <ShieldCheck size={14} /> : <AlertTriangle size={14} />}
              核心决策
              <strong>{latestRun.decisionReady ? "已就绪" : "未就绪"}</strong>
            </span>
            <span className={cx("report-coverage-item", latestRun.coverageStatus === "complete" && "covered")}>
              {latestRun.coverageStatus === "complete" ? <ShieldCheck size={14} /> : <AlertTriangle size={14} />}
              完整运营
              <strong>{coverageStatusLabel(latestRun.coverageStatus)}</strong>
            </span>
          </div>
        )}
        <div className="report-coverage-grid">
          {expectedReports.map(([kind, label, decisionRequired]) => (
            <span className={cx("report-coverage-item", reportKinds.has(kind) && "covered")} key={kind}>
              {reportKinds.has(kind) ? <ShieldCheck size={14} /> : <AlertTriangle size={14} />}
              <span>{label}<small>{decisionRequired ? "核心" : "运营"}</small></span>
              <strong>{reportKinds.has(kind) ? "已覆盖" : "缺失"}</strong>
            </span>
          ))}
        </div>
        <p className="monitor-note">
          {latestRun
            ? `${formatTime(latestRun.startedAt)} · ${latestRun.source || "未知来源"} · ${latestRun.summary}`
            : "完成一次采集后，这里会从 SQLite 恢复报表覆盖记录。"}
        </p>
      </section>

      <section className="audit-panel">
        <header>
          <h2>Search Term 关键词资产</h2>
          <span className="mode-badge">{keywordAssets.length} 条</span>
        </header>
        <div className="recommendation-table-wrap keyword-assets-table">
          <table className="recommendation-table">
            <thead><tr><th>类型</th><th>关键词</th><th>ASIN</th><th>证据</th></tr></thead>
            <tbody>
              {keywordAssets.length === 0 ? (
                <tr><td colSpan={4}>暂无持久化关键词资产。导入 Search Term 报表后自动归档。</td></tr>
              ) : keywordAssets.slice(0, 8).map((item) => (
                <tr key={item.id}>
                  <td>{keywordAssetLabel(item.type)}</td>
                  <td>{item.keyword}</td>
                  <td>{item.asin}</td>
                  <td>{item.evidence}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="monitor-note">否词候选只进入人工任务，不会自动写入 Amazon Ads。</p>
      </section>
    </div>
  );
}

function KeywordOpportunityPanel(props: { result: AmazonKeywordOpportunityResult | null }) {
  const result = props.result;
  const counts = result?.counts;
  const countItems = [
    ["harvest", "收割", counts?.harvest || 0],
    ["high-acos", "高 ACOS", counts?.["high-acos"] || 0],
    ["conversion-gap", "转化缺口", counts?.["conversion-gap"] || 0],
    ["waste", "浪费", counts?.waste || 0],
    ["low-relevance", "低相关", counts?.["low-relevance"] || 0],
    ["observe", "观察", counts?.observe || 0]
  ] as const;
  const completeness = result?.dataCompleteness || "missing";

  return (
    <section className="audit-panel keyword-opportunity-panel">
      <header>
        <div>
          <h2>Search Term 关键词机会矩阵</h2>
          <small>{result ? `${result.dataWindow} · ${keywordOpportunitySourceLabel(result.source)} · 分析 ${result.analyzedRows}/${result.totalRows} 行` : "等待 Search Term 数据"}</small>
        </div>
        <span className={cx("precision-status", completeness === "partial" && "warning", completeness === "missing" && "over-limit")}>
          {keywordOpportunityCompletenessLabel(completeness)}
        </span>
      </header>

      <div className="keyword-opportunity-counts" aria-label="关键词机会分类统计">
        {countItems.map(([kind, label, count]) => (
          <span className={`kind-${kind}`} key={kind}><b>{label}</b><strong>{count}</strong></span>
        ))}
      </div>

      {!result || result.items.length === 0 ? (
        <div className="amazon-empty compact-empty">{result?.summary || "暂无 Search Term 快照。完成紫鸟辅助导出或 CSV 采集后生成矩阵。"}</div>
      ) : (
        <div className="recommendation-table-wrap keyword-opportunity-table-wrap">
          <table className="recommendation-table keyword-opportunity-table">
            <thead>
              <tr><th>优先级</th><th>分类</th><th>搜索词 / ASIN</th><th>精准指标</th><th>规则证据与建议</th><th>执行边界</th></tr>
            </thead>
            <tbody>
              {result.items.slice(0, 12).map((item) => (
                <tr key={`${item.asin}:${item.sku}:${item.searchTerm}`}>
                  <td><span className={cx("priority-badge", item.priority.toLowerCase())}>{item.priority}</span></td>
                  <td><span className={cx("keyword-opportunity-kind", `kind-${item.kind}`)}>{keywordOpportunityKindLabel(item.kind)}</span><small>{keywordOpportunityConfidenceLabel(item.confidence)}</small></td>
                  <td><strong>{item.searchTerm}</strong><small>{item.asin} · {item.sku || "SKU 未映射"}<br />{item.campaignCount} Campaign · {item.targetingCount} Targeting</small></td>
                  <td>CTR {formatPercent(item.ctr)}<br />CVR {formatPercent(item.conversionRate)}<br />ACOS {formatAcos(item.acos, item.spend, item.sales)}<br />花费 {formatMoney(item.spend)}</td>
                  <td><p>{item.evidence}</p><small>{item.recommendedAction}</small></td>
                  <td><span className="human-only-badge">人工确认</span><small>禁止自动建词、否词、改预算或改 Listing</small></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="monitor-note">
        {result?.items.length ? result.summary : result?.automationBoundary || "矩阵按最新可追溯批次生成。"}
        {result && result.excludedRows > 0 ? ` 已排除 ${result.excludedRows} 行其他日期窗口。` : ""}
        {result?.items.length && result.items.length > 12 ? ` 当前显示前 12/${result.items.length} 条。` : ""}
      </p>
    </section>
  );
}

function ReviewInsightsPanel(props: {
  result: AmazonReviewInsightsResult | null;
  windowDays: 30 | 90 | 180;
  busy: boolean;
  onWindowChange: (days: 30 | 90 | 180) => void;
}) {
  const result = props.result;
  const completeness = result?.dataCompleteness || "missing";
  const themes: Array<[AmazonReviewTheme, string]> = [
    ["quality-durability", "质量耐用"],
    ["fit-size", "尺寸适配"],
    ["assembly", "安装组装"],
    ["comfort-usability", "舒适易用"],
    ["appearance", "外观做工"],
    ["shipping-packaging", "物流包装"],
    ["value-price", "价格价值"],
    ["expectation-gap", "预期差距"],
    ["other", "其他"]
  ];

  return (
    <section className="audit-panel keyword-opportunity-panel review-insights-panel">
      <header>
        <div>
          <h2>Review / Q&A 买家证据</h2>
          <small>{result ? `${result.dataWindow} · 去重证据 ${result.totalEvidence} · ${result.asinCount} 个 ASIN` : "等待 Review/Q&A CSV"}</small>
        </div>
        <div className="review-panel-controls">
          <div className="metric-window-tabs" aria-label="Review 证据时间窗口">
            {([30, 90, 180] as const).map((days) => (
              <button type="button" key={days} className={props.windowDays === days ? "active" : ""} disabled={props.busy} onClick={() => props.onWindowChange(days)}>{days}天</button>
            ))}
          </div>
          <span className={cx("precision-status", completeness === "partial" && "warning", completeness === "missing" && "over-limit")}>{keywordOpportunityCompletenessLabel(completeness)}</span>
        </div>
      </header>

      <div className="keyword-opportunity-counts review-theme-counts" aria-label="Review 主题统计">
        {themes.map(([theme, label]) => <span className={`theme-${theme}`} key={theme}><b>{label}</b><strong>{result?.counts[theme] || 0}</strong></span>)}
      </div>

      {!result || result.items.length === 0 ? (
        <div className="amazon-empty compact-empty">{result?.summary || "通过独立导入按钮加入 Review、Question 和 Answer 原文。"}</div>
      ) : (
        <div className="recommendation-table-wrap review-insights-table-wrap">
          <table className="recommendation-table review-insights-table">
            <thead><tr><th>主题 / 置信度</th><th>ASIN / SKU</th><th>证据统计</th><th>买家原话</th><th>执行边界</th></tr></thead>
            <tbody>
              {result.items.slice(0, 12).map((item) => (
                <tr key={`${item.asin}:${item.sku}:${item.theme}`}>
                  <td><strong>{reviewThemeLabel(item.theme)}</strong><small>{keywordOpportunityConfidenceLabel(item.confidence)}</small></td>
                  <td><strong>{item.asin}</strong><small>{item.sku || "SKU 未映射"}</small></td>
                  <td>证据 {item.evidenceCount}<br />负面 {item.negativeCount} · 正面 {item.positiveCount}<br />问题 {item.questionCount} · 均分 {item.averageRating === null ? "-" : item.averageRating.toFixed(2)}</td>
                  <td>{item.quotes.length > 0 ? item.quotes.map((quote) => <p className="review-quote" key={`${quote.kind}:${quote.evidenceId}`}>“{quote.quote}”<small>{reviewEvidenceKindLabel(quote.kind)} · {quote.rating === null ? "未评分" : `${quote.rating} 星`} · {quote.date || "日期缺失"}</small></p>) : "无可展示原文"}</td>
                  <td><span className="human-only-badge">人工确认</span><small>禁止自动改 Listing、图片、价格、Coupon、预算、否词或库存</small></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="monitor-note">{result?.summary || "Review/Q&A 只作为可追溯证据。"}{result?.missingEvidence.length ? ` 证据缺口：${result.missingEvidence.join("；")}` : ""}</p>
    </section>
  );
}

function ConversionRootCausePanel(props: { result: AmazonConversionRootCauseResult | null }) {
  const result = props.result;
  const counts = result?.counts;
  const countItems = [
    ["availability-blocker", "可用性阻断", counts?.["availability-blocker"] || 0],
    ["data-gap", "数据缺口", counts?.["data-gap"] || 0],
    ["traffic-relevance", "流量相关性", counts?.["traffic-relevance"] || 0],
    ["click-through-gap", "点击缺口", counts?.["click-through-gap"] || 0],
    ["listing-conversion-gap", "Listing 转化", counts?.["listing-conversion-gap"] || 0],
    ["profit-pressure", "利润压力", counts?.["profit-pressure"] || 0],
    ["scale-ready", "可放量", counts?.["scale-ready"] || 0],
    ["observe", "观察", counts?.observe || 0]
  ] as const;
  const completeness = result?.dataCompleteness || "missing";

  return (
    <section className="audit-panel keyword-opportunity-panel conversion-root-cause-panel">
      <header>
        <div>
          <h2>转化根因候选矩阵</h2>
          <small>{result ? `${result.dataWindow} · ${rootCauseWindowLabel(result.windowAlignment)} · Review 强证据 ${result.items.filter((item) => item.reviewEvidenceStatus === "corroborated").length}` : "等待 Search Term、ASIN 与 Review 证据"}</small>
        </div>
        <span className={cx("precision-status", completeness === "partial" && "warning", completeness === "missing" && "over-limit")}>
          {keywordOpportunityCompletenessLabel(completeness)}
        </span>
      </header>

      <div className="keyword-opportunity-counts root-cause-counts" aria-label="转化根因候选分类统计">
        {countItems.map(([kind, label, count]) => (
          <span className={`kind-${kind}`} key={kind}><b>{label}</b><strong>{count}</strong></span>
        ))}
      </div>

      {!result || result.items.length === 0 ? (
        <div className="amazon-empty compact-empty">{result?.summary || "暂无可组合证据。先完成 Search Term 与 ASIN 诊断采集。"}</div>
      ) : (
        <div className="recommendation-table-wrap keyword-opportunity-table-wrap root-cause-table-wrap">
          <table className="recommendation-table keyword-opportunity-table root-cause-table">
            <thead>
              <tr><th>优先级</th><th>根因候选</th><th>搜索词 / ASIN</th><th>漏斗指标</th><th>证据与人工动作</th><th>执行边界</th></tr>
            </thead>
            <tbody>
              {result.items.slice(0, 12).map((item, index) => (
                <tr key={`${item.asin}:${item.sku}:${item.searchTerm || "asin"}:${index}`}>
                  <td><span className={cx("priority-badge", item.priority.toLowerCase())}>{item.priority}</span></td>
                  <td><span className={cx("keyword-opportunity-kind", "root-cause-kind", `kind-${item.kind}`)}>{rootCauseKindLabel(item.kind)}</span><small>{keywordOpportunityConfidenceLabel(item.confidence)}</small><span className={cx("review-evidence-badge", `status-${item.reviewEvidenceStatus}`)}>{reviewEvidenceStatusLabel(item.reviewEvidenceStatus)}</span></td>
                  <td><strong>{item.searchTerm || item.asin}</strong><small>{item.asin} · {item.sku || "SKU 未映射"}<br />{item.source === "search-term" ? "Search Term + ASIN 证据" : "ASIN 诊断回退"}</small></td>
                  <td>CTR {formatPercent(item.metrics.ctr)}<br />广告 CVR {formatPercent(item.metrics.adConversionRate)}<br />Listing CVR {formatPercent(item.metrics.listingConversionRate)}<br />ACOS {formatAcos(item.metrics.acos, item.metrics.spend, item.metrics.sales)}</td>
                  <td><p>{item.evidence.slice(0, 2).join("；")}</p>{item.reviewEvidence.quotes[0] ? <blockquote>“{item.reviewEvidence.quotes[0].quote}”</blockquote> : null}<small>{item.recommendedActions.slice(0, 2).join(" ")}</small></td>
                  <td><span className="human-only-badge">人工确认</span><small>禁止自动改 Listing、素材、价格、预算、否词或库存</small></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="monitor-note">
        {result?.summary || "根因矩阵只组合可追溯证据。"}
        {result?.missingEvidence.length ? ` 证据缺口：${result.missingEvidence.join("；")}` : ""}
        {result?.items.length && result.items.length > 12 ? ` 当前显示前 12/${result.items.length} 条。` : ""}
      </p>
    </section>
  );
}

function PrecisionMetricTable(props: { metrics: AmazonAdPrecisionMetric[] }) {
  return (
    <section className="precision-panel">
      <header>
        <h3>精准指标与阈值检查</h3>
        <span>{props.metrics.length} 条</span>
      </header>
      <div className="precision-table-wrap">
        <table className="precision-table">
          <thead>
            <tr>
              <th>状态</th>
              <th>投放匹配</th>
              <th>投放状态</th>
              <th>建议竞价</th>
              <th>当前竞价</th>
              <th>展示量</th>
              <th>点击量</th>
              <th>点击率</th>
              <th>广告 CVR</th>
              <th>Listing CVR</th>
              <th>ACOS</th>
              <th>TACOS</th>
              <th>广告花费</th>
              <th>CPC</th>
              <th>购买量</th>
              <th>广告销售额</th>
              <th>总销售额</th>
              <th>销售额占比</th>
              <th>广告成本占比</th>
              <th>产品成本占比</th>
              <th>总成本占比</th>
              <th>利润率</th>
              <th>ROAS</th>
              <th>安全竞价上限</th>
              <th>数据完整度</th>
              <th>超限说明</th>
            </tr>
          </thead>
          <tbody>
            {props.metrics.length === 0 ? (
              <tr><td colSpan={27}>暂无广告指标。先采集 Amazon Ads 数据。</td></tr>
            ) : props.metrics.map((item) => (
              <tr className={cx("precision-row", item.status)} key={`${item.targetId}-${item.asin}`}>
                <td><span className={cx("precision-status", item.status)}>{item.status === "ok" ? "正常" : item.status === "warning" ? "偏低" : "超限"}</span></td>
                <td>{item.matchType}</td>
                <td>{item.state}</td>
                <td>{formatMoney(item.suggestedBid)}</td>
                <td>{formatMoney(item.currentBid)}</td>
                <td>{formatInteger(item.impressions)}</td>
                <td>{formatInteger(item.clicks)}</td>
                <td>{formatPercent(item.ctr)}</td>
                <td>{formatPercent(item.conversionRate)}</td>
                <td>{formatPercent(item.listingConversionRate)}</td>
                <td>{formatPercent(item.acos)}</td>
                <td>{formatPercent(item.tacos)}</td>
                <td>{formatMoney(item.spend)}</td>
                <td>{formatMoney(item.cpc)}</td>
                <td>{formatInteger(item.orders)}</td>
                <td>{formatMoney(item.sales)}</td>
                <td>{formatMoney(item.totalSales)}</td>
                <td>{formatPercent(item.salesShareRate)}</td>
                <td>{formatPercent(item.adCostRate)}</td>
                <td>{formatCostPercent(item.productCostRate)}</td>
                <td>{formatCostPercent(item.totalCostRate)}</td>
                <td>{formatCostPercent(item.estimatedProfitRate)}</td>
                <td>{item.roas.toFixed(2)}</td>
                <td>{item.safeBidCeiling === null ? "-" : formatMoney(item.safeBidCeiling)}</td>
                <td>{item.dataCompleteness === "complete" ? "完整" : item.dataCompleteness === "partial" ? "部分" : "缺失"}</td>
                <td>{item.violations.length > 0 ? item.violations.join("；") : "未超出设置阈值"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function OptimizationList(props: { title: string; items: AmazonAdOptimizationItem[] }) {
  return (
    <section className="ad-optimizer-section">
      <header>
        <h3>{props.title}</h3>
        <span>{props.items.length} 项</span>
      </header>
      <div className="ad-optimizer-cards">
        {props.items.length === 0 ? (
          <div className="amazon-empty compact-empty">暂无建议</div>
        ) : props.items.slice(0, 6).map((item, index) => (
          <article className="ad-optimizer-card" key={`${props.title}-${item.targetId || item.asin}-${index}`}>
            <div>
              <span className={cx("priority-badge", item.priority.toLowerCase())}>{item.priority}</span>
              <strong>{item.issue}</strong>
            </div>
            <p>{item.evidence}</p>
            <p>{item.adjustment}</p>
            <small>
              {item.targetText || item.asin} · {item.autoEligible ? "可进入规则调价" : "人工确认"} · {item.expectedImpact}
            </small>
          </article>
        ))}
      </div>
    </section>
  );
}

function TextList(props: { title: string; items: string[] }) {
  return (
    <section className="ad-optimizer-text-list">
      <h3>{props.title}</h3>
      {props.items.length === 0 ? (
        <div className="amazon-empty compact-empty">暂无内容</div>
      ) : (
        <ol>
          {props.items.map((item, index) => <li key={`${props.title}-${index}`}>{item}</li>)}
        </ol>
      )}
    </section>
  );
}

function storeSourceLabel(source: AmazonStoreSource) {
  return ({
    "ziniao-page": "紫鸟真实采集",
    csv: "CSV 导入",
    sample: "样例数据",
    manual: "手工/API 导入",
    unknown: "历史来源未知"
  } as const)[source];
}

function formatStoreDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未知";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
}

function ActionButton(props: { icon: React.ReactNode; label: string; busy?: boolean; disabled?: boolean; title?: string; onClick: () => void }) {
  return (
    <button type="button" className="outline compact" onClick={props.onClick} disabled={props.busy || props.disabled} title={props.title}>
      {props.busy ? <Loader2 className="spin" size={14} /> : props.icon}
      {props.label}
    </button>
  );
}

function MetricsSummary(props: { metrics: AmazonMetricsSummary | null; windowDays: 7 | 14 | 30; busy: boolean; onWindowChange: (days: 7 | 14 | 30) => void }) {
  const { metrics } = props;
  const items = [
    ["总销售额", formatMoney(metrics?.totalSales)],
    ["广告销售额", formatMoney(metrics?.adSales)],
    ["广告花费", formatMoney(metrics?.adSpend)],
    ["CTR", formatPercent(metrics?.ctr)],
    ["广告 CVR", formatPercent(metrics?.adConversionRate)],
    ["Listing CVR", formatPercent(metrics?.listingConversionRate)],
    ["ACOS", formatAcos(metrics?.acos, metrics?.adSpend, metrics?.adSales)],
    ["TACOS", formatPercent(metrics?.tacos)],
    ["产品成本比", formatCostPercent(metrics?.productCostRate)],
    ["总成本比", formatCostPercent(metrics?.totalCostRate)],
    ["预估利润率", formatCostPercent(metrics?.estimatedProfitRate)]
  ];
  return (
    <section className={cx("metrics-summary-band", Boolean(metrics?.thresholdViolations.length) && "has-alerts")}>
      <header>
        <div>
          <strong>店铺精准指标</strong>
          <span>{metrics ? `${metrics.dataWindow} · 归因延迟 ${metrics.attributionLagDays} 天 · ${metrics.dataCompleteness === "complete" ? "数据完整" : metrics.dataCompleteness === "partial" ? "数据部分缺失" : "无有效数据"}` : "读取中"}</span>
        </div>
        <div className="metric-window-tabs" aria-label="指标时间窗口">
          {([7, 14, 30] as const).map((days) => (
            <button key={days} className={props.windowDays === days ? "active" : ""} disabled={props.busy} onClick={() => props.onWindowChange(days)}>{days}天</button>
          ))}
        </div>
      </header>
      <div>
        {items.map(([label, value]) => <p key={label}><span>{label}</span><strong>{value}</strong></p>)}
      </div>
      {metrics?.thresholdViolations.length ? <small>{metrics.thresholdViolations.join("；")}</small> : null}
      {metrics?.missingData.length ? <small className="muted">{metrics.missingData.join("；")}</small> : null}
    </section>
  );
}

function InventoryForecastPanel(props: { result: AmazonInventoryForecastResult | null }) {
  const result = props.result;
  return (
    <section className="inventory-forecast-band">
      <header>
        <div>
          <h2><Database size={15} />库存预测与补货建议</h2>
          <span>{result ? `${result.dataWindow} · 安全库存 ${result.safetyStockDays} 天 · ${result.summary}` : "读取中"}</span>
        </div>
        {result ? (
          <div className="inventory-forecast-counts" aria-label="库存预测风险统计">
            <b className="p0">P0 {result.riskCounts.P0}</b>
            <b className="p1">P1 {result.riskCounts.P1}</b>
            <b className="p2">正常 {result.riskCounts.P2}</b>
            <b className="unknown">未知 {result.riskCounts.UNKNOWN}</b>
          </div>
        ) : null}
      </header>
      {!result ? (
        <div className="amazon-empty compact-empty">读取中</div>
      ) : result.items.length === 0 ? (
        <div className="amazon-empty compact-empty">当前店铺没有可用于库存预测的数据。</div>
      ) : (
        <div className="inventory-forecast-table-wrap">
          <table className="inventory-forecast-table">
            <thead>
              <tr>
                <th>ASIN / SKU</th>
                <th>预测日销</th>
                <th>销量趋势</th>
                <th>可售 / 在途</th>
                <th>可售 / 总覆盖</th>
                <th>预计断货</th>
                <th>建议下单 / 数量</th>
                <th>风险 / 置信度</th>
                <th>证据与缺失项</th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((item) => (
                <tr key={`${item.storeId}:${item.asin}:${item.sku}`}>
                  <td><strong>{item.asin}</strong><small>{item.sku || "-"}</small></td>
                  <td><strong>{formatForecastNumber(item.forecastDailyDemand)}</strong><small>报告 {formatForecastNumber(item.reportedDailySales)} · 窗口 {formatForecastNumber(item.observedDailyDemand)} · 近7天 {formatForecastNumber(item.recent7DailyDemand)}</small></td>
                  <td><strong>{item.velocityTrendPercent === null ? "-" : formatSignedPercent(item.velocityTrendPercent)}</strong><small>{item.observedDays}/{item.windowDays} 个完整日</small></td>
                  <td><strong>{item.available ?? "-"} / {item.inbound ?? "-"}</strong><small>补货周期 {item.leadTimeDays ?? "-"} 天</small></td>
                  <td><strong>{formatForecastDays(item.availableCoverageDays)} / {formatForecastDays(item.totalCoverageDays)}</strong><small>目标 {item.targetCoverageDays ?? "-"} 天</small></td>
                  <td><strong>{item.projectedStockoutDate || "-"}</strong><small>按当前可售计算</small></td>
                  <td><strong>{item.recommendedOrderDate || "-"}</strong><small>{item.recommendedReorderQuantity === null ? "数量不可计算" : `建议 ${item.recommendedReorderQuantity} 件`}</small></td>
                  <td><span className={cx("inventory-risk-badge", item.riskLevel.toLowerCase())}>{item.riskLevel}</span><small>{inventoryConfidenceLabel(item.confidence)} · 人工确认</small></td>
                  <td><span>{item.evidence.join("；")}</span>{item.missingData.length > 0 ? <small className="warning">缺失：{item.missingData.join("；")}</small> : <small>输入完整</small>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {result ? <small className="inventory-forecast-boundary">{result.automationBoundary}</small> : null}
    </section>
  );
}

function AsinDiagnosticsPanel(props: { result: AmazonAsinDiagnosticsResult | null }) {
  const result = props.result;
  return (
    <section className="asin-diagnostics-band">
      <header>
        <div>
          <h2><BarChart3 size={15} />ASIN 转化与利润诊断</h2>
          <span>{result ? `${result.dataWindow} · ${result.summary}` : "读取中"}</span>
        </div>
        {result ? (
          <div className="asin-diagnostic-counts" aria-label="ASIN 诊断风险统计">
            <b className="p0">P0 {result.signalCounts.P0}</b>
            <b className="p1">P1 {result.signalCounts.P1}</b>
            <b className="p2">P2 {result.signalCounts.P2}</b>
          </div>
        ) : null}
      </header>
      {!result ? (
        <div className="amazon-empty compact-empty">读取中</div>
      ) : result.diagnostics.length === 0 ? (
        <div className="amazon-empty compact-empty">当前窗口没有可诊断的 ASIN 数据。</div>
      ) : (
        <div className="asin-diagnostic-list">
          {result.diagnostics.map((item) => <AsinDiagnosticItem item={item} key={`${item.storeId}:${item.asin}:${item.sku}`} />)}
        </div>
      )}
    </section>
  );
}

function AsinDiagnosticItem(props: { item: AmazonAsinDiagnostic }) {
  const item = props.item;
  const metrics = [
    ["销售额", formatMoney(item.totalSales)],
    ["Listing CVR", item.listingConversionRate === null ? "-" : `${formatPercent(item.listingConversionRate)} · ${item.unitsOrdered}/${item.sessions}`],
    ["广告 CTR", item.ctr === null ? "-" : `${formatPercent(item.ctr)} · ${item.adClicks}/${item.adImpressions}`],
    ["广告 CVR", item.adConversionRate === null ? "-" : `${formatPercent(item.adConversionRate)} · ${item.adOrders}/${item.adClicks}`],
    ["ACOS", formatAcos(item.acos, item.adSpend, item.adSales)],
    ["TACOS", formatPercent(item.tacos)],
    ["利润率", item.estimatedProfitRate === null ? "成本待补齐" : formatPercent(item.estimatedProfitRate)],
    ["库存", item.inventoryCoverageDays === null ? "-" : `${item.inventoryCoverageDays.toFixed(1)} 天 · ${item.inventoryRiskLevel}`]
  ];
  return (
    <article className={cx("asin-diagnostic-item", item.status)}>
      <header>
        <div>
          <strong>{item.asin}</strong>
          <span>{item.sku}</span>
        </div>
        <b>{asinDiagnosticStatusLabel(item.status)}</b>
      </header>
      <div className="asin-diagnostic-metrics">
        {metrics.map(([label, value]) => <p key={label}><span>{label}</span><strong>{value}</strong></p>)}
      </div>
      <div className="asin-operational-state">
        <span>Listing {item.listingStatus}</span>
        <span>Buy Box {item.buyBoxStatus}</span>
        <span>{item.imageCount === null ? "图片 -" : `图片 ${item.imageCount}`}</span>
        <span>A+ {item.aplusStatus}</span>
        <span>{item.dataCompleteness === "complete" ? "数据完整" : item.dataCompleteness === "partial" ? "数据部分缺失" : "无有效数据"}</span>
      </div>
      {item.signals.length > 0 ? (
        <div className="asin-diagnostic-signals">
          {item.signals.map((signal) => (
            <div className={signal.priority.toLowerCase()} key={signal.code}>
              <strong>{signal.priority} · {signal.issue}</strong>
              <span>{signal.evidence}</span>
              <p>{signal.recommendedAction}</p>
              <small>人工确认</small>
            </div>
          ))}
        </div>
      ) : <div className="asin-diagnostic-healthy">当前窗口未触发已配置阈值。</div>}
    </article>
  );
}

function ActionImpactPanel(props: { result: AmazonActionImpactResult | null }) {
  const result = props.result;
  return (
    <section className="action-impact-panel">
      <header>
        <div>
          <h2><History size={15} />竞价效果复盘</h2>
          <span>{result ? result.summary : "读取中"}</span>
        </div>
        {result ? (
          <div className="action-impact-counts" aria-label="竞价效果复盘状态统计">
            <b className="improved">改善 {result.counts.improved}</b>
            <b className="degraded">恶化 {result.counts.degraded}</b>
            <b className="stable">稳定 {result.counts.stable}</b>
            <b className="pending">待观察 {result.counts.pending}</b>
            <b className="confounded">受干扰 {result.counts.confounded}</b>
          </div>
        ) : null}
      </header>
      {!result ? (
        <div className="amazon-empty compact-empty">读取中</div>
      ) : result.reviews.length === 0 ? (
        <div className="amazon-empty compact-empty">暂无已应用且可复盘的 Live 竞价动作。</div>
      ) : (
        <div className="action-impact-table-wrap">
          <table className="action-impact-table">
            <thead>
              <tr>
                <th>目标 / 动作日</th>
                <th>状态</th>
                <th>竞价</th>
                <th>对照窗口</th>
                <th>CTR</th>
                <th>广告 CVR</th>
                <th>ACOS</th>
                <th>日均花费</th>
                <th>日均销售额</th>
                <th>日均订单</th>
                <th>证据与建议</th>
              </tr>
            </thead>
            <tbody>
              {result.reviews.map((review) => (
                <tr className={review.status} key={review.actionId}>
                  <td><strong>{review.targetText}</strong><small>{review.asin} / {review.sku}</small><small>{review.actionDate}</small></td>
                  <td><span className={cx("action-impact-status", review.status)}>{actionImpactStatusLabel(review.status)}</span><small>{actionImpactConfidenceLabel(review.confidence)}</small></td>
                  <td><strong>{review.originalBid.toFixed(2)} → {review.newBid.toFixed(2)}</strong><small>{review.direction === "increase" ? "加价" : "降价"}</small></td>
                  <td><strong>{formatActionImpactWindow(review.preWindow)}</strong><small>{formatActionImpactWindow(review.postWindow)}</small></td>
                  <td><strong>{formatActionImpactPair(review.preWindow?.ctr, review.postWindow?.ctr, "percent")}</strong><small>{formatPointDelta(review.deltas.ctrPoints)}</small></td>
                  <td><strong>{formatActionImpactPair(review.preWindow?.conversionRate, review.postWindow?.conversionRate, "percent")}</strong><small>{formatPointDelta(review.deltas.conversionRatePoints)}</small></td>
                  <td><strong>{formatActionImpactPair(review.preWindow?.acos, review.postWindow?.acos, "percent")}</strong><small>{formatPointDelta(review.deltas.acosPoints)}</small></td>
                  <td><strong>{formatActionImpactPair(review.preWindow?.averageDailySpend, review.postWindow?.averageDailySpend, "money")}</strong><small>{formatRelativeDelta(review.deltas.spendPerDayRate)}</small></td>
                  <td><strong>{formatActionImpactPair(review.preWindow?.averageDailySales, review.postWindow?.averageDailySales, "money")}</strong><small>{formatRelativeDelta(review.deltas.salesPerDayRate)}</small></td>
                  <td><strong>{formatActionImpactPair(review.preWindow?.averageDailyOrders, review.postWindow?.averageDailyOrders, "number")}</strong><small>{formatRelativeDelta(review.deltas.ordersPerDayRate)}</small></td>
                  <td><span>{review.evidence.join("；")}</span><small>{review.recommendation}</small></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {result ? <small className="action-impact-boundary">{result.automationBoundary}</small> : null}
    </section>
  );
}

function TrendAnalysisPanel(props: { analysis: AmazonTrendAnalysis | null }) {
  const [windowDays, setWindowDays] = useState<7 | 14 | 30>(7);
  const window = props.analysis?.windows.find((item) => item.windowDays === windowDays) || null;
  return (
    <section className={cx("trend-panel", props.analysis?.status || "insufficient-data")}>
      <header>
        <div>
          <h2><Activity size={15} />跨周期诊断</h2>
          <span>{props.analysis ? `${trendStatusLabel(props.analysis.status)} · ${props.analysis.summary}` : "读取中"}</span>
        </div>
        <div className="trend-window-tabs" aria-label="趋势诊断时间窗口">
          {([7, 14, 30] as const).map((days) => (
            <button type="button" className={windowDays === days ? "active" : ""} key={days} onClick={() => setWindowDays(days)}>{days}天</button>
          ))}
        </div>
      </header>
      {window ? (
        <>
          <div className="trend-periods">
            <span>上一期 {window.previousWindow}</span>
            <strong>{trendStatusLabel(window.status)}</strong>
            <span>当前期 {window.currentWindow}</span>
          </div>
          {window.status === "insufficient-data" ? (
            <div className="trend-blocked">{window.missingData.join("；") || "当前期或上一期缺少可比较数据。"}</div>
          ) : (
            <div className="trend-table" role="table" aria-label={`${windowDays}天跨周期指标`}>
              <div className="trend-table-head" role="row"><span>指标</span><span>上一期</span><span>当前期</span><span>相对变化</span></div>
              {window.metrics.map((metric) => (
                <div role="row" key={metric.key}>
                  <strong>{metric.label}</strong>
                  <span>{formatTrendValue(metric.previous, metric)}</span>
                  <span>{formatTrendValue(metric.current, metric)}</span>
                  <small className={metric.impact}>{formatTrendDelta(metric)}</small>
                </div>
              ))}
            </div>
          )}
          {window.signals.length > 0 ? (
            <div className="trend-signals">
              {window.signals.map((signal) => (
                <div className={signal.priority.toLowerCase()} key={signal.id}>
                  <strong>{signal.priority} · {signal.issue}</strong>
                  <span>{signal.evidence}</span>
                  <p>{signal.recommendedAction}</p>
                  <small>人工确认</small>
                </div>
              ))}
            </div>
          ) : window.status !== "insufficient-data" ? <div className="trend-stable">该周期未触发 15% 趋势诊断阈值。</div> : null}
        </>
      ) : <div className="amazon-empty compact-empty">暂无趋势数据</div>}
    </section>
  );
}

function WhatIfSimulator(props: {
  form: typeof defaultWhatIfForm;
  result: AmazonWhatIfResult | null;
  busy: boolean;
  onChange: (field: keyof typeof defaultWhatIfForm, value: number) => void;
  onRun: () => void;
}) {
  const resultRows = props.result ? [
    ["预计订单", formatExpectedCount(props.result.baseline.orders), formatExpectedCount(props.result.scenario.orders), formatSigned(props.result.delta.orders)],
    ["广告销售额", formatMoney(props.result.baseline.adSales), formatMoney(props.result.scenario.adSales), formatSignedMoney(props.result.delta.adSales)],
    ["总销售额", formatMoney(props.result.baseline.totalSales), formatMoney(props.result.scenario.totalSales), formatSignedMoney(props.result.delta.totalSales)],
    ["广告花费", formatMoney(props.result.baseline.adSpend), formatMoney(props.result.scenario.adSpend), formatSignedMoney(props.result.delta.adSpend)],
    ["CTR", formatPercent(props.result.baseline.ctr), formatPercent(props.result.scenario.ctr), ""],
    ["广告 CVR", formatPercent(props.result.baseline.conversionRate), formatPercent(props.result.scenario.conversionRate), ""],
    ["ACOS", formatPercent(props.result.baseline.acos), formatPercent(props.result.scenario.acos), ""],
    ["TACOS", formatPercent(props.result.baseline.tacos), formatPercent(props.result.scenario.tacos), ""],
    ["利润率", formatConfirmedWhatIfRate(props.result.baseline.estimatedProfitRate), formatConfirmedWhatIfRate(props.result.scenario.estimatedProfitRate), ""]
  ] : [];
  return (
    <section className="what-if-panel">
      <header>
        <div>
          <h2><BarChart3 size={15} />What-if 模拟器</h2>
          <span>{props.result ? `${props.result.dataWindow} · ${whatIfStatusLabel(props.result.status)}` : "确定性场景计算"}</span>
        </div>
        <button className="green compact" type="button" disabled={props.busy} onClick={props.onRun}>
          {props.busy ? <Loader2 size={13} className="spin" /> : <Play size={13} />}
          运行模拟
        </button>
      </header>
      <div className="what-if-controls">
        <PlainNumberField label="流量变化 (%)" value={props.form.trafficDeltaPercent} min={-90} max={200} step={1} onChange={(value) => props.onChange("trafficDeltaPercent", value)} />
        <PlainNumberField label="CTR 变化 (%)" value={props.form.ctrDeltaPercent} min={-90} max={200} step={1} onChange={(value) => props.onChange("ctrDeltaPercent", value)} />
        <PlainNumberField label="广告 CVR 变化 (%)" value={props.form.conversionDeltaPercent} min={-90} max={200} step={1} onChange={(value) => props.onChange("conversionDeltaPercent", value)} />
        <PlainNumberField label="CPC 变化 (%)" value={props.form.cpcDeltaPercent} min={-90} max={200} step={1} onChange={(value) => props.onChange("cpcDeltaPercent", value)} />
      </div>
      {props.result ? (
        <>
          {props.result.status !== "insufficient-data" ? (
            <div className="what-if-results" role="table" aria-label="What-if 模拟结果">
              <div className="what-if-result-head" role="row"><span>指标</span><span>当前</span><span>场景</span><span>变化</span></div>
              {resultRows.map(([label, baseline, scenario, delta]) => (
                <div role="row" key={label}><strong>{label}</strong><span>{baseline}</span><span>{scenario}</span><small>{delta || "-"}</small></div>
              ))}
            </div>
          ) : null}
          {props.result.violations.length > 0 ? <div className="what-if-violations">{props.result.violations.join("；")}</div> : null}
          <details className="what-if-assumptions">
            <summary>模拟假设</summary>
            <ul>{props.result.assumptions.map((item) => <li key={item}>{item}</li>)}</ul>
          </details>
        </>
      ) : <div className="amazon-empty compact-empty">暂无模拟结果</div>}
    </section>
  );
}

function ReadinessPanel(props: { readiness: AmazonWorkflowReadiness | null; busy: boolean; onCheck: () => void }) {
  const issues = props.readiness?.checks.filter((item) => item.status !== "ready") || [];
  const qualityCapabilities = props.readiness ? [
    ["AI 诊断", props.readiness.dataQuality.capabilities.diagnosis],
    ["What-if", props.readiness.dataQuality.capabilities.whatIf],
    ["日报", props.readiness.dataQuality.capabilities.dailyReport],
    ["Live 竞价", props.readiness.dataQuality.capabilities.liveBid]
  ] as const : [];
  return (
    <section className={cx("readiness-panel", props.readiness?.overall || "warning")}>
      <header>
        <div>
          <h2><ShieldCheck size={15} />真实闭环就绪检查</h2>
          <span>{props.readiness ? `${props.readiness.deepChecked ? "深度检查" : "静态检查"} · ${formatTime(props.readiness.checkedAt)}` : "读取中"}</span>
        </div>
        <button className="outline compact" disabled={props.busy} onClick={props.onCheck}>
          {props.busy ? <Loader2 className="spin" size={13} /> : <RefreshCw size={13} />}
          深度检查
        </button>
      </header>
      <div className="readiness-profiles">
        {(props.readiness?.profiles || []).map((profile) => (
          <article className={cx("readiness-profile", profile.status)} key={profile.id}>
            <strong>{profile.label}</strong>
            <span>{profile.status === "ready" ? "就绪" : profile.status === "warning" ? "待完善" : "阻断"}</span>
            <p>{profile.message}</p>
          </article>
        ))}
      </div>
      {props.readiness && (
        <div className={cx("data-quality-gate", props.readiness.dataQuality.overall)}>
          <div>
            <strong>数据质量门禁</strong>
            <span>{qualityStatusLabel(props.readiness.dataQuality.overall)}</span>
          </div>
          <p>{props.readiness.dataQuality.summary}</p>
          <div className="data-quality-capabilities" aria-label="数据质量能力状态">
            {qualityCapabilities.map(([label, capability]) => (
              <span className={cx("data-quality-capability", capability.status)} key={label}>
                {label} · {capabilityStatusLabel(capability.status)}
              </span>
            ))}
          </div>
        </div>
      )}
      {issues.length > 0 && (
        <div className="readiness-issues">
          {issues.map((item) => (
            <div className={cx("readiness-issue", item.status)} key={item.id}>
              {item.status === "blocked" ? <AlertTriangle size={13} /> : <Activity size={13} />}
              <strong>{item.label}</strong>
              <span>{item.message}</span>
              {item.action && <small>{item.action}</small>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function qualityStatusLabel(status: "ready" | "warning" | "blocked") {
  return status === "ready" ? "通过" : status === "blocked" ? "阻断" : "受限";
}

function capabilityStatusLabel(status: "ready" | "limited" | "blocked") {
  return status === "ready" ? "可用" : status === "blocked" ? "阻断" : "受限";
}

function TextField(props: { label: string; value: string; onChange: (value: string) => void }) {
  return <label className="audit-field"><span>{props.label}</span><input value={props.value} onChange={(event) => props.onChange(event.target.value)} /></label>;
}

function PlainNumberField(props: { label: string; value: number; min?: number; max?: number; step?: number; onChange: (value: number) => void }) {
  return <label className="audit-field"><span>{props.label}</span><input type="number" min={props.min ?? 0} max={props.max} step={props.step ?? 0.01} value={props.value} onChange={(event) => props.onChange(Number(event.target.value))} /></label>;
}

function PercentField(props: { label: string; value: number; onChange: (value: number) => void }) {
  return <label className="audit-field"><span>{props.label} (%)</span><input type="number" min="0" step="0.01" value={Number((props.value * 100).toFixed(2))} onChange={(event) => props.onChange(Number(event.target.value) / 100)} /></label>;
}

function Metric(props: { label: string; value: number; danger?: boolean }) {
  return (
    <div className={cx("monitor-metric", props.danger && "danger")}>
      <strong>{props.value}</strong>
      <span>{props.label}</span>
    </div>
  );
}

function ConfigNumber(props: { label: string; value: number; percent?: boolean; onChange: (value: number) => void }) {
  const value = props.percent ? Number((props.value * 100).toFixed(2)) : props.value;
  return (
    <label className="audit-field">
      <span>{props.label}{props.percent ? " (%)" : ""}</span>
      <input
        type="number"
        step={props.percent ? "0.01" : "1"}
        value={value}
        onChange={(event) => props.onChange(props.percent ? Number(event.target.value) / 100 : Number(event.target.value))}
      />
    </label>
  );
}

function formatForecastNumber(value: number | null | undefined) {
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? "-" : Number(value).toFixed(2);
}

function formatForecastDays(value: number | null | undefined) {
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? "-" : `${Number(value).toFixed(1)} 天`;
}

function formatSignedPercent(value: number) {
  return `${value >= 0 ? "+" : ""}${formatPercent(value)}`;
}

function inventoryConfidenceLabel(value: "high" | "medium" | "low") {
  return value === "high" ? "高置信" : value === "medium" ? "中置信" : "低置信";
}

function formatMoney(value: number | null | undefined) {
  const number = Number(value);
  return value !== null && value !== undefined && Number.isFinite(number) ? `$${number.toFixed(2)}` : "-";
}

function formatPercent(value: number | null | undefined) {
  const number = Number(value);
  return value !== null && value !== undefined && Number.isFinite(number) ? `${(number * 100).toFixed(2)}%` : "-";
}

function formatCostPercent(value: number | null | undefined) {
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? "成本待补齐" : formatPercent(value);
}

function formatConfirmedWhatIfRate(value: number | null | undefined) {
  return value === null || value === undefined ? "成本待补齐" : formatPercent(value);
}

function coverageStatusLabel(status: "unknown" | "complete" | "partial" | "empty") {
  if (status === "complete") return "完整覆盖";
  if (status === "partial") return "部分覆盖";
  if (status === "empty") return "无覆盖";
  return "覆盖未知";
}

function runStatusLabel(status: "running" | "succeeded" | "failed") {
  if (status === "succeeded") return "执行成功";
  if (status === "failed") return "执行失败";
  return "执行中";
}

function formatExpectedCount(value: number) {
  return Number.isInteger(value) ? value.toLocaleString() : value.toFixed(2);
}

function formatSigned(value: number) {
  return `${value >= 0 ? "+" : ""}${formatExpectedCount(value)}`;
}

function formatSignedMoney(value: number) {
  return `${value >= 0 ? "+" : "-"}$${Math.abs(value).toFixed(2)}`;
}

function whatIfStatusLabel(status: AmazonWhatIfResult["status"]) {
  if (status === "within-threshold") return "阈值内";
  if (status === "over-limit") return "存在超限";
  if (status === "cost-incomplete") return "成本待补齐";
  return "基线数据不足";
}

function asinDiagnosticStatusLabel(status: AmazonAsinDiagnostic["status"]) {
  if (status === "critical") return "P0 需处理";
  if (status === "warning") return "有异常";
  if (status === "healthy") return "阈值内";
  return "数据不足";
}

function trendStatusLabel(status: AmazonTrendAnalysis["status"]) {
  if (status === "improving") return "改善";
  if (status === "declining") return "恶化";
  if (status === "stable") return "稳定";
  return "数据不足";
}

function actionImpactStatusLabel(status: AmazonActionImpactReview["status"]) {
  if (status === "improved") return "改善";
  if (status === "degraded") return "恶化";
  if (status === "stable") return "稳定";
  if (status === "confounded") return "受干扰";
  return "待观察";
}

function actionImpactConfidenceLabel(confidence: AmazonActionImpactReview["confidence"]) {
  if (confidence === "high") return "高置信度";
  if (confidence === "medium") return "中置信度";
  return "低置信度";
}

function formatActionImpactWindow(window: AmazonActionImpactReview["preWindow"]) {
  return window ? `${window.startDate} - ${window.endDate} (${window.days}天)` : "窗口不足";
}

function formatActionImpactPair(
  before: number | null | undefined,
  after: number | null | undefined,
  format: "percent" | "money" | "number"
) {
  const render = (value: number | null | undefined) => {
    if (value === null || value === undefined || !Number.isFinite(value)) return "-";
    if (format === "percent") return `${(value * 100).toFixed(2)}%`;
    if (format === "money") return `$${value.toFixed(2)}`;
    return value.toFixed(2);
  };
  return `${render(before)} → ${render(after)}`;
}

function formatPointDelta(value: number | null) {
  return value === null ? "不可比较" : `${value >= 0 ? "+" : ""}${(value * 100).toFixed(2)}pp`;
}

function formatRelativeDelta(value: number | null) {
  return value === null ? "不可比较" : `${value >= 0 ? "+" : ""}${(value * 100).toFixed(2)}%`;
}

function formatTrendValue(value: number | null, metric: AmazonTrendMetric) {
  if (value === null || !Number.isFinite(value)) return metric.key === "estimatedProfitRate" ? "成本待补齐" : "-";
  if (metric.format === "currency") return `$${value.toFixed(2)}`;
  if (metric.format === "percent") return `${(value * 100).toFixed(2)}%`;
  if (metric.format === "ratio") return `${value.toFixed(2)}x`;
  return Number.isInteger(value) ? value.toLocaleString() : value.toFixed(2);
}

function formatTrendDelta(metric: AmazonTrendMetric) {
  if (metric.changeRate === null) return "不可比较";
  const relative = `${metric.changeRate >= 0 ? "+" : ""}${(metric.changeRate * 100).toFixed(2)}%`;
  if (metric.format !== "percent" || metric.absoluteDelta === null) return relative;
  return `${relative} (${metric.absoluteDelta >= 0 ? "+" : ""}${(metric.absoluteDelta * 100).toFixed(2)}pp)`;
}

function withRefreshTimeout<T>(promise: Promise<T>, label: string, timeoutMs = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}超过 ${Math.round(timeoutMs / 1000)} 秒未返回`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function applyRefreshResult<T>(result: PromiseSettledResult<T>, label: string, setter: (value: T) => void, failures: string[]) {
  if (result.status === "fulfilled") {
    setter(result.value);
  } else {
    failures.push(`${label}：${refreshFailureMessage(result.reason)}`);
  }
}

function refreshFailureMessage(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason);
}

function formatAcos(value: number | null | undefined, adSpend: number | null | undefined, adSales: number | null | undefined) {
  if ((adSpend || 0) > 0 && (adSales || 0) === 0) return "不可计算（销售额 0）";
  return formatPercent(value);
}

function formatInteger(value: number | null | undefined) {
  const number = Number(value);
  return value !== null && value !== undefined && Number.isFinite(number) ? Math.trunc(number).toLocaleString() : "-";
}

function keywordAssetLabel(type: string) {
  if (type === "high-converting") return "高转化词";
  if (type === "waste") return "浪费词";
  if (type === "negative-candidate") return "否词候选";
  return "Listing 核心词";
}

function keywordOpportunityKindLabel(kind: AmazonKeywordOpportunityResult["items"][number]["kind"]) {
  if (kind === "harvest") return "收割候选";
  if (kind === "high-acos") return "高 ACOS";
  if (kind === "conversion-gap") return "转化缺口";
  if (kind === "waste") return "浪费词";
  if (kind === "low-relevance") return "低相关";
  return "继续观察";
}

function keywordOpportunityConfidenceLabel(confidence: AmazonKeywordOpportunityResult["items"][number]["confidence"]) {
  if (confidence === "high") return "高置信";
  if (confidence === "medium") return "中置信";
  return "低置信";
}

function keywordOpportunityCompletenessLabel(status: AmazonKeywordOpportunityResult["dataCompleteness"] | "missing") {
  if (status === "complete") return "数据完整";
  if (status === "partial") return "部分数据";
  return "数据缺失";
}

function keywordOpportunitySourceLabel(source: AmazonKeywordOpportunityResult["source"]) {
  if (source === "mixed") return "混合来源";
  return storeSourceLabel(source);
}

function rootCauseKindLabel(kind: AmazonConversionRootCauseResult["items"][number]["kind"]) {
  return ({
    "data-gap": "数据缺口",
    "availability-blocker": "可用性阻断",
    "traffic-relevance": "流量相关性",
    "click-through-gap": "点击缺口",
    "listing-conversion-gap": "Listing 转化",
    "profit-pressure": "利润压力",
    "scale-ready": "人工放量",
    observe: "继续观察"
  } as const)[kind];
}

function rootCauseWindowLabel(status: AmazonConversionRootCauseResult["windowAlignment"]) {
  return status === "aligned" ? "窗口一致" : status === "mixed" ? "窗口不一致" : "证据窗口缺失";
}

function reviewThemeLabel(theme: AmazonReviewTheme) {
  return ({
    "quality-durability": "质量与耐用性",
    "fit-size": "尺寸与适配",
    assembly: "安装与组装",
    "comfort-usability": "舒适与易用性",
    appearance: "外观与做工",
    "shipping-packaging": "物流与包装",
    "value-price": "价格与价值感",
    "expectation-gap": "描述与预期差距",
    other: "其他反馈"
  } as const)[theme];
}

function reviewEvidenceKindLabel(kind: AmazonReviewInsightsResult["items"][number]["quotes"][number]["kind"]) {
  if (kind === "review") return "Review";
  if (kind === "qa-question") return "Question";
  return "Answer";
}

function reviewEvidenceStatusLabel(status: AmazonConversionRootCauseResult["items"][number]["reviewEvidenceStatus"]) {
  if (status === "corroborated") return "Review 强证据";
  if (status === "available") return "Review 可参考";
  if (status === "no-match") return "Review 未匹配";
  return "Review 未采集";
}
