import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { db, getZiniaoConfig } from "./db";
import { emitEvent } from "./events";
import { resolveDataPath } from "./paths";
import {
  attachAmazonBrowser,
  detachAmazonBrowser,
  getAmazonBrowserSession,
  inspectActiveAmazonLogin
} from "./amazonBrowserExecutor";
import {
  applyAuth,
  getBrowserList,
  pingZiniao,
  startStoreBrowser,
  startZiniaoClient,
  stopStoreBrowser,
  updateCoreUntilReady
} from "./ziniaoService";
import type { ZiniaoBrowserRecord, ZiniaoSession, ZiniaoSessionConnectInput, ZiniaoSessionStatus } from "./types";

db.exec(`
  CREATE TABLE IF NOT EXISTS ziniao_sessions (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    read_only_mode INTEGER NOT NULL DEFAULT 1,
    browser_id TEXT NOT NULL,
    browser_oauth TEXT NOT NULL,
    browser_name TEXT NOT NULL,
    marketplace TEXT NOT NULL,
    debugging_port INTEGER,
    core_type TEXT,
    core_version TEXT,
    browser_path TEXT,
    launcher_page TEXT,
    ip_detection_page TEXT,
    download_path TEXT,
    amazon_url TEXT,
    message TEXT NOT NULL,
    connected_at TEXT,
    updated_at TEXT NOT NULL
  );
`);

try {
  db.exec("ALTER TABLE ziniao_sessions ADD COLUMN browser_path TEXT");
} catch {
  // Existing databases already have the column.
}

try {
  db.exec("ALTER TABLE ziniao_sessions ADD COLUMN read_only_mode INTEGER NOT NULL DEFAULT 1");
} catch {
  // Existing databases already have the column.
}

try {
  db.exec("ALTER TABLE ziniao_sessions ADD COLUMN ip_detection_page TEXT");
} catch {
  // Existing databases already have the column.
}

db.prepare(`
  UPDATE ziniao_sessions SET status = 'failed', message = '本地服务已重启，需要重新连接紫鸟店铺', updated_at = ?
  WHERE status IN ('connecting', 'ready', 'collecting', 'executing', 'closing')
`).run(new Date().toISOString());

let activeSession: ZiniaoSession | null = null;

