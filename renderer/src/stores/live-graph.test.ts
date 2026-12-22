import { beforeEach, describe, expect, it } from "vitest";
import { Value } from "@sinclair/typebox/value";
import { RendererStartRequest } from "@shared/contracts/protocol";
import { compiledAuthoredGraph } from "./live-graph";
import { graphStore } from "./graph-store";
import { studioStore } from "./studio-store";

const refuseReasons: string[] = [];
const refuse = (reason: string): void => {
  refuseReasons.push(reason);
};

function load(
  nodes: Array<Record<string, unknown>>,
  edges: Array<Record<string, unknown>> = [],
  order?: string[],
): void {
  graphStore.loadGraph({ nodes, edges, order } as unknown as Parameters<typeof graphStore.loadGraph>[0]);
}

beforeEach(() => {
  refuseReasons.length = 0;
  studioStore.resetForTest();
  graphStore.loadGraph({ nodes: [], edges: [] });
});

describe("compiledAuthoredGraph", () => {
  it("keeps canvas order and uses the pinned final form", () => {
    load(
      [
        {
          id: "node-a",
          agent: "zcode",
          label: "A",
          md: "a.md",
          position: { x: 0, y: 0 },
        },
        { id: "node-b", agent: "codex", label: "B", position: { x: 1, y: 0 } },
      ],
      [{ id: "edge-ab", source: "node-a", target: "node-b" }],
      ["node-b", "node-a"],
    );
    const pin = studioStore.seedFrozen("node-a", "# A\n\nUNIQUE_PINNED_FORM\n\n## Reads\n- docs/the-gist-of-mobx.md\n");
    studioStore.rememberRead("docs/the-gist-of-mobx.md", "makeObservable lives here");
    graphStore.setNodePromptRef("node-a", pin);
    const compiled = compiledAuthoredGraph(refuse);
    expect(compiled!.prompts.map((row) => row.id)).toEqual(["node-b", "node-a"]);
    expect(compiled).not.toHaveProperty("skillsByNode");
    const pinned = compiled!.prompts[1]?.prompt ?? "";
    expect(pinned).toContain("UNIQUE_PINNED_FORM");
    expect(pinned).toContain("---\ndocs/the-gist-of-mobx.md\n\nmakeObservable lives here");
    expect(pinned).not.toContain("## Reads");
    expect(compiled!.prompts[0]?.prompt).toContain("B");
  });

  it("refuses an empty canvas", () => {
    expect(compiledAuthoredGraph(refuse)).toBeNull();
    expect(refuseReasons.join(" ")).toContain("no agent nodes");
  });

  it("puts the model on the row and the start request carries no graph", () => {
    load([
      {
        id: "node-a",
        agent: "zcode",
        label: "A",
        md: "a.md",
        model: "UNIQUE_MODEL_OMEGA",
        position: { x: 0, y: 0 },
      },
    ]);
    expect(compiledAuthoredGraph(refuse)!.prompts[0]?.model).toBe("UNIQUE_MODEL_OMEGA");
    const request = {
      kind: "start-run" as const,
      graphPath: "run.graph",
      approved: true as const,
      transport: "live" as const,
    };
    expect(Value.Check(RendererStartRequest, request)).toBe(true);
    expect(request).not.toHaveProperty("graph");
  });
});
