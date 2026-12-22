import fs from "node:fs";
import path from "node:path";
import type { PlatformT, WorkflowManifestT } from "@shared/contracts/workflow";
import { isSafeRelativePath } from "@shared/contracts/workflow";
import { QemuSandbox, shellQuote, type VmSandboxOptions } from "./vm/qemu-sandbox";
import {
  StepExecutionError,
  WorkflowInterruptedError,
  type StepExecutionRequest,
  type StepExecutionResult,
  type StepExecutor,
} from "./executor";
import { atomicWriteFile, defaultOutputPath, resolveInside } from "./artifact-store";

const DEFAULT_VM_TOOL_TIMEOUT_MS = 120_000;
const MAX_VM_SETUP_FILES_BYTES = 3 * 1024 * 1024;
const MAX_VM_OUTPUT_BYTES = 1024 * 1024;

export type VmStepExecutorOptions = {
  packageRoot: string;
  manifest: WorkflowManifestT;
  sandbox?: QemuSandbox;
  sandboxOptions?: VmSandboxOptions;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
};

function vmFailure(message: string): StepExecutionError {
  return new StepExecutionError(message.slice(0, 1_000), "vm_unavailable", false);
}

function readInside(root: string, rel: string): Buffer | null {
  if (!isSafeRelativePath(rel)) return null;
  try {
    const realRoot = fs.realpathSync(root);
    const full = fs.realpathSync(path.join(realRoot, ...rel.split("/")));
    if (!full.startsWith(`${realRoot}${path.sep}`)) return null;
    const stat = fs.lstatSync(full);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return null;
    return fs.readFileSync(full);
  } catch {
    return null;
  }
}

function collectSetupFiles(packageRoot: string): Record<string, string | Uint8Array> {
  const files: Record<string, string | Uint8Array> = {};
  let total = 0;
  const walk = (dir: string, prefix: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (total >= MAX_VM_SETUP_FILES_BYTES) return;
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
      if (total + stat.size > MAX_VM_SETUP_FILES_BYTES) continue;
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(abs);
      } catch {
        continue;
      }
      files[rel] = bytes.includes(0) ? new Uint8Array(bytes) : bytes.toString("utf8");
      total += stat.size;
    }
  };
  for (const dir of ["setup", "tools", "checks"]) {
    const base = path.join(packageRoot, dir);
    try {
      if (fs.statSync(base).isDirectory()) walk(base, dir);
    } catch {
      /* optional */
    }
  }
  return files;
}

function shellLineOf(command: string, args: readonly string[]): string {
  return [command, ...args].map(shellQuote).join(" ");
}

/**
 * Runs declared package tool steps inside the headless QEMU sandbox. The
 * sandbox guest currently provides busybox (+ no Node/Python); shell and
 * static binary package tools are supported, and unsupported runtimes fail
 * loudly as vm_unavailable. One sandbox is reused for a run and closed after.
 */
export class VmStepExecutor implements StepExecutor {
  readonly sandbox: QemuSandbox;
  private readonly options: VmStepExecutorOptions;
  private started = false;
  private owned = false;

