# Graph

Audience: an implementation agent. Read `00-architecture.md` first.

Visual and interaction contract: the graph section of `design/ui/index.html`, `.g-node` / `.edge-line` in `design/ui/styles.css`, and the pointer, keyboard, and history functions in `design/ui/app.js` (`drawEdges`, `curve`, `graphSnapshot`, `removeSelection`, `keyBlocked`, connect drag).

This PR adds the canvas and the `.graph` file. It does not delete `GraphDef`. The runs PR deletes ports, gates, and edge kinds. Until then, do not lower a canvas arrow into `kind: 'data' | 'check' | 'field-map' | 'fan-in' | 'branch'`.

## Contract

Card

- Fixed 176×112. Fields: status pip, name, harness, markdown filename, one purpose line.
- The pip comes from the run. It is not stored in the file.
- One "+ Agent" control. No "+ Reduce". No "+ Text agent".

Edge

- Unlabeled arrow from the source card's right side toward the target card.
- A long horizontal span (wider than 176 + 40) bows upward by `max(96, span / 5)`. Copy `curve()` from `design/ui/app.js`.
- One ordered pair. A second drop of the same pair selects the existing edge. The reverse pair is a second edge. No parallel offset.
- Self-loops are refused and do not push history.
- No reconnect. No label. No port id.

Inspector

- No selection: short empty copy.
- One agent: name, harness, model, markdown, purpose, and "Registered with" every other agent on the canvas. Not the neighbors.
- One edge: the two names and the sentence "Both agents are registered with this flow. Who places the call is not decided yet."
- Two or more selected: the multi inspector, not a single card.

Pointer and keys

- Drag the connect dot to connect. A plain drag on empty canvas does not pan and does not marquee.
- Drag a card to move it. Group drag moves every selected card. History records the drag once, on drop, and only if coordinates changed.
- Wheel zoom and the +/- / reset cluster. Range 0.6–1.6. Reset is zoom 1, not fit-to-content. Zoom toward the pointer for the wheel.
- Shift-drag on empty canvas is a marquee. An edge is selected only when both ends are inside the rectangle.
- Cmd-click or Ctrl-click toggles a card. A click on a selected card with no modifier and no movement, while a group is selected, selects that card alone.
- Cmd/Ctrl+A selects every card and every edge. Delete and Backspace remove the selection as one undo step, including edges that touched a deleted card.
- Cmd/Ctrl+C, X, V, D. The clipboard is in memory, not the system clipboard. Paste and duplicate offset by +32,+32 and retarget edges. A second paste steps another +32,+32. Cut is copy plus delete, one undo step.
- Cmd/Ctrl+Z undo. Shift+Cmd/Ctrl+Z and Cmd/Ctrl+Y redo. Cap 80. Selection changes are not historic.
- Shortcuts do nothing while the target or `document.activeElement` is an input, textarea, select, or contenteditable, while the palette or review sheet is open, or while a Studio file sheet is open. Arrow keys do not nudge cards.
- Escape cancels an in-progress connect, then clears the selection. Earlier Escape layers are in `01-shell.md`.
- Clicking empty canvas clears the selection.
- Adding an agent appends it to `order`. Default harness `zcode`, purpose `New agent.`, filename `agent-N.md`, position on a 5-column grid.

Limits: 40 nodes. That is the existing `MAX_NODES`.

## Current code

| File | What is wrong |
| --- | --- |
| `app/src/shared/contracts/graph.ts` | `GraphNode` has ports and a prompt string. `GraphEdge` has kinds. `GraphReduceNode` exists. Leave this file's run types until the runs PR. Add `CanvasGraph` beside them. |
| `app/src/renderer/src/stores/graph-store.ts` | `PortKind`, `EdgeKind`, `NodeKind` includes reduce, single `selectedNodeId` XOR `selectedEdgeId`, no history. |
| `app/src/renderer/src/components/canvas/graph-canvas.tsx` | xyflow with default pan-on-drag and reconnect. |
| `node-card.tsx` | Ports and a reduce face. |
| `edge-label.tsx`, `gate-edge.ts` | Labels and gate presentation. Delete both and their tests. |
| `inspector-panel.tsx` | Ports, kind, on-the-wire, prompt ref. |
| `features/graph/graph-view.tsx` | "+ Reduce" and "+ Text agent". |
| `stores/live-graph.ts` | Compiles canvas ports into `GraphDef`. Stop reading ports and kinds. Do not invent a caller. Pass the agent's final-form text once Studio exists. Until then, pass the markdown filename's text or the label, and omit `edges`. |
| `stores/persistence.ts` | Snapshots the old graph into `ultra-state.json`. Point it at the debounced `ultra:graph-write`. |

