/**
 * Workflow journal types, caps, validation and SQLite schema.
 *
 * Kept separate from the database class so the public API stays compact while
 * this module remains the single source of validation rules.
 */

export const JOURNAL_DEFAULT_MAX_RUNS = 500;
export const JOURNAL_DEFAULT_MAX_EVENTS_PER_RUN = 10_000;
export const JOURNAL_DEFAULT_MAX_ARTIFACTS_PER_RUN = 500;
export const JOURNAL_DEFAULT_MAX_EVENT_BYTES = 64 * 1024;
export const JOURNAL_DEFAULT_MAX_MANIFEST_BYTES = 512 * 1024;
export const JOURNAL_DEFAULT_MAX_LIST_LIMIT = 500;
export const JOURNAL_DEFAULT_BUSY_TIMEOUT_MS = 5_000;

const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export type JournalErrorCode =
  | "invalid_options"
  | "invalid_run"
  | "invalid_run_id"
  | "invalid_event"
  | "invalid_artifact"
  | "payload_too_large"
  | "run_not_found"
  | "event_limit"
  | "artifact_limit"
  | "duplicate_event"
  | "invalid_limit"
  | "open_failed"
  | "closed"
  | "database_error";

export class JournalError extends Error {
  readonly code: JournalErrorCode;

  constructor(code: JournalErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "JournalError";
    this.code = code;
  }
}

export interface JournalOptions {
  /** Maximum runs retained; oldest runs are pruned on insert. Default 500. */
  maxRuns?: number;
  /** Maximum events per run. Default 10,000. */
  maxEventsPerRun?: number;
  /** Maximum artifacts per run. Default 500. */
  maxArtifactsPerRun?: number;
  /** Maximum UTF-8 bytes of one event JSON payload. Default 64 KiB. */
  maxEventBytes?: number;
  /** Maximum UTF-8 bytes of one run manifest JSON. Default 512 KiB. */
  maxManifestBytes?: number;
  /** Maximum limit accepted by list/get queries. Default 500. */
  maxListLimit?: number;
  /** SQLite busy timeout in milliseconds. Default 5000. */
  busyTimeoutMs?: number;
}

export interface JournalRunInput {
  runId: string;
  workflowId: string;
  workflowVersion: string;
  irHash: string;
  status: string;
  /** Defaults to existing value on update, or `Date.now()` on insert. */
  createdAt?: number;
  /** Defaults to `Date.now()`. */
  updatedAt?: number;
  /** Nullable; defaults to existing value or null. */
  finishedAt?: number | null;
  /** Optional JSON-serializable manifest. Omit to preserve existing on update. */
  manifest?: unknown;
}

export interface JournalRunRecord {
  runId: string;
  workflowId: string;
  workflowVersion: string;
  irHash: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  manifest: unknown | null;
}

export interface JournalEventEnvelope {
  runId: string;
  seq: number;
  at: number;
  type: string;
}

export type JournalEvent = JournalEventEnvelope & Record<string, unknown>;

export interface JournalArtifact {
  name: string;
  mediaType: string;
  path: string;
  sha256: string;
  stepId: string;
  attempt: number;
  bytes: number;
}

export interface JournalRunReplay {
  run: JournalRunRecord | null;
  events: JournalEvent[];
  artifacts: JournalArtifact[];
}

export interface ListRunsOptions {
  limit?: number;
  status?: string;
  workflowId?: string;
}

export interface GetEventsOptions {
  afterSeq?: number;
  limit?: number;
}

export interface UpdateRunStatusOptions {
  updatedAt?: number;
  finishedAt?: number | null;
  manifest?: unknown;
}

export interface ResolvedJournalOptions {
  maxRuns: number;
  maxEventsPerRun: number;
  maxArtifactsPerRun: number;
  maxEventBytes: number;
  maxManifestBytes: number;
  maxListLimit: number;
  busyTimeoutMs: number;
}

