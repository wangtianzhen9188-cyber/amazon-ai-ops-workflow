// @vitest-environment node
import { describe, expect, it } from "vitest";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultZiniaoConfig, normalizeZiniaoConfig, toPublicZiniaoConfig } from "../server/ziniaoConfig";
import { buildBidAuditScreenshotNames, buildBidPagePreflight, classifyAmazonCsv, isAmazonAdsOperationsUrl, isAmazonMarketplaceAdsUrl, isAmazonMarketplaceOperationsUrl, isAmazonOperationsUrl, listRecentCsvFiles, resolveChromeDriverPath, waitForAmazonReportFiles } from "../server/amazonBrowserExecutor";
import { buildClientArgs, buildStartBrowserPayload, buildZiniaoWorkflowState, callZiniao, pingZiniao, probeZiniaoEndpoint, updateCoreUntilReady } from "../server/ziniaoService";
import { decideZiniaoConnectRequest, selectZiniaoAmazonStore } from "../server/ziniaoSession";
import type { ZiniaoConfig, ZiniaoSession } from "../server/types";

describe("ziniao webdriver workflow", () => {
  it("normalizes config and preserves existing password when input password is empty", () => {
    const config = normalizeZiniaoConfig(
      {
        clientPath: " C:\\Program Files\\Ziniao\\Ziniao.exe ",
        socketPort: 1889,
        company: " company ",
        username: " robot ",
        password: "",
        requestTimeoutMs: 120000
      },
      {
        ...defaultZiniaoConfig,
        password: "old-password"
      }
    );

    expect(config.clientPath).toBe("C:\\Program Files\\Ziniao\\Ziniao.exe");
    expect(config.socketPort).toBe(1889);
    expect(config.company).toBe("company");
    expect(config.username).toBe("robot");
    expect(config.password).toBe("old-password");
    expect(normalizeZiniaoConfig({ listenHost: "remote.example.com" }).listenHost).toBe("127.0.0.1");
    expect(normalizeZiniaoConfig({ listenHost: "::1" }).listenHost).toBe("::1");
  });

  it("masks password in public config", () => {
    const publicConfig = toPublicZiniaoConfig({
      ...defaultZiniaoConfig,
      password: "secret123"
    });

    expect(publicConfig.passwordConfigured).toBe(true);
    expect(publicConfig.passwordMasked).not.toContain("cret");
  });

  it("builds official WebDriver launch args", () => {
    expect(buildClientArgs({ ...defaultZiniaoConfig, socketPort: 1999 })).toEqual([
      "--run_type=web_driver",
      "--ipc_type=http",
      "--port=1999"
    ]);
  });

  it("detects the local service before Purplebird credentials are configured", async () => {
    const { config, requests, close } = await createMockZiniaoServer(() => ({ statusCode: 0 }));
    try {
      const incomplete = { ...config, company: "", username: "", password: "" };
      const endpoint = await probeZiniaoEndpoint(incomplete);
      const ping = await pingZiniao(incomplete);

      expect(endpoint.reachable).toBe(true);
      expect(ping).toMatchObject({ ok: false, reachable: true, action: "ping" });
      expect(ping.msg).toContain("complete company and automation member credentials");
      expect(requests).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it("builds read-only startBrowser payload aligned with official demo", () => {
    const payload = buildStartBrowserPayload({ browserOauth: "oauth-1", isHeadless: false, privacyMode: true });

    expect(payload).toMatchObject({
      browserOauth: "oauth-1",
      isWaitPluginUpdate: 0,
      isWebDriverReadOnlyMode: 1,
      runMode: "1",
      isLoadUserPlugin: false,
      pluginIdType: 1,
      notPromptForDownload: 1,
      cookieTypeLoad: 0,
      cookieTypeSave: 0,
      privacyMode: true
    });
    expect("browserId" in payload).toBe(false);
  });

  it("enables Purplebird page writes only for an explicitly controlled-write session", () => {
    const payload = buildStartBrowserPayload({ browserId: "456", readOnlyMode: false });

    expect(payload.isWebDriverReadOnlyMode).toBe(0);
    expect(payload.browserId).toBe("456");
  });

  it("marks read-only import ready after browser list is available", () => {
    const state = buildZiniaoWorkflowState(
      {
        ...defaultZiniaoConfig,
        clientPath: "C:\\Ziniao.exe",
        company: "company",
        username: "robot",
        password: "secret"
      },
      true,
      [{ browserId: "123", browserName: "Amazon US" }]
    );

    expect(state.config.passwordConfigured).toBe(true);
    expect(state.steps.find((step) => step.key === "stores")?.status).toBe("succeeded");
    expect(state.steps.find((step) => step.key === "readonly")?.status).toBe("ready");
  });

  it("normalizes nested Ziniao browser list responses from local HTTP service", async () => {
    const { server, config, requests, close } = await createMockZiniaoServer((body) => ({
      statusCode: 0,
      requestId: body.requestId,
      data: {
        browserList: [
          { browserId: "123", browserOauth: "oauth-123", browserName: "Amazon US", siteId: "1" }
        ]
      }
    }));
    try {
      const result = await callZiniao(config, "getBrowserList");

      expect(server.listening).toBe(true);
      expect(result.ok).toBe(true);
      expect(result.reachable).toBe(true);
      expect(result.browserList).toHaveLength(1);
      expect(result.browserList?.[0].browserOauth).toBe("oauth-123");
      expect(requests[0].company).toBe("company");
      expect(requests[0].action).toBe("getBrowserList");
    } finally {
      await close();
    }
  });

  it("normalizes startBrowser debug fields and marks auth errors as reachable but not ok", async () => {
    const { config, close } = await createMockZiniaoServer((body) => {
      if (body.action === "getRunningInfo") {
        return { statusCode: -10003, msg: "login Err", requestId: body.requestId };
      }
      return {
        statusCode: 0,
        requestId: body.requestId,
        result: {
          debuggingPort: 45678,
          browserPath: "C:\\Ziniao\\profiles\\superbrowser.exe",
          core_version: "120.0.0.0",
          browserOauth: "oauth-456",
          launcherPage: "https://sellercentral.amazon.com/",
          downloadPath: "C:\\Downloads",
          ipDetectionPage: "https://ip-check.example"
        }
      };
    });
    try {
      const ping = await pingZiniao(config);
      const started = await callZiniao(config, "startBrowser", buildStartBrowserPayload({ browserId: "456" }));

      expect(ping.ok).toBe(false);
      expect(ping.reachable).toBe(true);
      expect(started.ok).toBe(true);
      expect(started.debuggingPort).toBe(45678);
      expect(started.browserPath).toContain("superbrowser");
      expect(started.coreVersion).toBe("120.0.0.0");
      expect(started.launcherPage).toContain("sellercentral");
      expect(started.ipDetectionPage).toContain("ip-check");
    } finally {
      await close();
    }
  });

  it("treats non-zero code and success=false responses as reachable failures", async () => {
    const { config, close } = await createMockZiniaoServer((body) => {
      if (body.action === "getBrowserList") {
        return { code: 10001, success: false, message: "permission denied", requestId: body.requestId };
      }
      return { statusCode: 0, requestId: body.requestId };
    });
    try {
      const result = await callZiniao(config, "getBrowserList");

      expect(result.ok).toBe(false);
      expect(result.reachable).toBe(true);
      expect(result.statusCode).toBe(10001);
      expect(result.msg).toBe("permission denied");
    } finally {
      await close();
    }
  });

  it("normalizes browser lists returned as data arrays or root arrays", async () => {
    const dataArray = await createMockZiniaoServer((body) => ({
      statusCode: 0,
      requestId: body.requestId,
      data: [
        { browserId: "array-1", browserOauth: "oauth-array-1", browserName: "Amazon US" }
      ]
    }));
    try {
      const result = await callZiniao(dataArray.config, "getBrowserList");
      expect(result.ok).toBe(true);
      expect(result.browserList?.[0].browserOauth).toBe("oauth-array-1");
    } finally {
      await dataArray.close();
    }

    const rootArray = await createMockZiniaoServer(() => [
      { browserId: "root-1", browserOauth: "oauth-root-1", browserName: "Amazon UK" }
    ]);
    try {
      const result = await callZiniao(rootArray.config, "getBrowserList");
      expect(result.ok).toBe(true);
      expect(result.browserList?.[0].browserOauth).toBe("oauth-root-1");
    } finally {
      await rootArray.close();
    }
  });

  it("does not mark HTTP 200 plain text errors as ok", async () => {
    const { config, close } = await createMockZiniaoServer(() => "service temporarily unavailable");
    try {
      const result = await callZiniao(config, "getRunningInfo");

      expect(result.ok).toBe(false);
      expect(result.reachable).toBe(true);
      expect(result.msg).toBe("service temporarily unavailable");
    } finally {
      await close();
    }
  });

  it("polls updateCore until the official success status is returned", async () => {
    let attempts = 0;
    const { config, close } = await createMockZiniaoServer((body) => {
      if (body.action !== "updateCore") return { statusCode: 0, requestId: body.requestId };
      attempts += 1;
      return { statusCode: attempts < 3 ? 10002 : 0, msg: attempts < 3 ? "downloading" : "ready", requestId: body.requestId };
    });
    try {
      const result = await updateCoreUntilReady(config, { intervalMs: 250 });
      expect(result.ok).toBe(true);
      expect(attempts).toBe(3);
    } finally {
      await close();
    }
  });

  it("prefers webdriver.exe returned with the Ziniao browser core", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ziniao-driver-"));
    const browserPath = path.join(directory, "superbrowser.exe");
    const driverPath = path.join(directory, "webdriver.exe");
    fs.writeFileSync(browserPath, "");
    fs.writeFileSync(driverPath, "");
    try {
      expect(resolveChromeDriverPath("", browserPath, "120.0.0.0")).toBe(driverPath);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("selects Amazon US by official siteId=1 before other Amazon stores", () => {
    const selected = selectZiniaoAmazonStore([
      { browserId: "uk", browserName: "Amazon UK", platform_name: "Amazon", siteId: "3" },
      { browserId: "us", browserName: "Main Store", platform_name: "Amazon", siteId: 1 }
    ], {});

    expect(selected?.browserId).toBe("us");
  });

  it("never falls back to another Amazon marketplace when Amazon US is requested", () => {
    const stores = [
      { browserId: "uk", browserOauth: "oauth-uk", browserName: "Amazon UK", platform_name: "Amazon", siteId: "3" },
      { browserId: "de", browserOauth: "oauth-de", browserName: "Amazon DE", platform_name: "Amazon", siteId: "4" }
    ];

    expect(selectZiniaoAmazonStore(stores, { marketplace: "Amazon US" })).toBeUndefined();
    expect(selectZiniaoAmazonStore(stores, { marketplace: "Amazon US", browserId: "uk" })).toBeUndefined();
    expect(selectZiniaoAmazonStore(stores, { marketplace: "Amazon US", browserOauth: "oauth-de" })).toBeUndefined();
  });

  it("rejects duplicate connects while a Purplebird session is busy", () => {
    const base: ZiniaoSession = {
      id: "session-1",
      status: "connecting",
      readOnlyMode: true,
      browserId: "us-store",
      browserOauth: "oauth-us",
      browserName: "Amazon US",
      marketplace: "Amazon US",
      message: "connecting",
      connectedAt: null,
      updatedAt: new Date().toISOString()
    };

    for (const status of ["connecting", "collecting", "executing", "closing"] as const) {
      const decision = decideZiniaoConnectRequest({ ...base, status }, { browserId: "us-store", readOnlyMode: true });
      expect(decision.action).toBe("reject");
      expect(decision.message).toContain(status === "connecting" ? "连接" : status === "collecting" ? "采集" : status === "executing" ? "执行写回" : "关闭");
    }
  });

  it("refreshes only the same ready store with the same access mode", () => {
    const active: ZiniaoSession = {
      id: "session-1",
      status: "ready",
      readOnlyMode: true,
      browserId: "us-store",
      browserOauth: "oauth-us",
      browserName: "Amazon US",
      marketplace: "Amazon US",
      message: "ready",
      connectedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    expect(decideZiniaoConnectRequest(active, { browserId: "us-store", readOnlyMode: true }).action).toBe("refresh");
    expect(decideZiniaoConnectRequest(active, { browserId: "us-store", readOnlyMode: false })).toMatchObject({ action: "reject" });
    expect(decideZiniaoConnectRequest(active, { browserId: "another-store", readOnlyMode: true })).toMatchObject({ action: "reject" });
    expect(decideZiniaoConnectRequest({ ...active, status: "failed" }, { browserId: "us-store" }).action).toBe("start");
  });

  it("accepts only Seller Central and Amazon Ads operational URLs", () => {
    expect(isAmazonOperationsUrl("https://sellercentral.amazon.com/home")).toBe(true);
    expect(isAmazonOperationsUrl("https://advertising.amazon.com/cm/campaigns")).toBe(true);
    expect(isAmazonOperationsUrl("https://www.amazon.com/dp/B000000000")).toBe(false);
    expect(isAmazonOperationsUrl("https://example.com/amazon.com")).toBe(false);
    expect(isAmazonAdsOperationsUrl("https://advertising.amazon.com/cm/campaigns")).toBe(true);
    expect(isAmazonAdsOperationsUrl("https://sellercentral.amazon.com/home")).toBe(false);
    expect(isAmazonMarketplaceOperationsUrl("https://sellercentral.amazon.com/home", "Amazon US")).toBe(true);
    expect(isAmazonMarketplaceOperationsUrl("https://sellercentral.amazon.co.uk/home", "Amazon US")).toBe(false);
    expect(isAmazonMarketplaceOperationsUrl("https://sellercentral.amazon.co.uk/home", "Amazon UK")).toBe(true);
    expect(isAmazonMarketplaceAdsUrl("https://advertising.amazon.com/cm/campaigns", "Amazon US")).toBe(true);
    expect(isAmazonMarketplaceAdsUrl("https://advertising.amazon.de/cm/campaigns", "Amazon US")).toBe(false);
  });

  it("requires a unique Amazon Ads bid target, input, submit control and unchanged bid", () => {
    const base = {
      pageUrl: "https://advertising.amazon.com/cm/campaigns/targets",
      pageTitle: "Campaign Manager",
      expectedBid: 1,
      editor: { matches: 1, inputs: 1, value: 1, submitControls: 1, matchedBy: "target-text" as const }
    };

    expect(buildBidPagePreflight(base)).toMatchObject({ ready: true, currentBid: 1, matchedBy: "target-text" });
    expect(buildBidPagePreflight({ ...base, pageUrl: "https://sellercentral.amazon.com/home" }).message).toContain("不是 Amazon Ads");
    expect(buildBidPagePreflight({ ...base, pageUrl: "https://advertising.amazon.co.uk/cm/campaigns/targets", marketplace: "Amazon US" }).message).toContain("站点 Amazon US 不一致");
    expect(buildBidPagePreflight({ ...base, editor: { ...base.editor, matches: 2 } }).message).toContain("匹配行 2");
    expect(buildBidPagePreflight({ ...base, editor: { ...base.editor, submitControls: 2 } }).message).toContain("保存/应用控件");
    expect(buildBidPagePreflight({ ...base, editor: { ...base.editor, value: 1.2 } }).message).toContain("与快照 1.00 不一致");
  });

  it("uses the action id to keep bid audit screenshots immutable across later runs", () => {
    const first = buildBidAuditScreenshotNames("action-001", "target/one");
    const second = buildBidAuditScreenshotNames("action-002", "target/one");

    expect(first).toEqual({
      before: "before-bid-target-one-action-001.png",
      after: "after-bid-target-one-action-001.png"
    });
    expect(second.before).not.toBe(first.before);
    expect(second.after).not.toBe(first.after);
    expect(first.before).not.toContain("/");
  });

  it("only scans CSV files created during the current collection run", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "amazon-run-files-"));
    const stale = path.join(directory, "stale.csv");
    const fresh = path.join(directory, "fresh.csv");
    fs.writeFileSync(stale, "old");
    const runStartedAt = Date.now();
    fs.utimesSync(stale, new Date(runStartedAt - 60_000), new Date(runStartedAt - 60_000));
    fs.writeFileSync(fresh, "new");
    try {
      expect(listRecentCsvFiles([directory], runStartedAt - 1_000)).toEqual([fresh]);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("finds a new report even when the download directory already contains more than 500 files", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "amazon-crowded-downloads-"));
    const startedAt = Date.now();
    try {
      for (let index = 0; index < 520; index += 1) {
        const oldFile = path.join(directory, `old-${String(index).padStart(3, "0")}.csv`);
        fs.writeFileSync(oldFile, "old");
        fs.utimesSync(oldFile, new Date(startedAt - 60_000), new Date(startedAt - 60_000));
      }
      const current = path.join(directory, "current-targeting.csv");
      fs.writeFileSync(current, "Targeting ID,Keyword Text,Bid,Impressions,Clicks,Spend\nt-1,chair,1.2,100,10,8");

      expect(listRecentCsvFiles([directory], startedAt - 1_000)).toEqual([current]);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("waits for three stable Ads exports and ignores a matching stale report", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "amazon-assisted-ads-"));
    const stale = path.join(directory, "stale-campaign.csv");
    const campaign = path.join(directory, "campaign.csv");
    const targeting = path.join(directory, "targeting.csv");
    const searchTerm = path.join(directory, "search-term.csv");
    fs.writeFileSync(stale, "Campaign Name,Impressions,Clicks,Spend\nOld,1,1,1");
    const startedAt = Date.now();
    fs.utimesSync(stale, new Date(startedAt - 60_000), new Date(startedAt - 60_000));

    const writes = [
      setTimeout(() => fs.writeFileSync(campaign, "Campaign Name,Impressions,Clicks,Spend\nCurrent,100,10,8"), 20),
      setTimeout(() => fs.writeFileSync(targeting, "Targeting ID,Keyword Text,Bid,Impressions,Clicks,Spend\nt-1,chair,1.2,100,10,8"), 40),
      setTimeout(() => fs.writeFileSync(searchTerm, "Customer Search Term,Impressions,Clicks,Spend\nwood chair,100,10,8"), 60)
    ];

    try {
      const result = await waitForAmazonReportFiles(
        [directory],
        startedAt - 1_000,
        ["ads-campaign", "ads-targeting", "ads-search-term"],
        1_000,
        10
      );

      expect(result.foundKinds).toEqual(["ads-campaign", "ads-targeting", "ads-search-term"]);
      expect(result.missingKinds).toEqual([]);
      expect(result.files.map((item) => item.filePath)).toEqual(expect.arrayContaining([campaign, targeting, searchTerm]));
      expect(result.files.map((item) => item.filePath)).not.toContain(stale);
    } finally {
      writes.forEach(clearTimeout);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("returns the exact missing Ads report kinds after the assisted export timeout", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "amazon-assisted-timeout-"));
    const targeting = path.join(directory, "targeting.csv");
    fs.writeFileSync(targeting, "Targeting ID,Keyword Text,Bid,Impressions,Clicks,Spend\nt-1,chair,1.2,100,10,8");
    try {
      const result = await waitForAmazonReportFiles(
        [directory],
        Date.now() - 1_000,
        ["ads-campaign", "ads-targeting", "ads-search-term"],
        80,
        10
      );

      expect(result.foundKinds).toEqual(["ads-targeting"]);
      expect(result.missingKinds).toEqual(["ads-campaign", "ads-search-term"]);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("treats a missing download directory as missing reports instead of crashing", async () => {
    const missingDirectory = path.join(os.tmpdir(), `amazon-missing-${Date.now()}`);
    const result = await waitForAmazonReportFiles(
      [missingDirectory],
      Date.now() - 1_000,
      ["ads-campaign", "ads-targeting"],
      20,
      10
    );

    expect(result.foundKinds).toEqual([]);
    expect(result.missingKinds).toEqual(["ads-campaign", "ads-targeting"]);
  });

  it("classifies official Amazon merchant listing and FBA inventory report headers", () => {
    expect(classifyAmazonCsv("item-name\tseller-sku\tprice\tasin1\tstatus\nChair\tSKU-1\t99\tB0TEST1234\tActive")).toBe("listing");
    expect(classifyAmazonCsv("seller-sku\tasin\tafn-fulfillable-quantity\tafn-reserved-quantity\tafn-inbound-working-quantity\nSKU-1\tB0TEST1234\t8\t2\t3")).toBe("inventory");
  });
});

async function createMockZiniaoServer(handler: (body: Record<string, unknown>) => unknown) {
  const requests: Record<string, unknown>[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString("utf8");
    });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}") as Record<string, unknown>;
      requests.push(parsed);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Access-Control-Allow-Origin", "*");
      const output = handler(parsed);
      res.end(typeof output === "string" ? output : JSON.stringify(output));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Mock server address unavailable");
  }
  const config: ZiniaoConfig = {
    ...defaultZiniaoConfig,
    listenHost: "127.0.0.1",
    socketPort: address.port,
    company: "company",
    username: "robot",
    password: "secret",
    requestTimeoutMs: 5000
  };
  const close = () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return { server, config, requests, close };
}
