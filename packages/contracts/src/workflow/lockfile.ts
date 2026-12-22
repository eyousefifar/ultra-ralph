import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  ArtifactDecl,
  ArtifactName,
  Capabilities,
  Requirements,
  StepId,
  WorkflowId,
  WorkflowStep,
  WorkflowVersion,
  isSafeRelativePath,
} from "../contracts/workflow";
import { irHash as computeIrHash, stableJson } from "./hash";

export const WORKFLOW_LOCKFILE = "workflow.lock.json";

const Hash = Type.String({ pattern: "^sha256:[a-f0-9]{64}$" });

const IrStep = Type.Object(
  {
    step: WorkflowStep,
    needs: Type.Array(StepId, { maxItems: 100 }),
    inputs: Type.Array(ArtifactName, { maxItems: 60 }),
  },
  { additionalProperties: false },
);

const ArtifactEdge = Type.Object(
  {
    name: ArtifactName,
    /** Null means the value came from the operator (a workflow input). */
    producer: Type.Union([StepId, Type.Null()]),
    consumers: Type.Array(StepId, { maxItems: 100 }),
  },
  { additionalProperties: false },
);

export const WorkflowIr = Type.Object(
  {
    entry: StepId,
    inputs: Type.Array(ArtifactDecl, { maxItems: 30 }),
    outputs: Type.Array(ArtifactDecl, { maxItems: 30 }),
    steps: Type.Array(IrStep, { maxItems: 100 }),
    artifactGraph: Type.Array(ArtifactEdge, { maxItems: 4_000 }),
    capabilities: Capabilities,
    requirements: Requirements,
  },
  { additionalProperties: false },
);

export const WorkflowLock = Type.Object(
  {
    lockfileVersion: Type.Literal(1),
    compiler: Type.String({ minLength: 1, maxLength: 32 }),
    workflow: Type.Object({ id: WorkflowId, version: WorkflowVersion }, { additionalProperties: false }),
    irHash: Hash,
    files: Type.Record(Type.String({ minLength: 1, maxLength: 260 }), Hash),
    ir: WorkflowIr,
  },
  { additionalProperties: false },
);

export type WorkflowIrT = Static<typeof WorkflowIr>;
export type WorkflowLockT = Static<typeof WorkflowLock>;

export type LockIssue = { field: string; message: string };

function schemaIssues(value: unknown): LockIssue[] {
  if (Value.Check(WorkflowLock, value)) return [];
  return [...Value.Errors(WorkflowLock, value)].slice(0, 10).map((issue) => ({
    field: issue.path || "(root)",
    message: issue.message,
  }));
}

/** Schema and semantic validation. Hashes are recomputed; stale IR is refused. */
export function lockIssues(value: unknown): LockIssue[] {
  const schema = schemaIssues(value);
  if (schema.length > 0) return schema;
  const lock = value as WorkflowLockT;
  const issues: LockIssue[] = [];
  const push = (field: string, message: string): void => {
    issues.push({ field, message });
  };

  const recomputed = computeIrHash(lock.ir);
  if (recomputed !== lock.irHash) {
    push("irHash", `IR hash does not match the embedded IR (expected ${recomputed})`);
  }

  const ids = new Set<string>();
  lock.ir.steps.forEach((entry, index) => {
    if (ids.has(entry.step.id)) push(`ir.steps[${index}].step.id`, `duplicate step id ${entry.step.id}`);
    ids.add(entry.step.id);
  });
  if (!ids.has(lock.ir.entry)) push("ir.entry", `entry step ${lock.ir.entry} is not in ir.steps`);
  lock.ir.steps.forEach((entry, index) => {
    entry.needs.forEach((need, needIndex) => {
      if (!ids.has(need)) push(`ir.steps[${index}].needs[${needIndex}]`, `dependency ${need} is not in ir.steps`);
    });
  });
  lock.ir.artifactGraph.forEach((edge, index) => {
    if (edge.producer !== null && !ids.has(edge.producer)) {
      push(`ir.artifactGraph[${index}].producer`, `producer ${edge.producer} is not in ir.steps`);
    }
    edge.consumers.forEach((consumer, consumerIndex) => {
      if (!ids.has(consumer)) {
        push(`ir.artifactGraph[${index}].consumers[${consumerIndex}]`, `consumer ${consumer} is not in ir.steps`);
      }
    });
  });

  for (const [path] of Object.entries(lock.files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!isSafeRelativePath(path)) push(`files.${path}`, `file path ${path} is not a safe relative path`);
  }
  if (!("workflow.json" in lock.files)) push("files", "workflow.json is not hashed");
  return issues;
}

export function parseWorkflowLock(
  text: string,
): { ok: true; lock: WorkflowLockT } | { ok: false; issues: LockIssue[] } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "invalid JSON";
    return {
      ok: false,
      issues: [{ field: "(root)", message: `lockfile is not valid JSON: ${detail}` }],
    };
  }
  const issues = lockIssues(value);
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, lock: value as WorkflowLockT };
}

/** Deterministic, pretty lockfile bytes. Callers own atomic writes. */
export function serializeWorkflowLock(lock: WorkflowLockT): string {
  return `${stableJson(lock, 2)}\n`;
}
