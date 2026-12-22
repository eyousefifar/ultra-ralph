import { observer } from "mobx-react-lite";
import { Button } from "@/components/ui/button";
import { runStore } from "@/stores/run-store";
import { cn } from "@/lib/utils";
import type { TabId } from "./tab-ids";

/** Stop while a run is in progress, Review while review is open, otherwise Run. */
export const RunControl = observer(function RunControl({ onNavigate }: { onNavigate: (tab: TabId) => void }) {
  const running = runStore.running;
  const reviewOpen = runStore.reviewOpen;
  const label = running ? "Stop" : reviewOpen ? "Review" : "Run";
  const disabled = !running && !runStore.canRun;
  const onClick = (): void => {
    if (running) {
      runStore.cancel();
      return;
    }
    onNavigate("graph");
    if (!reviewOpen) runStore.start();
  };
  return (
    <Button
      data-testid="run-button"
      size="sm"
      disabled={disabled}
      title={
        running
          ? "Stop the run"
          : reviewOpen
            ? "Back to the graph"
            : runStore.canRun
              ? "Review the run, then start it"
              : "No run mode available: enable mock harness or configure a live CLI"
      }
      className={cn(
        "h-8 rounded-full border px-4 text-[12.5px] font-semibold shadow-xs transition-all",
        running
          ? "border-transparent bg-status-red text-white hover:bg-status-red/90"
          : "border-transparent bg-primary text-primary-foreground hover:bg-primary/90 disabled:border-border disabled:bg-secondary disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-none",
      )}
      onClick={onClick}
    >
      {label}
    </Button>
  );
});
