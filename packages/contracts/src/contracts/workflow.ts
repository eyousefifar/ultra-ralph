import { Type, type Static } from "@sinclair/typebox";

/**
 * Workflow manifest (`ultra.workflow/1`).
 *
 * This file is the portable package contract. It is deliberately pure: no disk,
 * no network, no model calls. The compiler in `shared/workflow` adds file checks.
 */

const SLUG = "^[a-z][a-z0-9-]*$";
const MEDIA_TYPE = "^(?:[a-z]+/[A-Za-z0-9.+-]+|directory)$";
const SEMVER = "^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$";
const DURATION = "^\\d{1,5}[smhd]$";
const HOST = "^[A-Za-z0-9*._:/-]+$";

export const StepId = Type.String({
  minLength: 1,
  maxLength: 64,
  pattern: SLUG,
});
export const ArtifactName = Type.String({
  minLength: 1,
  maxLength: 64,
  pattern: SLUG,
});
export const WorkflowId = Type.String({
  minLength: 3,
  maxLength: 128,
  pattern: "^[a-z0-9][a-z0-9-]*/[a-z][a-z0-9-]*$",
});
export const WorkflowVersion = Type.String({
  minLength: 5,
  maxLength: 64,
  pattern: SEMVER,
});

export const Platform = Type.Union([Type.Literal("darwin"), Type.Literal("linux"), Type.Literal("win32")]);
export type PlatformT = Static<typeof Platform>;

export const Domain = Type.Union([
  Type.Literal("code"),
  Type.Literal("web"),
  Type.Literal("media"),
  Type.Literal("motion"),
  Type.Literal("writing"),
  Type.Literal("custom"),
]);

export const HarnessKind = Type.Union([
  Type.Literal("zcode"),
  Type.Literal("codex"),
  Type.Literal("claude"),
  Type.Literal("gemini"),
  Type.Literal("grok"),
]);

const PromptPath = Type.String({
  minLength: 1,
  maxLength: 240,
  pattern: "^steps/[A-Za-z0-9._/-]+\\.md$",
});
const SchemaPath = Type.String({
  minLength: 1,
  maxLength: 240,
  pattern: "^schemas/[A-Za-z0-9._/-]+\\.json$",
});
/** A package-relative executable check file (`checks/links.mjs`, `checks/links.json`, ...). */
export const CheckRef = Type.String({
  minLength: 1,
  maxLength: 240,
  pattern: "^checks/[A-Za-z0-9._/-]+$",
});
const UiPath = Type.String({
  minLength: 1,
  maxLength: 240,
  pattern: "^ui/[A-Za-z0-9._/-]+\\.html$",
});
const ToolPath = Type.String({
  minLength: 1,
  maxLength: 240,
  pattern: "^tools/[A-Za-z0-9._/-]+$",
});
const SetupPath = Type.String({
  minLength: 1,
  maxLength: 240,
  pattern: "^setup/[A-Za-z0-9._/-]+$",
});

