import { useEffect, useMemo, useState } from "react";
import type * as React from "react";
import { BadgeCheck, Clipboard, KeyRound, Link2, Loader2, Play, RefreshCw, Save, Store, Terminal, Unplug } from "lucide-react";
import {
  applyZiniaoAuth,
  connectZiniaoSession,
  disconnectZiniaoSession,
  getZiniaoBrowserList,
  getZiniaoConfig,
  getZiniaoSession,
  getZiniaoWorkflow,
  saveZiniaoConfig,
  startZiniaoClient,
  testZiniaoService,
  updateZiniaoCore
} from "./api";
import type { PublicZiniaoConfig, ZiniaoActionResponse, ZiniaoBrowserRecord, ZiniaoConfigInput, ZiniaoSession, ZiniaoWorkflowStep } from "./types";
import { cx } from "./utils";

const defaultForm: ZiniaoConfigInput = {
  clientPath: "",
  driverPath: "",
  socketPort: 1888,
  listenHost: "127.0.0.1",
  company: "",
  username: "",
  password: "",
  requestTimeoutMs: 120000,
  passwordConfigured: false,
  passwordMasked: ""
};

const defaultSession: ZiniaoSession = {
  id: "",
  status: "idle",
  readOnlyMode: true,
  browserId: "",
  browserOauth: "",
  browserName: "",
  marketplace: "Amazon US",
  message: "尚未连接紫鸟店铺",
  connectedAt: null,
  updatedAt: new Date(0).toISOString()
};

