import { describe, expect, it } from "vitest";
import { NODE_W, curve } from "./canvas-curve";

describe("curve", () => {
  it("bows a long horizontal span upward by max(96, span / 5)", () => {
    const span = NODE_W + 41;
    const y = 10;
    const bow = -Math.max(96, span / 5);
    expect(curve(0, y, span, y)).toContain(`${y + bow}`);
  });

  it("does not bow a vertical span", () => {
    expect(curve(0, 0, 0, 400)).not.toContain("-96");
  });
});
