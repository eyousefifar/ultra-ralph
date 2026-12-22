import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Value } from "@sinclair/typebox/value";
import { compilePackage } from "@shared/workflow/compiler";
import { gateValuesIssues } from "@shared/workflow/gate-values";
import type { WorkflowLockT } from "@shared/workflow/lockfile";
import type {
  WorkflowArtifactContentT,
  WorkflowArtifactResultT,
  WorkflowCatalogResponseT,
  WorkflowGateRequestT,
  WorkflowHostNoticeT,
  WorkflowHostRunRequestT,
  WorkflowLibraryItemT,
  WorkflowNoticeT,
  WorkflowResultT,
  WorkflowStartRequestT,
  WorkflowStartResultT,
  WorkflowTransportT,
} from "@shared/contracts/workflow-ipc";
import { WorkflowTransport } from "@shared/contracts/workflow-ipc";
import type { GateSubmissionT } from "@shared/contracts/workflow-run";
import type { UiHost } from "../ui-host/tool-server";
import { atomicWriteFile } from "../fs/atomic";
import { WorkflowLibrary, type RunMetaT } from "./library";
import { WorkflowHost } from "./host";
import { WorkflowJournal } from "./journal";

export interface WorkflowServiceOptions {
  /** App data dir; the library lives at `<dataDir>/workflows` and runs at `<dataDir>/workflow-runs`. */
  dataDir: string;
  bundledRoot: string;
  broadcast: (notice: WorkflowNoticeT) => void;
  defaultTransport?: () => WorkflowTransportT;
  /** Engine UI module, forwarded to the host for the `ui` harness tool. */
  ui?: { host(): UiHost | null };
  env?: Record<string, string | undefined>;
}

export type WorkflowInstallOutcome = { ok: true; item: WorkflowLibraryItemT } | { ok: false; reason: string };

type PendingRequest = {
  runId: string;
  meta: RunMetaT;
  kind: "start" | "gate";
};

const SETUP_CONSENT_REASON = "setup commands require explicit approval before the run";

/**
 * Engine-process owner of the workflow library, run directories, and the
 * in-process workflow host. The renderer never supplies a path.
 */
export class WorkflowService {
  private readonly options: WorkflowServiceOptions;
  private readonly library: WorkflowLibrary;
  private readonly host: WorkflowHost;
  private nextReqId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly busy = new Set<string>();
  private readonly active = new Map<string, number>();
  private readonly running = new Map<number, Promise<void>>();
  private readonly journal: WorkflowJournal | null;

  constructor(options: WorkflowServiceOptions) {
    this.options = options;
    this.library = new WorkflowLibrary({
      userDataDir: options.dataDir,
      bundledRoot: options.bundledRoot,
    });
    this.library.reconcileStaleRuns();
    this.host = new WorkflowHost({
      notify: (notice) => this.handleHostNotice(notice),
      ...(options.ui === undefined ? {} : { ui: options.ui }),
      ...(options.env === undefined ? {} : { env: options.env }),
    });
    try {
      this.journal = new WorkflowJournal(path.join(options.dataDir, "workflow-runs.sqlite"));
    } catch {
      // A corrupt/unwritable journal must not prevent runs; the filesystem
      // checkpoint under workflow-runs/ remains authoritative.
      this.journal = null;
    }
  }

  private safeJournal(write: (journal: WorkflowJournal) => void): void {
    if (this.journal === null) return;
    try {
      write(this.journal);
    } catch {
      /* journal is a best-effort recovery index */
    }
  }

  catalog(): WorkflowCatalogResponseT {
    const response = {
      entries: this.library.listCatalog(),
      installed: this.library.listItems(),
      runs: this.library.listRuns(),
    };
    return response;
  }

