import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect, launchApp } from "./fixtures";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function graphFile(name: string, nodeId: string, label: string, purpose: string): string {
  return JSON.stringify({
    version: 2,
    name,
    authoredVersion: 0,
    order: [nodeId],
    nodes: [
      {
        id: nodeId,
        label,
        agent: "codex",
        model: "",
        md: `${nodeId}.md`,
        purpose,
        position: { x: 80, y: 220 },
      },
    ],
    edges: [],
  });
}

test("every rail works and package authoring opens, edits, saves, compiles, and closes", async ({ app, win }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  win.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));
  win.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  await win.setViewportSize({ width: 1680, height: 1050 });

  // Graph: add an agent to the empty canvas.
  await expect(win.getByTestId("empty-state")).toContainText("Empty canvas");
  await win.getByTestId("add-agent").click();
  await expect(win.getByTestId("graph-count")).toHaveText("1");
  await expect(win.locator('[data-testid^="node-card-"]')).toHaveCount(1);

  // Chat: create a thread, send a local run-request reply, delete the thread.
  await win.getByTestId("rail-chat").click();
  await expect(win.getByTestId("chat-map")).toBeVisible();
  await win.getByTestId("chat-new").click();
  await win.getByTestId("chat-input").fill("Run the graph");
  await win.getByTestId("chat-input").press("Enter");
  await expect(win.getByText("Run stays on the title bar.")).toBeVisible();
  await win.getByTestId("chat-filter").fill("zzz-no-thread");
  await expect(win.getByTestId("chat-filter")).toHaveValue("zzz-no-thread");
  await win.getByTestId("chat-filter").fill("");

  // Timeline + Execution empty states.
  await win.getByTestId("rail-timeline").click();
  await expect(win.getByTestId("tl-empty")).toContainText("No run yet");
  await win.getByTestId("rail-execution").click();
  await expect(win.getByTestId("execution-empty")).toContainText("No harness running");

  // Studio: prompt editor for the canvas agent, then the workflow package authoring view.
  await win.getByTestId("rail-studio").click();
  await expect(win.getByTestId("prompt-editor")).toBeVisible();
  await win.getByTestId("studio-mode-workflows").click();
  const pkg = tempDir("ultra-all-package-");
  fs.cpSync(path.resolve("fixtures/workflows/welcome"), pkg, { recursive: true });
  app.setPickDirectory(pkg);
  await win.getByTestId("package-open").click();
  await expect(win.getByTestId("package-tree")).toBeVisible();
  await expect(win.getByTestId("package-root")).toContainText(pkg);
  await win.getByTestId("package-file-workflow.json").click();
  await expect(win.getByTestId("package-editor")).toBeVisible();
  await win.getByTestId("package-file-steps/draft.md").click();
  await expect(win.getByTestId("package-editor")).toHaveValue(/# Write a friendly greeting/);
  await win.getByTestId("package-editor").fill("# Draft\n\nEdited in the all-features smoke.\n");
  await win.getByTestId("package-save").click();
  await win.getByTestId("package-compile").click();
  await expect(win.getByTestId("package-lock")).toContainText("ultra/welcome");
  await expect(win.getByTestId("package-problems")).toContainText("No problems.");
  await win.getByTestId("package-close").click();
  await expect(win.getByTestId("package-view")).toContainText("No package open");
  fs.rmSync(pkg, { recursive: true, force: true });

  // Memory setup and Runner marketplace.
  await win.getByTestId("rail-memory").click();
  await expect(win.getByTestId("view-memory")).toBeVisible();
  await expect(win.getByTestId("memory-status")).toHaveText("Not connected");
  await win.getByTestId("rail-runner").click();
  await expect(win.getByTestId("runner-marketplace")).toBeVisible();
  await expect(win.getByTestId("workflow-card-ultra/welcome")).toBeVisible();

  expect(errors).toEqual([]);
});

test("switching projects resets Studio documents and file caches", async () => {
  test.setTimeout(60_000);
  const userData = tempDir("ultra-switch-ud-");
  const alpha = tempDir("ultra-switch-alpha-");
  const beta = tempDir("ultra-switch-beta-");
  fs.writeFileSync(path.join(alpha, "notes.graph"), graphFile("notes", "node-a", "Alpha", "Alpha purpose."));
  fs.writeFileSync(path.join(alpha, "brief.md"), "ALPHA_BRIEF");
  fs.writeFileSync(path.join(beta, "plan.graph"), graphFile("plan", "node-b", "Beta", "Beta purpose."));
  fs.writeFileSync(path.join(beta, "brief.md"), "BETA_BRIEF");
  fs.writeFileSync(
    path.join(userData, "ultra-state.json"),
    JSON.stringify({
      version: 2,
      recentProjects: [alpha],
      open: { projectPath: alpha, graphFile: "notes.graph" },
    }),
  );

  const app = await launchApp({ userData });
  try {
    const win = app.win;
    await win.setViewportSize({ width: 1680, height: 1050 });
    await expect(win.getByTestId("titlebar-filename")).toHaveText("notes.graph");
    await win.getByTestId("rail-studio").click();
    await expect(win.getByTestId("prompt-editor")).toContainText("Alpha purpose.");
    await win.getByRole("button", { name: "Files" }).click();
    await expect(win.getByRole("button", { name: "brief.md" })).toBeVisible();
    await win.getByRole("button", { name: "Close" }).click();

    app.setPickDirectory(beta);
    await win.getByTestId("project-select").click();
    await win.getByTestId("project-menu-select").click();
    await expect(win.getByTestId("titlebar-filename")).toHaveText("plan.graph");
    await win.getByTestId("rail-graph").click();
    await expect(win.locator('[data-testid^="node-card-"]')).toHaveCount(1);
    await win.getByTestId("rail-studio").click();
    await expect(win.getByTestId("prompt-editor")).toContainText("Beta purpose.");
    await expect(win.getByTestId("prompt-editor")).not.toContainText("Alpha purpose.");
  } finally {
    await app.close();
    for (const dir of [userData, alpha, beta]) fs.rmSync(dir, { recursive: true, force: true });
  }
});
