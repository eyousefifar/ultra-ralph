import fs from 'node:fs'
import path from 'node:path'
import { Value } from '@sinclair/typebox/value'
import { UltraConsultArgs, type UltraConsultArgsT } from '../../shared/contracts/bus'

/**
 * Consult lifecycle (agent-bus, E3): the machinery behind the ultra_consult
 * tool. A consult is an EPHEMERAL sibling session — it consumes none of the
 * target node's scheduled run and contributes nothing to the graph payload
 * flow; its result belongs to the caller alone (tool result + a result file
 * in the caller's workspace).
 *
 * Depth law: consult segments run with role `consult` — the bridge advertises
 * only ultra_report and the broker refuses ultra_consult on consult
 * connections. Recursion is impossible by construction, not by counting.
 *
 * Caps (fail as tool errors the agent can read and retry around):
 * - 1 active consult per caller (a caller is blocked on its tool call anyway —
 *   this closes concurrent calls racing inside one harness turn)
 * - N concurrent per run (default 2 — PTY fan-out stays operator-watchable)
 * - a total per-run budget (default 24) so a runaway orchestrator dies young
 */
export const DEFAULT_CONSULT_LIMITS: {
  concurrent: number
  perCaller: number
  total: number
  timeoutMs: number
} = {
  concurrent: 2,
  perCaller: 1,
  total: 24,
  timeoutMs: 15 * 60_000,
}

/** Consult errors surface verbatim as MCP tool errors (isError). */
export class ConsultError extends Error {}

export interface ConsultSegmentRequest {
  consultId: string
  /** Target node id — the run-host resolves route/workspace/agent from it. */
  nodeId: string
  prompt: string
  busKey: string
  timeoutMs: number
  signal: AbortSignal
  /** Fires once the consultee PTY exists — the `running` event carries its session. */
  onSpawned: (sessionId: string) => void
}

export interface ConsultSegmentResult {
  /** Tool-result text: the report summary, or the file payload capped. */
  summary: string
  data?: unknown
  /** Full payload for the caller-workspace result file. */
  full: string
  via: 'bus' | 'file'
}

export interface ConsultOutcome {
  consultId: string
  summary: string
  data?: unknown
  resultFile: string
}

export interface ConsultManagerOptions {
  runId: string
  /** Spawn the consultee PTY segment (run-host wiring; see main.ts). */
  segment(req: ConsultSegmentRequest): Promise<ConsultSegmentResult>
  /** Absolute path of a node's workspace — consult result files land in the CALLER's. */
  callerWorkspace(nodeId: string): string
  emitExternal(event: Record<string, unknown>): boolean
  limits?: Partial<{
    concurrent: number
    perCaller: number
    total: number
    timeoutMs: number
  }>
}

export interface ConsultManager {
  /** `consultId` is allocated by the BROKER (one id shared by events, the
   *  bridge's hello ref, the bus report key and the result file). Throws
   *  ConsultError when the id was already used (caller bug). */
  consult(callerNodeId: string, args: UltraConsultArgsT, signal: AbortSignal, consultId: string): Promise<ConsultOutcome>
  activeCount(): number
  /** Cancel every active consult (run settled): pending tool calls wake with an error. */
  dispose(): void
}

export function parseConsultArgs(args: unknown): UltraConsultArgsT | null {
  if (typeof args !== 'object' || args === null) return null
  if (!Value.Check(UltraConsultArgs, args)) return null
  return args as UltraConsultArgsT
}

/** The consultee's prompt: the question, then optional context. Protocol
 *  suffixes are appended by the driver (same disclosure as scheduled runs). */
export function composeConsultPrompt(question: string, context: string | undefined): string {
  return context === undefined ? question : `${question}\n\n--- context from the caller ---\n${context}`
}

const RESULT_SUMMARY_CAP = 8_000