  /** Setup commands for the consent gate before a run. */
  setupSummary(id: string, version: string): { name: string; commands: string[] } | null {
    const installed = this.library.resolveInstalled(id, version);
    if (installed === null) return null;
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(installed.packageDir, "workflow.json"), "utf8")) as {
        name?: unknown;
        setup?: { steps?: Array<{ run?: unknown; args?: unknown }> };
      };
      const commands = (manifest.setup?.steps ?? [])
        .map((step) => {
          const args = Array.isArray(step.args)
            ? step.args.filter((arg): arg is string => typeof arg === "string")
            : [];
          return [typeof step.run === "string" ? step.run : "", ...args].filter((part) => part !== "").join(" ");
        })
        .filter((line) => line !== "");
      if (commands.length === 0) return null;
      return {
        name: typeof manifest.name === "string" ? manifest.name : id,
        commands,
      };
    } catch {
      return null;
    }
  }

  async installCatalog(id: string, version: string): Promise<WorkflowInstallOutcome> {
    return await this.library.installBundled(id, version);
  }

  async installLocalDirectory(dir: string): Promise<WorkflowInstallOutcome> {
    return await this.library.installLocalDirectory(dir);
  }

  async installSignedArchive(bytes: Uint8Array): Promise<WorkflowInstallOutcome> {
    return await this.library.installSignedArchive(bytes);
  }

  uninstall(id: string, version: string): { ok: true } | { ok: false; reason: string } {
    return this.library.uninstall(id, version);
  }

  private transportFor(requested: WorkflowTransportT | undefined): WorkflowTransportT {
    if (requested !== undefined && Value.Check(WorkflowTransport, requested)) return requested;
    return this.options.defaultTransport?.() ?? "live";
  }

  private newRunId(): string {
    return `run-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  }

  private launch(reqId: number, message: WorkflowHostRunRequestT): void {
    const task = this.host
      .run(message)
      .catch((error: unknown) => {
        if (!this.pending.has(reqId)) return;
        const text = error instanceof Error ? error.message : "workflow run failed";
        this.handleHostNotice({
          kind: "workflow-host-error",
          reqId,
          runId: message.runId,
          message: text.slice(0, 400) || "workflow run failed",
        });
      })
      .finally(() => {
        this.running.delete(reqId);
      });
    this.running.set(reqId, task);
  }

  start(request: WorkflowStartRequestT): WorkflowStartResultT {
    if (
      this.active.size > 0 ||
      this.library
        .listRuns(Number.MAX_SAFE_INTEGER)
        .some((run) => run.status === "running" || run.status === "queued" || run.status === "waiting")
    ) {
      return {
        ok: false,
        reason: "another workflow run is active; finish or stop it first",
      };
    }
    const installed = this.library.resolveInstalled(request.workflowId, request.version);
    if (installed === null) {
      return { ok: false, reason: "install this workflow before running it" };
    }
    const compiled = compilePackage(installed.packageDir);
    if (!compiled.ok) {
      return {
        ok: false,
        reason: compiled.issues
          .slice(0, 3)
          .map((issue) => `${issue.file}: ${issue.message}`)
          .join("; "),
      };
    }
    const lock = compiled.lock;
    let manifest: {
      steps?: Array<{ type?: unknown }>;
      setup?: { steps?: unknown[] };
    };
    try {
      manifest = JSON.parse(
        fs.readFileSync(path.join(installed.packageDir, "workflow.json"), "utf8"),
      ) as typeof manifest;
    } catch {
      return { ok: false, reason: "workflow manifest could not be read" };
    }
    if ((manifest.setup?.steps?.length ?? 0) > 0 && request.consentSetup !== true) {
      return { ok: false, reason: SETUP_CONSENT_REASON };
    }
    if (lock.irHash !== installed.record.irHash) {
      return {
        ok: false,
        reason: "installed package changed since install; reinstall it before running",
      };
    }
    const inputs = request.inputs;
    const unknown = Object.keys(inputs).filter((name) => !lock.ir.inputs.some((decl) => decl.name === name));
    if (unknown.length > 0) {
      return {
        ok: false,
        reason: `input ${unknown[0]} is not declared by this workflow`,
      };
    }
    const runId = this.newRunId();
    const runDir = this.library.runDir(runId);
    if (runDir === null) return { ok: false, reason: "could not allocate a run directory" };
    const transport = this.transportFor(request.transport);
    const needsSandbox =
      (manifest.steps ?? []).some((step) => step.type === "tool") ||
      (manifest.setup?.steps?.length ?? 0) > 0 ||
      Object.keys(lock.files).some((rel) => rel.startsWith("checks/"));
    // The renderer cannot request a weaker sandbox: the engine derives it from
    // the installed record's provenance. Local developer installs are explicit
    // trusted-local; signed-but-untrusted executable archives stay in the VM.
    const sandbox: "host" | "vm" =
      needsSandbox && installed.record.source !== "local" && !installed.record.verified ? "vm" : "host";
    const meta: RunMetaT = {
      version: 1,
      runId,
      workflowId: request.workflowId,
      workflowVersion: request.version,
      packageDir: installed.packageDir,
      transport,
      sandbox,
      createdAt: Date.now(),
    };
    const reqId = this.nextReqId;
    this.nextReqId += 1;
    try {
      this.library.writeRunMeta(meta);
    } catch {
      return { ok: false, reason: "could not create the run workspace" };
    }
    const message = {
      kind: "workflow-run" as const,
      reqId,
      runId,
      packageRoot: installed.packageDir,
      runDir,
      lock,
      inputs,
      transport,
      consentSetup: request.consentSetup === true,
      sandbox,
    };
    this.pending.set(reqId, { runId, meta, kind: "start" });
    this.busy.add(runId);
    this.active.set(runId, reqId);
    this.launch(reqId, message);
    return { ok: true, runId };
  }

  /** Resume/cancel must use the same intact installed package as the start. */
  private lockForRun(meta: RunMetaT): { lock: WorkflowLockT; packageDir: string } | null {
    const installed = this.library.resolveInstalled(meta.workflowId, meta.workflowVersion);
    if (installed === null) return null;
    if (path.resolve(installed.packageDir) !== path.resolve(meta.packageDir)) return null;
    const compiled = compilePackage(installed.packageDir);
    if (!compiled.ok) return null;
    return { lock: compiled.lock, packageDir: installed.packageDir };
  }

  gate(request: WorkflowGateRequestT): { ok: true } | { ok: false; reason: string } {
    if (JSON.stringify(request.values ?? {}).length > 200_000) {
      return { ok: false, reason: "gate values are too large" };
    }
    if (this.busy.has(request.runId)) return { ok: false, reason: "this run is already processing a request" };
    const view = this.library.readRunView(request.runId);
    if (view === null) return { ok: false, reason: "run was not found" };
    const pending = view.manifest.pendingGate;
    if (view.manifest.status !== "waiting" || pending === undefined) {
      return { ok: false, reason: "this run is not waiting for a decision" };
    }
    if (pending.stepId !== request.stepId) {
      return {
        ok: false,
        reason: "the submitted decision does not match the open gate",
      };
    }
    if (!pending.actions.some((action) => action.id === request.action)) {
      return {
        ok: false,
        reason: `action ${request.action} is not offered by this gate`,
      };
    }
    const fieldIssues = gateValuesIssues(pending.form ?? [], request.values ?? {});
    if (fieldIssues.length > 0) {
      return {
        ok: false,
        reason: `gate values are invalid: ${fieldIssues[0]}`,
      };
    }
    const meta = this.library.readRunMeta(request.runId);
    if (meta === null) return { ok: false, reason: "run metadata is missing" };
    const compiled = this.lockForRun(meta);
    if (compiled === null)
      return {
        ok: false,
        reason: "installed package changed or no longer compiles; reinstall it",
      };
    const gate: GateSubmissionT = {
      stepId: request.stepId,
      action: request.action,
      values: request.values,
      submittedBy: "operator",
      ...(request.notes === undefined ? {} : { notes: request.notes }),
    };
    const reqId = this.nextReqId;
    this.nextReqId += 1;
    const sink = this.library.runDir(request.runId);
    if (sink === null) return { ok: false, reason: "unsafe run id" };
    const message = {
      kind: "workflow-run" as const,
      reqId,
      runId: request.runId,
      packageRoot: meta.packageDir,
      runDir: sink,
      lock: compiled.lock,
      inputs: {},
      transport: meta.transport,
      sandbox: meta.sandbox,
      resume: true,
      gate,
    };
    this.pending.set(reqId, { runId: request.runId, meta, kind: "gate" });
    this.busy.add(request.runId);
    this.active.set(request.runId, reqId);
    this.launch(reqId, message);
    return { ok: true };
  }

  cancel(runId: string): { ok: true } | { ok: false; reason: string } {
    const activeReq = this.active.get(runId);
    if (activeReq !== undefined) {
      this.host.cancel(runId);
      return { ok: true };
    }
    if (this.busy.has(runId)) return { ok: false, reason: "this run is already processing a request" };
    const view = this.library.readRunView(runId);
    if (view?.manifest.status !== "waiting") return { ok: false, reason: "no active run with that id" };
    const meta = this.library.readRunMeta(runId);
    if (meta === null) return { ok: false, reason: "run metadata is missing" };
    const compiled = this.lockForRun(meta);
    if (compiled === null)
      return {
        ok: false,
        reason: "installed package changed or no longer compiles; reinstall it",
      };
    const sink = this.library.runDir(runId);
    if (sink === null) return { ok: false, reason: "unsafe run id" };
    const reqId = this.nextReqId;
    this.nextReqId += 1;
    const message = {
      kind: "workflow-run" as const,
      reqId,
      runId,
      packageRoot: compiled.packageDir,
      runDir: sink,
      lock: compiled.lock,
      inputs: {},
      transport: meta.transport,
      sandbox: meta.sandbox,
      resume: true,
      cancelWaiting: true,
    };
    this.pending.set(reqId, { runId, meta, kind: "gate" });
    this.busy.add(runId);
    this.active.set(runId, reqId);
    this.launch(reqId, message);
    return { ok: true };
  }

  get(runId: string): WorkflowResultT {
    const view = this.library.readRunView(runId);
    if (view === null) return { ok: false, reason: "run was not found" };
    return { ok: true, view };
  }

  exportArtifact(runId: string, name: string, destination: string): { ok: true } | { ok: false; reason: string } {
    if (destination === "" || destination.includes("\0")) {
      return { ok: false, reason: "artifact destination is invalid" };
    }
    const artifact = this.library.readArtifactBytes(runId, name);
    if (artifact === null)
      return {
        ok: false,
        reason: "artifact was not found or cannot be exported",
      };
    try {
      atomicWriteFile(destination, artifact.bytes);
      return { ok: true };
    } catch {
      return {
        ok: false,
        reason: "artifact could not be written to that location",
      };
    }
  }

  readArtifact(runId: string, name: string): WorkflowArtifactResultT {
    const artifact: WorkflowArtifactContentT | null = this.library.readArtifact(runId, name);
    if (artifact === null) return { ok: false, reason: "artifact was not found or is not readable" };
    return { ok: true, artifact };
  }

  handleHostNotice(message: WorkflowHostNoticeT): void {
    if (message.kind === "workflow-host-event") {
      const req = this.pending.get(message.reqId);
      if (req !== undefined && req.runId === message.runId) {
        this.safeJournal((journal) => journal.recordEvent(message.event));
        this.options.broadcast({
          kind: "workflow-event",
          runId: message.runId,
          event: message.event,
        });
      }
      return;
    }
    if (message.kind === "workflow-host-result") {
      const req = this.pending.get(message.reqId);
      if (req === undefined || req.runId !== message.runId || message.manifest.runId !== message.runId) {
        return;
      }
      this.pending.delete(message.reqId);
      this.finish(message.runId);
      this.safeJournal((journal) => journal.recordManifest(message.manifest));
      this.options.broadcast({
        kind: "workflow-settled",
        runId: message.runId,
        manifest: message.manifest,
      });
      return;
    }
    const req = this.pending.get(message.reqId);
    if (req !== undefined) {
      this.pending.delete(message.reqId);
      this.finish(req.runId);
      const manifest = this.library.markRunInterrupted(req.runId);
      if (manifest !== null) {
        this.safeJournal((journal) => journal.recordManifest(manifest));
        this.options.broadcast({
          kind: "workflow-settled",
          runId: req.runId,
          manifest,
        });
      }
      this.options.broadcast({
        kind: "workflow-error",
        runId: req.runId,
        message: message.message,
      });
    }
  }

  /** Host stopped with requests in flight. Fail them loudly. */
  hostExited(): void {
    for (const [reqId, req] of this.pending) {
      this.pending.delete(reqId);
      this.finish(req.runId);
      const manifest = this.library.markRunInterrupted(req.runId);
      if (manifest !== null) {
        this.safeJournal((journal) => journal.recordManifest(manifest));
        this.options.broadcast({
          kind: "workflow-settled",
          runId: req.runId,
          manifest,
        });
      }
      this.options.broadcast({
        kind: "workflow-error",
        runId: req.runId,
        message: "the run host stopped; the run was marked interrupted",
      });
    }
  }

  /** Cancel all active runs and wait for them to settle, bounded. */
  async stop(timeoutMs = 3_000): Promise<void> {
    this.host.cancelAll();
    const tasks = [...this.running.values()];
    if (tasks.length > 0) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        if (typeof timer === "object" && "unref" in timer) timer.unref();
      });
      await Promise.race([Promise.allSettled(tasks).then(() => undefined), timeout]);
      if (timer !== null) clearTimeout(timer);
    }
    if (this.pending.size > 0) this.hostExited();
    if (this.journal !== null) {
      try {
        this.journal.close();
      } catch {
        /* already closed */
      }
    }
  }

  activeRunCount(): number {
    return this.active.size;
  }

  private finish(runId: string): void {
    this.active.delete(runId);
    this.busy.delete(runId);
  }
}
