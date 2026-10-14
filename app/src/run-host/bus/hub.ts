import { Value } from '@sinclair/typebox/value'
import { UltraReportArgs, type UltraReportArgsT } from '../../shared/contracts/bus'

/**
 * Report registry shared by the bus broker and the drivers (agent-bus, E1).
 * The broker delivers ultra_report payloads; whichever driver owns the keyed
 * segment (a scheduled node, or an ephemeral consult) awaits its key.
 *
 * Key conventions: scheduled nodes `node:<nodeId>`, consults `consult:<n>`.
 *
 * First-report-wins: a second ultra_report for the same key is refused (the
 * caller gets a tool error and can correct course) — one node, one verdict.
 */
export interface BusReport {
  summary: string
  data?: unknown
}

export interface BusHub {
  /** Idempotent: registers (or keeps) the waiter slot for a key. */
  register(key: string): void
  /** Resolve a registered waiter. Returns false when the key already has a
   *  report (duplicate) or was never registered. */
  deliver(key: string, report: BusReport): boolean
  /** Wait for a report; resolves null when the run tears the hub down first. */
  wait(key: string): Promise<BusReport | null>
  /** Peek without waiting (settle-path arbitration). */
  peek(key: string): BusReport | null
  /** Drop everything — unresolved waiters resolve null (run cancelled/settled). */
  dispose(): void
  /** Validate raw tool arguments into a BusReport; null when the payload is malformed. */
  parse(args: unknown): UltraReportArgsT | null
}

export function createBusHub(): BusHub {
  const waiters = new Map<string, Array<(report: BusReport | null) => void>>()
  const reports = new Map<string, BusReport>()

  return {
    register(key) {
      if (!waiters.has(key)) waiters.set(key, [])
    },
    deliver(key, report) {
      if (reports.has(key)) return false
      reports.set(key, report)
      const queue = waiters.get(key) ?? []
      waiters.set(key, [])
      for (const wake of queue) wake(report)
      return true
    },
    wait(key) {
      const existing = reports.get(key)
      if (existing !== undefined) return Promise.resolve(existing)
      return new Promise((resolve) => {
        const queue = waiters.get(key) ?? []
        queue.push(resolve)
        waiters.set(key, queue)
      })
    },
    peek(key) {
      return reports.get(key) ?? null
    },
    dispose() {
      const all = [...waiters.values()].flat()
      waiters.clear()
      for (const wake of all) wake(null)
    },
    parse(args) {
      if (typeof args !== 'object' || args === null) return null
      if (!Value.Check(UltraReportArgs, args)) return null
      return args as UltraReportArgsT
    },
  }
}
