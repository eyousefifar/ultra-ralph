import { agentForCli } from '../../shared/harness/cli-agent'
import { which } from './which'

export { agentForCli }

export type RouteEnv = Record<string, string | undefined>

export type AgentRoute =
  | { kind: 'pty'; command: string; args: string[] }
  | { kind: 'harness'; agent: string; command: string }
  | { kind: 'missing' }

const BIN: Record<string, string> = {
  zcode: 'droid',
  grok: 'grok',
  codex: 'codex',
  claude: 'claude',
  gemini: 'gemini',
}

const argsOf = (raw: string | undefined): string[] => (raw ?? '').split(' ').filter(Boolean)

export type WhichFn = (bin: string, env: NodeJS.ProcessEnv) => string | null

/**
 * Env CLI routes stay on the paste PTY. With no override, each agent kind
 * uses the binary T3 Code or Factory actually launches, when it is on PATH.
 */
export function resolveAgentRoute(env: RouteEnv, agent: string, lookup: WhichFn = which): AgentRoute {
  const specific = env[`ULTRA_LIVE_CLI_${agent.toUpperCase()}`]
  if (specific) return { kind: 'pty', command: specific, args: argsOf(env[`ULTRA_LIVE_CLI_ARGS_${agent.toUpperCase()}`]) }
  if (env.ULTRA_LIVE_CLI) return { kind: 'pty', command: env.ULTRA_LIVE_CLI, args: argsOf(env.ULTRA_LIVE_CLI_ARGS) }
  const bin = BIN[agent]
  if (!bin) return { kind: 'missing' }
  const command = lookup(bin, env)
  if (!command) return { kind: 'missing' }
  return { kind: 'harness', agent, command }
}

export function harnessInstalled(env: RouteEnv, lookup: WhichFn = which): boolean {
  return Object.values(BIN).some((bin) => lookup(bin, env) !== null)
}