/** Artifact declaration used for workflow inputs and all step outputs. */
export const ArtifactDecl = Type.Object(
  {
    name: ArtifactName,
    mediaType: Type.String({
      minLength: 1,
      maxLength: 120,
      pattern: MEDIA_TYPE,
    }),
    path: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
    schema: Type.Optional(SchemaPath),
    from: Type.Optional(Type.Union([Type.Literal("file"), Type.Literal("response")])),
    required: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);
export type ArtifactDeclT = Static<typeof ArtifactDecl>;

/** `when` guard. One object, never an expression language. */
export const Condition = Type.Object(
  {
    artifact: ArtifactName,
    path: Type.String({
      minLength: 1,
      maxLength: 200,
      pattern: "^[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9_-]+)*$",
    }),
    op: Type.Union([
      Type.Literal("eq"),
      Type.Literal("ne"),
      Type.Literal("gt"),
      Type.Literal("gte"),
      Type.Literal("lt"),
      Type.Literal("lte"),
      Type.Literal("in"),
      Type.Literal("exists"),
      Type.Literal("matches"),
    ]),
    value: Type.Optional(Type.Unknown()),
  },
  { additionalProperties: false },
);
export type ConditionT = Static<typeof Condition>;

export const Budget = Type.Object(
  {
    maxDuration: Type.Optional(Type.String({ pattern: DURATION })),
    maxModelCalls: Type.Optional(Type.Integer({ minimum: 1, maximum: 10_000 })),
    maxCostUsd: Type.Optional(Type.Number({ minimum: 0, maximum: 1_000_000_000 })),
  },
  { additionalProperties: false },
);
export type BudgetT = Static<typeof Budget>;

export const Capabilities = Type.Object(
  {
    fs: Type.Optional(
      Type.Object(
        {
          read: Type.Optional(
            Type.Array(Type.String({ minLength: 1, maxLength: 240 }), {
              maxItems: 200,
            }),
          ),
          write: Type.Optional(
            Type.Array(Type.String({ minLength: 1, maxLength: 240 }), {
              maxItems: 200,
            }),
          ),
        },
        { additionalProperties: false },
      ),
    ),
    net: Type.Optional(
      Type.Array(Type.String({ maxLength: 240, pattern: HOST }), {
        maxItems: 200,
      }),
    ),
    exec: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 240 }), {
        maxItems: 200,
      }),
    ),
    secrets: Type.Optional(
      Type.Array(
        Type.String({
          minLength: 1,
          maxLength: 80,
          pattern: "^[A-Z][A-Z0-9_]*$",
        }),
        { maxItems: 100 },
      ),
    ),
    ui: Type.Optional(
      Type.Object(
        { windows: Type.Optional(Type.Integer({ minimum: 0, maximum: 16 })) },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type CapabilitiesT = Static<typeof Capabilities>;

export const PackageTool = Type.Object(
  {
    id: StepId,
    path: ToolPath,
    runtime: Type.Union([Type.Literal("node"), Type.Literal("python"), Type.Literal("binary"), Type.Literal("shell")]),
    platforms: Type.Optional(Type.Array(Platform, { minItems: 1, maxItems: 3 })),
    description: Type.Optional(Type.String({ maxLength: 400 })),
  },
  { additionalProperties: false },
);
export type PackageToolT = Static<typeof PackageTool>;

export const AgentTool = Type.Object(
  {
    id: StepId,
    title: Type.String({ minLength: 1, maxLength: 120 }),
    description: Type.String({ minLength: 1, maxLength: 800 }),
    kind: Type.Union([Type.Literal("host"), Type.Literal("package"), Type.Literal("mcp")]),
    schema: Type.Optional(SchemaPath),
    tool: Type.Optional(StepId),
    command: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
    args: Type.Optional(Type.Array(Type.String({ maxLength: 400 }), { maxItems: 40 })),
    capabilities: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 240 }), {
        maxItems: 40,
      }),
    ),
  },
  { additionalProperties: false },
);
export type AgentToolT = Static<typeof AgentTool>;

export const SetupStep = Type.Object(
  {
    id: StepId,
    title: Type.String({ minLength: 1, maxLength: 120 }),
    run: Type.String({ minLength: 1, maxLength: 240 }),
    args: Type.Optional(Type.Array(Type.String({ maxLength: 400 }), { maxItems: 60 })),
    platforms: Type.Optional(Type.Array(Platform, { minItems: 1, maxItems: 3 })),
    optional: Type.Optional(Type.Boolean()),
    check: Type.Optional(Type.String({ maxLength: 400 })),
  },
  { additionalProperties: false },
);
export type SetupStepT = Static<typeof SetupStep>;

export const SetupSpec = Type.Object(
  {
    instructions: Type.Optional(SetupPath),
    steps: Type.Array(SetupStep, { maxItems: 60 }),
  },
  { additionalProperties: false },
);
export type SetupSpecT = Static<typeof SetupSpec>;