export async function connectZiniaoSession(input: ZiniaoSessionConnectInput): Promise<ZiniaoSession> {
  const requestedReadOnlyMode = input.readOnlyMode !== false;
  const config = getZiniaoConfig();
  const decision = decideZiniaoConnectRequest(activeSession, input);
  if (decision.action === "refresh") return refreshZiniaoSession();
  if (decision.action === "reject") throw new Error(decision.message);
  if (activeSession?.status === "failed") {
    await detachAmazonBrowser().catch(() => undefined);
    if (activeSession.debuggingPort) {
      await stopStoreBrowser(config, { browserId: activeSession.browserId, browserOauth: activeSession.browserOauth }).catch(() => undefined);
    }
    activeSession = null;
  }

  const sessionId = randomUUID();
  const session = makeSession(sessionId, input);
  activeSession = session;
  persistSession(session);
  logSession(session, "开始连接紫鸟本机 WebDriver 服务。", "connect");

  let browserStarted = false;
  try {
    let ping = await pingZiniao(config);
    if (!ping.reachable) {
      const started = await startZiniaoClient(config);
      if (!started.ok) throw new Error(started.msg || started.err || "紫鸟客户端启动失败");
      ping = await waitForZiniaoService(20_000);
    }
    if (!ping.reachable) throw new Error(ping.msg || ping.err || "紫鸟本机服务不可达");
    logSession(session, "紫鸟本机 HTTP 服务已连接。", "connect");

    const core = await updateCoreUntilReady(config);
    if (!core.ok) throw new Error(formatZiniaoError("updateCore", core));
    logSession(session, `紫鸟内核检查完成${core.coreVersion ? `：${core.coreVersion}` : ""}。`, "core");

    const auth = await applyAuth(config);
    if (!auth.ok) throw new Error(formatZiniaoError("applyAuth", auth));
    logSession(session, "紫鸟自动化账号授权通过。", "auth");

    const list = await getBrowserList(config);
    if (!list.ok) throw new Error(formatZiniaoError("getBrowserList", list));
    const store = selectZiniaoAmazonStore(list.browserList || [], input);
    if (!store) throw new Error("没有找到目标 Amazon US 店铺，请检查 browserId/browserOauth 和紫鸟账号权限。");

    session.browserId = store.browserId || input.browserId || "";
    session.browserOauth = store.browserOauth || input.browserOauth || "";
    session.browserName = store.browserName || input.browserName || "Amazon US";
    const downloadPath = resolveDataPath("amazon-runs", session.id, "downloads");
    fs.mkdirSync(downloadPath, { recursive: true });
    const started = await startStoreBrowser(config, {
      browserId: session.browserId,
      browserOauth: session.browserOauth,
      isHeadless: Boolean(input.isHeadless),
      privacyMode: false,
      readOnlyMode: requestedReadOnlyMode,
      forceDownloadPath: downloadPath
    });
    browserStarted = Boolean(started.ok);
    if (!started.ok || !started.debuggingPort) throw new Error(formatZiniaoError("startBrowser", started));

    session.debuggingPort = started.debuggingPort;
    session.coreType = started.coreType;
    session.coreVersion = started.coreVersion;
    session.browserPath = started.browserPath;
    session.launcherPage = started.launcherPage;
    session.ipDetectionPage = started.ipDetectionPage;
    session.downloadPath = started.downloadPath || downloadPath;
    session.connectedAt = new Date().toISOString();
    session.message = "紫鸟店铺已启动，正在连接 Selenium。";
    touch(session);
    logSession(session, `店铺已启动，调试端口 127.0.0.1:${started.debuggingPort}。`, "browser");

    const login = await attachAmazonBrowser({ session, driverPath: config.driverPath });
    logSession(session, login.ipDetectionReason, "ip-check");
    session.amazonUrl = login.url;
    session.status = login.authenticated ? "ready" : "amazon_login_required";
    session.message = login.reason;
    touch(session);
    logSession(session, login.reason, "amazon", login.authenticated ? "info" : "warning");
    return session;
  } catch (error) {
    if (browserStarted) {
      await detachAmazonBrowser().catch(() => undefined);
      await stopStoreBrowser(config, { browserId: session.browserId, browserOauth: session.browserOauth }).catch(() => undefined);
    }
    session.status = "failed";
    session.message = error instanceof Error ? error.message : String(error);
    touch(session);
    logSession(session, session.message, "connect", "error");
    throw error;
  }
}

export function getZiniaoSession(): ZiniaoSession {
  if (activeSession) return activeSession;
  const runtimeSession = getAmazonBrowserSession();
  if (runtimeSession) return runtimeSession;
  const row = db.prepare("SELECT * FROM ziniao_sessions ORDER BY updated_at DESC LIMIT 1").get() as Record<string, unknown> | undefined;
  return row ? mapSession(row) : makeSession("", {});
}

export async function refreshZiniaoSession() {
  const session = getZiniaoSession();
  if (!activeSession || !session.id) return session;
  const login = await inspectActiveAmazonLogin();
  session.amazonUrl = login.url;
  session.status = login.sessionAlive === false ? "failed" : login.authenticated ? "ready" : "amazon_login_required";
  session.message = login.reason;
  touch(session);
  return session;
}

