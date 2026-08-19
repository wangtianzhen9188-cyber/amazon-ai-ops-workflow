# 亚马逊 AI 运营体检工作流

本地桌面启动工具，用于 Amazon ASIN 的运营体检和每日监控。当前界面只保留亚马逊相关流程：紫鸟 WebDriver 只读采集、Listing/广告/库存快照、GPT-5.5 中转站诊断、规则守卫、P0/P1/P2 行动清单和广告小步调价审计。

长期项目记忆与新任务恢复入口：`docs/workflows/amazon-ziniao-ai-ops.md`（仓库内）。该文件只记录主框架、硬边界、验证门槛和推进顺序；具体实现始终以当前代码与本 README 为准。

## 本地存储

- 唯一权威项目根目录：`<项目根目录>`（即仓库所在目录）。
- SQLite、采集原始文件、截图、生成图片、浏览器工作配置、构建产物、依赖和运行日志都保存在该目录下。
- 数据库位置：`<项目根目录>\data\tokenlink.sqlite`。
- Amazon 采集归档：`<项目根目录>\data\amazon-runs\<runId>\`。
- 所有运行时存储均以项目根目录为基准，不依赖启动命令的当前目录；上传、生成图片、日志、浏览器配置和构建产物都保存在项目根目录下。
- 如需显式覆盖数据目录，可设置 `TOKENLINK_DATA_DIR`；相对路径按项目根目录解析。
- 测试必须通过 `TOKENLINK_DB_PATH=:memory:` 使用内存数据库，不能读取或改写真实业务库。

## 桌面打开

双击桌面快捷方式：

```text
亚马逊AI运营体检工作流
```

也可以直接运行：

```bash
scripts/start-desktop.cmd
```

启动后会自动检查依赖和构建产物，启动本地服务，并用 Chrome/Edge 的应用窗口打开。默认优先使用 `8787`；如果该端口已被其他本地工具占用，会自动在 `8788-8797` 中选择可用端口，不会关闭其他服务。

```text
http://127.0.0.1:<实际端口>/
```

## 系统架构

![系统架构图](docs/assets/architecture.svg)

> 核心设计原则：**AI 只诊断、不越权**。所有"写操作"必须通过 8 层确定性规则守卫，数据 100% 本地存储。更多模块级说明见 [`docs/CODE-ARCHITECTURE.md`](docs/CODE-ARCHITECTURE.md)。

## 工作流

1. 紫鸟连接：配置客户端路径、端口、公司名、用户名和自动化成员密码。
2. 店铺采集：连接紫鸟本机 HTTP JSON 接口，获取店铺列表并启动选中店铺。
3. 采集快照：读取或导入 Listing、广告、库存数据，每次采集都保存历史快照。
4. AI/规则诊断：GPT-5.5 负责解释和建议，规则引擎负责判断是否允许自动动作。
5. GPT 广告优化：输出竞价怎么调、关键词怎么处理、预算/放量判断、Listing 转化率提升和 7 天执行节奏。
6. What-if 模拟：输入流量、CTR、广告 CVR 和 CPC 的相对变化，只做确定性场景测算，不触发任何写回。
7. ASIN 转化诊断：按 `storeId + ASIN + SKU` 聚合 Business Reports、Targeting、Listing、Buy Box、库存和成本，输出有分子/分母证据的根因信号。
8. 转化根因候选：把 Search Term 机会与 ASIN 诊断按店铺、ASIN、SKU 和窗口组合，区分数据、可用性、流量、点击、Listing 转化、利润与放量候选。
9. 库存预测：按逐日 Business Reports 与最新库存快照计算预测日销、覆盖天数、断货日、建议下单日和建议数量，采购动作始终人工确认。
10. 跨周期诊断：比较当前 7/14/30 天与上一等长周期，识别销售、花费、CTR、CVR、ACOS/TACOS 和利润趋势。
11. 就绪检查：分别确认 AI 诊断、紫鸟真实采集、Live 竞价和飞书日报是否满足前置条件。
12. 效果复盘：对已应用 Live 竞价使用调价前后等长完整日窗口，判断改善、稳定、恶化、待观察或受干扰。
13. 审计闭环：仅广告关键词/投放目标竞价可保守自动处理，其他动作和回滚必须人工确认。

## 采集覆盖与决策就绪

- `monitor_runs.status` 只表示采集流程本身是成功、失败或仍在运行，不再等同于数据完整。
- 报表覆盖必须由至少一条“可识别且非空”的数据行证明；只有表头、空白行或错误列名不会生成快照，也不会计入覆盖。
- Listing 需要 ASIN/SKU，Targeting 需要 Target ID/关键词，库存需要 ASIN+SKU，Campaign/Search Term 需要各自身份字段；Business Reports 可用 ASIN/SKU 或正式指标字段证明，合法的 `0` 指标不会被误删。
- 核心决策报表固定为 `Listing + Targeting + 库存 + Business Reports`；四类来自同一可追溯批次时，`decisionReady=true`。
- 完整运营覆盖还要求 `Campaign + Search Term`；缺少这两类时记录为 `coverageStatus=partial`，但不会错误阻断已经满足核心条件的竞价守卫。
- 缺少任何核心报表时，广告建议只能进入人工清单，规则引擎和执行前复检都会阻止自动竞价。
- 历史运行没有可验证覆盖证据时标记为 `unknown`，不会根据旧快照数量反推为完整。
- 日报、飞书消息、就绪检查和工作台都同时展示覆盖状态、核心决策状态与缺失报表。

## 结构化数据质量门禁

- 数据质量统一检查七项：核心快照、采集覆盖、快照新鲜度、批次一致性、真实采集来源、指标口径一致性和成本完整度；不再只依赖分散的文字提示。
- 四种能力分别给出 `ready / limited / blocked`：AI 诊断、What-if、日报和 Live 竞价。Listing + Targeting 可支持受限诊断，但 Live 竞价必须四类核心快照全部通过。
- 只有 Listing、Targeting、库存和 Business Reports 当前批次全部来自 `ziniao-page` 才满足 Live 来源要求；CSV、Sample、Manual 和历史未知来源只能用于受限诊断、日报或 Dry-run。
- Ads 销售额高于 Business Reports 总销售额是独立的口径阻断项，会同时阻断 What-if 和竞价执行前预检；成本不完整会限制利润推演并阻断自动加价。
- `GET /api/amazon/data-quality?storeId=<storeId>&windowDays=7|14|30` 返回结构化门禁。就绪检查、工作台、Amazon 日报、飞书正文和 SQLite 日报快照使用同一结果；旧日报没有该字段时按安全受限状态读取。

## 指标精度与成本完整度

- 产品成本占比、总成本占比和利润率分别判断可确认状态，不再用一个总开关同时隐藏；到岸成本完整时可单独展示产品成本占比，FBA/广告数据缺失时总成本与利润率仍标记“成本待补齐”。
- Amazon/FBA 费用按 SKU 逐行汇总：报表行有费用时使用报表值，没有时才使用该 SKU 的每件配置值，允许同一窗口混合两种来源且不漏算。
- Business Reports 有销售额但销量为 `0` 时视为口径缺失，不生成 `0%` 产品成本占比，也不允许总成本或利润率进入自动决策。

## 精准百分比与阈值

在“亚马逊每日监控闭环”里，百分比配置按实际百分数填写，例如 `30` 表示 `30%`，后端保存和计算时统一换算为 `0.30`。

- 成本上限：产品成本占比、广告成本占比、总成本占比超过设置值时标记为“超限”。
- 表现下限：点击率、转化率低于设置值时标记为“偏低/超限说明”。
- 精确计算：CTR=点击量/展示量，广告 CVR=广告订单/广告点击，Listing CVR=Units Ordered/Sessions，ACOS=广告花费/广告销售额，TACOS=广告花费/总销售额。
- 原子指标优先：Targeting/Search Term 报表中的 CTR、CPC、ACOS、ROAS 只保留在原始采集值中供审计；诊断、关键词分类、GPT 上下文和竞价规则统一从曝光、点击、花费、订单、广告销售额重新计算，避免导出舍入值或异常百分比污染决策。
- 阈值继承：广告优化报告、关键词资产和竞价守卫统一按 `ASIN 覆盖 -> 店铺覆盖（ASIN=*）-> 全局默认` 解析目标 ACOS、产品/广告/总成本、最低 CTR/CVR 和单次竞价上限；报告证据同时显示实际值与生效阈值。
- 聚合阈值：店铺精准指标、Amazon/飞书日报、What-if 和跨周期趋势统一使用店铺覆盖（`ASIN=*`）；单个 ASIN 的专属阈值只约束该 ASIN 的诊断和目标级广告决策，不会污染全店汇总。
- 阈值可见性：工作台可配置上述全部 ASIN/店铺百分比，并展示已保存覆盖值；重复保存同一 `storeId + ASIN` 会更新该覆盖项。
- 成本口径：产品成本占比=销量×SKU 到岸成本/总销售额；总成本占比=(产品成本+广告花费+Amazon/FBA 费+其他已知成本)/总销售额；利润率=(总销售额-完整成本)/总销售额。
- 完整度守卫：只有 Business Reports、Amazon Ads、全部 SKU 到岸成本和 Amazon/FBA 费均完整时，才显示产品成本占比、总成本占比、安全竞价上限和利润率。缺少任一项时显示“成本待补齐”，不得用毛利率估算冒充精确结果，也不得据此自动加价。
- 窗口一致性守卫：同一完整日窗口中广告销售额不得高于总销售额；一旦出现该情况，系统标记 Ads 与 Business Reports 的窗口/归因口径不一致，禁止用于自动决策和 What-if 推演。
- What-if 边界：四项输入限制为 `-90%` 到 `+200%`。完整成本下沿用基线非广告成本率；成本不完整时不输出场景利润率和总成本率；曝光、点击、订单、CPC 或销售额基线无效时只显示阻断原因，不展示推演表格。
- 趋势口径：当前 7 天对前 7 天、当前 14 天对前 14 天、当前 30 天对前 30 天，窗口相邻且不重叠；统一排除归因延迟日。相对变化达到 15% 才形成常规趋势信号，严重销售下降阈值为 30%；CTR、CVR、ACOS、TACOS 仍同时受用户配置阈值约束。
- 趋势边界：缺少任一期、Ads 与 Business Reports 窗口冲突或指标不可计算时标记“数据不足”；趋势只进入人工任务和日报，不授予竞价、预算、否词或 Listing 自动执行资格。
- ASIN 诊断口径：Listing CVR、广告 CTR/CVR、ACOS、TACOS、产品成本率、总成本率和利润率按同一完整日窗口、同一 ASIN/SKU 计算；每条超限信号包含公式分子、分母、实际值和当前 ASIN/店铺阈值。
- ASIN 诊断边界：少于 30 个 Sessions 不判定 Listing CVR 异常；缺少 Business Reports、Targeting、Listing、库存、到岸成本或 Amazon/FBA 费用时显示缺失项。数据冲突或成本不完整时不输出精确利润率，也不授予自动执行资格。

## Search Term 关键词机会矩阵

- 每次采集把 Search Term 原始行标准化保存到 `amazon_search_term_snapshots`。矩阵只分析当前店铺最新可追溯 `runId`，不把旧批次与新批次混合。
- 同一 `ASIN + SKU + 归一化搜索词` 可跨 Campaign、Targeting 聚合；CTR、广告 CVR、CPC、ACOS、ROAS全部从曝光、点击、花费、订单和广告销售额重新计算。
- 同一批次出现多个报表日期窗口时只选择行数最多的主窗口，其他行记录为 `excludedRows` 并把完整度标为 `partial`，避免重叠窗口重复汇总。
- 确定性分类为收割候选、高 ACOS、转化缺口、浪费词、低相关和继续观察；阈值按 `ASIN -> 店铺（ASIN=*）-> 全局` 继承，每条结果展示实际指标、生效阈值、证据、优先级和置信度。
- 所有矩阵动作固定 `requiresHumanConfirmation=true`、`autoApplyAllowed=false`。系统不自动建词、否词、改预算、改 Listing、暂停活动，也不能借关键词矩阵绕过既有竞价守卫。
- 工作台展示六类统计和最多 12 条详细结果；宽表只在面板内部滚动。日报和飞书保存矩阵摘要与人工行动项，旧日报缺少矩阵字段时安全回退为空矩阵。

## 转化根因候选矩阵

- `GET /api/amazon/conversion-root-causes?storeId=<storeId>&windowDays=7|14|30` 组合当前店铺最新 Search Term 机会与同窗口 ASIN 诊断。身份优先按 `storeId + ASIN + SKU` 精确匹配；只有一侧 SKU 缺失且候选唯一时才允许 ASIN 回退，禁止不同变体互相归因。
- 分类固定为数据缺口、可用性阻断、流量相关性、点击缺口、Listing 转化缺口、利润压力、人工放量候选和继续观察；Listing、Buy Box 或库存阻断优先于漏斗后续判断。
- Search Term 与 ASIN 诊断窗口不一致时标记为 `mixed/partial`，不得输出确定性归因。没有 Search Term 时可生成带缺失证据的 ASIN 级候选，不伪装成完整闭环。
- Review/Q&A 尚未进入持久化每日监控，因此模块明确命名为“根因候选”；Listing 转化候选置信度最高为 `medium`，并要求人工核对买家原话。
- 全部候选固定 `requiresHumanConfirmation=true`、`autoApplyAllowed=false`。系统不自动改 Listing、主图、价格、Coupon、预算、否词、库存或 Review，也不因根因矩阵新增竞价自动资格。
- 工作台随 7/14/30 天窗口联动刷新，切换或隐藏店铺时清空旧结果。日报保存到 `amazon_daily_reports.conversion_root_causes_json`，飞书正文展示摘要、证据缺口和人工任务；旧日报安全回退为空候选矩阵。

## 库存预测口径

- 预测窗口支持 7/14/30 天，默认接口窗口为 14 天；使用 Amazon US 店铺时区完整业务日，并按日期选择最新单一 Business Reports 批次，避免同日重复快照放大销量。
- 预测日销取 `库存快照报告日销`、`窗口平均日销`、`最近 7 天平均日销` 三者中的最大有效值；销量加速时使用更保守的近期需求。
- 可售覆盖天数 = `available / forecastDailyDemand`；总覆盖天数 = `(available + inbound) / forecastDailyDemand`。
- 默认安全库存为 14 天；目标覆盖天数 = `leadTimeDays + 14`；建议补货量 = `ceil(max(0, forecastDailyDemand × 目标覆盖天数 - available - inbound))`。
- 可售覆盖不超过补货周期时为 P0；进入补货安全期或总覆盖超过 120 天时为 P1；其余为 P2。缺少有效日销或补货周期时为 UNKNOWN，不生成虚假断货日、下单日或数量。
- 每个 SKU 同时返回观察天数、销量趋势、置信度、证据和缺失项。所有预测都固定 `requiresHumanConfirmation=true`，日报和飞书只发送建议，不创建采购单或提交补货计划。

紫鸟配置也可以用脚本写入当前本机服务：

```bash
scripts/configure-ziniao.cmd
```

脚本会保存客户端路径、公司名、自动化成员账号和密码，然后调用 `/api/ziniao/test` 测试本机紫鸟 HTTP 服务是否可访问。

客户端路径按紫鸟版本填写：V5 常见为 `starter.exe`，V6 常见为 `ziniao.exe`。示例路径：

```text
C:\Users\Public\SuperBrowser\starter.exe
```

## AI 接口

没有配置 API Key 时会使用测试模式跑通流程。需要真实模型时，可以在应用里的 `AI 接口` 模块填写 OpenAI-compatible 接口：

```text
Base URL: https://api.openai.com/v1
API Key: sk-...
Text Model: gpt-5.5
Image Model: gpt-image-2
```

也可以用本地脚本写入当前桌面服务：

```bash
scripts/configure-relay.cmd
```

脚本会提示输入中转站 Base URL 和 API Key，并保存到本机 SQLite；默认会调用 `/api/provider-test` 做一次连接测试。

也可以复制 `.env.example` 为 `.env` 并填写：

```env
OPENAI_API_KEY=你的Key
OPENAI_BASE_URL=https://你的中转站域名/v1
OPENAI_TEXT_MODEL=gpt-5.5
OPENAI_IMAGE_MODEL=gpt-image-2
PORT=8787
MOCK_OPENAI=false
```

接口配置保存到本机 SQLite，API Key 不返回给前端展示。所有中转站调用统一使用 120 秒超时和最多 2 次 SDK 重试；鉴权、权限、限流、模型/路径、请求格式和临时上游故障会被分类为不含密钥的中文日志。AI 调用失败可以回退本地规则，但必须在运行日志中留下明确原因。

## 自动化边界

- 允许：广告关键词/投放目标竞价小步调价。
- 限制：单次调价不超过 10%，连续 2 天命中同一规则才允许，默认 `dry-run` 只写审计日志。
- 动作幂等：同一 `sourceSnapshotId + ruleCode` 每种执行模式只允许一次。已完成 Dry-run 的快照可在人工复核后升级一次 Live；出现 `applied`、`verification_failed`、`blocked` 或 `failed` 后必须重新采集和分析，禁止重复提交。
- 目标级冷却：同一广告目标上一轮 Live 调价为 `pending`、`degraded` 或 `confounded` 时，即使出现新快照也不能再次自动调价；只有 `improved` 或 `stable` 才解除效果观察冷却，并继续接受全部既有守卫校验。
- 资产幂等：关键词资产按 `storeId + ASIN + keyword + type + source` 本地去重并更新证据，重复分析和重复日报不会扩大资产数量。
- 快照新鲜度：默认有效期 36 小时，可在监控配置中设置为 1-168 小时。广告快照过期时禁止任何自动调价；Listing、库存或 Business Reports 过期时禁止自动加价，降价仍必须使用新鲜广告快照。执行前会再次校验，过期数据只生成需要人工确认的 `SNAPSHOT_STALE` 行动项。
- 采集批次一致性：Listing、Targeting、库存和 Business Reports 快照都会保存本次任务 `runId`。自动降价要求广告快照批次可追溯；自动加价还要求三类支撑数据与广告来自同一次采集。旧数据无批次标识或跨批次拼接时生成 `SNAPSHOT_BATCH_MISMATCH`，Live 写回直接阻断。
- 禁止：自动改 Listing、广告预算、否词、价格、采购、合规、申诉、品牌备案。
- 强制人工确认：账号安全、验证码、价格、预算、否词、库存采购、页面提交、合规材料。

## 竞价效果复盘

- `GET /api/amazon/action-impacts?storeId=<storeId>` 只读汇总已成功应用的 Live 竞价动作；Dry-run、失败动作和竞价未变化的记录不进入效果结论。
- 调价后从动作日的下一完整业务日开始取数，调价前后使用连续、等长窗口；最少后置天数为 `max(2, requireConsecutiveDays)`，单侧最长 7 天，并排除尚未稳定归因的日期。
- 复盘重新汇总曝光、点击、花费、订单和广告销售额，展示 CTR、广告 CVR、ACOS、ROAS、日均花费、日均销售额和日均订单；比例相对变化与百分点变化分开显示。
- 数据不足标记为 `pending`；窗口内竞价再次变化标记为 `confounded`；其余结论为 `improved / stable / degraded`，不把受干扰结果错误归因给单次动作。
- 所有效果结论固定 `requiresHumanConfirmation=true`、`autoRollbackAllowed=false`。恶化时只生成带证据的人工回滚建议，系统不自动回滚，也不因复盘结论自动再次调价。
- 冷却规则码为 `ADS_ACTION_IMPACT_PENDING / DEGRADED / CONFOUNDED`，统一强制 `allowAutoApply=false`、`requiresHumanConfirmation=true`。建议生成、本地广告优化、普通预检、页面预检和最终提交前都会重新读取最新动作与快照；GPT 返回内容不能解除本地冷却。
- 动作绑定的源广告快照会被强制回填到复盘数据，不受普通广告快照列表上限影响；同一天存在多个动作时按实际应用时间选择最新动作。

## 新增接口

```text
GET  /api/feishu/config
PUT  /api/feishu/config
POST /api/feishu/test
POST /api/amazon/collect
GET  /api/amazon/stores
PUT  /api/amazon/active-store
PUT  /api/amazon/stores/:storeId/archive
GET  /api/amazon/readiness
POST /api/amazon/readiness/check
GET  /api/amazon/data-quality?storeId=<storeId>&windowDays=7|14|30
GET  /api/amazon/snapshots
POST /api/amazon/analyze
POST /api/amazon/ad-optimizer
POST /api/amazon/daily-report/run
GET  /api/amazon/daily-reports
GET  /api/amazon/daily-reports/:id
POST /api/amazon/daily-reports/:id/send-feishu
GET  /api/amazon/recommendations
POST /api/amazon/actions/:id/apply
GET  /api/amazon/monitor-config
PUT  /api/amazon/monitor-config
GET  /api/ziniao/state
GET  /api/ziniao/workflow
POST /api/ziniao/test
POST /api/ziniao/browser-list
POST /api/ziniao/session/connect
GET  /api/ziniao/session
POST /api/ziniao/session/disconnect
GET  /api/amazon/metrics?windowDays=7|14|30
GET  /api/amazon/action-impacts?storeId=<storeId>
GET  /api/amazon/inventory-forecast?storeId=<storeId>&windowDays=7|14|30
GET  /api/amazon/keyword-opportunities?storeId=<storeId>
GET  /api/amazon/conversion-root-causes?storeId=<storeId>&windowDays=7|14|30
GET  /api/amazon/asin-diagnostics?storeId=<storeId>&windowDays=7|14|30
GET  /api/amazon/trends?storeId=<storeId>
POST /api/amazon/what-if
GET  /api/amazon/policies
PUT  /api/amazon/policies
GET  /api/amazon/sku-costs
PUT  /api/amazon/sku-costs
POST /api/amazon/actions/:id/preview
GET  /api/amazon/runs/:id/logs
```

店铺浏览器只能通过 `POST /api/ziniao/session/connect` 启动。该入口统一执行内核更新、授权、店铺匹配、IP 检测、Selenium 绑定、权限记录和重复连接守卫；不提供绕过会话状态机的独立 `startBrowser` HTTP 接口。

`POST /api/amazon/actions/:id/preview` 可传 `{ "deep": true }` 执行只读页面预检。Live 写回必须确认当前为 Amazon Ads 操作页、目标行唯一、竞价输入唯一、保存/应用控件唯一且页面竞价仍等于快照原值；预检不通过只写日志，不改页面。

## 店铺隔离与数据来源

- 每次成功采集都会给店铺记录来源：`ziniao-page`、`csv`、`sample` 或 `manual`，并保存最近采集时间；无法追溯的旧记录显示为 `unknown`，不会伪装成真实紫鸟数据。
- 快照、指标、建议、广告优化和日报都按同一个 `storeId` 查询。切换店铺后，其他历史店铺的数据不会混入当前销售额、广告成本或转化率。
- 紫鸟真实会话处于连接、采集、执行或等待登录状态时，当前店铺会被锁定；必须先断开会话才能切换或隐藏该店铺。
- `PUT /api/amazon/stores/:storeId/archive` 请求体为 `{ "archived": true|false }`。隐藏是非破坏性操作，只从日常选择器移除店铺，快照、建议、日报和审计记录全部保留，可随时恢复。
- Sample 固定写入 `amazon-us-demo`；紫鸟采集失败不会回退 Sample，CSV 和 Sample 都必须由用户明确选择。
- Sample、Manual 和 CSV 快照只允许诊断与 Dry-run；Live 竞价必须基于当前店铺本轮 `ziniao-page` 真实采集快照，并再次校验店铺会话、快照批次和页面原竞价。
- 同一个紫鸟店铺窗口一次只允许一个采集或写回任务；只有 `ready` 状态能开始新操作，`collecting`、`executing` 和 `closing` 状态的并发请求会被服务端拒绝。
- 工作台刷新时先独立读取店铺上下文，再并行读取配置、快照、建议、日报、指标、库存预测、关键词机会矩阵、转化根因候选、ASIN 诊断、趋势、竞价效果复盘、成本、阈值和就绪状态；切换或隐藏店铺会先清空旧矩阵。每个模块有 10 秒 UI 超时，单模块失败只显示“部分刷新”和具体模块，不会让其他模块永久停在“读取中”。

## 飞书日报

第一版使用飞书自定义机器人 Webhook 群消息：
- Webhook URL 和签名密钥只保存到本机 `data/tokenlink.sqlite`，前端只返回掩码。
- 手动按钮可执行“采集 -> GPT-5.5 综合诊断 + 本地规则广告优化 -> 生成日报 -> 飞书推送”。日报只发起一次 GPT 诊断请求，广告竞价、成本阈值和自动资格始终由本地确定性规则计算；独立“AI 广告优化”接口仍可按需调用 GPT。
- 新日报把竞价效果复盘保存到 `amazon_daily_reports.action_impact_json`，飞书正文展示改善、稳定、恶化、待观察、受干扰统计，以及最多 5 条前后窗口、ACOS 变化和人工建议；旧日报缺少该内容时按空复盘安全读取。
- 新日报把 Search Term 矩阵保存到 `amazon_daily_reports.keyword_opportunities_json`，飞书正文展示分类统计和最多 5 条人工建议；旧日报缺少该字段时按空矩阵安全读取。
- 新日报把转化根因候选保存到 `amazon_daily_reports.conversion_root_causes_json`，飞书正文展示分类统计、最多 5 条人工建议和 Review/Q&A 等证据缺口；旧日报缺少或损坏该字段时按空候选矩阵安全读取。
- 复盘为 `degraded` 或 `confounded` 时进入 P1/P2 人工行动清单，`allowAutoApply=false`、`requiresHumanConfirmation=true`；日报和飞书都不能触发自动回滚或再次调价。
- 日报自动加入 7/14/30 天跨周期 P0/P1/P2 信号；趋势建议只进入人工行动清单，`allowAutoApply` 固定为 `false`。
- 自动日报由本地服务每 60 秒检查一次发送时间；同一天只生成一份自动日报，不会因推送重试重复采集或生成日报。
- 只有网络中断、超时、HTTP 429 和 HTTP 5xx 会进入自动重试，最多 3 次，退避间隔为 5/15/60 分钟。
- 紫鸟登录、验证码、IP 检测、驱动版本、空数据和配置错误属于阻断错误，不会盲目重试；竞价写回从不由日报调度器重试。
- 飞书发送失败不会阻断本地日报保存，日报会标记为 `send_failed` 或 `not_configured`。

## 验证命令

```bash
npm test
npm run build
npm run verify:database
```

`verify:database` 检查 SQLite 完整性、动作归档迁移、日报采集覆盖/效果复盘/关键词矩阵/转化根因字段、Search Term 快照表与索引、关键词唯一索引和重复组，不输出接口密钥或业务明细。需要验证副本时，可通过 `TOKENLINK_DB_PATH` 指向副本数据库。

截至 2026-07-29，完整工程通过 `207/207` 自动化测试、生产构建和 SQLite `integrity=ok` 校验；转化根因候选已贯穿纯规则构建器、服务接口、工作台、Amazon/飞书日报、SQLite 持久化和旧日报兼容。隔离内存服务已验证采集、根因接口、日报生成与重新读取；正式 D 盘服务重启后，新接口对当前活动店铺返回仅人工确认候选。Codex in-app Browser 在 `1440 x 900` 和 `390 x 844` 视口验证无页面级横向溢出、控制台无警告或错误，`1180px` 宽表只在面板内部滚动，14 天窗口联动和日报历史根因摘要正常。以上证明本地工程闭环，不代表紫鸟授权、Amazon 实店写回或飞书真实送达已经验收。

当前历史店铺 `optimizer-store` 的运行态证据为：Ads 销售额 `780.00` 高于 Business Reports 总销售额 `649.95`，成本为 `partial`，快照过期且来源不可确认为 `ziniao-page`。系统因此显示 AI 诊断受限、What-if 阻断、日报受限、Live 竞价阻断；这些历史记录保留用于证明守卫生效，不删除、不改写。

同日完成紫鸟本机层审计：已找到本机客户端，`127.0.0.1:1888` WebDriver 服务可达，中转站深度连接测试通过。就绪检查现已把“客户端存在”“账号字段完整”“本机服务可达”“Amazon 会话就绪”拆成独立检查；当前仍缺紫鸟公司名和专用自动化成员用户名，Amazon 会话为 `idle`，飞书 Webhook 未配置。因此只能确认本机连接基础层可用，不能声明紫鸟授权、Amazon 实店采集、竞价写回或飞书送达已跑通。

Amazon US 单店边界已升级为后端硬守卫：紫鸟店铺选择只接受官方 `siteId=1` 或明确标记为 Amazon US 的店铺，显式传入 UK/DE/CA 等店铺 ID 也会被拒绝，不再退回任意 Amazon 店铺。Selenium 登录检查、真实采集入口和 Amazon Ads 页面写回预检都会按会话站点复核域名；非 `.amazon.com` 的 Seller Central / Ads 页面不能进入美站采集或写回链路。

## 真实店铺验收门槛

在以下六步全部留下可核对证据前，只能声明“本地工程闭环通过”，不能声明“紫鸟/Amazon 实店闭环已跑通”：

1. 补齐紫鸟公司名、专用自动化成员和目标 Amazon US 店铺，完成 `updateCore -> applyAuth -> getBrowserList -> startBrowser`，并通过 `ipDetectionPage`。
2. 以只读会话连接 Selenium，人工完成 Amazon 登录/二次验证；读取一条真实 Listing、库存和带明确单日 `Date` 的 Business Reports。
3. 在“辅助 Ads 导出”模式中导出并识别 Campaign、Targeting、Search Term，确认六类报表归入同一个 `runId`，核心决策与运营覆盖均就绪。
4. 为验收 ASIN 补齐到岸成本和 Amazon/FBA 单件费用，人工核对销售额、广告销售额、花费、CTR、广告 CVR、Listing CVR、ACOS、TACOS、成本率和利润率的分子/分母。
5. 先完成一条 Dry-run；人工复核后重新以受控写回会话连接，只对同一快照执行一条不超过配置上限且绝不超过 10% 的竞价调整，并核对修改前截图、修改后截图、页面回读和动作审计。
6. 配置飞书机器人后发送一份真实数据窗口日报，确认本地日报保存、飞书送达、P0/P1/P2、缺失数据、阈值超限和执行结果一致。

## 项目沉淀与操作边界

本项目定位为本地桌面可打开的亚马逊运营工作流，不是单纯网页工具。交付时需要同时确认桌面入口、启动脚本、接口闭环、运行日志和浏览器验收。

核心架构：
- 前端：React + Vite + TypeScript。
- 后端：Node.js + Express。
- 本地数据：SQLite + `data/` 文件夹。
- 关键模块：紫鸟 WebDriver、Amazon Listing/广告/库存采集、GPT-5.5 中转站诊断、规则守卫、飞书日报、审计日志。

总控规则：
- 总控状态保存到 SQLite `app_settings`，重启后不丢失。
- 总控开启时，自动日报和允许范围内的执行类动作可以运行。
- 总控关闭时，暂停定时日报和执行类动作。
- 总控关闭不影响只读查看、配置保存、日志查看和手动数据检查。
- 相关接口：`GET /api/workflow-control`、`PUT /api/workflow-control`。

日志规则：
- 运行日志必须来自真实后端事件，不做假 UI。
- 后端统一用 `emitEvent()` 写入事件。
- `/api/events` 负责 SSE 实时日志。
- `/api/events/recent` 从 SQLite `workflow_logs` 回放最近日志，服务重启后仍可追溯。
- 前端启动时先拉最近日志，再订阅 SSE；顶部展示最近日志，展开后显示更多。

自动化边界：
- 允许自动执行的第一版范围仅限广告关键词/投放目标竞价小步调整。
- 紫鸟会话权限会持久化并由后端强制校验；只读会话只能采集，Live 写回必须断开后以“受控写回”权限重新连接。
- 自动动作必须经过确定性规则校验，不能直接采用 GPT 建议。
- 自动动作使用源快照级 one-shot claim；前端只展示当前 `open` 建议，历史建议和执行终态统一从审计日志查看。
- Live 动作的修改前/后截图同时绑定 `runId + actionId + target`，同一投放目标后续再次调整不会覆盖历史动作证据。
- Live 动作的效果复盘只生成证据和人工回滚建议；系统不自动回滚，不授予 GPT 回滚或再次调价权限。
- GPT 可以补充问题解释、证据和影响，但自动资格、原竞价和目标竞价必须由本地规则覆盖，GPT 返回值无权改写。
- 禁止自动修改 Listing、广告预算、否词、价格、库存采购、合规、申诉、品牌备案等高风险动作。
- 涉及账号安全、验证码、价格、预算、采购、合规和页面提交的动作必须人工确认。
- 本地服务只接受 `localhost / 127.0.0.1 / ::1` 页面来源；外部网页发起的跨站写请求统一返回 `403`，命令行和本机同源桌面入口不受影响。

验证标准：
- 代码改动后必须运行 `npm test` 和 `npm run build`。
- `npm test` 必须通过 `TOKENLINK_DB_PATH=:memory:` 使用隔离数据库，禁止读取或改写本机 `data/tokenlink.sqlite` 中的真实接口、店铺和密钥配置。
- 桌面工具改动后需要重启本地服务并做接口烟测。
- 前端关键交互需要用 Codex in-app Browser 验收：控件可见、点击有效、日志追加、控制台无错误。
- 浏览器或网络问题只做只读诊断，不修改系统代理、DNS、VPN、防火墙、hosts 或证书。

敏感信息：
- 中转站 API Key、飞书 Webhook、紫鸟密码、Amazon 登录信息不得写入 README、前端代码、日志或长期记忆。
- 只沉淀配置方式、接口边界和验证方法，不沉淀密钥原文。

## 外部参考与演进原则

已核对的参考资料：
- 紫鸟官方 WebDriver 文档与 [`ziniao-open/ziniao_webdriver_demo`](https://github.com/ziniao-open/ziniao_webdriver_demo)：确认 `updateCore`、`siteId=1`、`debuggingPort`、内核目录 `webdriver.exe` 和 Amazon Business Reports 示例。
- [`denisneuf/python-amazon-ad-api`](https://github.com/denisneuf/python-amazon-ad-api)：用于规划未来 Amazon Ads API 连接器，重点参考 marketplace/profile 隔离、异步报表状态轮询和限流处理。
- [`amzn/selling-partner-api-samples`](https://github.com/amzn/selling-partner-api-samples)：用于未来 SP-API Listing、库存和报表连接器；示例代码只作学习，生产接入仍需独立安全与回归测试。
- [`whitebox-co/amazon-ads-api`](https://github.com/whitebox-co/amazon-ads-api)：参考 Amazon Ads 客户端的限流水位、最大并发、最小请求间隔和有限重试设计；具体阈值必须按真实账号/接口响应配置，不能照搬第三方默认值。
- 妙手开放平台 Apifox 文档：只参考 HMAC 签名时效、限流分级和错误分类，不把妙手接口当作紫鸟或 Amazon API。

当前实现原则：
- 紫鸟真实采集失败时不得静默回退样例；CSV 和 Sample 必须显式选择。
- CSV 导入区默认保持空白，只有 Listing、Targeting、库存和 Business Reports 四类核心报表全部存在时才允许采集，避免把界面演示数据误标为真实 CSV 来源。
- 紫鸟 `startBrowser` 后必须先通过返回的 `ipDetectionPage` 检查；缺少检测页或未出现官方成功标记时立即关闭 Selenium 会话并阻断 Amazon 采集/写回。
- 自动竞价只使用 Amazon US 店铺时区中的完整归因日；同日重复快照、缺失自然日和不同竞价规则不算同一个连续周期，连续天数必须命中同一规则。
- 报表业务日期和采集时间分别守卫：`dataLagDays` 排除尚未稳定归因的业务日期，`maxSnapshotAgeHours` 阻止过期采集结果参与 Live 竞价，两者不能互相替代。
- 新鲜不等于一致：即使四类快照都在有效期内，只要 `runId` 不同，也不能组合成自动加价依据；必须重新执行一次完整采集。
- 建议不跨采集批次复用：广告目标产生更新快照后，即使竞价原值没有变化，旧建议也会失效；必须基于最新 ACOS、CVR、库存和成本重新分析。
- Amazon Ads 按 Campaign、Targeting、Search Term 三类报表隔离：Campaign 只做活动层核对，Targeting 才形成竞价快照，Search Term 生成关键词资产、六类机会矩阵和人工动作候选，不参与自动写回。
- 每次采集把店铺、来源、报表覆盖、关键词资产数量写入 `monitor_runs`；Search Term 资产关联 `storeId + runId` 保存，页面刷新或服务重启后仍可查看。
- CSV/紫鸟导入必须包含明确的单日 `Date` 才能参与连续天数判断；只有 Start Date/End Date 的区间报表仅用于诊断，禁止自动调价。
- Business Reports 同样必须包含明确的单日 `Date` 才能进入 7/14/30 天店铺指标、ASIN 转化率、成本率和利润率计算；无日期报表保留原始行与采集审计，但不以采集日冒充业务日期。
- 紫鸟/CSV 采集兼容 Amazon 原生 Merchant Listings 与 FBA Inventory 列名，包括 `item-name`、`seller-sku`、`asin1`、`afn-fulfillable-quantity`、`afn-reserved-quantity` 和三类 `afn-inbound-*`；`.csv` 与制表符分隔的 `.txt/.tsv` 都按表头自动解析。
- 工作台 CSV 兜底提供 Listing、Targeting、库存、Business Reports 四类核心入口，以及 Campaign、Search Term 两类运营入口；每类均支持粘贴或导入 UTF-8/UTF-16 的 `.csv/.txt/.tsv` 文件，并在一次采集中归入同一 `runId`。
- CSV 导入不生成虚构历史；仅显式 Sample 模式可生成演示用前一日数据。
- 店铺指标支持 `7/14/30` 个完整自然日窗口；结束日统一为 Amazon US 店铺日期减去归因延迟天数，同一目标或 ASIN 在同一天只保留最后一次采集快照。
- 同一业务日先锁定单一最新采集批次，再在该批次内按目标或 ASIN 去重；部分重跑不会用旧批次缺失行补齐，避免拼出虚假的 CTR、CVR、ACOS、TACOS 和利润率。
- 当前建议、广告优化、精确指标、成本守卫、ASIN 诊断、就绪检查和 GPT 上下文也按“每店铺、每数据类别的最新采集批次”读取；部分重跑缺失的目标不会从旧批次补回当前视图。
- 最新快照按业务日期和采集时间显式选取，不依赖数据库或输入数组的偶然顺序。
- 每次采集只导入本轮新下载文件，原始文件、哈希、截图和运行日志按 `runId` 归档。
- “辅助 Ads 导出”会打开 Amazon Ads Reporting 页面并等待用户在紫鸟窗口导出 Campaign、Targeting、Search Term；最长等待 120 秒，三类文件逐类识别，缺失类型写入 SSE 和持久化运行日志，不静默补 Sample。
- 辅助导出只读取本轮新产生且连续两次观测大小/修改时间不变的 `.csv/.txt/.tsv`，下载尚未完成、被占用、目录暂时消失或历史旧文件都不会被误导入；下载目录文件超过 500 个时仍按修改时间筛选最新文件。
- 自动加价要求 Listing、Buy Box、库存、到岸成本、Amazon/FBA 单件费用和 Business Reports 都完整；安全 CPC 同时扣除全部已知非广告成本。
- Live 竞价依次执行普通规则预检、Amazon Ads 页面预检和最终提交前规则复检；Target ID 未展示时只允许回退到唯一目标词匹配，任何多行、多输入框、多提交控件、原竞价变化或效果冷却状态变化都立即阻断。
- 广告有花费但广告销售额为 0 时，ACOS 保持“不可计算”，并写入异常/超限项；禁止显示成 0% 或伪造百分比。
- Amazon Ads 销售额高于 Business Reports 总销售额时，视为数据窗口或归因口径不一致；自动决策和 What-if 立即阻断，不用 `max(0, totalSales-adSales)` 掩盖异常。
- 跨周期诊断使用相邻等长窗口，不把 7 天与包含这 7 天的 14 天直接比较；百分比指标同时显示相对变化和百分点变化，避免把 `-50%` 与 `-1.5pp` 混为一谈。
- ASIN 诊断把 Business Reports、Targeting、Listing、Buy Box、库存与成本映射到同一 `storeId + ASIN + SKU + 完整日窗口`；P0/P1 信号进入建议与日报，但全部固定为人工确认，不能绕过广告竞价守卫。
- 竞价效果复盘只评估已应用的 Live 动作；前后窗口必须连续等长。后置数据不足时保持待观察，窗口内出现其他竞价值时标记受干扰，任何结果都不触发自动回滚。
- GPT 中转站只对 429、超时、连接中断和 5xx 等临时故障做有限重试；401/403、模型不存在和请求格式错误直接阻断并给出配置检查提示。
- Amazon Ads API 与 SP-API 是后续独立连接器，不与紫鸟浏览器采集耦合；同一标准化数据层可按可用凭证切换来源。

资料适用边界：
- 紫鸟官方仓库当前没有 Amazon Ads 报表下载示例，因此在真实店铺 DOM 验收前不猜测广告后台按钮或选择器。
- 官方仓库可自动参考的是 Business Reports；Amazon Ads 当前采用显式人工辅助导出监听。只有连接真实店铺、识别三类真实报表并完成一次 Dry-run 后，才能把 Ads 采集标记为实店验收通过。
- 妙手 Apifox 文档属于另一套开放平台；只借鉴 HMAC 时效、限流退避和错误分类，不复用其域名、密钥或认证方式，也不把它标记为紫鸟 API。
