import { observer } from 'mobx-react-lite'
import { useRef } from 'react'
import { runInAction } from 'mobx'
import {
  Background,
  BackgroundVariant,
  MiniMap,
  Panel,
  ReactFlow,
  SelectionMode,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type NodeMouseHandler,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { graphStore } from '@/stores/graph-store'
import { NODE_H, NODE_W } from './canvas-curve'
import { flowEdgeTypes, FlowConnectionLine } from './flow-edge'
import { agentNodeTypes } from './node-card'

const MARKER = 'url(#ultra-arrow)'

function isValidConnection(connection: Connection | Edge): boolean {
  return connection.source !== connection.target
}

function ZoomCluster() {
  const { getZoom, zoomTo } = useReactFlow()
  const step = (delta: number): void => {
    const next = Math.min(1.6, Math.max(0.6, Math.round((getZoom() + delta) * 1000) / 1000))
    void zoomTo(next, { duration: 0 })
  }
  return (
    <Panel position="bottom-left">
      <div data-testid="zoom-cluster" className="flex gap-1">
        <button type="button" data-testid="zoom-in" className="no-drag" onClick={() => step(0.1)}>
          +
        </button>
        <button type="button" data-testid="zoom-out" className="no-drag" onClick={() => step(-0.1)}>
          −
        </button>
        <button type="button" data-testid="zoom-reset" className="no-drag" onClick={() => void zoomTo(1, { duration: 0 })}>
          1
        </button>
      </div>
    </Panel>
  )
}

export const GraphCanvas = observer(function GraphCanvas() {
  const dragMoved = useRef(false)
  const flowNodes: Node[] = []
  for (const id of graphStore.order) {
    const node = graphStore.nodes.get(id)
    if (!node) continue
    const x = node.position.x
    const y = node.position.y
    flowNodes.push({
      id,
      type: 'agent',
      className: 'nokey',
      position: { x, y },
      width: NODE_W,
      height: NODE_H,
      selected: graphStore.selectedNodeIds.includes(id),
      data: {},
    })
  }
  const flowEdges: Edge[] = graphStore.edgesList.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    type: 'flow',
    selected: graphStore.selectedEdgeIds.includes(edge.id),
    selectable: true,
    reconnectable: false,
    focusable: false,
    markerEnd: MARKER,
  }))

  const onNodesChange = (changes: NodeChange[]): void => {
    runInAction(() => {
      const nodes = [...graphStore.selectedNodeIds]
      let dirty = false
      for (const change of changes) {
        if (change.type === 'position' && change.position) graphStore.move(change.id, change.position.x, change.position.y)
        if (change.type !== 'select') continue
        const index = nodes.indexOf(change.id)
        if (change.selected && index === -1) nodes.push(change.id)
        if (!change.selected && index !== -1) nodes.splice(index, 1)
        dirty = true
      }
      if (dirty) graphStore.select(nodes, graphStore.selectedEdgeIds)
    })
  }

  const onEdgesChange = (changes: EdgeChange[]): void => {
    runInAction(() => {
      const edges = [...graphStore.selectedEdgeIds]
      let dirty = false
      for (const change of changes) {
        if (change.type !== 'select') continue
        const index = edges.indexOf(change.id)
        if (change.selected && index === -1) edges.push(change.id)
        if (!change.selected && index !== -1) edges.splice(index, 1)
        dirty = true
      }
      if (dirty) graphStore.select(graphStore.selectedNodeIds, edges)
    })
  }

  const onNodeClick: NodeMouseHandler = (event, node) => {
    if (dragMoved.current) {
      dragMoved.current = false
      return
    }
    if (event.metaKey || event.ctrlKey || event.shiftKey) return
    const count = graphStore.selectedNodeIds.length + graphStore.selectedEdgeIds.length
    if (count > 1 && graphStore.selectedNodeIds.includes(node.id)) graphStore.select([node.id], [])
  }

  return (
    <div className="relative h-full w-full" data-testid="graph-canvas">
      <svg className="pointer-events-none absolute h-0 w-0" aria-hidden>
        <defs>
          <marker id="ultra-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
          </marker>
        </defs>
      </svg>
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={agentNodeTypes}
        edgeTypes={flowEdgeTypes}
        connectionLineComponent={FlowConnectionLine}
        className={graphStore.linking ? 'is-linking' : undefined}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={onNodeClick}
        onPaneClick={() => graphStore.clearSelection()}
        onConnect={(connection) => {
          if (graphStore.connectSuppressed) return
          if (connection.source && connection.target) graphStore.connect(connection.source, connection.target)
        }}
        onConnectStart={() => graphStore.armConnect()}
        onConnectEnd={() => graphStore.clearConnectGesture()}
        onNodeDragStart={() => {
          dragMoved.current = false
          graphStore.beginDrag()
        }}
        onNodeDrag={() => {
          dragMoved.current = true
        }}
        onNodeDragStop={() => graphStore.commitDrag()}
        onSelectionDragStart={() => {
          dragMoved.current = false
          graphStore.beginDrag()
        }}
        onSelectionDrag={() => {
          dragMoved.current = true
        }}
        onSelectionDragStop={() => graphStore.commitDrag()}
        onSelectionEnd={() => {
          const inside = new Set(graphStore.selectedNodeIds)
          const edges = graphStore.edgesList
            .filter((edge) => inside.has(edge.source) && inside.has(edge.target))
            .map((edge) => edge.id)
          graphStore.select(graphStore.selectedNodeIds, edges)
        }}
        isValidConnection={isValidConnection}
        panOnDrag={false}
        panActivationKeyCode={null}
        panOnScroll={false}
        zoomOnScroll
        zoomOnPinch
        zoomOnDoubleClick={false}
        minZoom={0.6}
        maxZoom={1.6}
        preventScrolling
        selectionOnDrag={false}
        selectionKeyCode="Shift"
        selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
        selectNodesOnDrag={false}
        deleteKeyCode={null}
        edgesReconnectable={false}
        reconnectRadius={0}
        connectOnClick={false}
        nodesDraggable
        elementsSelectable
        autoPanOnNodeDrag
        autoPanOnConnect
        autoPanOnSelection={false}
        nodeDragThreshold={2}
        connectionRadius={28}
        disableKeyboardA11y
        onlyRenderVisibleElements={false}
        fitView={false}
        defaultViewport={{ x: 0, y: 0, zoom: 1 }}
        proOptions={{ hideAttribution: true }}
        defaultEdgeOptions={{ type: 'flow', reconnectable: false, selectable: true, focusable: false, markerEnd: MARKER }}
      >
        <Background variant={BackgroundVariant.Dots} gap={18} color="var(--text-3)" />
        <MiniMap pannable={false} zoomable={false} />
        <ZoomCluster />
      </ReactFlow>
    </div>
  )
})
