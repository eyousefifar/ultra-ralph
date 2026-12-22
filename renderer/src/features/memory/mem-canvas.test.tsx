import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemNodeT } from "@shared/contracts/memory";
import { zoomAbout } from "@shared/memory/layout";
import { MemCanvas } from "./mem-canvas";

// jsdom's PointerEvent drops button and pointerId. The canvas contract is button 0.
class TestPointerEvent extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
  }
}
window.PointerEvent = TestPointerEvent as unknown as typeof PointerEvent;

const nodes: MemNodeT[] = [
  {
    id: "u-4877",
    kind: "fact",
    text: "Cite format is link + id. No free text.",
    closed: false,
    depth: 0,
    line: "cite format is link + id",
  },
  {
    id: "u-1944",
    kind: "fact",
    text: "Cite format was free text.",
    closed: true,
    depth: 1,
    line: "cite format was free text",
  },
];

function world(): HTMLElement {
  const node = screen.getByTestId("mem-world");
  if (!(node instanceof HTMLElement)) throw new Error("world missing");
  return node;
}

describe("MemCanvas", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("selects on pointer-up and does not pan from the zoom control", () => {
    const onFocus = vi.fn();
    render(
      <MemCanvas
        nodes={nodes}
        edges={[
          {
            id: "me-4",
            source: "u-4877",
            target: "u-1944",
            type: "SUPERSEDES",
          },
        ]}
        onFocus={onFocus}
      />,
    );
    const card = screen.getByTestId("mem-node-u-4877");
    expect(card.tagName).toBe("BUTTON");
    expect(card).toHaveClass("m-node", "on");
    expect(screen.getByTestId("mem-node-u-1944")).toHaveClass("closed");
    expect(document.getElementById("world")).toBeNull();
    expect(document.querySelector(".g-node")).toBeNull();
    expect(document.getElementById("mem-arrow")).toBeTruthy();
    expect(document.querySelector(".mem-canvas .edge-line.supersedes")).toBeTruthy();

    fireEvent.pointerDown(card, {
      button: 0,
      clientX: 10,
      clientY: 12,
      pointerId: 1,
    });
    fireEvent.pointerUp(card, {
      button: 0,
      clientX: 10,
      clientY: 12,
      pointerId: 1,
    });
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(onFocus).toHaveBeenCalledWith("u-4877");

    onFocus.mockClear();
    fireEvent.pointerDown(card, {
      button: 0,
      clientX: 10,
      clientY: 12,
      pointerId: 2,
    });
    fireEvent.pointerMove(card, {
      button: 0,
      clientX: 24,
      clientY: 12,
      pointerId: 2,
    });
    fireEvent.pointerUp(card, {
      button: 0,
      clientX: 24,
      clientY: 12,
      pointerId: 2,
    });
    expect(onFocus).not.toHaveBeenCalled();
    expect(world().style.transform).toBe("translate(14px, 0px) scale(1)");

    const before = world().style.transform;
    const zoom = screen.getByRole("button", { name: "Zoom in" });
    fireEvent.pointerDown(zoom, {
      button: 0,
      clientX: 4,
      clientY: 4,
      pointerId: 3,
    });
    fireEvent.pointerMove(screen.getByTestId("mem-canvas"), {
      button: 0,
      clientX: 40,
      clientY: 40,
      pointerId: 3,
    });
    fireEvent.pointerUp(zoom, {
      button: 0,
      clientX: 40,
      clientY: 40,
      pointerId: 3,
    });
    expect(world().style.transform).toBe(before);
    expect(onFocus).not.toHaveBeenCalled();
  });

  it("zooms by 1.15, ignores fit without a client size, and listens for wheel non-passively", () => {
    const wheels: unknown[] = [];
    // oxlint-disable-next-line @typescript-eslint/unbound-method -- called with .call(this, ...) below
    const orig = HTMLElement.prototype.addEventListener;
    vi.spyOn(HTMLElement.prototype, "addEventListener").mockImplementation(function (
      this: HTMLElement,
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) {
      if (type === "wheel") wheels.push(options);
      return orig.call(this, type, listener, options);
    });
    render(<MemCanvas nodes={nodes} edges={[]} onFocus={() => {}} />);
    expect(wheels).toContainEqual({ passive: false });

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(world().style.transform).toBe("translate(0px, 0px) scale(1.15)");
    fireEvent.click(screen.getByRole("button", { name: "Fit graph" }));
    expect(world().style.transform).toBe("translate(0px, 0px) scale(1.15)");

    const canvas = screen.getByTestId("mem-canvas");
    const event = new WheelEvent("wheel", {
      deltaY: 100,
      deltaMode: 0,
      cancelable: true,
      bubbles: true,
    });
    canvas.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    const next = zoomAbout(1.15, Math.exp(-100 * 0.0016), { sx: 0, sy: 0 }, { x: 0, y: 0 });
    expect(world().style.transform).toBe(`translate(${next.panX}px, ${next.panY}px) scale(${next.zoom})`);
  });
});
