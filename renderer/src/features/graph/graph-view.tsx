import { useEffect } from "react";
import { observer } from "mobx-react-lite";
import { Plus } from "lucide-react";
import { graphStore } from "@/stores/graph-store";
import { GraphCanvas } from "../../components/canvas/graph-canvas";
import { InspectorPanel } from "../../components/canvas/inspector-panel";
import { bindGraphKeys } from "../../components/canvas/graph-keys";
import { Button } from "@/components/ui/button";

export const GraphView = observer(function GraphView() {
  useEffect(() => bindGraphKeys(), []);
  const count = graphStore.nodes.size;
  return (
    <div className="flex h-full bg-background">
      <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border bg-card px-3.5">
          <Button
            size="sm"
            data-testid="add-agent"
            className="h-8 gap-1.5 rounded-[9px] px-3 text-[12.5px] font-semibold shadow-xs"
            onClick={() => graphStore.addNode()}
          >
            <Plus aria-hidden className="size-3.5" />
            Agent
          </Button>
          <span className="inline-flex h-6 items-center gap-1 rounded-full border border-border bg-secondary px-2 text-[11.5px] text-muted-foreground">
            <span data-testid="graph-count" className="font-mono font-medium text-foreground">
              {count}
            </span>
            <span>{count === 1 ? "agent" : "agents"}</span>
          </span>
          {graphStore.lastError !== "" && (
            <span
              data-testid="graph-error"
              title={graphStore.lastError}
              aria-live="polite"
              className="min-w-0 flex-1 truncate rounded-full border border-destructive/30 bg-destructive/10 px-2.5 py-0.5 text-[11.5px] font-medium text-destructive"
            >
              {graphStore.lastError}
            </span>
          )}
          <span
            data-testid="graph-version"
            className="ml-auto rounded-full border border-border bg-secondary px-2 py-0.5 font-mono text-[10.5px] text-muted-foreground"
          >
            v{graphStore.version}
          </span>
        </div>
        <div className="min-h-0 flex-1">
          <GraphCanvas />
        </div>
      </div>
      <InspectorPanel />
    </div>
  );
});
