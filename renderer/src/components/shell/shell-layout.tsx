import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react-lite";
import { User, Wrench } from "lucide-react";
import { initRunChannel } from "@/stores/run-store";
import { ptyStore } from "@/stores/pty-store";
import { hydratePersistedState, watchPersistedState } from "@/stores/persistence";
import { studioStore } from "@/stores/studio-store";
import { appModeStore, isTabAllowed, type AppMode } from "@/stores/app-mode-store";
import { IconRail } from "./icon-rail";
import { TitleBar } from "./title-bar";
import { CommandPalette } from "./command-palette";
import { ReviewOverlay } from "./review-overlay";
import { GraphView } from "@/features/graph/graph-view";
import { chatStore } from "@/stores/chat-store";
import { workflowStore } from "@/stores/workflow-store";
import { generativeUiStore } from "@/stores/generative-ui-store";
import { GenerativeUiOverlay } from "@/components/generative-ui-overlay";
import { cn } from "@/lib/utils";
import type { TabId } from "./tab-ids";

// Heavy surfaces are split so first paint does not pay for xterm, CodeMirror,
// and the memory canvas. Graph is the first surface and stays eager.
const ChatView = lazy(() => import("@/features/chat/chat-view").then((m) => ({ default: m.ChatView })));
const TimelineView = lazy(() =>
  import("@/features/timeline/timeline-view").then((m) => ({
    default: m.TimelineView,
  })),
);
const ExecutionView = lazy(() =>
  import("@/features/execution/execution-view").then((m) => ({
    default: m.ExecutionView,
  })),
);
const StudioView = lazy(() =>
  import("@/features/studio/studio-view").then((m) => ({
    default: m.StudioView,
  })),
);
const MemoryView = lazy(() =>
  import("@/features/memory/memory-view").then((m) => ({
    default: m.MemoryView,
  })),
);
const RunnerView = lazy(() =>
  import("@/features/runner/runner-view").then((m) => ({
    default: m.RunnerView,
  })),
);

function SurfaceFallback() {
  return <div className="flex h-full items-center justify-center text-[12px] text-muted-foreground">Loading…</div>;
}

export interface AppModeBarProps {
  mode: AppMode;
  onModeChange: (mode: AppMode) => void;
}

/** Slim shell row that makes Client vs Developer mode explicit everywhere. */
export function AppModeBar({ mode, onModeChange }: AppModeBarProps) {
  const options: ReadonlyArray<{ mode: AppMode; label: string; testId: string; icon: typeof User }> = [
    { mode: "client", label: "Client", testId: "mode-client", icon: User },
    { mode: "developer", label: "Developer", testId: "mode-developer", icon: Wrench },
  ];
  return (
    <div data-testid="mode-bar" className="flex h-9 shrink-0 items-center gap-3 border-b border-border bg-card/60 px-3">
      <div
        role="radiogroup"
        aria-label="App mode"
        data-testid="app-mode-switch"
        className="flex shrink-0 items-center rounded-[var(--radius-control)] border border-border bg-background p-0.5 shadow-card"
      >
        {options.map((option) => {
          const Icon = option.icon;
          const selected = mode === option.mode;
          return (
            <button
              key={option.mode}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={`${option.label} mode`}
              data-testid={option.testId}
              onClick={() => onModeChange(option.mode)}
              className={cn(
                "flex h-6 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-medium transition-colors",
                selected
                  ? "bg-accent-soft text-accent-ink"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground",
              )}
            >
              <Icon aria-hidden className="size-3.5" />
              {option.label}
            </button>
          );
        })}
      </div>
      <p data-testid="mode-description" className="min-w-0 truncate text-[11.5px] text-muted-foreground">
        {mode === "client"
          ? "Client mode · run installed workflows with your own inputs."
          : "Developer mode · build graphs, edit agents, and author workflows in Studio."}
      </p>
    </div>
  );
}

// Plain function component wrapped in observer so the persisted mode updates
// the rail, palette, and active surface. `active` stays React state.
export const ShellLayout = observer(function ShellLayout() {
  const mode = appModeStore.mode;
  const [active, setActive] = useState<TabId>(() => appModeStore.fallbackTab);

  useEffect(() => {
    initRunChannel();
    // PTY sessions start flowing the moment a live run starts — the store must
    // subscribe at shell mount. The xterm pool itself is lazy: ExecutionView
    // initializes it when the tab opens, and the run-host ring replays.
    ptyStore.init();
    studioStore.bindSession();
    chatStore.bind();
    workflowStore.attach();
    generativeUiStore.attach();
    // Persistence: hydrate on boot; the save watcher registers only AFTER
    // hydration resolves so a boot restore cannot race a save. StrictMode runs
    // this effect twice; cancellation prevents a second watcher from leaking.
    let cancelled = false;
    let disposeWatch: (() => void) | undefined;
    void hydratePersistedState().then(() => {
      if (cancelled) return;
      disposeWatch = watchPersistedState();
    });
    return () => {
      cancelled = true;
      disposeWatch?.();
    };
  }, []);

  // Switching to client mode while a developer surface is active lands on Workflows;
  // any direct navigation to a hidden surface opts back into developer mode.
  useEffect(() => {
    if (!isTabAllowed(active, mode)) setActive(appModeStore.fallbackTab);
  }, [active, mode]);

  const navigate = useCallback((tab: TabId) => {
    if (!isTabAllowed(tab, appModeStore.mode)) appModeStore.setMode("developer");
    setActive(tab);
  }, []);

  // Never flash a hidden surface for one render while the effect below syncs state.
  const visibleActive = isTabAllowed(active, mode) ? active : appModeStore.fallbackTab;

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <CommandPalette onNavigate={navigate} />
      <TitleBar onNavigate={navigate} />
      <AppModeBar mode={mode} onModeChange={(next) => appModeStore.setMode(next)} />
      <div className="flex min-h-0 flex-1">
        <IconRail active={visibleActive} onNavigate={navigate} />
        <main role="tabpanel" data-testid="tab-panel" className="relative min-w-0 flex-1">
          <ReviewOverlay active={visibleActive} onNavigate={navigate} />
          <Suspense fallback={<SurfaceFallback />}>
            {visibleActive === "chat" ? (
              <ChatView onNavigate={navigate} />
            ) : visibleActive === "graph" ? (
              <GraphView />
            ) : visibleActive === "timeline" ? (
              <TimelineView />
            ) : visibleActive === "execution" ? (
              <ExecutionView />
            ) : visibleActive === "studio" ? (
              <StudioView onNavigate={navigate} />
            ) : visibleActive === "runner" ? (
              <RunnerView onNavigate={navigate} />
            ) : (
              <MemoryView />
            )}
          </Suspense>
        </main>
      </div>
      <GenerativeUiOverlay />
    </div>
  );
});
