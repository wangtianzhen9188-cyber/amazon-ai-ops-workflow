import { describe, expect, it } from "vitest";
import {
  buildFeishuSignature,
  buildFeishuWebhookPayload,
  defaultFeishuConfig,
  normalizeFeishuConfig,
  sendFeishuText,
  toPublicFeishuConfig
} from "../server/feishuService";

describe("feishu webhook service", () => {
  it("preserves existing secrets when empty values are submitted", () => {
    const config = normalizeFeishuConfig({
      webhookUrl: "",
      signSecret: "",
      dailyReportEnabled: true,
      sendTime: "10:30"
    }, {
      webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/old-token",
      signSecret: "old-secret",
      dailyReportEnabled: false,
      sendTime: "09:00"
    });

    expect(config.webhookUrl).toContain("old-token");
    expect(config.signSecret).toBe("old-secret");
    expect(config.dailyReportEnabled).toBe(true);
    expect(config.sendTime).toBe("10:30");
  });

  it("masks sensitive webhook and signing config for public responses", () => {
    const publicConfig = toPublicFeishuConfig({
      webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/abcdef123456",
      signSecret: "secret-value",
      dailyReportEnabled: true,
      sendTime: "09:00"
    });

    expect(publicConfig.webhookConfigured).toBe(true);
    expect(publicConfig.webhookMasked).toContain("***");
    expect(publicConfig.webhookMasked).toContain("ef123456");
    expect(publicConfig.signSecretConfigured).toBe(true);
    expect(publicConfig.signSecretMasked).not.toContain("secret-value");
  });

  it("builds signed Feishu custom bot payloads", () => {
    const payload = buildFeishuWebhookPayload("daily report", {
      ...defaultFeishuConfig,
      signSecret: "abc123"
    }, "1720000000");

    expect(payload.msg_type).toBe("text");
    expect(payload.timestamp).toBe("1720000000");
    expect(payload.sign).toBe(buildFeishuSignature("1720000000", "abc123"));
  });

  it("uses mockable fetch and handles webhook failures", async () => {
    const result = await sendFeishuText({
      ...defaultFeishuConfig,
      webhookUrl: "https://example.test/hook"
    }, "hello", (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ code: 19001, msg: "bad signature" })
    })) as unknown as typeof fetch);

    expect(result.ok).toBe(false);
    expect(result.status).toBe("send_failed");
    expect(result.message).toContain("bad signature");
  });
});
