# 亚马逊 AI 运营体检工作流 — 代码逻辑说明文档

> 版本：v1.0.0 ｜ 生成日期：2026-08-14
> 本文档用于说明项目整体结构、模块职责、数据流转与安全边界，供代码阅读与开源发布参考。

---

## 1. 项目定位

**亚马逊 AI 运营体检工作流（Amazon AI Ops Workflow）** 是一个本地桌面应用，面向亚马逊美站运营者：

- **只读采集**：通过紫鸟浏览器（WebDriver 调试端口）自动化采集 Amazon Seller Central / Ads 的 Listing、广告、库存、Business Reports 数据；
- **AI 诊断**：将采集数据交给 GPT-5.5（OpenAI 兼容中转站）做结构化诊断，输出推荐动作；
- **确定性守卫**：AI 输出必须经过本地"数据质量门禁 + 竞价守卫"双重复核，才允许**小步调价（单次 ≤10%）**写回广告竞价；Listing 提交、预算调整、否词等一律要求人工确认；
- **日报推送**：按计划生成运营日报，通过飞书机器人 Webhook 推送。

> 核心原则：**AI 只做分析，不直接操作店铺**。自动写回仅限"广告竞价小幅调整"，且必须通过全部本地守卫。

---

## 2. 技术栈

| 层 | 技术 | 说明 |
|---|---|---|
| 前端 | React 19 + Vite 7 + TypeScript | `src/`，SPA 单页应用 |
| 后端 | Node.js + Express 5 + TypeScript（tsx） | `server/`，监听 `127.0.0.1` |
| 存储 | better-sqlite3（WAL 模式） | `data/tokenlink.sqlite`，配置存 `app_settings` |
| 浏览器自动化 | selenium-webdriver | 连接紫鸟浏览器 debuggingPort |
| AI 接入 | openai SDK（OpenAI 兼容） | 支持中转站 baseURL，`MOCK_OPENAI` 可降级 mock |
| 消息推送 | 飞书 Webhook（HMAC-SHA256 签名） | 日报/告警 |
| 构建/测试 | tsc + vite + vitest | `npm run build` / `npm test` |

启动方式：`scripts/start-desktop.cmd` → `start-desktop.ps1` → 并行启动 Vite 前端与 tsx 后端。

---

## 3. 目录结构与模块职责

### 3.1 顶层

| 路径 | 职责 |
|---|---|
| `server/` | Express 后端全部逻辑 |
| `src/` | React 前端 |
| `scripts/` | 启动脚本（start-desktop / start-server / configure-ziniao / verify-database）、Claude 中转代理 |
| `data/` | SQLite 数据库、采集 runs、生成图片（运行时产物） |
| `dist/` | 前端构建产物 |
| `tests/` | 测试 |
| `README.md` | 项目说明 |

### 3.2 后端核心模块（server/）

