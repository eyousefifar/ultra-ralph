function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Translate the shell's `updater:status` event into the old host notice shapes
 * the title-bar chip already understands. Unknown/progress states return null.
 */
export function translateUpdaterStatus(payload: unknown): unknown | null {
  const rec = record(payload);
  const rawState =
    typeof payload === "string"
      ? payload
      : rec === null
        ? null
        : firstString(rec.kind, rec.state, rec.status, rec.event, rec.type);
  if (rawState === null) return null;
  const state = rawState.toLowerCase().replace(/_/g, "-");
  if (state === "update-available" || state === "available") return { kind: "update-available" };
  if (state === "update-downloaded" || state === "downloaded" || state === "ready") {
    const info = rec === null ? null : record(rec.info);
    const update = rec === null ? null : record(rec.update);
    const rawVersion = rec?.version ?? info?.version ?? update?.version;
    const version = typeof rawVersion === "string" && rawVersion.trim() !== "" ? rawVersion.slice(0, 32) : "update";
    return { kind: "update-downloaded", version };
  }
  if (state === "update-error" || state === "error" || state === "failed" || state === "update-failed") {
    const error = rec === null ? null : record(rec.error);
    const message = firstString(
      rec?.message,
      error?.message,
      rec?.reason,
      typeof rec?.error === "string" ? rec.error : null,
    );
    return {
      kind: "update-error",
      message: (message ?? "the update failed").slice(0, 300),
    };
  }
  return null;
}
