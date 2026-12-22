import { agentForCli } from "@shared/harness/cli-agent";
import { CLI_TURN_MS, HarnessTurnError, runCliTurn, type Env } from "./cli-run";

export { CLI_TURN_MS, HarnessTurnError };

export interface CliChat {
  endpoint: string;
  model: string;
}

export function cliBinding(endpoint: string, model: string): CliChat | null {
  if (!agentForCli(endpoint)) return null;
  return { endpoint: endpoint.trim(), model: model.trim() };
}

/** One read-only turn. The child cwd is the temp dir, not this repo. */
export async function cliTurn(input: {
  endpoint: string;
  model: string;
  prompt: string;
  signal?: AbortSignal;
  env?: Env;
}): Promise<string> {
  const agent = agentForCli(input.endpoint);
  if (!agent) throw new HarnessTurnError("language model: pick droid or grok");
  return runCliTurn(agent, input);
}

export async function askCli(
  chat: CliChat | null,
  text: string,
  turn: (input: { endpoint: string; model: string; prompt: string; signal?: AbortSignal }) => Promise<string> = cliTurn,
): Promise<{ text: string } | { reason: string }> {
  if (!chat) return { reason: "Ask needs a connected CLI language model" };
  const question = text.trim();
  if (!question) return { reason: "Ask needs a question" };
  try {
    const reply = (
      await turn({
        endpoint: chat.endpoint,
        model: chat.model,
        prompt: question,
      })
    )
      .trim()
      .slice(0, 16_000);
    if (!reply) return { reason: "language model returned no text" };
    return { text: reply };
  } catch (err) {
    const message = err instanceof Error ? err.message : "language model failed";
    return { reason: message.trim().slice(0, 400) || "language model failed" };
  }
}
