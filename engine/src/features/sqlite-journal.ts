import fs from "node:fs";
import path from "node:path";
import { Database } from "bun:sqlite";
import {
  JournalError,
  SCHEMA_SQL,
  journalErrorMessage,
  parseJson,
  resolveJournalOptions,
  rowToRun,
  serializeJson,
  validateArtifact,
  validateEvent,
  validateLimit,
  validateRunId,
  validateText,
  validateTimestamp,
  type ArtifactRow,
  type EventRow,
  type GetEventsOptions,
  type JournalArtifact,
  type JournalEvent,
  type JournalEventEnvelope,
  type JournalOptions,
  type JournalRunInput,
  type JournalRunRecord,
  type JournalRunReplay,
  type ListRunsOptions,
  type ResolvedJournalOptions,
  type RunRow,
  type UpdateRunStatusOptions,
} from "./sqlite-journal-model";

export * from "./sqlite-journal-model";

/**
 * Small durable workflow journal backed by `bun:sqlite` in WAL mode.
 *
 * Stores workflow run records (with an optional JSON manifest), append-only
 * per-run events keyed by monotonic `seq`, and artifact records. All
 * multi-statement writes run inside SQLite transactions; foreign keys cascade
 * on run deletion. Caps are configurable per journal (see JournalOptions).
 */

/**
 * SQLite-backed workflow journal. Open one per process (single writer) at
 * `<data-dir>/runs.sqlite`; WAL allows readers alongside the writer.
 */
export class WorkflowJournal {
  private readonly db: Database;
  private readonly options: ResolvedJournalOptions;
  private readonly location: string;
  private closed = false;

  constructor(dbPath: string, options: JournalOptions = {}) {
    if (typeof dbPath !== "string" || dbPath.trim() === "") {
      throw new JournalError("invalid_options", "journal path must be a non-empty string");
    }
    this.options = resolveJournalOptions(options);
    this.location = dbPath === ":memory:" ? dbPath : path.resolve(dbPath);
    let db: Database | null = null;
    try {
      if (this.location !== ":memory:") {
        fs.mkdirSync(path.dirname(this.location), { recursive: true });
      }
      db = new Database(this.location, { create: true });
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA synchronous = NORMAL");
      db.exec("PRAGMA foreign_keys = ON");
      db.exec(`PRAGMA busy_timeout = ${this.options.busyTimeoutMs}`);
      db.exec(SCHEMA_SQL);
      db.exec("PRAGMA user_version = 1");
      this.db = db;
    } catch (error) {
      try {
        db?.close();
      } catch {
        /* best-effort cleanup */
      }
      throw new JournalError("open_failed", `journal could not be opened: ${journalErrorMessage(error)}`, {
        cause: error,
      });
    }
  }

