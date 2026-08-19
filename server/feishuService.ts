import { createHmac } from "node:crypto";
import type { FeishuConfig, FeishuConfigInput, FeishuSendResult, PublicFeishuConfig } from "./types";

export const defaultFeishuConfig: FeishuConfig = {
  webhookUrl: "",
  signSecret: "",
  dailyReportEnabled: false,
  sendTime: "09:00"
};

export function normalizeFeishuConfig(input: FeishuConfigInput = {}, fallback: FeishuConfig = defaultFeishuConfig): FeishuConfig {
  const webhookUrl = typeof input.webhookUrl === "string" && input.webhookUrl.trim()
    ? input.webhookUrl.trim()
    : fallback.webhookUrl;
  const signSecret = typeof input.signSecret === "string" && input.signSecret.trim()
    ? input.signSecret.trim()
    : fallback.signSecret;
  return {
    webhookUrl,
    signSecret,
    dailyReportEnabled: typeof input.dailyReportEnabled === "boolean" ? input.dailyReportEnabled : fallback.dailyReportEnabled,
    sendTime: /^\d{2}:\d{2}$/.test(String(input.sendTime || "")) ? String(input.sendTime) : fallback.sendTime
  };
}

export function toPublicFeishuConfig(config: FeishuConfig): PublicFeishuConfig {
  return {
    webhookConfigured: Boolean(config.webhookUrl),
    webhookMasked: maskWebhook(config.webhookUrl),
    signSecretConfigured: Boolean(config.signSecret),
    signSecretMasked: maskSecret(config.signSecret),
    dailyReportEnabled: config.dailyReportEnabled,
    sendTime: config.sendTime
  };
}

export function buildFeishuSignature(timestamp: string, secret: string) {
  return createHmac("sha256", `${timestamp}\n${secret}`).update("").digest("base64");
}

export function buildFeishuWebhookPayload(text: string, config: FeishuConfig, timestamp = String(Math.floor(Date.now() / 1000))) {
  const payload: Record<string, unknown> = {
    msg_type: "text",
    content: { text }
  };
  if (config.signSecret) {
    payload.timestamp = timestamp;
    payload.sign = buildFeishuSignature(timestamp, config.signSecret);
  }
  return payload;
}

export async function sendFeishuText(
  config: FeishuConfig,
  text: string,
  fetchImpl: typeof fetch = fetch
): Promise<FeishuSendResult> {
  if (!config.webhookUrl) {
    return {
      ok: false,
      status: "not_configured",
      message: "未配置飞书 Webhook。"
    };
  }

  try {
    const response = await fetchImpl(config.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildFeishuWebhookPayload(text, config))
    });
    const data = await response.json().catch(() => ({}));
    const code = readFeishuCode(data);
    const ok = response.ok && (code === undefined || code === 0);
    return {
      ok,
      status: ok ? "sent" : "send_failed",
      message: ok ? "飞书消息已发送。" : readFeishuMessage(data, response.status),
      response: data,
      sentAt: ok ? new Date().toISOString() : null
    };
  } catch (error) {
    return {
      ok: false,
      status: "send_failed",
      message: error instanceof Error ? error.message : String(error)
    };
  }
}

function maskWebhook(value: string) {
  if (!value) return "";
  const tail = value.slice(-8);
  return `已配置 ***${tail}`;
}

function maskSecret(value: string) {
  if (!value) return "";
  return value.length <= 6 ? "***" : `${value.slice(0, 2)}***${value.slice(-2)}`;
}

function readFeishuCode(data: unknown) {
  if (!data || typeof data !== "object") return undefined;
  const record = data as Record<string, unknown>;
  const value = record.code ?? record.StatusCode ?? record.statusCode;
  return typeof value === "number" ? value : undefined;
}

function readFeishuMessage(data: unknown, status: number) {
  if (!data || typeof data !== "object") return `飞书 Webhook 返回 HTTP ${status}`;
  const record = data as Record<string, unknown>;
  const detail = String(record.msg || record.message || record.StatusMessage || "未知错误");
  return `飞书 Webhook 返回 HTTP ${status}: ${detail}`;
}
