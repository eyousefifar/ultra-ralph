import { observer } from 'mobx-react-lite'
import { Button } from '@/components/ui/button'
import { runStore } from '@/stores/run-store'
import { cn } from '@/lib/utils'
import type { TabId } from './tab-ids'

/** Stop while a run is in progress, Review while review is open, otherwise Run. */
export const RunControl = observer(function RunControl({ onNavigate }: { onNavigate: (tab: TabId) => void }) {
  const running = runStore.running
  const reviewOpen = runStore.reviewOpen
  const label = running ? 'Stop' : reviewOpen ? 'Review' : 'Run'
  const disabled = !running && !runStore.canRun
  const onClick = (): void => {
    if (running) {
      runStore.cancel()
      return
    }
    onNavigate('graph')
    if (!reviewOpen) runStore.start()
  }
  return (
    <Button
      data-testid="run-button"
      size="sm"
      disabled={disabled}
      title={
        running
          ? 'Stop the run'
          : reviewOpen
            ? 'Back to the graph'
            : runStore.canRun
              ? 'Review the run, then start it'
              : 'No run mode available: enable mock harness or configure a live CLI'
      }
      className={cn(
        'rounded-full px-4',
        running
          ? 'bg-status-red text-white hover:bg-status-red/90'
          : 'bg-status-green text-primary-foreground hover:bg-status-green/90 disabled:bg-status-green disabled:text-primary-foreground disabled:opacity-100',
      )}
      onClick={onClick}
    >
      {label}
    </Button>
  )
})