| 文件 | 职责 | 关键导出 |
|---|---|---|
| `index.ts` | Express 入口，约 40 个 API 路由，安全中间件，60s 定时检查日报 | 各 `/api/*` 路由 |
| `db.ts` | SQLite 层（WAL、迁移、表结构、配置读写） | `db`、`getZiniaoConfig`、`getFeishuConfig` |
| `paths.ts` | 路径解析（项目根、data 目录、支持 `TOKENLINK_DATA_DIR` 覆盖） | `projectRoot`、`dataRoot`、`resolveDataPath` |
| `events.ts` | SSE 实时日志推送 | `emitEvent`、`listRecentEvents` |
| `workflowLogs.ts` | 日志持久化到 SQLite `workflow_logs` | `logWorkflow` |
| `workflowControl.ts` | 总控开关（`app_settings.workflow_control`），关闭时暂停调度与写操作 | `getWorkflowControl`、`isWorkflowControlEnabled` |
| `localRequestSecurity.ts` | 只允许本机（127.0.0.1/localhost）Origin 的写请求，拒绝 cross-site 突变 | `rejectCrossSiteMutation`、`isTrustedLocalOrigin` |
| `ziniaoService.ts` | 紫鸟 HTTP-JSON 接口封装（响应标准化） | `callZiniao`、`updateCore`、`applyAuth`、`getBrowserList`、`startStoreBrowser`、`pingZiniao` |
| `ziniaoSession.ts` | 紫鸟会话生命周期：连接→授权→启动店铺→Selenium attach→登录检查→断开；只读/写回模式管理 | `connectZiniaoSession`、`requireReadyZiniaoSession`、`requireWritableZiniaoSession` |
| `ziniaoConfig.ts` | 紫鸟配置规范化与脱敏 | `normalizeZiniaoConfig`、`toPublicZiniaoConfig` |
| `amazonBrowserExecutor.ts` | Selenium 执行层：attach 浏览器、IP 检测、Business Reports 下载、页面表格抓取、CSV 分类、竞价 DOM 写入（Shadow DOM + value setter + 截图审计）、写回预检 | `attachAmazonBrowser`、`collectAmazonPageData`、`classifyAmazonCsv`、`applyBidThroughAmazonPage`、`buildBidPagePreflight` |
| `amazonMonitor.ts` | **核心大脑（4392 行）**：采集编排、指标计算、规则分析、广告优化、竞价守卫 | `collectAmazonData`、`analyzeAmazonMonitor`、`optimizeAmazonAds`、`getAmazonMetrics`、`buildBidGuard` |
| `amazonDataQuality.ts` | 数据质量门禁：7 项检查 → 4 项能力（ready/limited/blocked） | `getAmazonDataQualityGate` |
| `amazonReadiness.ts` | 全链路就绪度体检（15+ 项检查 + 4 个能力画像） | `getAmazonWorkflowReadiness` |
| `amazonSnapshotSelection.ts` | 同日期多批次快照的"最新批次"选择 | `selectLatestSnapshotBatchPerDate` |
| `amazonWhatIf.ts` | What-if 模拟（改价/预算场景）与阻断检查 | `simulateAmazonWhatIf`、`buildAmazonWhatIfBlockers` |
| `amazonTrends.ts` | 销售/广告趋势分析 | `getAmazonTrends` |
| `amazonActionImpact.ts` | 动作影响预估（改价/否词/预算对指标影响） | `getAmazonActionImpacts` |
| `amazonAudit.ts` | 运营体检报告（9 大模块，AI 生成 + mock 兜底） | `runAmazonAudit` |
| `amazonKeywordOpportunities.ts` | Search Term 六类矩阵（收割/高ACOS/转化缺口/浪费词/低相关/观察） | `getAmazonKeywordOpportunities` |
| `amazonConversionRootCauses.ts` | 转化率根因候选 | `getAmazonConversionRootCauses` |
| `amazonListingCopy.ts` | Listing 文案生成 | `generateAmazonListingCopy` |
| `amazonReviewInsights.ts` | 评论洞察（买家痛点聚类） | `getAmazonReviewInsights` |
| `amazonDailyReport.ts` | 飞书日报：采集→GPT 诊断→日报生成→推送；失败重试退避（5/15/60 分钟，最多 3 次） | `runAmazonDailyReport` |
| `openaiService.ts` | OpenAI 客户端封装、mock 模式、错误分类 | `createProviderClient`、`testProviderConnection`、`classifyProviderError` |
| `providerConfig.ts` | AI 接口配置规范化与脱敏 | `normalizeProviderConfig`、`toPublicProviderConfig` |
| `feishuService.ts` | 飞书 Webhook 发送（HMAC-SHA256 签名、脱敏） | `sendFeishuText`、`buildFeishuSignature` |
| `taskRunner.ts` | 生图任务并发队列（原电商主图工作流遗留） | `runGenerationQueue` |
| `prompt.ts` | Prompt 组装（主图分析/生图规划，遗留模块） | `buildAnalysisPrompt`、`buildPlanPrompt` |
| `types.ts` | 全项目类型定义 | 1500+ 行类型 |
| `dateUtils.ts` / `defaults.ts` | 日期工具 / 默认配置 | — |

