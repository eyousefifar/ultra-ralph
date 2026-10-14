import type { RunEventT } from '../contracts/run'

import type { DriverEventT } from '../contracts/run'

export type DriverEvent = DriverEventT

/** What the ENGINE's emit admits: any contract event minus identity/sequence.
 *  The driver boundary (executeNode's wrapper) narrows this to DriverEvent. */
export type EmitInput = DistributiveOmit<RunEventT, 'seq' | 'at' | 'runId'>

/** Upstream payload delivered to a node: prior completed nodes in graph order. */
export type RunNodeInput = { from: string; text: string }

/**
 * Executes the graph one node at a time — the unit the app is built around
 * ("each node a headless coding-agent CLI call"). The engine orchestrates the
 * node order, refine-loop retries (attempt ≥ 2) and replay entry points; the
 * driver only executes a single node segment.
 *
 * `inputs` is every previously completed node's concatenated `node-log` text.
 * Optional so existing 4-arg drivers keep compiling; the engine always passes an array.
 */
export interface RunDriver {
  runNode(
    emit: (event: DriverEventT) => void,
    signal: AbortSignal,
    nodeId: string,
    attempt: number,
    inputs?: RunNodeInput[],
  ): Promise<void>
}

export type RunEngineState = 'idle' | 'running' | 'settled'

export interface RunEngineStats {
  /** Sequence of the last admitted event. Dense: only admitted events consume seqs. */
  lastSeq: number
  /** Host-observed acknowledgement horizon. */
  ackedThrough: number
  /** lastSeq − ackedThrough. */
  pending: number
  /** Log lines dropped under backpressure (inv.run.flow). Statuses/usage/finish are
   *  core events and are never dropped. */
  droppedLogs: number
  /** Unacked log lines currently holding window slots. */
  unackedWindow: number
  /** Admitted (= delivered) events. */
  delivered: number
  status: 'idle' | 'running' | 'ok' | 'failed' | 'cancelled'
}

export interface RunEngine {
  onEvent(handler: (event: RunEventT) => void): void
  /** One-shot. Resolves when the run settles; rejects if the driver itself failed.
   *  `fromNode` replays from that node: upstream nodes report `reused`. */
  start(options?: { fromNode?: string; completedNodes?: string[] }): Promise<void>
  /** Acknowledge delivery of all events up to `seq`, scoped to the given run. */
  ack(runId: string, seq: number): void
  /** Abort the driver; the run settles cancelled (idempotent). */
  cancel(): void
  stats(): RunEngineStats
  /** Host-side event admission OUTSIDE any driver segment (agent-bus: broker
   *  events like node-report / node-consult). Same dense-seq discipline as
   *  driver events — the engine owns every sequence. Admits through the cancel
   *  grace window (teardown statuses must still render) but never after
   *  settle. Throws on contract violation, like every emit path. */
  emitExternal(partial: EmitInput): boolean
}

export interface RunEngineOptions {
  runId?: string
  /** Unacked LOG lines before log admission is refused (inv.run.flow). Core events
   *  (statuses, usage, finished) are never dropped. */
  logWindow?: number
  /** After cancel(), how long a misbehaving driver may hold the run open (ms). */
  cancelGraceMs?: number
  now?: () => number
}

/** Distributive Omit: applies the omit per union member, preserving kind-specific inputs. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

