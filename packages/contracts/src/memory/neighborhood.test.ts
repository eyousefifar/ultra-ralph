import { AUTHORED_EDGES } from "./seed";
import { edgesInSet, memoryNeighborhood, type StoredEdge } from "./neighborhood";

describe("memory neighborhood", () => {
  it("keeps the cite cluster under the cap", () => {
    const walk = memoryNeighborhood("u-4877", AUTHORED_EDGES);
    expect(walk.clipped).toBe(false);
    expect(walk.nodes.length).toBeLessThan(36);
    expect(walk.nodes).toEqual(expect.arrayContaining(["u-4877", "u-2201", "u-1944"]));
    expect(walk.edges.map((edge) => edge.type).sort()).toEqual(["DERIVED_FROM", "SUPERSEDES"]);
  });

  it("drops an edge when an end is outside the set", () => {
    const edges: StoredEdge[] = [
      { id: "in", source: "u-4877", target: "u-2201", type: "DERIVED_FROM" },
      { id: "out", source: "u-4877", target: "u-9999", type: "DERIVED_FROM" },
      { id: "other", source: "u-1", target: "u-2", type: "RELATED_TO" },
    ];
    const kept = edgesInSet(edges, new Set(["u-4877", "u-2201"]));
    expect(kept.map((edge) => edge.id)).toEqual(["in"]);
  });

  it("caps drawn edges at 400 and marks the neighborhood clipped", () => {
    const edges: StoredEdge[] = [];
    const ids = ["u-h0"];
    for (let i = 0; i < 35; i += 1) {
      const id = `u-f${i}`;
      ids.push(id);
      edges.push({ id: `hub-${i}`, source: id, target: "u-h0", type: "DERIVED_FROM" });
    }
    let n = 0;
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        n += 1;
        edges.push({ id: `e${n}`, source: ids[i]!, target: ids[j]!, type: "SUPERSEDES" });
      }
    }
    const walk = memoryNeighborhood("u-h0", edges);
    expect(walk.nodes).toHaveLength(36);
    expect(walk.edges).toHaveLength(400);
    expect(walk.clipped).toBe(true);
  });

  it("clips a wide hub at 36 nodes and drops the edges that leave the set", () => {
    const edges: StoredEdge[] = [];
    for (let i = 0; i < 80; i += 1) {
      edges.push({
        id: `e${i}`,
        source: `u-f${i}`,
        target: "u-h0",
        type: "DERIVED_FROM",
      });
    }
    edges.push({
      id: "far",
      source: "u-f0",
      target: "u-f79",
      type: "SUPERSEDES",
    });
    const walk = memoryNeighborhood("u-h0", edges);
    const ids = new Set(walk.nodes);
    expect(walk.clipped).toBe(true);
    expect(walk.nodes).toHaveLength(36);
    expect(walk.edges.every((edge) => ids.has(edge.source) && ids.has(edge.target))).toBe(true);
    expect(walk.edges.some((edge) => edge.id === "far")).toBe(false);
  });
});
