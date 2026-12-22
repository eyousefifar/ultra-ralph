import { test, expect } from "./fixtures";

test("marketplace installs a workflow and the Runner completes gates and outputs", async ({ win }) => {
  await win.getByTestId("rail-runner").click();
  await expect(win.getByTestId("runner-marketplace")).toBeVisible();
  await expect(win.getByTestId("workflow-card-ultra/welcome")).toBeVisible();
  await expect(win.getByTestId("workflow-card-ultra/word-count")).toBeVisible();

  await win.getByTestId("workflow-install-ultra/welcome").click();
  await expect(win.getByTestId("runner-wizard")).toBeVisible();
  await win.getByTestId("runner-input-audience").fill("the design team");
  await win.getByTestId("runner-start").click();

  // First gate: brief the greeting.
  await expect(win.getByTestId("gate-panel")).toBeVisible();
  await win.getByTestId("gate-field-audience").fill("the design team");
  await win.getByTestId("gate-field-tone").click();
  await win.getByTestId("gate-field-tone-option-friendly").click();
  await win.getByTestId("gate-action-approve").click();

  // Fake agent draft → second gate.
  await expect(win.getByTestId("gate-panel")).toContainText("Approve the greeting");
  await win.getByTestId("gate-action-revise").click();
  await expect(win.getByTestId("gate-panel")).toContainText("Approve the greeting", { timeout: 10_000 });
  await win.getByTestId("gate-action-approve").click();

  await expect(win.getByTestId("run-step-review")).toHaveAttribute("data-status", "done");
  await expect(win.getByTestId("runner-run")).toContainText("Completed");
  await win.getByTestId("artifact-open-greeting").click();
  await expect(win.getByTestId("artifact-content")).toContainText("greeting");

  // Library keeps the installed workflow and the run history.
  await win.getByTestId("runner-tab-library").click();
  await expect(win.getByTestId("library-item-ultra/welcome")).toBeVisible();
  await expect(win.getByTestId("runner-history")).toContainText("Welcome writer");
  await win.locator('[data-testid^="history-run-"]').first().click();
  await expect(win.getByTestId("runner-run")).toContainText("Welcome writer");
  await expect(win.getByTestId("run-step-review")).toHaveAttribute("data-status", "done");
});

test("a deterministic package tool runs without a model and previews its JSON artifact", async ({ win }) => {
  await win.getByTestId("rail-runner").click();
  await win.getByTestId("workflow-install-ultra/word-count").click();
  await expect(win.getByTestId("runner-wizard")).toBeVisible();
  await win.getByTestId("runner-input-text").fill("one two three four");
  await win.getByTestId("runner-start").click();
  await expect(win.getByTestId("run-step-count")).toHaveAttribute("data-status", "done");
  await win.getByTestId("artifact-open-stats").click();
  await expect(win.getByTestId("artifact-content")).toContainText('"words": 4');
});

test("a waiting run validates required gate fields and can be cancelled", async ({ win }) => {
  await win.getByTestId("rail-runner").click();
  await win.getByTestId("workflow-install-ultra/welcome").click();
  await expect(win.getByTestId("runner-wizard")).toBeVisible();
  await win.getByTestId("runner-input-audience").fill("the team");
  await win.getByTestId("runner-start").click();
  await expect(win.getByTestId("gate-panel")).toBeVisible();

  // Required gate fields block submission with an inline error.
  await win.getByTestId("gate-action-approve").click();
  await expect(win.getByTestId("gate-error")).toContainText("required");

  // Leaving Runner and coming back keeps the waiting run in view, and the rail
  // shows that a decision is needed.
  await win.getByTestId("rail-graph").click();
  await expect(win.getByTestId("runner-rail-waiting")).toBeVisible();
  await win.getByTestId("rail-runner").click();
  await expect(win.getByTestId("gate-panel")).toBeVisible();

  // Cancelling a waiting run is possible even without a reject action.
  await win.getByTestId("runner-cancel").click();
  await expect(win.getByTestId("run-cancelled")).toBeVisible();
  await expect(win.getByTestId("gate-panel")).toHaveCount(0);
  await expect(win.getByTestId("runner-run")).toContainText("Stopped");
  await expect(win.getByTestId("runner-cancel")).toHaveCount(0);

  // A new run can start after the previous one is stopped.
  await win.getByTestId("runner-tab-library").click();
  await expect(win.getByTestId("library-item-ultra/welcome")).toBeVisible();
});
