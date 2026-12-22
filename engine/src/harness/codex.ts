import type { ChildProcess } from "node:child_process";
import { attachAcp } from "./acp";
import { HarnessTurnError, killGroup, spawnOwned } from "./spawn";

/** T3 launches `codex app-server -c thread_unload_delay_secs=0`. One turn, then the group is killed. */
export function codexArgs(): string[] {
  return ["app-server", "-c", "thread_unload_delay_secs=0"];
}

interface ThreadStart {
  thread?: { id?: string };
  threadId?: string;
}

interface TurnStart {
  text?: string;
}

/**
 * The fixture speaks this subset: initialize, thread/start, turn/start.
 * A real Codex binary is not on this machine, so this is not a full app-server client.
 */
export async function runCodex(input: {
  command: string;
  cwd: string;
  prompt: string;
  model?: string;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  onText?: (chunk: string) => void;
}): Promise<string> {
  const { child, done } = spawnOwned(
    input.command,
    codexArgs(),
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
    () => ({}),
  );
  try {
    await acp.request("initialize", { clientInfo: { name: "ultra-ralph", version: "0.1.0" } }, 20_000);
    const model = input.model?.trim() ?? "";
    const thread = (await acp.request(
      "thread/start",
      { cwd: input.cwd, ...(model === "" ? {} : { model }) },
      20_000,
    )) as ThreadStart;
    const threadId = thread.thread?.id ?? thread.threadId;
    if (!threadId) throw new HarnessTurnError("codex did not open a thread");
    const turn = (await acp.request(
      "turn/start",
      { threadId, input: [{ type: "text", text: input.prompt }] },
      input.timeoutMs,
    )) as TurnStart;
    if (text.trim() === "" && typeof turn.text === "string") text = turn.text;
    if (text.trim() === "") throw new HarnessTurnError("codex returned no text");
    return text;
  } finally {
    acp.close();
    killGroup(child);
    await settle(child, done);
  }
}

async function settle(child: ChildProcess, done: Promise<unknown>): Promise<void> {
  void child;
  await done.catch(() => undefined);
}
