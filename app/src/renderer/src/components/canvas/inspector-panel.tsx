import { useEffect, useRef, useState } from 'react'
import { observer } from 'mobx-react-lite'
import { graphStore, type AgentKind } from '../../stores/graph-store'
import { modelsStore } from '../../stores/models-store'

export const EDGE_SENTENCE = 'Both agents are registered with this flow. Who places the call is not decided yet.'

const AGENT_OPTIONS: AgentKind[] = ['zcode', 'codex', 'claude', 'gemini', 'grok']

const ModelSelect = observer(function ModelSelect({ nodeId, agent, model }: { nodeId: string; agent: AgentKind; model: string }) {
  modelsStore.ensure(agent)
  const catalog = modelsStore.catalogFor(agent)
  const options = modelsStore.optionsWith(agent, model)
  return (
    <label className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
      Model
      <select
        data-testid="inspector-model"
        value={model}
        onChange={(event) => graphStore.setModel(nodeId, event.target.value)}
        className="mt-1 block w-full rounded-md border bg-transparent px-2 py-1 text-[12px] normal-case"
      >
        <option value="">{catalog.status === 'ready' ? '(harness default)' : '—'}</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.displayName !== undefined ? `${option.displayName} (${option.id})` : option.id}
            {option.isDefault ? ' · default' : ''}
          </option>
        ))}
      </select>
    </label>
  )
})

function TextField({
  label,
  testId,
  value,
  maxLength,
  onCommit,
}: {
  label: string
  testId: string
  value: string
  maxLength: number
  onCommit: (next: string) => void
}) {
  const [draft, setDraft] = useState(value)
  const draftRef = useRef(draft)
  const valueRef = useRef(value)
  const commitRef = useRef(onCommit)
  draftRef.current = draft
  valueRef.current = value
  commitRef.current = onCommit
  useEffect(() => setDraft(value), [value])
  useEffect(() => {
    return () => {
      if (draftRef.current !== valueRef.current) commitRef.current(draftRef.current)
    }
  }, [])
  return (
    <label className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
      {label}
      <input
        data-testid={testId}
        value={draft}
        maxLength={maxLength}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== value) onCommit(draft)
        }}
        className="mt-1 block w-full rounded-md border bg-transparent px-2 py-1 text-[12px] normal-case"
      />
    </label>
  )
}

const AgentInspector = observer(function AgentInspector({ id }: { id: string }) {
  const node = graphStore.node(id)
  if (!node) return null
  const others = graphStore.order.filter((item) => item !== id)
  return (
    <aside data-testid="inspector" className="flex h-full w-[300px] shrink-0 flex-col gap-2 overflow-auto border-l bg-secondary p-3">
      <p className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Agent</p>
      <TextField label="Name" testId="inspector-name" value={node.label} maxLength={80} onCommit={(next) => graphStore.setLabel(id, next)} />
      <label className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">
        Harness
        <select
          data-testid="inspector-agent"
          value={node.agent}
          onChange={(event) => graphStore.setAgent(id, event.target.value as AgentKind)}
          className="mt-1 block w-full rounded-md border bg-transparent px-2 py-1 text-[12px] normal-case"
        >
          {AGENT_OPTIONS.map((agent) => (
            <option key={agent} value={agent}>
              {agent}
            </option>
          ))}
        </select>
      </label>
      <ModelSelect nodeId={id} agent={node.agent} model={node.model} />
      <TextField label="Markdown" testId="inspector-md" value={node.md} maxLength={120} onCommit={(next) => graphStore.setMd(id, next)} />
      <TextField
        label="Purpose"
        testId="inspector-purpose"
        value={node.purpose}
        maxLength={240}
        onCommit={(next) => graphStore.setPurpose(id, next)}
      />
      <div data-testid="inspector-registered" className="mt-2 text-[12px]">
        <p className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Registered with</p>
        {others.length === 0 ? (
          <p>No other agents.</p>
        ) : (
          others.map((otherId) => <p key={otherId}>{graphStore.node(otherId)?.label ?? otherId}</p>)
        )}
      </div>
    </aside>
  )
})

export const InspectorPanel = observer(function InspectorPanel() {
  const nodeCount = graphStore.selectedNodeIds.length
  const edgeCount = graphStore.selectedEdgeIds.length
  if (nodeCount + edgeCount >= 2) {
    const agents = `${nodeCount} agent${nodeCount === 1 ? '' : 's'}`
    const connections = `${edgeCount} connection${edgeCount === 1 ? '' : 's'}`
    return (
      <aside data-testid="inspector-multi" className="h-full w-[300px] shrink-0 border-l bg-secondary p-3 text-[12px]">
        <p className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Inspector</p>
        <p data-testid="inspector-multi-count">
          {agents} · {connections}
        </p>
      </aside>
    )
  }
  if (nodeCount === 1) return <AgentInspector key={graphStore.selectedNodeIds[0]} id={graphStore.selectedNodeIds[0]!} />
  if (edgeCount === 1) {
    const edge = graphStore.edge(graphStore.selectedEdgeIds[0]!)
    if (!edge) return null
    const source = graphStore.node(edge.source)
    const target = graphStore.node(edge.target)
    return (
      <aside data-testid="inspector" className="flex h-full w-[300px] shrink-0 flex-col gap-2 border-l bg-secondary p-3">
        <p className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Edge</p>
        <h3 className="text-[15px] font-semibold">
          {source?.label ?? edge.source} → {target?.label ?? edge.target}
        </h3>
        <p data-testid="inspector-edge-copy" className="text-[12px]">
          {EDGE_SENTENCE}
        </p>
      </aside>
    )
  }
  return (
    <aside data-testid="inspector-empty" className="h-full w-[300px] shrink-0 border-l bg-secondary p-3">
      <p className="text-[11px] uppercase tracking-[0.06em] text-muted-foreground">Inspector</p>
      <h3 className="mt-1 text-[15px] font-semibold text-foreground">Nothing selected</h3>
      <p className="mt-1 text-[12px] text-muted-foreground">
        Drag the dot on an agent onto another agent to connect them. ⌘ click adds to the selection. Shift-drag
        selects a group. ⌘C copies, ⌘V pastes, ⌘D duplicates, ⌘Z undoes.
      </p>
    </aside>
  )
})