export function decideZiniaoConnectRequest(active: ZiniaoSession | null, input: ZiniaoSessionConnectInput) {
  if (!active || active.status === "idle" || active.status === "failed") {
    return { action: "start" as const, message: "" };
  }
  if (["connecting", "collecting", "executing", "closing"].includes(active.status)) {
    return {
      action: "reject" as const,
      message: `紫鸟会话正在${active.status === "connecting" ? "连接" : active.status === "collecting" ? "采集" : active.status === "executing" ? "执行写回" : "关闭"}，请等待当前操作结束。`
    };
  }

  const requestedReadOnlyMode = input.readOnlyMode !== false;
  const sameStore = (!input.browserId || input.browserId === active.browserId)
    && (!input.browserOauth || input.browserOauth === active.browserOauth);
  if (sameStore && active.readOnlyMode === requestedReadOnlyMode) {
    return { action: "refresh" as const, message: "" };
  }
  if (sameStore) {
    return { action: "reject" as const, message: "当前店铺会话权限与请求不一致，请先断开店铺，再按新的只读/受控写回权限重新连接。" };
  }
  return { action: "reject" as const, message: "已有紫鸟店铺会话，请先断开后再切换店铺。" };
}

export async function disconnectZiniaoSession() {
  const session = getZiniaoSession();
  if (!session.id) return session;
  session.status = "closing";
  session.message = "正在关闭 Selenium 和紫鸟店铺窗口。";
  touch(session);
  logSession(session, session.message, "disconnect");
  await detachAmazonBrowser();
  const config = getZiniaoConfig();
  const stopped = await stopStoreBrowser(config, { browserId: session.browserId, browserOauth: session.browserOauth });
  session.status = "idle";
  session.message = stopped.ok ? "紫鸟店铺会话已断开。" : `Selenium 已断开；紫鸟 stopBrowser 返回：${stopped.msg || stopped.err || stopped.statusCode}`;
  touch(session);
  logSession(session, session.message, "disconnect", stopped.ok ? "info" : "warning");
  activeSession = null;
  return session;
}

export function setZiniaoSessionStatus(status: ZiniaoSessionStatus, message: string) {
  if (!activeSession) return null;
  activeSession.status = status;
  activeSession.message = message;
  touch(activeSession);
  logSession(activeSession, message, status);
  return activeSession;
}

export function requireReadyZiniaoSession() {
  if (!activeSession || activeSession.status !== "ready") {
    const status = activeSession?.status || "idle";
    throw new Error(`紫鸟 Amazon 会话当前为 ${status}，只有 ready 状态可以开始新的采集或写回操作。`);
  }
  return activeSession;
}

export function requireWritableZiniaoSession() {
  const session = requireReadyZiniaoSession();
  if (session.readOnlyMode) {
    throw new Error("当前紫鸟会话为只读采集模式，已阻止 Amazon 写回；请断开后选择受控写回权限重新连接。");
  }
  return session;
}

function makeSession(id: string, input: Partial<ZiniaoSessionConnectInput>): ZiniaoSession {
  return {
    id,
    status: id ? "connecting" : "idle",
    readOnlyMode: input.readOnlyMode !== false,
    browserId: input.browserId || "",
    browserOauth: input.browserOauth || "",
    browserName: input.browserName || "",
    marketplace: input.marketplace || "Amazon US",
    message: id ? "等待连接" : "尚未连接紫鸟店铺",
    connectedAt: null,
    updatedAt: new Date().toISOString()
  };
}

export function selectZiniaoAmazonStore(stores: ZiniaoBrowserRecord[], input: ZiniaoSessionConnectInput) {
  const marketplace = input.marketplace || "Amazon US";
  const eligible = stores.filter((item) => isAmazonStoreForMarketplace(item, marketplace));
  if (input.browserId) return eligible.find((item) => item.browserId === input.browserId);
  if (input.browserOauth) return eligible.find((item) => item.browserOauth === input.browserOauth);
  return eligible[0];
}

function isAmazonStoreForMarketplace(store: ZiniaoBrowserRecord, marketplace: string) {
  const platformText = `${store.platform_name || ""} ${store.browserName || ""}`;
  if (!/amazon/i.test(platformText)) return false;
  if (!/^amazon us$|^us$|美国|美站/i.test(String(marketplace || "Amazon US").trim())) return false;
  const siteId = String(store.siteId ?? "").trim();
  if (siteId) return siteId === "1";
  return /\bus\b|美国|美站/i.test(platformText);
}

