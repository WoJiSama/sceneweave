import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'
import { cpus } from 'node:os'
import { join } from 'node:path'

const keepOutput = process.env.SCENEWEAVE_KEEP_TEST_OUTPUT === '1'
const gpuMode = (process.env.SCENEWEAVE_E2E_GPU ?? (process.env.CI ? 'off' : 'auto')).toLowerCase()

function chromiumLaunchArgs(): string[] {
  if (gpuMode === 'off' || gpuMode === 'software' || gpuMode === 'false' || gpuMode === '0') return []
  if (gpuMode === 'vulkan' || gpuMode === 'd3d11' || gpuMode === 'metal' || gpuMode === 'gl') {
    return ['--use-gl=angle', `--use-angle=${gpuMode}`, '--ignore-gpu-blocklist']
  }
  if (gpuMode === 'auto') {
    if (process.platform === 'win32') {
      const vulkanDll = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'vulkan-1.dll')
      if (existsSync(vulkanDll)) return ['--use-gl=angle', '--use-angle=vulkan', '--ignore-gpu-blocklist']
    }
    if (process.platform === 'darwin') {
      return ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist']
    }
  }
  return []
}

const launchArgs = chromiumLaunchArgs()
export const hardwareGpu = launchArgs.length > 0
const workerOverride = Number(process.env.SCENEWEAVE_E2E_WORKERS)
const coreCount = cpus().length
export function defaultWorkers(maxGpuWorkers: number): number {
  if (Number.isInteger(workerOverride) && workerOverride > 0) return workerOverride
  if (process.env.CI) return Math.min(2, Math.max(1, Math.floor(coreCount / 2)))
  return hardwareGpu
    ? Math.min(maxGpuWorkers, Math.max(2, Math.floor(coreCount * 0.75)))
    : Math.min(4, Math.max(2, Math.floor(coreCount / 3)))
}
const workers = defaultWorkers(6)

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  timeout: process.env.CI ? 90_000 : 60_000,
  expect: { timeout: process.env.CI ? 15_000 : 10_000 },
  retries: process.env.CI ? 1 : 0,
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
        ...(launchArgs.length ? { launchOptions: { args: launchArgs } } : {}),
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
