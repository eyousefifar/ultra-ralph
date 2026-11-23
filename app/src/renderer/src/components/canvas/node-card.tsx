import { Handle, Position, type NodeProps } from '@xyflow/react'
import { observer } from 'mobx-react-lite'
import { graphStore } from '@/stores/graph-store'
import { runStore } from '@/stores/run-store'

export interface NodeFaceProps {
  id: string
  label: string
  agent: string
  md: string
  purpose: string
  status: string
}

/** Visible card. No xyflow handles, so tests can render it alone. */
export function NodeFace({ id, label, agent, md, purpose, status }: NodeFaceProps) {
  return (
    <div
      data-testid={`node-card-${id}`}
      className="relative box-border h-[112px] w-[176px] rounded-xl border bg-card px-3 py-2.5 text-card-foreground"
    >
      <span data-testid={`node-pip-${id}`} data-status={status} className="g-pip" />
      <div className="flex items-center justify-between gap-2">
        <p data-testid={`node-name-${id}`} className="truncate text-[13px] font-semibold">
          {label}
        </p>
        <span
          data-testid={`node-harness-${id}`}
          className="shrink-0 rounded-full bg-accent-soft px-1.5 font-mono text-[10px] uppercase text-accent-ink"
        >
          {agent}
        </span>
      </div>
      <p data-testid={`node-purpose-${id}`} className="mt-1 truncate text-[12px] text-muted-foreground">
        {purpose}
      </p>
      <p data-testid={`node-file-${id}`} className="mt-1 truncate font-mono text-[10px] text-text-3">
        {md}
      </p>
    </div>
  )
}

const AgentNode = observer(function AgentNode({ id }: NodeProps) {
  const node = graphStore.node(id)
  if (!node) return null
  const row = runStore.phase === 'idle' || runStore.phase === 'review' ? undefined : runStore.rows.find((item) => item.id === id)
  const status = row?.status ?? runStore.nodeStatus[id] ?? ''
  return (
    <>
      <Handle type="target" position={Position.Left} className="agent-target" data-testid={`handle-tgt-${id}`} />
      <NodeFace id={id} label={node.label} agent={node.agent} md={node.md} purpose={node.purpose} status={status} />
      <Handle
        type="source"
        position={Position.Right}
        className="nodrag nopan g-connect"
        data-testid={`handle-src-${id}`}
      />
    </>
  )
})

export const agentNodeTypes = { agent: AgentNode }
