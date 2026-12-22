import { Type, type Static } from "@sinclair/typebox";
import { ArtifactName, FormField, GateAction, StepId, WorkflowId, WorkflowVersion } from "./workflow";

/**
 * Durable run record and append-only event payloads for the headless workflow
 * runtime. This module is pure: no disk, no Electron, no model calls.
 */

const Hash = Type.String({ pattern: "^sha256:[a-f0-9]{64}$" });
const RunId = Type.String({
  minLength: 1,
  maxLength: 80,
  pattern: "^[A-Za-z0-9][A-Za-z0-9._:-]*$",
});
const Timestamp = Type.Integer({ minimum: 0 });
const ShortText = Type.String({ minLength: 1, maxLength: 1_000 });
const Detail = Type.String({ maxLength: 8_000 });
const PathText = Type.String({ minLength: 1, maxLength: 320 });

export const WorkflowRunStatus = Type.Union([
  Type.Literal("queued"),
  Type.Literal("running"),
  Type.Literal("waiting"),
  Type.Literal("interrupted"),
  Type.Literal("failed"),
  Type.Literal("cancelled"),
  Type.Literal("done"),
]);
export type WorkflowRunStatusT = Static<typeof WorkflowRunStatus>;

export const WorkflowStepStatus = Type.Union([
  Type.Literal("pending"),
  Type.Literal("ready"),
  Type.Literal("running"),
  Type.Literal("checking"),
  Type.Literal("waiting"),
  Type.Literal("retrying"),
  Type.Literal("done"),
  Type.Literal("failed"),
  Type.Literal("skipped"),
]);
export type WorkflowStepStatusT = Static<typeof WorkflowStepStatus>;

export const CheckType = Type.Union([
  Type.Literal("command"),
  Type.Literal("json-schema"),
  Type.Literal("file-exists"),
  Type.Literal("regex"),
  Type.Literal("visual-diff"),
  Type.Literal("llm-judge"),
]);
export type CheckTypeT = Static<typeof CheckType>;

export const CheckStatus = Type.Union([
  Type.Literal("pass"),
  Type.Literal("fail"),
  Type.Literal("error"),
  Type.Literal("skipped"),
  Type.Literal("unsupported"),
]);
export type CheckStatusT = Static<typeof CheckStatus>;

export const ArtifactRecord = Type.Object(
  {
    name: ArtifactName,
    mediaType: Type.String({ minLength: 1, maxLength: 120 }),
    /** Relative to the run workspace. */
    path: PathText,
    sha256: Hash,
    stepId: Type.Union([StepId, Type.Literal("input")]),
    attempt: Type.Integer({ minimum: 0, maximum: 1_000 }),
    bytes: Type.Integer({ minimum: 0, maximum: 1_000_000_000 }),
  },
  { additionalProperties: false },
);
export type ArtifactRecordT = Static<typeof ArtifactRecord>;

export const CheckResult = Type.Object(
  {
    id: Type.String({ minLength: 1, maxLength: 120 }),
    type: CheckType,
    status: CheckStatus,
    blocking: Type.Boolean(),
    durationMs: Type.Integer({ minimum: 0, maximum: 3_600_000 }),
    message: Type.Optional(ShortText),
    detail: Type.Optional(Detail),
    artifact: Type.Optional(ArtifactName),
  },
  { additionalProperties: false },
);
export type CheckResultT = Static<typeof CheckResult>;

export const RunErrorCode = Type.Union([
  Type.Literal("missing_harness"),
  Type.Literal("auth_failed"),
  Type.Literal("harness_error"),
  Type.Literal("missing_tool"),
  Type.Literal("setup_failed"),
  Type.Literal("platform_unsupported"),
  Type.Literal("timeout"),
  Type.Literal("invalid_output"),
  Type.Literal("check_failed"),
  Type.Literal("tool_failed"),
  Type.Literal("ui_failed"),
  Type.Literal("gate_rejected"),
  Type.Literal("gate_timeout"),
  Type.Literal("permission_denied"),
  Type.Literal("budget_exceeded"),
  Type.Literal("contract_error"),
  Type.Literal("cancelled"),
  Type.Literal("checkpoint_mismatch"),
  Type.Literal("cycle_limit"),
  Type.Literal("vm_unavailable"),
]);
export type RunErrorCodeT = Static<typeof RunErrorCode>;

export const RunError = Type.Object(
  {
    code: RunErrorCode,
    message: ShortText,
    stepId: Type.Optional(StepId),
    attempt: Type.Optional(Type.Integer({ minimum: 0, maximum: 1_000 })),
    retryable: Type.Optional(Type.Boolean()),
    detail: Type.Optional(Detail),
  },
  { additionalProperties: false },
);
export type RunErrorT = Static<typeof RunError>;

export const StepRecord = Type.Object(
  {
    id: StepId,
    status: WorkflowStepStatus,
    /** Attempts started for this step, including the accepted one. */
    attempts: Type.Integer({ minimum: 0, maximum: 1_000 }),
    visits: Type.Integer({ minimum: 0, maximum: 1_000 }),
    startedAt: Type.Optional(Timestamp),
    finishedAt: Type.Optional(Timestamp),
    artifacts: Type.Array(ArtifactRecord, { maxItems: 30 }),
    checks: Type.Array(CheckResult, { maxItems: 60 }),
    error: Type.Optional(RunError),
  },
  { additionalProperties: false },
);
export type StepRecordT = Static<typeof StepRecord>;

export const WorkflowRunRef = Type.Object(
  {
    id: WorkflowId,
    version: WorkflowVersion,
    irHash: Hash,
  },
  { additionalProperties: false },
);
export type WorkflowRunRefT = Static<typeof WorkflowRunRef>;

