// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  attachAmazonBrowser: vi.fn(),
  detachAmazonBrowser: vi.fn(),
  inspectActiveAmazonLogin: vi.fn(),
  pingZiniao: vi.fn(),
  startZiniaoClient: vi.fn(),
  updateCoreUntilReady: vi.fn(),
  applyAuth: vi.fn(),
  getBrowserList: vi.fn(),
  startStoreBrowser: vi.fn(),
  stopStoreBrowser: vi.fn()
}));

vi.mock("../server/amazonBrowserExecutor", () => ({
  attachAmazonBrowser: mocks.attachAmazonBrowser,
  detachAmazonBrowser: mocks.detachAmazonBrowser,
  getAmazonBrowserSession: vi.fn(() => null),
  inspectActiveAmazonLogin: mocks.inspectActiveAmazonLogin
}));

vi.mock("../server/ziniaoService", () => ({
  applyAuth: mocks.applyAuth,
  getBrowserList: mocks.getBrowserList,
  pingZiniao: mocks.pingZiniao,
  startStoreBrowser: mocks.startStoreBrowser,
  startZiniaoClient: mocks.startZiniaoClient,
  stopStoreBrowser: mocks.stopStoreBrowser,
  updateCoreUntilReady: mocks.updateCoreUntilReady
}));

import {
  connectZiniaoSession,
  disconnectZiniaoSession,
  requireReadyZiniaoSession,
  requireWritableZiniaoSession,
  setZiniaoSessionStatus
} from "../server/ziniaoSession";

describe("Purplebird session lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pingZiniao.mockResolvedValue({ ok: true, reachable: true });
    mocks.updateCoreUntilReady.mockResolvedValue({ ok: true, coreVersion: "120.0.0.0" });
    mocks.applyAuth.mockResolvedValue({ ok: true });
    mocks.getBrowserList.mockResolvedValue({
      ok: true,
      browserList: [{ browserId: "us-store", browserOauth: "oauth-us", browserName: "Amazon US", platform_name: "Amazon", siteId: 1 }]
    });
    mocks.stopStoreBrowser.mockResolvedValue({ ok: true });
    mocks.detachAmazonBrowser.mockResolvedValue(undefined);
  });

  it("stops a Purplebird window when startBrowser succeeds without a debugging port", async () => {
    mocks.startStoreBrowser.mockResolvedValue({ ok: true, statusCode: 0, msg: "started without debuggingPort" });

    await expect(connectZiniaoSession({ browserId: "us-store", readOnlyMode: true })).rejects.toThrow("startBrowser 失败");

    expect(mocks.attachAmazonBrowser).not.toHaveBeenCalled();
    expect(mocks.detachAmazonBrowser).toHaveBeenCalledOnce();
    expect(mocks.stopStoreBrowser).toHaveBeenCalledWith(expect.anything(), {
      browserId: "us-store",
      browserOauth: "oauth-us"
    });
  });

  it("starts new collection and write operations only from the ready state", async () => {
    mocks.startStoreBrowser.mockResolvedValue({
      ok: true,
      debuggingPort: 9333,
      coreType: "chrome",
      coreVersion: "120.0.0.0",
      ipDetectionPage: "https://example.test/ip-check"
    });
    mocks.attachAmazonBrowser.mockResolvedValue({
      authenticated: true,
      sessionAlive: true,
      url: "https://sellercentral.amazon.com/home",
      reason: "Amazon 登录已就绪。",
      ipDetectionReason: "IP 检测通过。"
    });

    const connected = await connectZiniaoSession({ browserId: "us-store", readOnlyMode: false });
    expect(connected.status).toBe("ready");
    expect(requireReadyZiniaoSession().id).toBe(connected.id);
    expect(requireWritableZiniaoSession().id).toBe(connected.id);

    setZiniaoSessionStatus("collecting", "collecting");
    expect(() => requireReadyZiniaoSession()).toThrow("只有 ready 状态");
    expect(() => requireWritableZiniaoSession()).toThrow("只有 ready 状态");

    setZiniaoSessionStatus("executing", "executing");
    expect(() => requireReadyZiniaoSession()).toThrow("只有 ready 状态");

    setZiniaoSessionStatus("ready", "ready");
    await disconnectZiniaoSession();
  });

  it("rejects an explicitly selected non-US store before startBrowser", async () => {
    mocks.getBrowserList.mockResolvedValue({
      ok: true,
      browserList: [{ browserId: "uk-store", browserOauth: "oauth-uk", browserName: "Amazon UK", platform_name: "Amazon", siteId: 3 }]
    });

    await expect(connectZiniaoSession({
      browserId: "uk-store",
      marketplace: "Amazon US",
      readOnlyMode: true
    })).rejects.toThrow("没有找到目标 Amazon US 店铺");

    expect(mocks.startStoreBrowser).not.toHaveBeenCalled();
    expect(mocks.attachAmazonBrowser).not.toHaveBeenCalled();
  });
});
