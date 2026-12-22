import type { WorkflowStepT } from "@shared/contracts/workflow";
import type { RunErrorCodeT, RunErrorT, WorkflowRunManifestT } from "@shared/contracts/workflow-run";
import { clipUtf8 } from "@shared/workflow/prompt";

export const WORKFLOW_RUNTIME_VERSION = "workflow-runtime/0.1.0";
export const MAX_RETRIES = 5;

export type StepOutcome =
  | { kind: "done" }
  | { kind: "failed"; error: RunErrorT }
  | { kind: "interrupted"; reason: string }
  | { kind: "cancelled"; reason: string };

export function short(text: string): string {
  return text.length <= 1_000 ? text : `${text.slice(0, 999)}…`;
}

export function detail(text: string): string {
  return clipUtf8(text, 8_000);
}

export function errorOf(
  code: RunErrorCodeT,
  message: string,
  extra: {
    stepId?: string;
    attempt?: number;
    detail?: string;
    retryable?: boolean;
  } = {},
): RunErrorT {
  return {
    code,
    message: short(message),
    ...(extra.stepId === undefined ? {} : { stepId: extra.stepId }),
    ...(extra.attempt === undefined ? {} : { attempt: extra.attempt }),
    ...(extra.detail === undefined ? {} : { detail: detail(extra.detail) }),
    ...(extra.retryable === undefined ? {} : { retryable: extra.retryable }),
  };
}

export function resolvedRun(): WorkflowRunManifestT["resolved"] {
  return {
    harnesses: {},
    models: {},
    tools: {},
    runtime: WORKFLOW_RUNTIME_VERSION,
  };
}

export function retryOf(
  step: WorkflowStepT,
): { max: number; on: "check" | "error" | "any"; feedback?: boolean } | undefined {
  return step.type === "gate" ? undefined : step.retry;
}

export function checksOf(step: WorkflowStepT): readonly string[] {
  return step.type === "gate" ? [] : (step.checks ?? []);
}
