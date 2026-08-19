import type { EventPayload } from "./types";
import { listRecentWorkflowLogs, writeWorkflowLog } from "./workflowLogs";

type Client = {
  id: string;
  write: (payload: EventPayload) => void;
};

const clients = new Map<string, Client>();
const recentEvents: EventPayload[] = [];

export function addEventClient(client: Client) {
  clients.set(client.id, client);
  listRecentEvents(20).forEach((event) => client.write(event));
}

export function removeEventClient(id: string) {
  clients.delete(id);
}

export function emitEvent(payload: Omit<EventPayload, "at">) {
  const event: EventPayload = {
    ...payload,
    runId: payload.runId || "system",
    level: payload.level || "info",
    phase: payload.phase || "system",
    at: new Date().toISOString()
  };
  recentEvents.push(event);
  writeWorkflowLog({
    runId: event.runId,
    level: event.level,
    phase: event.phase,
    message: event.message,
    createdAt: event.at
  });
  if (recentEvents.length > 100) {
    recentEvents.shift();
  }
  for (const client of clients.values()) {
    client.write(event);
  }
}

export function listRecentEvents(limit = 100) {
  const safeLimit = Math.max(1, Math.min(Math.floor(limit) || 100, 100));
  const byKey = new Map<string, EventPayload>();
  for (const log of listRecentWorkflowLogs(safeLimit)) {
    const event: EventPayload = {
      type: "log",
      message: log.message,
      runId: log.runId,
      level: log.level,
      phase: log.phase,
      at: log.createdAt
    };
    byKey.set(eventKey(event), event);
  }
  for (const event of recentEvents.slice(-safeLimit)) {
    byKey.set(eventKey(event), event);
  }
  return Array.from(byKey.values())
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-safeLimit);
}

function eventKey(event: EventPayload) {
  return `${event.at}\u0000${event.runId || "system"}\u0000${event.message}`;
}
