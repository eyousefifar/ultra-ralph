import { test, expect } from "./fixtures";

test('launches a window titled "Ultra Ralph" with the mock/test flags wired through', async ({ win }) => {
  await expect(win).toHaveTitle("Ultra Ralph");
  const flags = await win.evaluate(() => window.ultra.flags);
  expect(flags.mock).toBe(true);
  expect(flags.test).toBe(true);
  expect(flags.mockScript).toBe("fixtures/graph-run.json");
});
