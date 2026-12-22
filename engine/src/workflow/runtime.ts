import { randomUUID } from "node:crypto";
import type {
  ArtifactRecordT,
  GateSubmissionT,
  PendingGateT,
  RunErrorT,
  WorkflowRunEventDraft,
  WorkflowRunEventT,
  WorkflowRunManifestT,
  WorkflowRunStatusT,
} from "@shared/contracts/workflow-run";
import { evaluateCondition } from "@shared/workflow/conditions";
import { stableJson } from "@shared/workflow/hash";
import type { WorkflowLockT } from "@shared/workflow/lockfile";
import {
  RUN_MANIFEST,
  RUN_STATE,
  ArtifactStore,
  atomicWriteFile,
  defaultOutputPath,
  readJsonFile,
  resolveInside,
  writeJsonAtomic,
  type StoredInput,
} from "./artifact-store";
import type { CheckRunner } from "./checks";
import type { StepExecutor } from "./executor";
import { RunLog, isWorkflowRunState, type WorkflowRunState } from "./run-log";
import {
  acceptedByName,
  allStepsSettled,
  createStepRecords,
  descendants,
  readyEntries,
  type WorkflowStepEntry,
} from "./scheduler";
import { StepRunner } from "./step-runner";
import { validateJsonSchema } from "./schema-check";
import { errorOf, resolvedRun, type StepOutcome } from "./runtime-support";

export type WorkflowRunInputs = Readonly<Record<string, StoredInput>>;

export type WorkflowRuntimeOptions = {
  lock: WorkflowLockT;
  runDir: string;
  executor: StepExecutor;
  checks: CheckRunner;
  inputs?: WorkflowRunInputs;
  runId?: string;
  /** Continue from state.json. A fresh run refuses an existing checkpoint. */
  resume?: boolean;
  /** Gate decision that resumes a run waiting at that gate. */
  gate?: GateSubmissionT;
  /** Receives each appended run event after it is written to events.jsonl. */
  onEvent?: (event: WorkflowRunEventT) => void;
  /** Read a package file (for declared output schemas). */
  readFile?: (rel: string) => string | null;
  clock?: () => number;
  signal?: AbortSignal;
};

export type WorkflowRunResult = {
  status: WorkflowRunStatusT;
  manifest: WorkflowRunManifestT;
  runDir: string;
  error?: RunErrorT;
};

type PrepareResult = { ok: true } | { ok: false; error: RunErrorT; stateReady: boolean };

/** A sequential, headless runtime over a compiled workflow lock. */
export class WorkflowRuntime {
  private readonly options: WorkflowRuntimeOptions;
  private readonly store: ArtifactStore;
  private readonly entries: readonly WorkflowStepEntry[];
  private readonly clock: () => number;
  private state: WorkflowRunState | null = null;
  private log: RunLog | null = null;
  private runId = "";

  constructor(options: WorkflowRuntimeOptions) {
    this.options = options;
    this.store = new ArtifactStore(options.runDir);
    this.entries = options.lock.ir.steps;
    this.clock = options.clock ?? Date.now;
  }

  private now(): number {
    return Math.floor(this.clock());
  }

  private get current(): WorkflowRunState {
    if (this.state === null) throw new Error("run state is not initialized");
    return this.state;
  }

  private emit(draft: WorkflowRunEventDraft): void {
    if (this.log === null) throw new Error("event log is not initialized");
    const event = this.log.append(draft);
    this.options.onEvent?.(event);
  }

  private statePath(): string {
    const full = this.store.pathFor(RUN_STATE);
    if (full === null) throw new Error("state.json path is unsafe");
    return full;
  }

  private manifestPath(): string {
    const full = this.store.pathFor(RUN_MANIFEST);
    if (full === null) throw new Error("run.json path is unsafe");
    return full;
  }

