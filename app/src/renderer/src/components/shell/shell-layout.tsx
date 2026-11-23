import { useEffect, useState } from 'react'
import { initRunChannel } from '@/stores/run-store'
import { ptyStore } from '@/stores/pty-store'
import { getTerminalPool } from '@/features/execution/terminal-pool'
import { hydratePersistedState, watchPersistedState } from '@/stores/persistence'
import { studioStore } from '@/stores/studio-store'
import { IconRail } from './icon-rail'
import { TitleBar } from './title-bar'
import { CommandPalette } from './command-palette'
import { ReviewOverlay } from './review-overlay'
import { GraphView } from '@/features/graph/graph-view'
import { TimelineView } from '@/features/timeline/timeline-view'
import { ExecutionView } from '@/features/execution/execution-view'
import { StudioView } from '@/features/studio/studio-view'
import { MemoryView } from '@/features/memory/memory-view'
import { ChatView } from '@/features/chat/chat-view'
import { chatStore } from '@/stores/chat-store'
import type { TabId } from './tab-ids'

// Plain function component. `active` stays React state — navigation is not a store.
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
    studioStore.bindSession()
    chatStore.bind()
    // Persistence: hydrate on boot; the save watcher registers only AFTER
    // hydration resolves so a boot restore cannot race a save.
    let disposeWatch: (() => void) | undefined
    void hydratePersistedState().then(() => {
      disposeWatch = watchPersistedState()
    })
    return () => disposeWatch?.()
  }, [])

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <CommandPalette onNavigate={setActive} />
      <TitleBar onNavigate={setActive} />
      <div className="flex min-h-0 flex-1">
        <IconRail active={active} onNavigate={setActive} />
        <main role="tabpanel" data-testid="tab-panel" className="relative min-w-0 flex-1">
          <ReviewOverlay active={active} onNavigate={setActive} />
          {active === 'chat' ? (
            <ChatView onNavigate={setActive} />
          ) : active === 'graph' ? (
            <GraphView />
          ) : active === 'timeline' ? (
            <TimelineView />
          ) : active === 'execution' ? (
            <ExecutionView />
          ) : active === 'studio' ? (
            <StudioView />
          ) : (
            <MemoryView />
          )}
        </main>
      </div>
    </div>
  )
}
