import { observer } from 'mobx-react-lite'

import { graphStore } from '@/stores/graph-store'
import { GraphCanvas } from '../../components/canvas/graph-canvas'
import { InspectorPanel } from '../../components/canvas/inspector-panel'
import type { EdgeChange, NodeChange } from '@xyflow/react'
import { Button } from '@/components/ui/button'

// Graph surface (P3): toolbar + canvas + inspector. The store is the single source
// of truth; the canvas renders and feeds interactions back.
export const GraphView = observer(function GraphView() {
  const nodes = graphStore.nodesList
  const selectedNode = graphStore.selectedNodeId ? (graphStore.node(graphStore.selectedNodeId) ?? null) : null
  const selectedEdge = graphStore.selectedEdgeId ? (graphStore.edge(graphStore.selectedEdgeId) ?? null) : null

  return (
    <div className="flex h-full">
      <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <Button size="sm" data-testid="add-agent" onClick={() => graphStore.addNode({ kind: 'agent', agent: 'zcode', label: 'Zcode' })}>
            + Agent
          </Button>
          <Button
            size="sm"
            variant="secondary"
            data-testid="add-reduce"
            onClick={() =>
              graphStore.addNode({ kind: 'reduce', label: 'Reduce', inputs: [
                { id: 'in-0', kind: 'json' },
                { id: 'in-1', kind: 'json' },
              ] })
            }
          >
            + Reduce
          </Button>
          <Button
            size="sm"
            variant="secondary"
            data-testid="add-text"
            onClick={() => graphStore.addNode({ kind: 'agent', agent: 'grok', label: 'Grok', output: { id: 'out', kind: 'text' } })}
          >
            + Text agent
          </Button>
          {graphStore.lastError !== '' && (
            <span data-testid="graph-error" className="text-[12px] text-destructive">{graphStore.lastError}</span>
          )}
          <span data-testid="graph-version" className="ml-auto font-mono text-[11px] text-muted-foreground">
            v{graphStore.version}
          </span>
        </div>
        <div className="min-h-0 flex-1">
          <GraphCanvas
            onNodesChange={(changes: NodeChange[]) => {
              for (const change of changes) {
                if (change.type === 'position' && change.position) graphStore.moveNode(change.id, change.position.x, change.position.y)
                if (change.type === 'remove') graphStore.removeNode(change.id)
                if (change.type === 'select') {
                  if (change.selected) graphStore.selectNode(change.id)
                  else if (graphStore.selectedNodeId === change.id) graphStore.clearSelection()
                }
              }
            }}
            onEdgesChange={(changes: EdgeChange[]) => {
              for (const change of changes) {
                if (change.type === 'remove') graphStore.removeEdge(change.id)
                if (change.type === 'select') {
                  if (change.selected) graphStore.selectEdge(change.id)
                  else if (graphStore.selectedEdgeId === change.id) graphStore.clearSelection()
                }
              }
            }}
          />
        </div>
      </div>
      <InspectorPanel node={selectedNode} edge={selectedEdge} />
      <span className="hidden">{nodes.length}</span>
    </div>
  )
})
