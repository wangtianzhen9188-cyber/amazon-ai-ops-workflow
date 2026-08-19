import { useEffect, useMemo, useState } from "react";
import { Activity, ChevronDown, ChevronUp, PauseCircle, PlayCircle } from "lucide-react";
import { getRecentEvents, getWorkflowControl, saveWorkflowControl } from "./api";
import type { LogEvent, WorkflowControl } from "./types";

const maxLogs = 60;

export function RuntimeControl() {
  const [control, setControl] = useState<WorkflowControl | null>(null);
  const [logs, setLogs] = useState<LogEvent[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    Promise.all([getWorkflowControl(), getRecentEvents(maxLogs)])
      .then(([nextControl, recent]) => {
        if (cancelled) return;
        setControl(nextControl);
        setLogs((current) => mergeLogs(current, recent));
      })
      .catch((err) => {
        if (!cancelled) setError(readError(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const source = new EventSource("/api/events");
    source.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data) as LogEvent;
        setLogs((current) => mergeLogs(current, [payload]));
        setError("");
      } catch {
        setError("日志解析失败");
      }
    };
    source.onerror = () => {
      setError("日志连接中断，正在等待自动重连");
    };
    return () => source.close();
  }, []);

  const enabled = control?.enabled ?? true;
  const latestLogs = useMemo(() => logs.slice(-3).reverse(), [logs]);
  const panelLogs = useMemo(() => logs.slice(-24).reverse(), [logs]);

  async function toggleControl() {
    const nextEnabled = !enabled;
    setBusy(true);
    setError("");
    try {
      const saved = await saveWorkflowControl(nextEnabled);
      setControl(saved);
    } catch (err) {
      setError(readError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`desktop-runtime-control ${enabled ? "enabled" : "paused"}`} aria-label="工作流总控">
      <button className={`runtime-toggle ${enabled ? "on" : "off"}`} type="button" onClick={toggleControl} disabled={busy}>
        {enabled ? <PlayCircle size={18} /> : <PauseCircle size={18} />}
        <span>总控</span>
        <strong>{enabled ? "运行中" : "已关闭"}</strong>
      </button>

      <div className="runtime-feed">
        <div className="runtime-feed-head">
          <span><Activity size={14} />运行日志</span>
          <button className="runtime-expand-button" type="button" onClick={() => setExpanded((value) => !value)}>
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            {expanded ? "收起" : "展开"}
          </button>
        </div>

        {!expanded ? (
          <div className="runtime-log-strip">
            {latestLogs.length > 0 ? latestLogs.map((item) => (
              <p className={`runtime-log-line ${item.type}`} key={logKey(item)}>
                <time>{formatTime(item.at)}</time>
                <span>{item.message}</span>
              </p>
            )) : (
              <p className="runtime-log-line muted">
                <time>--:--</time>
                <span>等待工作流事件</span>
              </p>
            )}
          </div>
        ) : null}

        {error ? <p className="runtime-error">{error}</p> : null}

        {expanded ? (
          <div className="runtime-log-panel">
            {panelLogs.length > 0 ? panelLogs.map((item) => (
              <p className={`runtime-log-line ${item.type}`} key={logKey(item)}>
                <time>{formatTime(item.at)}</time>
                <span>{item.message}</span>
              </p>
            )) : <p className="runtime-log-line muted"><time>--:--</time><span>暂无日志</span></p>}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function mergeLogs(current: LogEvent[], incoming: LogEvent[]) {
  const byKey = new Map<string, LogEvent>();
  for (const item of current) byKey.set(logKey(item), item);
  for (const item of incoming) byKey.set(logKey(item), item);
  return Array.from(byKey.values())
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime())
    .slice(-maxLogs);
}

function logKey(item: LogEvent) {
  return `${item.at}-${item.type}-${item.message}`;
}

function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "--:--";
  return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

function readError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
