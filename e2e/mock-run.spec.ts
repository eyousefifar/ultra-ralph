import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

type Stats = Record<string, unknown> & {
  finished?: boolean;
  currentRunId?: string | null;
  settledStatus?: string | null;
  events?: number;
  phase?: string;
  transport?: string;
};

const stats = (win: Page) =>
  win.evaluate(() => (window as unknown as { __ultraTest?: { stats(): Stats } }).__ultraTest?.stats());

/** setPath clears the open graph name, so the canvas load comes second. */
async function seedProject(win: Page): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-mock-project-"));
  await win.evaluate((project) => {
    (
      window as unknown as {
        __ultraTest?: { setProjectPath(dir: string): void };
      }
    ).__ultraTest?.setProjectPath(project);
  }, dir);
  return dir;
}

async function loadPipeline(win: Page): Promise<void> {
  await win.evaluate(() => {
    (window as unknown as { __ultraTest?: { loadGateGraph(): void } }).__ultraTest?.loadGateGraph();
  });
}

async function approveAndConfirm(win: Page): Promise<void> {
  await win.getByTestId("run-button").click();
  await win.getByTestId("run-review-approve").check();
  await win.getByTestId("run-review-confirm").click();
}

test.describe.serial(() => {
  test("confirm plays the handoff fixture into Timeline, one agent at a time", async ({ win }) => {
    test.setTimeout(30_000);
    await win.setViewportSize({ width: 1680, height: 1050 });
    await seedProject(win);
    await loadPipeline(win);
    await win.getByTestId("rail-timeline").click();
    await approveAndConfirm(win);

    await expect.poll(async () => (await stats(win))?.finished, { timeout: 15_000 }).toBe(true);
    const final = (await stats(win)) as Stats;
    expect(final.transport).toBe("mock");
    expect(final.phase).toBe("finished");
    expect(final.settledStatus).toBe("ok");
    const firstEvents = final.events;

    await expect(win.getByTestId("tl-count")).toHaveText("3 agents");
    await expect(win.getByTestId("chip-node-source")).toHaveAttribute("data-status", "ok");
    await expect(win.getByTestId("chip-node-checker")).toHaveAttribute("data-status", "ok");
    await expect(win.getByTestId("chip-node-publish")).toHaveAttribute("data-status", "ok");
    await expect(win.getByTestId("timeline-rows")).toContainText("audience: platform engineers");
    await expect(win.getByTestId("timeline-rows")).toContainText("the draft holds");
    await expect(win.getByTestId("timeline-rows")).toContainText("summary written, cites are link + id");
    await expect(win.getByTestId("replay-note")).toContainText("A live run has no checkpoint to restart from.");
    await expect(win.getByTestId("replay-go")).toBeEnabled();

    await win.getByTestId("replay-from").click();
    await win.getByTestId("replay-from-option-node-checker").click();
    await win.getByTestId("replay-go").click();
    await expect(win.getByTestId("chip-node-source")).toHaveAttribute("data-status", "ok");
    await expect(win.getByTestId("chip-node-checker")).toHaveAttribute("data-status", "running");
    await expect(win.getByTestId("chip-node-publish")).toHaveAttribute("data-status", "queued");
    await expect(win.getByTestId("replay-note")).toContainText("Replaying from Checker");

    const firstRunId = ((await stats(win)) as Stats).currentRunId;
    await approveAndConfirm(win);
    await expect
      .poll(async () => ((await stats(win)) as Stats).currentRunId, {
        timeout: 15_000,
      })
      .not.toBe(firstRunId);
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 15_000 }).toBe(true);
    const second = (await stats(win)) as Stats;
    expect(second.events).toBe(firstEvents);
    expect(second.settledStatus).toBe("ok");
  });

  test("checker-failed hides Publish from Execution and keeps it skipped on the timeline", async ({ win }) => {
    test.setTimeout(30_000);
    await win.setViewportSize({ width: 1680, height: 1050 });
    await seedProject(win);
    await loadPipeline(win);
    await win.evaluate(() => {
      (
        window as unknown as {
          __ultraTest?: { startFixture(name: string): void };
        }
      ).__ultraTest?.startFixture("checker-failed.json");
    });
    await expect.poll(async () => (await stats(win))?.phase, { timeout: 15_000 }).toBe("checker-failed");
    await win.getByTestId("rail-timeline").click();
    await expect(win.getByTestId("chip-node-source")).toHaveAttribute("data-status", "ok");
    await expect(win.getByTestId("chip-node-checker")).toHaveAttribute("data-status", "failed");
    await expect(win.getByTestId("chip-node-publish")).toHaveAttribute("data-status", "skipped");
    await expect(win.getByTestId("timeline-rows")).toContainText("the draft does not hold");
    await expect(win.getByTestId("timeline-rows")).toContainText("did not run");

    await win.getByTestId("rail-execution").click();
    await expect(win.getByTestId("session-tab-node-publish")).toHaveCount(0);
    await expect(win.getByTestId("terminal-container")).toHaveCount(0);
    await expect(win.getByTestId("session-tab-node-source")).toHaveCount(1);
    await expect(win.getByTestId("term-mock")).toBeVisible();
  });
});

test("stop while the mock is waiting kills only that agent", async ({ win }) => {
  test.setTimeout(20_000);
  await seedProject(win);
  await loadPipeline(win);
  await win.getByTestId("rail-timeline").click();
  await win.evaluate(() => {
    (
      window as unknown as {
        __ultraTest?: { startFixture(name: string): void };
      }
    ).__ultraTest?.startFixture("slow.json");
  });
  await expect(win.getByTestId("chip-node-source")).toHaveAttribute("data-status", "running", { timeout: 10_000 });
  await expect(win.getByTestId("run-button")).toHaveText("Stop");
  await win.getByTestId("run-button").click();
  await expect.poll(async () => (await stats(win))?.settledStatus, { timeout: 10_000 }).toBe("cancelled");
  await expect(win.getByTestId("chip-node-source")).toHaveAttribute("data-status", "killed");
  await expect(win.getByTestId("chip-node-checker")).toHaveAttribute("data-status", "queued");
  await expect(win.getByTestId("chip-node-publish")).toHaveAttribute("data-status", "queued");
  await expect(win.getByTestId("run-button")).toBeEnabled();
});
