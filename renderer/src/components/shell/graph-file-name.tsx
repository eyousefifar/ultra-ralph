import { observer } from "mobx-react-lite";
import { projectStore } from "@/stores/project-store";

/** Basename of prefs.open.graphFile. Renders nothing until a graph is open. */
export const GraphFileName = observer(function GraphFileName() {
  if (!projectStore.graphFile) return null;
  return (
    <span
      data-testid="titlebar-filename"
      title={projectStore.graphFile}
      className="max-w-[14rem] truncate rounded-[7px] border border-border bg-secondary px-2 py-0.5 text-[11.5px] font-medium text-muted-foreground"
    >
      {projectStore.graphLabel}
    </span>
  );
});
