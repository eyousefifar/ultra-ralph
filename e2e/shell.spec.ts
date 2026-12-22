import { test, expect } from "./fixtures";

const SURFACES = ["chat", "graph", "timeline", "execution", "studio", "memory"] as const;

test("rail exposes the six surfaces and switches the active panel", async ({ win }) => {
  for (const id of SURFACES) {
    await expect(win.getByTestId(`rail-${id}`)).toBeVisible();
  }
  await expect(win.getByTestId("rail-graph")).toHaveAttribute("aria-current", "true");
  await expect(win.getByTestId("rail-forge")).toHaveCount(0);
  await expect(win.getByTestId("rail-system")).toHaveCount(0);
  await expect(win.getByRole("tablist")).toHaveCount(0);

  await win.getByTestId("rail-timeline").click();
  await expect(win.getByTestId("rail-timeline")).toHaveAttribute("aria-current", "true");
  await expect(win.getByTestId("tab-panel")).toContainText("No run yet. Press Run…");
});
