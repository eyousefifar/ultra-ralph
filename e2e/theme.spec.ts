import { test, expect } from "./fixtures";

const CUPERTINO_BODY = "rgb(243, 244, 247)"; // #F3F4F7
const MIDNIGHT_BODY = "rgb(11, 17, 32)"; // #0B1120

// The shell owns system appearance and emits `shell:appearance`; in browser
// mode the fixture shell stub plays that role through app.setAppearance.
test("resolves midnight when the system appearance is dark", async ({ app, win }) => {
  await app.setAppearance(true);
  await expect(win.locator("html")).toHaveAttribute("data-theme", "midnight");
  await expect(win.locator("body")).toHaveCSS("background-color", MIDNIGHT_BODY);

  await app.setAppearance(false);
  await expect(win.locator("html")).toHaveAttribute("data-theme", "cupertino");
  await expect(win.locator("body")).toHaveCSS("background-color", CUPERTINO_BODY);
});

test("the theme control switches the document between the two themes", async ({ app, win }) => {
  // Pin the host appearance: assertions must not depend on the machine's OS setting.
  await app.setAppearance(false);
  await expect(win.locator("html")).toHaveAttribute("data-theme", "cupertino");
  await expect(win.locator("body")).toHaveCSS("background-color", CUPERTINO_BODY);

  await win.getByTestId("theme-dark").click();
  await expect(win.locator("html")).toHaveAttribute("data-theme", "midnight");
  await expect(win.locator("body")).toHaveCSS("background-color", MIDNIGHT_BODY);

  await win.getByTestId("theme-light").click();
  await expect(win.locator("html")).toHaveAttribute("data-theme", "cupertino");
  await expect(win.locator("body")).toHaveCSS("background-color", CUPERTINO_BODY);
});

test("persists the manual theme choice across a reload", async ({ app, win }) => {
  await app.setAppearance(false);
  await expect(win.locator("html")).toHaveAttribute("data-theme", "cupertino");

  await win.getByTestId("theme-dark").click();
  await expect(win.locator("html")).toHaveAttribute("data-theme", "midnight");

  await win.reload({ waitUntil: "domcontentloaded" });
  await expect(win.locator("html")).toHaveAttribute("data-theme", "midnight");
  await expect(win.locator("body")).toHaveCSS("background-color", MIDNIGHT_BODY);
});
