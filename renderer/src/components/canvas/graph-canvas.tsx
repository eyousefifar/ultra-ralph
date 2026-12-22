import { observer } from "mobx-react-lite";
import { useRef } from "react";
import { runInAction } from "mobx";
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
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { graphStore } from "@/stores/graph-store";
import { EmptyState } from "@/components/shell/empty-state";
import { NODE_H, NODE_W } from "./canvas-curve";
import { flowEdgeTypes, FlowConnectionLine } from "./flow-edge";
import { agentNodeTypes } from "./node-card";

// xyflow wraps a bare marker id in url('#…') itself. Passing `url(...)` here
// produced `url('#url(#ultra-arrow)')` and silently dropped every arrowhead.
const MARKER = "ultra-arrow";

function isValidConnection(connection: Connection | Edge): boolean {
  return connection.source !== connection.target;
}

function ZoomCluster() {
  const { getZoom, zoomTo } = useReactFlow();
  const step = (delta: number): void => {
    const next = Math.min(1.6, Math.max(0.6, Math.round((getZoom() + delta) * 1000) / 1000));
    void zoomTo(next, { duration: 0 });
  };
  return (
    <Panel position="bottom-left" className="ultra-zoom-panel">
      <div
        data-testid="zoom-cluster"
        className="flex flex-col overflow-hidden rounded-[10px] border border-border-strong bg-card text-foreground shadow-float"
      >
        <button
          type="button"
          data-testid="zoom-in"
          aria-label="Zoom in"
          title="Zoom in"
          className="nodrag nopan flex h-7 w-7 items-center justify-center text-[14px] text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
          onClick={() => step(0.1)}
        >
          +
        </button>
        <button
          type="button"
          data-testid="zoom-out"
          aria-label="Zoom out"
          title="Zoom out"
          className="nodrag nopan flex h-7 w-7 items-center justify-center border-t border-border text-[14px] text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
          onClick={() => step(-0.1)}
        >
          −
        </button>
        <button
          type="button"
          data-testid="zoom-reset"
          aria-label="Reset zoom"
          title="Reset zoom"
          className="nodrag nopan flex h-7 w-7 items-center justify-center border-t border-border text-[13px] text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
          onClick={() => void zoomTo(1, { duration: 0 })}
        >
          ⌂
        </button>
      </div>
    </Panel>
  );
}

export const GraphCanvas = observer(function GraphCanvas() {
  const dragMoved = useRef(false);
  const flowNodes: Node[] = [];
  for (const id of graphStore.order) {
    const node = graphStore.nodes.get(id);
    if (!node) continue;
    const x = node.position.x;
    const y = node.position.y;
    flowNodes.push({
      id,
      type: "agent",
      className: "nokey",
      position: { x, y },
      width: NODE_W,
      height: NODE_H,
      selected: graphStore.selectedNodeIds.includes(id),
      data: {},
    });
  }
  const flowEdges: Edge[] = graphStore.edgesList.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    type: "flow",
    selected: graphStore.selectedEdgeIds.includes(edge.id),
    selectable: true,
    reconnectable: false,
    focusable: false,
    markerEnd: MARKER,
  }));

  const onNodesChange = (changes: NodeChange[]): void => {
    runInAction(() => {
      const nodes = [...graphStore.selectedNodeIds];
      let dirty = false;
      for (const change of changes) {
        if (change.type === "position" && change.position)
          graphStore.move(change.id, change.position.x, change.position.y);
        if (change.type !== "select") continue;
        const index = nodes.indexOf(change.id);
        if (change.selected && index === -1) nodes.push(change.id);
        if (!change.selected && index !== -1) nodes.splice(index, 1);
        dirty = true;
      }
      if (dirty) graphStore.select(nodes, graphStore.selectedEdgeIds);
    });
  };

  const onEdgesChange = (changes: EdgeChange[]): void => {
    runInAction(() => {
      const edges = [...graphStore.selectedEdgeIds];
      let dirty = false;
      for (const change of changes) {
        if (change.type !== "select") continue;
        const index = edges.indexOf(change.id);
        if (change.selected && index === -1) edges.push(change.id);
        if (!change.selected && index !== -1) edges.splice(index, 1);
        dirty = true;
      }
      if (dirty) graphStore.select(graphStore.selectedNodeIds, edges);
    });
  };

  const onNodeClick: NodeMouseHandler = (event, node) => {
    if (dragMoved.current) {
      dragMoved.current = false;
      return;
    }
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    const count = graphStore.selectedNodeIds.length + graphStore.selectedEdgeIds.length;
    if (count > 1 && graphStore.selectedNodeIds.includes(node.id)) graphStore.select([node.id], []);
  };

  return (
    <div className="graph-surface relative h-full w-full" data-testid="graph-canvas">
      <svg className="pointer-events-none absolute h-0 w-0" aria-hidden>
        <defs>
          <marker id="ultra-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
            {/* `context-stroke` is not painted by Chromium's SVG marker
                implementation; use the token directly so every edge keeps its
                arrowhead in both themes. */}
            <path d="M 0 0 L 10 5 L 0 10 z" style={{ fill: "var(--accent-ink)" }} />
          </marker>
        </defs>
      </svg>
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={agentNodeTypes}
        edgeTypes={flowEdgeTypes}
        connectionLineComponent={FlowConnectionLine}
        className={graphStore.linking ? "is-linking" : undefined}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={onNodeClick}
        onPaneClick={() => graphStore.clearSelection()}
        onConnect={(connection) => {
          if (graphStore.connectSuppressed) return;
          if (connection.source && connection.target) graphStore.connect(connection.source, connection.target);
        }}
        onConnectStart={() => graphStore.armConnect()}
        onConnectEnd={() => graphStore.clearConnectGesture()}
        onNodeDragStart={() => {
          dragMoved.current = false;
          graphStore.beginDrag();
        }}
        onNodeDrag={() => {
          dragMoved.current = true;
        }}
        onNodeDragStop={() => graphStore.commitDrag()}
        onSelectionDragStart={() => {
          dragMoved.current = false;
          graphStore.beginDrag();
        }}
        onSelectionDrag={() => {
          dragMoved.current = true;
        }}
        onSelectionDragStop={() => graphStore.commitDrag()}
        onSelectionEnd={() => {
          const inside = new Set(graphStore.selectedNodeIds);
          const edges = graphStore.edgesList
            .filter((edge) => inside.has(edge.source) && inside.has(edge.target))
            .map((edge) => edge.id);
          graphStore.select(graphStore.selectedNodeIds, edges);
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
        multiSelectionKeyCode={["Meta", "Control", "Shift"]}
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
        defaultEdgeOptions={{
          type: "flow",
          reconnectable: false,
          selectable: true,
          focusable: false,
          markerEnd: MARKER,
        }}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="var(--canvas-dot)" />
        <MiniMap
          pannable={false}
          zoomable={false}
          className="ultra-minimap"
          bgColor="var(--card)"
          maskColor="var(--accent-soft)"
          nodeColor={(node) => (node.selected ? "var(--accent-ink)" : "var(--text-3)")}
          nodeStrokeColor="var(--border-strong)"
          nodeBorderRadius={3}
          ariaLabel="Graph minimap"
        />
        <ZoomCluster />
      </ReactFlow>
      {graphStore.order.length === 0 && (
        <div className="pointer-events-none absolute inset-0 z-[4]">
          <EmptyState surface="graph" />
        </div>
      )}
    </div>
  );
});
