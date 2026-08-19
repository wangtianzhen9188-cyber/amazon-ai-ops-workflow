import { randomUUID } from "node:crypto";
import { db } from "./db";

export type WorkflowLogRecord = {
  id: string;
  runId: string;
  level: "info" | "warning" | "error";
  phase: string;
  message: string;
  createdAt: string;
};

db.exec(`
  CREATE TABLE IF NOT EXISTS workflow_logs (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    level TEXT NOT NULL,
    phase TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_workflow_logs_run_id ON workflow_logs(run_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_workflow_logs_created_at ON workflow_logs(created_at);
`);

export function writeWorkflowLog(input: {
  runId?: string;
  level?: WorkflowLogRecord["level"];
  phase?: string;
  message: string;
  createdAt?: string;
}) {
  const record: WorkflowLogRecord = {
    id: randomUUID(),
    runId: input.runId || "system",
    level: input.level || "info",
    phase: input.phase || "runtime",
    message: input.message,
    createdAt: input.createdAt || new Date().toISOString()
  };
  db.prepare(`
    INSERT INTO workflow_logs (id, run_id, level, phase, message, created_at)
    VALUES (@id, @runId, @level, @phase, @message, @createdAt)
  `).run(record);
  return record;
}

export function listWorkflowLogs(runId: string, limit = 200) {
  const safeLimit = Math.max(1, Math.min(Math.trunc(limit) || 200, 1000));
  const rows = db.prepare(`
    SELECT id, run_id, level, phase, message, created_at
    FROM workflow_logs
    WHERE run_id = ?
    ORDER BY created_at DESC
    LIMIT ?
  `).all(runId || "system", safeLimit) as Array<Record<string, unknown>>;
  return rows.reverse().map((row) => ({
    id: String(row.id),
    runId: String(row.run_id),
    level: String(row.level) as WorkflowLogRecord["level"],
    phase: String(row.phase),
    message: String(row.message),
    createdAt: String(row.created_at)
  }));
}

export function listRecentWorkflowLogs(limit = 100) {
  const safeLimit = Math.max(1, Math.min(Math.trunc(limit) || 100, 1000));
  const rows = db.prepare(`
    SELECT id, run_id, level, phase, message, created_at
    FROM workflow_logs
    ORDER BY created_at DESC
    LIMIT ?
  `).all(safeLimit) as Array<Record<string, unknown>>;
  return rows.reverse().map(mapWorkflowLog);
}

function mapWorkflowLog(row: Record<string, unknown>): WorkflowLogRecord {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    level: String(row.level) as WorkflowLogRecord["level"],
    phase: String(row.phase),
    message: String(row.message),
    createdAt: String(row.created_at)
  };
}
