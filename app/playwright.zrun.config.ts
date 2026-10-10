import { defineConfig } from '@playwright/test'

// On-demand real-harness verification (spends a real task): z-run.spec.ts only.
export default defineConfig({
  testDir: 'e2e',
  testMatch: ['z-run.spec.ts'],
  workers: 1,
  timeout: 300_000,
  reporter: [['list']],
})
