import fs from 'node:fs'
import path from 'node:path'
import type { RunDriver } from '../shared/run-host/run-engine'
import { PromptDispatcher, DispatchError } from './pty-dispatch'
import type { createPtyRegistry } from './pty-registry'

/**
 * Live PTY driver (docs/platform/pty-engine.md, execution-integration-plan.md
 * Phase A): spawns the node's harness CLI inside a real PTY so the operator
 * watches it run and answers its questions directly in the terminal. The
 * engine stays transport-agnostic — this module is just another RunDriver.
 *
 * Slice semantics (locked with the operator):
 * - Interactive IS the live mode. The compiled prompt is composed with the
 *   upstream inputs plus the output-protocol suffix and dispatched via
 *   bracketed paste (pty-dispatch.ts) once the harness is ready.
 * - Completion = the `@@ULTRA:DONE@@` sentinel (fakes) OR a clean process
 *   exit after output was observed (the operator quits the harness when it is
 *   done). Early exit before any output = failure. Exit code ≠ 0 = failure.
 * - Payload = the harness's final answer in `ultra-output.md` (output
 *   protocol below). A missing payload file fails the node — fail-closed,
 *   matching the engine's payload discipline.
 * - node-log events carry ONLY the payload: the engine joins every log line
 *   into the downstream input, so diagnostics ride session state instead.
 */

/** Appended to every dispatched prompt; disclosed in the review sheet. */
export const OUTPUT_PROTOCOL = [
  '--- Output protocol (Ultra Ralph) ---',
  'When the task is complete, write your final answer to the file `ultra-output.md`',
  'in the current working directory. The file is the payload downstream steps consume —',
  'keep it focused, and make sure it exists before you finish.',
].join('\n')

/** Upstream payloads are pasted into the composed prompt, bounded per input. */
const MAX_INPUT_CHARS = 60_000
const MAX_PAYLOAD_BYTES = 400_000
const LOG_CHUNK_MAX = 2000
/** No output at all within this window fails the node (a hung spawn). */
const READY_TIMEOUT_MS = 30_000
const DEFAULT_NODE_TIMEOUT_MS = 30 * 60_000
export const PAYLOAD_FILE = 'ultra-output.md'
export const SENTINEL_DONE = '@@ULTRA:DONE@@'

type PtyRegistry = ReturnType<typeof createPtyRegistry>

export interface PtyDriverOptions {
  registry: PtyRegistry
  runId: string
  agent: string
  command: string
  args: string[]
  prompts: (nodeId: string) => string
  /** Prepared per-node workspace — the PTY's cwd. */
  workspaces: (nodeId: string) => string
  timeoutMs?: number
  env?: Record<string, string>
  /** The node's selected model id, from the inspector's harness-fetched list. */
  models?: (nodeId: string) => string
}

/** Model selection rides ARGV where the harness accepts a flag. zcode has no
 *  model flag (config-file governed) — its selection is advisory for now. */
const MODEL_FLAG: Partial<Record<string, string>> = {
  codex: '--model',
  claude: '--model',
  gemini: '-m',
  grok: '--model',
}

function spawnArgs(base: string[], agent: string, model: string): string[] {
  const flag = MODEL_FLAG[agent]
  if (flag === undefined || model === '') return base
  return [...base, flag, model]
}

/** One block per upstream input, bounded; the harness sees them inline. */
function composePrompt(prompt: string, inputs: Array<{ from: string; text: string }>): string {
  if (inputs.length === 0) return prompt
  const blocks = inputs.map((input) => {
    const text = input.text.length > MAX_INPUT_CHARS
      ? input.text.slice(0, MAX_INPUT_CHARS) + '\n…[truncated]'
      : input.text
    return `--- upstream result: ${input.from} ---\n${text}`
  })
  return `${prompt}\n\n${blocks.join('\n\n')}`
}

/** node-log chunks that reassemble EXACTLY via join('') (engine law): split on
 *  line boundaries when possible, hard-split any single line over the cap. */
export function payloadLogChunks(text: string, max = LOG_CHUNK_MAX): string[] {
  if (text === '') return []
  const chunks: string[] = []
  let current = ''
  for (const line of text.split(/(?<=\n)/)) {
    if (line.length > max) {
      if (current !== '') {
        chunks.push(current)
        current = ''
      }
      for (let i = 0; i < line.length; i += max) chunks.push(line.slice(i, i + max))
      continue
    }
    if (current.length + line.length > max) {
      chunks.push(current)
      current = ''
    }
    current += line
  }
  if (current !== '') chunks.push(current)
  return chunks
}

