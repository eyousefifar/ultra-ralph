import { observer } from 'mobx-react-lite'
import { graphStore, type AgentKind, type GraphEdgeModel, type GraphNodeModel } from '../../stores/graph-store'
import { modelsStore } from '../../stores/models-store'
import { promptStore } from '../../stores/prompt-store'

export interface InspectorPanelProps {
  node: GraphNodeModel | null
  edge: GraphEdgeModel | null
}

const AGENT_OPTIONS: AgentKind[] = ['zcode', 'codex', 'claude', 'gemini', 'grok']

/** The model field is a CHOICE list fetched from the harness (never free
 *  text): "" = the harness's own default; entries come from the run-host's
 *  per-agent catalog; an id authored before the catalog existed is kept. */
const ModelSelect = observer(function ModelSelect({ nodeId, agent, model }: { nodeId: string; agent: AgentKind; model?: string }) {
  modelsStore.ensure(agent)
  const catalog = modelsStore.catalogFor(agent)
  const options = modelsStore.optionsWith(agent, model)
  return (
    <label className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
      Model
      <select
        data-testid="inspector-model"
        value={model ?? ''}
        onChange={(event) => graphStore.setNodeModel(nodeId, event.target.value)}
        className="mt-1 block w-full rounded-md border bg-transparent px-2 py-1 text-[12px]"
      >
        <option value="">{catalog.status === 'ready' ? '(harness default)' : '—'}</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.displayName !== undefined ? `${option.displayName} (${option.id})` : option.id}
            {option.isDefault ? ' · default' : ''}
          </option>
        ))}
        {catalog.status === 'unavailable' && <option disabled>unavailable — {catalog.unavailable ?? 'no catalog'}</option>}
      </select>
    </label>
  )
})

// Right-hand inspector (graph-canvas frame): shows the selected node's kind/agent/
// ports, or the selected edge's TYPE + ON THE WIRE contract + run history.
export const InspectorPanel = observer(function InspectorPanel({ node, edge }: InspectorPanelProps) {
  if (node) {
    return (
      <aside data-testid="inspector" className="flex h-full flex-col gap-2 border-l bg-secondary p-3">
        <p className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Node</p>
        <h3 data-testid="inspector-title" className="text-[15px] font-semibold">{node.label}</h3>
        <p data-testid="inspector-kind" className="text-[12px] text-muted-foreground">
          {node.kind}
          {node.agent ? ` · ${node.agent}` : ''}
        </p>
        {node.kind === 'agent' && (
          <>
            <label className="mt-2 text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
              Agent
              <select
                data-testid="inspector-agent"
                value={node.agent ?? 'zcode'}
                onChange={(event) => graphStore.setNodeAgent(node.id, event.target.value as AgentKind)}
                className="mt-1 block w-full rounded-md border bg-transparent px-2 py-1 text-[12px]"
              >
                {AGENT_OPTIONS.map((agent) => (
                  <option key={agent} value={agent}>
                    {agent}
                  </option>
                ))}
              </select>
            </label>
            <ModelSelect nodeId={node.id} agent={node.agent ?? 'zcode'} model={node.model} />
            <label className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
              Prompt
              <select
                data-testid="inspector-prompt-ref"
                value={node.promptRef ? String(node.promptRef.version) : ''}
                onChange={(event) => graphStore.setNodePromptRef(node.id, Number(event.target.value))}
                className="mt-1 block w-full rounded-md border bg-transparent px-2 py-1 text-[12px]"
              >
                <option value="">—</option>
                {promptStore.versions
                  .filter((version) => version.label === 'frozen')
                  .map((version) => (
                    <option key={version.version} value={String(version.version)}>
                      v{version.version}
                    </option>
                  ))}
              </select>
            </label>
          </>
        )}
        <div data-testid="inspector-ports" className="mt-2 text-[11px] text-muted-foreground">
          {node.inputs.map((port) => (
            <p key={port.id}>in: {port.id} ({port.kind})</p>
          ))}
          <p>out: {node.output.id} ({node.output.kind})</p>
        </div>
      </aside>
    )
  }
  if (edge) {
    return (
      <aside data-testid="inspector" className="flex h-full flex-col gap-2 border-l bg-secondary p-3">
        <p className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Edge</p>
        <h3 data-testid="inspector-title" className="text-[15px] font-semibold">{edge.kind}</h3>
        <p data-testid="inspector-type" className="text-[12px] uppercase tracking-wide text-accent-ink">{edge.kind}</p>
        <p data-testid="inspector-wire" className="font-mono text-[11px] text-muted-foreground">{edge.onTheWire}</p>
        <p data-testid="inspector-history" className="text-[12px]">
          run history: <span data-testid="inspector-run-status">{edge.runStatus}</span>
        </p>
      </aside>
    )
  }
  return (
    <aside data-testid="inspector-empty" className="h-full border-l bg-secondary" />
  )
})
