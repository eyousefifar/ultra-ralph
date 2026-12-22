import { afterEach, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  JournalError,
  WorkflowJournal,
  openWorkflowJournal,
  type JournalArtifact,
  type JournalEvent,
} from "./sqlite-journal";

const tempDirs: string[] = [];
const journals: WorkflowJournal[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-journal-"));
  tempDirs.push(dir);
  return dir;
}

function openAt(dbPath: string, options?: Parameters<typeof openWorkflowJournal>[1]): WorkflowJournal {
  const journal = openWorkflowJournal(dbPath, options);
  journals.push(journal);
  return journal;
}

afterEach(() => {
  for (const journal of journals.splice(0)) journal.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function runInput(runId: string, overrides: Partial<Parameters<WorkflowJournal["upsertRun"]>[0]> = {}) {
  return {
    runId,
    workflowId: "ultra/demo",
    workflowVersion: "0.1.0",
    irHash: "sha256:" + "a".repeat(64),
    status: "running",
    ...overrides,
  };
}

function event(runId: string, seq: number, extra: Record<string, unknown> = {}): JournalEvent {
  return { runId, seq, at: 1000 + seq, type: "step.started", ...extra };
}

function artifact(overrides: Partial<JournalArtifact> = {}): JournalArtifact {
  return {
    name: "out",
    mediaType: "application/json",
    path: "outputs/out.json",
    sha256: "sha256:" + "b".repeat(64),
    stepId: "step-1",
    attempt: 1,
    bytes: 12,
    ...overrides,
  };
}

function expectJournalError(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error("expected JournalError");
  } catch (error) {
    expect(error).toBeInstanceOf(JournalError);
    expect((error as JournalError).code).toBe(code as never);
  }
}

describe("workflow journal", () => {
  it("opens in WAL mode, creates parent dirs and persists across reopen", () => {
    const dir = tempDir();
    const dbPath = path.join(dir, "nested", "runs.sqlite");
    const journal = openAt(dbPath);
    journal.upsertRun(
      runInput("run-1", {
        status: "done",
        createdAt: 100,
        updatedAt: 200,
        finishedAt: 300,
        manifest: { runId: "run-1", nested: { ok: true } },
      }),
    );
    journal.appendEvent(event("run-1", 1, { stepId: "a" }));
    journal.recordArtifact("run-1", artifact());

    const check = new Database(dbPath);
    try {
      expect(check.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
      expect(check.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version).toBe(1);
    } finally {
      check.close();
    }

    journal.close();
    expect(journal.isClosed).toBe(true);
    journal.close();

    const reopened = openAt(dbPath);
    const run = reopened.getRun("run-1");
    expect(run).toEqual({
      runId: "run-1",
      workflowId: "ultra/demo",
      workflowVersion: "0.1.0",
      irHash: "sha256:" + "a".repeat(64),
      status: "done",
      createdAt: 100,
      updatedAt: 200,
      finishedAt: 300,
      manifest: { runId: "run-1", nested: { ok: true } },
    });
    expect(reopened.getEvents("run-1")).toEqual([event("run-1", 1, { stepId: "a" })]);
    expect(reopened.getArtifacts("run-1")).toEqual([artifact()]);
  });

  it("upserts runs, preserves omitted fields on update, lists/filters and deletes", () => {
    const journal = openAt(":memory:");
    const created = journal.upsertRun(runInput("run-1", { createdAt: 10, updatedAt: 10, manifest: { v: 1 } }));
    expect(created).toMatchObject({
      runId: "run-1",
      status: "running",
      createdAt: 10,
      updatedAt: 10,
      finishedAt: null,
      manifest: { v: 1 },
    });
    expect(
      journal.upsertRun(
        runInput("run-2", {
          createdAt: 20,
          workflowId: "ultra/other",
          status: "queued",
        }),
      ).runId,
    ).toBe("run-2");

    const updated = journal.upsertRun(runInput("run-1", { status: "waiting", updatedAt: 30, createdAt: 999 }));
    expect(updated.createdAt).toBe(10);
    expect(updated.updatedAt).toBe(30);
    expect(updated.status).toBe("waiting");
    expect(updated.manifest).toEqual({ v: 1 });

    expect(
      journal.updateRunStatus("run-1", "done", {
        updatedAt: 40,
        finishedAt: 41,
      }),
    ).toBe(true);
    expect(journal.getRun("run-1")).toMatchObject({
      status: "done",
      updatedAt: 40,
      finishedAt: 41,
    });
    expect(
      journal.updateRunStatus("run-1", "failed", {
        updatedAt: 50,
        manifest: { v: 2 },
      }),
    ).toBe(true);
    expect(journal.getRun("run-1")).toMatchObject({
      status: "failed",
      updatedAt: 50,
      finishedAt: 41,
      manifest: { v: 2 },
    });
    expect(journal.updateRunStatus("missing", "done")).toBe(false);

    const listed = journal.listRuns();
    expect(listed.map((run) => run.runId)).toEqual(["run-2", "run-1"]);
    expect(journal.listRuns({ status: "failed" }).map((run) => run.runId)).toEqual(["run-1"]);
    expect(journal.listRuns({ workflowId: "ultra/other" }).map((run) => run.runId)).toEqual(["run-2"]);
    expect(journal.listRuns({ limit: 1 }).map((run) => run.runId)).toEqual(["run-2"]);
    expectJournalError(() => journal.listRuns({ limit: 0 }), "invalid_limit");
    expectJournalError(() => journal.listRuns({ limit: 501 }), "invalid_limit");

    expect(journal.deleteRun("run-2")).toBe(true);
    expect(journal.deleteRun("run-2")).toBe(false);
    expect(journal.getRun("run-2")).toBeNull();
  });

  it("appends events atomically with duplicate/rollback/cap handling", () => {
    const journal = openAt(":memory:", {
      maxEventsPerRun: 3,
      maxEventBytes: 1024,
    });
    journal.upsertRun(runInput("run-1", { createdAt: 1 }));
    journal.upsertRun(runInput("run-2", { createdAt: 2 }));

    journal.appendEvent(event("run-1", 1, { stepId: "a" }));
    expect(journal.appendEvents([event("run-1", 2), event("run-1", 3, { type: "run.done" })])).toBe(2);
    expect(journal.getEvents("run-1").map((item) => item.seq)).toEqual([1, 2, 3]);
    expect(journal.getEvents("run-1", { afterSeq: 1 }).map((item) => item.seq)).toEqual([2, 3]);
    expect(journal.getEvents("run-1", { afterSeq: 1, limit: 1 }).map((item) => item.seq)).toEqual([2]);

    journal.appendEvent(event("run-2", 1));
    expectJournalError(() => journal.appendEvent(event("run-2", 1)), "duplicate_event");
    expectJournalError(() => journal.appendEvent(event("missing", 1)), "run_not_found");
    expectJournalError(() => journal.appendEvent(event("run-1", 4)), "event_limit");
    expectJournalError(() => journal.appendEvents([event("run-2", 2), event("run-2", 2)]), "duplicate_event");
    expect(journal.getEvents("run-2").map((item) => item.seq)).toEqual([1]);
    expectJournalError(() => journal.appendEvent(event("run-2", 2, { detail: "x".repeat(2000) })), "payload_too_large");
    expectJournalError(() => journal.appendEvent({ ...event("run-2", 1), seq: 0 }), "invalid_event");
    expectJournalError(() => journal.appendEvent({ ...event("run-2", 1), type: "" }), "invalid_event");

    expectJournalError(() => journal.getEvents("run-1", { limit: 0 }), "invalid_limit");
    expectJournalError(() => journal.getEvents("run-1", { afterSeq: -1 }), "invalid_limit");
  });

  it("records artifacts atomically with upsert and caps", () => {
    const journal = openAt(":memory:", { maxArtifactsPerRun: 1 });
    journal.upsertRun(runInput("run-1", { createdAt: 1 }));

    const recorded = journal.recordArtifact("run-1", artifact());
    expect(recorded).toEqual(artifact());
    journal.recordArtifact("run-1", artifact({ bytes: 99, mediaType: "text/plain" }));
    expect(journal.getArtifacts("run-1")).toEqual([artifact({ bytes: 99, mediaType: "text/plain" })]);

    expectJournalError(() => journal.recordArtifact("run-1", artifact({ name: "second" })), "artifact_limit");
    expectJournalError(() => journal.recordArtifact("missing", artifact()), "run_not_found");
    expectJournalError(() => journal.recordArtifact("run-1", artifact({ attempt: -1 })), "invalid_artifact");
    expectJournalError(() => journal.recordArtifact("run-1", artifact({ bytes: -1 })), "invalid_artifact");

    journal.upsertRun(runInput("run-2", { createdAt: 2 }));
    journal.recordArtifact("run-2", artifact({ name: "zeta", stepId: "b" }));
    journal.upsertRun(runInput("run-3", { createdAt: 3 }));
    journal.recordArtifact("run-3", artifact({ name: "alpha" }));
    expect(journal.getArtifacts("run-3").map((item) => item.name)).toEqual(["alpha"]);
    expect(journal.getArtifacts("missing")).toEqual([]);
  });

  it("prunes oldest runs when maxRuns is exceeded and cascades child rows", () => {
    const journal = openAt(":memory:", { maxRuns: 2 });
    journal.upsertRun(runInput("run-old", { createdAt: 1 }));
    journal.appendEvent(event("run-old", 1));
    journal.recordArtifact("run-old", artifact());
    journal.upsertRun(runInput("run-mid", { createdAt: 2 }));
    journal.appendEvent(event("run-mid", 1));
    journal.upsertRun(runInput("run-new", { createdAt: 3 }));

    expect(journal.listRuns().map((run) => run.runId)).toEqual(["run-new", "run-mid"]);
    expect(journal.getRun("run-old")).toBeNull();
    expect(journal.getEvents("run-old")).toEqual([]);
    expect(journal.getArtifacts("run-old")).toEqual([]);
    expect(journal.getEvents("run-mid")).toHaveLength(1);
  });

  it("supports atomic transactions with rollback and replay snapshots", () => {
    const journal = openAt(":memory:");
    expect(() =>
      journal.transaction(() => {
        journal.upsertRun(runInput("rollback-run", { createdAt: 1 }));
        journal.appendEvent(event("rollback-run", 1));
        throw new Error("abort");
      }),
    ).toThrow(JournalError);
    expect(journal.getRun("rollback-run")).toBeNull();

    journal.transaction(() => {
      journal.upsertRun(runInput("run-1", { createdAt: 1, status: "done" }));
      journal.appendEvent(event("run-1", 1));
      journal.appendEvent(event("run-1", 2));
      journal.recordArtifact("run-1", artifact());
    });
    const replay = journal.replayRun("run-1");
    expect(replay.run?.runId).toBe("run-1");
    expect(replay.events.map((item) => item.seq)).toEqual([1, 2]);
    expect(replay.artifacts).toEqual([artifact()]);
    expect(journal.replayRun("run-1", { limit: 1 }).events).toHaveLength(1);
    expect(journal.replayRun("missing")).toEqual({
      run: null,
      events: [],
      artifacts: [],
    });
  });

  it("validates inputs, options and closed state", () => {
    expectJournalError(() => openWorkflowJournal(""), "invalid_options");
    expectJournalError(() => openWorkflowJournal(":memory:", { maxRuns: 0 }), "invalid_options");
    expectJournalError(() => openWorkflowJournal(":memory:", { busyTimeoutMs: -1 }), "invalid_options");

    const journal = openAt(":memory:");
    expectJournalError(() => journal.upsertRun(runInput("../bad")), "invalid_run_id");
    expectJournalError(() => journal.upsertRun(runInput("run-1", { createdAt: -5 })), "invalid_run");
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expectJournalError(() => journal.upsertRun(runInput("run-1", { manifest: cyclic })), "invalid_run");
    expectJournalError(() => journal.getRun("../bad"), "invalid_run_id");
    expectJournalError(() => journal.transaction(42 as never), "invalid_options");

    journal.close();
    expectJournalError(() => journal.getRun("run-1"), "closed");
    expectJournalError(() => journal.upsertRun(runInput("run-1")), "closed");
    expectJournalError(() => journal.transaction(() => 1), "closed");
  });

  it("caps manifest size and run fields", () => {
    const journal = openAt(":memory:", { maxManifestBytes: 64 });
    expectJournalError(
      () => journal.upsertRun(runInput("run-1", { manifest: { text: "x".repeat(100) } })),
      "payload_too_large",
    );
    expectJournalError(() => journal.upsertRun(runInput("run-1", { workflowId: "" })), "invalid_run");
    expectJournalError(() => journal.upsertRun(runInput("run-1", { status: "" })), "invalid_run");
  });
});
