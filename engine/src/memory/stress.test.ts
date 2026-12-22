import { describe, expect, it } from "bun:test";
import { memoryNeighborhood } from "@shared/memory/neighborhood";
import { buildStressCorpus } from "./stress";

describe("memory stress fixture", () => {
  it("clips a hub neighborhood at 36 nodes", () => {
    const corpus = buildStressCorpus();
    expect(corpus.facts).toHaveLength(4000);
    expect(corpus.units.filter((unit) => unit.id.startsWith("u-h"))).toHaveLength(40);
    const walk = memoryNeighborhood("u-h0", corpus.edges);
    const ids = new Set(walk.nodes);
    expect(walk.clipped).toBe(true);
    expect(walk.nodes).toHaveLength(36);
    expect(walk.edges.every((edge) => ids.has(edge.source) && ids.has(edge.target))).toBe(true);
    expect(corpus.edges.some((edge) => !ids.has(edge.source) || !ids.has(edge.target))).toBe(true);
  });
});
