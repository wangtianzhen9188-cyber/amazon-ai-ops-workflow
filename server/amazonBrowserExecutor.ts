import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Builder, type WebDriver } from "selenium-webdriver";
import chrome from "selenium-webdriver/chrome.js";
import { emitEvent } from "./events";
import { resolveDataPath } from "./paths";
import type { AmazonBidPagePreflight, AmazonRawArtifact, ZiniaoSession } from "./types";

export type AmazonBrowserCollection = {
  listingCsv?: string;
  adCsv?: string;
  campaignCsv?: string;
  targetingCsv?: string;
  searchTermCsv?: string;
  inventoryCsv?: string;
  businessReportCsv?: string;
  artifacts: AmazonRawArtifact[];
  pageUrls: string[];
  missing: string[];
};

type BrowserRuntime = {
  driver: WebDriver;
  session: ZiniaoSession;
};

type CapturedAmazonPage = {
  url: string;
  title: string;
  embeddedData: Record<string, string> | null;
  tables: string[][][];
};

let runtime: BrowserRuntime | null = null;

export async function attachAmazonBrowser(input: {
  session: ZiniaoSession;
  driverPath?: string;
}) {
  if (!input.session.debuggingPort) {
    throw new Error("紫鸟未返回 debuggingPort，无法连接 Selenium。");
  }
  if (runtime?.session.debuggingPort === input.session.debuggingPort) {
    return { ...await inspectAmazonLogin(runtime.driver, runtime.session.launcherPage, runtime.session.marketplace), ipDetectionReason: "复用已通过 IP 检测的紫鸟店铺会话。" };
  }
  await detachAmazonBrowser();

  const options = new chrome.Options();
  options.debuggerAddress(`127.0.0.1:${input.session.debuggingPort}`);
  const builder = new Builder().forBrowser("chrome").setChromeOptions(options);
  const resolvedDriverPath = resolveChromeDriverPath(input.driverPath, input.session.browserPath, input.session.coreVersion);
  if (input.driverPath && !resolvedDriverPath) {
    throw new Error(`配置的 ChromeDriver 路径无效，或目录中没有匹配紫鸟内核 ${input.session.coreVersion || "未知"} 的驱动：${input.driverPath}`);
  }
  if (resolvedDriverPath) {
    builder.setChromeService(new chrome.ServiceBuilder(resolvedDriverPath));
  }

  const driver = await builder.build();
  try {
    const capabilities = await driver.getCapabilities();
    const browserVersion = String(capabilities.getBrowserVersion() || "");
    const chromeCapabilities = capabilities.get("chrome") as Record<string, unknown> | undefined;
    const chromeDriverVersion = String(chromeCapabilities?.chromedriverVersion || "");
    validateDriverVersion(input.session.coreVersion, browserVersion, chromeDriverVersion);
    const ipDetection = await inspectZiniaoIpDetection(driver, input.session.ipDetectionPage);
    if (!ipDetection.ok) throw new Error(ipDetection.reason);
    runtime = { driver, session: input.session };
    return { ...await inspectAmazonLogin(driver, input.session.launcherPage, input.session.marketplace), ipDetectionReason: ipDetection.reason };
  } catch (error) {
    await driver.quit().catch(() => undefined);
    throw error;
  }
}

export async function detachAmazonBrowser() {
  if (!runtime) return;
  try {
    await runtime.driver.quit();
  } catch {
    // The purple-bird browser may already be closed by the user.
  } finally {
    runtime = null;
  }
}

export function hasAmazonBrowserRuntime() {
  return Boolean(runtime);
}

export function getAmazonBrowserSession() {
  return runtime?.session || null;
}

export async function inspectActiveAmazonLogin() {
  if (!runtime) {
    return { authenticated: false, sessionAlive: false, url: "", title: "", reason: "Selenium 尚未连接紫鸟店铺。" };
  }
  return inspectAmazonLogin(runtime.driver, runtime.session.launcherPage, runtime.session.marketplace);
}

