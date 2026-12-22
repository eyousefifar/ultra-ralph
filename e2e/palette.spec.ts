import { test, expect } from "./fixtures";

test("the command palette navigates to Studio", async ({ win }) => {
  await win.keyboard.press("Meta+k");
  await expect(win.getByTestId("command-palette-input")).toBeVisible();
  await expect(win.getByTestId("palette-studio")).toBeVisible();
  await expect(win.getByTestId("palette-forge")).toHaveCount(0);
  await expect(win.getByTestId("palette-system")).toHaveCount(0);
  await expect(win.getByTestId("palette-run")).toHaveCount(0);
  await win.getByTestId("palette-studio").click();
  await expect(win.getByTestId("rail-studio")).toHaveAttribute("aria-current", "true");
});

test("Open run review shows the review sheet on Graph", async ({ win }) => {
  await win.keyboard.press("Meta+k");
  await win.getByTestId("palette-review").click();
  await expect(win.getByTestId("rail-graph")).toHaveAttribute("aria-current", "true");
  await expect(win.getByTestId("run-review")).toBeVisible();
});
