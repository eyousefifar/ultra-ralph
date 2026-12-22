import { agentDocument, proseOf, readPaths } from "@shared/studio/document";
import type { ChatPlan } from "@shared/chat/plan";
import { MAX_HISTORY, type AgentKind, type GraphEditState } from "./graph-model";
import { capture } from "./graph-history";
import { addNode, connect, removeSelection, select, setAgent, setNodePromptRef, setPurpose } from "./graph-edit";

export interface ChatWrite {
  path: string;
  text: string;
}

export interface ChatCard {
  title: string;
  meta: string;
  body: string;
  nodeId?: string;
  path?: string;
  front?: string;
}

export interface ChatApplyResult {
  prose: string;
  cards: ChatCard[];
  writes: ChatWrite[];
  follows: string[];
  changed: boolean;
}

function slug(label: string): string {
  const cleaned = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "agent";
}

function freeMd(state: GraphEditState, label: string): string {
  const taken = new Set([...state.nodes.values()].map((node) => node.md));
  const base = slug(label);
  let name = `${base}.md`;
  let n = 2;
  while (taken.has(name)) {
    name = `${base}-${n}.md`;
    n += 1;
  }
  return name;
}

function findLabel(state: GraphEditState, label: string) {
  const want = label.toLowerCase();
  for (const id of state.order) {
    const node = state.nodes.get(id);
    if (node && node.label.toLowerCase() === want) return node;
  }
  return undefined;
}

function nextY(state: GraphEditState): number {
  let max = -Infinity;
  for (const node of state.nodes.values()) max = Math.max(max, node.position.y);
  return Number.isFinite(max) ? max + 150 : 80;
}

function withReads(body: string, paths: string[]): string {
  const next = readPaths(body);
  for (const path of paths) {
    if (!next.includes(path)) next.push(path);
  }
  return agentDocument(proseOf(body), next);
}

function structure(state: GraphEditState): string {
  const snap = capture(state);
  return JSON.stringify({
    order: snap.order,
    nodes: snap.nodes,
    edges: snap.edges,
  });
}

function clipFront(text: string): string {
  return text.length > 4_000 ? text.slice(0, 4_000) : text;
}

/**
 * One canvas edit. A path under `skills/` is not written.
 * `pin` freezes the Studio draft and returns the pin stored on the node.
 */
export function commitChatPlan(
  state: GraphEditState,
  plan: ChatPlan,
  options: {
    harness: AgentKind;
    pin: (id: string, body: string) => { version: number; hash: string } | null;
  },
): ChatApplyResult {
  const before = capture(state);
  const beforeStructure = structure(state);
  const cards: ChatCard[] = [];
  const writes = new Map<string, string>();
  const created: { id: string; label: string }[] = [];
  state.applying = true;
  try {
    if (plan.clear) {
      select(state, [...state.order], [...state.edges.keys()]);
      removeSelection(state);
    }
    const y = state.nodes.size === 0 ? 80 : nextY(state);
    let fresh = 0;
    let prevNew: string | null = null;
    for (const agent of plan.agents) {
      const harness = agent.harness ?? options.harness;
      const purpose = agent.purpose.slice(0, 240);
      const current = plan.clear ? undefined : findLabel(state, agent.label);
      if (current) {
        prevNew = null;
        if (current.agent !== harness) setAgent(state, current.id, harness);
        setPurpose(state, current.id, purpose);
        const owned = new Set([...state.nodes.values()].map((node) => node.md));
        const docs = docsFor(plan, current.label, owned).filter((doc) => doc.path !== current.md);
        const text = withReads(
          agent.body,
          docs.map((doc) => doc.path),
        );
        writes.set(current.md, text);
        for (const doc of docs) writes.set(doc.path, doc.body);
        const ref = options.pin(current.id, text);
        if (ref) setNodePromptRef(state, current.id, ref);
        cards.push({
          title: `Updated ${current.label}`,
          meta: `${current.agent} · ${current.md}`,
          body: purpose,
          nodeId: current.id,
          front: clipFront(text),
        });
        continue;
      }
      const md = freeMd(state, agent.label);
      const id = addNode(state, {
        label: agent.label.slice(0, 80),
        purpose,
        md,
        agent: harness,
        position: { x: 12 + fresh * 200, y },
      });
      fresh += 1;
      if (!id) continue;
      if (prevNew) connect(state, prevNew, id);
      prevNew = id;
      created.push({ id, label: agent.label });
      const owned = new Set([...state.nodes.values()].map((node) => node.md));
      const docs = docsFor(plan, agent.label, owned);
      const text = withReads(
        agent.body,
        docs.map((doc) => doc.path),
      );
      writes.set(md, text);
      for (const doc of docs) writes.set(doc.path, doc.body);
      const ref = options.pin(id, text);
      if (ref) setNodePromptRef(state, id, ref);
      const node = state.nodes.get(id);
      cards.push({
        title: `Created ${agent.label}`,
        meta: `${node?.agent ?? harness} · ${md}`,
        body: purpose,
        nodeId: id,
        front: clipFront(text),
      });
    }
    if (created.length > 1) {
      cards.push({
        title: "Registered in order",
        meta: state.name,
        body: created.map((item) => item.label).join(" → "),
        nodeId: created[0]?.id,
      });
    }
    for (const doc of plan.docs) {
      if (!acceptDoc(doc.path, new Set([...state.nodes.values()].map((node) => node.md)))) continue;
      if (!writes.has(doc.path)) writes.set(doc.path, doc.body);
      cards.push({
        title: `Added ${doc.path}`,
        meta: doc.path,
        body: doc.body.slice(0, 240),
        path: doc.path,
      });
    }
    if (created[0]) select(state, [created[0].id], []);
  } finally {
    state.applying = false;
  }
  const changed = structure(state) !== beforeStructure;
  if (changed) {
    state.past.push(before);
    if (state.past.length > MAX_HISTORY) state.past.shift();
    state.future = [];
  }
  return {
    prose: plan.reply,
    cards,
    writes: [...writes].map(([path, text]) => ({ path, text })),
    follows: plan.follows,
    changed,
  };
}

function safeMarkdown(rel: string): boolean {
  if (rel.length < 4 || rel.length > 240) return false;
  if (rel.startsWith("/") || /^[A-Za-z]:/.test(rel) || rel.includes("\\") || rel.includes("\0")) return false;
  if (!rel.toLowerCase().endsWith(".md")) return false;
  return rel.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part !== "node_modules");
}

function acceptDoc(path: string, owned: Set<string>): boolean {
  if (!safeMarkdown(path)) return false;
  if (path.startsWith("skills/")) return false;
  if (owned.has(path)) return false;
  return true;
}

function docsFor(plan: ChatPlan, label: string, owned: Set<string>) {
  const want = label.toLowerCase();
  return plan.docs.filter((doc) => doc.label.toLowerCase() === want && acceptDoc(doc.path, owned));
}
