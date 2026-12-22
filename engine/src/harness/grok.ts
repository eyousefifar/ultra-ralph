import os from "node:os";
import path from "node:path";
import type { McpServerConfig } from "@shared/harness/mcp";
import { attachAcp, permissionResult } from "./acp";
import { HarnessTurnError, killGroup, spawnOwned } from "./spawn";

/** A write turn has to land the files. A sentence of intent is not the result. */
export function grokTurnPrompt(access: "read" | "write", prompt: string): string {
  if (access !== "write") return prompt;
  return `${prompt}\n\nDo this in the working directory before you answer. If the procedure names files, write those files. Do not stop after a sentence about what you will do.`;
}

/** T3's full-access argv is `agent --always-approve stdio`. Ask mode puts `--permission-mode default` first. */
export function grokArgs(access: "read" | "write", socketPath: string): string[] {
  const tail = ["--no-leader", "--leader-socket", socketPath, "stdio"];
  if (access === "write") return ["agent", "--always-approve", ...tail];
  return ["--permission-mode", "default", "agent", ...tail];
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

/**
 * One Grok turn over ACP. The turn ends on session/prompt's stopReason.
 * The process group is killed after that so a background child cannot hold the run.
 */
export async function runGrok(input: {
  command: string;
  cwd: string;
  prompt: string;
  model: string;
  access: "read" | "write";
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  onText?: (chunk: string) => void;
  /** Per-run MCP servers registered into the ACP session. */
  mcpServers?: McpServerConfig[];
}): Promise<string> {
  const socketPath = path.join(os.tmpdir(), `ultra-grok-${process.pid}-${Date.now()}.sock`);
  const { child, done } = spawnOwned(
    input.command,
    grokArgs(input.access, socketPath),
    input.cwd,
    input.env ?? process.env,
    input.signal,
    input.timeoutMs,
  );
  let text = "";
  const acp = attachAcp(
    child,
    (chunk) => {
      text += chunk;
      input.onText?.(chunk);
    },
    (method, params) => {
      if (method === "session/request_permission") return permissionResult(params, input.access);
      return {};
    },
  );
  try {
    if (input.signal?.aborted) throw new HarnessTurnError("the turn was stopped");
    const init = (await acp.request(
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
    const methodId = authMethod(init, input.env ?? process.env);
    if (methodId) await acp.request("authenticate", { methodId }, 30_000);
    const created = (await acp.request(
      "session/new",
      { cwd: input.cwd, mcpServers: input.mcpServers ?? [] },
      60_000,
    )) as NewSession;
    const sessionId = created.sessionId;
    if (!sessionId) throw new HarnessTurnError("grok did not open a session");
    const requested = input.model.trim();
    if (requested !== "" && requested !== "grok-build" && requested !== created.models?.currentModelId) {
      await acp.request("session/set_model", { sessionId, modelId: requested }, 30_000);
    }
    const prompted = (await acp.request(
      "session/prompt",
      {
        sessionId,
        prompt: [{ type: "text", text: grokTurnPrompt(input.access, input.prompt) }],
      },
      input.timeoutMs,
    )) as PromptResult;
    if (text.trim() === "")
      throw new HarnessTurnError(
        prompted.stopReason === "cancelled" ? "grok cancelled the turn" : "grok returned no text",
      );
    return text;
  } finally {
    acp.close();
    killGroup(child);
    await done.catch(() => undefined);
  }
}

function authMethod(init: InitResult, env: NodeJS.ProcessEnv): string | null {
  const ids = new Set((init.authMethods ?? []).map((method) => method.id).filter((id): id is string => Boolean(id)));
  if (env.XAI_API_KEY?.trim() && ids.has("xai.api_key")) return "xai.api_key";
  if (ids.has("cached_token")) return "cached_token";
  return [...ids][0] ?? null;
}