export const ResolvedRun = Type.Object(
  {
    harnesses: Type.Record(Type.String({ minLength: 1, maxLength: 64 }), Type.String({ maxLength: 160 })),
    models: Type.Record(Type.String({ minLength: 1, maxLength: 64 }), Type.String({ maxLength: 160 })),
    tools: Type.Record(Type.String({ minLength: 1, maxLength: 64 }), Type.String({ maxLength: 240 })),
    runtime: Type.String({ minLength: 1, maxLength: 120 }),
  },
  { additionalProperties: false },
);
export type ResolvedRunT = Static<typeof ResolvedRun>;

export const RunBudgets = Type.Object(
  {
    startedAt: Timestamp,
    maxCostUsd: Type.Optional(Type.Number({ minimum: 0, maximum: 1_000_000_000 })),
    maxDuration: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
  },
  { additionalProperties: false },
);
export type RunBudgetsT = Static<typeof RunBudgets>;

export const RunCost = Type.Object(
  {
    usd: Type.Number({ minimum: 0, maximum: 1_000_000_000 }),
    tokens: Type.Integer({ minimum: 0, maximum: 1_000_000_000 }),
    calls: Type.Integer({ minimum: 0, maximum: 1_000_000 }),
  },
  { additionalProperties: false },
);
export type RunCostT = Static<typeof RunCost>;

/** A gate waiting for a person. Stored on the checkpoint and exposed on the manifest. */
export const PendingGate = Type.Object(
  {
    stepId: StepId,
    title: Type.String({ minLength: 1, maxLength: 120 }),
    openedAt: Timestamp,
    actions: Type.Array(GateAction, { minItems: 1, maxItems: 10 }),
    form: Type.Optional(Type.Array(FormField, { maxItems: 30 })),
    ui: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
    inputs: Type.Array(ArtifactName, { maxItems: 60 }),
  },
  { additionalProperties: false },
);
export type PendingGateT = Static<typeof PendingGate>;

/** Submission that resumes the runtime at a waiting gate. */
export const GateSubmission = Type.Object(
  {
    stepId: StepId,
    action: StepId,
    values: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    notes: Type.Optional(Type.String({ maxLength: 2_000 })),
    submittedBy: Type.Optional(Type.String({ maxLength: 120 })),
  },
  { additionalProperties: false },
);
export type GateSubmissionT = Static<typeof GateSubmission>;

export const WorkflowRunManifest = Type.Object(
  {
    runId: RunId,
    workflow: WorkflowRunRef,
    status: WorkflowRunStatus,
    inputs: Type.Record(ArtifactName, ArtifactRecord),
    resolved: ResolvedRun,
    steps: Type.Record(StepId, StepRecord),
    outputs: Type.Array(ArtifactRecord, { maxItems: 30 }),
    budgets: RunBudgets,
    cost: RunCost,
    createdAt: Timestamp,
    finishedAt: Type.Optional(Timestamp),
    error: Type.Optional(RunError),
    pendingGate: Type.Optional(PendingGate),
  },
  { additionalProperties: false },
);
export type WorkflowRunManifestT = Static<typeof WorkflowRunManifest>;

const Envelope = {
  runId: RunId,
  /** Monotonic per-run sequence, starting at 1. */
  seq: Type.Integer({ minimum: 1 }),
  /** Host wall clock at emission (epoch ms). */
  at: Timestamp,
};

export const WorkflowRunEvent = Type.Union([
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("run.started"),
      workflow: WorkflowRunRef,
      resumed: Type.Optional(Type.Boolean()),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("step.ready"),
      stepId: StepId,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("step.started"),
      stepId: StepId,
      attempt: Type.Integer({ minimum: 1, maximum: 1_000 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("step.output"),
      stepId: StepId,
      attempt: Type.Integer({ minimum: 1, maximum: 1_000 }),
      artifact: ArtifactRecord,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("step.check"),
      stepId: StepId,
      attempt: Type.Integer({ minimum: 1, maximum: 1_000 }),
      check: CheckResult,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("step.retry"),
      stepId: StepId,
      /** The attempt that will run next. */
      attempt: Type.Integer({ minimum: 2, maximum: 1_000 }),
      reason: ShortText,
      feedback: Type.Optional(Detail),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("step.done"),
      stepId: StepId,
      attempt: Type.Integer({ minimum: 1, maximum: 1_000 }),
      artifacts: Type.Array(ArtifactRecord, { maxItems: 30 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("step.failed"),
      stepId: StepId,
      attempt: Type.Integer({ minimum: 0, maximum: 1_000 }),
      error: RunError,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("step.skipped"),
      stepId: StepId,
      reason: Type.Optional(ShortText),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("gate.opened"),
      stepId: StepId,
      title: Type.String({ minLength: 1, maxLength: 120 }),
      actions: Type.Array(GateAction, { maxItems: 10 }),
      ui: Type.Optional(Type.String({ maxLength: 240 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("gate.submitted"),
      stepId: StepId,
      action: StepId,
      artifactName: Type.Optional(ArtifactName),
      notes: Type.Optional(Type.String({ maxLength: 2_000 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("run.done"),
      outputs: Type.Array(ArtifactRecord, { maxItems: 30 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("run.failed"),
      error: RunError,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...Envelope,
      type: Type.Literal("run.cancelled"),
      reason: Type.Optional(ShortText),
    },
    { additionalProperties: false },
  ),
]);
export type WorkflowRunEventT = Static<typeof WorkflowRunEvent>;

/** An event before the run host stamps runId, seq, and at. */
export type WorkflowRunEventDraft = WorkflowRunEventT extends infer Event
  ? Event extends WorkflowRunEventT
    ? Omit<Event, "runId" | "seq" | "at">
    : never
  : never;
