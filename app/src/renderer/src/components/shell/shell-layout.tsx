import { Suspense, lazy, useEffect, useState } from 'react'
import { initRunChannel } from '@/stores/run-store'
import { ptyStore } from '@/stores/pty-store'
import { hydratePersistedState, watchPersistedState } from '@/stores/persistence'
import { studioStore } from '@/stores/studio-store'
import { IconRail } from './icon-rail'
import { TitleBar } from './title-bar'
import { CommandPalette } from './command-palette'
import { ReviewOverlay } from './review-overlay'
import { GraphView } from '@/features/graph/graph-view'
import { chatStore } from '@/stores/chat-store'
import type { TabId } from './tab-ids'

// Heavy surfaces are split so first paint does not pay for xterm, CodeMirror,
// and the memory canvas. Graph is the first surface and stays eager.
const ChatView = lazy(() => import('@/features/chat/chat-view').then((m) => ({ default: m.ChatView })))
const TimelineView = lazy(() => import('@/features/timeline/timeline-view').then((m) => ({ default: m.TimelineView })))
const ExecutionView = lazy(() => import('@/features/execution/execution-view').then((m) => ({ default: m.ExecutionView })))
const StudioView = lazy(() => import('@/features/studio/studio-view').then((m) => ({ default: m.StudioView })))
const MemoryView = lazy(() => import('@/features/memory/memory-view').then((m) => ({ default: m.MemoryView })))

function SurfaceFallback() {
  return <div className="flex h-full items-center justify-center text-[12px] text-muted-foreground">Loading…</div>
}

// Plain function component. `active` stays React state — navigation is not a store.
export function ShellLayout() {
  const [active, setActive] = useState<TabId>('graph')
  useEffect(() => {
    initRunChannel()
    // PTY sessions start flowing the moment a live run starts — the store must
    // subscribe at shell mount. The xterm pool itself is lazy: ExecutionView
    // initializes it when the tab opens, and the run-host ring replays.
    ptyStore.init()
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
          <Suspense fallback={<SurfaceFallback />}>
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
          </Suspense>
        </main>
      </div>
    </div>
  )
}