export interface RunRow {
  run_id: string;
  workflow_id: string;
  workflow_version: string;
  ir_hash: string;
  status: string;
  manifest_json: string | null;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
}

export interface EventRow {
  payload_json: string;
}

export interface ArtifactRow {
  name: string;
  media_type: string;
  path: string;
  sha256: string;
  step_id: string;
  attempt: number;
  bytes: number;
}

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  workflow_id TEXT NOT NULL,
  workflow_version TEXT NOT NULL,
  ir_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  manifest_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_runs_created ON runs(created_at DESC, run_id ASC);
CREATE TABLE IF NOT EXISTS events (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  PRIMARY KEY (run_id, seq),
  FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_events_type ON events(run_id, type);
CREATE TABLE IF NOT EXISTS artifacts (
  run_id TEXT NOT NULL,
  name TEXT NOT NULL,
  step_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  media_type TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (run_id, name, step_id, attempt),
  FOREIGN KEY (run_id) REFERENCES runs(run_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_artifacts_run ON artifacts(run_id);
`;

export function journalErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function positiveInt(value: number | undefined, fallback: number, name: string): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < 1) {
    throw new JournalError("invalid_options", `${name} must be a positive safe integer`);
  }
  return resolved;
}

export function resolveJournalOptions(options: JournalOptions): ResolvedJournalOptions {
  if (typeof options !== "object" || options === null) {
    throw new JournalError("invalid_options", "journal options must be an object");
  }
  const busyTimeoutMs = options.busyTimeoutMs ?? JOURNAL_DEFAULT_BUSY_TIMEOUT_MS;
  if (!Number.isSafeInteger(busyTimeoutMs) || busyTimeoutMs < 0) {
    throw new JournalError("invalid_options", "busyTimeoutMs must be a non-negative safe integer");
  }
  return {
    maxRuns: positiveInt(options.maxRuns, JOURNAL_DEFAULT_MAX_RUNS, "maxRuns"),
    maxEventsPerRun: positiveInt(options.maxEventsPerRun, JOURNAL_DEFAULT_MAX_EVENTS_PER_RUN, "maxEventsPerRun"),
    maxArtifactsPerRun: positiveInt(
      options.maxArtifactsPerRun,
      JOURNAL_DEFAULT_MAX_ARTIFACTS_PER_RUN,
      "maxArtifactsPerRun",
    ),
    maxEventBytes: positiveInt(options.maxEventBytes, JOURNAL_DEFAULT_MAX_EVENT_BYTES, "maxEventBytes"),
    maxManifestBytes: positiveInt(options.maxManifestBytes, JOURNAL_DEFAULT_MAX_MANIFEST_BYTES, "maxManifestBytes"),
    maxListLimit: positiveInt(options.maxListLimit, JOURNAL_DEFAULT_MAX_LIST_LIMIT, "maxListLimit"),
    busyTimeoutMs,
  };
}

export function validateRunId(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 80 || !RUN_ID_PATTERN.test(value)) {
    throw new JournalError("invalid_run_id", "runId must be 1-80 characters matching [A-Za-z0-9][A-Za-z0-9._:-]*");
  }
  return value;
}

export function validateText(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== "string" || value.length < 1 || value.length > maxLength || value.includes("\0")) {
    throw new JournalError("invalid_run", `${name} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value;
}

export function validateTimestamp(value: unknown, name: string, allowNull = false): number | null {
  if (value === null && allowNull) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new JournalError("invalid_run", `${name} must be a non-negative integer timestamp`);
  }
  return value;
}

export function validateLimit(value: number | undefined, maxLimit: number, name: string, fallback: number): number {
  const resolved = value ?? Math.min(fallback, maxLimit);
  if (!Number.isSafeInteger(resolved) || resolved < 1 || resolved > maxLimit) {
    throw new JournalError("invalid_limit", `${name} must be an integer from 1 to ${maxLimit}`);
  }
  return resolved;
}

export function serializeJson(
  value: unknown,
  maxBytes: number,
  label: string,
  errorCode: JournalErrorCode = "invalid_event",
): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch (error) {
    throw new JournalError(errorCode, `${label} is not JSON-serializable`, {
      cause: error,
    });
  }
  if (json === undefined) {
    throw new JournalError(errorCode, `${label} is not JSON-serializable`);
  }
  const bytes = Buffer.byteLength(json, "utf8");
  if (bytes > maxBytes) {
    throw new JournalError("payload_too_large", `${label} is ${bytes} bytes, above the ${maxBytes} byte cap`);
  }
  return json;
}

