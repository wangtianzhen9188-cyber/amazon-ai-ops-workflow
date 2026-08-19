import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { defaultSettings, normalizeWorkbenchSettings } from "./defaults";
import { defaultProviderConfig, normalizeProviderConfig } from "./providerConfig";
import { defaultZiniaoConfig, normalizeZiniaoConfig } from "./ziniaoConfig";
import { defaultFeishuConfig, normalizeFeishuConfig } from "./feishuService";
import { dataRoot } from "./paths";
import type { AssetRecord, FeishuConfig, FeishuConfigInput, GenerationTask, ImagePlan, ProductAnalysis, ProjectRecord, ProviderConfig, WorkbenchSettings, ZiniaoConfig } from "./types";

export const databasePath = process.env.TOKENLINK_DB_PATH?.trim() || path.join(dataRoot, "tokenlink.sqlite");

if (databasePath !== ":memory:") {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
}

export const db = new Database(databasePath);
db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    selling_points TEXT NOT NULL,
    reference_image_path TEXT,
    analysis_json TEXT,
    plans_json TEXT,
    settings_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS generation_tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    plan_id TEXT NOT NULL,
    status TEXT NOT NULL,
    prompt TEXT NOT NULL,
    negative_prompt TEXT NOT NULL,
    output_path TEXT,
    error TEXT,
    elapsed_ms INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    url TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

export function getSettings(): WorkbenchSettings {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get("workbench") as { value: string } | undefined;
  if (!row) {
    return defaultSettings;
  }
  return normalizeWorkbenchSettings(JSON.parse(row.value));
}

