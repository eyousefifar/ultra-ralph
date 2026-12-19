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
      testMatch: ['packaged-perf.spec.ts', 'packaged-smoke.spec.ts', 'update-lifecycle.spec.ts'],
    },
    // On demand: one Studio edit and one run through droid's GLM model.
    // `npm run test:e2e` stays on source and does not call the model.
    {
      name: 'live',
      testMatch: ['z-glm.spec.ts'],
      timeout: 600_000,
    },
    // On demand: every adapter against the omp GLM subscription.
    // `PATH="$PWD/scripts/omp-harness/bin:$PATH" npm run test:e2e:harness`
    {
      name: 'harness',
      testMatch: ['z-harnesses.spec.ts'],
      timeout: 900_000,
      workers: 1,
    },
  ],
})
