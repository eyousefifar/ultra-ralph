import { observer } from 'mobx-react-lite'
import { Background, Controls, Handle, MiniMap, Position, ReactFlow, type EdgeChange, type NodeChange } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { graphStore, type GraphNodeModel } from '@/stores/graph-store'
import { runStore } from '@/stores/run-store'
import { gateEdgePresentation } from './gate-edge'
import { NodeCard } from './node-card'
import { EdgeLabel } from './edge-label'
import type { Node } from '@xyflow/react'

type CardNode = Node<{ nodeId: string; label: string; agent: string | null; reduce: boolean }>

function toFlowNode(node: GraphNodeModel, selected: boolean): CardNode {
  return {
    id: node.id,
    type: 'card',
    position: node.position,
    selected,
    data: { nodeId: node.id, label: node.label, agent: node.agent, reduce: node.kind === 'reduce' },
  }
}

function CardNodeView({ data }: { data: CardNode['data'] }) {
  return (
    <div className="relative">
      <Handle type="target" position={Position.Top} data-testid={`handle-tgt-${data.nodeId}`} />
      <NodeCard nodeId={data.nodeId} label={data.label} agent={data.agent} reduce={data.reduce} />
      <Handle type="source" position={Position.Bottom} data-testid={`handle-src-${data.nodeId}`} />
    </div>
  )
}

const nodeCardTypes = { card: CardNodeView }

export interface GraphCanvasProps {
  onNodesChange: (changes: NodeChange[]) => void
  onEdgesChange: (changes: EdgeChange[]) => void
}

// Graph canvas (graph-canvas frame): React Flow renders the MobX graph store;
// drag-to-wire and selection round-trip through store actions. The check edge
// under an eval gate renders its refine-loop state (inv.rows 5-6).
export const GraphCanvas = observer(function GraphCanvas({ onNodesChange, onEdgesChange }: GraphCanvasProps) {
  const flowNodes: Node[] = graphStore.nodesList.map((node) =>
    toFlowNode(node, graphStore.selectedNodeId === node.id),
  )
  // Per-edge gate presentation: the contract allows several gates, so each check
  // edge looks up its own verdict by `at->blocks`.
  const verdictFor = (source: string, target: string) => runStore.gateVerdicts[`${source}->${target}`] ?? null
  const flowEdges = graphStore.edgesList.map((edge) => {
    // Gate styling is reserved for check edges (P5 review r3).
    const verdict = edge.kind === 'check' ? verdictFor(edge.source, edge.target) : null
    const gateEdge = gateEdgePresentation(verdict, runStore.settledStatus)
    const isGateEdge = verdict !== null
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      selected: graphStore.selectedEdgeId === edge.id,
      animated: edge.kind === 'branch',
      label: <EdgeLabel kind={edge.kind} extra={isGateEdge ? gateEdge.label : undefined} />,
      className: isGateEdge ? gateEdge.className : undefined,
      style: isGateEdge
        ? {
            ...(gateEdge.dashed ? { strokeDasharray: '6 4' } : {}),
            stroke: gateEdge.stroke,
            strokeWidth: 2,
          }
        : undefined,
    }
  })

  return (
    <div className="relative h-full w-full" data-testid="graph-canvas">
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeCardTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={(connection) => {
          const targetNode = graphStore.node(connection.target ?? '')
          const kind = targetNode?.kind === 'reduce' ? 'fan-in' : 'data'
          graphStore.connect(connection.source ?? '', connection.target ?? '', kind)
        }}
        onNodeClick={(_, node) => graphStore.selectNode(node.id)}
        onEdgeClick={(_, edge) => graphStore.selectEdge(edge.id)}
        onPaneClick={() => graphStore.clearSelection()}
        proOptions={{ hideAttribution: true }}
      >
        <Background />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable />
      </ReactFlow>
    </div>
  )
})

export { Handle, Position }
