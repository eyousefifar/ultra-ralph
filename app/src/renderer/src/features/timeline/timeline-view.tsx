import { observer } from 'mobx-react-lite'
import { useLayoutEffect, useRef, useState } from 'react'
import { runStore } from '@/stores/run-store'
import { MAX_GATE_ATTEMPTS } from '@shared/contracts/run'
import { StatusChips } from './status-chips'
import { replayEligibleNodes } from './replay-eligibility'
import { LogTable } from './log-table'

// P5 Run Timeline: status chips per node + virtualized log lines (TanStack Virtual)
// + the eval-gate verdict and the replay control. The full event stream lives in
// the store; only the visible window renders. While the reader is parked at the
// tail, new lines keep the tail in view.
export const TimelineView = observer(function TimelineView() {
  const followTail = useRef(true)
  const [replayFrom, setReplayFrom] = useState('')
  const logLines = runStore.logLines
  // Derived per render — nodeStatus/attempts are mutated in place, so a useMemo
  // here would freeze the chips at their first snapshot (P4 review).
  const chips = Object.entries(runStore.nodeStatus).map(([nodeId, status]) => ({
    nodeId,
    status,
    attempt: runStore.attempts[nodeId] ?? 1,
  }))
  const gate = runStore.gate
  const currentRunId = runStore.currentRunId
  // a gate-blocked node — and anything between it and its checker — is not a
  // legal replay target (the engine refuses both: they would bypass the gate)
  const certified = runStore.canReplay
  const replayable = replayEligibleNodes(
    Object.keys(runStore.nodeStatus),
    Object.values(runStore.gateVerdicts),
    certified,
  )
  const gateFailedTerminal = runStore.settledStatus === 'failed'
  const gateLabel = gate
    ? gate.passed
      ? `gate ${gate.score}/${gate.threshold} ✓`
      : gateFailedTerminal
        ? `gate ${gate.score}/${gate.threshold} ✗ · ${gate.blocks} blocked`
        : runStore.settledStatus === 'cancelled'
          ? `gate ${gate.score}/${gate.threshold} · run cancelled`
          : `gate ${gate.score}/${gate.threshold} ✗ · retry ${gate.attempt}/${MAX_GATE_ATTEMPTS}`
    : null

  // Tail-follow re-anchors on streaming, on settlement (the replay footer changes
  // the viewport), and on a freshly adopted run (P5 review).
  const lastRunRef = useRef(currentRunId)
  useLayoutEffect(() => {
    if (lastRunRef.current !== currentRunId) {
      lastRunRef.current = currentRunId
      followTail.current = true
    }
  }, [logLines.length, runStore.finished, currentRunId])

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b px-3 py-2">
        <span className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Run log</span>
        <StatusChips statuses={chips} />
        {runStore.settledStatus === 'cancelled' && runStore.errorMessage === '' && (
          <span data-testid="run-cancelled" className="text-[12px] text-status-orange">
            Cancelled
          </span>
        )}
        {runStore.errorMessage !== '' && (
          <span data-testid="run-error" className="text-[12px] text-status-red">
            {runStore.errorMessage}
          </span>
        )}
        {gateLabel && (
          <span
            data-testid="gate-chip"
            data-passed={gate?.passed ? 'true' : 'false'}
            className={`rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${
              gate?.passed
                ? 'border-status-green text-status-green'
                : gateFailedTerminal
                  ? 'border-status-red text-status-red'
                  : 'border-status-orange text-status-orange'
            }`}
          >
            {gateLabel}
          </span>
        )}
        {/* Agent-bus consults (docs/platform/agent-bus.md): one chip per consult,
            nested under its caller — the consultee PTY itself lives in Execution. */}
        {Object.entries(runStore.consults).map(([consultId, consult]) => (
          <span
            key={consultId}
            data-testid={`consult-chip-${consultId}`}
            data-status={consult.status}
            className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${
              consult.status === 'ok'
                ? 'border-status-green text-status-green'
                : consult.status === 'running'
                  ? 'border-status-orange text-status-orange'
                  : 'border-status-red text-status-red'
            }`}
          >
            ↳ {consult.nodeId}→{consult.agent} · {consult.status}
          </span>
        ))}
        <span className="ml-auto font-mono text-[11px] text-muted-foreground">
          {logLines.length} lines · dropped {runStore.dropped}
        </span>
      </div>
      {runStore.history.length > 0 && (
        <div data-testid="run-history" className="flex flex-wrap gap-1 border-b px-3 py-1.5 text-[11px]">
          {runStore.history.map((r) => (
            <span
              key={r.runId}
              data-testid={`run-history-${r.runId}`}
              className="rounded-full border px-2 py-0.5 font-mono text-muted-foreground"
            >
              {r.runId} · {r.status} · {r.totalTokens.toLocaleString('en-US')} tok
            </span>
          ))}
        </div>
      )}
      {logLines.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <p className="text-[13px] text-muted-foreground">
            No log lines yet — press Run ▶ to stream the mock graph.
          </p>
        </div>
      ) : (
        <LogTable lines={logLines} followTailRef={followTail} />
      )}
      {runStore.finished && !runStore.running && (
        <div className="flex items-center gap-2 border-t px-3 py-2">
          {runStore.canPublish === false && (
            <span data-testid="publish-blocked" className="text-[12px] text-status-red">
              Publish blocked
            </span>
          )}
          <button
            type="button"
            data-testid="apply-workspace"
            disabled={!runStore.retainedWorkspace}
            onClick={() => runStore.applyWorkspace()}
            className="rounded-md border px-2 py-1 text-[12px] disabled:opacity-50"
          >
            Apply
          </button>
          <span className="text-[11px] text-muted-foreground">retained diff · apply is explicit</span>
          {certified && (
            <>
              <span className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Replay from</span>
              <select
                data-testid="replay-select"
                value={replayFrom}
                onChange={(e) => setReplayFrom(e.target.value)}
                className="rounded-md border bg-transparent px-2 py-1 text-[12px]"
              >
                <option value="">pick a node…</option>
                {replayable.map((nodeId) => (
                  <option key={nodeId} value={nodeId}>
                    {nodeId}
                  </option>
                ))}
              </select>
              <button
                data-testid="replay-button"
                disabled={!replayFrom}
                onClick={() => replayFrom && runStore.replay(replayFrom)}
                className="rounded-md border px-2 py-1 text-[12px] disabled:opacity-50"
              >
                Replay ▸
              </button>
              <span className="text-[11px] text-muted-foreground">upstream nodes reuse their checkpoint</span>
            </>
          )}
        </div>
      )}
    </div>
  )
})