export async function collectFromAmazonBrowser(
  runId: string,
  options: { assistedAdsExport?: boolean; assistedWaitMs?: number } = {}
): Promise<AmazonBrowserCollection> {
  if (!runtime) {
    throw new Error("紫鸟 Amazon 会话未连接，请先连接店铺。");
  }
  const login = await inspectAmazonLogin(runtime.driver, undefined, runtime.session.marketplace);
  if (!login.authenticated) {
    throw new Error(`Amazon 登录态不可用：${login.reason}`);
  }

  const runDir = resolveDataPath("amazon-runs", runId);
  fs.mkdirSync(runDir, { recursive: true });
  const collection: AmazonBrowserCollection = { artifacts: [], pageUrls: [], missing: [] };
  const collectionStartedAt = Date.now();
  const downloadRoot = runtime.session.downloadPath && fs.existsSync(runtime.session.downloadPath)
    ? runtime.session.downloadPath
    : undefined;

  const businessDownload = await tryDownloadBusinessReport(runtime.driver, downloadRoot);
  if (!businessDownload.ok) collection.missing.push(businessDownload.message);
  if (businessDownload.filePath) {
    const csv = readTextFile(businessDownload.filePath);
    if (classifyAmazonCsv(csv) === "business-report") {
      collection.businessReportCsv = csv;
      const target = path.join(runDir, `business-report-${path.basename(businessDownload.filePath)}`);
      if (path.resolve(businessDownload.filePath) !== path.resolve(target)) fs.copyFileSync(businessDownload.filePath, target);
      collection.artifacts.push(buildArtifact(runId, "business-report", target));
    } else {
      collection.missing.push("本轮下载文件不符合 Business Reports 字段口径，已拒绝导入。");
    }
  }

  const knownPages = await collectKnownAmazonPages(runtime.driver, runId, runDir);
  collection.missing.push(...knownPages.missing);
  collection.artifacts.push(...knownPages.artifacts);
  if (options.assistedAdsExport) {
    if (!downloadRoot) {
      collection.missing.push("紫鸟未返回可观察的下载目录，无法启动 Ads 辅助导出采集。");
    } else {
      await runtime.driver.get("https://advertising.amazon.com/reports");
      await waitForDocumentReady(runtime.driver, 25_000);
      const assistedWaitMs = Math.max(30_000, Math.min(Number(options.assistedWaitMs || 120_000), 300_000));
      emitEvent({
        type: "log",
        runId,
        phase: "ads-assisted-export",
        level: "info",
        message: `已打开 Amazon Ads 报表页，等待本轮 Campaign、Targeting、Search Term 导出（最多 ${Math.round(assistedWaitMs / 1000)} 秒）。`
      });
      const assisted = await waitForAmazonReportFiles(
        [downloadRoot],
        collectionStartedAt - 1_000,
        ["ads-campaign", "ads-targeting", "ads-search-term"],
        assistedWaitMs
      );
      const foundLabels = assisted.foundKinds.map(reportKindLabel);
      const missingLabels = assisted.missingKinds.map(reportKindLabel);
      emitEvent({
        type: "log",
        runId,
        phase: "ads-assisted-export",
        level: missingLabels.length > 0 ? "warning" : "info",
        message: missingLabels.length > 0
          ? `Ads 辅助导出结束：已识别 ${foundLabels.join(" / ") || "0 类"}；仍缺 ${missingLabels.join(" / ")}。`
          : `Ads 辅助导出完成：${foundLabels.join(" / ")} 已全部识别。`
      });
    }
  }
  const pageData = [...knownPages.pages, ...await collectVisibleAmazonPages(runtime.driver)];
  const seenUrls = new Set<string>();
  for (const page of pageData) {
    if (seenUrls.has(page.url)) continue;
    seenUrls.add(page.url);
    collection.pageUrls.push(page.url);
    if (page.embeddedData) mergeEmbeddedData(collection, page.embeddedData);
    for (const table of page.tables) {
      const csv = tableToCsv(table);
      const kind = classifyAmazonCsv(csv);
      if (kind) assignCsv(collection, kind, csv);
    }
  }

  const downloadRoots = [downloadRoot].filter((item): item is string => Boolean(item));
  for (const filePath of listRecentCsvFiles(downloadRoots, collectionStartedAt - 1_000)) {
    const csv = readTextFile(filePath);
    const kind = classifyAmazonCsv(csv);
    if (!kind || csv.length < 10) continue;
    assignCsv(collection, kind, csv);
    const target = path.join(runDir, `${kind}-${path.basename(filePath)}`);
    if (path.resolve(filePath) !== path.resolve(target)) fs.copyFileSync(filePath, target);
    collection.artifacts.push(buildArtifact(runId, kind, target));
  }

  for (const kind of ["listing", "ads-campaign", "ads-targeting", "ads-search-term", "inventory", "business-report"] as const) {
    const value = csvForKind(collection, kind);
    if (!value) {
      collection.missing.push(missingMessage(kind));
      continue;
    }
    if (!collection.artifacts.some((item) => item.kind === kind)) {
      const target = path.join(runDir, `${kind}-visible-page.csv`);
      fs.writeFileSync(target, value, "utf8");
      collection.artifacts.push(buildArtifact(runId, kind, target));
    }
  }
  return collection;
}

async function tryDownloadBusinessReport(driver: WebDriver, downloadRoot?: string) {
  try {
    const before = downloadRoot ? new Set(fs.readdirSync(downloadRoot)) : new Set<string>();
    await driver.get("https://sellercentral.amazon.com/business-reports#/report?id=102:DetailSalesTrafficByChildItem");
    const result = await clickBusinessReportDownload(driver, 30_000);
    if (!result?.clicked) return { ok: false, message: result?.reason || "Business Reports 下载未触发。" };
    const downloaded = downloadRoot ? await waitForCompletedDownload(downloadRoot, before, 30_000) : null;
    return {
      ok: true,
      message: downloaded ? `Business Reports 下载完成：${path.basename(downloaded)}` : `${result.reason}；未配置可观察的下载目录。`,
      filePath: downloaded || undefined
    };
  } catch (error) {
    return { ok: false, message: `Business Reports 自动下载失败：${error instanceof Error ? error.message : String(error)}` };
  }
}

