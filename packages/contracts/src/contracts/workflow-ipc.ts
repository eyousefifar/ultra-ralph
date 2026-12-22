import { Type, type Static } from "@sinclair/typebox";
import {
  ArtifactDecl,
  Capabilities,
  Domain,
  HarnessKind,
  Platform,
  StepId,
  WorkflowId,
  WorkflowVersion,
} from "./workflow";
import type { WorkflowLockT } from "../workflow/lockfile";
import { GateSubmission, WorkflowRunEvent, WorkflowRunManifest, WorkflowRunStatus } from "./workflow-run";

/** Runtime transport. `fake` is deterministic and makes no model calls. */
export const WorkflowTransport = Type.Union([Type.Literal("live"), Type.Literal("fake")]);
export type WorkflowTransportT = Static<typeof WorkflowTransport>;

const Reason = Type.String({ minLength: 1, maxLength: 400 });
const ShortText = Type.String({ maxLength: 4_000 });

export const WorkflowStepSummary = Type.Object(
  {
    id: StepId,
    type: Type.Union([Type.Literal("agent"), Type.Literal("tool"), Type.Literal("gate")]),
    title: Type.String({ minLength: 1, maxLength: 120 }),
    harness: Type.Optional(HarnessKind),
  },
  { additionalProperties: false },
);

export const WorkflowSetupSummary = Type.Object(
  {
    id: StepId,
    title: Type.String({ minLength: 1, maxLength: 120 }),
    run: Type.String({ minLength: 1, maxLength: 240 }),
    args: Type.Array(Type.String({ maxLength: 400 }), { maxItems: 60 }),
    optional: Type.Boolean(),
    check: Type.Optional(Type.String({ maxLength: 400 })),
  },
  { additionalProperties: false },
);

/** Marketplace/library card. Never contains a raw filesystem path. */
export const WorkflowCatalogEntry = Type.Object(
  {
    id: WorkflowId,
    version: WorkflowVersion,
    name: Type.String({ minLength: 1, maxLength: 120 }),
    description: ShortText,
    domain: Domain,
    publisher: Type.String({ minLength: 1, maxLength: 80 }),
    license: Type.Union([Type.Literal("free"), Type.Literal("paid"), Type.Literal("internal")]),
    verified: Type.Boolean(),
    bundled: Type.Boolean(),
    installed: Type.Boolean(),
    inputs: Type.Array(ArtifactDecl, { maxItems: 30 }),
    outputs: Type.Array(ArtifactDecl, { maxItems: 30 }),
    steps: Type.Array(WorkflowStepSummary, { maxItems: 100 }),
    capabilities: Capabilities,
    requiresTools: Type.Array(Type.String({ maxLength: 120 }), {
      maxItems: 60,
    }),
    setup: Type.Array(WorkflowSetupSummary, { maxItems: 60 }),
    packageTools: Type.Array(StepId, { maxItems: 60 }),
    platforms: Type.Optional(Type.Array(Platform, { minItems: 1, maxItems: 3 })),
    requiresHarnesses: Type.Array(HarnessKind, { maxItems: 5 }),
  },
  { additionalProperties: false },
);
export type WorkflowCatalogEntryT = Static<typeof WorkflowCatalogEntry>;

export const WorkflowLibraryItem = Type.Object(
  {
    id: WorkflowId,
    version: WorkflowVersion,
    name: Type.String({ minLength: 1, maxLength: 120 }),
    description: ShortText,
    domain: Domain,
    publisher: Type.String({ minLength: 1, maxLength: 80 }),
    irHash: Type.String({ pattern: "^sha256:[a-f0-9]{64}$" }),
    installedAt: Type.Integer({ minimum: 0 }),
    source: Type.Union([Type.Literal("catalog"), Type.Literal("local"), Type.Literal("archive")]),
    verified: Type.Boolean(),
  },
  { additionalProperties: false },
);
export type WorkflowLibraryItemT = Static<typeof WorkflowLibraryItem>;

export const WorkflowRunSummary = Type.Object(
  {
    runId: Type.String({ minLength: 1, maxLength: 80 }),
    workflow: Type.Object(
      {
        id: WorkflowId,
        version: WorkflowVersion,
        irHash: Type.String({ pattern: "^sha256:[a-f0-9]{64}$" }),
      },
      { additionalProperties: false },
    ),
    status: WorkflowRunStatus,
    createdAt: Type.Integer({ minimum: 0 }),
    updatedAt: Type.Integer({ minimum: 0 }),
    finishedAt: Type.Optional(Type.Integer({ minimum: 0 })),
    errorCode: Type.Optional(Type.String({ maxLength: 60 })),
  },
  { additionalProperties: false },
);
export type WorkflowRunSummaryT = Static<typeof WorkflowRunSummary>;

