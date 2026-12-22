import { defineConfig } from "@playwright/test";

/**
 * Browser-mode E2E: real engine roles (`--role run` + `--role memory`) and the
 * built renderer served by Vite preview. No Electron/Tauri runtime and no live
 * model calls on the default path.
 */
export default defineConfig({
  testDir: "e2e",
  workers: 2,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    trace: "retain-on-failure",
  },
  webServer: {
    command: "bun run --cwd renderer preview --host 127.0.0.1 --port 4173 --strictPort",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
  projects: [
    {
      name: "browser",
      // z-*.spec.ts are opt-in live-model/harness specs; packaged/harness-window
      // need native Tauri/Electron surfaces and stay outside the source lane.
      testIgnore: ["**/z-*.spec.ts", "**/packaged-*.spec.ts", "**/harness-window.spec.ts"],
    },
    ...(process.env.ULTRA_HARNESS === "1"
      ? [
          {
            name: "harness",
            testMatch: ["**/z-*.spec.ts"],
            workers: 1,
          },
        ]
      : []),
  ],
});
