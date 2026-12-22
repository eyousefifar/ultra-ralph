import { spawn, type ChildProcess } from "node:child_process";

export class HarnessTurnError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HarnessTurnError";
  }
}

export function publicDetail(text: string): string {
  return text
    .replace(/[A-Za-z0-9_+/=-]{24,}/g, "…")
    .replace(/\s+/g, " ")
    .trim()
    .slice(-240);
}

const liveGroups = new Set<number>();
let exitArmed = false;

function reapGroups(): void {
  for (const pid of liveGroups) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
  liveGroups.clear();
}

/** A detached child outlives a killed host unless this process reaps the group. */
function armExitHook(): void {
  if (exitArmed) return;
  exitArmed = true;
  process.once("exit", reapGroups);
}

export function trackProcessGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  liveGroups.add(pid);
  armExitHook();
}

export function forgetProcessGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  liveGroups.delete(pid);
}

/** Kill the child's process group. A leftover tool process must not keep the turn open. */
export function killGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }, 1_000);
  timer.unref();
}

export interface Spawned {
  child: ChildProcess;
  done: Promise<{ code: number | null; stdout: string; stderr: string }>;
}

/** Detached so the process group can be killed. Stdout is the protocol channel. */
export function spawnOwned(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Spawned {
  const child = spawn(command, args, {
    cwd,
    env,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    if (stdout.length < 1_000_000) stdout += chunk;
  });
  child.stderr?.on("data", (chunk: string) => {
    if (stderr.length < 16_000) stderr += chunk;
  });
  // A CLI that exits before reading stdin emits EPIPE as an 'error' event;
  // without a listener that would crash the engine process.
  child.stdin?.on("error", () => {
    /* the close handler is authoritative for the turn result */
  });
  trackProcessGroup(child.pid);
  let hardTimer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<{
    code: number | null;
    stdout: string;
    stderr: string;
  }>((resolve) => {
    let settled = false;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (hardTimer !== undefined) clearTimeout(hardTimer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ code, stdout, stderr });
    };
    const terminate = (): void => {
      killGroup(child);
      // Resolve only after the child closes; escalate to a bounded fallback so
      // a wedged/unrelated descendant holding stdio cannot hang the turn.
      if (hardTimer === undefined) {
        hardTimer = setTimeout(() => {
          forgetProcessGroup(child.pid);
          finish(null);
        }, 2_000);
        (hardTimer as unknown as { unref?: () => void }).unref?.();
      }
    };
    const onAbort = (): void => {
      terminate();
    };
    const timer = setTimeout(() => {
      terminate();
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    child.on("error", () => {
      forgetProcessGroup(child.pid);
      finish(null);
    });
    // 'close' fires after stdout/stderr are flushed; 'exit' can beat the last chunk.
    child.on("close", (code) => {
      forgetProcessGroup(child.pid);
      finish(code);
    });
  });
  return { child, done };
}
