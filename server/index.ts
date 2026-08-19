import "dotenv/config";
import archiver from "archiver";
import cors from "cors";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import multer from "multer";
import { z } from "zod";
import { defaultSettings, normalizeWorkbenchSettings } from "./defaults";
import {
  clearGeneratedData,
  getFeishuConfig,
  getProviderConfig,
  getProject,
  getSettings,
  getZiniaoConfig,
  listAssets,
  listProjects,
  listTasks,
  saveFeishuConfig,
  saveProviderConfig,
  saveSettings,
  saveZiniaoConfig,
  upsertProject
} from "./db";
import { addEventClient, emitEvent, listRecentEvents, removeEventClient } from "./events";
import { normalizeProviderConfig, toPublicProviderConfig } from "./providerConfig";
import { toPublicFeishuConfig } from "./feishuService";
import { analyzeProduct, getProviderRuntime, hasApiKey, isMockMode, planImages, testProviderConnection } from "./openaiService";
import { runAmazonAudit } from "./amazonAudit";
import { buildAmazonActionImpactReviews } from "./amazonActionImpact";
import { getAmazonDataQualityGate } from "./amazonDataQuality";
import { runAmazonListingCopy } from "./amazonListingCopy";
import {
  getAmazonDailyReport,
  listAmazonDailyReports,
  runAmazonDailyReport,
  runScheduledDailyReportIfDue,
  sendAmazonDailyReportToFeishu,
  testFeishuDailyReport
} from "./amazonDailyReport";
import {
  analyzeAmazonMonitor,
  applyAmazonRecommendation,
  collectAmazonData,
  getAmazonAsinDiagnostics,
  getAmazonConversionRootCauses,
  getAmazonInventoryForecast,
  getAmazonKeywordOpportunities,
  getAmazonMetrics,
  getAmazonMonitorConfig,
  getAmazonReviewInsights,
  getAmazonSnapshots,
  getAmazonStoreContext,
  listAmazonMetricPolicies,
  listAmazonSkuCosts,
  listRecommendations,
  importAmazonReviews,
  optimizeAmazonAds,
  previewAmazonRecommendation,
  previewAmazonRecommendationPage,
  resolveAmazonMonitorConfig,
  saveAmazonMetricPolicy,
  saveAmazonMonitorConfig,
  saveAmazonSkuCost,
  setActiveAmazonStore,
  setAmazonStoreArchived
} from "./amazonMonitor";
import { getAmazonWorkflowReadiness } from "./amazonReadiness";
import { getAmazonTrendAnalysis } from "./amazonTrends";
import { simulateAmazonStoreWhatIf } from "./amazonWhatIf";
import { runGenerationQueue } from "./taskRunner";
import { dataRoot, distRoot, resolveDataPath } from "./paths";
import { toPublicZiniaoConfig } from "./ziniaoConfig";
import {
  applyAuth,
  buildZiniaoWorkflowState,
  getBrowserList,
  pingZiniao,
  startZiniaoClient,
  updateCore
} from "./ziniaoService";
import { connectZiniaoSession, disconnectZiniaoSession, getZiniaoSession, refreshZiniaoSession } from "./ziniaoSession";
import { listWorkflowLogs } from "./workflowLogs";
import { getWorkflowControl, isWorkflowControlEnabled, saveWorkflowControl } from "./workflowControl";
import { localCorsOrigin, rejectCrossSiteMutation } from "./localRequestSecurity";
import type { AmazonAuditInput, AmazonCollectInput, AmazonDailyReportRunInput, AmazonListingCopyInput, AmazonWhatIfInput, ProductInput, ProjectRecord, WorkbenchSettings } from "./types";

const app = express();
const port = Number(process.env.PORT || 8787);
const uploadDir = resolveDataPath("uploads");
const generatedDir = resolveDataPath("generated");
const distDir = distRoot;

fs.mkdirSync(uploadDir, { recursive: true });
fs.mkdirSync(generatedDir, { recursive: true });

const upload = multer({
  dest: uploadDir,
  limits: {
    fileSize: 15 * 1024 * 1024
  }
});

app.use(cors({ origin: localCorsOrigin }));
app.use(rejectCrossSiteMutation);
app.use(express.json({ limit: "20mb" }));
app.use("/assets/generated", express.static(generatedDir));

