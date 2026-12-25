// Capture only the real editor canvases. No camera, lighting or world overrides.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const home = 'public/assets/home-scenes/'
const server = await createServer({ server: { host: '127.0.0.1', hmr: false, watch: null } })
const files = new Map()
let browser
try {
  await server.listen()
  const { showcases, showcaseCover } = await server.ssrLoadModule('/src/v2/studio/studio-showcases.ts')
  const gpu = process.env.SCENEWEAVE_E2E_GPU
  const args = ['d3d11', 'vulkan', 'metal', 'gl'].includes(gpu) ? ['--use-gl=angle', '--use-angle=' + gpu, '--ignore-gpu-blocklist'] : []
  browser = await chromium.launch({ args })
  async function capture(key, filename, width, height, plan = false) {
    const thumb = width === 640
    const viewport = plan ? { width: 2180, height: 1680 } : thumb ? { width: 1440, height: 1080 } : { width: 1920, height: 1080 }
    const page = await browser.newPage({ viewport })
    try {
      const errors = []
      await page.addInitScript(() => localStorage.setItem('sceneweave-v2-three-quality', 'high'))
      page.on('pageerror', error => errors.push(error.message))
      page.on('console', msg => {
        if (msg.type() === 'error' && !msg.location().url.endsWith('.webp')) errors.push(msg.text())
      })
      await page.goto(server.resolvedUrls.local[0])
      await page.locator(`[data-${plan ? 'showcase' : 'open-3d'}="${key}"]`).click()
      if (plan) {
        await page.getByLabel('2D 画质', { exact: true }).selectOption('ortho-high')
        await page.locator('[data-plan-quality="ortho-high"]').waitFor({ timeout: 90_000 })
      }
      const canvas = page.locator('.sw-viewport-3d[data-preparing="false"] .sw-three-host canvas')
      await canvas.waitFor({ timeout: 90_000 })
      await page.waitForFunction(() => {
        const m = window.__sceneweave3dMetrics?.()
        return m?.frame >= 8 && !m.refining && m.effects.performance.level === 0
      })
      await page.evaluate(() => document.activeElement?.blur())
      await page.keyboard.press('h')
      await page.locator('.sw-workspace[data-clean="true"]').waitFor()
      await page.evaluate(() => document.fonts.ready)
      await page.mouse.move(0, 0)
      await page.waitForTimeout(750)
      const data = await canvas.evaluate((source, { width, height, plan, thumb }) => {
        const output = document.createElement('canvas')
        output.width = width
        output.height = height
        const ctx = output.getContext('2d')
        ctx.imageSmoothingQuality = 'high'
        // The upper-floor settlement occupies the northern half of the map.
        const w = plan ? (source.height - 48) * 104 / 88 : source.width
        const h = plan ? w * height / width : source.height
        ctx.drawImage(source, (source.width - w) / 2, plan ? 24 : 0, w, h, 0, 0, width, height)
        if (plan) {
          const overlay = document.querySelector('[data-plan-quality="ortho-high"] .sw-canvas2d')
          const sx = overlay.width / source.width, sy = overlay.height / source.height
          ctx.drawImage(overlay, (source.width - w) / 2 * sx, 24 * sy, w * sx, h * sy, 0, 0, width, height)
        }
        if (!ctx.getImageData(0, 0, width, height).data.some(pixel => pixel > 0)) throw Error('Empty canvas')
        let quality = thumb ? .92 : .91
        let data
        do {
          data = output.toDataURL('image/webp', quality)
          quality -= .02
        } while (thumb && data.length > 59_600 && quality > .56)
        return data
      }, { width, height, plan, thumb })
      assert.deepEqual(errors, [])
      assert(data.startsWith('data:image/webp;base64,'))
      const bytes = Buffer.from(data.split(',')[1], 'base64')
      console.log(filename, bytes.length, 'bytes')
      files.set(filename, bytes)
      return bytes.length
    } finally {
      await page.close()
    }
  }
  const { scene, view, plan } = showcaseCover
  await capture(scene.key, plan.file, 1200, 675, true)
  await capture(scene.key, view.file, 1200, 675)
  let total = 0
  for (const item of showcases.filter(s => s.group === '精选')) {
    total += await capture(item.key, 'thumbs/' + item.thumb, 640, 480)
  }
  assert(total < 180_000, 'Thumbnails exceed the home page budget')
  console.log('Thumbnails:', total, 'bytes')
  for (const [name, bytes] of files) await writeFile(home + name, bytes)
} finally {
  await browser?.close()
  await server.close()
}
