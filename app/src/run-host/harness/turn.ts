import { runCodex } from './codex'
import { runDroid } from './droid'
import { runGrok } from './grok'
import { HarnessTurnError } from './spawn'
import { claudeArgs, geminiArgs, runStreamJson } from './stream-json'

export const PONG_PROBE = 'Reply with the single word pong'

export interface HarnessTurn {
  agent: string
  command: string
  cwd: string
  prompt: string
  model: string
  access: 'read' | 'write'
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  onText?: (chunk: string) => void
  timeoutMs?: number
}

/** One turn on the driver for that agent kind. The caller does not paste into a PTY. */
export async function runHarnessTurn(input: HarnessTurn): Promise<string> {
  if (input.signal?.aborted) throw new HarnessTurnError('the turn was stopped')
  const timeoutMs = input.timeoutMs ?? 180_000
  if (input.agent === 'zcode') return runDroid({ ...input, timeoutMs })
  if (input.agent === 'grok') return runGrok({ ...input, timeoutMs })
  if (input.agent === 'codex') return runCodex({ ...input, timeoutMs })
  if (input.agent === 'claude') {
    return runStreamJson({
      command: input.command,
      args: claudeArgs(input.prompt),
      cwd: input.cwd,
      signal: input.signal,
      env: input.env,
      timeoutMs,
      label: 'claude',
    })
  }
  if (input.agent === 'gemini') {
    return runStreamJson({
      command: input.command,
      args: geminiArgs(input.prompt),
      cwd: input.cwd,
      signal: input.signal,
      env: input.env,
      timeoutMs,
      label: 'gemini',
    })
  }
  throw new HarnessTurnError(`no harness driver for ${input.agent}`)
}