export const ExternalTool = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 120 }),
    min: Type.Optional(Type.String({ maxLength: 40 })),
    check: Type.Optional(Type.String({ maxLength: 400 })),
    install: Type.Optional(
      Type.Object(
        {
          darwin: Type.Optional(Type.String({ maxLength: 400 })),
          linux: Type.Optional(Type.String({ maxLength: 400 })),
          win32: Type.Optional(Type.String({ maxLength: 400 })),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);
export type ExternalToolT = Static<typeof ExternalTool>;

export const Requirements = Type.Object(
  {
    ultra: Type.Optional(Type.String({ maxLength: 80 })),
    harnesses: Type.Optional(Type.Array(HarnessKind, { maxItems: 5 })),
    tools: Type.Optional(Type.Array(ExternalTool, { maxItems: 60 })),
  },
  { additionalProperties: false },
);
export type RequirementsT = Static<typeof Requirements>;

export const GateAction = Type.Object(
  {
    id: StepId,
    label: Type.String({ minLength: 1, maxLength: 80 }),
    kind: Type.Union([Type.Literal("primary"), Type.Literal("secondary"), Type.Literal("danger")]),
    route: Type.Optional(StepId),
  },
  { additionalProperties: false },
);
export type GateActionT = Static<typeof GateAction>;

export const FormField = Type.Object(
  {
    id: StepId,
    label: Type.String({ minLength: 1, maxLength: 120 }),
    kind: Type.Union([
      Type.Literal("text"),
      Type.Literal("textarea"),
      Type.Literal("number"),
      Type.Literal("boolean"),
      Type.Literal("select"),
      Type.Literal("file"),
      Type.Literal("image"),
      Type.Literal("color"),
    ]),
    required: Type.Optional(Type.Boolean()),
    placeholder: Type.Optional(Type.String({ maxLength: 200 })),
    options: Type.Optional(
      Type.Array(
        Type.Object(
          {
            value: Type.String({ minLength: 1, maxLength: 80 }),
            label: Type.String({ minLength: 1, maxLength: 120 }),
          },
          { additionalProperties: false },
        ),
        { maxItems: 40 },
      ),
    ),
    maxLength: Type.Optional(Type.Integer({ minimum: 1, maximum: 100_000 })),
  },
  { additionalProperties: false },
);
export type FormFieldT = Static<typeof FormField>;

const StepCommon = {
  id: StepId,
  title: Type.String({ minLength: 1, maxLength: 120 }),
  needs: Type.Optional(Type.Array(StepId, { maxItems: 100 })),
  when: Type.Optional(Condition),
  inputs: Type.Optional(Type.Array(ArtifactName, { maxItems: 60 })),
  outputs: Type.Optional(Type.Array(ArtifactDecl, { maxItems: 30 })),
  budget: Type.Optional(Budget),
  maxVisits: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
};

export const AgentStep = Type.Object(
  {
    ...StepCommon,
    type: Type.Literal("agent"),
    agent: Type.Object(
      {
        role: Type.String({ minLength: 1, maxLength: 80 }),
        harness: Type.Optional(HarnessKind),
        model: Type.Optional(Type.String({ maxLength: 128 })),
      },
      { additionalProperties: false },
    ),
    prompt: PromptPath,
    tools: Type.Optional(Type.Array(StepId, { maxItems: 30 })),
    access: Type.Optional(Type.Union([Type.Literal("read"), Type.Literal("write")])),
    checks: Type.Optional(Type.Array(CheckRef, { maxItems: 30 })),
    retry: Type.Optional(
      Type.Object(
        {
          max: Type.Integer({ minimum: 0, maximum: 5 }),
          on: Type.Union([Type.Literal("check"), Type.Literal("error"), Type.Literal("any")]),
          feedback: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const ToolStep = Type.Object(
  {
    ...StepCommon,
    type: Type.Literal("tool"),
    tool: Type.Optional(StepId),
    run: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
    args: Type.Optional(Type.Array(Type.String({ maxLength: 400 }), { maxItems: 60 })),
    checks: Type.Optional(Type.Array(CheckRef, { maxItems: 30 })),
    retry: Type.Optional(
      Type.Object(
        {
          max: Type.Integer({ minimum: 0, maximum: 5 }),
          on: Type.Union([Type.Literal("check"), Type.Literal("error"), Type.Literal("any")]),
          feedback: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const GateStep = Type.Object(
  {
    ...StepCommon,
    type: Type.Literal("gate"),
    ui: Type.Optional(UiPath),
    form: Type.Optional(Type.Array(FormField, { maxItems: 30 })),
    actions: Type.Array(GateAction, { minItems: 1, maxItems: 10 }),
    timeout: Type.Optional(Type.String({ pattern: "^\\d{1,5}(?:ms|s|m|h|d)$" })),
  },
  { additionalProperties: false },
);

export const WorkflowStep = Type.Union([AgentStep, ToolStep, GateStep]);

export const WorkflowManifest = Type.Object(
  {
    schema: Type.Literal("ultra.workflow/1"),
    id: WorkflowId,
    version: WorkflowVersion,
    name: Type.String({ minLength: 1, maxLength: 120 }),
    description: Type.String({ minLength: 1, maxLength: 4_000 }),
    domain: Domain,
    entry: StepId,
    inputs: Type.Array(ArtifactDecl, { maxItems: 30 }),
    outputs: Type.Array(ArtifactDecl, { maxItems: 30 }),
    steps: Type.Array(WorkflowStep, { minItems: 1, maxItems: 100 }),
    capabilities: Capabilities,
    platforms: Type.Optional(Type.Array(Platform, { minItems: 1, maxItems: 3 })),
    tools: Type.Optional(Type.Array(PackageTool, { maxItems: 60 })),
    agentTools: Type.Optional(Type.Array(AgentTool, { maxItems: 60 })),
    setup: Type.Optional(SetupSpec),
    ui: Type.Optional(Type.Object({ run: Type.Optional(UiPath) }, { additionalProperties: false })),
    license: Type.Union([Type.Literal("free"), Type.Literal("paid"), Type.Literal("internal")]),
    requires: Type.Optional(Requirements),
  },
  { additionalProperties: false },
);

export type AgentStepT = Static<typeof AgentStep>;
export type ToolStepT = Static<typeof ToolStep>;
export type GateStepT = Static<typeof GateStep>;
export type WorkflowStepT = Static<typeof WorkflowStep>;
export type WorkflowManifestT = Static<typeof WorkflowManifest>;

/** Semantic checks live beside the schema; re-exported here as the public contract module. */
export { capabilityGap, effectiveNeeds, isSafeRelativePath, manifestIssues, workflowRefusal } from "./workflow-checks";
export type { WorkflowIssue } from "./workflow-checks";