export function createConsultManager(options: ConsultManagerOptions): ConsultManager {
  const limits = { ...DEFAULT_CONSULT_LIMITS, ...options.limits }
  let total = 0
  const usedIds = new Set<string>()
  const active = new Map<string, { caller: string; cancel: () => void }>()

  function emitConsult(
    consultId: string,
    nodeId: string,
    agent: string,
    status: 'running' | 'ok' | 'failed' | 'cancelled',
    question: string,
    extra: { childSessionId?: string; detail?: string } = {},
  ): void {
    options.emitExternal({
      type: 'node-consult',
      consultId,
      nodeId,
      agent,
      status,
      question,
      ...(extra.childSessionId !== undefined ? { childSessionId: extra.childSessionId } : {}),
      ...(extra.detail !== undefined ? { detail: extra.detail } : {}),
    })
  }

  return {
    async consult(callerNodeId, args, signal, consultId) {
      if (signal.aborted) throw new ConsultError('the run has ended — consult refused')
      if (total >= limits.total) throw new ConsultError(`consult budget exhausted for this run (${limits.total} total)`)
      if (usedIds.has(consultId)) throw new ConsultError('internal: duplicate consult id')
      const callerActive = [...active.values()].filter((c) => c.caller === callerNodeId).length
      if (callerActive >= limits.perCaller) throw new ConsultError('this node already has a consult in flight')
      if (active.size >= limits.concurrent) throw new ConsultError(`run consult limit reached (${limits.concurrent} concurrent)`)
      total += 1
      usedIds.add(consultId)

      let cancelSegment: (() => void) | null = null
      const cancelledLocally = new Promise<null>((resolve) => {
        cancelSegment = () => resolve(null)
      })
      active.set(consultId, { caller: callerNodeId, cancel: () => cancelSegment?.() })

      let sessionId: string | null = null
      let spawnResolve: ((id: string) => void) | null = null
      const onSpawn = new Promise<string>((resolve) => {
        spawnResolve = resolve
      })
      /** A terminal consult event was already emitted (cancelled) — the catch
       *  must not add a contradictory `failed` on top of it. */
      let threwTerminal = false

      try {
        const request: ConsultSegmentRequest = {
          consultId,
          nodeId: args.agent,
          prompt: composeConsultPrompt(args.question, args.context),
          busKey: `consult:${consultId}`,
          timeoutMs: limits.timeoutMs,
          signal,
          onSpawned: (id) => {
            sessionId = id
            spawnResolve?.(id)
          },
        }
        void onSpawn.then((id) => {
          if (signal.aborted) return
          emitConsult(consultId, callerNodeId, args.agent, 'running', args.question, { childSessionId: id })
        })

        const result = await Promise.race([
          options.segment(request),
          cancelledLocally,
        ])
        if (result === null) {
          emitConsult(consultId, callerNodeId, args.agent, 'cancelled', args.question, {
            ...(sessionId !== null ? { childSessionId: sessionId } : {}),
            detail: 'run cancelled',
          })
          threwTerminal = true
          throw new ConsultError('consult cancelled — the run has ended')
        }
        const callerWs = options.callerWorkspace(callerNodeId)
        const resultFile = path.join(callerWs, `${consultId}.md`)
        try {
          fs.mkdirSync(path.dirname(resultFile), { recursive: true })
          fs.writeFileSync(resultFile, result.full)
        } catch (err) {
          throw new ConsultError(`consult result file could not be written: ${String(err instanceof Error ? err.message : err).slice(0, 120)}`)
        }
        emitConsult(consultId, callerNodeId, args.agent, 'ok', args.question, {
          ...(sessionId !== null ? { childSessionId: sessionId } : {}),
        })
        return {
          consultId,
          summary: result.summary.slice(0, RESULT_SUMMARY_CAP),
          ...(result.data !== undefined ? { data: result.data } : {}),
          resultFile,
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        if (!threwTerminal) {
          emitConsult(consultId, callerNodeId, args.agent, 'failed', args.question, {
            ...(sessionId !== null ? { childSessionId: sessionId } : {}),
            detail: detail.slice(0, 300),
          })
        }
        throw err instanceof ConsultError ? err : new ConsultError(`consult failed: ${detail.slice(0, 200)}`)
      } finally {
        active.delete(consultId)
      }
    },
    activeCount() {
      return active.size
    },
    dispose() {
      for (const [, entry] of active) entry.cancel()
    },
  }
}