async function clickBusinessReportDownload(driver: WebDriver, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  let lastReason = "Business Reports 下载按钮尚未出现";
  while (Date.now() < deadline) {
    const result = await driver.executeScript<{ clicked: boolean; reason: string }>(function () {
      const host = document.querySelector('kat-button[data-testid="BR_TABLE_BAR_DOWNLOAD_BUTTON"]') as HTMLElement & { shadowRoot?: ShadowRoot } | null;
      if (!host) return { clicked: false, reason: "Business Reports 下载按钮尚未出现" };
      const button = host.shadowRoot?.querySelector('div[class="icon__container"]')?.parentElement as HTMLElement | null;
      if (!button) return { clicked: false, reason: "Business Reports 下载按钮 Shadow DOM 结构不匹配" };
      button.click();
      return { clicked: true, reason: "Business Reports 下载已触发" };
    });
    if (result?.clicked) return result;
    lastReason = result?.reason || lastReason;
    await driver.sleep(500);
  }
  return { clicked: false, reason: `${lastReason}（等待 ${Math.round(timeoutMs / 1000)} 秒）` };
}

async function waitForCompletedDownload(directory: string, before: Set<string>, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  let candidate = "";
  let previousSize = -1;
  while (Date.now() < deadline) {
    const files = fs.readdirSync(directory)
      .filter((name) => !before.has(name) && /\.(csv|txt|tsv)$/i.test(name) && !/\.(?:crdownload|tmp)$/i.test(name))
      .map((name) => path.join(directory, name))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    if (files[0]) {
      const size = fs.statSync(files[0]).size;
      if (candidate === files[0] && size > 0 && size === previousSize) return files[0];
      candidate = files[0];
      previousSize = size;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return null;
}

export async function applyBidThroughAmazonPage(input: {
  runId: string;
  actionId: string;
  targetId: string;
  targetText: string;
  expectedBid: number;
  newBid: number;
}) {
  if (!runtime) throw new Error("紫鸟 Amazon 会话未连接，无法写回竞价。");
  if (runtime.session.readOnlyMode) {
    throw new Error("当前紫鸟会话为只读采集模式，已阻止竞价写回。");
  }
  const driver = runtime.driver;
  const pagePreflight = await inspectBidTargetThroughAmazonPage({
    targetId: input.targetId,
    targetText: input.targetText,
    expectedBid: input.expectedBid
  });
  if (!pagePreflight.ready) throw new Error(pagePreflight.message);

  const runDir = resolveDataPath("amazon-runs", input.runId);
  fs.mkdirSync(runDir, { recursive: true });
  const screenshotNames = buildBidAuditScreenshotNames(input.actionId, input.targetId || input.targetText);
  const beforeScreenshot = path.join(runDir, screenshotNames.before);
  fs.writeFileSync(beforeScreenshot, await driver.takeScreenshot(), "base64");

  const changed = await driver.executeScript<{ submitted: boolean }>(function (targetId: string, targetText: string, matchedBy: string, nextBid: number) {
    const rows = Array.from(document.querySelectorAll("tr,[role='row']"));
    const identity = (row: Element) => `${row.textContent || ""} ${Array.from(row.attributes).map((item) => `${item.name}=${item.value}`).join(" ")}`.trim();
    const matching = rows.filter((row) => matchedBy === "target-id"
      ? Boolean(targetId && identity(row).includes(targetId))
      : Boolean(targetText && (row.textContent || "").includes(targetText)));
    if (matching.length !== 1) return { submitted: false };
    const row = matching[0];
    const inputs = Array.from(row.querySelectorAll("input")).filter((element) => {
      const input = element as HTMLInputElement;
      const descriptor = `${input.name} ${input.getAttribute("aria-label") || ""} ${input.getAttribute("data-testid") || ""}`.toLowerCase();
      return /bid|竞价/.test(descriptor) || input.type === "number";
    }) as HTMLInputElement[];
    if (inputs.length !== 1) return { submitted: false };
    const input = inputs[0];
    input.focus();
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (valueSetter) valueSetter.call(input, nextBid.toFixed(2));
    else input.value = nextBid.toFixed(2);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    const candidates = Array.from(row.querySelectorAll("button")).concat(Array.from(document.querySelectorAll("button")));
    const buttons = candidates
      .filter((button, index, all) => all.indexOf(button) === index)
      .filter((button) => /save|apply|保存|应用|提交/i.test((button.textContent || "").trim()))
      .filter((button) => !(button as HTMLButtonElement).disabled && (button as HTMLElement).getClientRects().length > 0);
    if (buttons.length !== 1) return { submitted: false };
    (buttons[0] as HTMLButtonElement).click();
    return { submitted: true };
  }, input.targetId, input.targetText, pagePreflight.matchedBy, input.newBid);
  if (!changed?.submitted) throw new Error("竞价页面提交失败，未找到唯一可提交控件。");

  const verified = await waitForBidValue(driver, input.targetId, input.targetText, input.newBid, 15_000);
  const afterScreenshot = path.join(runDir, screenshotNames.after);
  fs.writeFileSync(afterScreenshot, await driver.takeScreenshot(), "base64");
  return {
    verified: verified.matches === 1 && verified.inputs === 1 && Math.abs(verified.value - input.newBid) <= 0.011,
    actualBid: verified.value,
    beforeScreenshot,
    afterScreenshot,
    pageUrl: await driver.getCurrentUrl(),
    pagePreflight
  };
}

export function buildBidAuditScreenshotNames(actionId: string, targetIdentity: string) {
  const safeAction = safeAuditFileSegment(actionId, "action", 48);
  const safeTarget = safeAuditFileSegment(targetIdentity, "target", 60);
  const suffix = `${safeTarget}-${safeAction}`;
  return {
    before: `before-bid-${suffix}.png`,
    after: `after-bid-${suffix}.png`
  };
}

function safeAuditFileSegment(value: string, fallback: string, maxLength: number) {
  const safe = String(value || "").replace(/[^a-zA-Z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return (safe || fallback).slice(0, maxLength);
}

export async function inspectBidTargetThroughAmazonPage(input: {
  targetId: string;
  targetText: string;
  expectedBid: number;
}): Promise<AmazonBidPagePreflight> {
  const empty = (message: string, pageUrl = "", pageTitle = ""): AmazonBidPagePreflight => ({
    ready: false,
    message,
    pageUrl,
    pageTitle,
    matchedBy: "none",
    rowMatches: 0,
    bidInputs: 0,
    currentBid: null,
    submitControls: 0
  });
  if (!runtime) return empty("紫鸟 Amazon 会话未连接，无法预检竞价页面。");

  const driver = runtime.driver;
  const login = await inspectAmazonLogin(driver, undefined, runtime.session.marketplace);
  if (!login.authenticated) return empty(`Amazon 登录态不可用：${login.reason}`, login.url, login.title);
  const pageUrl = await driver.getCurrentUrl().catch(() => login.url);
  const pageTitle = await driver.getTitle().catch(() => login.title);
  const editor = await findBidEditor(driver, input.targetId, input.targetText);
  return buildBidPagePreflight({ pageUrl, pageTitle, expectedBid: input.expectedBid, marketplace: runtime.session.marketplace, editor });
}

export function buildBidPagePreflight(input: {
  pageUrl: string;
  pageTitle: string;
  expectedBid: number;
  marketplace?: string;
  editor: {
    matches: number;
    inputs: number;
    value: number;
    submitControls: number;
    matchedBy: "target-id" | "target-text" | "none";
  };
}): AmazonBidPagePreflight {
  const { editor } = input;
  const currentBid = Number.isFinite(editor.value) ? editor.value : null;
  const result: AmazonBidPagePreflight = {
    ready: false,
    message: "",
    pageUrl: input.pageUrl,
    pageTitle: input.pageTitle,
    matchedBy: editor.matchedBy,
    rowMatches: editor.matches,
    bidInputs: editor.inputs,
    currentBid,
    submitControls: editor.submitControls
  };
  const marketplace = input.marketplace || "Amazon US";
  if (!isAmazonAdsOperationsUrl(input.pageUrl)) {
    result.message = "当前不是 Amazon Ads 操作页面；请在紫鸟窗口打开目标投放行后重新预检。";
  } else if (!isAmazonMarketplaceAdsUrl(input.pageUrl, marketplace)) {
    result.message = `当前 Amazon Ads 页面与会话站点 ${marketplace} 不一致，已阻止写回。`;
  } else if (editor.matches !== 1) {
    result.message = `竞价目标定位不唯一：匹配行 ${editor.matches}；请筛选到唯一目标后重试。`;
  } else if (editor.inputs !== 1) {
    result.message = `目标行中的竞价输入框不是唯一值：${editor.inputs}。`;
  } else if (editor.submitControls !== 1) {
    result.message = `页面中的保存/应用控件不是唯一值：${editor.submitControls}；未修改页面。`;
  } else if (currentBid === null || Math.abs(currentBid - input.expectedBid) > 0.011) {
    result.message = `Amazon 当前竞价 ${currentBid ?? "不可读取"} 与快照 ${input.expectedBid.toFixed(2)} 不一致，需重新采集和分析。`;
  } else {
    result.ready = true;
    result.message = `页面预检通过：${editor.matchedBy === "target-id" ? "Target ID" : "目标词"}唯一匹配，当前竞价 ${currentBid.toFixed(2)}。`;
  }
  return result;
}

export function classifyAmazonCsv(csv: string): AmazonRawArtifact["kind"] | null {
  const header = (csv.split(/\r?\n/, 1)[0] || "").replace(/^\uFEFF/, "").toLowerCase();
  if ((/sessions|会话/.test(header) && /page views|页面浏览/.test(header)) || /unit session percentage|单位会话百分比/.test(header)) return "business-report";
  const hasAdMetrics = /impressions|曝光|展示/.test(header) && /clicks|点击/.test(header) && /spend|花费|cost|总成本/.test(header);
  if (hasAdMetrics && /customer search term|search term|客户搜索词|搜索词/.test(header)) return "ads-search-term";
  const hasTargetDimension = /targeting id|target id|keyword id|keyword text|targeting expression/.test(header)
    || /(?:^|,|\t)\s*"?\s*(?:targeting|keyword|关键词|投放)\s*"?\s*(?:,|\t|$)/.test(header);
  if (hasAdMetrics && hasTargetDimension && /\bbid\b|竞价/.test(header)) return "ads-targeting";
  if (hasAdMetrics && /campaign id|campaign name|campaign|广告活动/.test(header)) return "ads-campaign";
  const hasInventoryIdentity = /\basin\b|asin1/.test(header) && /\bsku\b|seller-sku/.test(header);
  const hasFbaInventory = /afn-(?:fulfillable|warehouse|reserved|inbound-(?:working|shipped|receiving))-quantity/.test(header);
  const hasGenericInventory = /available|可售/.test(header) && /reserved|预留/.test(header) && /inbound|在途/.test(header);
  if (hasInventoryIdentity && (hasFbaInventory || hasGenericInventory)) return "inventory";
  const hasListingIdentity = /\basin\b|asin1/.test(header) && /\bsku\b|seller-sku/.test(header);
  if (hasListingIdentity && /item-name|title|标题/.test(header) && /status|状态/.test(header)) return "listing";
  return null;
}

export function resolveChromeDriverPath(configuredPath?: string, browserPath?: string, coreVersion?: string) {
  const major = majorVersion(coreVersion);
  const candidates: string[] = [];
  const addCandidates = (value?: string, includeVersioned = false) => {
    if (!value) return;
    const resolved = path.resolve(value);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      if (/^(?:chrome|web)driver(?:\d+)?\.exe$/i.test(path.basename(resolved))) candidates.push(resolved);
      candidates.push(path.join(path.dirname(resolved), "webdriver.exe"));
      return;
    }
    candidates.push(path.join(resolved, "webdriver.exe"));
    candidates.push(path.join(resolved, "chromedriver.exe"));
    if (includeVersioned && major) candidates.push(path.join(resolved, `chromedriver${major}.exe`));
  };
  addCandidates(browserPath);
  addCandidates(configuredPath, true);
  return candidates.find((candidate, index) => candidates.indexOf(candidate) === index && fs.existsSync(candidate)) || null;
}

export function validateDriverVersion(coreVersion?: string, browserVersion?: string, chromeDriverVersion?: string) {
  const coreMajor = majorVersion(coreVersion);
  const browserMajor = majorVersion(browserVersion);
  const driverMajor = majorVersion(chromeDriverVersion);
  if (coreMajor && browserMajor && coreMajor !== browserMajor) {
    throw new Error(`紫鸟内核与浏览器会话版本不匹配：紫鸟 ${coreVersion}，浏览器 ${browserVersion}。`);
  }
  if (coreMajor && driverMajor && coreMajor !== driverMajor) {
    throw new Error(`ChromeDriver/紫鸟内核版本不匹配：紫鸟 ${coreVersion}，ChromeDriver ${chromeDriverVersion}。`);
  }
}

async function inspectAmazonLogin(driver: WebDriver, launcherPage?: string, marketplace = "Amazon US") {
  try {
    let url = await driver.getCurrentUrl();
    if (launcherPage && (!url || url === "data:," || !isAmazonMarketplaceOperationsUrl(url, marketplace))) {
      await driver.get(launcherPage);
      await waitForDocumentReady(driver, 25_000);
      url = await driver.getCurrentUrl();
    }
    const title = await driver.getTitle();
    const amazonDomain = isAmazonOperationsUrl(url);
    const expectedMarketplace = isAmazonMarketplaceOperationsUrl(url, marketplace);
    const loginPage = /signin|login|ap\/mf|challenge|verify/i.test(url) || /sign in|登录|验证/i.test(title);
    return {
      authenticated: amazonDomain && expectedMarketplace && !loginPage,
      sessionAlive: true,
      url,
      title,
      reason: loginPage
        ? "需要在紫鸟窗口完成人工登录或二次验证。"
        : amazonDomain && !expectedMarketplace
          ? `当前 Amazon 页面站点与会话 ${marketplace} 不一致，已阻止采集和写回。`
          : amazonDomain
            ? `Amazon 登录态正常，站点为 ${marketplace}。`
            : "当前窗口不是 Amazon Seller Central / Ads 页面。"
    };
  } catch (error) {
    return {
      authenticated: false,
      sessionAlive: false,
      url: "",
      title: "",
      reason: `Selenium 会话不可用，需要断开后重新连接紫鸟店铺：${error instanceof Error ? error.message : String(error)}`
    };
  }
}

async function inspectZiniaoIpDetection(driver: WebDriver, ipDetectionPage?: string) {
  if (!ipDetectionPage) {
    return { ok: false, reason: "紫鸟 startBrowser 未返回 ipDetectionPage，无法确认店铺代理环境；请升级紫鸟客户端后重试。" };
  }
  try {
    await driver.get(ipDetectionPage);
    await waitForDocumentReady(driver, 25_000);
    const success = await driver.executeScript<boolean>(function () {
      const selector = 'button[class*="styles_btn--success"], [class*="styles_btn--success"]';
      return Boolean(document.querySelector(selector));
    });
    return success
      ? { ok: true, reason: "紫鸟店铺 IP 检测通过。" }
      : { ok: false, reason: "紫鸟店铺 IP 检测未通过，已阻止进入 Amazon；请在紫鸟客户端检查店铺代理环境。" };
  } catch (error) {
    return { ok: false, reason: `紫鸟店铺 IP 检测失败，已阻止进入 Amazon：${error instanceof Error ? error.message : String(error)}` };
  }
}

export function isAmazonOperationsUrl(value: string) {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return /^(sellercentral|advertising)\.amazon\.(com|ca|co\.uk|de|fr|it|es|co\.jp)$/.test(hostname);
  } catch {
    return false;
  }
}

export function isAmazonAdsOperationsUrl(value: string) {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return /^advertising\.amazon\.(com|ca|co\.uk|de|fr|it|es|co\.jp)$/.test(hostname);
  } catch {
    return false;
  }
}

export function isAmazonMarketplaceOperationsUrl(value: string, marketplace = "Amazon US") {
  const domain = amazonMarketplaceDomain(marketplace);
  if (!domain) return false;
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return hostname === `sellercentral.amazon.${domain}` || hostname === `advertising.amazon.${domain}`;
  } catch {
    return false;
  }
}

