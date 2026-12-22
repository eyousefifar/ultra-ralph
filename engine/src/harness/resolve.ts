import { which } from "./which";

export type RouteEnv = Record<string, string | undefined>;

export type AgentRoute =
  | { kind: "pty"; command: string; args: string[] }
  | { kind: "harness"; agent: string; command: string }
  | { kind: "missing" };

/** Agent kind → primary executable. */
export const HARNESS_BIN = {
  zcode: "droid",
  grok: "grok",
  codex: "codex",
  claude: "claude",
  gemini: "gemini",
  omp: "omp",
} as const;

export type HarnessAgent = keyof typeof HARNESS_BIN;

const BIN: Record<string, string> = HARNESS_BIN;

/** Historical/alternate names. zcode and droid are the same agent family. */
const FALLBACK_BIN: Record<string, readonly string[]> = {
  zcode: ["zcode"],
};

const argsOf = (raw: string | undefined): string[] => (raw ?? "").split(" ").filter(Boolean);

export type WhichFn = (bin: string, env: NodeJS.ProcessEnv) => string | null;

/** Every executable name that can satisfy an agent kind, primary first. */
export function harnessBinaries(agent: string): string[] {
  const primary = BIN[agent];
  if (!primary) return [];
  return [primary, ...(FALLBACK_BIN[agent] ?? [])];
}

/** Resolve the first executable for an agent kind, with the binary name that matched. */
export function resolveHarnessCommand(
  agent: string,
  env: NodeJS.ProcessEnv,
  lookup: WhichFn = which,
): { command: string; binary: string } | null {
  for (const binary of harnessBinaries(agent)) {
    const command = lookup(binary, env);
    if (command !== null) return { command, binary };
  }
  return null;
}

/**
 * Headless turn routing (Chat, Studio, Memory): an env override keeps the paste
 * PTY; an installed binary uses the protocol driver. Graph runs use
 * `resolveLivePtyRoute` instead, so they always get a visible terminal.
 */
export function resolveAgentRoute(env: RouteEnv, agent: string, lookup: WhichFn = which): AgentRoute {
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
  const resolved = resolveHarnessCommand(agent, env, lookup);
  if (!resolved) return { kind: "missing" };
  return { kind: "harness", agent, command: resolved.command };
}
