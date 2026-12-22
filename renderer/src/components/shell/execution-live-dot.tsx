import { observer } from "mobx-react-lite";
import { runStore } from "@/stores/run-store";

/** 6px green dot while any run row is `running`, mock runs included. */
export const ExecutionLiveDot = observer(function ExecutionLiveDot() {
  const live =
    runStore.rows.some((row) => row.status === "running") ||
    Object.values(runStore.nodeStatus).some((status) => status === "running");
  if (!live) return null;
  return (
    <span
      data-testid="execution-live-dot"
      aria-hidden
      className="absolute top-1.5 right-2 size-[6px] rounded-full bg-status-green"
    />
  );
});
