export interface NodeCardProps {
  nodeId: string
  label: string
  agent: string | null
  reduce: boolean
}

/** Node card body (graph-canvas frame). Handles stay in the React Flow node
 *  wrapper so RF can measure ports; this is the visible typed-port card. */
export function NodeCard({ nodeId, label, agent, reduce }: NodeCardProps) {
  return (
    <div
      data-testid={`node-card-${nodeId}`}
      data-reduce={reduce}
      className="w-40 rounded-lg border bg-card px-3 py-2 text-card-foreground shadow-card"
    >
      <p className="text-[12px] font-medium">{label}</p>
      <p data-testid={`node-harness-${nodeId}`} className="text-[10px] uppercase tracking-wide text-muted-foreground">
        {reduce ? 'reduce' : (agent ?? 'agent')}
      </p>
    </div>
  )
}
