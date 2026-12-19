import { spawn } from 'node:child_process'
import os from 'node:os'
import { Value } from '@sinclair/typebox/value'
import { ChatHostControl, ChatNotice, type ChatHostStartT } from '../shared/contracts/chat'
import { chatPrompt } from '../shared/chat/prompt'
import { resolveAgentRoute } from './harness/resolve'
import { publicDetail, HarnessTurnError } from './harness/spawn'
import { runGrokPlan } from './harness/grok-plan'
import { runHarnessTurn } from './harness/turn'

let abort: AbortController | null = null

function post(notice: unknown): void {
  if (!Value.Check(ChatNotice, notice)) return
  process.parentPort?.postMessage(notice)
}

function finish(text: string, failed: boolean): void {
  if (failed) post({ kind: 'error', text: text.slice(0, 500) })
  else post({ kind: 'result', text: text.slice(0, 100_000) })
  post({ kind: 'ended' })
}

function runOverride(command: string, args: string[], prompt: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    const stop = (): void => {
      child.kill('SIGTERM')
    }
    if (signal.aborted) {
      stop()
      reject(new HarnessTurnError('stopped'))
      return
    }
    signal.addEventListener('abort', stop, { once: true })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      out += chunk
      if (out.length > 200_000) {
        out = out.slice(0, 200_000)
        stop()
      }
    })
    child.on('error', (err) => reject(err))
    child.stdin.on('error', () => {
      /* the CLI may exit before reading stdin; the close handler is authoritative */
    })
    child.on('close', () => {
      signal.removeEventListener('abort', stop)
      if (signal.aborted) reject(new HarnessTurnError('stopped'))
      else resolve(out)
    })
    try {
      child.stdin.write(prompt)
      child.stdin.end()
    } catch {
      /* a closed stdin is not a turn failure; the child's exit decides */
    }
  })
}

async function run(req: ChatHostStartT, signal: AbortSignal): Promise<void> {
  // Codex and Gemini do not yet enforce a read-only turn. Chat must never run
  // them with write access; they stay experimental for graph/Studio use.
  if (req.agent === 'codex' || req.agent === 'gemini') {
    finish(`${req.agent} is experimental and is not enabled for read-only chat turns.`, true)
    return
  }
  const route = resolveAgentRoute(process.env, req.agent)
  if (route.kind === 'missing') {
    finish(`${req.agent} is not installed. Nothing was written.`, true)
    return
  }
  const prompt = chatPrompt(req)
  try {
    const text = route.kind === 'pty'
      ? await runOverride(route.command, route.args, prompt, signal)
      : route.agent === 'grok'
        ? await runGrokPlan({ command: route.command, prompt, signal, timeoutMs: 180_000 })
        : await runHarnessTurn({
            agent: route.agent,
            command: route.command,
            cwd: os.tmpdir(),
            prompt,
            model: '',
            access: 'read',
            signal,
            timeoutMs: 180_000,
          })
    if (signal.aborted) {
      finish('stopped', true)
      return
    }
    finish(text, false)
  } catch (err) {
    if (signal.aborted) finish('stopped', true)
    else finish(publicDetail(err instanceof Error ? err.message : String(err)) || 'the turn failed', true)
  }
}

/** Returns true when `msg` is a chat host control message. */
export function acceptChatHostMessage(msg: unknown): boolean {
  if (!Value.Check(ChatHostControl, msg)) return false
  if (msg.kind === 'chat-stop') {
    abort?.abort()
    abort = null
    return true
  }
  abort?.abort()
  const controller = new AbortController()
  abort = controller
  void run(msg, controller.signal)
  return true
}