### 3.3 前端核心模块（src/）

| 文件 | 职责 |
|---|---|
| `App.tsx` | 应用外壳、路由与页面框架 |
| `AmazonMonitor.tsx` | **运营监控主页面（2363 行）**：就绪度面板、数据质量门禁、指标卡、诊断报告、动作执行（预览/应用）、日志流 |
| `AmazonAudit.tsx` | 运营体检报告页面（9 模块） |
| `AmazonListingCopy.tsx` | Listing 文案工作台 |
| `ZiniaoWorkflow.tsx` | 紫鸟工作流配置与连接管理 |
| `RuntimeControl.tsx` | 运行时控制（总控开关、调度） |
| `api.ts` | 全部后端 API 的 TypeScript 封装（472 行） |
| `types.ts` | 前端类型定义 |

---

## 4. 核心工作流与数据流转

### 4.1 端到端主链路

```
用户操作（前端）
  │  src/api.ts → fetch → 127.0.0.1:8787
  ▼
Express 路由（server/index.ts）
  │  安全中间件：仅本机 Origin、拒绝 cross-site 写请求
  ▼
服务模块
  ├─ 采集：amazonMonitor.collectAmazonData
  │      └─ ziniaoSession.requireReadyZiniaoSession（只读会话）
  │             └─ amazonBrowserExecutor（Selenium → 紫鸟浏览器 → Amazon 页面/报表下载）
  │                    └─ classifyAmazonCsv 按表头归类
  ├─ 存储：listing_snapshots / ad_target_snapshots / inventory_snapshots /
  │         business_report_snapshots（同一 runId 批次）
  ├─ 诊断：analyzeAmazonMonitor / optimizeAmazonAds
  │      └─ openaiService（GPT-5.5 中转站）→ recommendations 表
  ├─ 校验：amazonDataQuality.getAmazonDataQualityGate（7 项检查）
  │      └─ amazonReadiness.getAmazonWorkflowReadiness（就绪度）
  ├─ 执行：applyAmazonRecommendation
  │      └─ buildBidGuard（竞价守卫）→ applyBidThroughAmazonPage（DOM 写回 + 截图审计）
  └─ 日报：amazonDailyReport.runAmazonDailyReport
           └─ feishuService.sendFeishuText（Webhook 推送）
```

### 4.2 一次采集（collectAmazonData）内部流程

1. 校验会话：`requireReadyZiniaoSession()`（非 ready 直接拒绝）；
2. 生成 `runId`（UUID），作为本批次所有快照的关联键；
3. 按覆盖计划抓取：Listing 页 → 广告 Targeting → 库存 → Business Reports（下载 CSV 解析）；
4. 每类数据打上 `source: "ziniao-page"` 与 `collectedAt`；
5. 写入 `monitor_runs` 记录覆盖状态（coverageStatus / decisionReady / missingRequiredKinds）；
6. 触发 `emitEvent` 推送实时日志到前端 SSE。

### 4.3 竞价写回（applyBidThroughAmazonPage）安全流程

1. `buildBidPagePreflight` 页面预检：唯一目标行、唯一竞价输入框、唯一提交控件、页面竞价与快照一致；
2. `buildBidGuard` 本地守卫校验（见 §6.2）；
3. 通过后 DOM 写入（Shadow DOM 按钮点击 + value setter 注入竞价）；
4. 截图保存为审计证据，写入 `automation_actions` / `automation_action_claims`；
5. 效果冷却期内同 ASIN/关键词禁止重复动作。

---

## 5. 数据模型（SQLite 核心表）

