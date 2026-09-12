/**
 * In-flight run event buffer for renderer reattachment. Pure — Electron stays
 * in run-host.ts. A reloaded or retargeted renderer is replayed the already-
 * emitted host messages so it can observe and cancel the live run.
 */

import { Value } from '@sinclair/typebox/value'
import { HostMessage } from '../shared/contracts/protocol'

export interface RunEventBuffer {
  push(msg: unknown): void
  snapshot(): readonly unknown[]
  replay(send: (msg: unknown) => void): void
  clear(): void
}

export function createRunEventBuffer(): RunEventBuffer {
  const messages: unknown[] = []
  let currentRunId: string | null = null

  return {
    push(msg: unknown) {
      if (!Value.Check(HostMessage, msg)) return
      // Utility-only: the shutdown handshake never reaches the renderer.
      if ('kind' in msg && msg.kind === 'shutdown-ack') return
      if ('type' in msg && msg.type === 'run-started') {
        // A new run (different runId, or seq 1 of a run we are not already
        // buffering) replaces the previous attempt's events.
        if (currentRunId === null || msg.runId !== currentRunId) {
          messages.length = 0
          currentRunId = msg.runId
        }
      }
      messages.push(msg)
    },
    snapshot() {
      return messages.slice()
    },
    replay(send: (msg: unknown) => void) {
      for (const msg of messages.slice()) send(msg)
    },
    clear() {
      messages.length = 0
      currentRunId = null
    },
  }
}