export const WorkflowRunView = Type.Object(
  {
    manifest: WorkflowRunManifest,
    events: Type.Array(WorkflowRunEvent, { maxItems: 10_000 }),
  },
  { additionalProperties: false },
);
export type WorkflowRunViewT = Static<typeof WorkflowRunView>;

/** The renderer-facing API shapes (see preload-api.ts). */
export const WorkflowCatalogResponse = Type.Object(
  {
    entries: Type.Array(WorkflowCatalogEntry, { maxItems: 200 }),
    installed: Type.Array(WorkflowLibraryItem, { maxItems: 200 }),
    runs: Type.Array(WorkflowRunSummary, { maxItems: 100 }),
  },
  { additionalProperties: false },
);
export type WorkflowCatalogResponseT = Static<typeof WorkflowCatalogResponse>;

export const WorkflowInstallRequest = Type.Object(
  { id: WorkflowId, version: WorkflowVersion },
  { additionalProperties: false },
);
export type WorkflowInstallRequestT = Static<typeof WorkflowInstallRequest>;

export const WorkflowInstallResult = Type.Union([
  Type.Object({ ok: Type.Literal(true), item: WorkflowLibraryItem }, { additionalProperties: false }),
  Type.Object({ ok: Type.Literal(false), reason: Reason }, { additionalProperties: false }),
  Type.Object({ cancelled: Type.Literal(true) }, { additionalProperties: false }),
]);
export type WorkflowInstallResultT = Static<typeof WorkflowInstallResult>;

export const WorkflowUninstallRequest = Type.Object(
  { id: WorkflowId, version: WorkflowVersion },
  { additionalProperties: false },
);

export const WorkflowStartRequest = Type.Object(
  {
    workflowId: WorkflowId,
    version: WorkflowVersion,
    inputs: Type.Record(Type.String({ maxLength: 64 }), Type.String({ maxLength: 2_000_000 })),
    transport: Type.Optional(WorkflowTransport),
    consentSetup: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type WorkflowStartRequestT = Static<typeof WorkflowStartRequest>;

export const WorkflowStartResult = Type.Union([
  Type.Object(
    {
      ok: Type.Literal(true),
      runId: Type.String({ minLength: 1, maxLength: 80 }),
    },
    { additionalProperties: false },
  ),
  Type.Object({ ok: Type.Literal(false), reason: Reason }, { additionalProperties: false }),
]);
export type WorkflowStartResultT = Static<typeof WorkflowStartResult>;

export const WorkflowGateRequest = Type.Object(
  {
    runId: Type.String({ minLength: 1, maxLength: 80 }),
    stepId: StepId,
    action: StepId,
    values: Type.Record(Type.String({ maxLength: 64 }), Type.Unknown()),
    notes: Type.Optional(Type.String({ maxLength: 2_000 })),
  },
  { additionalProperties: false },
);
export type WorkflowGateRequestT = Static<typeof WorkflowGateRequest>;

export const WorkflowRunIdRequest = Type.Object(
  { runId: Type.String({ minLength: 1, maxLength: 80 }) },
  { additionalProperties: false },
);

export const WorkflowArtifactRequest = Type.Object(
  {
    runId: Type.String({ minLength: 1, maxLength: 80 }),
    name: Type.String({ minLength: 1, maxLength: 64 }),
  },
  { additionalProperties: false },
);

export const WorkflowArtifactContent = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 64 }),
    mediaType: Type.String({ minLength: 1, maxLength: 120 }),
    sha256: Type.String({ pattern: "^sha256:[a-f0-9]{64}$" }),
    bytes: Type.Integer({ minimum: 0, maximum: 1_000_000_000 }),
    text: Type.Optional(Type.String({ maxLength: 2_000_000 })),
    base64: Type.Optional(Type.String({ maxLength: 4_000_000 })),
  },
  { additionalProperties: false },
);

export type WorkflowArtifactContentT = Static<typeof WorkflowArtifactContent>;

export const WorkflowResult = Type.Union([
  Type.Object({ ok: Type.Literal(true), view: WorkflowRunView }, { additionalProperties: false }),
  Type.Object({ ok: Type.Literal(false), reason: Reason }, { additionalProperties: false }),
]);
export type WorkflowResultT = Static<typeof WorkflowResult>;

