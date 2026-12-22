import os from "node:os";
import { Value } from "@sinclair/typebox/value";
import { ChatHostControl, ChatNotice, type ChatHostStartT, type ChatNoticeT } from "@shared/contracts/chat";
import { chatPrompt } from "@shared/chat/prompt";
import { resolveAgentRoute } from "../harness/resolve";
import { forgetProcessGroup, HarnessTurnError, publicDetail, trackProcessGroup } from "../harness/spawn";
import { runGrokPlan } from "../harness/grok-plan";
import { runHarnessTurn } from "../harness/turn";

const MAX_OVERRIDE_CHARS = 200_000;

let abort: AbortController | null = null;
let generation = 0;
let notifier: (notice: ChatNoticeT) => void = () => {};
let env: Record<string, string | undefined> = process.env;

export type ChatNotify = (notice: ChatNoticeT) => void;

/** Wire the turn's notice sink and child environment. */
export function configureChatTurn(options: { notify?: ChatNotify; env?: Record<string, string | undefined> }): void {
  if (options.notify !== undefined) notifier = options.notify;
  if (options.env !== undefined) env = options.env;
}

function post(notice: unknown): void {
  if (!Value.Check(ChatNotice, notice)) return;
  notifier(notice as ChatNoticeT);
}

function finish(text: string, failed: boolean): void {
  if (failed) post({ kind: "error", text: (text || "the turn failed").slice(0, 500) });
  else post({ kind: "result", text: text.slice(0, 100_000) });
  post({ kind: "ended" });
}

function finishFor(gen: number, text: string, failed: boolean): void {
  if (gen !== generation) return;
  finish(text, failed);
}

function mergedEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries({ ...process.env, ...env })) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

async function runOverride(command: string, args: string[], prompt: string, signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw new HarnessTurnError("stopped");
  const child = Bun.spawn([command, ...args], {
    cwd: os.tmpdir(),
    env: mergedEnv(),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    detached: process.platform !== "win32",
  });
  trackProcessGroup(child.pid);
  void child.exited.then(
    () => forgetProcessGroup(child.pid),
    () => forgetProcessGroup(child.pid),
  );
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    try {
      if (process.platform !== "win32") process.kill(-child.pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {
        /* already gone */
      }
    }
    killTimer = setTimeout(() => {
      try {
        if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    }, 1_000);
    killTimer.unref?.();
  };
  const onAbort = (): void => stop();
  signal.addEventListener("abort", onAbort, { once: true });
  const decoder = new TextDecoder();
  let out = "";
  let stoppedForCap = false;
  try {
    try {
      await child.stdin.write(prompt);
      await child.stdin.end();
    } catch {
      /* a closed stdin is not a turn failure; the child's exit decides */
    }
    const reader = child.stdout.getReader();
    try {
      for (;;) {
        if (signal.aborted) break;
        const { done, value } = await reader.read();
        if (done) break;
        if (value !== undefined) out += decoder.decode(value, { stream: true });
        if (out.length > MAX_OVERRIDE_CHARS) {
          out = out.slice(0, MAX_OVERRIDE_CHARS);
          stoppedForCap = true;
          stop();
          break;
        }
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        /* stream already closed */
      }
    }
    out += decoder.decode();
    const code = await child.exited;
    if (signal.aborted) throw new HarnessTurnError("stopped");
    if (code !== 0 && !stoppedForCap) throw new HarnessTurnError(`the CLI exited with code ${code}`);
    return out;
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (killTimer !== undefined) clearTimeout(killTimer);
  }
}

async function run(req: ChatHostStartT, signal: AbortSignal, gen: number): Promise<void> {
  // Codex and Gemini do not yet enforce a read-only turn. Chat must never run
  // them with write access; they stay experimental for graph/Studio use.
  if (req.agent === "codex" || req.agent === "gemini") {
    finishFor(gen, `${req.agent} is experimental and is not enabled for read-only chat turns.`, true);
    return;
  }
  const route = resolveAgentRoute(env, req.agent);
  if (route.kind === "missing") {
    finishFor(gen, `${req.agent} is not installed. Nothing was written.`, true);
    return;
  }
  const prompt = chatPrompt(req);
  const model = req.model?.trim() ?? "";
  try {
    const text =
      route.kind === "pty"
        ? await runOverride(route.command, route.args, prompt, signal)
        : route.agent === "grok"
          ? await runGrokPlan({
              command: route.command,
              prompt,
              model,
              signal,
              timeoutMs: 180_000,
              env,
            })
          : await runHarnessTurn({
              agent: route.agent,
              command: route.command,
              cwd: os.tmpdir(),
              prompt,
              model,
              access: "read",
              signal,
              env,
              timeoutMs: 180_000,
            });
    if (signal.aborted) {
      finishFor(gen, "stopped", true);
      return;
    }
    finishFor(gen, text, false);
  } catch (err) {
    if (signal.aborted) finishFor(gen, "stopped", true);
    else finishFor(gen, publicDetail(err instanceof Error ? err.message : String(err)) || "the turn failed", true);
  }
}

export function stopChatTurn(): void {
  abort?.abort();
  abort = null;
}

/** Returns true when `msg` is a chat host control message. */
export function acceptChatHostMessage(msg: unknown): boolean {
  if (!Value.Check(ChatHostControl, msg)) return false;
  if (msg.kind === "chat-stop") {
    stopChatTurn();
    return true;
  }
  abort?.abort();
  const controller = new AbortController();
  const gen = ++generation;
  abort = controller;
  void run(msg, controller.signal, gen).finally(() => {
    if (abort === controller) abort = null;
  });
  return true;
}
