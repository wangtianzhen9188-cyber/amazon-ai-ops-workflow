import type {
  AmazonAuditInput,
  AmazonAuditReport,
  AmazonAdOptimizationReport,
  AmazonActionImpactResult,
  AmazonActionPreview,
  AmazonAsinDiagnosticsResult,
  AmazonAutomationAction,
  AmazonCollectInput,
  AmazonCollectResult,
  AmazonConversionRootCauseResult,
  AmazonDailyReport,
  AmazonDailyReportRunInput,
  AmazonInventoryForecastResult,
  AmazonKeywordOpportunityResult,
  AmazonListingCopyInput,
  AmazonListingCopyResult,
  AmazonMonitorAnalysisResult,
  AmazonMonitorConfig,
  AmazonMetricPolicy,
  AmazonMetricsSummary,
  AmazonTrendAnalysis,
  AmazonRecommendation,
  AmazonReviewImportInput,
  AmazonReviewImportResult,
  AmazonReviewInsightsResult,
  AmazonWorkflowReadiness,
  AmazonWhatIfInput,
  AmazonWhatIfResult,
  AmazonSkuCost,
  AmazonStoreContext,
  AmazonSnapshotsResult,
  ApiStatus,
  AssetRecord,
  LogEvent,
  GenerationTask,
  ImagePlan,
  ProjectRecord,
  ProviderConfigInput,
  ProviderTestResult,
  FeishuConfigInput,
  FeishuSendResult,
  PublicFeishuConfig,
  PublicProviderConfig,
  PublicZiniaoConfig,
  WorkflowControl,
  WorkbenchSettings,
  ZiniaoActionResponse,
  ZiniaoConfigInput,
  ZiniaoSession,
  ZiniaoSessionConnectInput,
  ZiniaoWorkflowState,
  WorkflowLogRecord
} from "./types";

export async function getStatus(): Promise<ApiStatus> {
  return request("/api/status");
}

export async function getAmazonReadiness(deepCheck = false): Promise<AmazonWorkflowReadiness> {
  return request(deepCheck ? "/api/amazon/readiness/check" : "/api/amazon/readiness", deepCheck ? { method: "POST" } : undefined);
}

export async function getWorkflowControl(): Promise<WorkflowControl> {
  return request("/api/workflow-control");
}

export async function saveWorkflowControl(enabled: boolean): Promise<WorkflowControl> {
  return request("/api/workflow-control", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled, updatedBy: "desktop-user" })
  });
}

export async function getRecentEvents(limit = 100): Promise<LogEvent[]> {
  return request(`/api/events/recent?limit=${encodeURIComponent(String(limit))}`);
}

export async function getSettings(): Promise<WorkbenchSettings> {
  return request("/api/settings");
}

export async function getProviderConfig(): Promise<PublicProviderConfig> {
  return request("/api/provider-config");
}

export async function saveProviderConfig(config: ProviderConfigInput): Promise<PublicProviderConfig> {
  return request("/api/provider-config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config)
  });
}

export async function testProviderConfig(config?: ProviderConfigInput): Promise<ProviderTestResult> {
  return request("/api/provider-test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config || {})
  });
}

export async function getFeishuConfig(): Promise<PublicFeishuConfig> {
  return request("/api/feishu/config");
}

export async function saveFeishuConfig(config: FeishuConfigInput): Promise<PublicFeishuConfig> {
  return request("/api/feishu/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config)
  });
}

export async function testFeishuConfig(config?: FeishuConfigInput): Promise<FeishuSendResult> {
  return request("/api/feishu/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config || {})
  });
}

export async function saveSettings(settings: WorkbenchSettings): Promise<WorkbenchSettings> {
  return request("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings)
  });
}

export async function analyzeProduct(payload: {
  projectId?: string;
  title: string;
  sellingPoints: string;
  creativePrompt: string;
  negativePrompt: string;
  settings: WorkbenchSettings;
  referenceImage?: File | null;
}): Promise<{ project: ProjectRecord }> {
  const form = new FormData();
  if (payload.projectId) {
    form.set("projectId", payload.projectId);
  }
  form.set("title", payload.title);
  form.set("sellingPoints", payload.sellingPoints);
  form.set("creativePrompt", payload.creativePrompt);
  form.set("negativePrompt", payload.negativePrompt);
  form.set("settings", JSON.stringify(payload.settings));
  if (payload.referenceImage) {
    form.set("referenceImage", payload.referenceImage);
  }
  return request("/api/analyze", {
    method: "POST",
    body: form
  });
}