| 表 | 用途 | 关键字段 |
|---|---|---|
| `monitor_runs` | 采集批次记录 | runId、storeId、coverageStatus、decisionReady、missingRequiredKinds |
| `listing_snapshots` | Listing 快照 | runId、storeId、asin、标题、价格、评分、source、collectedAt |
| `ad_target_snapshots` | 广告目标快照 | runId、storeId、campaign、target、bid、impressions、clicks、spend、adSales |
| `inventory_snapshots` | 库存快照 | runId、storeId、asin、可售数、在途、到岸成本 |
| `business_report_snapshots` | 销售报表 | runId、storeId、date、总销售额、订单数、转化率 |
| `recommendations` | AI/规则推荐动作 | 类型、状态（pending/applied）、守卫结果 |
| `automation_actions` | 自动动作审计 | 动作类型、runId、preview、执行结果、审计截图 |
| `automation_action_claims` | 动作幂等 claim | 唯一约束防重复执行 |
| `workflow_logs` | 全流程日志 | runId、phase、level、message |
| `ziniao_sessions` | 紫鸟会话状态 | status、read_only_mode、debuggingPort |
| `app_settings` | 配置（JSON） | provider / ziniao / feishu / workflow_control / amazon_monitor_config |

**runId 机制**：每次采集生成 UUID，四类快照 + 运行记录全部关联同一 runId，保证"数据来自同一次采集"可追溯、可校验。

---

## 6. 安全架构

### 6.1 网络安全

- 服务只监听 `127.0.0.1`；
- `rejectCrossSiteMutation`：POST/PUT/DELETE 请求的 Origin 必须为本机，`sec-fetch-site=cross-site` 一律 403；
- 配置 API 返回脱敏值（API Key 只显示 `sk-xxxx****`）。

### 6.2 数据质量门禁（amazonDataQuality）

7 项检查 → overall（ready/warning/blocked）：

1. 核心快照（Listing + Targeting + 库存 + Business Reports 齐全）
2. 采集覆盖（decisionReady）
3. 快照新鲜度（默认 36 小时）
4. 批次一致性（同一 runId）
5. 真实采集来源（`source === "ziniao-page"`）
6. 指标口径一致性（adSales ≤ totalSales）
7. 成本完整度（到岸成本 + 费用完整才能算利润）

4 项能力随之联动：**诊断 / What-if / 日报 / Live 竞价**，各自为 ready/limited/blocked。

### 6.3 自动竞价守卫（buildBidGuard）

- 阈值继承：ASIN → 店铺 → 全局逐级取更严值；
- 快照新鲜度 ≤36 小时；
- 批次一致性：runId 匹配；
- 动作幂等：`automation_action_claims` 唯一约束；
- 效果冷却：命中规则后冷却期内不重复动作；
- **单次调价幅度 ≤10%**；
- 连续 2 天命中规则才允许动作；
- 只读会话禁止写回：`requireWritableZiniaoSession()` 强制受控写回会话。

### 6.4 写操作边界

| 写操作 | 是否自动 | 条件 |
|---|---|---|
| 广告竞价调整 | 是（自动） | 全部守卫通过，单次 ≤10% |
| Listing 提交 / 改价 | 否 | 人工执行 |
| 预算调整 / 否词 | 否 | 人工确认 |
| 采购 / 申诉 / 合规 | 否 | 人工执行 |

---

## 7. API 路由清单（约 40 个）

