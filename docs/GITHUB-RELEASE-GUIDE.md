# GitHub 开源发布指导 — amazon-ai-ops-workflow

> 配套文档：`docs/CODE-ARCHITECTURE.md`（代码逻辑说明）
> 生成日期：2026-08-14

## 0. 发布前风险评估（必须先做）

| 风险项 | 现状 | 处理 | 状态 |
|---|---|---|---|
| 浏览器登录态/密钥 | `.amazon-workflow-profile/`、`.app-profile/`（含 Cookie/密码/会话） | 已加入 .gitignore | ✅ |
| 真实数据库 | `data/tokenlink.sqlite`（含 API Key、飞书 Webhook、紫鸟密码） | 已整体忽略 `data/` | ✅ |
| 采集业务数据 | `data/amazon-runs/`（真实店铺报表） | 已忽略 | ✅ |
| 运行日志 | 根目录 12 个 `*.log` | 已忽略 `*.log` | ✅ |
| 临时文件 | `tmp_index.js` 等 4 个 `tmp_*.js` | 已忽略 `tmp_*.js` | ✅ |
| README 本地绝对路径 | 第 5-17、139 行含 `D:\`、`C:\` 路径 | **待改写**（见 §2） | ⚠️ |
| 源码硬编码密钥 | 已扫描，未发现 | — | ✅ |
| 构建产物 | `dist/`、`output/`、`outputs/` | 已忽略 | ✅ |

> ⚠️ 唯一剩余风险：**README.md 中的本地绝对路径**，发布前必须处理。

---

## 1. 发布策略（二选一）

### 方案 A：全量去敏发布（推荐）

发布完整项目（前端 + 后端 + 文档），保留架构完整性，社区可本地运行。需改写 README + 清理路径引用。

### 方案 B：仅发布核心算法包

把 `amazonMonitor.ts` 的**指标计算 / 数据质量门禁 / 竞价守卫**抽离成独立 npm 包发布，不包含浏览器自动化与店铺接入。适合"分享方法论"而不是"分享工具"。

> 若担心 Amazon 平台条款风险，方案 B 更稳妥。若只是自己学习/展示代码，方案 A 即可。

---

## 2. 发布前修改清单

### 2.1 改写 README.md 中的本地路径

将以下内容改为通用描述：

```
# 修改前
唯一权威项目根目录：D:\Amazon-AI-Workflow
数据库位置：D:\Amazon-AI-Workflow\data\tokenlink.sqlite

# 修改后
唯一权威项目根目录：项目根目录（仓库根）
数据库位置：<项目根>/data/tokenlink.sqlite
```

- 删除 `D:\AI codex 知识库\docs\workflows\amazon-ziniao-ai-ops.md` 这类个人知识库引用；
- 删除 `C:\Users\DELL\Documents\Codex` 迁移记录；
- 第 139 行紫鸟客户端路径 `C:\Users\Public\SuperBrowser\starter.exe` 改为示例占位。

### 2.2 README 建议补充内容

- **架构图**（可引用 docs/CODE-ARCHITECTURE.md 中的调用链）；
- **安全声明**：明确"AI 不直接操作店铺、自动写回仅限竞价小步调整 ≤10% 且必须通过本地守卫"；
- **免责声明**：本项目为个人运营工具，使用紫鸟浏览器自动化采集请遵守 Amazon 服务条款与紫鸟平台规则；用户自行承担使用责任；
- **许可证**：建议 MIT（见 §3）。

---

## 3. 选择许可证（LICENSE）

| 许可证 | 适用场景 |
|---|---|
| MIT | 宽松，允许商用/闭源使用，只需保留版权声明（推荐） |
| Apache 2.0 | 宽松 + 专利授权条款，企业项目常用 |
| GPL v3 | 传染性，衍生作品必须开源（不适合想保留商业价值的工具） |

> 推荐 **MIT**。创建方式：GitHub 新建仓库时下拉框选择，或本地放 `LICENSE` 文件。

---

## 4. Git 操作完整流程

```bash
# 1. 进入项目目录
cd D:\Amazon-AI-Workflow

# 2. 初始化仓库
git init
git branch -M main

# 3. 暂存并检查（务必先看将要提交的文件清单）
git add .
git status          # ← 仔细检查！不应出现 .amazon-workflow-profile/、data/、*.log、tmp_*.js

# 4. 首次提交
git commit -m "feat: amazon ai ops workflow initial release"
```

## 5. GitHub 仓库创建与推送

1. 浏览器打开 https://github.com/new
2. 仓库名建议：`amazon-ai-ops-workflow`
3. **不要勾选** "Initialize this repository with a README"（本地已有）
4. 选择 LICENSE：MIT
5. 创建后按提示推送：

```bash
git remote add origin https://github.com/<你的用户名>/amazon-ai-ops-workflow.git
git push -u origin main
```

> 推送时若弹出 GitHub 登录，完成浏览器授权即可（我用命令行可代执行 git 命令，但账号登录授权需要你完成）。

## 6. 推送后配置

| 步骤 | 操作 |
|---|---|
| 描述 | 仓库页面 Settings → 编辑描述：如 "Amazon US 店铺 AI 运营监控：紫鸟只读采集 + GPT 诊断 + 竞价守卫" |
| 主题标签 | Topics 添加：`amazon`、`amazon-ppc`、`selenium`、`react`、`typescript`、`openai` |
| 分支保护 | Settings → Branches → Add rule：`main` 分支要求 PR 通过 + 至少 1 个 reviewer |
| Releases | Code → Releases → Create release：tag `v1.0.0`，附变更日志 |
| GitHub Actions | 可选：添加 CI workflow（`npm ci && npm test && npm run build`） |

---

## 7. 项目维护建议

- **CONTRIBUTING.md**：说明如何提 Issue（环境信息、复现步骤）与提交 PR（fork → 分支 → PR）；
- **Issues 模板**：`.github/ISSUE_TEMPLATE/bug_report.md`，引导提交者填运行环境、错误日志（注意脱敏）、复现步骤；
- **PR 模板**：`.github/pull_request_template.md`，要求描述改动、测试情况、是否影响安全边界；
- **安全策略**：`.github/SECURITY.md`，说明发现密钥泄露/漏洞的联系方式（邮箱）；
- **版本语义**：遵循 SemVer，破坏性改动升 major。

---

## 8. 项目推广渠道

| 渠道 | 方式 |
|---|---|
| 技术社区 | V2EX / 掘金 / 知乎写一篇"用 AI 做亚马逊运营监控"实践文章，末尾附仓库链接 |
| 跨境卖家圈 | 知无不言、卖家论坛分享"数据质量门禁"设计思路（注意合规表述） |
| 开源目录 | 提交到 awesome-amazon / awesome-ecommerce 类列表 |
| GitHub 自身 | 完善 README（架构图、动图演示）、给仓库加 Topics 提高检索 |

---

## 9. 一键执行清单（我可在你确认后代执行）

以下命令我可以直接帮你运行（无需你操作）：

```bash
git init && git branch -M main && git add . && git status   # 初始化 + 检查清单
```

以下需要**你本人完成**：

1. GitHub 账号登录授权（推送时）；
2. 确认发布策略（方案 A 全量 / 方案 B 核心包）；
3. 同意改写 README 中的本地路径。

---

*准备就绪后回复"开始"，我会先执行 git init + 文件清单检查并展示给你确认，再进入提交环节。*