export async function planImages(payload: {
  projectId: string;
  settings: WorkbenchSettings;
  count: number;
}): Promise<{ project: ProjectRecord; plans: ImagePlan[] }> {
  return request("/api/plan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export async function generateImages(payload: {
  projectId: string;
  planIds?: string[];
}): Promise<{ tasks: GenerationTask[] }> {
  return request("/api/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export async function getTasks(projectId?: string): Promise<GenerationTask[]> {
  const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
  return request(`/api/tasks${query}`);
}

export async function getAssets(projectId?: string): Promise<AssetRecord[]> {
  const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
  return request(`/api/assets${query}`);
}

export async function clearCache(): Promise<{ ok: boolean }> {
  return request("/api/cache", { method: "DELETE" });
}

export async function getZiniaoConfig(): Promise<PublicZiniaoConfig> {
  return request("/api/ziniao/config");
}

export async function saveZiniaoConfig(config: ZiniaoConfigInput): Promise<PublicZiniaoConfig> {
  return request("/api/ziniao/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config)
  });
}

export async function getZiniaoWorkflow(): Promise<ZiniaoWorkflowState> {
  return request("/api/ziniao/workflow");
}

export async function startZiniaoClient(): Promise<ZiniaoActionResponse> {
  return request("/api/ziniao/start-client", { method: "POST" });
}

export async function testZiniaoService(): Promise<ZiniaoActionResponse> {
  return request("/api/ziniao/test", { method: "POST" });
}

export async function updateZiniaoCore(): Promise<ZiniaoActionResponse> {
  return request("/api/ziniao/update-core", { method: "POST" });
}

export async function applyZiniaoAuth(): Promise<ZiniaoActionResponse> {
  return request("/api/ziniao/apply-auth", { method: "POST" });
}

export async function getZiniaoBrowserList(): Promise<ZiniaoActionResponse> {
  return request("/api/ziniao/browser-list", { method: "POST" });
}

export async function connectZiniaoSession(input: ZiniaoSessionConnectInput): Promise<ZiniaoSession> {
  return request("/api/ziniao/session/connect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
}

export async function getZiniaoSession(refresh = false): Promise<ZiniaoSession> {
  return request(`/api/ziniao/session${refresh ? "?refresh=true" : ""}`);
}

export async function disconnectZiniaoSession(): Promise<ZiniaoSession> {
  return request("/api/ziniao/session/disconnect", { method: "POST" });
}

export async function runAmazonAudit(input: AmazonAuditInput): Promise<{ report: AmazonAuditReport; mode: "api" | "test" }> {
  return request("/api/amazon-audit/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
}

export async function generateAmazonListingCopy(input: AmazonListingCopyInput): Promise<AmazonListingCopyResult> {
  return request("/api/amazon/listing-copy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
}

export async function collectAmazonData(input: AmazonCollectInput): Promise<AmazonCollectResult> {
  return request("/api/amazon/collect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
}

export async function getAmazonStores(): Promise<AmazonStoreContext> {
  return request("/api/amazon/stores");
}

export async function saveActiveAmazonStore(storeId: string): Promise<AmazonStoreContext> {
  return request("/api/amazon/active-store", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ storeId })
  });
}

export async function saveAmazonStoreArchived(storeId: string, archived: boolean): Promise<AmazonStoreContext> {
  return request(`/api/amazon/stores/${encodeURIComponent(storeId)}/archive`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ archived })
  });
}

export async function getAmazonSnapshots(storeId?: string): Promise<AmazonSnapshotsResult> {
  return request(`/api/amazon/snapshots${storeId ? `?storeId=${encodeURIComponent(storeId)}` : ""}`);
}

export async function getAmazonMetrics(windowDays: 7 | 14 | 30 = 7, storeId?: string): Promise<AmazonMetricsSummary> {
  const params = new URLSearchParams({ windowDays: String(windowDays) });
  if (storeId) params.set("storeId", storeId);
  return request(`/api/amazon/metrics?${params.toString()}`);
}

export async function getAmazonActionImpacts(storeId?: string): Promise<AmazonActionImpactResult> {
  return request(`/api/amazon/action-impacts${storeId ? `?storeId=${encodeURIComponent(storeId)}` : ""}`);
}

export async function getAmazonInventoryForecast(windowDays: 7 | 14 | 30 = 14, storeId?: string): Promise<AmazonInventoryForecastResult> {
  const params = new URLSearchParams({ windowDays: String(windowDays) });
  if (storeId) params.set("storeId", storeId);
  return request(`/api/amazon/inventory-forecast?${params.toString()}`);
}

export async function getAmazonKeywordOpportunities(storeId?: string): Promise<AmazonKeywordOpportunityResult> {
  return request(`/api/amazon/keyword-opportunities${storeId ? `?storeId=${encodeURIComponent(storeId)}` : ""}`);
}

