import type { ArtifactRecordT, WorkflowRunEventT, WorkflowRunManifestT } from "@shared/contracts/workflow-run";
import {
  openWorkflowJournal,
  type JournalArtifact,
  type WorkflowJournal as CoreWorkflowJournal,
} from "../features/sqlite-journal";

export type JournalRun = {
  manifest: WorkflowRunManifestT | null;
  events: WorkflowRunEventT[];
};

const MAX_EVENTS = 10_000;

/**
 * Thin workflow-contract adapter over the single SQLite journal implementation
 * in `features/sqlite-journal.ts`. Keeps the historical manifest/event-oriented
 * API used by the workflow service and tests.
 */
export class WorkflowJournal {
  private readonly core: CoreWorkflowJournal;

  constructor(file: string) {
    this.core = openWorkflowJournal(file, {
      maxListLimit: MAX_EVENTS,
      maxArtifactsPerRun: 5_000,
    });
  }

  journalMode(): string {
    return this.core.journalMode();
  }

  private ensureRun(runId: string, at: number): void {
    if (this.core.getRun(runId) !== null) return;
    this.core.upsertRun({
      runId,
      workflowId: "unknown",
      workflowVersion: "unknown",
      irHash: "unknown",
      status: "running",
      createdAt: at,
      updatedAt: at,
    });
  }

  recordEvent(event: WorkflowRunEventT): void {
    this.core.transaction(() => {
      this.ensureRun(event.runId, event.at);
      this.core.appendEvent(event);
    });
  }

  private recordArtifact(runId: string, record: ArtifactRecordT): void {
    this.core.recordArtifact(runId, {
      name: record.name,
      mediaType: record.mediaType,
      path: record.path,
      sha256: record.sha256,
      stepId: record.stepId,
      attempt: record.attempt,
      bytes: record.bytes,
    });
  }

  recordManifest(manifest: WorkflowRunManifestT): void {
    const updatedAt = manifest.finishedAt ?? manifest.createdAt;
    this.core.transaction(() => {
      this.core.upsertRun({
        runId: manifest.runId,
        workflowId: manifest.workflow.id,
        workflowVersion: manifest.workflow.version,
        irHash: manifest.workflow.irHash,
        status: manifest.status,
        createdAt: manifest.createdAt,
        updatedAt,
        finishedAt: manifest.finishedAt ?? null,
        manifest,
      });
      for (const record of Object.values(manifest.inputs)) this.recordArtifact(manifest.runId, record);
      for (const step of Object.values(manifest.steps)) {
        for (const record of step.artifacts) this.recordArtifact(manifest.runId, record);
      }
      for (const record of manifest.outputs) this.recordArtifact(manifest.runId, record);
    });
  }

  recordNotice(manifest: WorkflowRunManifestT | null, event: WorkflowRunEventT | null): void {
    if (event !== null) this.recordEvent(event);
    if (manifest !== null) this.recordManifest(manifest);
  }

  getRun(runId: string): JournalRun {
    const run = this.core.getRun(runId);
    const events = this.core.getEvents(runId, {
      limit: MAX_EVENTS,
    }) as WorkflowRunEventT[];
    return {
      manifest: run?.manifest === null || run?.manifest === undefined ? null : (run.manifest as WorkflowRunManifestT),
      events,
    };
  }

  listRuns(limit = 100): WorkflowRunManifestT[] {
    const capped = Math.max(1, Math.min(1000, Math.floor(limit)));
    return this.core
      .listRuns({ limit: capped })
      .map((run) => run.manifest)
      .filter((manifest): manifest is WorkflowRunManifestT => manifest !== null);
  }

  artifactsFor(runId: string): JournalArtifact[] {
    return this.core.getArtifacts(runId, { limit: MAX_EVENTS });
  }

  close(): void {
    this.core.close();
  }
}
