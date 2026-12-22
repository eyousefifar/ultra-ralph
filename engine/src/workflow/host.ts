import fs from "node:fs";
import path from "node:path";
import { Value } from "@sinclair/typebox/value";
import type { UiHost } from "../ui-host/tool-server";
import {
  WorkflowHostRunRequest,
  type WorkflowHostRunRequestT,
  WorkflowHostNotice,
  type WorkflowHostNoticeT,
} from "@shared/contracts/workflow-ipc";
import { WorkflowManifest, type WorkflowManifestT } from "@shared/contracts/workflow";
import { lockIssues, WorkflowLock, type WorkflowLockT } from "@shared/workflow/lockfile";
import { WorkflowRuntime } from "./runtime";
import { StepExecutionError } from "./executor";
import { createCheckRunner, type CheckFiles } from "./checks";
import { FakeStepExecutor, type StepExecutor } from "./executor";
import { HarnessStepExecutor } from "./harness-executor";
import { PackageStepExecutor } from "./package-executor";
import { runSetup } from "./setup-runner";
import { VmStepExecutor, runVmSetup } from "./vm-executor";
import { hostChildEnv } from "./child-env";
import type { RunErrorCodeT } from "@shared/contracts/workflow-run";
import { createStepRecords } from "./scheduler";
import { resolvedRun } from "./runtime-support";
import { writeJsonAtomic } from "./artifact-store";

type ActiveRun = { controller: AbortController };

const MAX_PACKAGE_FILES = 500;
const MAX_PACKAGE_BYTES = 25 * 1024 * 1024;

function readPackageFiles(root: string): CheckFiles {
  const out: Record<string, string | Uint8Array> = {};
  let files = 0;
  let bytes = 0;
  const walk = (dir: string, prefix: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".ultra") continue;
      if (files >= MAX_PACKAGE_FILES || bytes >= MAX_PACKAGE_BYTES) return;
      const abs = path.join(dir, entry.name);
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(abs);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        walk(abs, rel);
        continue;
      }
      if (!stat.isFile()) continue;
      files += 1;
      bytes += Math.min(stat.size, MAX_PACKAGE_BYTES);
      try {
        const buf = fs.readFileSync(abs);
        if (buf.includes(0)) out[rel] = new Uint8Array(buf);
        else out[rel] = buf.toString("utf8");
      } catch {
        /* unreadable file is simply absent from checks */
      }
    }
  };
  walk(root, "");
  return out;
}

