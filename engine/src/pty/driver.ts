import fs from "node:fs";
import path from "node:path";
import type { RunDriver } from "@shared/run-host/run-engine";
import { handoffFromTranscript } from "@shared/run-host/handoff-copy";
import { PromptDispatcher, DispatchError } from "./dispatch";
import type { PtyRegistry, PtySessionHandle } from "./registry";

/**
 * Live PTY driver. Spawn, bracketed paste, ready-gate, echo check, and kill
 * stay. Completion is the process exit: code 0 after any output completes
 * the agent. Exit before output, or a non-zero code, fails it.
 */

const READY_TIMEOUT_MS = 30_000;
const DEFAULT_NODE_TIMEOUT_MS = 30 * 60_000;
const TRANSCRIPT_CAP = 64_000;

export interface PtyDriverOptions {
  registry: PtyRegistry;
  runId: string;
  agent: string;
  command: string;
  args: string[];
  prompts: (nodeId: string) => string;
  /** The isolated workspace. One directory for the whole run. */
  workspaces: (nodeId: string) => string;
  timeoutMs?: number;
  env?: Record<string, string>;
  models?: (nodeId: string) => string;
  /** Per-node route. Absent fields use the single agent/command/args above. */
  agentOf?: (nodeId: string) => string;
  commandOf?: (nodeId: string) => string;
  argsOf?: (nodeId: string) => string[];
  onSpawned?: (handle: PtySessionHandle) => void;
  /** Optional session hooks. A report never completes the agent. */
  bus?: {
    onSettled?: (
      nodeId: string,
      payload: {
        summary: string;
        data?: unknown;
        full: string;
        via: "file";
      } | null,
    ) => void;
    onSession?: (sessionId: string) => void;
  };
}

const MODEL_FLAG: Partial<Record<string, string>> = {
  zcode: "-m",
  codex: "--model",
  claude: "--model",
  gemini: "-m",
  grok: "--model",
  omp: "--model",
};

function spawnArgs(base: string[], agent: string, model: string): string[] {
  const flag = MODEL_FLAG[agent];
  if (flag === undefined || model === "") return base;
  return [...base, flag, model];
}

function mergedEnv(extra?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries({ ...process.env, ...extra })) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export function createPtyDriver(options: PtyDriverOptions): RunDriver {
  const { registry, runId, prompts, workspaces } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_NODE_TIMEOUT_MS;
  return {
    runNode(emit, signal, nodeId) {
      const agent = options.agentOf?.(nodeId) ?? options.agent;
      const command = options.commandOf?.(nodeId) ?? options.command;
      const args = options.argsOf?.(nodeId) ?? options.args;
      if (command === "") {
        return Promise.reject(new Error(`pty-driver: no CLI configured for agent "${agent}"`));
      }
      if (path.isAbsolute(command) && !fs.existsSync(command)) {
        return Promise.reject(new Error(`pty-driver: executable not found: ${command}`));
      }
      let cwd: string;
      try {
        cwd = workspaces(nodeId);
      } catch (err) {
        return Promise.reject(
          new Error(`pty-driver: workspace setup failed for node "${nodeId}": ${String(err).slice(0, 160)}`),
        );
      }
      return new Promise<void>((resolve, reject) => {
        let settled = false;
        let aborted = false;
        let sawOutput = false;
        let stopObserving: (() => void) | null = null;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const dispatchAbort = new AbortController();
        const pieces: Buffer[] = [];
        let kept = 0;
        const bus = options.bus;

        type Outcome = { kind: "ok" } | { kind: "failed"; detail: string; fatal?: boolean } | { kind: "abort" };
        let completion: ((outcome: Outcome) => void) | null = null;
        const done = new Promise<Outcome>((res) => {
          completion = res;
        });

        const handle = registry.spawn({
          runId,
          nodeId,
          agent,
          command,
          args: spawnArgs(args, agent, (options.models?.(nodeId) ?? "").trim()),
          cwd,
          env: mergedEnv(options.env),
        });
        bus?.onSession?.(handle.id);
        options.onSpawned?.(handle);

        const settle = (outcome: Outcome): void => {
          if (settled) return;
          settled = true;
          if (timer !== null) clearTimeout(timer);
          dispatchAbort.abort();
          signal.removeEventListener("abort", onAbort);
          stopObserving?.();
          if (outcome.kind === "abort") {
            handle.setState("killed");
            bus?.onSettled?.(nodeId, null);
            resolve();
            return;
          }
          if (outcome.kind === "failed") {
            handle.setState("failed", outcome.detail);
            bus?.onSettled?.(nodeId, null);
            if (outcome.fatal) {
              reject(new Error(`pty-driver: ${outcome.detail}`));
              return;
            }
            const sentence = outcome.detail.slice(0, 120);
            emit({
              type: "node-status",
              nodeId,
              status: "failed",
              sentence,
              body: outcome.detail.slice(0, 16_000),
            });
            resolve();
            return;
          }
          const text = handoffFromTranscript(Buffer.concat(pieces).toString("utf8"));
          emit({
            type: "node-status",
            nodeId,
            status: "ok",
            sentence: text.sentence,
            body: text.body,
          });
          handle.setState("completed");
          bus?.onSettled?.(nodeId, {
            summary: text.sentence,
            full: text.body,
            via: "file",
          });
          resolve();
        };

        const fail = (detail: string, fatal = false): void => completion?.({ kind: "failed", detail, fatal });

        const dispatcher = new PromptDispatcher((chunk) => handle.write(Buffer.from(chunk, "utf8")));
        stopObserving = handle.onBytes((chunk) => {
          sawOutput = true;
          dispatcher.observe(chunk);
          if (kept < TRANSCRIPT_CAP) {
            pieces.push(Buffer.from(chunk));
            kept += Buffer.byteLength(chunk);
          }
        });

        handle.onExit((code) => {
          if (settled) return;
          if (aborted) {
            completion?.({ kind: "abort" });
            return;
          }
          if (!sawOutput) {
            fail(`harness exited (code ${code}) before producing any output`);
            return;
          }
          if (code !== 0) {
            fail(`harness exited with code ${code}`);
            return;
          }
          completion?.({ kind: "ok" });
        });

        timer = setTimeout(() => {
          fail(`node timed out after ${timeoutMs}ms — killing the harness`);
          void handle.kill();
        }, timeoutMs);

        const onAbort = (): void => {
          if (aborted) return;
          aborted = true;
          // Do not rely on the exit event alone: a stuck process whose kill
          // hit the registry cap must still settle the node.
          void handle.kill().then(() => {
            if (!settled) completion?.({ kind: "abort" });
          });
        };
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();

        void done.then(settle);
        void (async (): Promise<void> => {
          try {
            await dispatcher.dispatch(prompts(nodeId), {
              readyTimeoutMs: READY_TIMEOUT_MS,
              signal: dispatchAbort.signal,
            });
            if (settled) return;
            handle.setState("running");
          } catch (err) {
            if (settled) return;
            const detail = err instanceof DispatchError ? err.message : `dispatch failed: ${String(err).slice(0, 160)}`;
            fail(detail);
            void handle.kill();
          }
        })();
      });
    },
  };
}
