import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { forgetProcessGroup, trackProcessGroup } from "../harness/spawn";

/** Shorter than the memory IPC wait so a stuck CLI returns a reason. */
export const CLI_TURN_MS = 140_000;

export type Env = Record<string, string | undefined>;

export class HarnessTurnError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HarnessTurnError";
  }
}

const BIN: Record<string, string> = { zcode: "droid", grok: "grok" };
const FALLBACK_BIN: Record<string, readonly string[]> = { zcode: ["zcode"] };

type AgentRoute =
  | { kind: "pty"; command: string; args: string[] }
  | { kind: "harness"; agent: string; command: string }
  | { kind: "missing" };

function which(bin: string, env: Env): string | null {
  const pathEnv = env.PATH ?? "";
  for (const dir of pathEnv.split(":")) {
    if (dir === "") continue;
    const full = `${dir}/${bin}`;
    try {
      fs.accessSync(full, fs.constants.X_OK);
      return full;
    } catch {
      /* next directory */
    }
  }
  return null;
}

const argsOf = (raw: string | undefined): string[] => (raw ?? "").split(" ").filter(Boolean);

/** Headless turn routing, matching the run host's memory/chat rules. */
function resolveAgentRoute(env: Env, agent: string): AgentRoute {
  const specific = env[`ULTRA_LIVE_CLI_${agent.toUpperCase()}`];
  if (specific)
    return {
      kind: "pty",
      command: specific,
      args: argsOf(env[`ULTRA_LIVE_CLI_ARGS_${agent.toUpperCase()}`]),
    };
  if (env.ULTRA_LIVE_CLI)
    return {
      kind: "pty",
      command: env.ULTRA_LIVE_CLI,
      args: argsOf(env.ULTRA_LIVE_CLI_ARGS),
    };
  const primary = BIN[agent];
  if (!primary) return { kind: "missing" };
  for (const binary of [primary, ...(FALLBACK_BIN[agent] ?? [])]) {
    const command = which(binary, env);
    if (command !== null) return { kind: "harness", agent, command };
  }
  return { kind: "missing" };
}

interface Killable {
  pid: number;
  kill(signal?: NodeJS.Signals | number): void;
}

