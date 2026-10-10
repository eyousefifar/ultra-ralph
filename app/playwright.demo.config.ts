import { defineConfig } from '@playwright/test'

// On-demand demo runner (operator-driven): e2e/z-demo.spec.ts only.
export default defineConfig({
  testDir: 'e2e',
  testMatch: ['z-demo.spec.ts'],
  workers: 1,
  timeout: 24 * 3_600_000,
  reporter: [['list']],
})
