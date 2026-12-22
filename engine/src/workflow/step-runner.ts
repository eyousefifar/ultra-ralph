import type { ArtifactDeclT } from "@shared/contracts/workflow";
import type {
  ArtifactRecordT,
  CheckResultT,
  RunErrorT,
  StepRecordT,
  WorkflowRunEventDraft,
} from "@shared/contracts/workflow-run";
import type { WorkflowLockT } from "@shared/workflow/lockfile";
import { type ArtifactStore, type ObservedArtifact } from "./artifact-store";
import { checkPasses, type CheckRunner } from "./checks";
import { validateJsonSchema } from "./schema-check";
import {
  StepExecutionError,
  WorkflowInterruptedError,
  type StepExecutionResult,
  type StepExecutor,
  type StepInputArtifact,
  type StepRetryFeedback,
} from "./executor";
import { acceptedByName, type WorkflowStepEntry } from "./scheduler";
import { MAX_RETRIES, checksOf, detail, errorOf, retryOf, type StepOutcome } from "./runtime-support";
import type { WorkflowRunState } from "./run-log";

export type StepRunnerDeps = {
  runId: string;
  state: WorkflowRunState;
  lock: WorkflowLockT;
  store: ArtifactStore;
  executor: StepExecutor;
  checks: CheckRunner;
  clock: () => number;
  signal?: AbortSignal;
  emit: (draft: WorkflowRunEventDraft) => void;
  readFile?: (rel: string) => string | null;
  checkpoint: () => void;
  markDownstreamSkipped: (failedId: string) => void;
};

/** Executes one step, including retries, check feedback, and acceptance. */
export class StepRunner {
  private readonly deps: StepRunnerDeps;

  constructor(deps: StepRunnerDeps) {
    this.deps = deps;
  }

  private now(): number {
    return Math.floor(this.deps.clock());
  }

  private resolveInputs(
    entry: WorkflowStepEntry,
  ): { ok: true; artifacts: StepInputArtifact[] } | { ok: false; error: RunErrorT } {
    const available = acceptedByName(this.deps.state);
    const artifacts: StepInputArtifact[] = [];
    for (const name of entry.inputs) {
      const record = available[name];
      if (record === undefined) {
        return {
          ok: false,
          error: errorOf("contract_error", `input artifact ${name} is missing`, { stepId: entry.step.id }),
        };
      }
      if (!this.deps.store.verify(record)) {
        return {
          ok: false,
          error: errorOf("contract_error", `input artifact ${name} changed before the step`, { stepId: entry.step.id }),
        };
      }
      const bytes = this.deps.store.read(record.path);
      if (bytes === null) {
        return {
          ok: false,
          error: errorOf("contract_error", `input artifact ${name} could not be read`, { stepId: entry.step.id }),
        };
      }
      artifacts.push({ record, bytes });
    }
    return { ok: true, artifacts };
  }

  /** Every declared JSON schema is validated before checks run. */
  private schemaFailure(
    outputs: readonly ArtifactDeclT[],
    observations: readonly ObservedArtifact[],
    stepId: string,
    attempt: number,
  ): RunErrorT | null {
    if (this.deps.readFile === undefined) return null;
    for (const decl of outputs) {
      if (decl.schema === undefined) continue;
      const artifact = observations.find((item) => item.decl.name === decl.name);
      if (artifact === undefined) continue;
      if (!artifact.record.mediaType.includes("json")) continue;
      const schemaText = this.deps.readFile(decl.schema);
      if (schemaText === null) {
        return errorOf("invalid_output", `schema ${decl.schema} for ${decl.name} could not be read`, {
          stepId,
          attempt,
          retryable: false,
        });
      }
      let schema: unknown;
      try {
        schema = JSON.parse(schemaText);
      } catch {
        return errorOf("invalid_output", `schema ${decl.schema} for ${decl.name} is not valid JSON`, {
          stepId,
          attempt,
          retryable: false,
        });
      }
      let value: unknown;
      try {
        value = JSON.parse(Buffer.from(artifact.bytes).toString("utf8"));
      } catch {
        return errorOf("invalid_output", `output ${decl.name} is not valid JSON`, { stepId, attempt });
      }
      const validation = validateJsonSchema(schema, value);
      if (!validation.ok) {
        return errorOf("invalid_output", `output ${decl.name} does not match ${decl.schema}`, {
          stepId,
          attempt,
          detail: validation.errors.join("\n"),
        });
      }
    }
    return null;
  }

  private feedbackFor(error: RunErrorT, checks: readonly CheckResultT[], attempt: number): StepRetryFeedback {
    const failed = checks.find((check) => !checkPasses(check));
    return {
      attempt,
      ...(failed === undefined ? {} : { checkId: failed.id }),
      message: error.message,
      ...(failed?.detail === undefined && error.detail === undefined
        ? {}
        : {
            detail: detail(
              [failed?.detail, error.detail].filter((part): part is string => part !== undefined).join("\n\n"),
            ),
          }),
    };
  }

  private retryAllowed(step: WorkflowStepEntry["step"], error: RunErrorT, attempt: number): boolean {
    const retry = retryOf(step);
    const max = Math.min(Math.max(retry?.max ?? 0, 0), MAX_RETRIES);
    if (attempt > max || error.retryable === false) return false;
    const on = retry?.on ?? "any";
    if (on === "any") return true;
    if (on === "check") return error.code === "check_failed";
    return error.code !== "check_failed";
  }

