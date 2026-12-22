import { observer } from "mobx-react-lite";
import type { TabId } from "./tab-ids";
import { appModeStore } from "@/stores/app-mode-store";
import { workflowStore } from "@/stores/workflow-store";
import { cn } from "@/lib/utils";
import { Glyph } from "./rail-glyph";
import { ExecutionLiveDot } from "./execution-live-dot";

const RunnerLiveDot = observer(function RunnerLiveDot() {
  if (workflowStore.activeWaiting) {
    return (
      <span
        data-testid="runner-rail-waiting"
        title="A workflow needs your decision"
        aria-hidden
        className="absolute top-1.5 right-2 size-[6px] rounded-full bg-status-orange"
      />
    );
  }
  if (workflowStore.activeRunning) {
    return (
      <span
        data-testid="runner-rail-running"
        aria-hidden
        className="absolute top-1.5 right-2 size-[6px] animate-pulse rounded-full bg-status-green"
      />
    );
  }
  return null;
});

interface IconRailProps {
  active: TabId;
  onNavigate: (tab: TabId) => void;
}

// 64px rail (design/ui `.rail`). Labels sit under the prototype glyphs.
// Developer mode shows every surface; client mode keeps consumer surfaces only.
// This component does not read the run store; the live dot is its own observer.
export const IconRail = observer(function IconRail({ active, onNavigate }: IconRailProps) {
  const tabs = appModeStore.tabs;
  return (
    <nav
      data-testid="icon-rail"
      aria-label="Surfaces"
      className="flex w-16 shrink-0 flex-col items-center gap-1 border-r bg-secondary py-2.5"
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          aria-label={tab.label}
          aria-current={active === tab.id ? "true" : undefined}
          data-testid={`rail-${tab.id}`}
          title={tab.label}
          onClick={() => onNavigate(tab.id)}
          className={cn(
            "relative flex w-[52px] flex-col items-center gap-[3px] rounded-[10px] border px-0 pt-[7px] pb-[5px] text-[9px] transition-colors",
            active === tab.id
              ? "border-border bg-accent-soft text-accent-ink"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {active === tab.id && (
            <span aria-hidden className="absolute top-3 -left-1.5 h-4 w-[3px] rounded-r-full bg-accent-ink" />
          )}
          <Glyph id={tab.id} />
          <span aria-hidden>{tab.label}</span>
          {tab.id === "execution" && <ExecutionLiveDot />}
          {tab.id === "runner" && <RunnerLiveDot />}
        </button>
      ))}
    </nav>
  );
});
