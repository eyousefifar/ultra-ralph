/**
 * Per-provider CLI routing (P9 groundwork): the run host resolves each node's
 * agent kind to a configured command. Configuration comes from the environment
 * (set by the host operator), never from the renderer.
 *
 * Resolution order: ULTRA_LIVE_CLI_<AGENT> → ULTRA_LIVE_CLI → none.
 */
export interface LiveRoute {
  command: string
  args: string[]
}

export type RouteEnv = Record<string, string | undefined>

const argsOf = (raw: string | undefined): string[] =>
  (raw ?? '').split(' ').filter(Boolean)

export function resolveLiveRoute(env: RouteEnv, agent: string): LiveRoute | null {
  const specific = env[`ULTRA_LIVE_CLI_${agent.toUpperCase()}`]
  if (specific) return { command: specific, args: argsOf(env[`ULTRA_LIVE_CLI_ARGS_${agent.toUpperCase()}`]) }
  const fallback = env.ULTRA_LIVE_CLI
  if (fallback) return { command: fallback, args: argsOf(env.ULTRA_LIVE_CLI_ARGS ?? '') }
  return null
}
