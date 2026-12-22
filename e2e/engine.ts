import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type EngineRole = "run" | "memory";

export interface EngineInfo {
  role?: EngineRole;
  port: number;
  token: string;
  protocol?: number;
  pid?: number;
}

export interface EngineProcess {
  role: EngineRole;
  info: EngineInfo;
  stderr(): string;
  exited(): boolean;
  stop(): Promise<void>;
}

const READY_PREFIX = "ULTRA_ENGINE_READY ";
const MAX_LOG = 32_000;

function cleanEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

/** Resolve bun from the runner's PATH, not the per-launch test PATH override. */
function resolveBun(): string {
  const explicit = process.env.ULTRA_E2E_BUN;
  if (explicit !== undefined && explicit !== "") return explicit;
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter((dir) => dir !== "");
  for (const dir of dirs) {
    const candidate = path.join(dir, process.platform === "win32" ? "bun.exe" : "bun");
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return "bun";
}

const BUN = resolveBun();

function parseReady(line: string, role: EngineRole): EngineInfo | null {
  if (!line.startsWith(READY_PREFIX)) return null;
  try {
    const parsed = JSON.parse(line.slice(READY_PREFIX.length)) as Partial<EngineInfo>;
    if (typeof parsed.port !== "number" || typeof parsed.token !== "string" || parsed.token === "") return null;
    return {
      role,
      port: parsed.port,
      token: parsed.token,
      ...(typeof parsed.protocol === "number" ? { protocol: parsed.protocol } : {}),
      ...(typeof parsed.pid === "number" ? { pid: parsed.pid } : {}),
    };
  } catch {
    return null;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitExit(child: ChildProcessWithoutNullStreams, ms: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.removeListener("exit", onExit);
      resolve(ok);
    };
    const onExit = (): void => finish(true);
    const timer = setTimeout(() => finish(false), ms);
    child.once("exit", onExit);
  });
}

export async function startEngine(options: {
  role: EngineRole;
  dataDir: string;
  env: Record<string, string | undefined>;
  timeoutMs?: number;
  cwd?: string;
}): Promise<EngineProcess> {
  const { role, dataDir } = options;
  const env = cleanEnv(options.env);
  const root = path.resolve(process.cwd());
  const cwd = options.cwd ?? root;
  const binary = env.ULTRA_E2E_ENGINE_BIN;
  const command = binary && binary !== "" ? binary : BUN;
  const args =
    binary && binary !== ""
      ? ["--role", role, "--data-dir", dataDir]
      : ["run", path.join(root, "engine", "src", "main.ts"), "--role", role, "--data-dir", dataDir];
  const child = spawn(command, args, {
    env,
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderrText = "";
  const appendStderr = (chunk: Buffer | string): void => {
    stderrText += String(chunk);
    if (stderrText.length > MAX_LOG) stderrText = stderrText.slice(-MAX_LOG);
  };
  child.stderr.on("data", appendStderr);
  child.stderr.setEncoding?.("utf8");

  const info = await new Promise<EngineInfo>((resolve, reject) => {
    let stdoutBuf = "";
    let settled = false;
    const timeoutMs = options.timeoutMs ?? 15_000;
    const finish = (error: Error | null, value?: EngineInfo): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener("exit", onExit);
      child.removeListener("error", onError);
      if (error) reject(error);
      else resolve(value!);
    };
    const timer = setTimeout(() => {
      finish(
        new Error(
          `engine ${role}: timed out waiting for ULTRA_ENGINE_READY after ${timeoutMs}ms\nstderr:\n${stderrText.slice(-4000)}`,
        ),
      );
    }, timeoutMs);
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      finish(
        new Error(
          `engine ${role}: exited before ready (code=${String(code)}, signal=${String(signal)})\nstderr:\n${stderrText.slice(-4000)}`,
        ),
      );
    };
    const onError = (error: Error): void => {
      finish(new Error(`engine ${role}: spawn failed: ${error.message}\nstderr:\n${stderrText.slice(-4000)}`));
    };
    child.once("exit", onExit);
    child.once("error", onError);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutBuf += chunk;
      let newline = stdoutBuf.indexOf("\n");
      while (newline >= 0) {
        const line = stdoutBuf.slice(0, newline).replace(/\r$/, "");
        stdoutBuf = stdoutBuf.slice(newline + 1);
        const parsed = parseReady(line, role);
        if (parsed !== null) {
          finish(null, parsed);
          return;
        }
        newline = stdoutBuf.indexOf("\n");
      }
    });
    // Drain stdout after the handshake so the engine can never block on a pipe.
    child.stdout.resume();
  });

  let stopped = false;
  return {
    role,
    info,
    stderr: () => stderrText,
    exited: () => child.exitCode !== null || child.signalCode !== null,
    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        await fetch(`http://127.0.0.1:${info.port}/v1/shutdown`, {
          method: "POST",
          headers: { authorization: `Bearer ${info.token}` },
          signal: AbortSignal.timeout(1_000),
        }).catch(() => undefined);
      } catch {
        /* ignore */
      }
      if (await waitExit(child, 1_500)) return;
      try {
        child.kill("SIGTERM");
      } catch {
        /* already gone */
      }
      if (await waitExit(child, 1_000)) return;
      try {
        child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      await waitExit(child, 500);
    },
  };
}

/** Spawn both engine roles for one browser app launch. */
export async function startEngines(options: {
  dataDir: string;
  env: Record<string, string | undefined>;
  timeoutMs?: number;
}): Promise<{ run: EngineProcess; memory: EngineProcess }> {
  const common = {
    dataDir: options.dataDir,
    env: options.env,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  };
  const results = await Promise.allSettled([
    startEngine({ role: "run", ...common }),
    startEngine({ role: "memory", ...common }),
  ]);
  const [runResult, memoryResult] = results;
  if (runResult.status === "rejected" || memoryResult.status === "rejected") {
    await Promise.all(
      results.map((result) => (result.status === "fulfilled" ? result.value.stop().catch(() => {}) : undefined)),
    );
    const reason =
      runResult.status === "rejected"
        ? runResult.reason
        : memoryResult.status === "rejected"
          ? memoryResult.reason
          : null;
    throw reason instanceof Error ? reason : new Error(String(reason));
  }
  return { run: runResult.value, memory: memoryResult.value };
}

export async function stopEngines(engines: { run: EngineProcess; memory: EngineProcess } | null): Promise<void> {
  if (engines === null) return;
  await Promise.all([engines.run.stop().catch(() => {}), engines.memory.stop().catch(() => {})]);
}

export { delay };