  get path(): string {
    return this.location;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  private assertOpen(): void {
    if (this.closed) throw new JournalError("closed", "journal is closed");
  }

  /** Current SQLite journal mode (`wal` for file databases). */
  journalMode(): string {
    this.assertOpen();
    const row = this.db.query<{ journal_mode?: string }, []>("PRAGMA journal_mode").get();
    return row?.journal_mode ?? "";
  }

  private execTransaction<T>(fn: () => T): T {
    this.assertOpen();
    const transaction = this.db.transaction(fn);
    return transaction();
  }

  /** Run a callback atomically inside a SQLite transaction. */
  transaction<T>(fn: () => T): T {
    this.assertOpen();
    if (typeof fn !== "function") {
      throw new JournalError("invalid_options", "transaction callback must be a function");
    }
    try {
      return this.execTransaction(fn);
    } catch (error) {
      if (error instanceof JournalError) throw error;
      throw new JournalError("database_error", `journal transaction failed: ${journalErrorMessage(error)}`, {
        cause: error,
      });
    }
  }

  private readRunRow(runId: string): RunRow | null {
    return this.db
      .query<RunRow, [string]>(
        "SELECT run_id, workflow_id, workflow_version, ir_hash, status, manifest_json, created_at, updated_at, finished_at FROM runs WHERE run_id = ?",
      )
      .get(runId);
  }

  private runExists(runId: string): boolean {
    const row = this.db.query<{ found: number }, [string]>("SELECT 1 AS found FROM runs WHERE run_id = ?").get(runId);
    return row !== null;
  }

  /**
   * Insert or update a run record atomically. On update, omitted fields keep
   * their existing values and `createdAt` is immutable. Inserting a new run
   * when at `maxRuns` prunes the oldest runs (and cascades their events and
   * artifacts) in the same transaction.
   */
  upsertRun(input: JournalRunInput): JournalRunRecord {
    this.assertOpen();
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new JournalError("invalid_run", "run input must be an object");
    }
    const runId = validateRunId(input.runId);
    const workflowId = validateText(input.workflowId, "workflowId", 160);
    const workflowVersion = validateText(input.workflowVersion, "workflowVersion", 160);
    const irHash = validateText(input.irHash, "irHash", 200);
    const status = validateText(input.status, "status", 40);
    const createdAtInput =
      input.createdAt !== undefined ? (validateTimestamp(input.createdAt, "createdAt") as number) : undefined;
    const updatedAtInput =
      input.updatedAt !== undefined ? (validateTimestamp(input.updatedAt, "updatedAt") as number) : undefined;
    const finishedAtInput =
      input.finishedAt !== undefined
        ? (validateTimestamp(input.finishedAt, "finishedAt", true) as number | null)
        : undefined;
    let manifestProvided = false;
    let manifestJsonInput: string | null = null;
    if (input.manifest !== undefined) {
      manifestProvided = true;
      manifestJsonInput = serializeJson(input.manifest, this.options.maxManifestBytes, "run manifest", "invalid_run");
    }

    try {
      return this.execTransaction(() => {
        const existing = this.readRunRow(runId);
        const now = Date.now();
        const createdAt = existing?.created_at ?? createdAtInput ?? now;
        const updatedAt = updatedAtInput ?? now;
        const finishedAt = finishedAtInput !== undefined ? finishedAtInput : (existing?.finished_at ?? null);
        const manifestJson = manifestProvided ? manifestJsonInput : (existing?.manifest_json ?? null);

        if (existing === null) {
          const countRow = this.db.query<{ count: number }, []>("SELECT COUNT(*) AS count FROM runs").get();
          const count = countRow?.count ?? 0;
          if (count >= this.options.maxRuns) {
            const excess = count - this.options.maxRuns + 1;
            this.db
              .query<unknown, [number]>(
                "DELETE FROM runs WHERE run_id IN (SELECT run_id FROM runs ORDER BY created_at ASC, run_id ASC LIMIT ?)",
              )
              .run(excess);
          }
        }

        this.db
          .query<unknown, [string, string, string, string, string, string | null, number, number, number | null]>(
            `INSERT INTO runs (run_id, workflow_id, workflow_version, ir_hash, status, manifest_json, created_at, updated_at, finished_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(run_id) DO UPDATE SET
               workflow_id = excluded.workflow_id,
               workflow_version = excluded.workflow_version,
               ir_hash = excluded.ir_hash,
               status = excluded.status,
               manifest_json = excluded.manifest_json,
               updated_at = excluded.updated_at,
               finished_at = excluded.finished_at`,
          )
          .run(runId, workflowId, workflowVersion, irHash, status, manifestJson, createdAt, updatedAt, finishedAt);

        const row = this.readRunRow(runId);
        if (row === null) throw new JournalError("database_error", `run ${runId} disappeared after upsert`);
        return rowToRun(row);
      });
    } catch (error) {
      if (error instanceof JournalError) throw error;
      throw new JournalError("database_error", `run could not be saved: ${journalErrorMessage(error)}`, {
        cause: error,
      });
    }
  }

