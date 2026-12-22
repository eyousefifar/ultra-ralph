import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, launchApp, type App } from "./fixtures";
import { BASH, writeFakeAsker, writeFakeSlow, writeFakeUntilExit, writeFakeWorker } from "./pty-fakes";

// Interactive PTY behavior end to end. The harness is visible in Execution,
// the prompt is pasted, the operator can type, tab switches keep the ring,
// /exit advances one agent, and Stop kills only the waiting agent.

const stats = (win: Page): Promise<Record<string, unknown> | undefined> =>
  win.evaluate(() =>
    (
      window as unknown as {
        __ultraTest?: { stats(): Record<string, unknown> };
      }
    ).__ultraTest?.stats(),
  );

const termText = (win: Page, sessionId: string): Promise<string> =>
  win.evaluate(
    (id) => (window as unknown as { __ultra?: { termText?: (id: string) => string } }).__ultra?.termText?.(id) ?? "",
    sessionId,
  );

const termInput = (win: Page, sessionId: string, data: string): Promise<void> =>
  win.evaluate(
    (args) => {
      (
        window as unknown as {
          __ultra?: { termInput?: (id: string, data: string) => void };
        }
      ).__ultra?.termInput?.(args.sessionId, args.data);
    },
    { sessionId, data },
  );

/** PTY session id of the waiting tab. Tabs are keyed by node id; the session id is data-pty. */
async function waitingSessionId(win: Page): Promise<string> {
  const pty = await win.locator('[data-state="running"][data-pty]').first().getAttribute("data-pty");
  expect(pty).toBeTruthy();
  return pty!;
}

async function seedProject(win: Page): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-project-"));
  fs.writeFileSync(path.join(dir, "dirty.txt"), "UNCOMMITTED_ALPHA");
  await win.evaluate((project) => {
    (
      window as unknown as {
        __ultraTest?: { setProjectPath(dir: string): void };
      }
    ).__ultraTest?.setProjectPath(project);
  }, dir);
}

async function loadCanvas(win: Page, graph: unknown): Promise<void> {
  await win.evaluate((payload) => {
    (
      window as unknown as {
        __ultraTest?: { loadCanvasGraph(graph: unknown): void };
      }
    ).__ultraTest?.loadCanvasGraph(payload);
  }, graph);
}

async function confirmLive(win: Page): Promise<void> {
  await win.getByTestId("run-button").click();
  await win.getByTestId("transport-live").click();
  await win.getByTestId("run-review-approve").check();
  await win.getByTestId("run-review-confirm").click();
}

interface LaunchOptions {
  fakes: Array<{ agent: string; script: string; argsSuffix?: string }>;
}

async function launch({ fakes }: LaunchOptions): Promise<{ app: App; win: Page }> {
  const routes: Record<string, string> = {
    ULTRA_TEST: "1",
    ULTRA_LIVE: "1",
  };
  for (const { agent, script, argsSuffix } of fakes) {
    routes[`ULTRA_LIVE_CLI_${agent}`] = BASH;
    routes[`ULTRA_LIVE_CLI_ARGS_${agent}`] = argsSuffix === undefined ? script : `${script} ${argsSuffix}`;
  }
  const app = await launchApp({ env: routes });
  const win = app.win;
  await win.setViewportSize({ width: 1680, height: 1050 });
  return { app, win };
}

function agent(id: string, label: string, md: string, x: number) {
  return {
    id,
    kind: "agent",
    agent: "zcode",
    label,
    md,
    purpose: label,
    position: { x, y: 220 },
  };
}

const oneNodeGraph = {
  nodes: [agent("node-pty-a", "Pty Alpha", "Pty Alpha One", 80)],
  edges: [],
};

const twoNodeGraph = {
  nodes: [agent("node-source", "Source", "source task", 80), agent("node-checker", "Checker", "checker task", 400)],
  edges: [{ id: "edge-src-check", source: "node-source", target: "node-checker" }],
};

