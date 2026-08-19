import { Bot, ClipboardList, Database, FileCheck2, Gauge, LockKeyhole, ShieldCheck, Store, TrendingUp } from "lucide-react";
import { AmazonAudit } from "./AmazonAudit";
import { RuntimeControl } from "./RuntimeControl";
import "./styles.css";

const workflowSections = [
  {
    category: "连接层",
    title: "获取紫鸟 API / 登录 Amazon",
    target: "ziniao-workflow",
    icon: Store,
    details: ["紫鸟 WebDriver 开通、配置、启动客户端", "获取店铺列表并启动 Amazon 店铺环境", "Amazon 登录、验证码、二次验证全部人工处理，不保存密码"]
  },
  {
    category: "采集层",
    title: "读取 Listing / 广告 / 库存",
    target: "amazon-monitor",
    icon: Database,
    details: ["Listing：ASIN、SKU、标题、五点、A+、图片数、价格、Buy Box", "广告：投放状态、建议竞价、当前竞价、曝光、点击、ACOS、ROAS", "库存：可售、在途、日均销量、覆盖天数、断货和滞销风险"]
  },
  {
    category: "兜底导入",
    title: "页面失败时 CSV 跑通",
    target: "amazon-monitor",
    icon: ClipboardList,
    details: ["支持粘贴 Amazon Ads 表格", "兼容截图里的中文列名", "无真实紫鸟数据时用样例快照验证闭环"]
  },
  {
    category: "AI 诊断层",
    title: "中转站 GPT-5.5 检测建议",
    target: "ai-provider",
    icon: Bot,
    details: ["OpenAI-compatible Base URL / API Key / Text Model", "GPT 负责解释 Listing、广告、库存、Review/PPC 关系", "每条建议必须有问题、证据、动作、影响、风险"]
  },
  {
    category: "规则决策层",
    title: "广告优化转换率",
    target: "amazon-monitor",
    icon: TrendingUp,
    details: ["高花费无转化：候选降价或人工检查相关性", "高 ACOS：小幅降价并检查转化阻力", "低 ACOS 高转化：候选小幅升价，不自动加预算"]
  },
  {
    category: "自动化边界",
    title: "只允许广告小步调价",
    target: "amazon-monitor",
    icon: ShieldCheck,
    details: ["单次调价不超过 10%", "连续 2 天命中规则才允许", "Listing、预算、否词、价格、采购、合规全部强制人工确认"]
  },
  {
    category: "监控层",
    title: "库存 / 广告 / 异常预警",
    target: "amazon-monitor",
    icon: Gauge,
    details: ["每日监控库存覆盖天数、预计断货、现金占用", "监控广告 CTR、CVR、ACOS、ROAS、突然无曝光", "监控 Buy Box 丢失、Listing 被抑制、价格异常"]
  },
  {
    category: "审计日志层",
    title: "动作留痕和回滚建议",
    target: "amazon-monitor",
    icon: FileCheck2,
    details: ["记录原值、新值、规则、操作者、时间、结果", "默认 dry-run，不修改 Amazon 后台", "失败或效果恶化时生成回滚建议，第一版不自动回滚"]
  },
  {
    category: "安全原则",
    title: "账号安全和人工确认",
    target: "amazon-audit-workspace",
    icon: LockKeyhole,
    details: ["紫鸟只做登录环境和只读采集", "GPT 不直接执行动作", "确定性规则决定能不能自动处理"]
  }
];

function App() {
  return (
    <main className="app-shell amazon-desktop-shell">
      <header className="desktop-topbar">
        <div className="desktop-brand">
          <ClipboardList size={21} />
          <div>
            <strong>亚马逊 AI 运营体检工作流</strong>
            <span>本地桌面工具 · Amazon only</span>
          </div>
        </div>
        <RuntimeControl />
        <div className="desktop-status-pills" aria-label="workflow status">
          <span>紫鸟 WebDriver</span>
          <span>GPT-5.5 中转站</span>
          <span>广告调价守卫</span>
          <span>审计日志</span>
        </div>
      </header>

      <div className="desktop-workbench">
        <aside className="workflow-sidebar" aria-label="需求与功能分类">
          <header>
            <strong>需求已写入</strong>
            <span>紫鸟 → Amazon → Listing / Ads / 库存 → GPT-5.5 → 规则守卫 → 审计</span>
          </header>
          <nav>
            {workflowSections.map((section, index) => {
              const Icon = section.icon;
              return (
                <a href={`#${section.target}`} className="workflow-nav-card" key={`${section.category}-${section.title}`}>
                  <div className="workflow-nav-head">
                    <span className="workflow-nav-index">{String(index + 1).padStart(2, "0")}</span>
                    <Icon size={16} />
                    <div>
                      <small>{section.category}</small>
                      <strong>{section.title}</strong>
                    </div>
                  </div>
                  <ul>
                    {section.details.map((detail) => <li key={detail}>{detail}</li>)}
                  </ul>
                </a>
              );
            })}
          </nav>
        </aside>

        <section className="desktop-main-workspace" id="amazon-audit-workspace">
          <AmazonAudit />
        </section>
      </div>
    </main>
  );
}

export default App;
