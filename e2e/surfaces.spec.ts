import { test, expect } from "./fixtures";

const SURFACES = ["chat", "graph", "timeline", "execution", "studio", "memory"] as const;

test("all signed-off surfaces render without page or console errors", async ({ win }) => {
  const errors: string[] = [];
  win.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));
  win.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });

  for (const id of SURFACES) {
    await win.getByTestId(`rail-${id}`).click();
    await expect(win.getByTestId(`rail-${id}`)).toHaveAttribute("aria-current", "true");
    await expect(win.getByTestId("tab-panel")).toBeVisible();
  }

  expect(errors).toEqual([]);
});

test("Run stays disabled until the canvas has an agent", async ({ win }) => {
  await expect(win.getByTestId("run-button")).toBeDisabled();

  await win.evaluate(() => {
    (window as unknown as { __ultraTest?: { loadGateGraph(): void } }).__ultraTest?.loadGateGraph();
  });

  await expect(win.getByTestId("run-button")).toBeEnabled();
  await win.getByTestId("run-button").click();
  await expect(win.getByTestId("run-review")).toBeVisible();
  await expect(win.getByTestId("run-review")).toContainText("Source");
  await expect(win.getByTestId("run-review-confirm")).toBeDisabled();
});
