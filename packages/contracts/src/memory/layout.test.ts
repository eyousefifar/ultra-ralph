import { fitMemory, graphNote, layoutMemory, wheelStrength, zoomFromWheel } from "./layout";

describe("memory layout", () => {
  it("places eight cards in a column and the ninth in the next", () => {
    const ids = Array.from({ length: 9 }, (_, index) => `n${index}`);
    const pos = layoutMemory([ids]);
    expect(pos.n0).toEqual({ x: 36, y: 28 });
    expect(pos.n1).toEqual({ x: 36, y: 28 + 78 + 36 });
    expect(pos.n8).toEqual({ x: 36 + 168 + 88, y: 28 });
  });

  it("fits only when the canvas has a client size", () => {
    expect(fitMemory({ w: 0, h: 400 }, { w: 800, h: 600 })).toBeNull();
    const fitted = fitMemory({ w: 1000, h: 800 }, { w: 500, h: 400 });
    expect(fitted?.zoom).toBeCloseTo(Math.min(2.5, Math.max(0.2, Math.min(1000 / 500, 800 / 400) * 0.92)));
  });

  it("uses line-mode wheel strength and clamps the zoom", () => {
    expect(wheelStrength(1)).toBe(0.04);
    expect(wheelStrength(0)).toBe(0.0016);
    expect(zoomFromWheel(1, 100, 1)).toBe(0.2);
  });

  it("omits the clipped sentence when the walk is complete", () => {
    expect(graphNote(3, "u-4877", false)).toBe("3 memories around u-4877. Depth 2.");
    expect(graphNote(36, "u-h0", true)).toBe("36 memories around u-h0. Depth 2. The rest stay in the lists.");
  });
});