  private buildManifest(state: WorkflowRunState): WorkflowRunManifestT {
    return {
      runId: state.runId,
      workflow: state.workflow,
      status: state.status,
      inputs: state.inputs,
      resolved: resolvedRun(),
      steps: state.steps,
      outputs: state.outputs,
      budgets: { startedAt: state.createdAt },
      cost: state.cost,
      createdAt: state.createdAt,
      ...(state.finishedAt === undefined ? {} : { finishedAt: state.finishedAt }),
      ...(state.error === undefined ? {} : { error: state.error }),
      ...(state.pendingGate === undefined ? {} : { pendingGate: state.pendingGate }),
    };
  }

  private failureManifest(error: RunErrorT): WorkflowRunManifestT {
    const createdAt = this.state?.createdAt ?? this.now();
    const runId = this.runId === "" ? (this.options.runId ?? "run-unavailable") : this.runId;
    return {
      runId,
      workflow: {
        id: this.options.lock.workflow.id,
        version: this.options.lock.workflow.version,
        irHash: this.options.lock.irHash,
      },
      status: "failed",
      inputs: this.state?.inputs ?? {},
      resolved: resolvedRun(),
      steps: this.state?.steps ?? createStepRecords(this.entries),
      outputs: this.state?.outputs ?? [],
      budgets: { startedAt: createdAt },
      cost: this.state?.cost ?? { usd: 0, tokens: 0, calls: 0 },
      createdAt,
      finishedAt: this.now(),
      error,
    };
  }

  private save(): void {
    const state = this.current;
    state.updatedAt = this.now();
    state.fingerprints = this.fingerprints();
    writeJsonAtomic(this.statePath(), state);
    writeJsonAtomic(this.manifestPath(), this.buildManifest(state));
  }

  private checkpoint(): void {
    this.save();
  }

  private prepare(): PrepareResult {
    this.store.prepare();
    return this.options.resume === true ? this.restore() : this.start();
  }

  private start(): PrepareResult {
    if (this.store.exists(RUN_STATE)) {
      const error = errorOf("contract_error", "run directory already contains state.json; use resume");
      return { ok: false, error, stateReady: false };
    }
    this.runId = this.options.runId ?? randomUUID();
    this.state = {
      version: 1,
      runId: this.runId,
      workflow: {
        id: this.options.lock.workflow.id,
        version: this.options.lock.workflow.version,
        irHash: this.options.lock.irHash,
      },
      status: "running",
      createdAt: this.now(),
      updatedAt: this.now(),
      inputs: {},
      steps: createStepRecords(this.entries),
      outputs: [],
      fingerprints: {},
      cost: { usd: 0, tokens: 0, calls: 0 },
    };
    this.log = new RunLog(this.store, this.runId, this.clock);
    this.emit({ type: "run.started", workflow: this.state.workflow });
    const staged = this.store.stageInputs(this.options.lock.ir.inputs, this.options.inputs ?? {});
    if (!staged.ok) {
      return {
        ok: false,
        error: errorOf(staged.code, staged.message, { detail: staged.detail }),
        stateReady: true,
      };
    }
    for (const artifact of staged.artifacts) this.state.inputs[artifact.name] = artifact;
    for (const decl of this.options.lock.ir.inputs) {
      if (decl.schema === undefined || !decl.mediaType.includes("json")) continue;
      if (!(decl.schema in this.options.lock.files)) {
        return {
          ok: false,
          error: errorOf("contract_error", `input schema ${decl.schema} is missing from the package`),
          stateReady: true,
        };
      }
      const schemaText = this.options.readFile?.(decl.schema);
      if (schemaText === null || schemaText === undefined) continue;
      const artifact = staged.artifacts.find((item) => item.name === decl.name);
      if (artifact === undefined) continue;
      const bytes = this.store.read(artifact.path);
      if (bytes === null) continue;
      let schema: unknown;
      let value: unknown;
      try {
        schema = JSON.parse(schemaText);
        value = JSON.parse(bytes.toString("utf8"));
      } catch {
        return {
          ok: false,
          error: errorOf("contract_error", `input ${decl.name} or schema ${decl.schema} is not valid JSON`),
          stateReady: true,
        };
      }
      const checked = validateJsonSchema(schema, value);
      if (!checked.ok) {
        return {
          ok: false,
          error: errorOf("contract_error", `input ${decl.name} does not match ${decl.schema}`, {
            detail: checked.errors.join("\n"),
          }),
          stateReady: true,
        };
      }
    }
    this.state.fingerprints = this.fingerprints();
    this.save();
    return { ok: true };
  }

