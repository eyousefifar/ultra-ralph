import { makeAutoObservable } from "mobx";
import type { CanvasGraphT } from "@shared/contracts/graph";
import {
  copy as copySelection,
  cut as cutSelection,
  duplicate as duplicateSelection,
  paste as pasteSelection,
} from "./graph-clipboard";
import {
  addNode as addNodeEdit,
  clearSelection as clearSelectionEdit,
  connect as connectEdit,
  move as moveEdit,
  removeNode as removeNodeEdit,
  removeSelection as removeSelectionEdit,
  select as selectEdit,
  selectAll as selectAllEdit,
  setAgent as setAgentEdit,
  setLabel as setLabelEdit,
  setMd as setMdEdit,
  setModel as setModelEdit,
  setNodePromptRef as setNodePromptRefEdit,
  setPurpose as setPurposeEdit,
  toggleEdge as toggleEdgeEdit,
  toggleNode as toggleNodeEdit,
} from "./graph-edit";
import {
  beginDrag as beginDragEdit,
  commitDrag as commitDragEdit,
  redo as redoEdit,
  undo as undoEdit,
} from "./graph-history";
import { applyCanvas, loadLoose, toCanvasGraph } from "./graph-load";
import {
  fingerprint,
  type AddNodeSpec,
  type AgentKind,
  type CanvasEdgeModel,
  type CanvasNodeModel,
  type CanvasSnap,
  type Clip,
  type GraphEditState,
  type LooseGraphInput,
} from "./graph-model";

export type { AgentKind, CanvasEdgeModel, CanvasNodeModel };
export type GraphNodeModel = CanvasNodeModel;
export type GraphEdgeModel = CanvasEdgeModel;
export { MAX_EDGES, MAX_HISTORY, MAX_NODES } from "./graph-model";

export class GraphStore implements GraphEditState {
  nodes = new Map<string, CanvasNodeModel>();
  edges = new Map<string, CanvasEdgeModel>();
  order: string[] = [];
  name = "graph";
  authoredVersion = 0;
  selectedNodeIds: string[] = [];
  selectedEdgeIds: string[] = [];
  lastError = "";
  past: CanvasSnap[] = [];
  future: CanvasSnap[] = [];
  clip: Clip | null = null;
  dragSnap: CanvasSnap | null = null;
  applying = false;
  linking = false;
  connectSuppressed = false;
  /** False after a refused read so a debounced write cannot replace that file. */
  fileWritable = true;

  constructor() {
    makeAutoObservable(this);
  }

  get version(): number {
    return this.authoredVersion;
  }

  bumpVersion(): void {
    this.authoredVersion += 1;
  }

  get nodesList(): CanvasNodeModel[] {
    return this.order.flatMap((id) => {
      const node = this.nodes.get(id);
      return node ? [node] : [];
    });
  }

  get edgesList(): CanvasEdgeModel[] {
    return [...this.edges.values()];
  }

  get undoCount(): number {
    return this.past.length;
  }

  get redoCount(): number {
    return this.future.length;
  }

  get graphFingerprint(): string {
    return fingerprint(this);
  }

  node(id: string): CanvasNodeModel | undefined {
    return this.nodes.get(id);
  }

  edge(id: string): CanvasEdgeModel | undefined {
    return this.edges.get(id);
  }

  setLastError(message: string): void {
    this.lastError = message;
  }

  holdFile(): void {
    this.fileWritable = false;
  }

  releaseFile(): void {
    this.fileWritable = true;
  }

  armConnect(): void {
    this.linking = true;
    this.connectSuppressed = false;
  }

  suppressConnect(): void {
    this.linking = false;
    this.connectSuppressed = true;
  }

  clearConnectGesture(): void {
    this.linking = false;
    this.connectSuppressed = false;
  }

  loadGraph(graph: LooseGraphInput): void {
    loadLoose(this, graph);
  }

  replaceCanvas(raw: unknown): boolean {
    return applyCanvas(this, raw);
  }

  toCanvas(): CanvasGraphT {
    return toCanvasGraph(this);
  }

  exportGraph(): CanvasGraphT {
    return this.toCanvas();
  }

  addNode(spec?: AddNodeSpec): string | null {
    return addNodeEdit(this, spec);
  }

  connect(source: string, target: string, _kind?: string): string | null {
    return connectEdit(this, source, target);
  }

  move(id: string, x: number, y: number): void {
    moveEdit(this, id, x, y);
  }

  moveNode(id: string, x: number, y: number): void {
    this.move(id, x, y);
  }

  beginDrag(): void {
    beginDragEdit(this);
  }

  commitDrag(): void {
    commitDragEdit(this);
  }

  select(nodes: string[], edges: string[]): void {
    selectEdit(this, nodes, edges);
  }

  toggleNode(id: string): void {
    toggleNodeEdit(this, id);
  }

  toggleEdge(id: string): void {
    toggleEdgeEdit(this, id);
  }

  clearSelection(): void {
    clearSelectionEdit(this);
  }

  selectAll(): void {
    selectAllEdit(this);
  }

  removeSelection(): void {
    removeSelectionEdit(this);
  }

  removeNode(id: string): void {
    removeNodeEdit(this, id);
  }

  copy(): boolean {
    return copySelection(this);
  }

  cut(): boolean {
    return cutSelection(this);
  }

  paste(): boolean {
    return pasteSelection(this);
  }

  duplicate(): boolean {
    return duplicateSelection(this);
  }

  undo(): void {
    undoEdit(this);
  }

  redo(): void {
    redoEdit(this);
  }

  setAgent(id: string, agent: AgentKind): void {
    setAgentEdit(this, id, agent);
  }
  setNodeAgent(id: string, agent: AgentKind): void {
    this.setAgent(id, agent);
  }
  setModel(id: string, model: string): void {
    setModelEdit(this, id, model);
  }
  setNodeModel(id: string, model: string): void {
    this.setModel(id, model);
  }
  setLabel(id: string, label: string): void {
    setLabelEdit(this, id, label);
  }
  setMd(id: string, md: string): void {
    setMdEdit(this, id, md);
  }
  setPurpose(id: string, purpose: string): void {
    setPurposeEdit(this, id, purpose);
  }
  setNodePromptRef(id: string, ref: { version: number; hash: string } | null): void {
    setNodePromptRefEdit(this, id, ref);
  }
}

export const graphStore = new GraphStore();
