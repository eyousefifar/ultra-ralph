import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  workers: 2,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: { trace: 'retain-on-failure' },
  // Packaged-app specs skip-as-green when the build is missing/unsigned.
  // Keep them off the source `test:e2e` / `verify` path; run via `--project=release`.
  projects: [
    {
      name: 'source',
      // z-*.spec.ts are ON-DEMAND: z-demo keeps an app open for the operator,
      // z-run spends a real harness task (run them explicitly).
      testIgnore: ['packaged-perf.spec.ts', 'update-lifecycle.spec.ts', '**/z-*.spec.ts'],
    },
    {
      name: 'release',
      testMatch: ['packaged-perf.spec.ts', 'update-lifecycle.spec.ts'],
    },
  ],
})
