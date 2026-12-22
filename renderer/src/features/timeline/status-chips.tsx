import { observer } from "mobx-react-lite";
import { cn } from "@/lib/utils";

export interface ChipSpec {
  nodeId: string;
  status: string;
  /** Refine-loop attempt (inv.row6); 1 for unstamped events. */
  attempt?: number;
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
          className={cn(
            "rounded-full border px-2 py-0.5 text-[10px] font-medium",
            status === "running"
              ? "border-accent-ink/40 bg-accent-soft text-accent-ink"
              : status === "ok"
                ? "border-status-green/40 bg-status-green/10 text-status-green"
                : status === "failed"
                  ? "border-destructive/40 bg-destructive/10 text-destructive"
                  : "border-border text-muted-foreground",
          )}
        >
          {nodeId} · {status}
          {attempt !== undefined && attempt > 1 ? ` · a${attempt}` : ""}
        </span>
      ))}
    </div>
  );
});