export async function getAmazonConversionRootCauses(
  windowDays: 7 | 14 | 30 = 7,
  storeId?: string
): Promise<AmazonConversionRootCauseResult> {
  const params = new URLSearchParams({ windowDays: String(windowDays) });
  if (storeId) params.set("storeId", storeId);
  return request(`/api/amazon/conversion-root-causes?${params.toString()}`);
}

export async function getAmazonReviewInsights(
  windowDays: 30 | 90 | 180 = 90,
  storeId?: string
): Promise<AmazonReviewInsightsResult> {
  const params = new URLSearchParams({ windowDays: String(windowDays) });
  if (storeId) params.set("storeId", storeId);
  return request(`/api/amazon/review-insights?${params.toString()}`);
}

export async function importAmazonReviews(input: AmazonReviewImportInput): Promise<AmazonReviewImportResult> {
  return request("/api/amazon/reviews/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
}

export async function getAmazonAsinDiagnostics(windowDays: 7 | 14 | 30 = 7, storeId?: string): Promise<AmazonAsinDiagnosticsResult> {
  const params = new URLSearchParams({ windowDays: String(windowDays) });
  if (storeId) params.set("storeId", storeId);
  return request(`/api/amazon/asin-diagnostics?${params.toString()}`);
}

export async function getAmazonTrends(storeId?: string): Promise<AmazonTrendAnalysis> {
  return request(`/api/amazon/trends${storeId ? `?storeId=${encodeURIComponent(storeId)}` : ""}`);
}

export async function simulateAmazonWhatIf(input: AmazonWhatIfInput): Promise<AmazonWhatIfResult> {
  return request("/api/amazon/what-if", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
}

export async function getAmazonPolicies(): Promise<AmazonMetricPolicy[]> {
  return request("/api/amazon/policies");
}

export async function saveAmazonPolicy(policy: Partial<AmazonMetricPolicy>): Promise<AmazonMetricPolicy> {
  return request("/api/amazon/policies", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(policy)
  });
}

export async function getAmazonSkuCosts(): Promise<AmazonSkuCost[]> {
  return request("/api/amazon/sku-costs");
}

export async function saveAmazonSkuCost(cost: Partial<AmazonSkuCost>): Promise<AmazonSkuCost> {
  return request("/api/amazon/sku-costs", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(cost)
  });
}

export async function analyzeAmazonMonitor(storeId?: string): Promise<AmazonMonitorAnalysisResult> {
  return request("/api/amazon/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ storeId })
  });
}

export async function optimizeAmazonAds(storeId?: string): Promise<AmazonAdOptimizationReport> {
  return request("/api/amazon/ad-optimizer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ storeId })
  });
}

export async function runAmazonDailyReport(input: AmazonDailyReportRunInput = {}): Promise<AmazonDailyReport> {
  return request("/api/amazon/daily-report/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });
}

export async function getAmazonDailyReports(storeId?: string): Promise<AmazonDailyReport[]> {
  return request(`/api/amazon/daily-reports${storeId ? `?storeId=${encodeURIComponent(storeId)}` : ""}`);
}

export async function getAmazonDailyReport(id: string): Promise<AmazonDailyReport> {
  return request(`/api/amazon/daily-reports/${encodeURIComponent(id)}`);
}

export async function sendAmazonDailyReportToFeishu(id: string): Promise<AmazonDailyReport> {
  return request(`/api/amazon/daily-reports/${encodeURIComponent(id)}/send-feishu`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ignoreEnabled: true })
  });
}

export async function getAmazonRecommendations(status?: string, storeId?: string): Promise<AmazonRecommendation[]> {
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (storeId) params.set("storeId", storeId);
  const query = params.size ? `?${params.toString()}` : "";
  return request(`/api/amazon/recommendations${query}`);
}

export async function applyAmazonRecommendation(id: string): Promise<AmazonAutomationAction> {
  return request(`/api/amazon/actions/${encodeURIComponent(id)}/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operator: "desktop-user" })
  });
}

export async function previewAmazonRecommendation(id: string): Promise<AmazonActionPreview> {
  return request(`/api/amazon/actions/${encodeURIComponent(id)}/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deep: true })
  });
}

export async function getAmazonRunLogs(id: string, limit = 200): Promise<WorkflowLogRecord[]> {
  return request(`/api/amazon/runs/${encodeURIComponent(id)}/logs?limit=${encodeURIComponent(String(limit))}`);
}

export async function getAmazonMonitorConfig(): Promise<AmazonMonitorConfig> {
  return request("/api/amazon/monitor-config");
}

export async function saveAmazonMonitorConfig(config: Partial<AmazonMonitorConfig>): Promise<AmazonMonitorConfig> {
  return request("/api/amazon/monitor-config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config)
  });
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || `请求失败：${response.status}`);
  }
  return response.json() as Promise<T>;
}