function readManifest(root: string): WorkflowManifestT | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(path.join(root, "workflow.json"), "utf8"));
    return Value.Check(WorkflowManifest, parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export type WorkflowHostOptions = {
  notify: (notice: WorkflowHostNoticeT) => void;
  /** Optional engine UI module; the `ui` harness tool attaches only when a host exists. */
  ui?: { host(): UiHost | null };
  env?: Record<string, string | undefined>;
};

export class WorkflowHost {
  private readonly active = new Map<string, ActiveRun>();
  private readonly options: WorkflowHostOptions;

  constructor(options: WorkflowHostOptions) {
    this.options = options;
  }

  private post(notice: WorkflowHostNoticeT): void {
    if (Value.Check(WorkflowHostNotice, notice)) {
      this.options.notify(notice);
      return;
    }
    const raw = notice as unknown as {
      kind?: unknown;
      reqId?: unknown;
      runId?: unknown;
    };
    if (raw.kind === "workflow-host-result" && typeof raw.reqId === "number" && typeof raw.runId === "string") {
      const fallback = {
        kind: "workflow-host-error" as const,
        reqId: raw.reqId,
        runId: raw.runId,
        message: "run result was not conformant",
      };
      if (Value.Check(WorkflowHostNotice, fallback)) this.options.notify(fallback);
    }
  }

  private fail(reqId: number, runId: string, message: string): void {
    this.post({
      kind: "workflow-host-error",
      reqId,
      runId,
      message: message.slice(0, 400),
    });
  }

  /** Handle a host control notice (cancel, or a validated run request). */
  handleNotice(message: unknown): boolean {
    if (message !== null && typeof message === "object" && (message as { kind?: unknown }).kind === "workflow-cancel") {
      const runId = (message as { runId?: unknown }).runId;
      if (typeof runId === "string") this.active.get(runId)?.controller.abort();
      return true;
    }
    if (!Value.Check(WorkflowHostRunRequest, message)) return false;
    const req = message as unknown as WorkflowHostRunRequestT;
    void this.run(req);
    return true;
  }

  /** Run one workflow request. Notifies event/result/error notices as it goes. */
  async run(req: WorkflowHostRunRequestT): Promise<void> {
    if (this.active.has(req.runId)) {
      this.fail(req.reqId, req.runId, "a workflow request is already active for this run");
      return;
    }
    const lock = req.lock as unknown;
    if (!Value.Check(WorkflowLock, lock)) {
      this.fail(req.reqId, req.runId, "workflow lock is invalid");
      return;
    }
    const issues = lockIssues(lock);
    if (issues.length > 0) {
      this.fail(req.reqId, req.runId, `workflow lock is invalid: ${issues[0]?.field}: ${issues[0]?.message}`);
      return;
    }
    const manifest = readManifest(req.packageRoot);
    if (manifest === null) {
      this.fail(req.reqId, req.runId, "workflow.json is missing or invalid");
      return;
    }
    const controller = new AbortController();
    if (req.cancelWaiting === true) controller.abort();
    this.active.set(req.runId, { controller });
    const sandboxMode = req.sandbox === "vm" ? "vm" : "host";
    let vmExecutor: VmStepExecutor | null = null;
    try {
      if (sandboxMode === "vm" && !controller.signal.aborted) {
        vmExecutor = new VmStepExecutor({
          packageRoot: req.packageRoot,
          manifest,
          signal: controller.signal,
        });
        try {
          await vmExecutor.start();
        } catch (error) {
          const code: RunErrorCodeT =
            error instanceof StepExecutionError && error.code === "vm_unavailable" ? "vm_unavailable" : "tool_failed";
          const message = error instanceof Error ? error.message : "VM sandbox failed to start";
          this.writeFailedRun(req.runDir, req.reqId, req.runId, lock as WorkflowLockT, code, message);
          return;
        }
      }
      if (!controller.signal.aborted && req.resume !== true && (manifest.setup?.steps.length ?? 0) > 0) {
        const setup =
          vmExecutor !== null
            ? await runVmSetup(manifest, {
                packageRoot: req.packageRoot,
                runDir: req.runDir,
                consent: req.consentSetup === true,
                sandbox: vmExecutor.sandbox,
                signal: controller.signal,
              })
            : await runSetup(manifest, {
                packageRoot: req.packageRoot,
                runDir: req.runDir,
                consent: req.consentSetup === true,
                signal: controller.signal,
              });
        if (setup.log !== "") {
          fs.mkdirSync(req.runDir, { recursive: true });
          fs.writeFileSync(path.join(req.runDir, "setup.log"), setup.log, "utf8");
        }
        if (!setup.ok) {
          this.writeFailedRun(req.runDir, req.reqId, req.runId, lock as WorkflowLockT, setup.code, setup.message);
          return;
        }
      }
      const files = readPackageFiles(req.packageRoot);
      const checks = createCheckRunner({
        files,
        env: hostChildEnv(this.options.env ?? process.env, manifest.capabilities.secrets ?? []),
        allowedExec: manifest.capabilities.exec ?? [],
        allowCommands: sandboxMode !== "vm",
      });
      const fake = new FakeStepExecutor();
      const harness = new HarnessStepExecutor({
        packageRoot: req.packageRoot,
        ...(this.options.ui === undefined ? {} : { uiModule: this.options.ui }),
      });
      const pkg = new PackageStepExecutor({
        packageRoot: req.packageRoot,
        manifest,
        secrets: manifest.capabilities.secrets ?? [],
      });
      const executor: StepExecutor = {
        async execute(stepRequest) {
          if (stepRequest.step.type === "tool") {
            return vmExecutor !== null ? vmExecutor.execute(stepRequest) : pkg.execute(stepRequest);
          }
          if (stepRequest.step.type === "agent") {
            return req.transport === "fake" ? fake.execute(stepRequest) : harness.execute(stepRequest);
          }
          throw new Error(`step ${stepRequest.step.id} is not an executable step`);
        },
      };
      const runtime = new WorkflowRuntime({
        lock: lock as WorkflowLockT,
        runDir: req.runDir,
        executor,
        checks,
        inputs: req.inputs,
        runId: req.runId,
        resume: req.resume === true,
        ...(req.gate === undefined ? {} : { gate: req.gate }),
        signal: controller.signal,
        readFile: (rel) => {
          const value = files[rel];
          return typeof value === "string" ? value : null;
        },
        onEvent: (event) => {
          this.post({
            kind: "workflow-host-event",
            reqId: req.reqId,
            runId: req.runId,
            event,
          });
        },
      });
      const result = await runtime.run();
      this.post({
        kind: "workflow-host-result",
        reqId: req.reqId,
        runId: req.runId,
        status: result.status,
        manifest: result.manifest,
        ...(result.error === undefined
          ? {}
          : {
              error: { code: result.error.code, message: result.error.message },
            }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "workflow run failed";
      const code: RunErrorCodeT = error instanceof StepExecutionError ? error.code : "harness_error";
      if (error instanceof StepExecutionError)
        this.writeFailedRun(req.runDir, req.reqId, req.runId, lock as WorkflowLockT, code, message);
      else this.fail(req.reqId, req.runId, message);
    } finally {
      await vmExecutor?.close().catch(() => undefined);
      this.active.delete(req.runId);
    }
  }

  private writeFailedRun(
    runDir: string,
    reqId: number,
    runId: string,
    lock: WorkflowLockT,
    code: RunErrorCodeT,
    message: string,
  ): void {
    const at = Date.now();
    const error = { code, message: message.slice(0, 1_000) };
    const manifest = {
      runId,
      workflow: {
        id: lock.workflow.id,
        version: lock.workflow.version,
        irHash: lock.irHash,
      },
      status: "failed" as const,
      inputs: {},
      resolved: resolvedRun(),
      steps: createStepRecords(lock.ir.steps),
      outputs: [],
      budgets: { startedAt: at },
      cost: { usd: 0, tokens: 0, calls: 0 },
      createdAt: at,
      finishedAt: at,
      error,
    };
    fs.mkdirSync(runDir, { recursive: true });
    writeJsonAtomic(path.join(runDir, "run.json"), manifest);
    this.post({
      kind: "workflow-host-result",
      reqId,
      runId,
      status: "failed",
      manifest,
      error,
    });
  }

  cancel(runId: string): boolean {
    const active = this.active.get(runId);
    if (active === undefined) return false;
    active.controller.abort();
    return true;
  }

  cancelAll(): void {
    for (const run of this.active.values()) run.controller.abort();
  }

  activeCount(): number {
    return this.active.size;
  }

  isActive(runId: string): boolean {
    return this.active.has(runId);
  }
}