`@xyflow/react` is `^12.11.6` in `app/package.json`. Keep it.

## File schema

```ts
export const CanvasNode = Type.Object({
  id: NodeId, // ^node-[a-z0-9-]+$
  label: Type.String({ minLength: 1, maxLength: 80 }),
  agent: AgentKind,
  model: Type.String({ maxLength: 128 }), // '' means harness default
  md: Type.String({ minLength: 1, maxLength: 120 }),
  purpose: Type.String({ maxLength: 240 }),
  position: Type.Object({ x: Type.Number(), y: Type.Number() }, { additionalProperties: false }),
}, { additionalProperties: false })

export const CanvasEdge = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 80 }),
  source: NodeId,
  target: NodeId,
}, { additionalProperties: false })

export const CanvasGraph = Type.Object({
  version: Type.Literal(2),
  name: Type.String({ minLength: 1, maxLength: 80 }),
  authoredVersion: Type.Integer({ minimum: 0 }),
  order: Type.Array(NodeId, { maxItems: 40 }),
  nodes: Type.Array(CanvasNode, { maxItems: 40 }),
  edges: Type.Array(CanvasEdge, { maxItems: 80 }),
}, { additionalProperties: false })
```

No `kind`, ports, `fieldMap`, `when`, `prompt`, or pip. `order` is the review list and the later run schedule. It is not a caller.

Main validates with TypeBox on read and on write. A file that fails Check is not opened. Show the refusal in the graph view. Do not silently drop fields and save a different graph.

## UI

```
GraphView
  toolbar: + Agent, count, v{authoredVersion}, lastError
  GraphCanvas (ReactFlow)
    Background dots, gap 18
    ZoomCluster: +0.1, −0.1, zoomTo(1)
    MiniMap pannable={false} zoomable={false}
    nodeTypes.agent     module scope
    edgeTypes.flow      module scope
    connectionLineComponent   module scope, dashed, same curve()
  Inspector
```

Set these props. xyflow 12 defaults violate the contract (`panOnDrag` true, `edgesReconnectable` true, `connectOnClick` true, `selectionOnDrag` true, `deleteKeyCode` Backspace).

```tsx
<ReactFlow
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
  multiSelectionKeyCode={['Meta', 'Control']}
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
  proOptions={{ hideAttribution: true }}
  defaultEdgeOptions={{ type: 'flow', reconnectable: false, selectable: true, focusable: false }}
/>
```

Shift-drag marquee on empty canvas: give every node class `nokey`. xyflow starts a selection on Shift even over a node unless the target is under `.nokey`. With that class, Shift on a card toggles and group-drags. Shift on empty canvas marquees. `onPaneClick` clears the selection.

`onSelectionEnd`: xyflow also selects edges that merely touch a hit node. Overwrite the edge set so an edge is selected only when both ends are inside. Controlled `selected` props win on the next render.

Node face, module-scope `nodeTypes`:

- Right handle, `type="source"`, is the connect dot. Class `nodrag nopan`.
- A full-card target handle, opacity 0, `pointer-events: none`, so it does not steal drags. On `onConnectStart`, add `is-linking` on the canvas and set that handle to `pointer-events: all` so the drop hits the card. It is not a port and it has no label.
- Do not render input or output rows.

`FlowEdge` uses `useInternalNode` and the prototype `curve()`. One SVG marker, `context-stroke`. Selected stroke width 2.5. No `EdgeLabelRenderer`.

`isValidConnection` rejects `source === target`. `onConnect` calls `graphStore.connect`.

Keyboard lives on the window, not on xyflow's delete key. Same block list as `keyBlocked` in the prototype, plus CodeMirror (`.cm-editor`). Ignore the shortcuts when this surface is not active.

Store methods on `GraphStore`:

