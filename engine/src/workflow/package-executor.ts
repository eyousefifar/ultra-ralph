import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ToolStepT, WorkflowManifestT } from "@shared/contracts/workflow";
import { isSafeRelativePath } from "@shared/contracts/workflow";
import { forgetProcessGroup, trackProcessGroup } from "../harness/spawn";
import { hostChildEnv } from "./child-env";
import {
  StepExecutionError,
  WorkflowInterruptedError,
  type StepExecutionRequest,
  type StepExecutionResult,
  type StepExecutor,
} from "./executor";

const MAX_OUTPUT_BYTES = 1024 * 1024;

export type PackageStepExecutorOptions = {
  packageRoot: string;
  manifest: WorkflowManifestT;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  secrets?: readonly string[];
};

function inside(root: string, file: string): boolean {
  const base = path.resolve(root);
  const full = path.resolve(file);
  return full === base || full.startsWith(`${base}${path.sep}`);
}

function nodeRuntimeCommand(): string {
  const base = path.basename(process.execPath).toLowerCase();
  if (base === "bun" || base === "node" || base === "bun.exe" || base === "node.exe") return process.execPath;
  const configured = process.env.ULTRA_NODE_RUNTIME;
  if (configured && fs.existsSync(configured)) return configured;
  for (const name of ["bun", "node"]) {
    const found = Bun.which(name);
    if (found !== null) return found;
  }
  return process.execPath;
}

function toolCommand(
  step: ToolStepT,
  manifest: WorkflowManifestT,
  packageRoot: string,
): { command: string; args: string[] } | { error: string; code: "contract_error" | "permission_denied" } {
  if (step.tool !== undefined) {
    const tool = (manifest.tools ?? []).find((candidate) => candidate.id === step.tool);
    if (tool === undefined)
      return {
        error: `package tool ${step.tool} is not declared`,
        code: "contract_error",
      };
    if (!isSafeRelativePath(tool.path))
      return {
        error: `tool path ${tool.path} is unsafe`,
        code: "permission_denied",
      };
    const realRoot = fs.realpathSync(packageRoot);
    let realFile: string;
    try {
      realFile = fs.realpathSync(path.join(realRoot, ...tool.path.split("/")));
    } catch {
      return {
        error: `package tool ${tool.id} file is missing`,
        code: "contract_error",
      };
    }
    if (!inside(realRoot, realFile))
      return {
        error: `package tool ${tool.id} leaves the package`,
        code: "permission_denied",
      };
    const args = [realFile, ...(step.args ?? [])];
    if (tool.runtime === "node") return { command: nodeRuntimeCommand(), args };
    if (tool.runtime === "python") return { command: "python3", args };
    if (tool.runtime === "shell") return { command: "/bin/sh", args };
    return { command: realFile, args: step.args ?? [] };
  }
  const run = step.run;
  if (run === undefined)
    return {
      error: `tool step ${step.id} has neither tool nor run`,
      code: "contract_error",
    };
  const allowed = manifest.capabilities.exec ?? [];
  if (!allowed.includes(run)) {
    return {
      error: `exec of ${run} is not declared in capabilities.exec`,
      code: "permission_denied",
    };
  }
  return { command: run, args: step.args ?? [] };
}

/**
 * Executes declared package tool steps on the trusted host executor. The
 * marketplace/untrusted tier runs the same steps inside the VM sandbox.
 */
export class PackageStepExecutor implements StepExecutor {
  private readonly options: PackageStepExecutorOptions;

  constructor(options: PackageStepExecutorOptions) {
    this.options = options;
  }

  async execute(request: StepExecutionRequest): Promise<StepExecutionResult> {
    if (request.step.type !== "tool") {
      throw new StepExecutionError("PackageStepExecutor only handles tool steps", "tool_failed", false);
    }
    if (request.signal?.aborted) throw new WorkflowInterruptedError("the run was cancelled");
    const resolved = toolCommand(request.step, this.options.manifest, this.options.packageRoot);
    if ("error" in resolved) {
      throw new StepExecutionError(resolved.error, resolved.code, false);
    }
    const timeoutMs = this.options.timeoutMs ?? 120_000;
    const inputs: Record<string, string> = {};
    for (const input of request.inputs) {
      inputs[input.record.name] = path.join(
        path.dirname(path.dirname(path.dirname(request.workDir))),
        input.record.path,
      );
    }
    const env = hostChildEnv(process.env, this.options.secrets ?? [], {
      ...this.options.env,
      ULTRA_STEP_ID: request.step.id,
      ULTRA_ATTEMPT: String(request.attempt),
      ULTRA_INPUTS_JSON: JSON.stringify(inputs),
      // In Electron's utility process process.execPath is the Electron binary;
      // this env makes it behave as Node when spawning a node package tool.
      ELECTRON_RUN_AS_NODE: "1",
    });
    return await new Promise<StepExecutionResult>((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      const child = spawn(resolved.command, resolved.args, {
        cwd: request.workDir,
        env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      trackProcessGroup(child.pid);
      const cleanupTimer = (): void => {
        forgetProcessGroup(child.pid);
        clearTimeout(timer);
        request.signal?.removeEventListener("abort", onAbort);
      };
      const kill = (): void => {
        try {
          if (process.platform === "win32") child.kill("SIGKILL");
          else if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {
            /* already dead */
          }
        }
      };
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        cleanupTimer();
        reject(error);
      };
      const onAbort = (): void => {
        kill();
        fail(new WorkflowInterruptedError("the run was cancelled"));
      };
      const timer = setTimeout(() => {
        kill();
        fail(new StepExecutionError(`tool ${request.step.id} timed out after ${timeoutMs}ms`, "timeout"));
      }, timeoutMs);
      request.signal?.addEventListener("abort", onAbort, { once: true });
      if (request.signal?.aborted) onAbort();
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        if (Buffer.byteLength(stdout, "utf8") < MAX_OUTPUT_BYTES) stdout += chunk;
      });
      child.stderr?.on("data", (chunk: string) => {
        if (Buffer.byteLength(stderr, "utf8") < MAX_OUTPUT_BYTES) stderr += chunk;
      });
      child.on("error", (error) => {
        fail(new StepExecutionError(`tool ${request.step.id} could not start: ${error.message}`, "tool_failed"));
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        cleanupTimer();
        if (code !== 0) {
          reject(
            new StepExecutionError(
              `tool ${request.step.id} exited with code ${String(code)}${stderr.trim() === "" ? "" : `: ${stderr.trim().slice(0, 500)}`}`,
              "tool_failed",
            ),
          );
          return;
        }
        resolve({ stdout, stderr, exitCode: code ?? 0 });
      });
    });
  }
}
