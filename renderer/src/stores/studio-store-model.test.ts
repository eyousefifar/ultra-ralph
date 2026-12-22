import { runInAction } from "mobx";
import { afterEach, describe, expect, it, vi } from "vitest";
import { graphStore } from "./graph-store";
import { studioStore } from "./studio-store";

afterEach(() => {
  studioStore.resetForTest();
  runInAction(() => {
    graphStore.nodes.clear();
    graphStore.edges.clear();
    graphStore.order = [];
    graphStore.selectedNodeIds = [];
    graphStore.selectedEdgeIds = [];
  });
  delete window.ultra;
});

describe("StudioStore harness and model", () => {
  it("accepts OMP as a harness and ignores unknown harness ids", () => {
    studioStore.setHarness("omp");
    expect(studioStore.harnessId).toBe("omp");
    studioStore.setHarness("bogus");
    expect(studioStore.harnessId).toBe("omp");
  });

  it("omits the model for the harness default and sends it when selected", async () => {
    const session = vi.fn();
    window.ultra = { studio: { session } } as unknown as typeof window.ultra;
    studioStore.seedFrozen("node-a", "# Agent\n\nHi.\n");
    studioStore.focus("node-a");
    expect(studioStore.model).toBe("");

    await studioStore.send("first instruction");
    const first = session.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(first).toMatchObject({ kind: "start" });
    expect(first).not.toHaveProperty("model");

    studioStore.endSession();
    studioStore.setModel("model-x");
    expect(studioStore.model).toBe("model-x");
    session.mockClear();
    await studioStore.send("second instruction");
    const second = session.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(second).toMatchObject({ kind: "start", model: "model-x" });
  });

  it("initializes the model from the focused graph node", () => {
    graphStore.replaceCanvas({
      version: 2,
      name: "notes",
      authoredVersion: 0,
      order: ["node-a"],
      nodes: [
        {
          id: "node-a",
          label: "Alpha",
          agent: "zcode",
          model: "node-model",
          md: "a.md",
          purpose: "Alpha purpose.",
          position: { x: 0, y: 0 },
        },
      ],
      edges: [],
    });
    studioStore.focus("node-a");
    expect(studioStore.model).toBe("node-model");
  });
});
