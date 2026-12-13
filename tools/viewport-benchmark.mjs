import { mkdir, writeFile } from 'node:fs/promises'
import { cpus } from 'node:os'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const root = new URL('../', import.meta.url)
const host = '127.0.0.1'
const server = await createServer({
  root: fileURLToPath(root), base: '/', server: { host, port: 0, hmr: false, watch: null },
})
let browser
try {
  await server.listen()
  browser = await chromium.launch()
  const runs = []
  for (let i = 0; i < 3; i++) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 820 } })
    // Use Vite for the same ES modules as the editor. Isolate Canvas2D from the UI and background work.
    await page.route('**/viewport-benchmark.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
    await page.goto(new URL('/viewport-benchmark.html', server.resolvedUrls.local[0]).href)
    const run = await page.evaluate(measure)
    runs.push(run)
    console.table(run)
    await page.close()
  }
  const report = { browser: browser.version(), cpu: cpus()[0].model, runs }
  await mkdir(new URL('work/', root), { recursive: true })
  await writeFile(new URL('work/viewport-benchmark-report.json', root), JSON.stringify(report, null, 2))
} finally {
  await browser?.close()
  await server.close()
}

// Measures synchronous submission cost, not display FPS. Establish separate baselines for a cold and a warm viewport.
async function measure() {
  const { renderWorldView2D, hitTestWorldView2D, renderWorldView2DToCanvas } = await import('/src/v2/render/canvas2d/index.ts')
  const { filterWorldForAudience, createBlankWorld } = await import('/src/v2/core/index.ts')
  const results = []
  for (const count of [2_000, 50_000]) {
    const doc = createBlankWorld({ theme: 'indoor', widthMm: 500_000, heightMm: 500_000 })
    const columns = Math.ceil(Math.sqrt(count))
    const spacing = 500_000 / columns
    const tile = document.createElement('canvas')
    tile.width = tile.height = 24
    const paint = tile.getContext('2d')
    for (let i = 0; i < 500; i++) {
      paint.fillStyle = `rgb(${100 + i % 156},${40 + (i * 19) % 200},${i % 127})`
      paint.fillRect(0, 0, 24, 24)
      const id = `texture-${i}`
      doc.assets[id] = { id, mimeType: 'image/png', dataUrl: tile.toDataURL() }
    }
    doc.props = Array.from({ length: count }, (_, i) => ({
      id: `prop-${i}`, floorId: doc.floors[0].id, name: 'Sample', category: i % 13 === 0 ? 'campfire' : 'crate',
      positionMm: { x: Math.round(1000 + i % columns * spacing), y: Math.round(1000 + Math.floor(i / columns) * spacing) },
      sizeMm: { width: 850, depth: 1100, height: 1100 }, elevationMm: i % 3 * 250, rotationDeg: i % 360,
      scale: i % 5 === 0 ? 1.25 : 1, layer: i % 7 ? 'object' : 'canopy', visibility: 'public',
      textureAssetId: `texture-${Math.floor(i / (count / 500))}`,
    }))
    const view = filterWorldForAudience(doc, 'gm')
    const canvas = document.createElement('canvas')
    canvas.width = 1000
    canvas.height = 800
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const style = { showGrid: false, selectedId: doc.props[5].id }
    const render = i => renderWorldView2D(ctx, view, {
      centerMm: { x: 142000 + i % 30 * 180, y: 181000 + i % 21 * 200 },
      zoomPxPerM: 75 + i % 9 * 5, widthPx: canvas.width, heightPx: canvas.height,
    }, style)
    function sample(n, op) {
      const samples = []
      for (let i = 0; i < n; i++) {
        const start = performance.now()
        op(i)
        samples.push(performance.now() - start)
      }
      samples.sort((a, b) => a - b)
      return [samples[Math.floor(n / 2)], samples[Math.ceil(n * 0.95) - 1]].map(ms => Math.round(ms * 100) / 100)
    }
    const [coldMs] = sample(1, render)
    sample(18, render)
    const [panMedianMs, panP95Ms] = sample(60, render)
    const hit = i => hitTestWorldView2D(view, { x: 142010 + i * 150, y: 181000 }, 120)
    sample(20, hit)
    const [hitMedianMs, hitP95Ms] = sample(100, hit)
    const prop = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')
    let textureRequests = 0
    try {
      Object.defineProperty(HTMLImageElement.prototype, 'src', { ...prop, set(url) {
        if (url.startsWith('data:image/png')) textureRequests++
        prop.set.call(this, url)
      } })
      const start = performance.now()
      const boundsMm = { x: 140000, y: 181000, width: 10000, height: 8000 }
      const crop = await renderWorldView2DToCanvas(view, { boundsMm, pixelPerMeter: 100, showGrid: false })
      const cropMs = Math.round((performance.now() - start) * 10) / 10
      if (crop.width !== 1000 || crop.height !== 800 || textureRequests === 0) throw new Error('Missing cropped bitmap or textures')
      results.push({ count, coldMs, panMedianMs, panP95Ms, hitMedianMs, hitP95Ms, cropMs, textureRequests })
    } finally {
      Object.defineProperty(HTMLImageElement.prototype, 'src', prop)
    }
  }
  return results
}