export function createPtyDriver(options: PtyDriverOptions): RunDriver {
  const { registry, runId, agent, command, args, prompts, workspaces } = options
  const timeoutMs = options.timeoutMs ?? DEFAULT_NODE_TIMEOUT_MS
  return {
    runNode(emit, signal, nodeId, _attempt, inputs = []) {
      // A filesystem path that does not exist must not spawn a child (same law
      // as cli-driver; node-pty surfaces ENOENT inconsistently across platforms).
      if (path.isAbsolute(command) && !fs.existsSync(command)) {
        return Promise.reject(new Error(`pty-driver: executable not found: ${command}`))
      }
      let cwd: string
      try {
        cwd = workspaces(nodeId)
      } catch (err) {
        return Promise.reject(new Error(`pty-driver: workspace setup failed for node "${nodeId}": ${String(err).slice(0, 160)}`))
      }
      return new Promise<void>((resolve, reject) => {
        let settled = false
        let aborted = false
        let sawOutput = false
        let stopObserving: (() => void) | null = null
        let timer: NodeJS.Timeout | null = null

        type Outcome = { kind: 'ok' } | { kind: 'failed'; detail: string; fatal?: boolean } | { kind: 'abort' }
        let completion: ((outcome: Outcome) => void) | null = null
        const done = new Promise<Outcome>((res) => {
          completion = res
        })

        const handle = registry.spawn({
          runId,
          nodeId,
          agent,
          command,
          args: spawnArgs(args, agent, (options.models?.(nodeId) ?? '').trim()),
          cwd,
          env: { ...process.env, ...options.env } as Record<string, string>,
        })
        emit({ type: 'node-status', nodeId, status: 'queued' })

        /** Single settle path: cleanup first, then exactly one verdict. */
        const settle = (outcome: Outcome): void => {
          if (settled) return
          settled = true
          if (timer !== null) clearTimeout(timer)
          signal.removeEventListener('abort', onAbort)
          stopObserving?.()
          if (outcome.kind === 'abort') {
            resolve()
            return
          }
          if (outcome.kind === 'failed') {
            handle.setState('failed', outcome.detail)
            if (outcome.fatal) {
              reject(new Error(`pty-driver: ${outcome.detail}`))
              return
            }
            // Node-level failure: the run settles failed via sawFailure — the
            // reason rides the session state, the error channel stays clean.
            emit({ type: 'node-status', nodeId, status: 'failed' })
            resolve()
            return
          }
          // Payload read happens INSIDE the settle gate: a missing payload file
          // downgrades ok → failed without re-entering settle.
          let payload: string
          try {
            const raw = fs.readFileSync(path.join(cwd, PAYLOAD_FILE), 'utf8')
            payload = Buffer.byteLength(raw, 'utf8') > MAX_PAYLOAD_BYTES
              ? raw.slice(0, MAX_PAYLOAD_BYTES) + '\n…[payload truncated]'
              : raw
          } catch {
            handle.setState('failed', `node finished but wrote no ${PAYLOAD_FILE} — output protocol not honored`)
            emit({ type: 'node-status', nodeId, status: 'failed' })
            resolve()
            return
          }
          for (const chunk of payloadLogChunks(payload)) {
            emit({ type: 'node-log', nodeId, level: 'info', line: chunk })
          }
          emit({ type: 'node-status', nodeId, status: 'ok' })
          handle.setState('completed')
          resolve()
        }

        const complete = (): void => completion?.({ kind: 'ok' })
        const fail = (detail: string, fatal = false): void => completion?.({ kind: 'failed', detail, fatal })

        const dispatcher = new PromptDispatcher((chunk) => handle.write(Buffer.from(chunk, 'utf8')))
        stopObserving = handle.onBytes((chunk) => {
          sawOutput = true
          dispatcher.observe(chunk)
          // Sentinel line (fakes): a deliberate completion mark. The payload
          // file law still applies — no file, no pass.
          if (chunk.includes(SENTINEL_DONE)) complete()
        })

        handle.onExit((code) => {
          if (settled) return
          if (aborted) {
            completion?.({ kind: 'abort' })
            return
          }
          if (!sawOutput) {
            fail(`harness exited (code ${code}) before producing any output`)
            return
          }
          if (code !== 0) {
            fail(`harness exited with code ${code}`)
            return
          }
          complete()
        })

        timer = setTimeout(() => {
          fail(`node timed out after ${timeoutMs}ms — killing the harness`)
          void handle.kill()
        }, timeoutMs)

        const onAbort = (): void => {
          aborted = true
          void handle.kill()
        }
        signal.addEventListener('abort', onAbort, { once: true })

        const composed = composePrompt(prompts(nodeId) + '\n\n' + OUTPUT_PROTOCOL, inputs)
        // The done promise is THE settle path — a completion racing the
        // dispatch (timeout, early exit, cancel) must settle immediately, not
        // queue behind the dispatch await.
        void done.then(settle)
        void (async (): Promise<void> => {
          try {
            await dispatcher.dispatch(composed, { readyTimeoutMs: READY_TIMEOUT_MS })
            // A completion (sentinel / clean exit) can land in the SAME event
            // batch as the echo that resolves the dispatch — the late running
            // status must never escape a settled segment (the engine fails
            // the run on post-segment driver emits).
            if (settled) return
            handle.setState('running')
            emit({ type: 'node-status', nodeId, status: 'running' })
          } catch (err) {
            const detail = err instanceof DispatchError
              ? err.message
              : `dispatch failed: ${String(err).slice(0, 160)}`
            fail(detail)
            void handle.kill()
          }
        })()
      })
    },
  }
}
