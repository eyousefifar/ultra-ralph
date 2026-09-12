import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Value } from '@sinclair/typebox/value'
import { Type, type Static } from '@sinclair/typebox'
import type { RunDriver } from '../shared/run-host/run-engine'
import { assertAllowedCwd } from './spawn-cwd'

/**
 * Engine host CLI driver (inv.row17): spawns the node's headless coding-agent
 * CLI per node and speaks the NDJSON JSON contract over stdio
 * (docs/platform/engine-and-skills.md). Timeout expires → kill → node failed
 * (`timed out`); missing executable (ENOENT / path that does not exist) →
 * `executable not found`; CLI crash (non-zero exit) → `provider failed`;
 * cancel kills through the abort signal and the run settles cancelled.
 *
 * Wire contract (one JSON object per stdout line, emitted by the CLI):
 *   {"type":"status","status":"running|ok|failed"}
 *   {"type":"log","level":"info|warn|error","line":"…"}
 *   {"type":"usage","tokens":N,"costUsd":X}
 *   {"type":"result","score":N}
 * The driver writes one task line to the CLI's stdin:
 *   {"type":"task","nodeId":"…","attempt":n,"prompt":"…"}
 *   plus `"model"` when the node has a non-empty selected model,
 *   plus `"inputs"` when upstream payloads are non-empty.
 *
 * Process-tree law (P8 review r2): every failure path — protocol violation,
 * timeout, abort, crash — terminates the CLI's whole process group, and the
 * TERM→KILL escalation survives the leader's exit so TERM-ignoring
 * grandchildren are reaped too.
 */

