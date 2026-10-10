import { useEffect, useState } from 'react'
import { initRunChannel } from '@/stores/run-store'
import { ptyStore } from '@/stores/pty-store'
import { getTerminalPool } from '@/features/execution/terminal-pool'
import { hydratePersistedState, watchPersistedState } from '@/stores/persistence'
import { EmptyState } from './empty-state'
import { IconRail } from './icon-rail'
import { TitleBar } from './title-bar'
import { CommandPalette } from './command-palette'
import { GraphView } from '@/features/graph/graph-view'
import { TimelineView } from '@/features/timeline/timeline-view'
import { ExecutionView } from '@/features/execution/execution-view'
import { StudioView } from '@/features/studio/studio-view'
import { ForgeView } from '@/features/forge/forge-view'
import { MemoryView } from '@/features/memory/memory-view'
import { SystemView } from '@/features/system/system-view'
import { RunReviewSheet } from '@/features/graph/run-review-sheet'
import { runStore } from '@/stores/run-store'
import { observer } from 'mobx-react-lite'

// Observer island: shell-layout itself is plain React state; the review sheet
// reacts to run-store observables on its own (frame 3, run-review).
const ReviewOverlay = observer(function ReviewOverlay() {
  if (!runStore.reviewOpen) return null
  const info = runStore.reviewInfo()
  return (
    <RunReviewSheet
      graphLabel={info.label}
      graphVersion={info.version}
      cards={info.cards}
      nodeBudgets={info.budgets}
      gates={info.gates}
      live={info.live}
      packs={info.packs}
      compiled={info.compiled}
      checkpointNote={info.checkpointNote}
      onConfirm={() => runStore.confirmRun()}
      onCancel={() => runStore.cancelReview()}
    />
  )
})
import type { TabId } from './tab-ids'

// Local React state suffices while no engine owns navigation truth; P3 keeps
// navigation local, P4/P5 move run state into the MobX stores.
export function ShellLayout() {
  const [active, setActive] = useState<TabId>('graph')
  useEffect(() => {
    initRunChannel()
    // PTY sessions start flowing the moment a live run starts — the store and
    // the byte pool must subscribe at shell mount, NOT at Execution-tab mount,
    // or the first session's notices (and its ring) are gone before the tab
    // ever opens. Both init()s are idempotent.
    ptyStore.init()
    getTerminalPool().init()
    // Persistence (inv.row18): hydrate on boot; the save watcher registers only
    // AFTER hydration resolves — starting it earlier would race the restore and
    // watch a half-hydrated state (P8 review r2).
    let disposeWatch: (() => void) | undefined
    void hydratePersistedState().then(() => {
      disposeWatch = watchPersistedState()
    })
    return () => disposeWatch?.()
  }, [])

  // Frame 8: System Shape is a STANDALONE architecture sheet — the design
  // authors it without the app chrome (no titlebar/tabs/rail), so when active
  // it replaces the shell entirely (outcome-1 image review r8).
  if (active === 'system') {
    return (
      <div className="flex h-full flex-col bg-background text-foreground">
        <CommandPalette onNavigate={setActive} />
        <SystemView />
        <button
          data-testid="system-back"
          onClick={() => setActive('graph')}
          className="fixed bottom-3 right-4 rounded-full border bg-card px-3 py-1 text-[11px] text-muted-foreground hover:text-foreground"
        >
          ← back to the cockpit
        </button>
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <CommandPalette onNavigate={setActive} />
      <TitleBar active={active} onNavigate={setActive} />
      <div className="flex min-h-0 flex-1">
        <IconRail active={active} onNavigate={setActive} />
        <main role="tabpanel" data-testid="tab-panel" className="relative min-w-0 flex-1">
          <ReviewOverlay />
          {active === 'graph' ? (
            <GraphView />
          ) : active === 'timeline' ? (
            <TimelineView />
          ) : active === 'execution' ? (
            <ExecutionView />
          ) : active === 'studio' ? (
            <StudioView />
          ) : active === 'forge' ? (
            <ForgeView />
          ) : active === 'memory' ? (
            <MemoryView />
          ) : active === 'system' ? (
            <SystemView />
          ) : (
            <EmptyState surface={active} />
          )}
        </main>
      </div>
    </div>
  )
}
