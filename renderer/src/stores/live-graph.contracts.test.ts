import { describe, expect, it } from "vitest";
import { canvasGraphRefusal } from "@shared/contracts/graph";
import { RendererStartRequest } from "@shared/contracts/protocol";
import { Value } from "@sinclair/typebox/value";
import { graphStore } from "./graph-store";
import { compiledAuthoredGraph } from "./live-graph";

function loadOneNode(label: string): void {
  graphStore.loadGraph({
    nodes: [
      {
        id: "node-demo",
        kind: "agent",
        agent: "zcode",
        label,
        md: "demo.md",
        position: { x: 0, y: 0 },
      },
    ],
    edges: [],
  });
}

describe("compiledAuthoredGraph contract guards", () => {
  it("refuses a label over 80 chars with a readable reason", () => {
    loadOneNode("x".repeat(150));
    const reasons: string[] = [];
    expect(compiledAuthoredGraph((reason) => reasons.push(reason))).toBeNull();
    expect(reasons[0]).toContain("label is 150 characters");
    expect(reasons[0]).toContain("contract allows 80");
  });

  it("a start request has no graph and a long label fails CanvasGraph", () => {
    loadOneNode("Demo task");
    const compiled = compiledAuthoredGraph(() => {});
    expect(compiled?.prompts[0]?.id).toBe("node-demo");
    const request = {
      kind: "start-run" as const,
      graphPath: "run.graph",
      approved: true as const,
      transport: "mock" as const,
    };
    expect(Value.Check(RendererStartRequest, request)).toBe(true);
    expect(
      Value.Check(RendererStartRequest, {
        ...request,
        graph: { id: "authored" },
      }),
    ).toBe(false);
    const canvas = graphStore.toCanvas();
    canvas.nodes[0]!.label = "x".repeat(90);
    expect(canvasGraphRefusal(canvas)).not.toBeNull();
  });
});