function killTree(proc: Killable, signal: NodeJS.Signals): void {
  try {
    if (process.platform !== "win32") process.kill(-proc.pid, signal);
    else proc.kill(signal);
  } catch {
    try {
      proc.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

function trackChild(proc: { pid: number; exited: Promise<number> }): void {
  trackProcessGroup(proc.pid);
  void proc.exited.then(
    () => forgetProcessGroup(proc.pid),
    () => forgetProcessGroup(proc.pid),
  );
}

function spawnPlain(command: string, args: string[], cwd: string, env: Env): Bun.Subprocess<"ignore", "pipe", "pipe"> {
  const proc = Bun.spawn([command, ...args], {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: process.platform !== "win32",
  });
  trackChild(proc);
  return proc;
}

function spawnPipe(command: string, args: string[], cwd: string, env: Env): Bun.Subprocess<"pipe", "pipe", "pipe"> {
  const proc = Bun.spawn([command, ...args], {
    cwd,
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    detached: process.platform !== "win32",
  });
  trackChild(proc);
  return proc;
}

function publicDetail(text: string): string {
  return text
    .replace(/[A-Za-z0-9_+/=-]{24,}/g, "…")
    .replace(/\s+/g, " ")
    .trim()
    .slice(-240);
}

interface SpawnResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

async function collect(
  proc: Bun.Subprocess<"ignore", "pipe", "pipe">,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<SpawnResult> {
  const outP = new Response(proc.stdout).text().catch(() => "");
  const errP = new Response(proc.stderr).text().catch(() => "");
  let stopped = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    killTree(proc, "SIGTERM");
    killTimer = setTimeout(() => killTree(proc, "SIGKILL"), 1_000);
    killTimer.unref?.();
  };
  const timer = setTimeout(stop, timeoutMs);
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();
  try {
    const code = await proc.exited;
    const [stdout, stderr] = await Promise.all([outP, errP]);
    return { code: stopped ? null : code, stdout, stderr };
  } finally {
    clearTimeout(timer);
    if (killTimer !== undefined) clearTimeout(killTimer);
    signal?.removeEventListener("abort", stop);
  }
}

interface DroidResult {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: unknown;
}

function parseDroidResult(stdout: string): string {
  const lines = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let msg: DroidResult;
    try {
      msg = JSON.parse(lines[i]!) as DroidResult;
    } catch {
      continue;
    }
    if (msg.type !== "result") continue;
    if (
      msg.subtype !== "success" ||
      msg.is_error === true ||
      typeof msg.result !== "string" ||
      msg.result.trim() === ""
    ) {
      throw new HarnessTurnError("droid exec did not return a result");
    }
    return msg.result;
  }
  throw new HarnessTurnError("droid exec did not return JSON");
}

async function runDroid(input: {
  command: string;
  cwd: string;
  prompt: string;
  model: string;
  signal?: AbortSignal;
  env: Env;
  timeoutMs: number;
}): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-droid-"));
  const file = path.join(dir, "prompt.txt");
  try {
    fs.writeFileSync(file, input.prompt, "utf8");
    const model = input.model.trim() === "" ? "glm-5.3-flash" : input.model.trim();
    const args = ["exec", "-m", model, "-o", "json", "-f", file, "--cwd", input.cwd];
    let proc: Bun.Subprocess<"ignore", "pipe", "pipe">;
    try {
      proc = spawnPlain(input.command, args, input.cwd, input.env);
    } catch (err) {
      throw new HarnessTurnError(err instanceof Error ? err.message : "droid exec could not start");
    }
    const result = await collect(proc, input.signal, input.timeoutMs);
    if (input.signal?.aborted) throw new HarnessTurnError("the turn was stopped");
    if (result.code === null) throw new HarnessTurnError("droid exec timed out");
    if (result.code !== 0) {
      const detail = publicDetail(result.stderr);
      throw new HarnessTurnError(
        detail === "" ? `droid exec exited ${result.code}` : `droid exec exited ${result.code}: ${detail}`,
      );
    }
    return parseDroidResult(result.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

interface AcpMessage {
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { message?: string };
}

interface InitResult {
  authMethods?: Array<{ id?: string }>;
}

interface NewSession {
  sessionId?: string;
  models?: { currentModelId?: string };
}

interface PromptResult {
  stopReason?: string;
}

async function runGrok(input: {
  command: string;
  cwd: string;
  prompt: string;
  model: string;
  signal?: AbortSignal;
  env: Env;
  timeoutMs: number;
}): Promise<string> {
  const socketPath = path.join(os.tmpdir(), `ultra-grok-${randomUUID()}.sock`);
  const args = ["--permission-mode", "default", "agent", "--no-leader", "--leader-socket", socketPath, "stdio"];
  let proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  try {
    proc = spawnPipe(input.command, args, input.cwd, input.env);
  } catch (err) {
    throw new HarnessTurnError(err instanceof Error ? err.message : "grok could not start");
  }
  let buf = "";
  let text = "";
  let failed: Error | null = null;
  let nextId = 1;
  const pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const failAll = (err: Error): void => {
    if (!failed) failed = err;
    for (const waiter of pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    pending.clear();
  };
  const send = (payload: unknown): void => {
    try {
      void Promise.resolve(proc.stdin.write(`${JSON.stringify(payload)}\n`))
        .then(() => proc.stdin.flush())
        .catch(() => undefined);
    } catch {
      /* closed stdin is reported by the exit handler */
    }
  };
  const handleLine = (line: string): void => {
    let msg: AcpMessage;
    try {
      msg = JSON.parse(line) as AcpMessage;
    } catch {
      return;
    }
    if (typeof msg.method === "string" && typeof msg.id === "number") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { outcome: { outcome: "cancelled" } },
      });
      return;
    }
    if (typeof msg.id === "number" && pending.has(msg.id)) {
      const waiter = pending.get(msg.id)!;
      pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.error) waiter.reject(new HarnessTurnError(msg.error.message || "ACP request failed"));
      else waiter.resolve(msg.result);
      return;
    }
    if (msg.method === "session/update" && msg.params !== null && typeof msg.params === "object") {
      const update = (
        msg.params as {
          update?: {
            sessionUpdate?: string;
            content?: { type?: string; text?: string };
          };
        }
      ).update;
      if (update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text")
        text += update.content.text ?? "";
    }
  };
  const reading = (async () => {
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          nl = buf.indexOf("\n");
          if (line !== "") handleLine(line);
        }
      }
      const tail = buf.trim();
      if (tail !== "") handleLine(tail);
    } catch {
      /* stream closed */
    }
  })();
  let exitedFlag = false;
  const exited = proc.exited.then(
    () => {
      exitedFlag = true;
      failAll(new HarnessTurnError("the CLI exited before the turn finished"));
    },
    () => {
      exitedFlag = true;
      failAll(new HarnessTurnError("the CLI could not be started"));
    },
  );
  const request = (method: string, params: unknown, timeoutMs: number): Promise<unknown> => {
    if (failed) return Promise.reject(failed);
    const id = nextId;
    nextId += 1;
    send({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new HarnessTurnError(`${method} timed out`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
    });
  };
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    if (exitedFlag) return;
    killTree(proc, "SIGTERM");
    if (killTimer === undefined) {
      killTimer = setTimeout(() => killTree(proc, "SIGKILL"), 1_000);
      killTimer.unref?.();
    }
  };
  const timer = setTimeout(() => {
    failAll(new HarnessTurnError("grok timed out"));
    stop();
  }, input.timeoutMs);
  const onAbort = (): void => {
    failAll(new HarnessTurnError("the turn was stopped"));
    stop();
  };
  input.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (input.signal?.aborted) throw new HarnessTurnError("the turn was stopped");
    const init = (await request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "ultra-ralph", version: "0.1.0" },
        _meta: { clientType: "extension" },
      },
      30_000,
    )) as InitResult;
    const ids = new Set((init.authMethods ?? []).map((method) => method.id).filter((id): id is string => Boolean(id)));
    const methodId =
      input.env.XAI_API_KEY?.trim() && ids.has("xai.api_key")
        ? "xai.api_key"
        : ids.has("cached_token")
          ? "cached_token"
          : ([...ids][0] ?? null);
    if (methodId) await request("authenticate", { methodId }, 30_000);
    const created = (await request("session/new", { cwd: input.cwd, mcpServers: [] }, 60_000)) as NewSession;
    if (!created.sessionId) throw new HarnessTurnError("grok did not open a session");
    const requested = input.model.trim();
    if (requested !== "" && requested !== "grok-build" && requested !== created.models?.currentModelId) {
      await request("session/set_model", { sessionId: created.sessionId, modelId: requested }, 30_000);
    }
    const prompted = (await request(
      "session/prompt",
      {
        sessionId: created.sessionId,
        prompt: [{ type: "text", text: input.prompt }],
      },
      input.timeoutMs,
    )) as PromptResult;
    if (text.trim() === "") {
      throw new HarnessTurnError(
        prompted.stopReason === "cancelled" ? "grok cancelled the turn" : "grok returned no text",
      );
    }
    return text;
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
    for (const waiter of pending.values()) clearTimeout(waiter.timer);
    pending.clear();
    stop();
    await Promise.allSettled([exited, reading, proc.exited]);
    if (killTimer !== undefined) clearTimeout(killTimer);
    try {
      fs.rmSync(socketPath, { force: true });
    } catch {
      /* socket may not have been created */
    }
  }
}

/** Resolve and run one read-only CLI turn. The child cwd is the temp dir, not this repo. */
export async function runCliTurn(
  agent: string,
  input: {
    endpoint: string;
    model: string;
    prompt: string;
    signal?: AbortSignal;
    env?: Env;
  },
): Promise<string> {
  const env = input.env ?? process.env;
  const route = resolveAgentRoute(env, agent);
  if (route.kind !== "harness") throw new HarnessTurnError(`The route is missing for ${agent}. Nothing was written.`);
  const cwd = os.tmpdir();
  if (route.agent === "zcode") {
    return runDroid({
      command: route.command,
      cwd,
      prompt: input.prompt,
      model: input.model,
      signal: input.signal,
      env,
      timeoutMs: CLI_TURN_MS,
    });
  }
  if (route.agent === "grok") {
    return runGrok({
      command: route.command,
      cwd,
      prompt: input.prompt,
      model: input.model,
      signal: input.signal,
      env,
      timeoutMs: CLI_TURN_MS,
    });
  }
  throw new HarnessTurnError(`no harness driver for ${route.agent}`);
}
