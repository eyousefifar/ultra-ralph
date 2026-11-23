import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { grokPlanArgs, planTextFromGrok } from '../../shared/chat/grok-plan'
import { HarnessTurnError, spawnOwned } from './spawn'

/**
 * Chat cannot use the agent session. That session looks the schema up, read
 * access cancels the tool, and the turn ends as a sentence. This is one
 * constrained turn in a temp directory. It does not write the project.
 */
export async function runGrokPlan(input: {
  command: string
  prompt: string
  signal?: AbortSignal
  timeoutMs: number
  env?: NodeJS.ProcessEnv
}): Promise<string> {
  if (input.signal?.aborted) throw new HarnessTurnError('the turn was stopped')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultra-grok-plan-'))
  const promptFile = path.join(dir, 'prompt.txt')
  fs.writeFileSync(promptFile, input.prompt)
  try {
    const { child, done } = spawnOwned(
      input.command,
      grokPlanArgs(promptFile),
      os.tmpdir(),
      input.env ?? process.env,
      input.signal,
      input.timeoutMs,
    )
    child.stdin?.end()
    const result = await done
    if (input.signal?.aborted) throw new HarnessTurnError('the turn was stopped')
    const text = planTextFromGrok(result.stdout)
    if (text === '') throw new HarnessTurnError(result.stderr.trim().slice(0, 240) || 'grok returned no plan')
    return text
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
