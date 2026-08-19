# 🎉 v1.0.0 — 亚马逊 AI 运营体检工作流（首个开源版本）

> **一个面向亚马逊美站运营的 AI 辅助监控工作台：紫鸟浏览器只读采集 + GPT 智能诊断 + 确定性规则守卫 + 飞书日报**

---

## 📌 这是什么

本项目是一套**本地运行的亚马逊运营监控系统**。它通过紫鸟浏览器（WebDriver）以**只读方式**采集你店铺的 Listing、广告、库存和 Business Reports 数据，交给大模型做运营诊断，并用一套**确定性规则守卫**约束所有自动化动作——只允许对广告竞价做小步调整（单次 ≤10%），其余一律只出建议、不做变更。

> ⚠️ 核心设计原则：**AI 只诊断、不越权。** 所有"写操作"都经过 8 层守卫校验，且必须命中规则才允许执行。

---

## ✨ 核心功能

| 模块 | 说明 |
|---|---|
| 🔍 **紫鸟只读采集** | 通过 WebDriver 连接紫鸟浏览器，只读抓取 Listing / 广告 / 库存 / Business Reports，不触碰账号密码 |
| 🤖 **GPT 智能诊断** | OpenAI 兼容接口，对采集数据做多维运营诊断（Listing 质量、广告表现、库存预警） |
| 🛡️ **竞价自动守卫** | 8 层校验：阈值继承（ASIN→店铺→全局）、快照新鲜度、批次一致性、动作幂等、效果冷却、单次 ≤10% 等 |
| 📊 **7 项数据质量门禁** | 核心快照 / 采集覆盖 / 新鲜度 / 批次一致性 / 真实来源 / 口径一致 / 成本完整 → 能力状态（ready / limited / blocked） |
| 🔢 **runId 批次机制** | 每次采集生成 UUID，所有快照关联同一批次，全链路可追溯 |
| 📈 **What-if 模拟** | 调整竞价/预算前先在模拟器里看效果预估，再决定是否执行 |
| 📋 **飞书日报** | 按计划自动汇总运营数据 → GPT 诊断 → 推送到飞书群（失败自动重试退避） |
| 🔎 **Search Term 六类矩阵** | 收割词 / 高 ACOS / 转化缺口 / 浪费词 / 低相关 / 观察，全部动作需人工确认 |
| 🖥️ **本地 Web 界面** | 纯本地（127.0.0.1），跨站写请求被安全中间件拒绝 |

---

## 🛠️ 技术栈

- **前端**：React 19 + Vite + TypeScript
- **后端**：Node.js + Express + TypeScript
- **存储**：better-sqlite3（WAL 模式，数据 100% 本地）
- **浏览器自动化**：selenium-webdriver（连接紫鸟浏览器调试端口）
- **AI**：OpenAI SDK（兼容中转站 / 自定义 Provider，无 Key 时自动进入 Mock 模式）
- **通知**：飞书 Webhook + SSE 实时日志

---

## 🚀 快速开始

### 环境要求

- Windows 10/11（需要运行紫鸟浏览器）
- Node.js 18+
- 紫鸟浏览器客户端（SuperBrowser）

### 安装与启动

```bash
# 1. 安装依赖
npm install

# 2. 开发模式（同时启动前后端）
npm run dev
# 前端 http://127.0.0.1:5173

# 3. 生产构建
npm run build && npm start
```

### 配置

1. 复制 `.env.example` 为 `.env`，填入：
   - **AI Provider**：OpenAI 兼容 API Key 与 Base URL
   - **紫鸟配置**：紫鸟 API 地址、账号凭据、浏览器调试端口
   - **飞书**（可选）：Webhook 地址（用于日报推送）
2. 配置保存在本地 SQLite（`app_settings`），也可在界面上直接设置
3. 启动紫鸟浏览器并登录你的亚马逊店铺 → 在工作台选择店铺开始采集

> 📖 更完整的架构说明见 [`docs/CODE-ARCHITECTURE.md`](docs/CODE-ARCHITECTURE.md)

---

## 🧭 目录结构

```
├── src/                  # React 前端（监控工作台 / 审计 / Listing文案 / 紫鸟工作流）
├── server/               # Express 后端（采集、诊断、守卫、日报、日志）
│   ├── amazonMonitor.ts  # 核心监控模块（采集/分析/优化/指标）
│   ├── amazonBrowserExecutor.ts  # 紫鸟 WebDriver 执行器 + 竞价写入
│   ├── ziniaoService.ts  # 紫鸟 HTTP-JSON 接口封装
│   └── ...               # 28 个模块，详见 CODE-ARCHITECTURE.md
├── scripts/              # 启动脚本 / 校验脚本
├── docs/                 # 架构文档 / 发布指南
└── .github/workflows/    # GitHub Pages 自动部署
```

---

## ⚠️ 重要说明

1. **数据安全**：所有采集数据、配置（API Key 等）仅存于本地 SQLite，不上传任何第三方服务器。
2. **合规边界**：本工具只做运营诊断与受控的广告竞价小步调整。请务必遵守亚马逊平台规则与你的账号权限，风险自负。
3. **免责声明**：本项目按现状开源，作者不对使用本项目产生的任何账号风险或业务损失负责。
4. **测试**：自动化测试通过 `TOKENLINK_DB_PATH=:memory:` 内存数据库隔离，不触碰真实业务库。

---

## 🗺️ Roadmap

- [ ] 补充 LICENSE（MIT）
- [ ] 前端界面完善 + 操作录屏演示
- [ ] 支持更多广告优化策略
- [ ] 多店铺多账号管理
- [ ] 单元测试覆盖率提升

---

## 🙏 欢迎贡献

发现 Bug 或想加功能？欢迎提 [Issue](https://github.com/wangtianzhen9188-cyber/amazon-ai-ops-workflow/issues) 或直接提 Pull Request！

**如果这个项目对你有帮助，点个 ⭐ Star 就是最大的支持！**
