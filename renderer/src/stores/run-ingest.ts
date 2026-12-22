import { Value } from "@sinclair/typebox/value";
import { RunEvent, RunSummary, type RunEventT, type RunSummaryT } from "@shared/contracts/run";
import { blankRow, focusRow, withReplay, type Phase, type RunRow } from "./run-rows";
import { hostStatus } from "./host-status";

const EVENT_HISTORY_LIMIT = 500;

export interface IngestHost {
  events: RunEventT[];
  nodeStatus: Record<string, string>;
  rows: RunRow[];
  baseRows: RunRow[];
  focusId: string | null;
  liveAt: number | null;
  finished: boolean;
  running: boolean;
  lastSeq: number;
  ackedThrough: number;
  hostAcked: number;
  currentRunId: string | null;
  errorMessage: string;
  persistenceError: string;
  settledStatus: "ok" | "failed" | "cancelled" | null;
  phase: Phase;
  transport: "mock" | "live";
  replayFrom: string | null;
  echoes: Record<string, string>;
  summaries: Record<string, RunSummaryT[]>;
  graphKey(): string;
  remember(entry: RunSummaryT): void;
}

export interface IngestAck {
  runId: string;
  seq: number;
}

function applyRows(host: IngestHost): void {
  host.rows = host.replayFrom ? withReplay(host.baseRows, host.replayFrom) : host.baseRows.map((row) => ({ ...row }));
  const waiting = host.rows.findIndex((row) => row.status === "running");
  if (waiting !== host.liveAt) {
    host.liveAt = waiting >= 0 ? waiting : null;
    host.focusId = focusRow(host.rows);
  } else if (!host.focusId) {
    host.focusId = focusRow(host.rows);
  }
  host.nodeStatus = {};
  for (const row of host.rows) host.nodeStatus[row.id] = row.status;
}

function upsert(host: IngestHost, id: string, patch: Partial<RunRow>): void {
  const existing = host.baseRows.find((row) => row.id === id);
  if (!existing) host.baseRows = [...host.baseRows, { ...blankRow(id), ...patch, id }];
  else Object.assign(existing, patch);
  applyRows(host);
}

/** Admit one host message. Returns an ack when the event counted. */
export function ingest(host: IngestHost, raw: unknown): IngestAck | null {
  if (typeof raw === "object" && raw !== null) {
    const kind = (raw as { kind?: string }).kind;
    if (kind === "update-available") {
      hostStatus.markUpdateAvailable();
      return null;
    }
    if (kind === "update-downloaded") {
      hostStatus.markUpdateDownloaded();
      return null;
    }
    if (kind === "update-error") {
      const message = (raw as { message?: unknown }).message;
      hostStatus.markUpdateFailed(typeof message === "string" ? message : "the update download failed");
      return null;
    }
    if (kind === "persistence-error") {
      const message = (raw as { message?: unknown }).message;
      host.persistenceError = typeof message === "string" ? message.slice(0, 200) : "state save failed";
      return null;
    }
    if (kind === "error") {
      const message = (raw as { message?: unknown }).message;
      host.running = false;
      host.finished = true;
      host.settledStatus = null;
      host.phase = "idle";
      host.errorMessage = (typeof message === "string" ? message : "run host error").slice(0, 300);
      return null;
    }
  }
  if (!Value.Check(RunEvent, raw)) return null;
  const event = raw;
  if (event.type === "run-started") {
    if (event.runId === host.currentRunId) return null;
    if (event.seq !== 1) return null;
    host.events = [];
    host.nodeStatus = {};
    host.baseRows = [];
    host.rows = [];
    host.focusId = null;
    host.liveAt = null;
    host.finished = false;
    host.running = true;
    host.lastSeq = 0;
    host.ackedThrough = 0;
    host.hostAcked = 0;
    host.errorMessage = "";
    host.settledStatus = null;
    host.replayFrom = null;
    host.echoes = {};
    host.phase = "running";
    if (event.transport) host.transport = event.transport;
    host.currentRunId = event.runId;
    for (const id of event.order ?? []) upsert(host, id, blankRow(id, "queued"));
  } else if (host.currentRunId !== event.runId || host.finished) {
    return null;
  } else if (event.seq !== host.lastSeq + 1) {
    return null;
  }

  host.events.push(event);
  if (host.events.length > EVENT_HISTORY_LIMIT) host.events.splice(0, host.events.length - EVENT_HISTORY_LIMIT);
  host.lastSeq = event.seq;

  if (event.type === "node-status") {
    const patch: Partial<RunRow> = { status: event.status };
    if (event.sentence) patch.sentence = event.sentence;
    if (event.body !== undefined) patch.body = event.body;
    upsert(host, event.nodeId, patch);
  }
  if (event.type === "run-finished") {
    host.hostAcked = event.ackedThrough;
    host.finished = true;
    host.running = false;
    host.settledStatus = event.status;
    host.phase = event.phase;
    host.errorMessage = event.status === "cancelled" ? "" : host.errorMessage;
    const entry: RunSummaryT = {
      id: event.runId,
      graphPath: host.graphKey(),
      transport: host.transport,
      phase: event.phase,
      startedAt: host.events[0]?.at ?? event.at,
      finishedAt: event.at,
      agents: host.rows.slice(0, 40).map((row) => ({
        id: row.id,
        status: row.status,
        sentence: row.sentence.slice(0, 120),
      })),
    };
    if (Value.Check(RunSummary, entry)) host.remember(entry);
  }
  return { runId: event.runId, seq: event.seq };
}
