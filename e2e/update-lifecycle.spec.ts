import { test, expect } from "./fixtures";

// Browser-mode update lifecycle. The packaged Tauri updater is exercised in the
// release lane; here the shell stub emits the same `updater:status` events the
// Tauri updater plugin maps to, and the title-bar chip must surface the
// DEDICATED update notices (never the run-error channel).

test("an update-available status shows the update notice and starts a download", async ({ app, win }) => {
  await app.emitUpdater("update-available");
  const notice = win.getByTestId("update-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toHaveText("Update available");
  await expect(win.getByTestId("run-error")).toHaveCount(0);

  await notice.click();
  await expect.poll(() => app.calls.some((call) => call.command === "updater_download")).toBe(true);
  await expect(notice).toHaveText("Downloading update…");
});

test("downloaded and failed statuses map to the ready and retry chips", async ({ app, win }) => {
  await app.emitUpdater({ state: "update-available" });
  await expect(win.getByTestId("update-notice")).toBeVisible();

  await app.emitUpdater({ state: "update-downloaded", version: "1.2.3" });
  await expect(win.getByTestId("update-notice")).toHaveText("Update ready — Restart");
  await win.getByTestId("update-notice").click();
  await expect.poll(() => app.calls.some((call) => call.command === "updater_install")).toBe(true);

  await app.emitUpdater({ state: "update-error", error: "offline" });
  const failed = win.getByTestId("update-error");
  await expect(failed).toHaveText("Update failed — Retry");
  await expect(win.getByTestId("run-error")).toHaveCount(0);
});
