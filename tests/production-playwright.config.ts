import { defineConfig } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import development, { defaultWorkers, hardwareGpu } from '../playwright.config'

const externalUrl = process.env.SCENEWEAVE_TEST_BASE_URL
const baseURL = externalUrl ?? 'http://127.0.0.1:4173/sceneweave/'
const crossBrowser = process.env.SCENEWEAVE_CROSS_BROWSER === '1'
// Each shard has its own runner. Concurrent software WebGL contexts compete for
// the same CPU during shader compilation and readback. Keep real render passes.
const projects = development.projects?.map(project =>
  project.name === 'chromium' && process.env.CI && !hardwareGpu
    ? {
        ...project,
        metadata: { ...project.metadata, softwareWebGL: true },
        workers: process.env.SCENEWEAVE_E2E_WORKERS ? undefined : 1,
        use: { ...project.use, deviceScaleFactor: 0.5 },
      }
    : project)

export default defineConfig({
  ...development,
  testDir: '.',
  workers: defaultWorkers(9),
  outputDir: '../work/production-test-results',
  use: { ...development.use, baseURL },
  projects: crossBrowser
    ? [
        ...(projects ?? []),
        { name: 'firefox', use: { browserName: 'firefox' } },
        { name: 'webkit', use: { browserName: 'webkit' } },
      ]
    : projects,
  webServer: externalUrl
    ? undefined
    : {
        command: 'npm run preview -- --port 4173 --strictPort',
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        url: baseURL,
        timeout: 30_000,
      },
})
