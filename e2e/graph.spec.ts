import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";

const EDGE_SENTENCE = "Both agents are registered with this flow. Who places the call is not decided yet.";

test.describe.serial(() => {
  test("the empty canvas shows the design call to action", async ({ win }) => {
    await expect(win.getByTestId("empty-state")).toBeVisible();
    await expect(win.getByTestId("empty-state")).toContainText("Empty canvas");
    await win.getByTestId("add-agent").click();
    await expect(win.getByTestId("empty-state")).toHaveCount(0);
  });

  test("minimap, zoom cluster, and edge arrowheads match the design", async ({ win }) => {
    await win.setViewportSize({ width: 1680, height: 1050 });
    await win.getByTestId("theme-dark").click();
    await win.getByTestId("add-agent").click();
    await win.getByTestId("add-agent").click();
    const cards = win.getByTestId("graph-canvas").locator('[data-testid^="node-card-"]');
    const first = (await cards.nth(0).getAttribute("data-testid"))!.replace("node-card-", "");
    const second = (await cards.nth(1).getAttribute("data-testid"))!.replace("node-card-", "");
    await wire(win, first, second);

    const minimap = await win.locator(".react-flow__minimap").evaluate((node) => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return {
        width: rect.width,
        height: rect.height,
        background: style.backgroundColor,
        border: style.borderTopWidth,
      };
    });
    expect(minimap.width).toBe(140);
    expect(minimap.height).toBe(72);
    expect(minimap.background).not.toBe("rgb(255, 255, 255)");
    expect(minimap.border).toBe("1px");

    const zoom = await win.getByTestId("zoom-cluster").evaluate((node) => {
      const style = getComputedStyle(node);
      const buttons = Array.from(node.querySelectorAll("button"));
      return {
        direction: style.flexDirection,
        labels: buttons.map((button) => button.textContent),
        sizes: buttons.map((button) => {
          const rect = button.getBoundingClientRect();
          return [rect.width, rect.height];
        }),
      };
    });
    expect(zoom.direction).toBe("column");
    expect(zoom.labels).toEqual(["+", "−", "⌂"]);
    expect(zoom.sizes.every(([w, h]) => w === 28 && h === 28)).toBe(true);

    const arrow = await win.locator("#ultra-arrow path").evaluate((node) => getComputedStyle(node).fill);
    expect(arrow).not.toBe("none");
    await expect(win.locator(".react-flow__edge-path")).toHaveCount(1);
    await expect(win.locator(".react-flow__edge-path").first()).toHaveAttribute("marker-end", /#ultra-arrow/);
  });

  test("drags the connect dot, shows one unlabeled edge, and undoes a delete", async ({ win }) => {
    test.setTimeout(30_000);
    await win.setViewportSize({ width: 1680, height: 1050 });

    await win.getByTestId("add-agent").click();
    await win.getByTestId("add-agent").click();
    const cards = win.getByTestId("graph-canvas").locator('[data-testid^="node-card-"]');
    await expect(cards).toHaveCount(2);
    const first = (await cards.nth(0).getAttribute("data-testid"))!.replace("node-card-", "");
    const second = (await cards.nth(1).getAttribute("data-testid"))!.replace("node-card-", "");
    await wire(win, first, second);

    await expect(win.locator(".react-flow__edge")).toHaveCount(1);
    await expect(win.getByTestId("edge-label")).toHaveCount(0);

    await win.locator(".react-flow__edge").click();
    await expect(win.getByTestId("inspector-edge-copy")).toHaveText(EDGE_SENTENCE);

    await win.keyboard.press("Delete");
    await expect(win.locator(".react-flow__edge")).toHaveCount(0);
    await win.keyboard.press("Meta+z");
    await expect(win.locator(".react-flow__edge")).toHaveCount(1);
  });

  test("the canvas shows a minimap", async ({ win }) => {
    await expect(win.locator(".react-flow__minimap")).toBeVisible();
  });
});

async function wire(win: Page, sourceId: string, targetId: string): Promise<void> {
  const src = win.getByTestId(`handle-src-${sourceId}`);
  const tgt = win.getByTestId(`handle-tgt-${targetId}`);
  const srcBox = (await src.boundingBox())!;
  const tgtBox = (await tgt.boundingBox())!;
  expect(srcBox && tgtBox).toBeTruthy();
  await win.mouse.move(srcBox.x + srcBox.width / 2, srcBox.y + srcBox.height / 2);
  await win.mouse.down();
  await win.mouse.move(tgtBox.x + tgtBox.width / 2, tgtBox.y + tgtBox.height / 2, { steps: 12 });
  await win.mouse.up();
}
