import { spawn } from "node:child_process";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import type {
  PublicZiniaoConfig,
  ZiniaoActionName,
  ZiniaoActionResponse,
  ZiniaoBrowserRecord,
  ZiniaoConfig,
  ZiniaoWorkflowState,
  ZiniaoWorkflowStep
} from "./types";
import { isZiniaoConfigured, toPublicZiniaoConfig } from "./ziniaoConfig";

const docs = {
  permission: "https://open.ziniao.com/docSupport?docId=99",
  automation: "https://open.ziniao.com/docSupport?docId=98"
};

export function buildZiniaoWorkflowState(
  config: ZiniaoConfig,
  serviceReachable: boolean,
  browserList: ZiniaoBrowserRecord[] = [],
  lastResponse?: ZiniaoActionResponse
): ZiniaoWorkflowState {
  const configured = isZiniaoConfigured(config);
  return {
    configured,
    serviceReachable,
    config: toPublicZiniaoConfig(config),
    browserList,
    lastResponse,
    steps: buildSteps(configured, serviceReachable, browserList, lastResponse)
  };
}

export async function startZiniaoClient(config: ZiniaoConfig): Promise<ZiniaoActionResponse> {
  if (!config.clientPath) {
    return failure("startClient", "clientPath is required");
  }
  if (!fs.existsSync(config.clientPath)) {
    return failure("startClient", `Ziniao client not found: ${config.clientPath}`);
  }

  const args = buildClientArgs(config);
  const child = spawn(config.clientPath, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true
  });
  child.unref();

  return {
    ok: true,
    action: "startClient",
    requestId: randomUUID(),
    msg: `Ziniao client started on ${config.listenHost}:${config.socketPort}`
  };
}

export async function pingZiniao(config: ZiniaoConfig): Promise<ZiniaoActionResponse> {
  const endpoint = await probeZiniaoEndpoint(config, 1500);
  if (!endpoint.reachable) {
    return failure("ping", endpoint.message);
  }
  if (!config.company || !config.username || !config.password) {
    return {
      ...failure("ping", "Ziniao local service is reachable, but company and automation member credentials are incomplete"),
      reachable: true,
      msg: "Ziniao local service is reachable; complete company and automation member credentials before authorization"
    };
  }
  const result = await callZiniao(config, "getRunningInfo", {}, 3500);
  return {
    ...result,
    action: "ping",
    ok: result.ok,
    reachable: result.reachable,
    msg: result.ok
      ? "Ziniao local service is reachable"
      : result.reachable
        ? `Ziniao local service responded but action failed: ${result.err || result.msg || result.statusCode}`
        : result.err || result.msg
  };
}

export function probeZiniaoEndpoint(config: ZiniaoConfig, timeoutMs = 1500): Promise<{ reachable: boolean; message: string }> {
  const host = config.listenHost || "127.0.0.1";
  const port = config.socketPort;
  return new Promise((resolve) => {
    let settled = false;
    const socket = createConnection({ host, port });
    const finish = (reachable: boolean, message: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ reachable, message });
    };
    socket.setTimeout(Math.max(250, timeoutMs));
    socket.once("connect", () => finish(true, `Ziniao local endpoint ${host}:${port} is reachable`));
    socket.once("timeout", () => finish(false, `Ziniao local endpoint ${host}:${port} timed out`));
    socket.once("error", (error) => finish(false, `Ziniao local endpoint ${host}:${port} is unreachable: ${error.message}`));
  });
}

export async function updateCore(config: ZiniaoConfig) {
  return callZiniao(config, "updateCore");
}