- `addNode`, `connect`, `move` during drag without history, `commitDrag` once if moved.
- `select`, `toggleNode`, `toggleEdge`, `clearSelection`, `selectAll`.
- `removeSelection` as one history entry.
- `copy`, `cut`, `paste`, `duplicate`. Clipboard holds nodes plus edges whose both ends are copied, with positions relative to the selection. Paste retargets ids (`node-new-N`, `edge-new-N`) and offsets.
- `undo`, `redo`.
- `setAgent` also clears `model` to `''`. `setModel`. Both push history.
- `setLabel`, `setMd`, `setPurpose`. Push history. Debounce the text fields so a keystroke is not an entry. Commit on blur.

Snapshot, `structuredClone`, never the DOM and never file bodies:

```ts
type CanvasSnap = {
  order: string[]
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  selection: { nodes: string[]; edges: string[] }
}
```

Push before the mutation, except drag. Clear the redo stack on each new push. Cap 80 by dropping the oldest. An `applying` flag so restore does not push. Restore is one `runInAction`.

Changing harness or model does not rewrite the markdown file.

## Backend

- Open project: list top-level `*.graph`. One file opens it. None creates `<folder-basename>.graph` with `version: 2`, empty `nodes`, empty `edges`, empty `order`, `authoredVersion: 0`. Several files open the one in prefs, or the first sorted name, and the project menu lists the rest (`01-shell.md`).
- `ultra:graph-read` returns the validated object or `{ refused: string }`.
- The renderer store is the editing copy. `watchPersistedState` sends `ultra:graph-write` after 200 ms of quiet. Main checks `CanvasGraph`, then temp + fsync + rename. A refused write surfaces `lastError` and does not clobber the file with a partial.
- A drag updates positions in memory. The debounced write sends one snapshot after the drag, not one per frame.
- `authoredVersion` increments when Studio publishes a frozen agent that this graph pins. The graph PR may leave the field at 0 until the Studio PR.

Do not put the graph back into `ultra-state.json`.

## Libraries

`@xyflow/react` 12. It already has hit testing, zoom, a minimap, and the controlled-store pattern in `graph-canvas.tsx`. A second canvas would redo that for 40 nodes.

Do not add elkjs, dagre, or a layout library. Positions are authored.

Do not use the memory SVG canvas for agents, and do not put memory cards in `.g-node`.

## Performance

- 40 nodes is the ceiling. `onlyRenderVisibleElements` stays false. Culling costs more than it saves here.
- `nodeTypes`, `edgeTypes`, and `connectionLineComponent` are module-scope constants. An inline object remounts every node.
- Apply a drag frame's positions in one `runInAction`. Do not push history per move.
- The card subscribes to its own node, not the whole store.
- No animated edges and no per-edge gate lookup.
- Custom edge math is one path per edge per frame. That holds the 33 ms p95 budget at 40 nodes (`app/e2e/perf.spec.ts`).
- `disableKeyboardA11y` so xyflow does not move cards on arrow keys.

## Delete

- `edge-label.tsx`, `edge-label.test.tsx`, `gate-edge.ts`, `gate-edge.test.ts`.
- Reduce, port, and kind fields from the canvas store and the card.
- "+ Reduce" and "+ Text agent".

Leave `run-engine*.ts`, `graph-gates.ts`, and `app/fixtures/*.json` for the runs PR.

## Tests

Rewrite:

- `graph-store.test.ts` — connect, duplicate pair selects the existing edge, self-loop pushes nothing, cap 40, group delete is one undo, undo/redo cap 80, paste +32,+32 twice, clipboard is not `navigator.clipboard`.
- `graph-canvas.test.tsx`, `node-card.test.tsx` — pip, purpose, filename. No reduce.
- `inspector-panel.test.tsx` — registered-with lists every other agent. Edge shows the fixed sentence.
- `app/e2e/graph.spec.ts` — drag the connect dot. One unlabeled edge. The edge sentence. Undo a delete.

Update `frames.spec.ts` graph screenshots after the cards match. Do not edit the PNGs by hand.

Leave `contracts.test.ts` and `run-engine.*.test.ts` on the old `GraphDef` until the runs PR.

## Do not

- Do not pan the agent canvas by dragging it.
- Do not reconnect an existing arrow.
- Do not decide who places a call. The inspector sentence is the whole design.
- Do not store transcripts, pips, or markdown bodies in the `.graph` file.
- Do not call `fitView` on load. The saved positions are the layout.
