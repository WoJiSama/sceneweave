import { defineConfig } from '@playwright/test'
import { cpus } from 'node:os'

const keepOutput = process.env.SCENEWEAVE_KEEP_TEST_OUTPUT === '1'
const workerOverride = Number(process.env.SCENEWEAVE_E2E_WORKERS)
const workers = Number.isInteger(workerOverride) && workerOverride > 0
  ? workerOverride
  : Math.min(process.env.CI ? 2 : 3, Math.max(1, Math.floor(cpus().length / 2)))

export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers,
  preserveOutput: keepOutput ? 'always' : 'failures-only',
  reporter: keepOutput ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.SCENEWEAVE_TEST_BASE_URL ?? 'http://127.0.0.1:5173',
    viewport: { width: 1512, height: 982 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        browserName: 'chromium',
        viewport: { width: 1512, height: 982 },
        channel: process.env.SCENEWEAVE_BROWSER_CHANNEL,
      },
    },
  ],
  webServer: process.env.SCENEWEAVE_TEST_BASE_URL
    ? undefined
    : {
        command: 'npm run dev -- --port 5173 --strictPort',
        url: 'http://127.0.0.1:5173',
        reuseExistingServer: !process.env.CI,
        timeout: 30_000,
      },
})
