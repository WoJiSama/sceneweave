import { defineConfig } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import development, { defaultWorkers, hardwareGpu } from '../playwright.config'

const externalUrl = process.env.SCENEWEAVE_TEST_BASE_URL
const baseURL = externalUrl ?? 'http://127.0.0.1:4173/sceneweave/'
const crossBrowser = process.env.SCENEWEAVE_CROSS_BROWSER === '1'
// Keep the CSS viewport and real WebGL passes while reducing pixel work on CI's software GPU.
const projects = development.projects?.map(project =>
  project.name === 'chromium' && process.env.CI && !hardwareGpu
    ? { ...project, use: { ...project.use, deviceScaleFactor: 0.5 } }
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
