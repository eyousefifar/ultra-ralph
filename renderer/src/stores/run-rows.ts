import { graphStore } from "./graph-store";
import { handoffText, STATUS_WORD } from "@shared/run-host/handoff-copy";

export type Phase = "idle" | "review" | "running" | "checker-failed" | "cancelled" | "finished";
export type RowStatus = "queued" | "running" | "ok" | "failed" | "skipped" | "killed";

export interface RunRow {
  id: string;
  label: string;
  md: string;
  agent: string;
  status: RowStatus;
  sentence: string;
  body: string;
}

export function statusWord(status: string): string {
  return STATUS_WORD[status] ?? status;
}

export function blankRow(id: string, status: RowStatus = "queued"): RunRow {
  const node = graphStore.node(id);
  const text = handoffText(id, node?.label ?? id, status);
  return {
    id,
    label: node?.label ?? id,
    md: node?.md ?? "",
    agent: node?.agent ?? "",
    status,
    sentence: text.sentence,
    body: text.body,
  };
}

/** Waiting, else failed, else skipped, else the first agent. */
export function focusRow(rows: readonly RunRow[]): string | null {
  return (
    rows.find((row) => row.status === "running")?.id ??
    rows.find((row) => row.status === "failed")?.id ??
    rows.find((row) => row.status === "skipped")?.id ??
    rows[0]?.id ??
    null
  );
}

/** Earlier agents keep the fixture handoff. The chosen agent waits. Later agents have not started. */
export function withReplay(rows: readonly RunRow[], fromId: string): RunRow[] {
  const at = rows.findIndex((row) => row.id === fromId);
  if (at < 0) return rows.map((row) => ({ ...row }));
  return rows.map((row, index) => {
    if (index < at) return { ...row };
    if (index === at) {
      return {
        ...row,
        status: "running",
        sentence: "waiting",
        body: "Replay is waiting on this agent. Later agents have not started.",
      };
    }
    const text = handoffText(row.id, row.label, "queued");
    return {
      ...row,
      status: "queued",
      sentence: text.sentence,
      body: text.body,
    };
  });
}
