import { TABS, type TabId } from "./tab-ids";
import { Glyph } from "./rail-glyph";

const COPY: Record<TabId, { title: string; body: string }> = {
  chat: {
    title: "No chat yet",
    body: "Describe a flow and Chat lays the agents on this graph.",
  },
  graph: {
    title: "Empty canvas",
    body: "Add an agent. Each one is a markdown file. Drag from one agent to another and they are registered in the flow.",
  },
  timeline: {
    title: "No run yet",
    body: "Run the graph to see live events here.",
  },
  execution: {
    title: "No harness running",
    body: "Start a live run to watch each agent node work in its own terminal.",
  },
  studio: {
    title: "No prompts yet",
    body: "Open a node to version and patch its prompt.",
  },
  memory: {
    title: "No context yet",
    body: "Add memory sources to compile node context.",
  },
  runner: {
    title: "No workflow selected",
    body: "Install a workflow from the Marketplace and run it with your own inputs.",
  },
};

export function EmptyState({ surface }: { surface: TabId }) {
  const copy = COPY[surface];
  const label = TABS.find((tab) => tab.id === surface)?.label ?? surface;
  return (
    <div data-testid="empty-state" className="flex h-full items-center justify-center px-8">
      <div className="flex max-w-[420px] flex-col items-center gap-2.5 rounded-2xl border border-border bg-card/90 px-8 py-7 text-center shadow-card backdrop-blur-sm">
        <span className="flex size-10 items-center justify-center rounded-xl bg-accent-soft text-accent-ink">
          <Glyph id={surface} />
        </span>
        <p className="text-[11.5px] font-semibold tracking-[0.01em] text-muted-foreground">{label}</p>
        <h3 className="text-[17px] font-semibold tracking-[-0.015em] text-foreground">{copy.title}</h3>
        <p className="max-w-[360px] text-[13px] leading-relaxed text-muted-foreground">{copy.body}</p>
      </div>
    </div>
  );
}
