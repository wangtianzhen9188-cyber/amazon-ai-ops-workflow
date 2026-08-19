import { db } from "./db";
import type { WorkflowControl } from "./types";

const settingKey = "workflow_control";

export const defaultWorkflowControl: WorkflowControl = {
  enabled: true,
  updatedAt: "1970-01-01T00:00:00.000Z",
  updatedBy: "system"
};

export function normalizeWorkflowControl(input: unknown, fallback: WorkflowControl = defaultWorkflowControl): WorkflowControl {
  const record = input && typeof input === "object" ? input as Record<string, unknown> : {};
  return {
    enabled: coerceBoolean(record.enabled, fallback.enabled),
    updatedAt: typeof record.updatedAt === "string" && record.updatedAt.trim() ? record.updatedAt : fallback.updatedAt,
    updatedBy: typeof record.updatedBy === "string" && record.updatedBy.trim() ? record.updatedBy.trim() : fallback.updatedBy
  };
}

export function getWorkflowControl(): WorkflowControl {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(settingKey) as { value: string } | undefined;
  if (!row) return defaultWorkflowControl;
  try {
    return normalizeWorkflowControl(JSON.parse(row.value), defaultWorkflowControl);
  } catch {
    return defaultWorkflowControl;
  }
}

export function saveWorkflowControl(input: unknown): WorkflowControl {
  const current = getWorkflowControl();
  const next = normalizeWorkflowControl(
    {
      ...(input && typeof input === "object" ? input as Record<string, unknown> : {}),
      updatedAt: new Date().toISOString()
    },
    current
  );
  db.prepare(`
    INSERT INTO app_settings (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(settingKey, JSON.stringify(next));
  return next;
}

export function isWorkflowControlEnabled() {
  return getWorkflowControl().enabled;
}

function coerceBoolean(value: unknown, fallback: boolean) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "on", "yes", "enabled"].includes(normalized)) return true;
    if (["false", "0", "off", "no", "disabled"].includes(normalized)) return false;
  }
  return fallback;
}
