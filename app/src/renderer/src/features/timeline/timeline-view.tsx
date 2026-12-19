import { observer } from 'mobx-react-lite'
import { runStore } from '@/stores/run-store'
import { statusWord } from '@/stores/run-rows'

// One row per agent. Not an event table. Replay is mock only.
export const TimelineView = observer(function TimelineView() {
  const rows = runStore.rows
  const focus = rows.find((row) => row.id === runStore.focusId) ?? rows[0]
  const live = runStore.transport === 'live'
  const replayName = rows.find((row) => row.id === runStore.replayFrom)?.label
  const showReplay = rows.length > 0 && runStore.phase !== 'review'

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[15px] font-semibold">Timeline</h2>
        {rows.length > 0 && (
          <span data-testid="tl-count" className="text-[12px] text-muted-foreground">
            {`${rows.length} ${rows.length === 1 ? 'agent' : 'agents'}`}
          </span>
        )}
      </div>

      {rows.length === 0 ? (
        <p data-testid="tl-empty" className="text-[13px] text-muted-foreground">
          {runStore.reviewOpen ? 'Waiting for review.' : 'No run yet. Press Run…'}
        </p>
      ) : (
        <div className="flex min-h-0 flex-1 gap-4">
          <div data-testid="timeline-rows" className="flex min-w-0 flex-1 flex-col gap-1 overflow-auto">
            {rows.map((row) => (
              <button
                key={row.id}
                type="button"
                data-testid={`handoff-row-${row.id}`}
                onClick={() => runStore.setFocus(row.id)}
                className={`rounded-lg border px-3 py-2 text-left ${row.id === focus?.id ? 'border-accent-ink' : 'border-border'}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[13px] font-medium">{row.label}</span>
                  <span
                    data-testid={`chip-${row.id}`}
                    data-status={row.status}
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] ${
                      row.status === 'ok'
                        ? 'border-status-green/50 text-status-green'
                        : row.status === 'failed'
                          ? 'border-status-red/50 text-status-red'
                          : row.status === 'running'
                            ? 'border-accent-ink/40 text-accent-ink'
                            : 'border-border text-muted-foreground'
                    }`}
                  >
                    {statusWord(row.status)}
                  </span>
                </div>
                <div className="truncate text-[11px] text-muted-foreground">{`${row.md} · ${row.agent}`}</div>
                <div className="truncate text-[12px]">{row.sentence}</div>
              </button>
            ))}
          </div>
          {focus && (
            <div className="w-[min(360px,40%)] overflow-auto rounded-lg border p-3">
              <p data-testid="tl-detail-sentence" className="text-[13px] font-medium">
                {focus.sentence}
              </p>
              <pre data-testid="tl-detail-body" className="mt-2 whitespace-pre-wrap text-[12px] text-muted-foreground">
                {focus.body}
              </pre>
            </div>
          )}
        </div>
      )}

      {showReplay && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-3">
          <label className="text-[12px]" htmlFor="replay-from">
            Replay
          </label>
          <select
            id="replay-from"
            data-testid="replay-from"
            disabled={live}
            className="rounded border bg-background px-2 py-1 text-[12px]"
            value={runStore.replayFrom ?? focus?.id ?? ''}
            onChange={(event) => runStore.setFocus(event.target.value)}
          >
            {rows.map((row) => (
              <option key={row.id} value={row.id}>
                {row.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            data-testid="replay-go"
            disabled={live}
            className="rounded-full border px-3 py-1 text-[12px] disabled:opacity-40"
            onClick={() => runStore.replay((document.getElementById('replay-from') as HTMLSelectElement | null)?.value ?? focus?.id ?? '')}
          >
            Replay
          </button>
          <p data-testid="replay-note" className="text-[12px] text-muted-foreground">
            {live
              ? 'A live run has no checkpoint to restart from.'
              : replayName
                ? `Replaying from ${replayName}. Agents after ${replayName} have not started.`
                : 'Mock fixture only. A live run has no checkpoint to restart from.'}
          </p>
        </div>
      )}
    </div>
  )
})