app.get("/api/status", (_req, res) => {
  const runtime = getProviderRuntime();
  res.json({
    hasApiKey: hasApiKey(),
    mockMode: isMockMode(),
    providerConfigured: runtime.configured,
    providerType: runtime.config.providerType,
    baseURL: runtime.config.baseURL,
    apiKeyConfigured: Boolean(runtime.config.apiKey),
    textModel: runtime.config.textModel,
    imageModel: runtime.config.imageModel,
    storageDir: dataRoot,
    workflowControl: getWorkflowControl()
  });
});

app.get("/api/amazon/readiness", async (_req, res, next) => {
  try {
    res.json(await getAmazonWorkflowReadiness(false));
  } catch (error) {
    next(error);
  }
});

app.get("/api/amazon/data-quality", (req, res) => {
  res.json(getAmazonDataQualityGate(
    req.query.storeId ? String(req.query.storeId) : undefined,
    req.query.windowDays
  ));
});

app.post("/api/amazon/readiness/check", async (_req, res, next) => {
  try {
    const result = await getAmazonWorkflowReadiness(true);
    emitEvent({
      type: "log",
      message: `Amazon readiness check: ${result.overall}; blocked=${result.blockerCount}; warning=${result.warningCount}`
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.get("/api/workflow-control", (_req, res) => {
  res.json(getWorkflowControl());
});

app.put("/api/workflow-control", (req, res) => {
  const saved = saveWorkflowControl({
    enabled: req.body?.enabled,
    updatedBy: typeof req.body?.updatedBy === "string" ? req.body.updatedBy : "desktop-user"
  });
  emitEvent({
    type: "settings",
    message: saved.enabled
      ? "总控已开启，自动日报和自动执行允许运行"
      : "总控已关闭，自动日报和自动执行已暂停"
  });
  res.json(saved);
});

app.get("/api/provider-config", (_req, res) => {
  res.json(toPublicProviderConfig(getProviderConfig()));
});

app.put("/api/provider-config", (req, res) => {
  const saved = saveProviderConfig({
    providerType: "openai-compatible",
    baseURL: String(req.body.baseURL || ""),
    apiKey: typeof req.body.apiKey === "string" ? req.body.apiKey : "",
    textModel: String(req.body.textModel || ""),
    imageModel: String(req.body.imageModel || "")
  });
  emitEvent({ type: "settings", message: "API provider config saved" });
  res.json(toPublicProviderConfig(saved));
});

app.post("/api/provider-test", async (req, res, next) => {
  try {
    const current = getProviderConfig();
    const config = Object.keys(req.body || {}).length > 0
      ? normalizeProviderConfig({
        providerType: "openai-compatible",
        baseURL: String(req.body.baseURL || ""),
        apiKey: typeof req.body.apiKey === "string" ? req.body.apiKey : "",
        textModel: String(req.body.textModel || ""),
        imageModel: String(req.body.imageModel || "")
      }, current)
      : current;
    const result = await testProviderConnection(config);
    emitEvent({ type: "log", message: result.ok ? "API connection test passed" : `API connection test failed: ${result.message}` });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.get("/api/feishu/config", (_req, res) => {
  res.json(toPublicFeishuConfig(getFeishuConfig()));
});

app.put("/api/feishu/config", (req, res) => {
  const saved = saveFeishuConfig({
    webhookUrl: typeof req.body.webhookUrl === "string" ? req.body.webhookUrl : "",
    signSecret: typeof req.body.signSecret === "string" ? req.body.signSecret : "",
    dailyReportEnabled: Boolean(req.body.dailyReportEnabled),
    sendTime: typeof req.body.sendTime === "string" ? req.body.sendTime : ""
  });
  emitEvent({ type: "settings", message: "Feishu daily report config saved" });
  res.json(toPublicFeishuConfig(saved));
});

app.post("/api/feishu/test", async (req, res, next) => {
  try {
    const current = getFeishuConfig();
    const config = Object.keys(req.body || {}).length > 0
      ? saveFeishuConfig({
        webhookUrl: typeof req.body.webhookUrl === "string" ? req.body.webhookUrl : "",
        signSecret: typeof req.body.signSecret === "string" ? req.body.signSecret : "",
        dailyReportEnabled: typeof req.body.dailyReportEnabled === "boolean" ? req.body.dailyReportEnabled : current.dailyReportEnabled,
        sendTime: typeof req.body.sendTime === "string" ? req.body.sendTime : current.sendTime
      })
      : current;
    const result = await testFeishuDailyReport(config);
    emitEvent({ type: "log", message: result.ok ? "Feishu webhook test passed" : `Feishu webhook test failed: ${result.message}` });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.get("/api/ziniao/config", (_req, res) => {
  res.json(toPublicZiniaoConfig(getZiniaoConfig()));
});

app.put("/api/ziniao/config", (req, res) => {
  const saved = saveZiniaoConfig({
    clientPath: String(req.body.clientPath || ""),
    driverPath: String(req.body.driverPath || ""),
    socketPort: Number(req.body.socketPort || 1888),
    listenHost: String(req.body.listenHost || "127.0.0.1"),
    company: String(req.body.company || ""),
    username: String(req.body.username || ""),
    password: typeof req.body.password === "string" ? req.body.password : "",
    requestTimeoutMs: Number(req.body.requestTimeoutMs || 120000)
  });
  emitEvent({ type: "settings", message: "Ziniao WebDriver config saved" });
  res.json(toPublicZiniaoConfig(saved));
});

app.get("/api/ziniao/workflow", async (_req, res) => {
  const config = getZiniaoConfig();
  const ping = await pingZiniao(config);
  res.json(buildZiniaoWorkflowState(config, Boolean(ping.ok || ping.reachable), [], ping));
});

app.get("/api/ziniao/state", async (_req, res) => {
  const config = getZiniaoConfig();
  const ping = await pingZiniao(config);
  res.json(buildZiniaoWorkflowState(config, Boolean(ping.ok || ping.reachable), [], ping));
});

app.post("/api/ziniao/start-client", async (_req, res, next) => {
  try {
    const config = getZiniaoConfig();
    const result = await startZiniaoClient(config);
    emitEvent({ type: "log", message: result.ok ? "Ziniao client start requested" : `Ziniao client start failed: ${result.msg}` });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.post("/api/ziniao/test", async (_req, res) => {
  const config = getZiniaoConfig();
  const result = await pingZiniao(config);
  emitEvent({ type: "log", message: result.ok ? "Ziniao local service reachable" : `Ziniao local service failed: ${result.msg}` });
  res.json(result);
});

app.post("/api/ziniao/update-core", async (_req, res) => {
  const result = await updateCore(getZiniaoConfig());
  emitEvent({ type: "log", message: `Ziniao updateCore: ${result.ok ? "ok" : result.msg || result.statusCode}` });
  res.json(result);
});

app.post("/api/ziniao/apply-auth", async (_req, res) => {
  const result = await applyAuth(getZiniaoConfig());
  emitEvent({ type: "log", message: `Ziniao applyAuth: ${result.ok ? "ok" : result.msg || result.statusCode}` });
  res.json(result);
});

app.post("/api/ziniao/browser-list", async (_req, res) => {
  const result = await getBrowserList(getZiniaoConfig());
  emitEvent({ type: "log", message: `Ziniao getBrowserList: ${result.browserList?.length || 0} stores` });
  res.json(result);
});

app.post("/api/ziniao/session/connect", async (req, res, next) => {
  try {
    const session = await connectZiniaoSession({
      browserId: typeof req.body?.browserId === "string" ? req.body.browserId : undefined,
      browserOauth: typeof req.body?.browserOauth === "string" ? req.body.browserOauth : undefined,
      browserName: typeof req.body?.browserName === "string" ? req.body.browserName : undefined,
      marketplace: "Amazon US",
      isHeadless: Boolean(req.body?.isHeadless),
      readOnlyMode: req.body?.readOnlyMode !== false
    });
    res.json(session);
  } catch (error) {
    next(error);
  }
});

app.get("/api/ziniao/session", async (req, res, next) => {
  try {
    const session = req.query.refresh === "true" ? await refreshZiniaoSession() : getZiniaoSession();
    res.json(session);
  } catch (error) {
    next(error);
  }
});

app.post("/api/ziniao/session/disconnect", async (_req, res, next) => {
  try {
    res.json(await disconnectZiniaoSession());
  } catch (error) {
    next(error);
  }
});

app.get("/api/settings", (_req, res) => {
  res.json(getSettings());
});

app.put("/api/settings", (req, res) => {
  const settings = normalizeSettings(req.body);
  saveSettings(settings);
  emitEvent({ type: "settings", message: "本地设置已保存" });
  res.json(settings);
});

app.get("/api/projects", (_req, res) => {
  res.json(listProjects());
});

app.post("/api/amazon-audit/run", async (req, res, next) => {
  try {
    const input = amazonAuditSchema.parse(req.body) as AmazonAuditInput;
    const result = await runAmazonAudit(input);
    emitEvent({ type: "log", message: `Amazon audit completed in ${result.mode} mode` });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.post("/api/amazon/listing-copy", async (req, res, next) => {
  try {
    const input = amazonListingCopySchema.parse(req.body) as AmazonListingCopyInput;
    const result = await runAmazonListingCopy(input);
    emitEvent({ type: "log", message: `Amazon listing copy generated in ${result.mode} mode` });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.post("/api/amazon/collect", async (req, res, next) => {
  try {
    const result = await collectAmazonData(req.body as AmazonCollectInput);
    emitEvent({ type: "log", message: `Amazon collect completed: ${result.run.summary}` });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.get("/api/amazon/stores", (_req, res) => {
  res.json(getAmazonStoreContext());
});

app.put("/api/amazon/active-store", (req, res, next) => {
  try {
    const context = setActiveAmazonStore(String(req.body?.storeId || ""));
    emitEvent({ type: "settings", message: `Amazon 数据店铺已切换：${context.activeStoreId}`, phase: "store-context" });
    res.json(context);
  } catch (error) {
    next(error);
  }
});

app.put("/api/amazon/stores/:storeId/archive", (req, res, next) => {
  try {
    const archived = z.boolean().parse(req.body?.archived);
    const context = setAmazonStoreArchived(String(req.params.storeId || ""), archived);
    emitEvent({
      type: "settings",
      message: `Amazon 数据店铺已${archived ? "隐藏" : "恢复"}：${req.params.storeId}`,
      phase: "store-context"
    });
    res.json(context);
  } catch (error) {
    next(error);
  }
});

app.get("/api/amazon/snapshots", (req, res) => {
  res.json(getAmazonSnapshots(req.query.storeId ? String(req.query.storeId) : undefined));
});

app.get("/api/amazon/metrics", (req, res) => {
  res.json(getAmazonMetrics(
    req.query.storeId ? String(req.query.storeId) : undefined,
    req.query.windowDays
  ));
});

app.get("/api/amazon/action-impacts", (req, res) => {
  const storeId = req.query.storeId ? String(req.query.storeId) : undefined;
  res.json(buildAmazonActionImpactReviews(getAmazonSnapshots(storeId), getAmazonMonitorConfig(), new Date(), resolveAmazonMonitorConfig));
});

app.get("/api/amazon/inventory-forecast", (req, res) => {
  res.json(getAmazonInventoryForecast(
    req.query.storeId ? String(req.query.storeId) : undefined,
    req.query.windowDays ?? 14
  ));
});

app.get("/api/amazon/keyword-opportunities", (req, res) => {
  res.json(getAmazonKeywordOpportunities(req.query.storeId ? String(req.query.storeId) : undefined));
});

app.get("/api/amazon/conversion-root-causes", (req, res) => {
  res.json(getAmazonConversionRootCauses(
    req.query.storeId ? String(req.query.storeId) : undefined,
    req.query.windowDays
  ));
});

app.get("/api/amazon/review-insights", (req, res) => {
  res.json(getAmazonReviewInsights(
    req.query.storeId ? String(req.query.storeId) : undefined,
    req.query.windowDays ?? 90
  ));
});

app.post("/api/amazon/reviews/import", (req, res, next) => {
  try {
    const input = z.object({
      storeId: z.string().trim().min(1, "导入 Review/Q&A 前必须选择 Amazon 店铺。"),
      marketplace: z.string().trim().optional(),
      csv: z.string().trim().min(1, "请提供 Review/Q&A CSV 内容。")
    }).parse(req.body || {});
    const result = importAmazonReviews(input);
    emitEvent({
      type: "log",
      message: `Review/Q&A 导入完成：${result.imported} 条证据，店铺 ${input.storeId}`,
      runId: result.runId,
      phase: "review-import",
      level: "info"
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.get("/api/amazon/asin-diagnostics", (req, res) => {
  res.json(getAmazonAsinDiagnostics(
    req.query.storeId ? String(req.query.storeId) : undefined,
    req.query.windowDays
  ));
});

app.get("/api/amazon/trends", (req, res) => {
  res.json(getAmazonTrendAnalysis(req.query.storeId ? String(req.query.storeId) : undefined));
});

app.post("/api/amazon/what-if", (req, res, next) => {
  try {
    const input = (req.body || {}) as Partial<AmazonWhatIfInput>;
    const result = simulateAmazonStoreWhatIf(input);
    emitEvent({
      type: "log",
      message: `Amazon what-if 模拟完成：${result.storeId} / ${result.status} / 销售额变化 ${result.delta.totalSales.toFixed(2)}`,
      phase: "what-if",
      level: result.status === "over-limit" || result.status === "insufficient-data" ? "warning" : "info"
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.get("/api/amazon/policies", (_req, res) => {
  res.json(listAmazonMetricPolicies());
});

app.put("/api/amazon/policies", (req, res) => {
  const saved = saveAmazonMetricPolicy(req.body || {});
  emitEvent({ type: "settings", message: `Amazon 指标策略已保存：${saved.storeId}/${saved.asin}` });
  res.json(saved);
});

app.get("/api/amazon/sku-costs", (_req, res) => {
  res.json(listAmazonSkuCosts());
});

app.put("/api/amazon/sku-costs", (req, res) => {
  const saved = saveAmazonSkuCost(req.body || {});
  emitEvent({ type: "settings", message: `Amazon SKU 成本已保存：${saved.asin}/${saved.sku}` });
  res.json(saved);
});

app.post("/api/amazon/analyze", async (req, res, next) => {
  try {
    const result = await analyzeAmazonMonitor(typeof req.body?.storeId === "string" ? req.body.storeId : undefined);
    emitEvent({ type: "log", message: `Amazon monitor analysis completed in ${result.mode} mode` });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.post("/api/amazon/ad-optimizer", async (req, res, next) => {
  try {
    const result = await optimizeAmazonAds(typeof req.body?.storeId === "string" ? req.body.storeId : undefined);
    emitEvent({ type: "log", message: `Amazon ad optimizer completed in ${result.mode} mode` });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.get("/api/amazon/recommendations", (req, res) => {
  const status = req.query.status ? String(req.query.status) : undefined;
  const storeId = req.query.storeId ? String(req.query.storeId) : undefined;
  res.json(listRecommendations(status, storeId));
});

app.post("/api/amazon/actions/:id/preview", async (req, res, next) => {
  try {
    const deep = req.body?.deep === true;
    const result = deep
      ? await previewAmazonRecommendationPage(req.params.id)
      : previewAmazonRecommendation(req.params.id);
    if (deep) {
      const preflightLabel = result.executionMode === "dry-run" ? "竞价规则预检" : "Amazon Ads 页面预检";
      emitEvent({
        type: "log",
        message: `${preflightLabel}${result.allowed ? "通过" : "未通过"}：${result.message}`,
        phase: "bid-preflight",
        level: result.allowed ? "info" : "warning"
      });
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.post("/api/amazon/actions/:id/apply", async (req, res, next) => {
  if (!isWorkflowControlEnabled()) {
    const message = "总控已关闭，执行类动作已暂停";
    emitEvent({ type: "log", message });
    res.status(423).json({ error: message });
    return;
  }
  try {
    const action = await applyAmazonRecommendation(req.params.id, String(req.body?.operator || "local-operator"));
    emitEvent({ type: "log", message: `Amazon action ${action.status}: ${action.resultMessage}` });
    res.json(action);
  } catch (error) {
    next(error);
  }
});

app.get("/api/amazon/monitor-config", (_req, res) => {
  res.json(getAmazonMonitorConfig());
});

app.put("/api/amazon/monitor-config", (req, res) => {
  const config = saveAmazonMonitorConfig(req.body || {});
  emitEvent({ type: "settings", message: "Amazon monitor config saved" });
  res.json(config);
});

app.get("/api/amazon/runs/:id/logs", (req, res) => {
  res.json(listWorkflowLogs(req.params.id, Number(req.query.limit || 200)));
});

app.post("/api/amazon/daily-report/run", async (req, res, next) => {
  try {
    const result = await runAmazonDailyReport(req.body as AmazonDailyReportRunInput);
    emitEvent({ type: "log", message: `Amazon daily report generated: ${result.feishuStatus}` });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.get("/api/amazon/daily-reports", (req, res) => {
  res.json(listAmazonDailyReports(req.query.storeId ? String(req.query.storeId) : undefined));
});

app.get("/api/amazon/daily-reports/:id", (req, res) => {
  const report = getAmazonDailyReport(req.params.id);
  if (!report) {
    res.status(404).json({ error: "日报不存在。" });
    return;
  }
  res.json(report);
});

app.post("/api/amazon/daily-reports/:id/send-feishu", async (req, res, next) => {
  try {
    const report = await sendAmazonDailyReportToFeishu(req.params.id, Boolean(req.body?.ignoreEnabled ?? true));
    emitEvent({ type: "log", message: `Amazon daily report Feishu status: ${report.feishuStatus}` });
    res.json(report);
  } catch (error) {
    next(error);
  }
});

app.post("/api/analyze", upload.single("referenceImage"), async (req, res, next) => {
  try {
    const settings = normalizeSettings(parseMaybeJson(req.body.settings) || getSettings());
    saveSettings(settings);

    const productInput: ProductInput = {
      title: String(req.body.title || "").trim(),
      sellingPoints: String(req.body.sellingPoints || "").trim(),
      creativePrompt: String(req.body.creativePrompt || "").trim(),
      negativePrompt: String(req.body.negativePrompt || "").trim(),
      settings
    };

    if (!productInput.title && !productInput.sellingPoints) {
      res.status(400).json({ error: "请先填写商品标题或卖点信息" });
      return;
    }

    const now = new Date().toISOString();
    const projectId = String(req.body.projectId || randomUUID());
    const referenceImagePath = req.file ? withOriginalExtension(req.file.path, req.file.originalname) : null;
    if (req.file && referenceImagePath && referenceImagePath !== req.file.path) {
      fs.renameSync(req.file.path, referenceImagePath);
    }

    const analysis = await analyzeProduct(productInput, referenceImagePath);
    const existing = getProject(projectId);
    const project: ProjectRecord = {
      id: projectId,
      title: productInput.title || "未命名商品",
      sellingPoints: productInput.sellingPoints,
      referenceImagePath: referenceImagePath || existing?.referenceImagePath || null,
      analysis,
      plans: existing?.plans || null,
      settings,
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };

    upsertProject(project);
    emitEvent({ type: "log", message: `产品分析完成：${project.title}` });
    res.json({ project });
  } catch (error) {
    next(error);
  }
});

app.post("/api/plan", async (req, res, next) => {
  try {
    const projectId = String(req.body.projectId || "");
    const project = getProject(projectId);
    if (!project?.analysis) {
      res.status(404).json({ error: "未找到可规划的项目，请先分析产品" });
      return;
    }

    const count = Math.max(1, Math.min(Number(req.body.count || 6), 12));
    const settings = normalizeSettings(req.body.settings || project.settings);
    const plans = await planImages(project.analysis, settings, count);
    const updated: ProjectRecord = {
      ...project,
      plans,
      settings,
      updatedAt: new Date().toISOString()
    };
    upsertProject(updated);
    saveSettings(settings);
    emitEvent({ type: "log", message: `AI 规划完成：${plans.length} 组主图方案` });
    res.json({ project: updated, plans });
  } catch (error) {
    next(error);
  }
});

app.post("/api/generate", async (req, res, next) => {
  try {
    const projectId = String(req.body.projectId || "");
    const project = getProject(projectId);
    if (!project?.plans?.length) {
      res.status(404).json({ error: "未找到可生成的方案，请先完成 AI 规划" });
      return;
    }

    const selectedPlanIds = Array.isArray(req.body.planIds) ? req.body.planIds.map(String) : [];
    const plans = selectedPlanIds.length
      ? project.plans.filter((plan) => selectedPlanIds.includes(plan.id))
      : project.plans;
    if (!plans.length) {
      res.status(400).json({ error: "没有可执行的生图方案" });
      return;
    }

    const tasks = await runGenerationQueue(project, plans);
    res.json({ tasks });
  } catch (error) {
    next(error);
  }
});

app.get("/api/tasks", (req, res) => {
  const projectId = req.query.projectId ? String(req.query.projectId) : undefined;
  res.json(listTasks(projectId));
});

app.get("/api/assets", (req, res) => {
  const projectId = req.query.projectId ? String(req.query.projectId) : undefined;
  res.json(listAssets(projectId));
});

app.get("/api/assets.zip", (req, res, next) => {
  try {
    const projectId = req.query.projectId ? String(req.query.projectId) : undefined;
    const assets = listAssets(projectId);
    const tasks = listTasks(projectId);
    const archive = archiver("zip", { zlib: { level: 9 } });

    res.attachment(`tokenlink-assets-${projectId || "all"}.zip`);
    archive.on("error", next);
    archive.pipe(res);

    for (const asset of assets) {
      const filePath = path.join(generatedDir, asset.projectId, asset.fileName);
      if (fs.existsSync(filePath)) {
        archive.file(filePath, { name: `${asset.projectId}/${asset.fileName}` });
      }
    }

    archive.append(JSON.stringify({ assets, tasks }, null, 2), { name: "metadata.json" });
    archive.finalize();
  } catch (error) {
    next(error);
  }
});

app.delete("/api/cache", (_req, res, next) => {
  try {
    clearGeneratedData();
    if (fs.existsSync(generatedDir)) {
      for (const entry of fs.readdirSync(generatedDir)) {
        fs.rmSync(path.join(generatedDir, entry), { recursive: true, force: true });
      }
    }
    emitEvent({ type: "log", message: "本地生成缓存已清空" });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.get("/api/events", (req, res) => {
  const id = randomUUID();
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const write = (payload: unknown) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  addEventClient({ id, write });
  write({ type: "log", message: "已连接工作流日志", at: new Date().toISOString() });

  req.on("close", () => {
    removeEventClient(id);
  });
});

app.get("/api/events/recent", (req, res) => {
  const limit = req.query.limit ? Number(req.query.limit) : 100;
  res.json(listRecentEvents(limit));
});

if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get(/.*/, (_req, res) => {
    res.sendFile(path.join(distDir, "index.html"));
  });
} else {
  app.get("/", (_req, res) => {
    res.status(503).send(`
      <!doctype html>
      <html lang="zh-CN">
        <head><meta charset="utf-8"><title>亚马逊 AI 运营体检工作流</title></head>
        <body style="font-family: sans-serif; padding: 32px;">
          <h1>亚马逊 AI 运营体检工作流还没有构建前端页面</h1>
          <p>请在项目目录运行 <code>npm run build</code>，或使用桌面启动脚本自动构建。</p>
        </body>
      </html>
    `);
  });
}

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = error instanceof Error ? error.message : String(error);
  emitEvent({ type: "log", message: `接口错误：${message}` });
  res.status(500).json({ error: message });
});

app.listen(port, "127.0.0.1", () => {
  console.log(`Amazon workflow server listening on http://127.0.0.1:${port}`);
});

setInterval(async () => {
  try {
    if (!isWorkflowControlEnabled()) {
      return;
    }
    const report = await runScheduledDailyReportIfDue();
    if (report) {
      emitEvent({
        type: "log",
        message: `自动日报运行结束：${report.feishuStatus}`,
        runId: report.id,
        phase: "scheduler",
        level: report.feishuStatus === "sent" ? "info" : "warning"
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitEvent({ type: "log", message: `自动日报运行失败：${message}`, runId: "scheduler", phase: "scheduler", level: "error" });
  }
}, 60_000).unref();

function normalizeSettings(value: unknown): WorkbenchSettings {
  const parsed = settingsSchema.safeParse(value || {});
  const raw = parsed.success ? parsed.data : {};
  const delayRangeMs = Array.isArray(raw.delayRangeMs) && raw.delayRangeMs.length === 2
    ? [raw.delayRangeMs[0], raw.delayRangeMs[1]] as [number, number]
    : undefined;
  return normalizeWorkbenchSettings({
    ...raw,
    delayRangeMs,
    textModel: raw.textModel || process.env.OPENAI_TEXT_MODEL || defaultSettings.textModel,
    imageModel: raw.imageModel || process.env.OPENAI_IMAGE_MODEL || defaultSettings.imageModel
  });
}

const settingsSchema = z.object({
  language: z.string().optional(),
  country: z.string().optional(),
  platform: z.string().optional(),
  ratio: z.string().optional(),
  quality: z.string().optional(),
  visualStyle: z.string().optional(),
  taskStyle: z.string().optional(),
  density: z.string().optional(),
  batchSize: z.coerce.number().optional(),
  concurrency: z.coerce.number().optional(),
  delayRangeMs: z.array(z.coerce.number()).optional(),
  textModel: z.string().optional(),
  imageModel: z.string().optional()
}).passthrough();

const amazonAuditSchema = z.object({
  productInfo: z.object({
    asin: z.string().default(""),
    productName: z.string().default(""),
    marketplace: z.string().default("Amazon US"),
    targetPrice: z.string().default(""),
    productCost: z.string().default(""),
    category: z.string().default(""),
    lifecycleStage: z.string().default("")
  }),
  competitors: z.array(z.object({
    asin: z.string().default(""),
    price: z.string().default(""),
    rating: z.string().default(""),
    reviewCount: z.string().default(""),
    url: z.string().default(""),
    notes: z.string().default("")
  })).default([]),
  listingCurrent: z.object({
    title: z.string().default(""),
    bullets: z.string().default(""),
    description: z.string().default(""),
    aplus: z.string().default("")
  }),
  reviews: z.array(z.object({
    sourceAsin: z.string().default(""),
    rating: z.string().default(""),
    text: z.string().default(""),
    date: z.string().default("")
  })).default([]),
  ppcSearchTerms: z.array(z.object({
    term: z.string().default(""),
    impressions: z.coerce.number().default(0),
    clicks: z.coerce.number().default(0),
    spend: z.coerce.number().default(0),
    orders: z.coerce.number().default(0),
    sales: z.coerce.number().default(0),
    acos: z.coerce.number().optional()
  })).default([]),
  inventory: z.object({
    available: z.coerce.number().default(0),
    dailySales: z.coerce.number().default(0),
    inbound: z.coerce.number().default(0),
    leadTimeDays: z.coerce.number().default(0),
    purchaseCost: z.coerce.number().default(0)
  })
});

const amazonListingCopySchema = z.object({
  productInfo: z.object({
    asin: z.string().default(""),
    productName: z.string().default(""),
    marketplace: z.string().default("Amazon US"),
    targetPrice: z.string().default(""),
    productCost: z.string().default(""),
    category: z.string().default(""),
    lifecycleStage: z.string().default("")
  }),
  listingCurrent: z.object({
    title: z.string().default(""),
    bullets: z.string().default(""),
    description: z.string().default(""),
    aplus: z.string().default("")
  }).partial().default({}),
  brandName: z.string().default(""),
  productType: z.string().default(""),
  targetAudience: z.string().default(""),
  useCases: z.string().default(""),
  productFacts: z.string().default(""),
  material: z.string().default(""),
  dimensions: z.string().default(""),
  color: z.string().default(""),
  packageIncludes: z.string().default(""),
  compatibility: z.string().default(""),
  certifications: z.string().default(""),
  primaryKeywords: z.array(z.string()).default([]),
  secondaryKeywords: z.array(z.string()).default([]),
  backendKeywords: z.array(z.string()).default([]),
  forbiddenTerms: z.array(z.string()).default([]),
  competitorBrands: z.array(z.string()).default([]),
  complianceNotes: z.string().default("")
});

function parseMaybeJson(value: unknown) {
  if (typeof value !== "string") {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function withOriginalExtension(filePath: string, originalName: string) {
  const ext = path.extname(originalName);
  return ext ? `${filePath}${ext.toLowerCase()}` : filePath;
}