  /** Fetch one run record, or null when absent. */
  getRun(runId: string): JournalRunRecord | null {
    this.assertOpen();
    const id = validateRunId(runId);
    const row = this.readRunRow(id);
    return row === null ? null : rowToRun(row);
  }

  /** Update only status/finishedAt/updatedAt/optional manifest. Returns false if absent. */
  updateRunStatus(runId: string, status: string, options: UpdateRunStatusOptions = {}): boolean {
    this.assertOpen();
    const id = validateRunId(runId);
    const nextStatus = validateText(status, "status", 40);
    if (typeof options !== "object" || options === null) {
      throw new JournalError("invalid_options", "update options must be an object");
    }
    const updatedAtInput =
      options.updatedAt !== undefined ? (validateTimestamp(options.updatedAt, "updatedAt") as number) : undefined;
    const finishedAtInput =
      options.finishedAt !== undefined
        ? (validateTimestamp(options.finishedAt, "finishedAt", true) as number | null)
        : undefined;
    const manifestJsonInput =
      options.manifest !== undefined
        ? serializeJson(options.manifest, this.options.maxManifestBytes, "run manifest", "invalid_run")
        : undefined;
    try {
      return this.execTransaction(() => {
        const existing = this.readRunRow(id);
        if (existing === null) return false;
        const result = this.db
          .query<unknown, [string, number, number | null, string | null, string]>(
            "UPDATE runs SET status = ?, updated_at = ?, finished_at = ?, manifest_json = ? WHERE run_id = ?",
          )
          .run(
            nextStatus,
            updatedAtInput ?? Date.now(),
            finishedAtInput !== undefined ? finishedAtInput : existing.finished_at,
            manifestJsonInput !== undefined ? manifestJsonInput : existing.manifest_json,
            id,
          );
        return result.changes > 0;
      });
    } catch (error) {
      if (error instanceof JournalError) throw error;
      throw new JournalError("database_error", `run status could not be updated: ${journalErrorMessage(error)}`, {
        cause: error,
      });
    }
  }

  /** Delete a run and cascade its events/artifacts. Returns false if absent. */
  deleteRun(runId: string): boolean {
    this.assertOpen();
    const id = validateRunId(runId);
    try {
      const result = this.db.query<unknown, [string]>("DELETE FROM runs WHERE run_id = ?").run(id);
      return result.changes > 0;
    } catch (error) {
      throw new JournalError("database_error", `run could not be deleted: ${journalErrorMessage(error)}`, {
        cause: error,
      });
    }
  }

