import { defineConfig } from '@playwright/test'
import { cpus } from 'node:os'

const keepOutput = process.env.SCENEWEAVE_KEEP_TEST_OUTPUT === '1'
const tier = process.env.SCENEWEAVE_E2E_TIER

export const productionOnlySpecs = [
  '**/release-compatibility.spec.ts',
  '**/complete-journey-ux.spec.ts',
  '**/core-convergence-journey.spec.ts',
  '**/startup-loading.spec.ts',
  '**/recovery-storage-uvtt.spec.ts',
]

export const smokeSpecs = [
  '**/home-demos.spec.ts',
  '**/tutorial-navigation.spec.ts',
  '**/building-terrain-forms-ux.spec.ts',
  '**/canvas-delete-ux.spec.ts',
  '**/backup-delivery-ux.spec.ts',
  '**/uvtt.spec.ts',
  '**/m21-ai-conversation.spec.ts',
  '**/workspace-feedback-polish-ux.spec.ts',
]

export const heavySpecs = [
  '**/scene-collection-expansion.spec.ts',
  '**/ocean-generation-matrix.spec.ts',
  '**/industrial-catalog.spec.ts',
  '**/ocean-continuation.spec.ts',
  '**/styled-building-furnishing.spec.ts',
  '**/terrain-sculpt-tools.spec.ts',
  '**/room-furnishing.spec.ts',
  '**/path-assembly.spec.ts',
  '**/scene-templates.spec.ts',
  '**/island-dressing.spec.ts',
  '**/base-map.spec.ts',
  '**/base-map-continuation.spec.ts',
  '**/terrain-editing.spec.ts',
  '**/rock-relief-profile.spec.ts',
  '**/detail-visual-acceptance.spec.ts',
  '**/oblique-preview.spec.ts',
]

const baseIgnore = [
  // Frozen-input production checks and the full terrain matrix have explicit configurations.
  '**/formal-visual.spec.ts',
  '**/svg-determinism.spec.ts',
  '**/fixed-sample-privacy*.spec.ts',
  '**/complete-project-history.spec.ts',
  '**/complete-project-import-safety.spec.ts',
  '**/complete-project-cas.spec.ts',
  '**/complete-project-save-abort.spec.ts',
  '**/current-library-journey.spec.ts',
  '**/current-terrain-matrix.spec.ts',
  '**/forest-layout-production.spec.ts',
  '**/detail-floor-privacy-acceptance.spec.ts',
  '**/note-privacy-notice.spec.ts',
  ...productionOnlySpecs,
  ...(!process.env.SCENEWEAVE_DETAIL_ARTIFACT ? [
    '**/detail-general-acceptance.spec.ts',
    '**/detail-provenance-acceptance.spec.ts',
  ] : []),
]

function resolveWorkers(tier: string | undefined): number {
  const override = Number(process.env.SCENEWEAVE_E2E_WORKERS)
  if (Number.isInteger(override) && override > 0) return override

  const cpuCount = cpus().length
  if (tier === 'heavy') return Math.min(2, Math.max(1, Math.floor(cpuCount / 4)))
  return Math.min(process.env.CI ? 2 : 4, Math.max(2, Math.floor(cpuCount / 2)))
}

export default defineConfig({
  testDir: './tests',
  testMatch: tier === 'smoke' ? smokeSpecs : tier === 'heavy' ? heavySpecs : undefined,
  testIgnore: tier === 'fast' ? [...baseIgnore, ...heavySpecs] : baseIgnore,
  grepInvert: /@production\b/,
  timeout: 45_000,
  expect: { timeout: 8000 },
  fullyParallel: tier === 'smoke',
  workers: resolveWorkers(tier),
  preserveOutput: keepOutput ? 'always' : 'failures-only',
  reporter: keepOutput ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: process.env.SCENEWEAVE_TEST_BASE_URL ?? 'http://127.0.0.1:5173', viewport: { width: 1512, height: 982 }, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium', viewport: { width: 1512, height: 982 }, channel: process.env.SCENEWEAVE_BROWSER_CHANNEL } }],
  webServer: process.env.SCENEWEAVE_TEST_BASE_URL ? undefined : { command: 'npm run dev -- --port 5173 --strictPort', url: 'http://127.0.0.1:5173', reuseExistingServer: !process.env.CI, timeout: 30_000 },
})
