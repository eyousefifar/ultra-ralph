import { useEffect, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import { Combobox } from "@/components/ui/combobox";
import { ModelCombobox } from "@/components/ui/model-combobox";
import { HARNESS_OPTIONS } from "@/lib/harnesses";
import { graphStore, type AgentKind } from "../../stores/graph-store";
import { modelsStore } from "../../stores/models-store";

export const EDGE_SENTENCE = "Both agents are registered with this flow. Who places the call is not decided yet.";

const HARNESS_CHOICES = HARNESS_OPTIONS.map((option) => ({
  value: option.id,
  label: option.label,
  description: option.blurb,
  hint: option.tag,
}));

const FIELD_LABEL = "text-[11.5px] font-medium text-muted-foreground";
const FIELD_INPUT =
  "h-9 w-full rounded-[8px] border border-border-strong bg-background px-2.5 text-[13px] text-foreground shadow-xs outline-none transition-[border-color,box-shadow] focus:border-ring focus:ring-2 focus:ring-ring/20";

const ModelSelect = observer(function ModelSelect({
  nodeId,
  agent,
  model,
}: {
  nodeId: string;
  agent: AgentKind;
  model: string;
}) {
  const catalog = modelsStore.catalogFor(agent);
  return (
    <div className="flex flex-col gap-1.5">
      <span className={FIELD_LABEL}>Model</span>
      <ModelCombobox
        agent={agent}
        value={model}
        onChange={(next) => graphStore.setModel(nodeId, next)}
        data-testid="inspector-model"
        aria-label="Model"
        className="w-full"
      />
      {catalog.unavailable ? (
        <p data-testid="inspector-model-note" className="text-[11px] leading-snug text-muted-foreground">
          {catalog.unavailable}
        </p>
      ) : null}
    </div>
  );
});

function TextField({
  label,
  testId,
  value,
  maxLength,
  onCommit,
}: {
  label: string;
  testId: string;
  value: string;
  maxLength: number;
  onCommit: (next: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const draftRef = useRef(draft);
  const valueRef = useRef(value);
  const commitRef = useRef(onCommit);
  draftRef.current = draft;
  valueRef.current = value;
  commitRef.current = onCommit;
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    return () => {
      if (draftRef.current !== valueRef.current) commitRef.current(draftRef.current);
    };
  }, []);
  return (
    <label className="flex flex-col gap-1.5">
      <span className={FIELD_LABEL}>{label}</span>
      <input
        data-testid={testId}
        value={draft}
        maxLength={maxLength}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== value) onCommit(draft);
        }}
        className={FIELD_INPUT}
      />
    </label>
  );
}

const AgentInspector = observer(function AgentInspector({ id }: { id: string }) {
  const node = graphStore.node(id);
  if (!node) return null;
  const others = graphStore.order.filter((item) => item !== id);
  return (
    <aside
      data-testid="inspector"
      className="flex h-full w-[308px] shrink-0 flex-col gap-3 overflow-auto border-l border-border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-semibold tracking-[0.02em] text-muted-foreground">Agent</p>
        <span className="max-w-[10rem] truncate rounded-full bg-secondary px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
          {id}
        </span>
      </div>
      <TextField
        label="Name"
        testId="inspector-name"
        value={node.label}
        maxLength={80}
        onCommit={(next) => graphStore.setLabel(id, next)}
      />
      <div className="flex flex-col gap-1.5">
        <span className={FIELD_LABEL}>Harness</span>
        <Combobox
          data-testid="inspector-agent"
          aria-label="Harness"
          value={node.agent}
          onChange={(value) => graphStore.setAgent(id, value as AgentKind)}
          options={HARNESS_CHOICES}
          className="w-full"
        />
      </div>
      <ModelSelect nodeId={id} agent={node.agent} model={node.model} />
      <TextField
        label="Markdown"
        testId="inspector-md"
        value={node.md}
        maxLength={120}
        onCommit={(next) => graphStore.setMd(id, next)}
      />
      <TextField
        label="Purpose"
        testId="inspector-purpose"
        value={node.purpose}
        maxLength={240}
        onCommit={(next) => graphStore.setPurpose(id, next)}
      />
      <div data-testid="inspector-registered" className="mt-1 border-t border-border pt-3 text-[12px]">
        <p className={FIELD_LABEL}>Registered with</p>
        {others.length === 0 ? (
          <p className="mt-1.5 text-muted-foreground">No other agents.</p>
        ) : (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {others.map((otherId) => (
              <span
                key={otherId}
                className="rounded-full border border-border bg-secondary px-2.5 py-0.5 text-[11.5px] font-medium text-foreground"
              >
                {graphStore.node(otherId)?.label ?? otherId}
              </span>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
});

export const InspectorPanel = observer(function InspectorPanel() {
  const nodeCount = graphStore.selectedNodeIds.length;
  const edgeCount = graphStore.selectedEdgeIds.length;
  if (nodeCount + edgeCount >= 2) {
    const agents = `${nodeCount} agent${nodeCount === 1 ? "" : "s"}`;
    const connections = `${edgeCount} connection${edgeCount === 1 ? "" : "s"}`;
    return (
      <aside
        data-testid="inspector-multi"
        className="flex h-full w-[308px] shrink-0 flex-col gap-1.5 border-l border-border bg-card p-4 text-[12.5px]"
      >
        <p className="text-[11px] font-semibold tracking-[0.02em] text-muted-foreground">Inspector</p>
        <p data-testid="inspector-multi-count" className="font-medium text-foreground">
          {agents} · {connections}
        </p>
      </aside>
    );
  }
  if (nodeCount === 1)
    return <AgentInspector key={graphStore.selectedNodeIds[0]} id={graphStore.selectedNodeIds[0]!} />;
  if (edgeCount === 1) {
    const edge = graphStore.edge(graphStore.selectedEdgeIds[0]!);
    if (!edge) return null;
    const source = graphStore.node(edge.source);
    const target = graphStore.node(edge.target);
    return (
      <aside
        data-testid="inspector"
        className="flex h-full w-[308px] shrink-0 flex-col gap-2.5 border-l border-border bg-card p-4"
      >
        <p className="text-[11px] font-semibold tracking-[0.02em] text-muted-foreground">Edge</p>
        <h3 className="text-[15px] font-semibold tracking-[-0.01em] text-foreground">
          {source?.label ?? edge.source} → {target?.label ?? edge.target}
        </h3>
        <p
          data-testid="inspector-edge-copy"
          className="rounded-[10px] border border-border bg-secondary/60 p-3 text-[12.5px] leading-relaxed text-muted-foreground"
        >
          {EDGE_SENTENCE}
        </p>
      </aside>
    );
  }
  return (
    <aside
      data-testid="inspector-empty"
      className="flex h-full w-[308px] shrink-0 flex-col gap-1.5 border-l border-border bg-card p-4"
    >
      <p className="text-[11px] font-semibold tracking-[0.02em] text-muted-foreground">Inspector</p>
      <h3 className="mt-0.5 text-[15px] font-semibold tracking-[-0.01em] text-foreground">Nothing selected</h3>
      <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
        Drag the dot on an agent onto another agent to connect them. ⌘ click adds to the selection. Shift-drag selects a
        group. ⌘C copies, ⌘V pastes, ⌘D duplicates, ⌘Z undoes.
      </p>
    </aside>
  );
});
