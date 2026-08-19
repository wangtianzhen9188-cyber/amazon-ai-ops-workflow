import "../server/amazonMonitor";
import "../server/amazonDailyReport";
import { db, databasePath } from "../server/db";

const actionColumns = new Set(
  (db.pragma("table_info(automation_actions)") as Array<{ name: string }>).map((column) => column.name)
);
const requiredActionColumns = ["store_id", "source_snapshot_id", "execution_mode"];
const missingActionColumns = requiredActionColumns.filter((column) => !actionColumns.has(column));
const dailyReportColumns = new Set(
  (db.pragma("table_info(amazon_daily_reports)") as Array<{ name: string }>).map((column) => column.name)
);
const requiredDailyReportColumns = ["collection_coverage_json", "action_impact_json", "data_quality_json", "keyword_opportunities_json", "conversion_root_causes_json", "review_insights_json"];
const missingDailyReportColumns = requiredDailyReportColumns.filter((column) => !dailyReportColumns.has(column));
const indexes = db.prepare(`
  SELECT name
  FROM sqlite_master
  WHERE type = 'index'
    AND name IN ('uq_keyword_assets_identity', 'idx_automation_actions_store_created', 'idx_search_terms_store_run')
  ORDER BY name
`).all() as Array<{ name: string }>;
const duplicateKeywordGroups = Number((db.prepare(`
  SELECT COUNT(*) AS count
  FROM (
    SELECT 1
    FROM keyword_assets
    GROUP BY store_id, UPPER(TRIM(asin)), LOWER(TRIM(keyword)), type, LOWER(TRIM(source))
    HAVING COUNT(*) > 1
  )
`).get() as { count: number }).count);
const claims = Number((db.prepare("SELECT COUNT(*) AS count FROM automation_action_claims").get() as { count: number }).count);
const searchTermTable = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'amazon_search_term_snapshots'").get());
const reviewTable = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'amazon_review_snapshots'").get());
const integrity = String(db.pragma("integrity_check", { simple: true }));

const result = {
  databasePath,
  integrity,
  missingActionColumns,
  missingDailyReportColumns,
  indexes: indexes.map((item) => item.name),
  duplicateKeywordGroups,
  actionClaims: claims,
  searchTermTable,
  reviewTable,
  ok: integrity === "ok"
    && missingActionColumns.length === 0
    && missingDailyReportColumns.length === 0
    && indexes.length === 3
    && searchTermTable
    && reviewTable
    && duplicateKeywordGroups === 0
};

console.log(JSON.stringify(result, null, 2));
db.close();

if (!result.ok) process.exitCode = 1;
