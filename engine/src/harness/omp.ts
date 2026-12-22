import type { McpServerConfig } from "@shared/harness/mcp";
import { attachAcp, permissionResult } from "./acp";
import { HarnessTurnError, killGroup, spawnOwned } from "./spawn";

/** OMP's ACP server over stdio. One session, one prompt, then the group is killed. */
export function ompArgs(): string[] {
  return ["acp"];
}

interface InitResult {
  authMethods?: Array<{ id?: string }>;
}

interface ConfigOption {
  id?: string;
  category?: string;
  currentValue?: string;
  options?: Array<{ value?: string }>;
}

interface NewSession {
  sessionId?: string;
  configOptions?: ConfigOption[];
  modes?: {
    currentModeId?: string;
    availableModes?: Array<{ id?: string }>;
  };
}

interface PromptResult {
  stopReason?: string;
}

/**
 * One OMP turn over ACP. `plan` mode is the read-only turn; write turns keep
 * the default mode and approve tool permission requests. The selected model
 * is applied through `session/set_config_option` (the ACP picker path).
 */
export async function runOmp(input: {
  command: string;
  cwd: string;
  prompt: string;
  model: string;
  access: "read" | "write";
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  onText?: (chunk: string) => void;
  mcpServers?: McpServerConfig[];
}): Promise<string> {
  const { child, done } = spawnOwned(
    input.command,
    ompArgs(),
    input.cwd,
    input.env ?? process.env,
    input.signal,
    input.timeoutMs,
  );
  const startedAt = Date.now();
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
      },
      30_000,
    )) as InitResult;
    const methodId = ompAuthMethod(init);
    if (methodId) await acp.request("authenticate", { methodId }, 30_000);
    const created = (await acp.request(
      "session/new",
      { cwd: input.cwd, mcpServers: input.mcpServers ?? [] },
      60_000,
    )) as NewSession;
    const sessionId = created.sessionId;
    if (!sessionId) throw new HarnessTurnError("omp did not open a session");

    const modelOption = created.configOptions?.find((option) => option.id === "model" || option.category === "model");
    const requestedModel = input.model.trim();
    if (requestedModel !== "" && requestedModel !== modelOption?.currentValue) {
      await acp.request("session/set_config_option", { sessionId, configId: "model", value: requestedModel }, 30_000);
    }
    await selectMode(acp, created, sessionId, input.access === "read" ? "plan" : "default");

    const prompted = (await acp.request(
      "session/prompt",
      {
        sessionId,
        prompt: [{ type: "text", text: input.prompt }],
      },
      input.timeoutMs,
    )) as PromptResult;
    if (text.trim() === "") {
      throw new HarnessTurnError(
        prompted.stopReason === "cancelled" ? "omp cancelled the turn" : "omp returned no text",
      );
    }
    return text;
  } catch (err) {
    if (input.signal?.aborted) throw new HarnessTurnError("the turn was stopped");
    if (Date.now() - startedAt >= input.timeoutMs) throw new HarnessTurnError("omp timed out");
    if (err instanceof HarnessTurnError) throw err;
    throw new HarnessTurnError(err instanceof Error ? err.message : String(err));
  } finally {
    acp.close();
    killGroup(child);
    await done.catch(() => undefined);
  }
}

function ompAuthMethod(init: InitResult): string | null {
  const ids = (init.authMethods ?? [])
    .map((method) => method.id)
    .filter((id): id is string => typeof id === "string" && id !== "");
  if (ids.includes("agent")) return "agent";
  return ids[0] ?? null;
}

async function selectMode(
  acp: ReturnType<typeof attachAcp>,
  created: NewSession,
  sessionId: string,
  desired: string,
): Promise<void> {
  const option = created.configOptions?.find((candidate) => candidate.id === "mode" || candidate.category === "mode");
  const available = new Set<string>();
  for (const mode of created.modes?.availableModes ?? []) {
    if (typeof mode.id === "string") available.add(mode.id);
  }
  for (const choice of option?.options ?? []) {
    if (typeof choice.value === "string") available.add(choice.value);
  }
  const current = created.modes?.currentModeId ?? option?.currentValue;
  if (current === desired || (available.size > 0 && !available.has(desired))) return;
  if (desired === "plan") {
    await acp.request("session/set_mode", { sessionId, modeId: desired }, 30_000);
    return;
  }
  await acp.request("session/set_config_option", { sessionId, configId: "mode", value: desired }, 30_000);
}