const CliEvent = Type.Union([
  Type.Object(
    {
      type: Type.Literal('status'),
      status: Type.Union([Type.Literal('queued'), Type.Literal('running'), Type.Literal('ok'), Type.Literal('failed')]),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('log'),
      level: Type.Union([Type.Literal('info'), Type.Literal('warn'), Type.Literal('error')]),
      line: Type.String({ minLength: 1, maxLength: 2000 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('usage'),
      tokens: Type.Integer({ minimum: 0, maximum: 1e9 }),
      costUsd: Type.Number({ minimum: 0, maximum: 1e6 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal('result'),
      score: Type.Number({ minimum: 0, maximum: 10 }),
    },
    { additionalProperties: false },
  ),
])

type CliEventT = Static<typeof CliEvent>

export interface CliDriverOptions {
  command: string
  args: string[]
  /** Task text for a node — the compiled prompt (inv.row16 artifact). */
  prompts: (nodeId: string) => string
  /** Provider model for a node. Non-empty values are passed as `--model` and on the task. */
  models?: (nodeId: string) => string
  /** Hard per-node wall clock; expiry kills the process and fails the node. */
  timeoutMs?: number
  /** Node workspace: materialized skills live here; the CLI starts here. */
  cwd?: string
  /** Required when cwd is set. cwd must realpath-equal or nest inside this root. */
  workspaceRoot?: string
}

/** An incomplete NDJSON line longer than this kills the CLI: a runaway line
 *  must never exhaust the host (bounded framer, P8 review). */
const MAX_LINE_BYTES = 64 * 1024

function commandLooksLikePath(command: string): boolean {
  return path.isAbsolute(command) || command.includes('/') || command.includes('\\')
}

function executableNotFound(command: string): Error {
  return new Error(`cli-driver: executable not found: ${command}`)
}

function providerFailed(code: number | string | null, details: string): Error {
  return new Error(`cli-driver: provider failed (exit code ${code})${details}`)
}

export function createCliDriver(options: CliDriverOptions): RunDriver {
  const { command, args, prompts, models, timeoutMs = 120_000, cwd, workspaceRoot } = options
  return {
    runNode(emit, signal, nodeId, attempt, inputs = []) {
      if (cwd !== undefined) {
        if (workspaceRoot === undefined) {
          throw new Error('cli-driver: cwd requires workspaceRoot')
        }
        assertAllowedCwd(workspaceRoot, cwd)
      }
      // A filesystem path that does not exist must not spawn a child.
      if (commandLooksLikePath(command) && !fs.existsSync(command)) {
        return Promise.reject(executableNotFound(command))
      }
      const model = (models?.(nodeId) ?? '').trim()
      const spawnArgs = model ? [...args, '--model', model] : args
      return new Promise<void>((resolve, reject) => {
        let settled = false
        let timedOut = false
        let aborted = false
        let sawTerminalOk = false
        let lastStatus: string | null = null
        let stderrTail = ''
        let killEscalation: NodeJS.Timeout | null = null
        // Own process group: TERM/KILL can take the CLI's whole subtree.
        const child: ChildProcess = spawn(command, spawnArgs, { stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', cwd })

        const settle = (err?: Error): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          // R5-02: detach from the run-wide abort signal — when a LATER node is
          // cancelled, this (already-settled) invocation must not signal its
          // old group: the PID may have been reused by an unrelated process.
          signal.removeEventListener('abort', onAbort)
          // On success every group member is already gone; on failure keep the
          // escalation armed — a TERM-ignoring grandchild must still be reaped
          // even though the leader's exit already settled this promise.
          if (!err && killEscalation) {
            clearTimeout(killEscalation)
            killEscalation = null
          }
          err ? reject(err) : resolve()
        }

        const killTree = (sig: NodeJS.Signals): void => {
          if (child.pid === undefined) return
          try {
            if (process.platform !== 'win32') process.kill(-child.pid, sig)
            else child.kill(sig)
          } catch {
            child.kill(sig)
          }
        }

        /** True when the process group has no live members left. */
        const groupGone = (): boolean => {
          if (child.pid === undefined || process.platform === 'win32') return true
          try {
            process.kill(-child.pid, 0)
            return false
          } catch {
            return true // ESRCH: nobody left in the group
          }
        }

        /**
         * Failure barrier (P8 review r3): the error is delivered only after
         * the group has been reaped (bounded poll) — a settled run must never
         * leave TERM-ignoring subprocesses behind, and the host's overlap
         * guard must not admit a new engine while reaping is in flight. The
         * FIRST failure claims the diagnostic: the SIGKILL sweep's own close
         * event must not mask the original cause (contract violation, crash…)
         * with "killed by signal".
         */
        let failErr: Error | null = null
        const failAfterReap = (err: Error): void => {
          if (failErr === null) failErr = err
          if (settled) return
          killTree('SIGKILL')
          const deadline = Date.now() + 500
          const poll = (): void => {
            if (settled) return
            if (groupGone() || Date.now() >= deadline) {
              if (failErr !== null) settle(failErr)
              return
            }
            setTimeout(poll, 50)
          }
          poll()
        }

        /**
         * Success barrier (P8 review r4): an ok verdict must not leave
         * same-group descendants alive in the node workspace. The leader chose
         * to exit; everything it spawned in its group is swept before the run
         * settles. (Truly detached daemons escape by design — they left the
         * group on purpose.)
         */
        const sweepAfterOk = (): void => {
          if (settled) return
          if (groupGone()) {
            settle()
            return
          }
          killTree('SIGKILL')
          const deadline = Date.now() + 500
          const poll = (): void => {
            if (settled) return
            if (groupGone() || Date.now() >= deadline) {
              settle()
              return
            }
            setTimeout(poll, 50)
          }
          poll()
        }

        /** Every failure path terminates the group before settling. */
        const failAndTerminate = (err: Error): void => {
          if (settled) return
          failAfterReap(err)
        }

        child.on('error', (err) => {
          const errno = (err as NodeJS.ErrnoException).code
          if (errno === 'ENOENT') {
            failAndTerminate(executableNotFound(command))
            return
          }
          failAndTerminate(err instanceof Error ? err : new Error(String(err)))
        })

        /** No event may leak past a settled run. */
        const emitLive: typeof emit = (evt) => {
          if (!settled) emit(evt)
        }

        const timer = setTimeout(() => {
          timedOut = true
          killTree('SIGKILL')
        }, timeoutMs)

        const onAbort = (): void => {
          aborted = true
          killTree('SIGTERM')
          killEscalation = setTimeout(() => killTree('SIGKILL'), 1_000)
        }
        signal.addEventListener('abort', onAbort, { once: true })

        let stdinError: Error | null = null
        if (child.stdin) {
          try {
            const prompt = prompts(nodeId)
            const task: {
              type: 'task'
              nodeId: string
              attempt: number
              prompt: string
              model?: string
              inputs?: Array<{ from: string; text: string }>
            } = model
              ? { type: 'task', nodeId, attempt, prompt, model }
              : { type: 'task', nodeId, attempt, prompt }
            if (inputs.length > 0) task.inputs = inputs
            child.stdin.write(JSON.stringify(task) + '\n')
            child.stdin.end()
          } catch {
            failAndTerminate(new Error('cli-driver: failed to write the task line'))
            return
          }
          // R9-03: a CLI that never read its stdin makes the buffered task
          // write fail with EPIPE. The close handler turns this into a node
          // failure — an ok from a CLI that never received its task is a false
          // success, not a crash of the driver.
          child.stdin.on('error', (err) => {
            stdinError = err
          })
        }

        // bounded stderr drain: kept as diagnostics, never allowed to block
        child.stderr!.on('data', (chunk: Buffer) => {
          stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2_000)
        })

        const handleLine = (raw: string): void => {
          const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
          if (line.trim() === '') return
          let evt: unknown
          try {
            evt = JSON.parse(line)
          } catch {
            failAndTerminate(new Error('cli-driver: malformed NDJSON line from CLI'))
            return
          }
          if (!Value.Check(CliEvent, evt)) {
            failAndTerminate(new Error('cli-driver: CLI event violates the contract'))
            return
          }
          const cli = evt as CliEventT
          if (cli.type === 'status') {
            // R9-04: a terminal status is terminal. `ok -> running -> exit 0`
            // used to resolve as ok — the last status is what counts, and any
            // status AFTER a terminal one violates the wire contract.
            if (lastStatus === 'ok' || lastStatus === 'failed') {
              failAndTerminate(new Error(`cli-driver: CLI sent status "${cli.status}" after terminal "${lastStatus}"`))
              return
            }
            lastStatus = cli.status
            if (cli.status === 'ok') sawTerminalOk = true
            emitLive({ type: 'node-status', nodeId, status: cli.status })
          } else if (cli.type === 'log') {
            emitLive({ type: 'node-log', nodeId, level: cli.level, line: cli.line })
          } else if (cli.type === 'usage') {
            emitLive({ type: 'node-usage', nodeId, tokens: cli.tokens, costUsd: cli.costUsd })
          } else {
            emitLive({ type: 'node-result', nodeId, score: cli.score })
          }
        }

        // Bounded NDJSON framer: only the INCOMPLETE line is subject to the
        // cap — a burst of many valid short lines in one chunk is normal
        // traffic, not an attack (P8 review r2). CRLF frames are lines too.
        // Byte-accurate FATAL decoding (P8 review r3/r9): a stream chunk may
        // split a multibyte character (held until complete), but genuinely
        // malformed bytes are protocol garbage and fail the node — silent
        // U+FFFD rewriting once certified corrupted evidence as valid.
        const decoder = new TextDecoder('utf-8', { fatal: true })
        let lineBuf = ''
        child.stdout!.on('data', (chunk: Buffer) => {
          if (settled) return
          try {
            lineBuf += decoder.decode(chunk, { stream: true })
          } catch {
            failAndTerminate(new Error('cli-driver: malformed UTF-8 in CLI output'))
            return
          }
          let nl = lineBuf.indexOf('\n')
          while (nl !== -1) {
            handleLine(lineBuf.slice(0, nl))
            if (settled) return
            lineBuf = lineBuf.slice(nl + 1)
            nl = lineBuf.indexOf('\n')
          }
          if (Buffer.byteLength(lineBuf, 'utf8') > MAX_LINE_BYTES) {
            failAndTerminate(new Error('cli-driver: NDJSON line exceeds 64 kB — output unbounded'))
          }
        })

        // 'close' fires after stdio has flushed — exit alone can lose buffered
        // events. An empty exit-0 run (no terminal ok) is a failed node.
        child.on('close', (code, signalName) => {
          clearTimeout(timer)
          // the leader is gone: whatever TERM grace was armed is moot — the
          // rest of the group gets swept by failAfterReap's group KILL
          if (killEscalation) {
            clearTimeout(killEscalation)
            killEscalation = null
          }
          // R4-04: flush the decoder and reject an unterminated final line —
          // NDJSON is newline-delimited; a truncated tail must not be silently
          // accepted (and its bytes must not leak into a later line).
          try {
            lineBuf += decoder.decode() // final flush; throws if bytes are incomplete
          } catch {
            failAfterReap(new Error('cli-driver: malformed UTF-8 in CLI output'))
            return
          }
          const residual = lineBuf.replace(/\r$/, '')
          if (residual.trim() !== '') {
            failAfterReap(new Error('cli-driver: unterminated NDJSON tail from CLI'))
            return
          }
          // R9-03: the CLI never actually received its task — an ok is a lie
          if (stdinError) {
            failAfterReap(new Error(`cli-driver: task delivery failed (${(stdinError as NodeJS.ErrnoException).code ?? 'error'})`))
            return
          }
          const details = stderrTail ? `: ${stderrTail.slice(-200)}` : ''
          if (timedOut) {
            failAfterReap(new Error(`cli-driver: node timed out after ${timeoutMs}ms${details}`))
            return
          }
          if (aborted) {
            failAfterReap(new Error(`cli-driver: CLI exited during cancellation${details}`))
            return
          }
          if (signalName) {
            failAfterReap(new Error(`cli-driver: killed by signal ${signalName}${details}`))
            return
          }
          if (code !== 0) {
            failAfterReap(providerFailed(code, details))
            return
          }
          // a clean exit without a terminal ok is a silent success lie
          if (!sawTerminalOk) {
            failAfterReap(new Error(`cli-driver: CLI ended without an ok status${details}`))
            return
          }
          sweepAfterOk()
        })
      })
    },
  }
}

/** The RunDriver contract this module satisfies (re-exported for callers). */
