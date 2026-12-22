import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, launchApp } from "./fixtures";

// The project `.graph` file is the canvas. Prefs keep run summaries, not the graph,
// and not budgets. A truncated temp file must not replace a good prefs file.

function launchWith(userData: string) {
  return launchApp({
    env: { ULTRA_TEST: "1", ULTRA_MOCK: "1" },
    userData,
    keep: true,
  });
}

async function setProject(win: Page, dir: string): Promise<void> {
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

async function confirmMock(win: Page): Promise<void> {
  await win.getByTestId("run-button").click();
  await expect(win.getByTestId("run-review")).toBeVisible();
  await win.getByTestId("run-review-approve").check();
  await win.getByTestId("run-review-confirm").click();
}

const finished = (win: Page) =>
  win.evaluate(
    () =>
      (
        window as unknown as {
          __ultraTest?: { stats(): { finished?: boolean } };
        }
      ).__ultraTest?.stats()?.finished === true,
  );

test("a project graph and its run summary survive an immediate relaunch", async () => {
  test.setTimeout(60_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-relaunch-"));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-project-"));
  const graphFile = path.join(project, "run.graph");
  const stateFile = path.join(userData, "ultra-state.json");

  const app1 = await launchWith(userData);
  const win1 = app1.win;
  await setProject(win1, project);
  await loadCanvas(win1, {
    nodes: [
      {
        id: "node-persist-a",
        kind: "agent",
        agent: "zcode",
        label: "Persist A",
        md: "a.md",
        purpose: "A.",
        position: { x: 80, y: 220 },
      },
      {
        id: "node-persist-b",
        kind: "agent",
        agent: "codex",
        label: "Persist B",
        md: "b.md",
        purpose: "B.",
        position: { x: 400, y: 220 },
      },
    ],
    edges: [],
  });
  await confirmMock(win1);
  await expect.poll(() => finished(win1), { timeout: 20_000 }).toBe(true);
  await expect.poll(() => fs.existsSync(graphFile), { timeout: 10_000 }).toBe(true);
  await expect
    .poll(
      () => {
        try {
          const state = JSON.parse(fs.readFileSync(stateFile, "utf8")) as {
            runs?: Record<string, Array<{ phase?: string; transport?: string }>>;
          };
          return Object.values(state.runs ?? {}).some((list) =>
            list.some((row) => row.phase === "finished" && row.transport === "mock"),
          );
        } catch {
          return false;
        }
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  const onDisk = JSON.parse(fs.readFileSync(graphFile, "utf8")) as {
    nodes?: Array<{ id?: string }>;
  };
  expect(onDisk.nodes?.map((node) => node.id).sort()).toEqual(["node-persist-a", "node-persist-b"]);
  await app1.close();

  const app2 = await launchWith(userData);
  const win2 = app2.win;
  await expect
    .poll(
      () =>
        win2.evaluate(() =>
          (window as unknown as { __ultraTest?: { canvasNodeCount(): number } }).__ultraTest?.canvasNodeCount(),
        ),
      { timeout: 10_000 },
    )
    .toBe(2);
  const again = JSON.parse(fs.readFileSync(stateFile, "utf8")) as {
    runs?: Record<string, unknown[]>;
  };
  expect(Object.values(again.runs ?? {}).some((list) => list.length > 0)).toBe(true);
  await app2.close();
  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(project, { recursive: true, force: true });
});

test("an unlabeled canvas edge survives an immediate relaunch in the project graph file", async () => {
  test.setTimeout(60_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-edge-relaunch-"));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-project-"));
  const graphFile = path.join(project, "run.graph");

  const app1 = await launchWith(userData);
  const win1 = app1.win;
  await setProject(win1, project);
  await loadCanvas(win1, {
    nodes: [
      {
        id: "node-map-a",
        kind: "agent",
        agent: "zcode",
        label: "Map A",
        md: "a.md",
        purpose: "A.",
        position: { x: 80, y: 220 },
      },
      {
        id: "node-map-b",
        kind: "agent",
        agent: "codex",
        label: "Map B",
        md: "b.md",
        purpose: "B.",
        position: { x: 400, y: 220 },
      },
    ],
    edges: [
      {
        id: "edge-map",
        source: "node-map-a",
        target: "node-map-b",
        kind: "field-map",
        fieldMap: { summary: "body" },
      },
    ],
  });
  await confirmMock(win1);
  await expect
    .poll(
      () => {
        try {
          const graph = JSON.parse(fs.readFileSync(graphFile, "utf8")) as {
            edges?: Array<{
              id?: string;
              source?: string;
              target?: string;
              kind?: string;
              fieldMap?: unknown;
            }>;
          };
          const edge = graph.edges?.find((item) => item.id === "edge-map");
          if (!edge || edge.kind !== undefined || edge.fieldMap !== undefined) return undefined;
          return `${edge.source}>${edge.target}`;
        } catch {
          return undefined;
        }
      },
      { timeout: 15_000 },
    )
    .toBe("node-map-a>node-map-b");
  expect(fs.readFileSync(graphFile, "utf8")).not.toContain("fieldMap");
  await app1.close();

  const app2 = await launchWith(userData);
  const win2 = app2.win;
  await win2.getByTestId("rail-graph").click();
  await expect(win2.locator(".react-flow__edge")).toHaveCount(1);
  await expect(win2.getByTestId("edge-label")).toHaveCount(0);
  const restored = JSON.parse(fs.readFileSync(graphFile, "utf8")) as {
    edges?: Array<{ id?: string; source?: string; target?: string }>;
  };
  expect(restored.edges?.find((edge) => edge.id === "edge-map")).toEqual({
    id: "edge-map",
    source: "node-map-a",
    target: "node-map-b",
  });
  await app2.close();
  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(project, { recursive: true, force: true });
});

test("a stale temp file can never end up as the persisted state", async () => {
  test.setTimeout(60_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "ultra-staletmp-"));
  // a good state file plus a truncated leftover from a killed save
  fs.writeFileSync(path.join(userData, "ultra-state.json"), JSON.stringify({ version: 1, skills: [] }));
  fs.writeFileSync(path.join(userData, "ultra-state.json.tmp"), "{TRUNCATED GAR");

  const app = await launchWith(userData);
  const win = app.win;
  await win.waitForTimeout(500);
  await app.close();

  // whatever the quit sequence wrote, the primary state file is valid JSON —
  // the truncated temp never became the state of record
  const after = fs.readFileSync(path.join(userData, "ultra-state.json"), "utf8");
  expect(() => JSON.parse(after)).not.toThrow();
  fs.rmSync(userData, { recursive: true, force: true });
});
