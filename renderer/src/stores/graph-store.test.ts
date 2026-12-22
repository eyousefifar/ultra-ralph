import { beforeEach, describe, expect, it, vi } from "vitest";
import { graphStore } from "./graph-store";
import { bindGraphKeys } from "../components/canvas/graph-keys";

function empty(): typeof graphStore {
  graphStore.loadGraph({ nodes: [], edges: [] });
  return graphStore;
}

beforeEach(() => {
  empty();
});

describe("graph store agents and edges", () => {
  it("adds an agent on the grid and ignores a legacy kind", () => {
    const id = graphStore.addNode({ kind: "agent", label: "Doomed" });
    const node = graphStore.node(id!);
    expect(node?.agent).toBe("zcode");
    expect(node?.purpose).toBe("New agent.");
    expect(node?.md).toMatch(/^agent-\d+\.md$/);
    expect(node?.position).toEqual({ x: 12, y: 240 });
    expect(graphStore.order).toEqual([id!]);
    expect(graphStore.addNode({ kind: "reduce", label: "Join" })).toBeTruthy();
    expect(graphStore.nodes.size).toBe(2);
  });

  it("caps the canvas at 40 nodes and does not push history for the refusal", () => {
    for (let i = 0; i < 40; i++) graphStore.addNode();
    expect(graphStore.undoCount).toBe(40);
    expect(graphStore.addNode()).toBeNull();
    expect(graphStore.lastError).toBe("graph holds the contract maximum of 40 nodes");
    expect(graphStore.undoCount).toBe(40);
    expect(graphStore.nodes.size).toBe(40);
  });

  it("connects an unlabeled pair, selects a duplicate, and refuses a self-loop without history", () => {
    const a = graphStore.addNode({ label: "A" })!;
    const b = graphStore.addNode({ label: "B" })!;
    const first = graphStore.connect(a, b);
    expect(graphStore.edges.get(first!)?.source).toBe(a);
    expect(graphStore.edges.get(first!)?.target).toBe(b);
    const history = graphStore.undoCount;
    expect(graphStore.connect(a, b)).toBe(first);
    expect(graphStore.edges.size).toBe(1);
    expect(graphStore.selectedEdgeIds).toEqual([first!]);
    expect(graphStore.undoCount).toBe(history);
    expect(graphStore.connect(a, a)).toBeNull();
    expect(graphStore.lastError).toBe("a node cannot feed itself");
    expect(graphStore.undoCount).toBe(history);
    expect(graphStore.connect(b, a)).not.toBe(first);
    expect(graphStore.edges.size).toBe(2);
  });

  it("caps edges at 80", () => {
    const nodes = Array.from({ length: 40 }, () => graphStore.addNode()!);
    let made = 0;
    for (let i = 0; i < nodes.length && made < 80; i++) {
      for (let j = 0; j < nodes.length && made < 80; j++) {
        if (i === j) continue;
        expect(graphStore.connect(nodes[i]!, nodes[j]!)).toBeTruthy();
        made += 1;
      }
    }
    const history = graphStore.undoCount;
    expect(graphStore.connect(nodes[39]!, nodes[0]!)).toBeNull();
    expect(graphStore.lastError).toContain("80 edges");
    expect(graphStore.edges.size).toBe(80);
    expect(graphStore.undoCount).toBe(history);
  });

  it("deletes a group as one undo step, including edges that touched a card", () => {
    const a = graphStore.addNode({ label: "A" })!;
    const b = graphStore.addNode({ label: "B" })!;
    const c = graphStore.addNode({ label: "C" })!;
    graphStore.connect(a, b);
    graphStore.select([a, b], []);
    const before = graphStore.undoCount;
    graphStore.removeSelection();
    expect(graphStore.nodes.size).toBe(1);
    expect(graphStore.node(c)?.label).toBe("C");
    expect(graphStore.edges.size).toBe(0);
    expect(graphStore.undoCount).toBe(before + 1);
    graphStore.undo();
    expect(graphStore.nodes.size).toBe(3);
    expect(graphStore.edges.size).toBe(1);
  });

  it("caps undo and redo at 80", () => {
    const id = graphStore.addNode({ label: "A" })!;
    for (let i = 1; i <= 81; i++) graphStore.setLabel(id, `L${i}`);
    expect(graphStore.undoCount).toBe(80);
    for (let i = 0; i < 80; i++) graphStore.undo();
    expect(graphStore.node(id)?.label).toBe("L1");
    graphStore.undo();
    expect(graphStore.node(id)?.label).toBe("L1");
    graphStore.redo();
    expect(graphStore.node(id)?.label).toBe("L2");
  });

  it("pastes +32,+32 twice from the in-memory clipboard, not from a later move", () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const id = graphStore.addNode({
      position: { x: 0, y: 0 },
      label: "Origin",
    })!;
    graphStore.select([id], []);
    expect(graphStore.copy()).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
    graphStore.paste();
    const first = graphStore.selectedNodeIds[0]!;
    expect(graphStore.node(first)?.position).toEqual({ x: 32, y: 32 });
    graphStore.move(first, 100, 100);
    graphStore.paste();
    const second = graphStore.selectedNodeIds[0]!;
    expect(graphStore.node(second)?.position).toEqual({ x: 64, y: 64 });
    expect(graphStore.node(first)?.position).toEqual({ x: 100, y: 100 });
  });

  it("duplicate does not step the stored clipboard", () => {
    const id = graphStore.addNode({
      position: { x: 0, y: 0 },
      label: "Origin",
    })!;
    graphStore.select([id], []);
    graphStore.copy();
    graphStore.duplicate();
    graphStore.paste();
    const xs = graphStore.nodesList.map((node) => node.position.x).sort((a, b) => a - b);
    expect(xs).toEqual([0, 32, 32]);
  });

  it("refuses a paste that would pass 40 nodes without stepping the clipboard", () => {
    const id = graphStore.addNode({ position: { x: 0, y: 0 } })!;
    graphStore.select([id], []);
    graphStore.copy();
    for (let i = 1; i < 40; i++) graphStore.addNode();
    expect(graphStore.paste()).toBe(false);
    expect(graphStore.nodes.size).toBe(40);
    graphStore.undo();
    expect(graphStore.nodes.size).toBe(39);
    expect(graphStore.paste()).toBe(true);
    expect(graphStore.nodesList.at(-1)?.position).toEqual({ x: 32, y: 32 });
  });

  it("records a drag once, and only when coordinates changed", () => {
    const id = graphStore.addNode({ position: { x: 1, y: 2 } })!;
    const before = graphStore.undoCount;
    graphStore.beginDrag();
    graphStore.move(id, 1, 2);
    graphStore.commitDrag();
    expect(graphStore.undoCount).toBe(before);
    graphStore.beginDrag();
    graphStore.move(id, 9, 8);
    graphStore.move(id, 10, 8);
    graphStore.commitDrag();
    expect(graphStore.undoCount).toBe(before + 1);
    graphStore.undo();
    expect(graphStore.node(id)?.position).toEqual({ x: 1, y: 2 });
  });

  it("setAgent clears the model and does not rewrite the markdown filename", () => {
    const id = graphStore.addNode({ model: "UNIQUE_MODEL_OMEGA" })!;
    const md = graphStore.node(id)!.md;
    graphStore.setAgent(id, "claude");
    expect(graphStore.node(id)?.agent).toBe("claude");
    expect(graphStore.node(id)?.model).toBe("");
    expect(graphStore.node(id)?.md).toBe(md);
  });

  it("cut is one undo and edge-only copy does not replace the clipboard", () => {
    const a = graphStore.addNode({ label: "A" })!;
    const b = graphStore.addNode({ label: "B" })!;
    const edge = graphStore.connect(a, b)!;
    graphStore.select([a], []);
    graphStore.copy();
    graphStore.select([], [edge]);
    expect(graphStore.copy()).toBe(false);
    graphStore.cut();
    expect(graphStore.edges.size).toBe(0);
    graphStore.undo();
    expect(graphStore.edges.size).toBe(1);
    graphStore.select([a], []);
    graphStore.paste();
    expect(graphStore.nodesList.some((node) => node.label === "A" && node.position.x === 12 + 32)).toBe(true);
  });
});

describe("graph keyboard", () => {
  it("undoes from the window and ignores shortcuts while an input is focused", () => {
    const unbind = bindGraphKeys();
    const id = graphStore.addNode({ label: "Keep" })!;
    graphStore.select([id], []);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace" }));
    expect(graphStore.nodes.size).toBe(0);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true }));
    expect(graphStore.node(id)?.label).toBe("Keep");
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    const fired = new KeyboardEvent("keydown", {
      key: "Backspace",
      bubbles: true,
    });
    input.dispatchEvent(fired);
    expect(graphStore.nodes.size).toBe(1);
    input.remove();
    unbind();
  });
});