export const WorkflowArtifactResult = Type.Union([
  Type.Object({ ok: Type.Literal(true), artifact: WorkflowArtifactContent }, { additionalProperties: false }),
  Type.Object({ ok: Type.Literal(false), reason: Reason }, { additionalProperties: false }),
]);
export type WorkflowArtifactResultT = Static<typeof WorkflowArtifactResult>;

/** Main → renderer notices on `ultra:workflow-event`. */
export const WorkflowEventNotice = Type.Object(
  {
    kind: Type.Literal("workflow-event"),
    runId: Type.String({ minLength: 1, maxLength: 80 }),
    event: WorkflowRunEvent,
  },
  { additionalProperties: false },
);

export const WorkflowSettledNotice = Type.Object(
  {
    kind: Type.Literal("workflow-settled"),
    runId: Type.String({ minLength: 1, maxLength: 80 }),
    manifest: WorkflowRunManifest,
  },
  { additionalProperties: false },
);

export const WorkflowErrorNotice = Type.Object(
  {
    kind: Type.Literal("workflow-error"),
    runId: Type.String({ minLength: 1, maxLength: 80 }),
    message: Reason,
  },
  { additionalProperties: false },
);

export const WorkflowNotice = Type.Union([WorkflowEventNotice, WorkflowSettledNotice, WorkflowErrorNotice]);
export type WorkflowNoticeT = Static<typeof WorkflowNotice>;

/* ------------------------------------------------------------------ */
/* run-host control/notice shapes (main <-> utility process)           */
/* ------------------------------------------------------------------ */

export const WorkflowHostRunRequest = Type.Object(
  {
    kind: Type.Literal("workflow-run"),
    reqId: Type.Integer({ minimum: 1 }),
    runId: Type.String({ minLength: 1, maxLength: 80 }),
    packageRoot: Type.String({ minLength: 1, maxLength: 4096 }),
    runDir: Type.String({ minLength: 1, maxLength: 4096 }),
    lock: Type.Unknown(),
    inputs: Type.Record(Type.String({ maxLength: 64 }), Type.String({ maxLength: 2_000_000 })),
    transport: WorkflowTransport,
    /** Resume an existing checkpoint. */
    resume: Type.Optional(Type.Boolean()),
    /** Gate decision that resumes a waiting run. */
    gate: Type.Optional(GateSubmission),
    /** When set, run setup steps before the first workflow step. */
    consentSetup: Type.Optional(Type.Boolean()),
    sandbox: Type.Union([Type.Literal("host"), Type.Literal("vm")]),
    /** Resume only to mark a waiting checkpoint cancelled. */
    cancelWaiting: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type WorkflowHostRunRequestT = Static<typeof WorkflowHostRunRequest> & {
  lock: WorkflowLockT;
};

export const WorkflowHostCancelRequest = Type.Object(
  {
    kind: Type.Literal("workflow-cancel"),
    runId: Type.String({ minLength: 1, maxLength: 80 }),
  },
  { additionalProperties: false },
);

export const WorkflowHostControl = Type.Union([WorkflowHostRunRequest, WorkflowHostCancelRequest]);
export type WorkflowHostControlT = Static<typeof WorkflowHostControl>;

export const WorkflowHostEvent = Type.Object(
  {
    kind: Type.Literal("workflow-host-event"),
    reqId: Type.Integer({ minimum: 1 }),
    runId: Type.String({ minLength: 1, maxLength: 80 }),
    event: WorkflowRunEvent,
  },
  { additionalProperties: false },
);

export const WorkflowHostResult = Type.Object(
  {
    kind: Type.Literal("workflow-host-result"),
    reqId: Type.Integer({ minimum: 1 }),
    runId: Type.String({ minLength: 1, maxLength: 80 }),
    status: WorkflowRunStatus,
    manifest: WorkflowRunManifest,
    error: Type.Optional(
      Type.Object({ code: Type.String({ maxLength: 60 }), message: Reason }, { additionalProperties: false }),
    ),
  },
  { additionalProperties: false },
);
export type WorkflowHostResultT = Static<typeof WorkflowHostResult>;

export const WorkflowHostNotice = Type.Union([
  WorkflowHostEvent,
  WorkflowHostResult,
  Type.Object(
    {
      kind: Type.Literal("workflow-host-error"),
      reqId: Type.Integer({ minimum: 1 }),
      runId: Type.String({ minLength: 1, maxLength: 80 }),
      message: Reason,
    },
    { additionalProperties: false },
  ),
]);
export type WorkflowHostNoticeT = Static<typeof WorkflowHostNotice>;