  /** List runs newest-first (createdAt DESC, runId ASC), capped. */
  listRuns(options: ListRunsOptions = {}): JournalRunRecord[] {
    this.assertOpen();
    if (typeof options !== "object" || options === null) {
      throw new JournalError("invalid_options", "list options must be an object");
    }
    const limit = validateLimit(options.limit, this.options.maxListLimit, "limit", 50);
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (options.status !== undefined) {
      if (typeof options.status !== "string" || options.status === "") {
        throw new JournalError("invalid_options", "status filter must be a non-empty string");
      }
      where.push("status = ?");
      params.push(options.status);
    }
    if (options.workflowId !== undefined) {
      if (typeof options.workflowId !== "string" || options.workflowId === "") {
        throw new JournalError("invalid_options", "workflowId filter must be a non-empty string");
      }
      where.push("workflow_id = ?");
      params.push(options.workflowId);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const sql = `SELECT run_id, workflow_id, workflow_version, ir_hash, status, manifest_json, created_at, updated_at, finished_at FROM runs ${clause} ORDER BY created_at DESC, run_id ASC LIMIT ?`;
    try {
      const rows = this.db.query<RunRow, (string | number)[]>(sql).all(...params, limit);
      return rows.map(rowToRun);
    } catch (error) {
      if (error instanceof JournalError) throw error;
      throw new JournalError("database_error", `runs could not be listed: ${journalErrorMessage(error)}`, {
        cause: error,
      });
    }
  }

  /**
   * Append events atomically. All events are validated before the transaction;
   * any duplicate seq, missing run, cap breach or error rolls back the batch.
   * Returns the number of events appended.
   */
  appendEvents<T extends JournalEventEnvelope>(events: readonly T[]): number {
    this.assertOpen();
    if (!Array.isArray(events)) {
      throw new JournalError("invalid_event", "events must be an array");
    }
    if (events.length === 0) return 0;
    if (events.length > this.options.maxEventsPerRun) {
      throw new JournalError(
        "event_limit",
        `cannot append ${events.length} events, above the ${this.options.maxEventsPerRun} per-run cap`,
      );
    }
    const validated = events.map((event) => validateEvent(event, this.options.maxEventBytes));
    const newPerRun = new Map<string, number>();
    for (const event of validated) {
      newPerRun.set(event.runId, (newPerRun.get(event.runId) ?? 0) + 1);
    }
    try {
      return this.execTransaction(() => {
        for (const [runId, added] of newPerRun) {
          if (!this.runExists(runId)) {
            throw new JournalError("run_not_found", `run ${runId} does not exist in the journal`);
          }
          const countRow = this.db
            .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM events WHERE run_id = ?")
            .get(runId);
          const existing = countRow?.count ?? 0;
          if (existing + added > this.options.maxEventsPerRun) {
            throw new JournalError(
              "event_limit",
              `run ${runId} would exceed the ${this.options.maxEventsPerRun} events cap`,
            );
          }
        }
        const insert = this.db.query<unknown, [string, number, number, string, string]>(
          "INSERT INTO events (run_id, seq, at, type, payload_json) VALUES (?, ?, ?, ?, ?)",
        );
        for (const event of validated) {
          insert.run(event.runId, event.seq, event.at, event.type, event.payloadJson);
        }
        return validated.length;
      });
    } catch (error) {
      if (error instanceof JournalError) throw error;
      const message = journalErrorMessage(error);
      const code = (error as { code?: unknown } | null)?.code;
      if (
        code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
        code === "SQLITE_CONSTRAINT_UNIQUE" ||
        /UNIQUE constraint failed/i.test(message)
      ) {
        throw new JournalError("duplicate_event", `event sequence already exists: ${message}`, { cause: error });
      }
      if (code === "SQLITE_CONSTRAINT_FOREIGNKEY" || /FOREIGN KEY constraint failed/i.test(message)) {
        throw new JournalError("run_not_found", `run does not exist in the journal: ${message}`, { cause: error });
      }
      throw new JournalError("database_error", `events could not be appended: ${message}`, { cause: error });
    }
  }

  /** Append a single event atomically (convenience around `appendEvents`). */
  appendEvent<T extends JournalEventEnvelope>(event: T): void {
    this.appendEvents([event]);
  }

  /** Read events for a run in ascending seq order, capped. */
  getEvents(runId: string, options: GetEventsOptions = {}): JournalEvent[] {
    this.assertOpen();
    const id = validateRunId(runId);
    if (typeof options !== "object" || options === null) {
      throw new JournalError("invalid_options", "event query options must be an object");
    }
    const limit = validateLimit(options.limit, this.options.maxListLimit, "limit", this.options.maxListLimit);
    const afterSeq = options.afterSeq ?? 0;
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) {
      throw new JournalError("invalid_limit", "afterSeq must be a non-negative safe integer");
    }
    try {
      const rows = this.db
        .query<EventRow, [string, number, number]>(
          "SELECT payload_json FROM events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
        )
        .all(id, afterSeq, limit);
      return rows.map((row) => {
        const parsed = parseJson(row.payload_json, `run ${id} event`);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new JournalError("database_error", `run ${id} event payload is not an object`);
        }
        return parsed as JournalEvent;
      });
    } catch (error) {
      if (error instanceof JournalError) throw error;
      throw new JournalError("database_error", `events could not be read: ${journalErrorMessage(error)}`, {
        cause: error,
      });
    }
  }

  /**
   * Insert or update an artifact record atomically. New artifacts beyond
   * `maxArtifactsPerRun` are rejected; updating an existing key is allowed.
   */
  recordArtifact(runId: string, artifact: JournalArtifact): JournalArtifact {
    this.assertOpen();
    const id = validateRunId(runId);
    const valid = validateArtifact(artifact);
    try {
      return this.execTransaction(() => {
        if (!this.runExists(id)) {
          throw new JournalError("run_not_found", `run ${id} does not exist in the journal`);
        }
        const existing = this.db
          .query<{ found: number }, [string, string, string, number]>(
            "SELECT 1 AS found FROM artifacts WHERE run_id = ? AND name = ? AND step_id = ? AND attempt = ?",
          )
          .get(id, valid.name, valid.stepId, valid.attempt);
        if (existing === null) {
          const countRow = this.db
            .query<{ count: number }, [string]>("SELECT COUNT(*) AS count FROM artifacts WHERE run_id = ?")
            .get(id);
          if ((countRow?.count ?? 0) >= this.options.maxArtifactsPerRun) {
            throw new JournalError(
              "artifact_limit",
              `run ${id} has reached the ${this.options.maxArtifactsPerRun} artifacts cap`,
            );
          }
        }
        this.db
          .query<unknown, [string, string, string, number, string, string, string, number]>(
            `INSERT INTO artifacts (run_id, name, step_id, attempt, media_type, path, sha256, bytes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(run_id, name, step_id, attempt) DO UPDATE SET
               media_type = excluded.media_type,
               path = excluded.path,
               sha256 = excluded.sha256,
               bytes = excluded.bytes`,
          )
          .run(id, valid.name, valid.stepId, valid.attempt, valid.mediaType, valid.path, valid.sha256, valid.bytes);
        return valid;
      });
    } catch (error) {
      if (error instanceof JournalError) throw error;
      throw new JournalError("database_error", `artifact could not be recorded: ${journalErrorMessage(error)}`, {
        cause: error,
      });
    }
  }

  /** Read artifacts for a run ordered by name, stepId and attempt, capped. */
  getArtifacts(runId: string, options: { limit?: number } = {}): JournalArtifact[] {
    this.assertOpen();
    const id = validateRunId(runId);
    if (typeof options !== "object" || options === null) {
      throw new JournalError("invalid_options", "artifact query options must be an object");
    }
    const limit = validateLimit(options.limit, this.options.maxListLimit, "limit", this.options.maxListLimit);
    try {
      const rows = this.db
        .query<ArtifactRow, [string, number]>(
          "SELECT name, media_type, path, sha256, step_id, attempt, bytes FROM artifacts WHERE run_id = ? ORDER BY name ASC, step_id ASC, attempt ASC LIMIT ?",
        )
        .all(id, limit);
      return rows.map((row) => ({
        name: row.name,
        mediaType: row.media_type,
        path: row.path,
        sha256: row.sha256,
        stepId: row.step_id,
        attempt: row.attempt,
        bytes: row.bytes,
      }));
    } catch (error) {
      if (error instanceof JournalError) throw error;
      throw new JournalError("database_error", `artifacts could not be read: ${journalErrorMessage(error)}`, {
        cause: error,
      });
    }
  }

  /**
   * Read a consistent snapshot of one run plus its events and artifacts in a
   * single SQLite read transaction.
   */
  replayRun(runId: string, options: GetEventsOptions = {}): JournalRunReplay {
    this.assertOpen();
    const id = validateRunId(runId);
    return this.execTransaction(() => ({
      run: this.getRun(id),
      events: this.getEvents(id, options),
      artifacts: this.getArtifacts(id),
    }));
  }

  /** Close the database connection. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } catch {
      /* closing is best-effort */
    }
  }
}

/** Open a workflow journal at `dbPath` (use `":memory:"` for tests). */
export function openWorkflowJournal(dbPath: string, options: JournalOptions = {}): WorkflowJournal {
  return new WorkflowJournal(dbPath, options);
}
