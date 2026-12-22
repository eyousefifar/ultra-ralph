import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { PlatformT, WorkflowManifestT } from "@shared/contracts/workflow";
import { forgetProcessGroup, trackProcessGroup } from "../harness/spawn";
import { hostChildEnv } from "./child-env";

const MAX_LOG_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 5 * 60_000;

export type SetupResult =
  | { ok: true; log: string; ran: string[] }
  | {
      ok: false;
      code: "permission_denied" | "setup_failed";
      message: string;
      log: string;
    };

export interface SetupOptions {
  packageRoot: string;
  runDir: string;
  /** Explicit operator approval. Without it no setup command runs. */
  consent: boolean;
  platform?: PlatformT;
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

function currentPlatform(): PlatformT {
  if (process.platform === "darwin" || process.platform === "win32") return process.platform;
  return "linux";
}

function clip(text: string, cap = MAX_LOG_BYTES): string {
  if (Buffer.byteLength(text, "utf8") <= cap) return text;
  return `${Buffer.from(text, "utf8").subarray(0, cap).toString("utf8")}\n… [truncated]`;
}

type RunResult = {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

function runCommand(
  command: string,
  args: string[],
  opts: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    signal?: AbortSignal;
    shell?: boolean;
  },
): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env,
      shell: opts.shell === true,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    trackProcessGroup(child.pid);
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      forgetProcessGroup(child.pid);
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", abort);
      resolve({ code, stdout: clip(stdout), stderr: clip(stderr), timedOut });
    };
    const kill = (): void => {
      try {
        if (process.platform === "win32" || child.pid === undefined) child.kill("SIGKILL");
        else process.kill(-child.pid, "SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          /* dead */
        }
      }
    };
    const abort = (): void => {
      kill();
      finish(null);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
      finish(null);
    }, opts.timeoutMs);
    opts.signal?.addEventListener("abort", abort, { once: true });
    if (opts.signal?.aborted) abort();
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (stdout.length < MAX_LOG_BYTES) stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < MAX_LOG_BYTES) stderr += chunk;
    });
    child.on("error", (error) => {
      stderr += error.message;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}

function shellArgs(command: string): [string, string[]] {
  if (process.platform === "win32") return ["cmd.exe", ["/d", "/s", "/c", command]];
  return ["/bin/sh", ["-c", command]];
}

/**
 * Run declared package setup commands once before a fresh run. Every step is
 * shown to the user and requires explicit consent. A failing optional step is
 * a warning; a failing required step stops the run before any model call.
 */
export async function runSetup(manifest: WorkflowManifestT, options: SetupOptions): Promise<SetupResult> {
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
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = hostChildEnv(process.env, manifest.capabilities.secrets ?? [], {
    ...options.env,
    ULTRA_PACKAGE_ROOT: options.packageRoot,
    ULTRA_RUN_DIR: options.runDir,
  });
  fs.mkdirSync(path.join(options.runDir, "setup"), { recursive: true });
  const log: string[] = [];
  const ran: string[] = [];

  for (const step of steps) {
    if (options.signal?.aborted) {
      return {
        ok: false,
        code: "setup_failed",
        message: "setup was cancelled",
        log: clip(log.join("\n")),
      };
    }
    if (step.check !== undefined) {
      const [checkCommand, checkArgs] = shellArgs(step.check);
      const check = await runCommand(checkCommand, checkArgs, {
        cwd: options.packageRoot,
        env,
        timeoutMs: 60_000,
        signal: options.signal,
        shell: process.platform === "win32",
      });
      if (check.code === 0) {
        log.push(`[skip] ${step.id}: ${step.title} (check already passes)`);
        continue;
      }
    }
    ran.push(step.id);
    log.push(`$ ${[step.run, ...(step.args ?? [])].join(" ")}`);
    const result = await runCommand(step.run, step.args ?? [], {
      cwd: options.packageRoot,
      env,
      timeoutMs,
      signal: options.signal,
      shell: step.run === "sh" || step.run === "bash" ? false : false,
    });
    if (result.stdout.trim() !== "") log.push(result.stdout.trimEnd());
    if (result.stderr.trim() !== "") log.push(result.stderr.trimEnd());
    if (result.timedOut) {
      if (step.optional === true) {
        log.push(`[warn] ${step.id} timed out (optional)`);
        continue;
      }
      return {
        ok: false,
        code: "setup_failed",
        message: `setup ${step.id} timed out`,
        log: clip(log.join("\n")),
      };
    }
    if (result.code !== 0) {
      if (step.optional === true) {
        log.push(`[warn] ${step.id} failed with code ${String(result.code)} (optional)`);
        continue;
      }
      return {
        ok: false,
        code: "setup_failed",
        message: `setup ${step.id} failed with code ${String(result.code)}`,
        log: clip(log.join("\n")),
      };
    }
    log.push(`[ok] ${step.id}`);
  }
  return { ok: true, log: clip(log.join("\n")), ran };
}
