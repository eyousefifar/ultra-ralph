import type { CanvasNodeT } from "@shared/contracts/graph";

export type AgentKind = CanvasNodeT["agent"];

export const MAX_NODES = 40;
export const MAX_EDGES = 80;
export const MAX_HISTORY = 80;

export function nodeCapError(): string {
  return `graph holds the contract maximum of ${MAX_NODES} nodes`;
}

export function edgeCapError(): string {
  return `graph holds the contract maximum of ${MAX_EDGES} edges`;
}

const AGENTS = new Set<string>(["zcode", "codex", "claude", "gemini", "grok", "omp"]);

export function isAgentKind(value: unknown): value is AgentKind {
  return typeof value === "string" && AGENTS.has(value);
}

export interface CanvasNodeModel {
  id: string;
  label: string;
  agent: AgentKind;
  model: string;
  md: string;
  purpose: string;
  position: { x: number; y: number };
  promptRef?: { version: number; hash: string };
}

export interface CanvasEdgeModel {
  id: string;
  source: string;
  target: string;
}

export interface CanvasSnap {
  order: string[];
  nodes: CanvasNodeModel[];
  edges: CanvasEdgeModel[];
  selection: { nodes: string[]; edges: string[] };
}

export interface ClipNode {
  id: string;
  label: string;
  agent: AgentKind;
  model: string;
  md: string;
  purpose: string;
  x: number;
  y: number;
  promptRef?: { version: number; hash: string };
}

export interface ClipEdge {
  source: string;
  target: string;
}

export interface Clip {
  nodes: ClipNode[];
  edges: ClipEdge[];
}

/** Legacy in-memory loads still carry ports and kinds. The file path does not. */
export interface LooseNodeInput {
  id: string;
  kind?: string;
  agent?: string | null;
  label?: string;
  model?: string;
  md?: string;
  purpose?: string;
  position?: { x: number; y: number };
  inputs?: unknown;
  output?: unknown;
  promptRef?: unknown;
}

export interface LooseEdgeInput {
  id: string;
  source: string;
  target: string;
  sourcePort?: string;
  targetPort?: string;
  kind?: string;
  fieldMap?: unknown;
  when?: string;
  onTheWire?: string;
  runStatus?: string;
}

export interface LooseGraphInput {
  nodes?: LooseNodeInput[];
  edges?: LooseEdgeInput[];
  name?: string;
  order?: string[];
  authoredVersion?: number;
  version?: number;
}

export interface AddNodeSpec {
  kind?: string;
  agent?: string | null;
  label?: string;
  md?: string;
  purpose?: string;
  model?: string;
  position?: { x: number; y: number };
  inputs?: unknown;
  output?: unknown;
}

export interface GraphEditState {
  nodes: Map<string, CanvasNodeModel>;
  edges: Map<string, CanvasEdgeModel>;
  order: string[];
  name: string;
  authoredVersion: number;
  selectedNodeIds: string[];
  selectedEdgeIds: string[];
  lastError: string;
  past: CanvasSnap[];
  future: CanvasSnap[];
  clip: Clip | null;
  dragSnap: CanvasSnap | null;
  applying: boolean;
  linking: boolean;
  connectSuppressed: boolean;
}

let seq = 0;

export function noteSeq(id: string): void {
  const match = /(\d+)/.exec(id);
  if (!match) return;
  const n = Number(match[1]);
  if (n > seq) seq = n;
}

export function takeSeq(taken: Set<string>, prefix: string): { n: number; id: string } {
  let n = seq + 1;
  while (taken.has(`${prefix}-${n}`)) n += 1;
  seq = n;
  return { n, id: `${prefix}-${n}` };
}

export function promptRefOf(raw: unknown): { version: number; hash: string } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const ref = raw as { version?: unknown; hash?: unknown };
  if (typeof ref.version !== "number" || !Number.isInteger(ref.version) || ref.version < 1) return undefined;
  if (typeof ref.hash !== "string" || !/^[a-f0-9]{7}$/.test(ref.hash)) return undefined;
  return { version: ref.version, hash: ref.hash };
}

export function copyNode(node: CanvasNodeModel): CanvasNodeModel {
  const copy: CanvasNodeModel = {
    id: node.id,
    label: node.label,
    agent: node.agent,
    model: node.model,
    md: node.md,
    purpose: node.purpose,
    position: { x: node.position.x, y: node.position.y },
  };
  if (node.promptRef)
    copy.promptRef = {
      version: node.promptRef.version,
      hash: node.promptRef.hash,
    };
  return copy;
}

export function copyEdge(edge: CanvasEdgeModel): CanvasEdgeModel {
  return { id: edge.id, source: edge.source, target: edge.target };
}

export function sameIds(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) if (left[i] !== right[i]) return false;
  return true;
}

export function fingerprint(state: GraphEditState): string {
  const nodes = state.order
    .map((id) => {
      const node = state.nodes.get(id);
      if (!node) return "";
      const pin = node.promptRef ? `${node.promptRef.version}:${node.promptRef.hash}` : "";
      return [
        node.id,
        node.label,
        node.agent,
        node.model,
        node.md,
        node.purpose,
        node.position.x,
        node.position.y,
        pin,
      ].join("\t");
    })
    .join("\n");
  const edges = [...state.edges.values()].map((edge) => `${edge.id}:${edge.source}>${edge.target}`).join("\n");
  return `${state.name}\t${state.authoredVersion}\n${nodes}\n${edges}`;
}