export function ZiniaoWorkflow() {
  const [form, setForm] = useState<ZiniaoConfigInput>(defaultForm);
  const [serviceReachable, setServiceReachable] = useState(false);
  const [browserList, setBrowserList] = useState<ZiniaoBrowserRecord[]>([]);
  const [selectedStore, setSelectedStore] = useState("");
  const [lastResponse, setLastResponse] = useState<ZiniaoActionResponse | null>(null);
  const [session, setSession] = useState<ZiniaoSession>(defaultSession);
  const [readOnlyMode, setReadOnlyMode] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    Promise.all([getZiniaoConfig(), getZiniaoSession()])
      .then(([config, currentSession]) => {
        setForm({ ...config, password: "" });
        setSession(currentSession);
        setReadOnlyMode(currentSession.readOnlyMode);
      })
      .catch((err) => setMessage(err instanceof Error ? err.message : String(err)));
  }, []);

  const configured = Boolean(form.clientPath && form.company && form.username && (form.password || form.passwordConfigured));
  const steps = useMemo(() => buildSteps(configured, serviceReachable, browserList, lastResponse), [browserList, configured, lastResponse, serviceReachable]);

  const run = async (key: string, action: () => Promise<ZiniaoActionResponse | PublicZiniaoConfig | void>) => {
    setBusy(key);
    setMessage("");
    try {
      const result = await action();
      if (result && "ok" in result) {
        setLastResponse(result);
        setMessage(result.ok ? `${result.action} 执行成功` : result.msg || result.err || `${result.action} 执行失败`);
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const saveConfig = () => run("save", async () => {
    const saved = await saveZiniaoConfig(form);
    setForm({ ...saved, password: "" });
    setMessage("紫鸟配置已保存");
  });

  const refreshWorkflow = () => run("workflow", async () => {
    const state = await getZiniaoWorkflow();
    setForm({ ...state.config, password: "" });
    setBrowserList(state.browserList || []);
    setServiceReachable(state.serviceReachable);
    setLastResponse(state.lastResponse || null);
    setMessage(state.serviceReachable ? "紫鸟本机服务可访问" : "紫鸟本机服务未连通");
  });

  const testService = () => run("test", async () => {
    const result = await testZiniaoService();
    setServiceReachable(Boolean(result.ok || result.reachable));
    return result;
  });

  const loadStores = () => run("stores", async () => {
    const result = await getZiniaoBrowserList();
    const stores = (result.browserList || []).filter(isAmazonUsStore);
    setBrowserList(stores);
    if (stores[0]) {
      setSelectedStore(getStoreKey(stores[0]));
    } else if (result.ok) {
      setMessage("紫鸟已返回店铺，但未找到 siteId=1 的 Amazon US 店铺。");
    }
    return result;
  });

  const startSelectedStore = () => run("startStore", async () => {
    const store = browserList.find((item) => getStoreKey(item) === selectedStore);
    if (!store) throw new Error("请先选择一个 Amazon US 店铺。");
    const connected = await connectZiniaoSession({
      browserOauth: store.browserOauth,
      browserId: store.browserId,
      browserName: store.browserName,
      marketplace: "Amazon US",
      isHeadless: false,
      readOnlyMode
    });
    setSession(connected);
    setMessage(connected.message);
  });

  const refreshSession = async () => {
    setBusy("session-refresh");
    try {
      const current = await getZiniaoSession(true);
      setSession(current);
      setReadOnlyMode(current.readOnlyMode);
      setMessage(current.message);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const disconnectSession = async () => {
    setBusy("disconnect");
    try {
      const current = await disconnectZiniaoSession();
      setSession(current);
      setMessage(current.message);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy("");
    }
  };

  const copyLast = async () => {
    await navigator.clipboard.writeText(JSON.stringify(lastResponse || { browserList }, null, 2));
    setMessage("紫鸟结果已复制");
  };

  const sessionConnected = Boolean(session.id && !["idle", "failed"].includes(session.status));

  return (
    <section className="ziniao-workflow" id="ziniao-workflow">
      <header className="ziniao-titlebar">
        <div>
          <h2><Terminal size={16} />紫鸟 WebDriver 只读采集工作流</h2>
          <p>紫鸟负责店铺登录环境，Selenium 负责采集；只有通过规则守卫的广告竞价允许受控写回。</p>
        </div>
        <div className="ziniao-docs">
          <a href="https://open.ziniao.com/docSupport?docId=99" target="_blank">开通权限</a>
          <a href="https://open.ziniao.com/docSupport?docId=98" target="_blank">自动化指南</a>
        </div>
      </header>

      <div className="ziniao-layout">
        <form className="ziniao-config" onSubmit={(event) => event.preventDefault()}>
          <div className="amazon-form-grid two">
            <ZiniaoField label="客户端路径" value={form.clientPath} onChange={(value) => setForm((current) => ({ ...current, clientPath: value }))} placeholder="C:\\Users\\Public\\SuperBrowser\\starter.exe 或 ...\\ziniao.exe" />
            <ZiniaoField label="ChromeDriver 路径（可选）" value={form.driverPath} onChange={(value) => setForm((current) => ({ ...current, driverPath: value }))} placeholder="留空时优先使用紫鸟内核目录的 webdriver.exe" />
            <ZiniaoField label="监听地址" value={form.listenHost} onChange={(value) => setForm((current) => ({ ...current, listenHost: value }))} />
            <ZiniaoNumberField label="本机端口" value={form.socketPort} onChange={(value) => setForm((current) => ({ ...current, socketPort: value }))} />
            <ZiniaoNumberField label="超时 ms" value={form.requestTimeoutMs} onChange={(value) => setForm((current) => ({ ...current, requestTimeoutMs: value }))} />
            <ZiniaoField label="公司名" value={form.company} onChange={(value) => setForm((current) => ({ ...current, company: value }))} />
            <ZiniaoField label="用户名" value={form.username} autoComplete="username" onChange={(value) => setForm((current) => ({ ...current, username: value }))} />
            <label className="audit-field">
              <span>密码</span>
              <input
                type="password"
                autoComplete="current-password"
                value={form.password || ""}
                placeholder={form.passwordConfigured ? `保留已配置：${form.passwordMasked}` : "自动化成员账号密码"}
                onChange={(event) => setForm((current) => ({ ...current, password: event.target.value }))}
              />
            </label>
          </div>

          <div className="ziniao-actions">
            <ActionButton icon={<Save size={14} />} label="保存配置" busy={busy === "save"} onClick={saveConfig} />
            <ActionButton icon={<Play size={14} />} label="启动客户端" busy={busy === "start"} onClick={() => run("start", startZiniaoClient)} />
            <ActionButton icon={<RefreshCw size={14} />} label="测试连接" busy={busy === "test"} onClick={testService} />
            <ActionButton icon={<BadgeCheck size={14} />} label="更新内核" busy={busy === "core"} onClick={() => run("core", updateZiniaoCore)} />
            <ActionButton icon={<KeyRound size={14} />} label="申请授权" busy={busy === "auth"} onClick={() => run("auth", applyZiniaoAuth)} />
            <ActionButton icon={<Store size={14} />} label="获取店铺" busy={busy === "stores"} onClick={loadStores} />
            <ActionButton icon={<Clipboard size={14} />} label="复制结果" disabled={!lastResponse && browserList.length === 0} onClick={copyLast} />
            <ActionButton icon={<RefreshCw size={14} />} label="刷新状态" busy={busy === "workflow"} onClick={refreshWorkflow} />
          </div>
          {message && <div className={cx("ziniao-message", lastResponse?.ok === false && "danger")}>{message}</div>}
        </form>

        <div className="ziniao-steps">
          {steps.map((step) => (
            <article className={cx("ziniao-step", step.status)} key={step.key}>
              <strong>{step.label}</strong>
              <span>{step.status}</span>
              <p>{step.message}</p>
            </article>
          ))}
        </div>

        <div className="ziniao-stores">
          <div className="ziniao-store-head">
            <strong>店铺列表</strong>
            <span>{browserList.length} 个</span>
          </div>
          {browserList.length === 0 ? (
            <div className="amazon-empty">连接紫鸟服务后点击“获取店铺”。</div>
          ) : (
            <>
              <select value={selectedStore} onChange={(event) => setSelectedStore(event.target.value)}>
                {browserList.map((store) => (
                  <option key={getStoreKey(store)} value={getStoreKey(store)}>
                    {store.browserName || store.browserId || store.browserOauth} / {store.platform_name || store.siteId || "未知平台"}
                  </option>
                ))}
              </select>
              <label className="audit-field ziniao-access-mode">
                <span>会话权限</span>
                <select value={readOnlyMode ? "read" : "write"} disabled={sessionConnected} onChange={(event) => setReadOnlyMode(event.target.value === "read")}>
                  <option value="read">只读采集（默认）</option>
                  <option value="write">允许受控竞价写回</option>
                </select>
              </label>
              <button className="green ziniao-start-store" onClick={startSelectedStore} disabled={busy === "startStore" || sessionConnected}>
                {busy === "startStore" ? <Loader2 className="spin" size={14} /> : <Link2 size={14} />}
                连接 Amazon 店铺
              </button>
            </>
          )}
          <div className={cx("ziniao-session", session.status)}>
            <div><strong>{sessionStatusLabel(session.status)}</strong><span>{session.browserName || "未选择店铺"}</span></div>
            <p>{session.message}</p>
            <small>{session.readOnlyMode ? "只读采集会话" : "受控写回会话"} · {session.coreVersion ? `内核 ${session.coreVersion}` : "内核待连接"}{session.connectedAt ? ` · ${new Date(session.connectedAt).toLocaleString("zh-CN", { hour12: false })}` : ""}</small>
            <div className="ziniao-actions">
              <ActionButton icon={<RefreshCw size={14} />} label="刷新登录状态" busy={busy === "session-refresh"} onClick={refreshSession} />
              <ActionButton icon={<Unplug size={14} />} label="断开店铺" busy={busy === "disconnect"} disabled={!session.id || session.status === "idle"} onClick={disconnectSession} />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function ZiniaoField(props: { label: string; value: string; placeholder?: string; autoComplete?: string; onChange: (value: string) => void }) {
  return (
    <label className="audit-field">
      <span>{props.label}</span>
      <input value={props.value} placeholder={props.placeholder} autoComplete={props.autoComplete} onChange={(event) => props.onChange(event.target.value)} />
    </label>
  );
}

function ZiniaoNumberField(props: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="audit-field">
      <span>{props.label}</span>
      <input type="number" value={props.value} onChange={(event) => props.onChange(Number(event.target.value))} />
    </label>
  );
}

function ActionButton(props: { icon: React.ReactNode; label: string; busy?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="outline compact" onClick={props.onClick} disabled={props.disabled || props.busy}>
      {props.busy ? <Loader2 className="spin" size={14} /> : props.icon}
      {props.label}
    </button>
  );
}

function buildSteps(
  configured: boolean,
  serviceReachable: boolean,
  browserList: ZiniaoBrowserRecord[],
  lastResponse: ZiniaoActionResponse | null
): ZiniaoWorkflowStep[] {
  return [
    { key: "permission", label: "开通权限", status: "ready", message: "BOSS 主账号在紫鸟开放平台开通 WebDriver 权限，并创建专用自动化成员。" },
    { key: "config", label: "本机配置", status: configured ? "succeeded" : "blocked", message: configured ? "配置已具备启动条件。" : "需要客户端路径、端口、公司名、用户名、密码。" },
    { key: "client", label: "启动服务", status: serviceReachable ? "succeeded" : configured ? "pending" : "blocked", message: "用 --run_type=web_driver --ipc_type=http --port=端口 启动紫鸟客户端。" },
    { key: "core", label: "更新内核", status: lastResponse?.action === "updateCore" && lastResponse.ok ? "succeeded" : serviceReachable ? "pending" : "blocked", message: "调用 updateCore，非 0 状态继续等待或重试。" },
    { key: "auth", label: "设备授权", status: lastResponse?.action === "applyAuth" && lastResponse.ok ? "succeeded" : serviceReachable ? "pending" : "blocked", message: "调用 applyAuth，确认设备和账号可用。" },
    { key: "stores", label: "店铺列表", status: browserList.length > 0 ? "succeeded" : serviceReachable ? "pending" : "blocked", message: "调用 getBrowserList 获取店铺 ID。" },
    { key: "readonly", label: "只读采集", status: browserList.length > 0 ? "ready" : "blocked", message: "启动店铺后接 Selenium/CDP 读取页面或报表，禁止自动提交修改。" }
  ];
}

function getStoreKey(store: ZiniaoBrowserRecord) {
  return store.browserId || store.browserOauth || store.browserName || JSON.stringify(store);
}

function isAmazonUsStore(store: ZiniaoBrowserRecord) {
  const text = `${store.platform_name || ""} ${store.browserName || ""}`;
  if (!/amazon/i.test(text)) return false;
  const siteId = String(store.siteId ?? "").trim();
  if (siteId) return siteId === "1";
  return /amazon/i.test(text) && /\bus\b|美国|美站/i.test(text);
}

function sessionStatusLabel(status: ZiniaoSession["status"]) {
  const labels: Record<ZiniaoSession["status"], string> = {
    idle: "未连接",
    connecting: "正在连接",
    amazon_login_required: "等待人工登录",
    ready: "Amazon 已就绪",
    collecting: "正在采集",
    executing: "正在执行竞价",
    failed: "连接失败",
    closing: "正在断开"
  };
  return labels[status];
}
