import { beforeEach, describe, expect, it } from "vitest";
import { ensureOpenGraph, readOpenGraph } from "./graph-io";
import { graphStore } from "./graph-store";
import { projectStore } from "./project-store";

const saved = {
  version: 2 as const,
  name: "notes",
  authoredVersion: 3,
  order: ["node-a"],
  nodes: [
    {
      id: "node-a",
      label: "Alpha",
      agent: "zcode" as const,
      model: "",
      md: "alpha.md",
      purpose: "Writes.",
      position: { x: 12, y: 24 },
    },
  ],
  edges: [],
};

function editingCopy(): void {
  graphStore.loadGraph({
    nodes: [
      {
        id: "node-old",
        label: "Old",
        agent: "zcode",
        position: { x: 0, y: 0 },
      },
    ],
    edges: [],
  });
  graphStore.releaseFile();
  graphStore.setLastError("");
  projectStore.setPath("/tmp/notes-project");
  projectStore.setGraphFile(null);
}

function installGraph(api: { ensure?: () => Promise<unknown>; read?: (name: string) => Promise<unknown> }): void {
  (window as unknown as { ultra: { graph: typeof api } }).ultra = {
    graph: api,
  };
}

beforeEach(() => {
  editingCopy();
});

describe("ensureOpenGraph", () => {
  it("installs result.graph and releases the file for writes", async () => {
    installGraph({
      ensure: async () => ({ name: "notes.graph", graph: saved }),
    });
    await ensureOpenGraph();
    expect(projectStore.graphFile).toBe("notes.graph");
    expect(graphStore.fileWritable).toBe(true);
    expect(graphStore.order).toEqual(["node-a"]);
    expect(graphStore.node("node-a")?.label).toBe("Alpha");
    expect(graphStore.node("node-a")?.position).toEqual({ x: 12, y: 24 });
    expect(graphStore.node("node-old")).toBeUndefined();
    expect(graphStore.authoredVersion).toBe(3);
    expect(graphStore.lastError).toBe("");
  });

  it("records a refused name, keeps the editing copy, and stays held", async () => {
    installGraph({
      ensure: async () => ({
        refused: "graph file does not match CanvasGraph",
        name: "bad.graph",
      }),
    });
    await ensureOpenGraph();
    expect(projectStore.graphFile).toBe("bad.graph");
    expect(graphStore.fileWritable).toBe(false);
    expect(graphStore.order).toEqual(["node-old"]);
    expect(graphStore.node("node-old")?.label).toBe("Old");
    expect(graphStore.lastError).toBe("graph file does not match CanvasGraph");
  });

  it("still installs a bare CanvasGraph from graph read", async () => {
    projectStore.setGraphFile("notes.graph");
    installGraph({ read: async () => saved });
    await readOpenGraph();
    expect(graphStore.fileWritable).toBe(true);
    expect(graphStore.node("node-a")?.md).toBe("alpha.md");
    expect(graphStore.node("node-old")).toBeUndefined();
  });
});
