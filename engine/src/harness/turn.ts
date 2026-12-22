import type { McpServerConfig } from "@shared/harness/mcp";
import { runCodex } from "./codex";
import { runDroid } from "./droid";
import { runGrok } from "./grok";
import { runOmp } from "./omp";
import { HarnessTurnError } from "./spawn";
import { claudeArgs, geminiArgs, runStreamJson } from "./stream-json";

export const PONG_PROBE = "Reply with the single word pong";

export interface HarnessTurn {
  agent: string;
  command: string;
  cwd: string;
  prompt: string;
  model: string;
  access: "read" | "write";
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  onText?: (chunk: string) => void;
  timeoutMs?: number;
  /** Per-turn MCP servers. Grok ACP takes these on `session/new`; other
   *  adapters opt in as their tool registration path is verified. */
  mcpServers?: McpServerConfig[];
}

/** One turn on the driver for that agent kind. The caller does not paste into a PTY. */
export async function runHarnessTurn(input: HarnessTurn): Promise<string> {
  if (input.signal?.aborted) throw new HarnessTurnError("the turn was stopped");
  const timeoutMs = input.timeoutMs ?? 180_000;
  if (input.agent === "zcode") return runDroid({ ...input, timeoutMs });
  if (input.agent === "grok") return runGrok({ ...input, timeoutMs });
  if (input.agent === "codex") return runCodex({ ...input, timeoutMs });
  if (input.agent === "omp") return runOmp({ ...input, timeoutMs });
  if (input.agent === "claude") {
    return runStreamJson({
      command: input.command,
      args: claudeArgs(input.access, input.model),
      cwd: input.cwd,
      signal: input.signal,
      env: input.env,
      timeoutMs,
      label: "claude",
      stdin: input.prompt,
    });
  }
  if (input.agent === "gemini") {
    // Gemini's stream-json client takes the prompt in argv. Refuse an
    // oversized prompt explicitly instead of letting the OS fail with E2BIG.
    if (Buffer.byteLength(input.prompt, "utf8") > 100_000) {
      throw new HarnessTurnError("gemini prompt exceeds the argv limit; shorten the document");
    }
    return runStreamJson({
      command: input.command,
      args: geminiArgs(input.prompt, input.model),
      cwd: input.cwd,
      signal: input.signal,
      env: input.env,
      timeoutMs,
      label: "gemini",
    });
  }
  throw new HarnessTurnError(`no harness driver for ${input.agent}`);
}