  constructor(options: VmStepExecutorOptions) {
    this.options = options;
    if (options.sandbox !== undefined) {
      this.sandbox = options.sandbox;
    } else {
      this.owned = true;
      this.sandbox = new QemuSandbox({
        // Serial frames carry base64 output files; use the sandbox hard cap.
        maxOutputBytes: 4 * 1024 * 1024,
        ...options.sandboxOptions,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    }
  }

  async start(): Promise<void> {
    if (this.started && this.sandbox.status().state === "running") return;
    this.started = false;
    const begun = await this.sandbox.start();
    if ("unavailable" in begun && begun.unavailable === true) {
      throw vmFailure(`Linux VM sandbox is unavailable: ${begun.reason}`);
    }
    this.started = true;
  }

  async close(): Promise<void> {
    if (!this.owned) return;
    await this.sandbox.close();
    this.started = false;
  }

  async execute(request: StepExecutionRequest): Promise<StepExecutionResult> {
    if (request.step.type !== "tool") {
      throw new StepExecutionError("VmStepExecutor only handles tool steps", "tool_failed", false);
    }
    if (request.signal?.aborted) throw new WorkflowInterruptedError("the run was cancelled");
    await this.start();
    const step = request.step;
    const files: Record<string, string | Uint8Array> = {};
    let commandLine: string;

    if (step.tool !== undefined) {
      const tool = (this.options.manifest.tools ?? []).find((candidate) => candidate.id === step.tool);
      if (tool === undefined)
        throw new StepExecutionError(`package tool ${step.tool} is not declared`, "contract_error", false);
      if (tool.runtime === "node" || tool.runtime === "python") {
        throw vmFailure(
          `the VM sandbox guest has no ${tool.runtime} runtime; package tool ${tool.id} cannot run in this image`,
        );
      }
      const script = readInside(this.options.packageRoot, tool.path);
      if (script === null)
        throw new StepExecutionError(`package tool ${tool.id} file is missing or unsafe`, "contract_error", false);
      files[tool.path] = new Uint8Array(script);
      if (tool.runtime === "shell") {
        commandLine = shellLineOf("sh", [tool.path, ...(step.args ?? [])]);
      } else {
        commandLine = `chmod +x ${shellQuote(tool.path)} && ${shellLineOf(`./${tool.path}`, step.args ?? [])}`;
      }
    } else if (step.run !== undefined) {
      const allowed = this.options.manifest.capabilities.exec ?? [];
      const base = path.basename(step.run);
      if (!allowed.includes(step.run) && !allowed.includes(base)) {
        throw new StepExecutionError(
          `exec of ${step.run} is not declared in capabilities.exec`,
          "permission_denied",
          false,
        );
      }
      commandLine = shellLineOf(step.run, step.args ?? []);
    } else {
      throw new StepExecutionError(`tool step ${step.id} has neither tool nor run`, "contract_error", false);
    }

    const guestInputs: Record<string, string> = {};
    for (const input of request.inputs) {
      const guestPath = `inputs/${input.record.name}`;
      files[guestPath] = new Uint8Array(input.bytes);
      guestInputs[input.record.name] = guestPath;
    }

    const outputs: Array<{ rel: string; declName: string }> = [];
    for (const decl of step.outputs ?? []) {
      const rel = decl.path ?? defaultOutputPath(step.id, decl.name);
      if (resolveInside(request.workDir, rel) === null) {
        throw new StepExecutionError(
          `declared output path ${rel} leaves the attempt workspace`,
          "permission_denied",
          false,
        );
      }
      outputs.push({ rel, declName: decl.name });
    }

    const wrapper = [
      `(${commandLine}) > .ultra-out 2> .ultra-err`,
      "__ultra_code=$?",
      "printf 'ULTRA_META\\n'",
      "printf 'ULTRA_EXIT %s\\n' \"$__ultra_code\"",
      "if [ -s .ultra-out ]; then printf 'ULTRA_STDOUT '; base64 -w 0 .ultra-out; printf '\\n'; fi",
      "if [ -s .ultra-err ]; then printf 'ULTRA_STDERR '; base64 -w 0 .ultra-err; printf '\\n'; fi",
      ...outputs.map((output) => {
        const relB64 = Buffer.from(output.rel, "utf8").toString("base64");
        return `if [ -f ${shellQuote(output.rel)} ]; then printf 'ULTRA_FILE ${relB64} '; base64 -w 0 ${shellQuote(output.rel)}; printf '\\n'; fi`;
      }),
    ].join("\n");

    const timeoutMs = this.options.timeoutMs ?? DEFAULT_VM_TOOL_TIMEOUT_MS;
    const result = await this.sandbox.exec({
      command: wrapper,
      cwd: "",
      files,
      env: {
        ULTRA_STEP_ID: step.id,
        ULTRA_ATTEMPT: String(request.attempt),
        ULTRA_INPUTS_JSON: JSON.stringify(guestInputs),
      },
      timeoutMs,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
    if (!result.ok) {
      if (result.code === "cancelled") throw new WorkflowInterruptedError("the run was cancelled");
      if (result.code === "timeout")
        throw new StepExecutionError(`VM tool ${step.id} timed out after ${timeoutMs}ms`, "timeout");
      if (result.code === "vm_unavailable") throw vmFailure(result.message);
      throw new StepExecutionError(`VM tool ${step.id} failed: ${result.message}`, "tool_failed");
    }

    const lines = result.stdout.split("\n");
    const marker = lines.findIndex((line) => line === "ULTRA_META");
    if (marker === -1) {
      throw new StepExecutionError(`VM tool ${step.id} returned no result frame`, "tool_failed");
    }
    let exitCode = 1;
    let stdout = "";
    let stderr = "";
    const produced: Record<string, Buffer> = {};
    for (const line of lines.slice(marker + 1)) {
      if (line === "") continue;
      const firstSpace = line.indexOf(" ");
      const tag = firstSpace === -1 ? line : line.slice(0, firstSpace);
      const rest = firstSpace === -1 ? "" : line.slice(firstSpace + 1);
      if (tag === "ULTRA_EXIT") {
        const parsed = Number(rest);
        if (Number.isInteger(parsed)) exitCode = parsed;
      } else if (tag === "ULTRA_STDOUT" || tag === "ULTRA_STDERR") {
        let decoded: string;
        try {
          decoded = Buffer.from(rest, "base64").toString("utf8");
        } catch {
          decoded = "";
        }
        if (tag === "ULTRA_STDOUT") stdout = decoded;
        else stderr = decoded;
      } else if (tag === "ULTRA_FILE") {
        const split = rest.indexOf(" ");
        if (split === -1) continue;
        let rel: string;
        try {
          rel = Buffer.from(rest.slice(0, split), "base64").toString("utf8");
        } catch {
          continue;
        }
        if (!outputs.some((output) => output.rel === rel)) continue;
        const bytes = Buffer.from(rest.slice(split + 1), "base64");
        if (bytes.byteLength > MAX_VM_OUTPUT_BYTES) {
          throw new StepExecutionError(`VM output ${rel} exceeds the ${MAX_VM_OUTPUT_BYTES} byte cap`, "tool_failed");
        }
        produced[rel] = bytes;
      }
    }
    if (exitCode !== 0) {
      const tail = stderr.trim().slice(-500);
      throw new StepExecutionError(
        `VM tool ${step.id} exited with code ${exitCode}${tail === "" ? "" : `: ${tail}`}`,
        "tool_failed",
      );
    }
    for (const output of outputs) {
      const bytes = produced[output.rel];
      if (bytes === undefined) continue;
      const full = resolveInside(request.workDir, output.rel);
      if (full === null)
        throw new StepExecutionError(`declared output path ${output.rel} is unsafe`, "permission_denied", false);
      atomicWriteFile(full, bytes);
    }
    return { stdout, stderr, exitCode: 0 };
  }
}

export type VmSetupOptions = {
  packageRoot: string;
  runDir: string;
  consent: boolean;
  sandbox: QemuSandbox;
  platform?: PlatformT;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type VmSetupResult =
  | { ok: true; log: string; ran: string[] }
  | {
      ok: false;
      code: "permission_denied" | "setup_failed" | "vm_unavailable";
      message: string;
      log: string;
    };

function currentPlatform(): PlatformT {
  if (process.platform === "darwin" || process.platform === "win32") return process.platform;
  return "linux";
}

/** Run declared setup commands inside the VM. Every step requires consent. */
export async function runVmSetup(manifest: WorkflowManifestT, options: VmSetupOptions): Promise<VmSetupResult> {
  const platform = options.platform ?? currentPlatform();
  const steps = (manifest.setup?.steps ?? []).filter(
    (step) => step.platforms === undefined || step.platforms.includes(platform),
  );
  if (steps.length === 0) return { ok: true, log: "", ran: [] };
  if (!options.consent) {
    return {
      ok: false,
      code: "permission_denied",
      message: "setup commands were not approved by the operator",
      log: "",
    };
  }
  const files = collectSetupFiles(options.packageRoot);
  const timeoutMs = options.timeoutMs ?? DEFAULT_VM_TOOL_TIMEOUT_MS;
  const log: string[] = [];
  const ran: string[] = [];
  for (const step of steps) {
    if (options.signal?.aborted) {
      return {
        ok: false,
        code: "setup_failed",
        message: "setup was cancelled",
        log: log.join("\n"),
      };
    }
    if (step.check !== undefined) {
      const checked = await options.sandbox.exec({
        command: step.check,
        files,
        timeoutMs: 60_000,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      if (checked.ok && checked.exitCode === 0) {
        log.push(`[skip] ${step.id}: ${step.title} (check already passes)`);
        continue;
      }
      if (!checked.ok && (checked.code === "cancelled" || checked.code === "vm_unavailable")) {
        return {
          ok: false,
          code: checked.code === "cancelled" ? "setup_failed" : "vm_unavailable",
          message: checked.message,
          log: log.join("\n"),
        };
      }
    }
    ran.push(step.id);
    const line = shellLineOf(step.run, step.args ?? []);
    log.push(`$ ${line}`);
    const result = await options.sandbox.exec({
      command: line,
      files,
      timeoutMs,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!result.ok) {
      if (step.optional === true) {
        log.push(`[warn] ${step.id} failed: ${result.message}`);
        continue;
      }
      if (result.code === "cancelled") {
        return {
          ok: false,
          code: "setup_failed",
          message: "setup was cancelled",
          log: log.join("\n"),
        };
      }
      if (result.code === "vm_unavailable") {
        return {
          ok: false,
          code: "vm_unavailable",
          message: result.message,
          log: log.join("\n"),
        };
      }
      return {
        ok: false,
        code: "setup_failed",
        message: `setup ${step.id} failed: ${result.message}`,
        log: log.join("\n"),
      };
    }
    if (result.stdout.trim() !== "") log.push(result.stdout.trimEnd());
    if (result.stderr.trim() !== "") log.push(result.stderr.trimEnd());
    if (result.exitCode !== 0) {
      if (step.optional === true) {
        log.push(`[warn] ${step.id} failed with code ${result.exitCode} (optional)`);
        continue;
      }
      return {
        ok: false,
        code: "setup_failed",
        message: `setup ${step.id} failed with code ${result.exitCode}`,
        log: log.join("\n"),
      };
    }
    log.push(`[ok] ${step.id}`);
  }
  return { ok: true, log: log.join("\n").slice(-MAX_VM_OUTPUT_BYTES), ran };
}
