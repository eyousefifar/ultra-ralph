import { observer } from 'mobx-react-lite'
import { runStore } from '@/stores/run-store'

/** The four title-bar notices. Does not read token or cost getters. */
export const StatusChips = observer(function StatusChips() {
  return (
    <>
      {runStore.updateNotice && (
        <span data-testid="update-notice" className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
          Update available
        </span>
      )}
      {runStore.persistenceError !== '' && (
        <span
          data-testid="persistence-error"
          title={runStore.persistenceError}
          className="max-w-[16rem] truncate rounded-full border border-status-red/50 px-2 py-0.5 text-xs text-status-red"
        >
          {runStore.persistenceError}
        </span>
      )}
      {runStore.settledStatus === 'cancelled' && runStore.errorMessage === '' && (
        <span
          data-testid="run-cancelled"
          className="rounded-full border border-status-orange/50 px-2 py-0.5 text-xs text-status-orange"
        >
          Cancelled
        </span>
      )}
      {runStore.errorMessage !== '' && (
        <span
          data-testid="start-error"
          title={runStore.errorMessage}
          className="max-w-[16rem] truncate rounded-full border border-status-red/50 px-2 py-0.5 text-xs text-status-red"
        >
          {runStore.errorMessage}
        </span>
      )}
    </>
  )
})
