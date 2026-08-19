type DatedSnapshotBatchItem = {
  id: string;
  storeId: string;
  date: string;
  collectedAt: string;
  runId?: string | null;
};

export function selectLatestSnapshotBatchPerDate<T extends DatedSnapshotBatchItem>(items: T[]) {
  const selectedBatchByDate = new Map<string, { batchId: string; orderKey: string }>();
  for (const item of items) {
    const dateKey = `${item.storeId}:${item.date}`;
    const batchId = item.runId ? `run:${item.runId}` : `legacy:${item.collectedAt}`;
    const orderKey = snapshotOrderKey(item);
    const current = selectedBatchByDate.get(dateKey);
    if (!current || orderKey.localeCompare(current.orderKey) > 0) {
      selectedBatchByDate.set(dateKey, { batchId, orderKey });
    }
  }
  return items.filter((item) => {
    const selected = selectedBatchByDate.get(`${item.storeId}:${item.date}`);
    const batchId = item.runId ? `run:${item.runId}` : `legacy:${item.collectedAt}`;
    return selected?.batchId === batchId;
  });
}

export function snapshotOrderKey(value: unknown) {
  if (!value || typeof value !== "object") return "";
  const item = value as Record<string, unknown>;
  const date = typeof item.date === "string" ? item.date : "";
  const collectedAt = typeof item.collectedAt === "string"
    ? item.collectedAt
    : typeof item.createdAt === "string"
      ? item.createdAt
      : "";
  const id = typeof item.id === "string" ? item.id : "";
  return `${date}\u0000${collectedAt}\u0000${id}`;
}