export async function updateCoreUntilReady(
  config: ZiniaoConfig,
  options: { timeoutMs?: number; intervalMs?: number } = {}
) {
  const timeoutMs = Math.max(120_000, options.timeoutMs || 10 * 60_000);
  const intervalMs = Math.max(250, options.intervalMs || 2_000);
  const deadline = Date.now() + timeoutMs;
  let result = await updateCore(config);

  while (!result.ok) {
    const status = result.statusCode == null ? "" : String(result.statusCode);
    if (!status || status === "-10003") return result;
    if (Date.now() >= deadline) {
      return {
        ...result,
        ok: false,
        err: `updateCore 在 ${Math.round(timeoutMs / 1000)} 秒内未完成：${result.err || result.msg || status}`
      };
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    result = await updateCore(config);
  }
  return result;
}

export async function applyAuth(config: ZiniaoConfig) {
  return callZiniao(config, "applyAuth");
}

export async function getBrowserList(config: ZiniaoConfig) {
  return callZiniao(config, "getBrowserList");
}

export async function startStoreBrowser(config: ZiniaoConfig, payload: {
  browserOauth?: string;
  browserId?: string;
  isHeadless?: boolean;
  privacyMode?: boolean;
  readOnlyMode?: boolean;
  forceDownloadPath?: string;
}) {
  return callZiniao(config, "startBrowser", buildStartBrowserPayload(payload));
}

export function buildStartBrowserPayload(payload: {
  browserOauth?: string;
  browserId?: string;
  isHeadless?: boolean;
  privacyMode?: boolean;
  readOnlyMode?: boolean;
  forceDownloadPath?: string;
}) {
  const target = payload.browserId
    ? { browserId: payload.browserId }
    : { browserOauth: payload.browserOauth || "" };
  return {
    ...target,
    isHeadless: Boolean(payload.isHeadless),
    isWaitPluginUpdate: 0,
    isWebDriverReadOnlyMode: payload.readOnlyMode === false ? 0 : 1,
    privacyMode: Boolean(payload.privacyMode),
    runMode: "1",
    cookieTypeLoad: 0,
    cookieTypeSave: 0,
    notPromptForDownload: 1,
    isLoadUserPlugin: false,
    pluginIdType: 1,
    windowRatio: 100,
    forceDownloadPath: payload.forceDownloadPath || undefined
  };
}

export async function stopStoreBrowser(config: ZiniaoConfig, payload: { browserOauth?: string; browserId?: string }) {
  return callZiniao(config, "stopBrowser", {
    browserOauth: payload.browserOauth || "",
    browserId: payload.browserId || "",
    duplicate: 0
  });
}

export async function callZiniao(
  config: ZiniaoConfig,
  action: ZiniaoActionName,
  extra: Record<string, unknown> = {},
  timeoutMs = config.requestTimeoutMs
): Promise<ZiniaoActionResponse> {
  if (!config.company || !config.username || !config.password) {
    return failure(action, "Ziniao company, username and password are required");
  }

  const requestId = randomUUID();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  try {
    const response = await fetch(buildLocalUrl(config), {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        company: config.company,
        username: config.username,
        password: config.password,
        action,
        requestId,
        ...extra
      }),
      signal: controller.signal
    });
    const text = await response.text();
    const raw = parseMaybeJson(text);
    return normalizeZiniaoResponse(action, requestId, raw, response.ok);
  } catch (error) {
    return failure(action, error instanceof Error ? error.message : String(error), requestId);
  } finally {
    clearTimeout(timer);
  }
}

export function buildClientArgs(config: ZiniaoConfig) {
  return [
    "--run_type=web_driver",
    "--ipc_type=http",
    `--port=${config.socketPort}`
  ];
}

export function buildLocalUrl(config: ZiniaoConfig) {
  const host = config.listenHost || "127.0.0.1";
  return `http://${host.includes(":") ? `[${host}]` : host}:${config.socketPort}`;
}

function normalizeZiniaoResponse(
  action: ZiniaoActionName,
  requestId: string,
  raw: unknown,
  httpOk: boolean
): ZiniaoActionResponse {
  const data = isRecord(raw) ? raw : {};
  const extracted = extractPayload(raw);
  const payload = isRecord(extracted) ? extracted : {};
  const statusCode = firstDefined(data.statusCode, payload.statusCode, data.code, payload.code, data.status, payload.status) as number | string | undefined;
  const successValue = firstDefined(data.success, payload.success, data.ok, payload.ok);
  const errValue = firstDefined(data.err, payload.err, data.error, payload.error);
  const debuggingPort = toOptionalNumber(firstDefined(payload.debuggingPort, payload.debugging_port, payload.debugPort, payload.port, data.debuggingPort, data.debugging_port, data.debugPort, data.port));
  const coreVersion = toOptionalString(firstDefined(payload.core_version, payload.coreVersion, data.core_version, data.coreVersion));
  const coreType = toOptionalString(firstDefined(payload.core_type, payload.coreType, data.core_type, data.coreType));
  const browserPath = toOptionalString(firstDefined(payload.browserPath, payload.browser_path, data.browserPath, data.browser_path));
  const browserOauth = toOptionalString(firstDefined(payload.browserOauth, payload.browser_oauth, data.browserOauth, data.browser_oauth));
  const browserId = toOptionalString(firstDefined(payload.browserId, payload.browser_id, data.browserId, data.browser_id));
  const launcherPage = toOptionalString(firstDefined(payload.launcherPage, payload.launcher_page, data.launcherPage, data.launcher_page));
  const downloadPath = toOptionalString(firstDefined(payload.downloadPath, payload.download_path, data.downloadPath, data.download_path));
  const ipDetectionPage = toOptionalString(firstDefined(payload.ipDetectionPage, payload.ip_detection_page, data.ipDetectionPage, data.ip_detection_page));
  const browserList = normalizeBrowserList(firstDefined(
    payload.browserList,
    payload.browser_list,
    payload.list,
    data.browserList,
    data.browser_list,
    data.list,
    data.data,
    data.result,
    data.res,
    data.payload,
    raw
  ));
  const hasSuccessPayload = Boolean(debuggingPort || coreVersion || coreType || browserPath || browserOauth || browserId || launcherPage || downloadPath || ipDetectionPage || browserList);
  const ok = httpOk && isSuccessfulStatus(statusCode, successValue, errValue, hasSuccessPayload);
  return {
    ok,
    action,
    reachable: httpOk,
    requestId: String(firstDefined(data.requestId, payload.requestId, requestId)),
    statusCode,
    err: errValue ? String(errValue) : undefined,
    msg: firstDefined(data.msg, payload.msg, data.message, payload.message) ? String(firstDefined(data.msg, payload.msg, data.message, payload.message)) : undefined,
    debuggingPort,
    coreVersion,
    coreType,
    browserPath,
    browserOauth,
    browserId,
    launcherPage,
    downloadPath,
    ipDetectionPage,
    browserList,
    raw
  };
}

