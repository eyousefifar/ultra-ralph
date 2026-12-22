import { makeAutoObservable, runInAction } from "mobx";
import type { WorkflowApi } from "@shared/preload-api";
import type {
  WorkflowArtifactContentT,
  WorkflowCatalogEntryT,
  WorkflowInstallResultT,
  WorkflowLibraryItemT,
  WorkflowNoticeT,
  WorkflowRunSummaryT,
  WorkflowRunViewT,
  WorkflowStartResultT,
} from "@shared/contracts/workflow-ipc";
import type { ArtifactRecordT, WorkflowRunManifestT } from "@shared/contracts/workflow-run";
import { generativeUiStore } from "./generative-ui-store";

const NO_WORKFLOW_BRIDGE = "The workflow runner is unavailable in this build.";

export type RunnerTab = "market" | "library" | "run";
const MAX_EVENTS = 4_000;

function message(error: unknown): string {
  const text = error instanceof Error ? error.message.trim() : "";
  return text === "" ? "The workflow request failed." : text.slice(0, 400);
}

function summaryFromView(view: WorkflowRunViewT, previous?: WorkflowRunSummaryT): WorkflowRunSummaryT {
  const { manifest } = view;
  return {
    runId: manifest.runId,
    workflow: manifest.workflow,
    status: manifest.status,
    createdAt: manifest.createdAt,
    updatedAt: previous?.updatedAt ?? manifest.finishedAt ?? manifest.createdAt,
    ...(manifest.finishedAt === undefined ? {} : { finishedAt: manifest.finishedAt }),
    ...(manifest.error === undefined ? {} : { errorCode: manifest.error.code }),
  };
}

/** Live workflow artifact list from the active manifest, de-duplicated by name. */
export function runArtifacts(manifest: WorkflowRunManifestT | null): ArtifactRecordT[] {
  if (manifest === null) return [];
  const out: ArtifactRecordT[] = [];
  const seen = new Set<string>();
  for (const record of manifest.outputs) {
    if (seen.has(record.name)) continue;
    seen.add(record.name);
    out.push(record);
  }
  for (const step of Object.values(manifest.steps)) {
    for (const record of step.artifacts) {
      if (seen.has(record.name)) continue;
      seen.add(record.name);
      out.push(record);
    }
  }
  return out;
}

export class WorkflowStore {
  catalog: WorkflowCatalogEntryT[] = [];
  installed: WorkflowLibraryItemT[] = [];
  runs: WorkflowRunSummaryT[] = [];
  loading = false;
  starting = false;
  canceling = false;
  tab: RunnerTab = "market";
  selection: string | null = null;
  returnTab: RunnerTab = "market";
  installing = false;
  lastError = "";
  activeRunId: string | null = null;
  activeView: WorkflowRunViewT | null = null;
  artifacts: Record<string, WorkflowArtifactContentT | "loading" | { error: string }> = {};
  private bound = false;
  private unsubscribe: (() => void) | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private buffered = new Map<string, WorkflowNoticeT[]>();

  constructor() {
    makeAutoObservable(this);
  }

  get activeManifest(): WorkflowRunManifestT | null {
    return this.activeView?.manifest ?? null;
  }

  get activeEntry(): WorkflowCatalogEntryT | null {
    const manifest = this.activeManifest;
    if (manifest === null) return null;
    return (
      this.catalog.find((entry) => entry.id === manifest.workflow.id && entry.version === manifest.workflow.version) ??
      null
    );
  }

  get activeRunning(): boolean {
    return this.starting || this.activeManifest?.status === "running" || this.activeManifest?.status === "queued";
  }

  get activeWaiting(): boolean {
    return this.activeManifest?.status === "waiting";
  }

  setTab(tab: RunnerTab): void {
    this.tab = tab;
  }

  openSelection(key: string): void {
    this.selection = key;
    this.returnTab = this.tab === "run" ? this.returnTab : this.tab;
    this.tab = "run";
  }

  backFromSelection(): void {
    this.tab = this.returnTab;
  }

  get recentRuns(): WorkflowRunSummaryT[] {
    return [...this.runs].sort((a, b) => b.createdAt - a.createdAt);
  }

  attach(): void {
    if (this.bound) return;
    const api = window.ultra?.workflow;
    if (!api) return;
    this.bound = true;
    this.unsubscribe = api.onEvent((raw) => this.handleNotice(raw));
  }