async function waitForZiniaoService(timeoutMs: number) {
  const startedAt = Date.now();
  let last = await pingZiniao(getZiniaoConfig());
  while (!last.reachable && Date.now() - startedAt < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 750));
    last = await pingZiniao(getZiniaoConfig());
  }
  return last;
}

function formatZiniaoError(action: string, result: { statusCode?: string | number; msg?: string; err?: string }) {
  return `${action} 失败（${result.statusCode ?? "无状态码"}）：${result.err || result.msg || "未知错误"}`;
}

function touch(session: ZiniaoSession) {
  session.updatedAt = new Date().toISOString();
  activeSession = session;
  persistSession(session);
}

function persistSession(session: ZiniaoSession) {
  if (!session.id) return;
  db.prepare(`
    INSERT INTO ziniao_sessions (
      id, status, read_only_mode, browser_id, browser_oauth, browser_name, marketplace, debugging_port, core_type,
      core_version, browser_path, launcher_page, ip_detection_page, download_path, amazon_url, message, connected_at, updated_at
    ) VALUES (
      @id, @status, @readOnlyMode, @browserId, @browserOauth, @browserName, @marketplace, @debuggingPort, @coreType,
      @coreVersion, @browserPath, @launcherPage, @ipDetectionPage, @downloadPath, @amazonUrl, @message, @connectedAt, @updatedAt
    ) ON CONFLICT(id) DO UPDATE SET
      status = excluded.status, read_only_mode = excluded.read_only_mode, browser_id = excluded.browser_id, browser_oauth = excluded.browser_oauth,
      browser_name = excluded.browser_name, marketplace = excluded.marketplace, debugging_port = excluded.debugging_port,
      core_type = excluded.core_type, core_version = excluded.core_version, browser_path = excluded.browser_path,
      launcher_page = excluded.launcher_page, ip_detection_page = excluded.ip_detection_page,
      download_path = excluded.download_path, amazon_url = excluded.amazon_url, message = excluded.message,
      connected_at = excluded.connected_at, updated_at = excluded.updated_at
  `).run({
    ...session,
    readOnlyMode: session.readOnlyMode ? 1 : 0,
    debuggingPort: session.debuggingPort ?? null,
    coreType: session.coreType || null,
    coreVersion: session.coreVersion || null,
    browserPath: session.browserPath || null,
    launcherPage: session.launcherPage || null,
    ipDetectionPage: session.ipDetectionPage || null,
    downloadPath: session.downloadPath || null,
    amazonUrl: session.amazonUrl || null,
    connectedAt: session.connectedAt || null
  });
}

function mapSession(row: Record<string, unknown>): ZiniaoSession {
  return {
    id: String(row.id || ""),
    status: String(row.status || "idle") as ZiniaoSessionStatus,
    readOnlyMode: Number(row.read_only_mode ?? 1) !== 0,
    browserId: String(row.browser_id || ""),
    browserOauth: String(row.browser_oauth || ""),
    browserName: String(row.browser_name || ""),
    marketplace: String(row.marketplace || "Amazon US"),
    debuggingPort: row.debugging_port == null ? undefined : Number(row.debugging_port),
    coreType: row.core_type == null ? undefined : String(row.core_type),
    coreVersion: row.core_version == null ? undefined : String(row.core_version),
    browserPath: row.browser_path == null ? undefined : String(row.browser_path),
    launcherPage: row.launcher_page == null ? undefined : String(row.launcher_page),
    ipDetectionPage: row.ip_detection_page == null ? undefined : String(row.ip_detection_page),
    downloadPath: row.download_path == null ? undefined : String(row.download_path),
    amazonUrl: row.amazon_url == null ? undefined : String(row.amazon_url),
    message: String(row.message || ""),
    connectedAt: row.connected_at == null ? null : String(row.connected_at),
    updatedAt: String(row.updated_at || new Date().toISOString())
  };
}

function logSession(session: ZiniaoSession, message: string, phase: string, level: "info" | "warning" | "error" = "info") {
  emitEvent({ type: "log", message, runId: session.id || "system", phase: `ziniao:${phase}`, level });
}