  private restore(): PrepareResult {
    const stored = readJsonFile<unknown>(this.statePath());
    if (stored === null) {
      if (!this.store.exists(RUN_STATE)) {
        return {
          ok: false,
          error: errorOf("contract_error", "run checkpoint state.json is missing"),
          stateReady: false,
        };
      }
      return {
        ok: false,
        error: errorOf("checkpoint_mismatch", "state.json is not valid JSON"),
        stateReady: false,
      };
    }
    if (!isWorkflowRunState(stored)) {
      return {
        ok: false,
        error: errorOf("checkpoint_mismatch", "state.json does not match the run checkpoint shape"),
        stateReady: false,
      };
    }
    if (
      stored.workflow.irHash !== this.options.lock.irHash ||
      stored.workflow.id !== this.options.lock.workflow.id ||
      stored.workflow.version !== this.options.lock.workflow.version
    ) {
      return {
        ok: false,
        error: errorOf("checkpoint_mismatch", "checkpoint belongs to a different workflow lock"),
        stateReady: false,
      };
    }
    if (this.options.runId !== undefined && this.options.runId !== stored.runId) {
      return {
        ok: false,
        error: errorOf("contract_error", "checkpoint belongs to a different run id"),
        stateReady: false,
      };
    }
    this.runId = stored.runId;
    this.state = stored;
    this.log = new RunLog(this.store, this.runId, this.clock);
    for (const record of Object.values(stored.inputs)) {
      if (!this.store.verify(record)) {
        return {
          ok: false,
          error: errorOf("checkpoint_mismatch", `input artifact ${record.name} changed since the checkpoint`),
          stateReady: true,
        };
      }
    }
    for (const step of Object.values(stored.steps)) {
      for (const record of step.artifacts) {
        if (!this.store.verify(record)) {
          return {
            ok: false,
            error: errorOf("checkpoint_mismatch", `accepted artifact ${record.name} changed since the checkpoint`),
            stateReady: true,
          };
        }
      }
    }
    stored.status = "running";
    stored.error = undefined;
    stored.finishedAt = undefined;
    this.emit({
      type: "run.started",
      workflow: stored.workflow,
      resumed: true,
    });
    this.save();
    return { ok: true };
  }

  private fingerprints(): Record<string, string> {
    const state = this.current;
    const out: Record<string, string> = {};
    for (const record of Object.values(state.inputs)) out[record.path] = record.sha256;
    for (const step of Object.values(state.steps)) {
      for (const record of step.artifacts) out[record.path] = record.sha256;
    }
    return out;
  }