export function saveSettings(settings: WorkbenchSettings) {
  const normalized = normalizeWorkbenchSettings(settings);
  db.prepare(`
    INSERT INTO app_settings (key, value)
    VALUES ('workbench', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(JSON.stringify(normalized));
}

export function getProviderConfig(): ProviderConfig {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get("provider") as { value: string } | undefined;
  if (!row) {
    return defaultProviderConfig;
  }
  return normalizeProviderConfig(JSON.parse(row.value), defaultProviderConfig);
}

export function saveProviderConfig(input: Partial<ProviderConfig>): ProviderConfig {
  const existing = getProviderConfig();
  const next = normalizeProviderConfig(input, existing);
  db.prepare(`
    INSERT INTO app_settings (key, value)
    VALUES ('provider', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(JSON.stringify(next));
  return next;
}

export function getZiniaoConfig(): ZiniaoConfig {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get("ziniao") as { value: string } | undefined;
  if (!row) {
    return defaultZiniaoConfig;
  }
  return normalizeZiniaoConfig(JSON.parse(row.value), defaultZiniaoConfig);
}

export function saveZiniaoConfig(input: Partial<ZiniaoConfig>): ZiniaoConfig {
  const existing = getZiniaoConfig();
  const next = normalizeZiniaoConfig(input, existing);
  db.prepare(`
    INSERT INTO app_settings (key, value)
    VALUES ('ziniao', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(JSON.stringify(next));
  return next;
}

export function getFeishuConfig(): FeishuConfig {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get("feishu_config") as { value: string } | undefined;
  if (!row) {
    return defaultFeishuConfig;
  }
  return normalizeFeishuConfig(JSON.parse(row.value), defaultFeishuConfig);
}

export function saveFeishuConfig(input: FeishuConfigInput): FeishuConfig {
  const existing = getFeishuConfig();
  const next = normalizeFeishuConfig(input, existing);
  db.prepare(`
    INSERT INTO app_settings (key, value)
    VALUES ('feishu_config', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(JSON.stringify(next));
  return next;
}

export function upsertProject(project: ProjectRecord) {
  db.prepare(`
    INSERT INTO projects (
      id, title, selling_points, reference_image_path, analysis_json, plans_json, settings_json, created_at, updated_at
    ) VALUES (
      @id, @title, @sellingPoints, @referenceImagePath, @analysisJson, @plansJson, @settingsJson, @createdAt, @updatedAt
    )
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      selling_points = excluded.selling_points,
      reference_image_path = excluded.reference_image_path,
      analysis_json = excluded.analysis_json,
      plans_json = excluded.plans_json,
      settings_json = excluded.settings_json,
      updated_at = excluded.updated_at
  `).run({
    ...project,
    analysisJson: project.analysis ? JSON.stringify(project.analysis) : null,
    plansJson: project.plans ? JSON.stringify(project.plans) : null,
    settingsJson: JSON.stringify(project.settings),
    referenceImagePath: project.referenceImagePath || null
  });
}

export function getProject(id: string): ProjectRecord | null {
  const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | undefined;
  return row ? mapProject(row) : null;
}

export function listProjects(): ProjectRecord[] {
  const rows = db.prepare("SELECT * FROM projects ORDER BY updated_at DESC").all() as ProjectRow[];
  return rows.map(mapProject);
}

export function insertTask(task: GenerationTask) {
  db.prepare(`
    INSERT INTO generation_tasks (
      id, project_id, plan_id, status, prompt, negative_prompt, output_path, error, elapsed_ms, created_at, updated_at
    ) VALUES (
      @id, @projectId, @planId, @status, @prompt, @negativePrompt, @outputPath, @error, @elapsedMs, @createdAt, @updatedAt
    )
  `).run(task);
}

export function updateTask(task: GenerationTask) {
  db.prepare(`
    UPDATE generation_tasks SET
      status = @status,
      output_path = @outputPath,
      error = @error,
      elapsed_ms = @elapsedMs,
      updated_at = @updatedAt
    WHERE id = @id
  `).run(task);
}

export function listTasks(projectId?: string): GenerationTask[] {
  const rows = projectId
    ? db.prepare("SELECT * FROM generation_tasks WHERE project_id = ? ORDER BY created_at DESC").all(projectId)
    : db.prepare("SELECT * FROM generation_tasks ORDER BY created_at DESC").all();
  return (rows as TaskRow[]).map(mapTask);
}

export function insertAsset(asset: AssetRecord) {
  db.prepare(`
    INSERT INTO assets (id, project_id, task_id, file_name, url, bytes, created_at)
    VALUES (@id, @projectId, @taskId, @fileName, @url, @bytes, @createdAt)
  `).run(asset);
}

export function listAssets(projectId?: string): AssetRecord[] {
  const rows = projectId
    ? db.prepare("SELECT * FROM assets WHERE project_id = ? ORDER BY created_at DESC").all(projectId)
    : db.prepare("SELECT * FROM assets ORDER BY created_at DESC").all();
  return (rows as AssetRow[]).map((row) => ({
    id: row.id,
    projectId: row.project_id,
    taskId: row.task_id,
    fileName: row.file_name,
    url: row.url,
    bytes: row.bytes,
    createdAt: row.created_at
  }));
}

export function clearGeneratedData() {
  db.prepare("DELETE FROM assets").run();
  db.prepare("DELETE FROM generation_tasks").run();
}

type ProjectRow = {
  id: string;
  title: string;
  selling_points: string;
  reference_image_path: string | null;
  analysis_json: string | null;
  plans_json: string | null;
  settings_json: string;
  created_at: string;
  updated_at: string;
};

type TaskRow = {
  id: string;
  project_id: string;
  plan_id: string;
  status: GenerationTask["status"];
  prompt: string;
  negative_prompt: string;
  output_path: string | null;
  error: string | null;
  elapsed_ms: number | null;
  created_at: string;
  updated_at: string;
};

type AssetRow = {
  id: string;
  project_id: string;
  task_id: string;
  file_name: string;
  url: string;
  bytes: number;
  created_at: string;
};

function mapProject(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    title: row.title,
    sellingPoints: row.selling_points,
    referenceImagePath: row.reference_image_path,
    analysis: row.analysis_json ? (JSON.parse(row.analysis_json) as ProductAnalysis) : null,
    plans: row.plans_json ? (JSON.parse(row.plans_json) as ImagePlan[]) : null,
    settings: normalizeWorkbenchSettings(JSON.parse(row.settings_json) as Partial<WorkbenchSettings>),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapTask(row: TaskRow): GenerationTask {
  return {
    id: row.id,
    projectId: row.project_id,
    planId: row.plan_id,
    status: row.status,
    prompt: row.prompt,
    negativePrompt: row.negative_prompt,
    outputPath: row.output_path,
    error: row.error,
    elapsedMs: row.elapsed_ms,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}