export function isAmazonMarketplaceAdsUrl(value: string, marketplace = "Amazon US") {
  const domain = amazonMarketplaceDomain(marketplace);
  if (!domain) return false;
  try {
    return new URL(value).hostname.toLowerCase() === `advertising.amazon.${domain}`;
  } catch {
    return false;
  }
}

function amazonMarketplaceDomain(marketplace: string) {
  const normalized = String(marketplace || "").trim().toLowerCase();
  if (["amazon us", "us", "美国", "美站"].includes(normalized)) return "com";
  if (["amazon ca", "ca", "加拿大", "加拿大站"].includes(normalized)) return "ca";
  if (["amazon uk", "uk", "英国", "英国站"].includes(normalized)) return "co.uk";
  if (["amazon de", "de", "德国", "德国站"].includes(normalized)) return "de";
  if (["amazon fr", "fr", "法国", "法国站"].includes(normalized)) return "fr";
  if (["amazon it", "it", "意大利", "意大利站"].includes(normalized)) return "it";
  if (["amazon es", "es", "西班牙", "西班牙站"].includes(normalized)) return "es";
  if (["amazon jp", "jp", "日本", "日本站"].includes(normalized)) return "co.jp";
  return "";
}

async function collectKnownAmazonPages(driver: WebDriver, runId: string, runDir: string) {
  const pages: CapturedAmazonPage[] = [];
  const artifacts: AmazonRawArtifact[] = [];
  const missing: string[] = [];
  const targets = [
    { key: "listing", url: "https://sellercentral.amazon.com/myinventory/inventory" },
    { key: "inventory", url: "https://sellercentral.amazon.com/inventoryplanning/manageinventoryhealth" },
    { key: "ads", url: "https://advertising.amazon.com/cm/campaigns" },
    { key: "ads-reports", url: "https://advertising.amazon.com/reports" }
  ] as const;

  for (const target of targets) {
    try {
      await driver.get(target.url);
      await waitForDocumentReady(driver, 25_000);
      await driver.sleep(1_500);
      const page = await captureCurrentAmazonPage(driver);
      pages.push(page);
      const screenshotPath = path.join(runDir, `${target.key}-page.png`);
      fs.writeFileSync(screenshotPath, await driver.takeScreenshot(), "base64");
      artifacts.push(buildArtifact(runId, "screenshot", screenshotPath));
      if (/signin|login|challenge|verify/i.test(page.url)) {
        missing.push(`${target.key} 页面需要人工登录或二次验证：${page.url}`);
      }
    } catch (error) {
      missing.push(`${target.key} 页面读取失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { pages, artifacts, missing };
}

async function waitForDocumentReady(driver: WebDriver, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await driver.executeScript<string>("return document.readyState").catch(() => "");
    if (ready === "complete" || ready === "interactive") return;
    await driver.sleep(250);
  }
  throw new Error(`页面在 ${Math.round(timeoutMs / 1000)} 秒内未完成加载`);
}

async function captureCurrentAmazonPage(driver: WebDriver): Promise<CapturedAmazonPage> {
  const page = await driver.executeScript<Record<string, unknown>>(function () {
    const embedded = document.querySelector("script[data-tokenlink-amazon-data]");
    let embeddedData: Record<string, string> | null = null;
    if (embedded?.textContent) {
      try { embeddedData = JSON.parse(embedded.textContent); } catch { embeddedData = null; }
    }
    const roots = Array.from(document.querySelectorAll("table,[role='table'],[role='grid']")).slice(0, 20);
    const tables = roots.map((root) =>
      Array.from(root.querySelectorAll("tr,[role='row']")).slice(0, 600).map((row) =>
        Array.from(row.querySelectorAll("th,td,[role='columnheader'],[role='gridcell'],[role='cell']")).map((cell) => {
          const input = cell.querySelector("input") as HTMLInputElement | null;
          return (input?.value || cell.textContent || "").trim();
        }).filter(Boolean)
      ).filter((row) => row.length > 0)
    ).filter((table) => table.length > 1);
    return { url: location.href, title: document.title, embeddedData, tables };
  });
  return {
    url: String(page.url || await driver.getCurrentUrl()),
    title: String(page.title || ""),
    embeddedData: (page.embeddedData || null) as Record<string, string> | null,
    tables: (page.tables || []) as string[][][]
  };
}

async function collectVisibleAmazonPages(driver: WebDriver) {
  const pages: CapturedAmazonPage[] = [];
  const handles = await driver.getAllWindowHandles();
  for (const handle of handles.slice(0, 12)) {
    await driver.switchTo().window(handle);
    const url = await driver.getCurrentUrl().catch(() => "");
    if (!/amazon\./i.test(url)) continue;
    pages.push(await captureCurrentAmazonPage(driver));
  }
  return pages;
}

async function findBidEditor(driver: WebDriver, targetId: string, targetText: string) {
  const result = await driver.executeScript<Record<string, unknown>>(function (id: string, text: string) {
    const rows = Array.from(document.querySelectorAll("tr,[role='row']"));
    const identity = (row: Element) => `${row.textContent || ""} ${Array.from(row.attributes).map((item) => `${item.name}=${item.value}`).join(" ")}`.trim();
    const idMatches = id ? rows.filter((row) => identity(row).includes(id)) : [];
    const textMatches = text ? rows.filter((row) => (row.textContent || "").includes(text)) : [];
    const matching = idMatches.length > 0 ? idMatches : textMatches;
    const matchedBy = idMatches.length > 0 ? "target-id" : textMatches.length > 0 ? "target-text" : "none";
    const inputs = matching.length === 1 ? Array.from(matching[0].querySelectorAll("input")).filter((element) => {
      const input = element as HTMLInputElement;
      const descriptor = `${input.name} ${input.getAttribute("aria-label") || ""} ${input.getAttribute("data-testid") || ""}`.toLowerCase();
      return /bid|竞价/.test(descriptor) || input.type === "number";
    }) as HTMLInputElement[] : [];
    const rowButtons = matching.length === 1 ? Array.from(matching[0].querySelectorAll("button")) : [];
    const globalButtons = Array.from(document.querySelectorAll("button"));
    const submitButtons = rowButtons.concat(globalButtons)
      .filter((button, index, all) => all.indexOf(button) === index)
      .filter((button) => /save|apply|保存|应用|提交/i.test((button.textContent || "").trim()))
      .filter((button) => !(button as HTMLButtonElement).disabled && (button as HTMLElement).getClientRects().length > 0);
    return {
      matches: matching.length,
      inputs: inputs.length,
      value: inputs.length === 1 ? Number(inputs[0].value.replace(/[^0-9.-]/g, "")) : NaN,
      canSubmit: submitButtons.length === 1,
      submitControls: submitButtons.length,
      matchedBy
    };
  }, targetId, targetText);
  return {
    matches: Number(result.matches || 0),
    inputs: Number(result.inputs || 0),
    value: Number(result.value),
    canSubmit: Boolean(result.canSubmit),
    submitControls: Number(result.submitControls || 0),
    matchedBy: (["target-id", "target-text"] as const).includes(result.matchedBy as "target-id" | "target-text")
      ? result.matchedBy as "target-id" | "target-text"
      : "none" as const
  };
}

async function waitForBidValue(driver: WebDriver, targetId: string, targetText: string, expectedBid: number, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  let current = await findBidEditor(driver, targetId, targetText);
  while (Date.now() < deadline) {
    if (current.matches === 1 && current.inputs === 1 && Math.abs(current.value - expectedBid) <= 0.011) return current;
    await driver.sleep(500);
    current = await findBidEditor(driver, targetId, targetText);
  }
  return current;
}

export function listRecentCsvFiles(roots: string[], notBeforeMs: number) {
  const files: Array<{ path: string; mtime: number }> = [];
  for (const root of roots) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !/\.(csv|txt|tsv)$/i.test(entry.name)) continue;
      const filePath = path.join(root, entry.name);
      try {
        const stat = fs.statSync(filePath);
        if (stat.mtimeMs >= notBeforeMs) files.push({ path: filePath, mtime: stat.mtimeMs });
      } catch {
        // The browser can rename a completed download between directory scan and stat.
      }
    }
  }
  return files.sort((a, b) => b.mtime - a.mtime).map((item) => item.path).slice(0, 30);
}

export async function waitForAmazonReportFiles(
  roots: string[],
  notBeforeMs: number,
  requiredKinds: AmazonRawArtifact["kind"][],
  timeoutMs: number,
  pollMs = 500
) {
  const required = new Set(requiredKinds);
  const found = new Map<AmazonRawArtifact["kind"], string>();
  const observations = new Map<string, { size: number; mtimeMs: number }>();
  const deadline = Date.now() + Math.max(0, timeoutMs);
  do {
    for (const filePath of listRecentCsvFiles(roots, notBeforeMs)) {
      try {
        const stat = fs.statSync(filePath);
        const previous = observations.get(filePath);
        observations.set(filePath, { size: stat.size, mtimeMs: stat.mtimeMs });
        if (!previous || previous.size !== stat.size || previous.mtimeMs !== stat.mtimeMs) continue;
        const kind = classifyAmazonCsv(readTextFile(filePath));
        if (kind && required.has(kind) && !found.has(kind)) found.set(kind, filePath);
      } catch {
        // A file can still be locked or renamed while Amazon finishes the download.
      }
    }
    if ([...required].every((kind) => found.has(kind)) || Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, Math.max(10, pollMs)));
  } while (true);

  return {
    files: [...found.entries()].map(([kind, filePath]) => ({ kind, filePath })),
    foundKinds: [...required].filter((kind) => found.has(kind)),
    missingKinds: [...required].filter((kind) => !found.has(kind))
  };
}

function readTextFile(filePath: string) {
  const buffer = fs.readFileSync(filePath);
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString("utf16le");
  return buffer.toString("utf8").replace(/^\uFEFF/, "");
}

function tableToCsv(table: string[][]) {
  return table.map((row) => row.map(csvEscape).join(",")).join("\n");
}

function csvEscape(value: string) {
  const text = String(value || "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function mergeEmbeddedData(collection: AmazonBrowserCollection, data: Record<string, string>) {
  if (typeof data.listingCsv === "string") collection.listingCsv = data.listingCsv;
  if (typeof data.adCsv === "string") {
    collection.adCsv = data.adCsv;
    collection.targetingCsv = data.adCsv;
  }
  if (typeof data.campaignCsv === "string") collection.campaignCsv = data.campaignCsv;
  if (typeof data.targetingCsv === "string") {
    collection.targetingCsv = data.targetingCsv;
    collection.adCsv = data.targetingCsv;
  }
  if (typeof data.searchTermCsv === "string") collection.searchTermCsv = data.searchTermCsv;
  if (typeof data.inventoryCsv === "string") collection.inventoryCsv = data.inventoryCsv;
  if (typeof data.businessReportCsv === "string") collection.businessReportCsv = data.businessReportCsv;
}

function assignCsv(collection: AmazonBrowserCollection, kind: AmazonRawArtifact["kind"], csv: string) {
  if (kind === "listing") collection.listingCsv ||= csv;
  else if (kind === "ads" || kind === "ads-targeting") {
    collection.targetingCsv ||= csv;
    collection.adCsv ||= csv;
  } else if (kind === "ads-campaign") collection.campaignCsv ||= csv;
  else if (kind === "ads-search-term") collection.searchTermCsv ||= csv;
  else if (kind === "inventory") collection.inventoryCsv ||= csv;
  else if (kind === "business-report") collection.businessReportCsv ||= csv;
}

function csvForKind(collection: AmazonBrowserCollection, kind: AmazonRawArtifact["kind"]) {
  if (kind === "listing") return collection.listingCsv;
  if (kind === "ads" || kind === "ads-targeting") return collection.targetingCsv || collection.adCsv;
  if (kind === "ads-campaign") return collection.campaignCsv;
  if (kind === "ads-search-term") return collection.searchTermCsv;
  if (kind === "inventory") return collection.inventoryCsv;
  if (kind === "business-report") return collection.businessReportCsv;
  return undefined;
}

function buildArtifact(runId: string, kind: AmazonRawArtifact["kind"], filePath: string): AmazonRawArtifact {
  const bytes = fs.readFileSync(filePath);
  return {
    id: createHash("sha256").update(`${runId}:${filePath}`).digest("hex").slice(0, 32),
    runId,
    kind,
    filePath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    dataWindow: "Amazon source file",
    source: "ziniao-page",
    createdAt: new Date().toISOString()
  };
}

function missingMessage(kind: AmazonRawArtifact["kind"]) {
  if (kind === "business-report") return "未发现 Business Reports（Sessions/Page Views/Unit Session Percentage）。";
  if (kind === "ads" || kind === "ads-targeting") return "未发现 Amazon Ads Targeting 报表，竞价规则不会使用 Campaign/Search Term 数据替代。";
  if (kind === "ads-campaign") return "未发现 Amazon Ads Campaign 报表。";
  if (kind === "ads-search-term") return "未发现 Amazon Ads Search Term 报表，关键词资产库不会更新。";
  if (kind === "inventory") return "未发现库存报表。";
  return "未发现 Listing/Manage All Inventory 数据。";
}

function reportKindLabel(kind: AmazonRawArtifact["kind"]) {
  if (kind === "ads-campaign") return "Campaign";
  if (kind === "ads-targeting" || kind === "ads") return "Targeting";
  if (kind === "ads-search-term") return "Search Term";
  if (kind === "business-report") return "Business Reports";
  if (kind === "inventory") return "库存";
  if (kind === "listing") return "Listing";
  return kind;
}

function majorVersion(value?: string) {
  const match = String(value || "").match(/\d+/);
  return match ? Number(match[0]) : 0;
}
