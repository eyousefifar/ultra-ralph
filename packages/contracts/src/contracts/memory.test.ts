import { Value } from "@sinclair/typebox/value";
import { Neighborhood } from "./memory";

const node = {
  id: "u-4877",
  kind: "fact" as const,
  text: "Cite format is link + id. No free text.",
  closed: false,
  depth: 0,
  line: "cite format is link + id",
};

describe("memory ipc", () => {
  it("rejects vectors and a 37th node", () => {
    expect(Value.Check(Neighborhood, { nodes: [node], edges: [], clipped: false })).toBe(true);
    expect(
      Value.Check(Neighborhood, {
        nodes: [node],
        edges: [],
        clipped: false,
        vectors: [[1]],
      }),
    ).toBe(false);
    expect(
      Value.Check(Neighborhood, {
        nodes: Array.from({ length: 37 }, () => node),
        edges: [],
        clipped: true,
      }),
    ).toBe(false);
  });
});
