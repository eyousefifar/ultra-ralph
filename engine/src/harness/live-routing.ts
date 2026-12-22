import { resolveHarnessCommand, type RouteEnv, type WhichFn } from "./resolve";

export type { RouteEnv };

/**
 * Graph-run routing. A live graph node always gets a PTY: an explicit env
 * override wins, otherwise the installed harness TUI is launched. Headless
 * protocol turns live in harness/resolve.ts and are used only by Chat/Studio/
 * Memory.
 */

export interface LiveRoute {
  command: string;
  args: string[];
}

export type LiveAgentRoute = ({ kind: "pty" } & LiveRoute) | { kind: "missing" };

const argsOf = (raw: string | undefined): string[] => (raw ?? "").split(" ").filter(Boolean);

export function resolveLivePtyRoute(env: RouteEnv, agent: string, lookup?: WhichFn): LiveAgentRoute {
  const specific = env[`ULTRA_LIVE_CLI_${agent.toUpperCase()}`];
  if (specific) {
    return {
      kind: "pty",
      command: specific,
      args: argsOf(env[`ULTRA_LIVE_CLI_ARGS_${agent.toUpperCase()}`]),
    };
  }
  if (env.ULTRA_LIVE_CLI) {
    return {
      kind: "pty",
      command: env.ULTRA_LIVE_CLI,
      args: argsOf(env.ULTRA_LIVE_CLI_ARGS),
    };
  }
  const resolved = resolveHarnessCommand(agent, env as NodeJS.ProcessEnv, lookup);
  if (!resolved) return { kind: "missing" };
  return { kind: "pty", command: resolved.command, args: [] };
}