  detach(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.bound = false;
    this.buffered.clear();
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  private isNotice(value: unknown): value is WorkflowNoticeT {
    if (value === null || typeof value !== "object") return false;
    const kind = (value as { kind?: unknown }).kind;
    return kind === "workflow-event" || kind === "workflow-settled" || kind === "workflow-error";
  }

  private handleNotice(raw: unknown): void {
    if (!this.isNotice(raw)) return;
    if (raw.kind === "workflow-error") {
      if (raw.runId === this.activeRunId) {
        generativeUiStore.clearForRunEnd();
        runInAction(() => {
          this.lastError = raw.message;
        });
        void this.refreshActive();
        return;
      }
      if (!this.buffered.has(raw.runId) && this.buffered.size >= 20) return;
      const queuedErrors = this.buffered.get(raw.runId) ?? [];
      this.buffered.set(raw.runId, [...queuedErrors, raw].slice(-200));
      return;
    }
    if (raw.runId !== this.activeRunId) {
      if (raw.kind === "workflow-settled" && this.activeRunId !== null) {
        const previous = this.runs.find((run) => run.runId === raw.runId);
        const summary = summaryFromView({ manifest: raw.manifest, events: [] }, previous);
        const others = this.runs.filter((run) => run.runId !== raw.runId);
        this.runs = [summary, ...others].slice(0, 100);
        const entry = this.catalog.find(
          (item) => item.id === raw.manifest.workflow.id && item.version === raw.manifest.workflow.version,
        );
        if (entry?.installed === true) void this.refreshCatalogQuietly();
        return;
      }
      if (!this.buffered.has(raw.runId) && this.buffered.size >= 20) return;
      const queued = this.buffered.get(raw.runId) ?? [];
      this.buffered.set(raw.runId, [...queued, raw].slice(-200));
      return;
    }
    if (raw.kind === "workflow-event") {
      runInAction(() => {
        const view = this.activeView;
        if (view !== null) {
          const events = [...view.events, raw.event].slice(-MAX_EVENTS);
          this.activeView = { ...view, events };
        }
        const type = raw.event.type;
        if (
          type === "step.done" ||
          type === "step.failed" ||
          type === "gate.opened" ||
          type === "run.done" ||
          type === "run.failed"
        ) {
          generativeUiStore.clearForRunEnd();
        }
        this.scheduleRefresh();
      });
      return;
    }
    if (raw.kind === "workflow-settled") {
      generativeUiStore.clearForRunEnd();
      runInAction(() => {
        const previous = this.runs.find((run) => run.runId === raw.runId);
        if (this.activeView !== null) {
          this.activeView = { ...this.activeView, manifest: raw.manifest };
          const summary = summaryFromView(this.activeView, previous);
          const others = this.runs.filter((run) => run.runId !== raw.runId);
          this.runs = [summary, ...others].slice(0, 100);
        } else {
          const summary = summaryFromView({ manifest: raw.manifest, events: [] }, previous);
          const others = this.runs.filter((run) => run.runId !== raw.runId);
          this.runs = [summary, ...others].slice(0, 100);
        }
      });
      void this.refreshActive();
      void this.refreshCatalogQuietly();
    }
  }

  private replayBuffered(runId: string): void {
    const queued = this.buffered.get(runId);
    if (queued === undefined) return;
    this.buffered.delete(runId);
    for (const notice of queued) this.handleNotice(notice);
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer !== null) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refreshActive();
    }, 80);
  }

  async load(): Promise<void> {
    const api = window.ultra?.workflow;
    if (!api) {
      this.lastError = NO_WORKFLOW_BRIDGE;
      return;
    }
    runInAction(() => {
      this.loading = true;
    });
    try {
      this.attach();
      const data = await api.catalog();
      runInAction(() => {
        this.catalog = data.entries;
        this.installed = data.installed;
        this.runs = data.runs;
        if (this.lastError === NO_WORKFLOW_BRIDGE) this.lastError = "";
      });
    } catch (error) {
      runInAction(() => {
        this.lastError = message(error);
      });
    } finally {
      runInAction(() => {
        this.loading = false;
      });
    }
  }

  private async refreshCatalogQuietly(): Promise<void> {
    const api = window.ultra?.workflow;
    if (!api) return;
    try {
      const data = await api.catalog();
      if (this.activeView !== null) {
        const latest = data.runs.find((run) => run.runId === this.activeRunId);
        if (latest !== undefined) {
          runInAction(() => {
            this.runs = data.runs;
            this.installed = data.installed;
            this.catalog = data.entries;
          });
          return;
        }
      }
      runInAction(() => {
        this.runs = data.runs;
        this.installed = data.installed;
        this.catalog = data.entries;
      });
    } catch {
      /* non-critical refresh */
    }
  }

  async refresh(): Promise<void> {
    await this.load();
    if (this.activeRunId !== null) await this.refreshActive();
  }

  async refreshActive(): Promise<void> {
    if (this.activeRunId === null) return;
    const api = window.ultra?.workflow;
    if (!api) return;
    const runId = this.activeRunId;
    try {
      const result = await api.get(runId);
      if (!result.ok) {
        runInAction(() => {
          if (this.activeRunId === runId) this.lastError = result.reason;
        });
        return;
      }
      runInAction(() => {
        if (this.activeRunId !== runId) return;
        this.activeView = result.view;
        const index = this.runs.findIndex((run) => run.runId === runId);
        if (index !== -1) {
          const next = [...this.runs];
          next[index] = summaryFromView(result.view, next[index]);
          this.runs = next;
        } else {
          this.runs = [summaryFromView(result.view), ...this.runs].slice(0, 100);
        }
      });
    } catch (error) {
      runInAction(() => {
        if (this.activeRunId === runId) this.lastError = message(error);
      });
    }
  }

  async openRun(runId: string): Promise<void> {
    if (this.activeRunId === runId) {
      this.tab = "run";
      this.selection = null;
      await this.refreshActive();
      return;
    }
    const api = window.ultra?.workflow;
    if (!api) {
      this.lastError = NO_WORKFLOW_BRIDGE;
      return;
    }
    runInAction(() => {
      this.activeRunId = runId;
      this.activeView = null;
      this.artifacts = {};
      this.lastError = "";
      this.tab = "run";
      this.selection = null;
    });
    this.replayBuffered(runId);
    await this.refreshActive();
  }

  closeRun(): void {
    this.activeRunId = null;
    this.activeView = null;
    this.artifacts = {};
    this.selection = null;
    generativeUiStore.clearForRunEnd();
  }

  async installCatalog(id: string, version: string): Promise<WorkflowInstallResultT> {
    return this.mutateInstall((api) => api.install({ id, version }));
  }

  async installLocal(): Promise<WorkflowInstallResultT> {
    return this.mutateInstall((api) => api.installLocal());
  }

  /** Install a compiled package directory already chosen by the caller (Studio). */
  async installLocalAt(dir: string): Promise<WorkflowInstallResultT> {
    return this.mutateInstall((api) => api.installLocalAt(dir));
  }

  async installArchive(): Promise<WorkflowInstallResultT> {
    return this.mutateInstall((api) => api.installArchive());
  }

  private async mutateInstall(
    action: (api: WorkflowApi) => Promise<WorkflowInstallResultT>,
  ): Promise<WorkflowInstallResultT> {
    const api = window.ultra?.workflow;
    if (!api) {
      this.lastError = NO_WORKFLOW_BRIDGE;
      return { ok: false, reason: NO_WORKFLOW_BRIDGE };
    }
    runInAction(() => {
      this.installing = true;
      this.lastError = "";
    });
    try {
      const result = await action(api);
      if ("ok" in result && result.ok === false)
        runInAction(() => {
          this.lastError = result.reason;
        });
      if ("ok" in result && result.ok)
        runInAction(() => {
          this.lastError = "";
        });
      await this.load();
      return result;
    } catch (error) {
      const reason = message(error);
      runInAction(() => {
        this.lastError = reason;
      });
      return { ok: false, reason };
    } finally {
      runInAction(() => {
        this.installing = false;
      });
    }
  }

  async uninstall(id: string, version: string): Promise<boolean> {
    const api = window.ultra?.workflow;
    if (!api) return false;
    runInAction(() => {
      this.installing = true;
      this.lastError = "";
    });
    try {
      const result = await api.uninstall({ id, version });
      if (!result.ok)
        runInAction(() => {
          this.lastError = result.reason;
        });
      await this.load();
      return result.ok;
    } catch (error) {
      runInAction(() => {
        this.lastError = message(error);
      });
      return false;
    } finally {
      runInAction(() => {
        this.installing = false;
      });
    }
  }

  async start(
    workflowId: string,
    version: string,
    inputs: Record<string, string>,
    transport?: "live" | "fake",
    consentSetup?: boolean,
  ): Promise<WorkflowStartResultT> {
    const api = window.ultra?.workflow;
    if (!api) {
      this.lastError = NO_WORKFLOW_BRIDGE;
      return { ok: false, reason: NO_WORKFLOW_BRIDGE };
    }
    this.attach();
    runInAction(() => {
      this.starting = true;
      this.lastError = "";
      this.artifacts = {};
    });
    try {
      const result = await api.start({
        workflowId,
        version,
        inputs,
        ...(transport === undefined ? {} : { transport }),
        ...(consentSetup === true ? { consentSetup: true } : {}),
      });
      if (!result.ok) {
        runInAction(() => {
          this.lastError = result.reason;
        });
        return result;
      }
      runInAction(() => {
        this.activeRunId = result.runId;
        this.activeView = null;
        this.artifacts = {};
        this.selection = `${workflowId}@${version}`;
        this.tab = "run";
      });
      this.replayBuffered(result.runId);
      await this.refreshActive();
      void this.refreshCatalogQuietly();
      return result;
    } catch (error) {
      const reason = message(error);
      runInAction(() => {
        this.lastError = reason;
      });
      return { ok: false, reason };
    } finally {
      runInAction(() => {
        this.starting = false;
      });
    }
  }

  async submitGate(stepId: string, action: string, values: Record<string, unknown>, notes?: string): Promise<boolean> {
    const api = window.ultra?.workflow;
    const runId = this.activeRunId;
    if (!api || runId === null) return false;
    runInAction(() => {
      this.lastError = "";
      this.starting = true;
    });
    try {
      const result = await api.gate({
        runId,
        stepId,
        action,
        values,
        ...(notes === undefined ? {} : { notes }),
      });
      if (!result.ok) {
        runInAction(() => {
          this.lastError = result.reason;
        });
        return false;
      }
      await this.refreshActive();
      return true;
    } catch (error) {
      runInAction(() => {
        this.lastError = message(error);
      });
      return false;
    } finally {
      runInAction(() => {
        this.starting = false;
      });
    }
  }

  async cancelActive(): Promise<void> {
    const api = window.ultra?.workflow;
    const runId = this.activeRunId;
    if (!api || runId === null) return;
    runInAction(() => {
      this.canceling = true;
      this.lastError = "";
    });
    try {
      const result = await api.cancel(runId);
      if (!result.ok)
        runInAction(() => {
          this.lastError = result.reason;
        });
      await this.refreshActive();
    } catch (error) {
      runInAction(() => {
        this.lastError = message(error);
      });
    } finally {
      runInAction(() => {
        this.canceling = false;
      });
    }
  }

  async exportArtifact(runId: string, name: string): Promise<"saved" | "cancelled" | "failed"> {
    const api = window.ultra?.workflow;
    if (!api) {
      this.lastError = NO_WORKFLOW_BRIDGE;
      return "failed";
    }
    try {
      const result = await api.exportArtifact({ runId, name });
      if ("cancelled" in result) return "cancelled";
      if (!result.ok) {
        runInAction(() => {
          this.lastError = result.reason;
        });
        return "failed";
      }
      return "saved";
    } catch (error) {
      runInAction(() => {
        this.lastError = message(error);
      });
      return "failed";
    }
  }

  async loadArtifact(runId: string, name: string, force = false): Promise<void> {
    const api = window.ultra?.workflow;
    if (!api) return;
    const key = `${runId}:${name}`;
    const current = this.artifacts[key];
    if (current === "loading" || (!force && current !== undefined && !("error" in current))) return;
    runInAction(() => {
      this.artifacts[key] = "loading";
    });
    try {
      const result = await api.readArtifact({ runId, name });
      runInAction(() => {
        this.artifacts[key] = result.ok ? result.artifact : { error: result.reason };
      });
    } catch (error) {
      runInAction(() => {
        this.artifacts[key] = { error: message(error) };
      });
    }
  }

  artifact(runId: string, name: string): WorkflowArtifactContentT | "loading" | { error: string } | undefined {
    return this.artifacts[`${runId}:${name}`];
  }
}

export const workflowStore = new WorkflowStore();
