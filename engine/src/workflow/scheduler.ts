import type { ArtifactRecordT, StepRecordT } from "@shared/contracts/workflow-run";
import type { WorkflowIrT } from "@shared/workflow/lockfile";
import type { WorkflowRunState } from "./run-log";

export type WorkflowStepEntry = WorkflowIrT["steps"][number];

export const ACTIVE_STEP_STATUSES = new Set(["pending", "ready", "retrying"]);

export function createStepRecords(entries: readonly WorkflowStepEntry[]): Record<string, StepRecordT> {
  const records: Record<string, StepRecordT> = {};
  for (const entry of entries) {
    records[entry.step.id] = {
      id: entry.step.id,
      status: "pending",
      attempts: 0,
      visits: 0,
      artifacts: [],
      checks: [],
    };
  }
  return records;
}

/** Steps whose dependencies are settled, in compiled graph order. */
export function readyEntries(
  entries: readonly WorkflowStepEntry[],
  records: Readonly<Record<string, StepRecordT>>,
): WorkflowStepEntry[] {
  return entries.filter((entry) => {
    const record = records[entry.step.id];
    if (record === undefined || !ACTIVE_STEP_STATUSES.has(record.status)) return false;
    return entry.needs.every((need) => {
      const status = records[need]?.status;
      return status === "done" || status === "skipped";
    });
  });
}

export function allStepsSettled(
  entries: readonly WorkflowStepEntry[],
  records: Readonly<Record<string, StepRecordT>>,
): boolean {
  return entries.every((entry) => {
    const status = records[entry.step.id]?.status;
    return status === "done" || status === "skipped";
  });
}

export function descendants(entries: readonly WorkflowStepEntry[], stepId: string): Set<string> {
  const dependents = new Map<string, string[]>();
  for (const entry of entries) {
    for (const need of entry.needs) {
      const list = dependents.get(need) ?? [];
      list.push(entry.step.id);
      dependents.set(need, list);
    }
  }
  const found = new Set<string>();
  const queue = [...(dependents.get(stepId) ?? [])];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (found.has(id)) continue;
    found.add(id);
    queue.push(...(dependents.get(id) ?? []));
  }
  return found;
}

/** Accepted workflow inputs and step artifacts, keyed by artifact name. */
export function acceptedByName(state: WorkflowRunState): Record<string, ArtifactRecordT> {
  const out: Record<string, ArtifactRecordT> = {};
  for (const record of Object.values(state.inputs)) out[record.name] = record;
  for (const step of Object.values(state.steps)) {
    for (const record of step.artifacts) out[record.name] = record;
  }
  return out;
}