| 分组 | 路由示例 | 说明 |
|---|---|---|
| 状态 | `GET /api/status` | 系统状态 |
| 就绪度 | `GET/POST /api/amazon/readiness[/check]` | 全链路体检 |
| 配置 | `GET/PUT /api/provider-config`、`/api/feishu/config`、`/api/ziniao/config`、`/api/settings`、`/api/amazon/monitor-config` | 各配置读写（返回脱敏） |
| 测试 | `POST /api/provider-test`、`/api/feishu/test`、`/api/ziniao/test` | 连通性测试 |
| 紫鸟 | `POST /api/ziniao/{start-client,update-core,apply-auth,browser-list}`、`/api/ziniao/session/{connect,disconnect}` | 紫鸟控制与会话 |
| 采集 | `POST /api/amazon/collect`、`GET /api/amazon/snapshots`、`/api/amazon/stores` | 采集与快照查询 |
| 指标 | `GET /api/amazon/metrics`、`/action-impacts`、`/inventory-forecast`、`/trends` | 指标与趋势 |
| 诊断 | `POST /api/amazon/analyze`、`/api/amazon/ad-optimizer` | 规则+AI 诊断 |
| 机会 | `GET /api/amazon/keyword-opportunities`、`/conversion-root-causes`、`/review-insights`、`/asin-diagnostics` | 机会矩阵/根因/评论 |
| What-if | `POST /api/amazon/what-if` | 场景模拟 |
| 动作 | `GET /api/amazon/recommendations`、`POST /api/amazon/actions/{id}/{preview,apply}` | 推荐动作预览/执行 |
| 日报 | `POST /api/amazon/daily-report/run`、`GET /api/amazon/daily-reports[/{id}]`、`POST .../{id}/send-feishu` | 日报生成与推送 |
| 日志 | `GET /api/events/recent`、`/api/amazon/runs/{id}/logs` | 实时日志与历史日志 |
| 体检 | `POST /api/amazon-audit/run` | 运营体检报告 |
| 文案 | `POST /api/amazon/listing-copy` | Listing 文案 |
| 总控 | `GET/PUT /api/workflow-control` | 总控开关 |
| 策略/成本 | `GET/PUT /api/amazon/policies`、`/api/amazon/sku-costs` | 指标阈值与 SKU 成本 |

---

## 8. 前端页面与后端对应关系

| 页面 | 主要调用 API | 功能 |
|---|---|---|
| AmazonMonitor | readiness、snapshots、metrics、analyze、ad-optimizer、recommendations、actions、what-if、events | 监控主工作台 |
| AmazonAudit | amazon-audit/run | 体检报告 |
| AmazonListingCopy | listing-copy | 文案生成 |
| ZiniaoWorkflow | ziniao/* | 紫鸟配置与会话 |
| RuntimeControl | workflow-control | 总控/调度 |

---

## 9. 遗留模块说明

- `taskRunner.ts`、`prompt.ts`、`src/` 下的主图生图相关代码（`/api/analyze`、`/api/plan`、`/api/generate`、`/api/tasks`、`/api/assets`）来自早期"电商主图 AI 工作流"，与亚马逊监控共用 DB 与配置层，属于**历史遗留能力**，不影响亚马逊主链路。

---

## 10. 开源发布注意事项（重要）

发布到 GitHub 前**必须**处理以下内容，否则会泄露真实账号数据与密钥：

| 风险项 | 位置 | 处理 |
|---|---|---|
| 浏览器登录态/密钥 | `.amazon-workflow-profile/`、`.app-profile/`（Chromium profile，含 Cookie/密码） | **禁止发布**，加入 .gitignore |
| 真实数据库 | `data/*.sqlite`（含 API Key、飞书 Webhook、紫鸟密码） | 已忽略，发布前再次确认 |
| 采集业务数据 | `data/amazon-runs/` | 加入 .gitignore |
| 运行日志 | 根目录 `*.log`、`data/server.*.log` | 加入 .gitignore |
| 临时文件 | `tmp_*.js`（tmp_index.js 等） | 删除或忽略 |
| 本地绝对路径 | README 中的 `D:\Amazon-AI-Workflow`、`D:\AI codex 知识库` | 改写为相对路径/通用描述 |
| 密钥示例 | `.env.example` | 保留（仅占位符），`.env` 必须忽略 |
| 构建产物 | `dist/`、`output/`、`outputs/` | 忽略 |