test.describe(() => {
  test("the harness is visible and a clean exit completes the agent", async () => {
    test.setTimeout(60_000);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-pty-"));
    const script = writeFakeWorker(dir, "fake.sh", "pty-fake ran");
    const { app, win } = await launch({ fakes: [{ agent: "ZCODE", script }] });
    await seedProject(win);
    await loadCanvas(win, oneNodeGraph);
    await confirmLive(win);

    await expect(win.locator('[data-testid="session-tab-node-pty-a"]')).toBeVisible();
    await expect(win.getByTestId("terminal-container")).toBeVisible();
    const sessionId = await waitingSessionId(win);
    await expect.poll(async () => termText(win, sessionId), { timeout: 15_000 }).toContain("FAKE pty-fake ran ready");
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 30_000 }).toBe(true);
    await expect(win.getByTestId("session-tab-node-pty-a")).toHaveAttribute("data-state", "completed");
    // The settled tab shows the last rendered screen (including the dispatched
    // prompt), not a blank xterm after the harness leaves its alternate buffer.
    await expect(win.getByTestId("term-screen")).toContainText("Pty Alpha One");
    await expect(win.getByTestId("term-screen")).toContainText("pty-fake ran");
    await win.getByTestId("rail-timeline").click();
    await expect(win.getByTestId("timeline-rows")).toContainText("pty-fake ran");
    await expect(win.getByTestId("chip-node-pty-a")).toHaveAttribute("data-status", "ok");
    await expect(win.getByTestId("run-error")).toHaveCount(0);
    await app.close();
  });

  test("the operator answers the harness question by typing into the terminal", async () => {
    test.setTimeout(60_000);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-pty-"));
    const script = writeFakeAsker(dir, "asker.sh", "ask-fake ran");
    const { app, win } = await launch({ fakes: [{ agent: "ZCODE", script }] });
    await seedProject(win);
    await loadCanvas(win, oneNodeGraph);
    await confirmLive(win);

    const sessionId = await waitingSessionId(win);
    await expect
      .poll(async () => termText(win, sessionId), { timeout: 15_000 })
      .toContain("Proceed with the change? [y/n]");
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 3_000 }).toBe(false);
    await termInput(win, sessionId, "y\r");
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 30_000 }).toBe(true);
    await win.getByTestId("rail-timeline").click();
    await expect(win.getByTestId("timeline-rows")).toContainText("answer: y");
    await expect(win.getByTestId("chip-node-pty-a")).toHaveAttribute("data-status", "ok");
    await app.close();
  });

  test("tab switching loses nothing: the buffer is intact after a round-trip", async () => {
    test.setTimeout(60_000);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-pty-"));
    const script = writeFakeSlow(dir, "slow.sh", "slow-fake");
    const { app, win } = await launch({ fakes: [{ agent: "ZCODE", script }] });
    await seedProject(win);
    await loadCanvas(win, oneNodeGraph);
    await confirmLive(win);

    const sessionId = await waitingSessionId(win);
    await expect.poll(async () => termText(win, sessionId), { timeout: 15_000 }).toContain("FAKE slow-fake ready");
    await win.getByTestId("rail-graph").click();
    await win.getByTestId("rail-execution").click();
    await expect(win.getByTestId("terminal-container")).toBeVisible();
    const sessionId2 = await waitingSessionId(win);
    expect(sessionId2).toBe(sessionId);
    await expect.poll(async () => termText(win, sessionId2), { timeout: 15_000 }).toContain("FAKE slow-fake ready");
    await expect(win.getByTestId("session-tab-node-pty-a")).toHaveAttribute("data-state", /starting|running/);
    await expect(win.getByTestId("run-button")).toHaveText("Stop");
    await win.getByTestId("run-button").click();
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 30_000 }).toBe(true);
    await app.close();
  });

  test("/exit advances one agent and does not fail Checker", async () => {
    test.setTimeout(60_000);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-pty-"));
    const script = writeFakeUntilExit(dir, "exit.sh", "exit-fake");
    const { app, win } = await launch({ fakes: [{ agent: "ZCODE", script }] });
    await seedProject(win);
    await loadCanvas(win, twoNodeGraph);
    await confirmLive(win);

    const first = await waitingSessionId(win);
    await expect.poll(async () => termText(win, first), { timeout: 15_000 }).toContain("FAKE exit-fake ready");
    await expect(win.getByTestId("session-tab-node-checker")).toHaveCount(0);
    await termInput(win, first, "/exit\r");
    await expect(win.getByTestId("session-tab-node-source")).toHaveAttribute("data-state", "completed", {
      timeout: 20_000,
    });
    await expect(win.getByTestId("session-tab-node-checker")).toBeVisible();
    const second = await waitingSessionId(win);
    expect(second).not.toBe(first);
    await win.getByTestId("rail-timeline").click();
    await expect(win.getByTestId("chip-node-checker")).toHaveAttribute("data-status", "running");
    await expect(win.getByTestId("chip-node-checker")).not.toHaveAttribute("data-status", "failed");
    await expect(win.getByTestId("chip-node-source")).not.toHaveAttribute("data-status", "failed");
    await expect.poll(async () => (await stats(win))?.finished, { timeout: 2_000 }).toBe(false);
    await app.close();
  });

  test("Stop kills only the waiting agent and does not start the next", async () => {
    test.setTimeout(60_000);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-pty-"));
    const script = writeFakeSlow(dir, "slow.sh", "cancel-fake");
    const { app, win } = await launch({ fakes: [{ agent: "ZCODE", script }] });
    await seedProject(win);
    await loadCanvas(win, twoNodeGraph);
    await confirmLive(win);

    await expect(win.getByTestId("session-tab-node-source")).toBeVisible();
    await expect(win.getByTestId("session-tab-node-checker")).toHaveCount(0);
    await expect(win.getByTestId("run-button")).toHaveText("Stop");
    await win.waitForTimeout(1_000);
    await win.getByTestId("run-button").click();
    await expect.poll(async () => (await stats(win))?.settledStatus, { timeout: 30_000 }).toBe("cancelled");
    await expect(win.getByTestId("session-tab-node-checker")).toHaveCount(0);
    await win.getByTestId("rail-timeline").click();
    await expect(win.getByTestId("chip-node-source")).toHaveAttribute("data-status", "killed");
    await expect(win.getByTestId("chip-node-checker")).toHaveAttribute("data-status", "queued");
    await expect(win.getByTestId("run-button")).toBeEnabled();
    await expect(win.getByTestId("run-error")).toHaveCount(0);
    await app.close();
  });

  test("a skipped agent never gets an xterm", async () => {
    test.setTimeout(30_000);
    const { app, win } = await launch({ fakes: [] });
    await seedProject(win);
    await win.evaluate(() => {
      (window as unknown as { __ultraTest?: { loadGateGraph(): void } }).__ultraTest?.loadGateGraph();
    });
    await win.evaluate(() => {
      (
        window as unknown as {
          __ultraTest?: { startFixture(name: string): void };
        }
      ).__ultraTest?.startFixture("checker-failed.json");
    });
    await expect.poll(async () => (await stats(win))?.phase, { timeout: 15_000 }).toBe("checker-failed");
    await win.getByTestId("rail-execution").click();
    await expect(win.getByTestId("session-tab-node-publish")).toHaveCount(0);
    await expect(win.getByTestId("terminal-container")).toHaveCount(0);
    await app.close();
  });
});
