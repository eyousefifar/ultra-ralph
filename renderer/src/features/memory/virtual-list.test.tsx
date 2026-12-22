import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { VirtualList } from "./virtual-list";

function installOffset(height: number, width: number): () => void {
  const proto = HTMLElement.prototype;
  const prevH = Object.getOwnPropertyDescriptor(proto, "offsetHeight");
  const prevW = Object.getOwnPropertyDescriptor(proto, "offsetWidth");
  Object.defineProperty(proto, "offsetHeight", {
    configurable: true,
    get: () => height,
  });
  Object.defineProperty(proto, "offsetWidth", {
    configurable: true,
    get: () => width,
  });
  return () => {
    if (prevH) Object.defineProperty(proto, "offsetHeight", prevH);
    if (prevW) Object.defineProperty(proto, "offsetWidth", prevW);
  };
}

describe("VirtualList", () => {
  const restores: Array<() => void> = [];
  afterEach(() => {
    while (restores.length > 0) restores.pop()?.();
  });

  it("mounts well under 100 buttons for 4,000 rows", () => {
    restores.push(installOffset(480, 280));
    const rows = Array.from({ length: 4000 }, (_, index) => `Row ${index}`);
    render(
      <VirtualList
        count={rows.length}
        getRow={(index) => rows[index]}
        scrollKey=""
        testId="rows"
        empty="Nothing matches."
        renderRow={(row) => <button type="button">{row}</button>}
      />,
    );
    const buttons = screen.getAllByRole("button");
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.length).toBeLessThan(40);
    expect(screen.getByText("Row 0")).toBeInTheDocument();
    expect(screen.queryByText("Row 30")).toBeNull();
    expect(screen.queryByText("Row 3999")).toBeNull();
  });

  it("resets scroll when the search key changes", () => {
    const proto = HTMLElement.prototype;
    const prev = Object.getOwnPropertyDescriptor(proto, "scrollTop");
    const sets: number[] = [];
    Object.defineProperty(proto, "scrollTop", {
      configurable: true,
      get: () => 120,
      set(value: number) {
        sets.push(value);
      },
    });
    restores.push(() => {
      if (prev) Object.defineProperty(proto, "scrollTop", prev);
    });
    const view = render(
      <VirtualList
        count={4}
        getRow={(index) => `Row ${index}`}
        scrollKey=""
        testId="rows"
        empty=""
        renderRow={(row) => <span>{row}</span>}
      />,
    );
    sets.length = 0;
    view.rerender(
      <VirtualList
        count={4}
        getRow={(index) => `Row ${index}`}
        scrollKey="link"
        testId="rows"
        empty=""
        renderRow={(row) => <span>{row}</span>}
      />,
    );
    expect(sets).toContain(0);
  });
});