function buildSteps(
  configured: boolean,
  serviceReachable: boolean,
  browserList: ZiniaoBrowserRecord[],
  lastResponse?: ZiniaoActionResponse
): ZiniaoWorkflowStep[] {
  return [
    {
      key: "permission",
      label: "开通 WebDriver 权限",
      status: "ready",
      message: `由 BOSS 主账号按紫鸟文档开通权限：${docs.permission}`
    },
    {
      key: "config",
      label: "配置自动化账号",
      status: configured ? "succeeded" : "blocked",
      message: configured ? "已保存客户端路径、端口、公司名、用户名和本机密码。" : "请先填写紫鸟客户端路径、公司名、用户名和密码。"
    },
    {
      key: "client",
      label: "启动本机紫鸟服务",
      status: serviceReachable ? "succeeded" : configured ? "pending" : "blocked",
      message: serviceReachable ? "本机 HTTP 服务已可访问。" : "点击启动客户端，或手动用 WebDriver 参数启动紫鸟浏览器。"
    },
    {
      key: "core",
      label: "检测/更新浏览器内核",
      status: lastResponse?.action === "updateCore" && lastResponse.ok ? "succeeded" : serviceReachable ? "pending" : "blocked",
      message: "先调用 updateCore；非 0 状态表示仍在下载或需要继续轮询。"
    },
    {
      key: "auth",
      label: "申请设备授权",
      status: lastResponse?.action === "applyAuth" && lastResponse.ok ? "succeeded" : serviceReachable ? "pending" : "blocked",
      message: "调用 applyAuth，确保该设备允许使用自动化账号。"
    },
    {
      key: "stores",
      label: "获取店铺列表",
      status: browserList.length > 0 ? "succeeded" : serviceReachable ? "pending" : "blocked",
      message: browserList.length > 0 ? `已获取 ${browserList.length} 个店铺。` : "调用 getBrowserList 获取 browserOauth/browserId。"
    },
    {
      key: "readonly",
      label: "只读导入体检资料",
      status: browserList.length > 0 ? "ready" : "blocked",
      message: "第一版只读取店铺/页面/报表资料，不自动修改 Listing、价格、广告或订单。"
    }
  ];
}

function parseMaybeJson(text: string) {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { msg: text };
  }
}

function extractPayload(raw: unknown): unknown {
  if (!isRecord(raw)) {
    return raw;
  }
  const candidates = [
    raw.data,
    raw.result,
    raw.res,
    raw.payload
  ];
  for (const candidate of candidates) {
    if (candidate && typeof candidate === "object") {
      return candidate;
    }
  }
  return raw;
}

function firstDefined(...values: unknown[]) {
  return values.find((value) => value !== undefined && value !== null && value !== "");
}

function toOptionalString(value: unknown) {
  return value === undefined || value === null || value === "" ? undefined : String(value);
}

function normalizeBrowserList(value: unknown): ZiniaoBrowserRecord[] | undefined {
  if (Array.isArray(value)) {
    return value as ZiniaoBrowserRecord[];
  }
  if (value && typeof value === "object") {
    const data = value as Record<string, unknown>;
    for (const key of ["records", "rows", "items", "list"]) {
      if (Array.isArray(data[key])) {
        return data[key] as ZiniaoBrowserRecord[];
      }
    }
  }
  return undefined;
}

function toOptionalNumber(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isSuccessfulStatus(statusCode: unknown, successValue: unknown, errValue: unknown, hasSuccessPayload: boolean) {
  if (errValue) {
    return false;
  }
  if (successValue !== undefined && successValue !== null && successValue !== "") {
    return successValue === true || String(successValue).toLowerCase() === "true" || successValue === 1 || successValue === "1";
  }
  if (statusCode !== undefined && statusCode !== null && statusCode !== "") {
    const text = String(statusCode).toLowerCase();
    return text === "0" || text === "success" || text === "ok";
  }
  return hasSuccessPayload;
}

function failure(action: ZiniaoActionResponse["action"], message: string, requestId = randomUUID()): ZiniaoActionResponse {
  return {
    ok: false,
    action,
    requestId,
    reachable: false,
    err: message,
    msg: message
  };
}
