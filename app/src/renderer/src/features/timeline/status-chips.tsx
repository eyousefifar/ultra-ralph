import { observer } from 'mobx-react-lite'

export interface ChipSpec {
  nodeId: string
  status: string
  /** Refine-loop attempt (inv.row6); 1 for unstamped events. */
  attempt?: number
}

// Per-node lifecycle chips, fed by the live event stream.
export const StatusChips = observer(function StatusChips({ statuses }: { statuses: ChipSpec[] }) {
  return (
    <div className="flex items-center gap-2">
      {statuses.map(({ nodeId, status, attempt }) => (
        <span
          key={nodeId}
          data-testid={`chip-${nodeId}`}
          data-status={status}
          className={`rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${
            status === 'running'
              ? 'border-accent-ink text-accent-ink'
              : status === 'ok'
                ? 'border-status-green text-status-green'
                : status === 'failed'
                  ? 'border-status-red text-status-red'
                  : 'text-muted-foreground'
          }`}
        >
          {nodeId} · {status}
          {attempt !== undefined && attempt > 1 ? ` · a${attempt}` : ''}
        </span>
      ))}
    </div>
  )
})
