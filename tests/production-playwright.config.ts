import { defineConfig } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import development from '../playwright.config'

const externalUrl = process.env.SCENEWEAVE_TEST_BASE_URL
const baseURL = externalUrl ?? 'http://127.0.0.1:4173/sceneweave/'
const crossBrowser = process.env.SCENEWEAVE_CROSS_BROWSER === '1'

export default defineConfig({
  ...development,
  testDir: '.',
  workers: Number(process.env.SCENEWEAVE_E2E_WORKERS) || 1,
  outputDir: '../work/production-test-results',
  use: { ...development.use, baseURL },
  projects: crossBrowser
    ? [
        ...(development.projects ?? []),
        { name: 'firefox', use: { browserName: 'firefox' } },
        { name: 'webkit', use: { browserName: 'webkit' } },
      ]
    : development.projects,
  webServer: externalUrl
    ? undefined
    : {
        command: 'npm run preview -- --port 4173 --strictPort',
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        url: baseURL,
        timeout: 30_000,
      },
})