  async run(entry: WorkflowStepEntry): Promise<StepOutcome> {
    const step = entry.step;
    const record = this.deps.state.steps[step.id] as StepRecordT | undefined;
    if (record === undefined) {
      return {
        kind: "failed",
        error: errorOf("contract_error", `step ${step.id} has no record`),
      };
    }
    const inputs = this.resolveInputs(entry);
    if (!inputs.ok) {
      record.status = "failed";
      record.finishedAt = this.now();
      record.error = inputs.error;
      this.deps.emit({
        type: "step.failed",
        stepId: step.id,
        attempt: record.attempts,
        error: inputs.error,
      });
      this.deps.markDownstreamSkipped(step.id);
      this.deps.checkpoint();
      return { kind: "failed", error: inputs.error };
    }
    record.startedAt ??= this.now();
    let attempt = record.attempts + 1;
    let feedback: StepRetryFeedback | undefined;
    for (;;) {
      if (this.deps.signal?.aborted) return { kind: "cancelled", reason: "the operator cancelled the run" };
      record.status = "running";
      record.attempts = attempt;
      record.checks = [];
      record.error = undefined;
      this.deps.emit({ type: "step.started", stepId: step.id, attempt });
      const workDir = this.deps.store.workDir(step.id, attempt);
      let failure: RunErrorT | null = null;
      let observations: ObservedArtifact[] = [];
      try {
        const result: StepExecutionResult = await this.deps.executor.execute({
          runId: this.deps.runId,
          step,
          attempt,
          workDir,
          inputs: inputs.artifacts,
          feedback,
          signal: this.deps.signal,
        });
        if (result.stdout !== undefined || result.stderr !== undefined) {
          this.deps.store.writeLog(step.id, attempt, `${result.stdout ?? ""}${result.stderr ?? ""}`);
        }
      } catch (error) {
        if (error instanceof WorkflowInterruptedError) return { kind: "interrupted", reason: error.message };
        if (error instanceof StepExecutionError) {
          failure = errorOf(error.code, error.message, {
            stepId: step.id,
            attempt,
            retryable: error.retryable,
          });
        } else {
          const message = error instanceof Error ? error.message : "executor failed";
          failure = errorOf("harness_error", message, {
            stepId: step.id,
            attempt,
          });
        }
      }
      if (failure === null) {
        const missingSchema = (step.outputs ?? []).find(
          (decl) => decl.schema !== undefined && this.deps.lock.files[decl.schema] === undefined,
        );
        if (missingSchema !== undefined) {
          failure = errorOf(
            "invalid_output",
            `declared schema ${missingSchema.schema ?? ""} is not in the compiled lock`,
            {
              stepId: step.id,
              attempt,
              retryable: false,
            },
          );
        } else {
          const observed = this.deps.store.observe(step.id, attempt, step.outputs ?? []);
          if (!observed.ok) {
            failure = errorOf(observed.code, observed.message, {
              stepId: step.id,
              attempt,
              detail: observed.detail,
              retryable: observed.code !== "permission_denied",
            });
          } else {
            observations = observed.artifacts;
            failure = this.schemaFailure(step.outputs ?? [], observations, step.id, attempt);
            if (failure === null) {
              for (const artifact of observations) {
                this.deps.emit({
                  type: "step.output",
                  stepId: step.id,
                  attempt,
                  artifact: artifact.record,
                });
              }
            }
          }
        }
      }
      const checkRefs = checksOf(step);
      if (failure === null && checkRefs.length > 0) {
        record.status = "checking";
        const results = await this.deps.checks.run(checkRefs, {
          stepId: step.id,
          attempt,
          workDir,
          artifacts: observations.map((artifact) => ({
            record: artifact.record,
            bytes: artifact.bytes,
          })),
          signal: this.deps.signal,
        });
        record.checks = results;
        for (const check of results)
          this.deps.emit({
            type: "step.check",
            stepId: step.id,
            attempt,
            check,
          });
        const failedCheck = results.find((check) => !checkPasses(check));
        if (failedCheck !== undefined) {
          failure = errorOf("check_failed", failedCheck.message ?? `check ${failedCheck.id} failed`, {
            stepId: step.id,
            attempt,
            detail: failedCheck.detail,
          });
        }
      }
      if (this.deps.signal?.aborted) return { kind: "cancelled", reason: "the operator cancelled the run" };
      if (failure === null) {
        const artifacts: ArtifactRecordT[] = this.deps.store.accept(observations);
        record.artifacts = artifacts;
        record.status = "done";
        record.finishedAt = this.now();
        record.error = undefined;
        this.deps.emit({
          type: "step.done",
          stepId: step.id,
          attempt,
          artifacts,
        });
        this.deps.checkpoint();
        return { kind: "done" };
      }
      if (this.retryAllowed(step, failure, attempt)) {
        const next = attempt + 1;
        feedback = retryOf(step)?.feedback === false ? undefined : this.feedbackFor(failure, record.checks, attempt);
        record.status = "retrying";
        record.error = failure;
        const text = detail(
          [failure.message, failure.detail].filter((part): part is string => part !== undefined).join("\n\n"),
        );
        this.deps.emit({
          type: "step.retry",
          stepId: step.id,
          attempt: next,
          reason: failure.message,
          feedback: text,
        });
        attempt = next;
        continue;
      }
      record.status = "failed";
      record.finishedAt = this.now();
      record.error = failure;
      this.deps.emit({
        type: "step.failed",
        stepId: step.id,
        attempt,
        error: failure,
      });
      this.deps.markDownstreamSkipped(step.id);
      this.deps.checkpoint();
      return { kind: "failed", error: failure };
    }
  }
}