  private artifactValues(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const record of Object.values(acceptedByName(this.current))) {
      const bytes = this.store.read(record.path);
      if (bytes === null) continue;
      if (record.mediaType === "application/json") {
        try {
          out[record.name] = JSON.parse(bytes.toString("utf8"));
        } catch {
          /* an invalid JSON artifact cannot satisfy a condition */
        }
      } else {
        out[record.name] = bytes.toString("utf8");
      }
    }
    return out;
  }

  private markDownstreamSkipped(failedId: string): void {
    const state = this.current;
    for (const id of descendants(this.entries, failedId)) {
      const record = state.steps[id];
      if (record === undefined) continue;
      if (!["pending", "ready", "retrying", "running", "checking", "waiting"].includes(record.status)) continue;
      record.status = "skipped";
      record.finishedAt = this.now();
      this.emit({
        type: "step.skipped",
        stepId: id,
        reason: `upstream ${failedId} failed`,
      });
    }
  }

  private markRemainingSkipped(reason: string): void {
    const state = this.current;
    for (const entry of this.entries) {
      const record = state.steps[entry.step.id];
      if (record === undefined) continue;
      if (!["pending", "ready", "retrying", "running", "checking", "waiting"].includes(record.status)) continue;
      record.status = "skipped";
      record.finishedAt = this.now();
      this.emit({ type: "step.skipped", stepId: entry.step.id, reason });
    }
  }

  private finishFailed(error: RunErrorT): WorkflowRunResult {
    const state = this.current;
    this.markRemainingSkipped(error.message);
    state.status = "failed";
    state.error = error;
    state.finishedAt = this.now();
    state.pendingGate = undefined;
    this.save();
    this.emit({ type: "run.failed", error });
    return {
      status: "failed",
      manifest: this.buildManifest(state),
      runDir: this.store.runDir,
      error,
    };
  }

  private finishWaiting(): WorkflowRunResult {
    const state = this.current;
    state.status = "waiting";
    state.error = undefined;
    state.finishedAt = undefined;
    this.save();
    return {
      status: "waiting",
      manifest: this.buildManifest(state),
      runDir: this.store.runDir,
    };
  }

  /** Prepare failed before a run state existed: persist the failed manifest so
   *  a disk refresh does not resurrect an old waiting checkpoint. */
  private finishUnprepared(error: RunErrorT): WorkflowRunResult {
    const manifest = this.failureManifest(error);
    try {
      const manifestPath = this.store.pathFor(RUN_MANIFEST);
      if (manifestPath !== null) writeJsonAtomic(manifestPath, manifest);
    } catch {
      /* best effort; the result still reports the failure to the host */
    }
    if (this.log !== null) {
      try {
        this.emit({ type: "run.failed", error });
      } catch {
        /* log may not be writable on a rejected checkpoint */
      }
    }
    return { status: "failed", manifest, runDir: this.store.runDir, error };
  }

  private finishCancelled(reason: string): WorkflowRunResult {
    const state = this.current;
    for (const record of Object.values(state.steps)) {
      if (record.status === "running" || record.status === "checking") record.status = "ready";
    }
    if (state.pendingGate !== undefined) {
      const waiting = state.steps[state.pendingGate.stepId];
      if (waiting !== undefined && waiting.status === "waiting") waiting.status = "skipped";
      state.pendingGate = undefined;
    }
    state.status = "cancelled";
    state.finishedAt = this.now();
    this.save();
    this.emit({ type: "run.cancelled", reason });
    return {
      status: "cancelled",
      manifest: this.buildManifest(state),
      runDir: this.store.runDir,
    };
  }

  private finishInterrupted(): WorkflowRunResult {
    const state = this.current;
    for (const record of Object.values(state.steps)) {
      if (record.status === "running" || record.status === "checking") record.status = "ready";
    }
    state.status = "interrupted";
    state.finishedAt = this.now();
    this.save();
    return {
      status: "interrupted",
      manifest: this.buildManifest(state),
      runDir: this.store.runDir,
    };
  }

  private finishDone(): WorkflowRunResult {
    const available = acceptedByName(this.current);
    const outputs: ArtifactRecordT[] = [];
    for (const decl of this.options.lock.ir.outputs) {
      const record = available[decl.name];
      if (record === undefined) {
        return this.finishFailed(errorOf("contract_error", `workflow output ${decl.name} was not produced`));
      }
      outputs.push(record);
    }
    const state = this.current;
    state.outputs = outputs;
    state.status = "done";
    state.finishedAt = this.now();
    state.error = undefined;
    this.save();
    this.emit({ type: "run.done", outputs });
    return {
      status: "done",
      manifest: this.buildManifest(state),
      runDir: this.store.runDir,
    };
  }

  private openGate(entry: WorkflowStepEntry): WorkflowRunResult {
    if (entry.step.type !== "gate") {
      return this.finishFailed(
        errorOf("contract_error", `step ${entry.step.id} is not a gate step`, {
          stepId: entry.step.id,
        }),
      );
    }
    const step = entry.step;
    const record = this.current.steps[step.id];
    if (record === undefined) {
      return this.finishFailed(
        errorOf("contract_error", `gate step ${step.id} has no record`, {
          stepId: step.id,
        }),
      );
    }
    const openedAt = this.now();
    const pendingGate: PendingGateT = {
      stepId: step.id,
      title: step.title,
      openedAt,
      actions: step.actions,
      ...(step.form === undefined ? {} : { form: step.form }),
      ...(step.ui === undefined ? {} : { ui: step.ui }),
      inputs: entry.inputs,
    };
    record.status = "waiting";
    record.startedAt ??= openedAt;
    record.error = undefined;
    this.current.pendingGate = pendingGate;
    this.current.status = "waiting";
    this.current.error = undefined;
    this.current.finishedAt = undefined;
    this.save();
    this.emit({
      type: "gate.opened",
      stepId: step.id,
      title: step.title,
      actions: step.actions,
      ...(step.ui === undefined ? {} : { ui: step.ui }),
    });
    return {
      status: "waiting",
      manifest: this.buildManifest(this.current),
      runDir: this.store.runDir,
    };
  }

  private submitGate(
    entry: WorkflowStepEntry,
    submission: GateSubmissionT,
  ): { ok: true; route?: string } | { ok: false; error: RunErrorT } {
    if (entry.step.type !== "gate") {
      return {
        ok: false,
        error: errorOf("contract_error", `step ${entry.step.id} is not a gate step`, { stepId: entry.step.id }),
      };
    }
    const step = entry.step;
    const action = step.actions.find((candidate) => candidate.id === submission.action);
    if (action === undefined) {
      return {
        ok: false,
        error: errorOf("contract_error", `gate step ${step.id} has no action ${submission.action}`, {
          stepId: step.id,
          detail: `allowed actions: ${step.actions.map((item) => item.id).join(", ")}`,
        }),
      };
    }
    const state = this.current;
    const record = state.steps[step.id];
    if (record === undefined) {
      return {
        ok: false,
        error: errorOf("contract_error", `gate step ${step.id} has no record`, {
          stepId: step.id,
        }),
      };
    }
    const attempt = record.attempts + 1;
    if (attempt > 1_000) {
      return {
        ok: false,
        error: errorOf("contract_error", `gate step ${step.id} exceeded the attempt limit`, { stepId: step.id }),
      };
    }
    const submittedAt = this.now();
    const payload = {
      action: submission.action,
      values: submission.values ?? {},
      notes: submission.notes ?? "",
      submittedAt,
      submittedBy: submission.submittedBy ?? "local",
    };
    const bytes = Buffer.from(`${stableJson(payload, 2)}\n`, "utf8");
    const workDir = this.store.workDir(step.id, attempt);
    for (const decl of step.outputs ?? []) {
      const rel = decl.path ?? defaultOutputPath(step.id, decl.name);
      const full = resolveInside(workDir, rel);
      if (full === null) {
        return {
          ok: false,
          error: errorOf("permission_denied", `gate output ${decl.name} path ${rel} leaves the attempt workspace`, {
            stepId: step.id,
            attempt,
          }),
        };
      }
      try {
        atomicWriteFile(full, bytes);
      } catch (error) {
        const message = error instanceof Error ? error.message : "gate output could not be written";
        return {
          ok: false,
          error: errorOf("invalid_output", message, {
            stepId: step.id,
            attempt,
          }),
        };
      }
    }
    const observed = this.store.observe(step.id, attempt, step.outputs ?? []);
    if (!observed.ok) {
      return {
        ok: false,
        error: errorOf(observed.code, observed.message, {
          stepId: step.id,
          attempt,
          detail: observed.detail,
        }),
      };
    }
    for (const decl of step.outputs ?? []) {
      if (decl.schema === undefined || !decl.mediaType.includes("json")) continue;
      const artifact = observed.artifacts.find((item) => item.decl.name === decl.name);
      if (artifact === undefined) continue;
      if (!(decl.schema in this.options.lock.files)) {
        return {
          ok: false,
          error: errorOf("invalid_output", `gate output ${decl.name} schema ${decl.schema} is missing`, {
            stepId: step.id,
            attempt,
          }),
        };
      }
      const schemaText = this.options.readFile?.(decl.schema);
      if (schemaText === null || schemaText === undefined) continue;
      let schema: unknown;
      let value: unknown;
      try {
        schema = JSON.parse(schemaText);
        value = JSON.parse(Buffer.from(artifact.bytes).toString("utf8"));
      } catch {
        return {
          ok: false,
          error: errorOf("invalid_output", `gate output ${decl.name} or schema ${decl.schema} is not valid JSON`, {
            stepId: step.id,
            attempt,
          }),
        };
      }
      const checked = validateJsonSchema(schema, value);
      if (!checked.ok) {
        return {
          ok: false,
          error: errorOf("invalid_output", `gate output ${decl.name} does not match ${decl.schema}`, {
            stepId: step.id,
            attempt,
            detail: checked.errors.join("\n"),
          }),
        };
      }
    }
    const artifacts = this.store.accept(observed.artifacts);
    record.attempts = attempt;
    record.startedAt ??= submittedAt;
    record.artifacts = artifacts;
    record.checks = [];
    record.status = "done";
    record.error = undefined;
    record.finishedAt = this.now();
    state.pendingGate = undefined;
    state.status = "running";
    state.error = undefined;
    state.finishedAt = undefined;
    this.emit({
      type: "gate.submitted",
      stepId: step.id,
      action: submission.action,
      ...(artifacts[0] === undefined ? {} : { artifactName: artifacts[0].name }),
      ...(submission.notes === undefined ? {} : { notes: submission.notes }),
    });
    for (const artifact of artifacts) {
      this.emit({ type: "step.output", stepId: step.id, attempt, artifact });
    }
    this.emit({ type: "step.done", stepId: step.id, attempt, artifacts });
    this.checkpoint();
    return {
      ok: true,
      ...(action.route === undefined ? {} : { route: action.route }),
    };
  }

  private resetForRoute(gateId: string, targetId: string): RunErrorT | null {
    const target = this.entries.find((entry) => entry.step.id === targetId);
    if (target === undefined) {
      return errorOf("contract_error", `gate step ${gateId} routes to unknown step ${targetId}`, { stepId: gateId });
    }
    const state = this.current;
    const resetIds = new Set<string>([targetId, ...descendants(this.entries, targetId)]);
    for (const id of resetIds) {
      const record = state.steps[id];
      if (record === undefined) continue;
      if (!["done", "failed", "skipped"].includes(record.status)) continue;
      record.status = "pending";
      record.artifacts = [];
      record.checks = [];
      record.error = undefined;
      record.startedAt = undefined;
      record.finishedAt = undefined;
    }
    for (const need of target.needs) {
      const status = state.steps[need]?.status;
      if (status !== "done" && status !== "skipped") {
        return errorOf("contract_error", `route target ${targetId} depends on unfinished step ${need}`, {
          stepId: targetId,
        });
      }
    }
    this.checkpoint();
    return null;
  }

  private async loop(): Promise<WorkflowRunResult> {
    for (;;) {
      if (this.options.signal?.aborted) return this.finishCancelled("the operator cancelled the run");
      const ready = readyEntries(this.entries, this.current.steps);
      if (ready.length === 0) {
        if (allStepsSettled(this.entries, this.current.steps)) return this.finishDone();
        return this.finishFailed(errorOf("contract_error", "no steps are ready and the graph is not settled"));
      }
      const entry = ready[0] as WorkflowStepEntry;
      const step = entry.step;
      const record = this.current.steps[step.id];
      if (step.when !== undefined && !evaluateCondition(step.when, this.artifactValues())) {
        record.status = "skipped";
        record.finishedAt = this.now();
        this.emit({
          type: "step.skipped",
          stepId: step.id,
          reason: "when condition was false",
        });
        this.checkpoint();
        continue;
      }
      if (record.status === "pending") {
        record.visits += 1;
        // Only gates default to one visit. A non-gate step re-entered by a
        // gate route is bounded by the gate's maxVisits unless the author
        // explicitly gave the step its own limit.
        const visitLimit = step.maxVisits ?? (step.type === "gate" ? 1 : undefined);
        if (visitLimit !== undefined && record.visits > visitLimit) {
          return this.finishFailed(
            errorOf("cycle_limit", `step ${step.id} exceeded maxVisits`, {
              stepId: step.id,
            }),
          );
        }
        record.status = "ready";
        this.emit({ type: "step.ready", stepId: step.id });
      }
      if (step.type === "gate") return this.openGate(entry);
      const runner = new StepRunner({
        runId: this.runId,
        state: this.current,
        lock: this.options.lock,
        store: this.store,
        executor: this.options.executor,
        checks: this.options.checks,
        clock: this.clock,
        signal: this.options.signal,
        emit: (draft) => this.emit(draft),
        readFile: this.options.readFile,
        checkpoint: () => this.checkpoint(),
        markDownstreamSkipped: (failedId) => this.markDownstreamSkipped(failedId),
      });
      const outcome: StepOutcome = await runner.run(entry);
      if (outcome.kind === "done") continue;
      if (outcome.kind === "failed") return this.finishFailed(outcome.error);
      if (outcome.kind === "interrupted") return this.finishInterrupted();
      return this.finishCancelled(outcome.reason);
    }
  }

  async run(): Promise<WorkflowRunResult> {
    let prepared: PrepareResult;
    try {
      prepared = this.prepare();
    } catch (error) {
      const message = error instanceof Error ? error.message : "checkpoint could not be read";
      const failure = errorOf("checkpoint_mismatch", `run checkpoint could not be restored: ${message}`);
      this.state = null;
      return this.finishUnprepared(failure);
    }
    if (!prepared.ok) {
      if (prepared.stateReady) return this.finishFailed(prepared.error);
      return this.finishUnprepared(prepared.error);
    }
    try {
      if (this.options.signal?.aborted) return this.finishCancelled("the operator cancelled the run");
      const pending = this.current.pendingGate;
      const submission = this.options.gate;
      if (submission !== undefined) {
        if (pending === undefined) {
          return this.finishFailed(
            errorOf("contract_error", `gate submission for step ${submission.stepId} refused: no gate is pending`, {
              stepId: submission.stepId,
            }),
          );
        }
        if (submission.stepId !== pending.stepId) {
          return this.finishFailed(
            errorOf(
              "contract_error",
              `gate submission is for step ${submission.stepId}, but step ${pending.stepId} is waiting`,
              { stepId: submission.stepId },
            ),
          );
        }
        const entry = this.entries.find((candidate) => candidate.step.id === pending.stepId);
        if (entry === undefined || entry.step.type !== "gate") {
          return this.finishFailed(
            errorOf("contract_error", `pending gate ${pending.stepId} does not match a gate step`, {
              stepId: pending.stepId,
            }),
          );
        }
        const submitted = this.submitGate(entry, submission);
        if (!submitted.ok) return this.finishFailed(submitted.error);
        if (submitted.route !== undefined) {
          const routeError = this.resetForRoute(entry.step.id, submitted.route);
          if (routeError !== null) return this.finishFailed(routeError);
        }
      } else if (pending !== undefined) {
        return this.finishWaiting();
      }
      return await this.loop();
    } catch (error) {
      const message = error instanceof Error ? error.message : "runtime failed";
      return this.finishFailed(errorOf("harness_error", message));
    }
  }
}