export function parseJson(json: string, label: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch (error) {
    throw new JournalError("database_error", `${label} contains invalid JSON`, {
      cause: error,
    });
  }
}

interface ValidatedEvent {
  runId: string;
  seq: number;
  at: number;
  type: string;
  payloadJson: string;
}

export function validateEvent(event: unknown, maxBytes: number): ValidatedEvent {
  if (typeof event !== "object" || event === null || Array.isArray(event)) {
    throw new JournalError("invalid_event", "event must be an object");
  }
  const record = event as Record<string, unknown>;
  let runId: string;
  try {
    runId = validateRunId(record.runId);
  } catch (error) {
    throw new JournalError("invalid_event", error instanceof Error ? error.message : String(error), { cause: error });
  }
  const seq = record.seq;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1) {
    throw new JournalError("invalid_event", "event seq must be a positive safe integer");
  }
  const at = record.at;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) {
    throw new JournalError("invalid_event", "event at must be a non-negative safe integer timestamp");
  }
  const type = record.type;
  if (typeof type !== "string" || type.length < 1 || type.length > 120 || type.includes("\0")) {
    throw new JournalError("invalid_event", "event type must be a non-empty string of at most 120 characters");
  }
  const normalized = { ...record, runId, seq, at, type };
  const payloadJson = serializeJson(normalized, maxBytes, `event ${runId}#${seq}`);
  return { runId, seq, at, type, payloadJson };
}

export function validateArtifact(artifact: unknown): JournalArtifact {
  if (typeof artifact !== "object" || artifact === null || Array.isArray(artifact)) {
    throw new JournalError("invalid_artifact", "artifact must be an object");
  }
  const record = artifact as Record<string, unknown>;
  const requireString = (field: string, maxLength: number): string => {
    const value = record[field];
    if (typeof value !== "string" || value.length < 1 || value.length > maxLength || value.includes("\0")) {
      throw new JournalError(
        "invalid_artifact",
        `artifact.${field} must be a non-empty string of at most ${maxLength} characters`,
      );
    }
    return value;
  };
  const name = requireString("name", 120);
  const mediaType = requireString("mediaType", 120);
  const artifactPath = requireString("path", 320);
  const sha256 = requireString("sha256", 200);
  const stepId = requireString("stepId", 120);
  const attempt = record.attempt;
  if (typeof attempt !== "number" || !Number.isSafeInteger(attempt) || attempt < 0 || attempt > 1_000) {
    throw new JournalError("invalid_artifact", "artifact.attempt must be an integer from 0 to 1000");
  }
  const bytes = record.bytes;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > 1_000_000_000) {
    throw new JournalError("invalid_artifact", "artifact.bytes must be an integer from 0 to 1e9");
  }
  return {
    name,
    mediaType,
    path: artifactPath,
    sha256,
    stepId,
    attempt,
    bytes,
  };
}

export function rowToRun(row: RunRow): JournalRunRecord {
  const manifest = row.manifest_json === null ? null : parseJson(row.manifest_json, `run ${row.run_id} manifest`);
  return {
    runId: row.run_id,
    workflowId: row.workflow_id,
    workflowVersion: row.workflow_version,
    irHash: row.ir_hash,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
    manifest,
  };
}
