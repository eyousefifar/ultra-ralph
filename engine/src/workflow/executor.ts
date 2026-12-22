import type { ArtifactDeclT, WorkflowStepT } from "@shared/contracts/workflow";
import type { ArtifactRecordT, RunErrorCodeT } from "@shared/contracts/workflow-run";
import { stableJson } from "@shared/workflow/hash";
import { atomicWriteFile, defaultOutputPath, resolveInside } from "./artifact-store";

export type StepInputArtifact = {
  record: ArtifactRecordT;
  bytes: Uint8Array;
};

/** Bounded failure feedback. It never contains the failed attempt transcript. */
export type StepRetryFeedback = {
  attempt: number;
  checkId?: string;
  message: string;
  detail?: string;
};

export type StepExecutionRequest = {
  runId: string;
  step: WorkflowStepT;
  attempt: number;
  /** Absolute attempt workspace. The executor writes declared output paths here. */
  workDir: string;
  inputs: readonly StepInputArtifact[];
  feedback?: StepRetryFeedback;
  signal?: AbortSignal;
};

export type StepExecutionResult = {
  stdout?: string;
  stderr?: string;
  response?: string;
  exitCode?: number;
};

export interface StepExecutor {
  execute(request: StepExecutionRequest): Promise<StepExecutionResult>;
}

export class WorkflowInterruptedError extends Error {
  constructor(message = "workflow run was interrupted") {
    super(message);
    this.name = "WorkflowInterruptedError";
  }
}

export class StepExecutionError extends Error {
  readonly code: RunErrorCodeT;
  readonly retryable: boolean;

  constructor(message: string, code: RunErrorCodeT, retryable = true) {
    super(message);
    this.name = "StepExecutionError";
    this.code = code;
    this.retryable = retryable;
  }
}

export type FakeFixture = string | Uint8Array | { text?: string; bytes?: Uint8Array; missing?: boolean };

/**
 * Fixtures are keyed by step id, attempt number, and artifact name. A missing
 * fixture is generated deterministically from the compiled step.
 */
export type FakeFixtures = Record<string, Record<number, Record<string, FakeFixture>>>;

export type FakeStepExecutorOptions = {
  fixtures?: FakeFixtures;
  /** Throw a harness error on the first attempt for these step ids. */
  failFirstAttempt?: readonly string[];
  /** Simulate an app restart before these steps start. */
  interruptSteps?: readonly string[];
  /** Optional attempt filter for `interruptSteps`. */
  interruptAttempt?: number;
};

function isMissingFixture(fixture: FakeFixture): boolean {
  return typeof fixture === "object" && !(fixture instanceof Uint8Array) && fixture.missing === true;
}

function defaultBytes(request: StepExecutionRequest, decl: ArtifactDeclT): Uint8Array {
  if (decl.mediaType === "application/json") {
    const value = {
      step: request.step.id,
      attempt: request.attempt,
      artifact: decl.name,
      inputs: request.inputs.map((input) => input.record.name),
    };
    return Buffer.from(`${stableJson(value, 2)}\n`, "utf8");
  }
  const text = `# ${request.step.title}\n\nstep ${request.step.id}, attempt ${request.attempt}\n\noutput: ${decl.name}\n`;
  return Buffer.from(text, "utf8");
}

function fixtureBytes(
  fixture: FakeFixture | undefined,
  request: StepExecutionRequest,
  decl: ArtifactDeclT,
): Uint8Array {
  if (fixture === undefined) return defaultBytes(request, decl);
  if (typeof fixture === "string") return Buffer.from(fixture, "utf8");
  if (fixture instanceof Uint8Array) return fixture;
  if (fixture.bytes !== undefined) return fixture.bytes;
  if (fixture.text !== undefined) return Buffer.from(fixture.text, "utf8");
  return defaultBytes(request, decl);
}

/** A headless fake harness: no model, no network, deterministic declared outputs. */
export class FakeStepExecutor implements StepExecutor {
  private readonly options: FakeStepExecutorOptions;

  constructor(options: FakeStepExecutorOptions = {}) {
    this.options = options;
  }

  async execute(request: StepExecutionRequest): Promise<StepExecutionResult> {
    if (request.signal?.aborted) throw new WorkflowInterruptedError("the run was cancelled");
    const interrupts = this.options.interruptSteps ?? [];
    if (
      interrupts.includes(request.step.id) &&
      (this.options.interruptAttempt === undefined || this.options.interruptAttempt === request.attempt)
    ) {
      throw new WorkflowInterruptedError(`simulated interruption at ${request.step.id}`);
    }
    if (request.attempt === 1 && (this.options.failFirstAttempt ?? []).includes(request.step.id)) {
      throw new StepExecutionError(`fake harness failed at ${request.step.id}`, "harness_error");
    }
    for (const decl of request.step.outputs ?? []) {
      const fixture = this.options.fixtures?.[request.step.id]?.[request.attempt]?.[decl.name];
      if (fixture !== undefined && isMissingFixture(fixture)) continue;
      const rel = decl.path ?? defaultOutputPath(request.step.id, decl.name);
      const full = resolveInside(request.workDir, rel);
      if (full === null) {
        throw new StepExecutionError(
          `declared output path ${rel} leaves the attempt workspace`,
          "permission_denied",
          false,
        );
      }
      atomicWriteFile(full, fixtureBytes(fixture, request, decl));
    }
    return {
      stdout: `fake step ${request.step.id} attempt ${request.attempt}\n`,
      exitCode: 0,
    };
  }
}
