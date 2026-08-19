import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { emitEvent, listRecentEvents } from "../server/events";
import { db } from "../server/db";
import { listRecentWorkflowLogs } from "../server/workflowLogs";

describe("workflow log persistence", () => {
  it("persists default event metadata and returns it through recent history", () => {
    const marker = `workflow-log-${randomUUID()}`;
    emitEvent({ type: "log", message: marker });

    const persisted = listRecentWorkflowLogs(100).find((item) => item.message === marker);
    const recent = listRecentEvents(100).find((item) => item.message === marker);

    expect(persisted).toMatchObject({ runId: "system", level: "info", phase: "system" });
    expect(recent).toMatchObject({ runId: "system", level: "info", phase: "system" });

    db.prepare("DELETE FROM workflow_logs WHERE message = ?").run(marker);
  });

  it("lists persisted logs without requiring a run id", () => {
    const marker = `persisted-log-${randomUUID()}`;
    db.prepare(`
      INSERT INTO workflow_logs (id, run_id, level, phase, message, created_at)
      VALUES (?, 'persisted-run', 'warning', 'scheduler', ?, ?)
    `).run(randomUUID(), marker, new Date().toISOString());

    try {
      expect(listRecentWorkflowLogs(100).some((item) => item.message === marker)).toBe(true);
      expect(listRecentEvents(100).some((item) => item.message === marker)).toBe(true);
    } finally {
      db.prepare("DELETE FROM workflow_logs WHERE message = ?").run(marker);
    }
  });
});
