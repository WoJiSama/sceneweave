import { access, mkdir, writeFile } from 'node:fs/promises'
import { arch, cpus, platform, release } from 'node:os'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer, preview } from 'vite'
import { buildCampus } from './perf-campus.mjs'

const root = new URL('../', import.meta.url)
const viewport = { width: 1280, height: 800 }
const sampleFrames = 60
const warmupFrames = 10
const sustained = process.argv.includes('--sustained')
const comparison = process.argv.includes('--compare')

// Create the input outside the measured browser, using the production
// woodland planner and the same seed as the edit-latency suite.
async function forestMap() {
  const server = await createServer({ server: { middlewareMode: true, watch: null, hmr: false } })
  try {
    const { createBlankWorld, WorldStore } = await server.ssrLoadModule('/src/v2/core/index.ts')
    const { planWoodland } = await server.ssrLoadModule('/src/v2/generators/woodland-planner.ts')
    const map = createBlankWorld({ theme: 'outdoor', widthMm: 650000, heightMm: 650000 })
    const trees = planWoodland(map, map.terrainAreas[0].id, { count: 10000, seed: 73, species: 'mixed' })
    const store = new WorldStore(map)
    if (store.addPropsBatch(trees, { requireAll: true }).length !== 10000) throw Error('Incomplete forest input')
    return store.getSnapshot()
  } finally { await server.close() }
}

async function launchBrowser() {
  const channel = process.env.SCENEWEAVE_BROWSER_CHANNEL || 'chrome'
  const options = { headless: true, args: ['--enable-webgl', '--enable-unsafe-swiftshader'] }
  try {
    return { browser: await chromium.launch({ ...options, channel }), browserChannel: channel }
  } catch (error) {
    if (!/chromium distribution .*not (found|supported)|unsupported chromium channel|executable doesn't exist/i.test(error.message)) throw error
    console.warn(`Chrome channel ${channel} is unavailable. Using Playwright Chromium.`)
    return { browser: await chromium.launch(options), browserChannel: 'chromium' }
  }
}

async function sampleMotion(page, canvas, mode, count) {
  const box = await canvas.boundingBox()
  if (!box) throw new Error(`The ${mode} canvas is not visible.`)
  const is2D = mode === '2d'
  const button = is2D ? 'middle' : 'left'
  const gesture = await canvas.evaluateHandle(element => {
    const input = { element, down: null }
    element.addEventListener('pointerdown', event => { input.down = event }, { capture: true, once: true })
    return input
  })
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down({ button })
  try {
    return await gesture.evaluate(async ({ element, down }, { is2D, count, sampleFrames, warmupFrames }) => {
      if (!down || !element.hasPointerCapture(down.pointerId)) throw new Error('Studio did not capture the benchmark pointer.')
      const { pointerId, pointerType, isPrimary, buttons, clientX, clientY } = down
      const pointer = { bubbles: true, cancelable: true, pointerId, pointerType, isPrimary, buttons, clientX, clientY }
      const frameDeltasMs = []
      const panFrames = 40
      let previousTime
      let lastRender = -1
      // The real press establishes pointer capture. Dispatch movement in page so each frame receives input.
      for (let frame = -warmupFrames; frame <= count; frame++) {
        const time = await new Promise(resolve => requestAnimationFrame(resolve))
        if (!is2D && frame >= 0) {
          const { frame: render, drawCalls, triangles } = window.__sceneweave3dMetrics()
          if (!Number.isInteger(render) || render <= lastRender || !drawCalls || !triangles) {
            throw new Error(`Missing WebGL render at motion sample ${frame}.`)
          }
          lastRender = render
        }
        if (frame > 0) frameDeltasMs.push(time - previousTime)
        if (frame === count) break
        previousTime = time
        if (is2D && frame >= panFrames) {
          if (frame === panFrames) {
            element.dispatchEvent(new PointerEvent('pointerup', { ...pointer, button: down.button, buttons: 0 }))
          }
          element.dispatchEvent(new WheelEvent('wheel', {
            bubbles: true, cancelable: true, clientX: pointer.clientX, clientY: pointer.clientY,
            deltaY: frame < 50 ? -7 : 7,
          }))
        } else {
          // Repeat the original sweep at the same speed for the longer orbit.
          const progress = ((frame + warmupFrames) % (warmupFrames + sampleFrames)) / (warmupFrames + (is2D ? panFrames : sampleFrames) - 1)
          const sweep = is2D ? progress : (1 - Math.cos(progress * Math.PI * 2)) / 2
          pointer.clientX = clientX + (is2D ? 42 : 76) * sweep
          pointer.clientY = clientY + 12 * Math.sin(progress * Math.PI * 2)
          element.dispatchEvent(new PointerEvent('pointermove', { ...pointer, button: -1 }))
        }
      }
      const webgl = is2D ? null : {
        ...window.__sceneweave3dMetrics(),
        bufferWidth: element.width, bufferHeight: element.height,
      }
      return { frameDeltasMs, webgl }
    }, { is2D, count, sampleFrames, warmupFrames })
  } finally {
    await page.mouse.up({ button })
    await gesture.dispose()
  }
}

async function measure(page, cdp, canvas, mode, count = sampleFrames) {
  const { frameDeltasMs, webgl } = await sampleMotion(page, canvas, mode, count)
  const { metrics } = await cdp.send('Performance.getMetrics')
  const heap = Object.fromEntries(metrics.map(({ name, value }) => [name, value]))
  if (!(heap.JSHeapUsedSize > 0 && heap.JSHeapTotalSize >= heap.JSHeapUsedSize)) {
    throw new Error('Chromium did not return valid JS heap metrics.')
  }
  if (frameDeltasMs.some(delta => !(Number.isFinite(delta) && delta > 0))) {
    throw new Error(`Invalid animation-frame timings in ${mode} mode.`)
  }
  if (mode !== '2d' && (webgl?.quality !== mode ||
    [webgl.drawCalls, webgl.triangles, webgl.geometries, webgl.textures].some(value => !Number.isFinite(value) || value <= 0))) {
    throw new Error(`Invalid WebGL metrics for ${mode}: ${JSON.stringify(webgl)}`)
  }
  const sorted = frameDeltasMs.toSorted((a, b) => a - b)
  const middle = (sorted.length - 1) / 2
  return {
    mode: mode === '2d' ? '2d' : '3d', ...webgl, sampleFrames: count, frameDeltasMs,
    fpsAvg: 1000 * frameDeltasMs.length / frameDeltasMs.reduce((sum, delta) => sum + delta, 0),
    frameP50Ms: (sorted[Math.floor(middle)] + sorted[Math.ceil(middle)]) / 2,
    frameP95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
    frameP99Ms: sorted[Math.ceil(sorted.length * 0.99) - 1],
    framesOver10Ms: sorted.filter(delta => delta > 10).length,
    framesOverBudget: sorted.filter(delta => delta > 1000 / 60).length,
    maxFrameMs: sorted.at(-1),
    jsHeapUsedMB: heap.JSHeapUsedSize / 1_000_000,
    jsHeapTotalMB: heap.JSHeapTotalSize / 1_000_000,
  }
}

async function measureScenario(browser, url, scenario, propCount, doc = buildCampus(propCount)) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 })
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const cdp = await context.newCDPSession(page)
    await cdp.send('Performance.enable')
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: '导入地图 / 工程', exact: true }).click(),
    ])
    await chooser.setFiles({ name: `${doc.id}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) })
    await page.getByText(`房间 ${doc.rooms.length} · 物件 ${propCount}`, { exact: true }).waitFor()
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    const measurements = [await measure(page, cdp, page.locator('.sw-canvas2d'), '2d')]

    await page.getByRole('button', { name: '场景', exact: true }).click()
    const started = performance.now()
    await page.getByRole('group', { name: '视图模式' }).getByRole('button', { name: '3D 沙盘' }).click()
    const canvas = page.locator('.sw-three-host canvas')
    const quality = page.getByRole('group', { name: '3D 画质档位' })
    const overview = page.getByRole('group', { name: '3D 镜头预设' }).getByRole('button', { name: '全景', exact: true })
    for (const [mode, label] of [['high', '高画质'], ['balanced', '流畅模式']]) {
      await quality.getByRole('button', { name: label, exact: true }).click()
      await canvas.waitFor()
      await page.waitForFunction(({ mode, propCount }) => {
        const metrics = window.__sceneweave3dMetrics?.()
        return metrics?.quality === mode && metrics.propCount === propCount && metrics.drawCalls > 0 && metrics.triangles > 0
      }, { mode, propCount }, { timeout: 60_000 })
      const ready = performance.now() - started
      await page.waitForLoadState('networkidle')
      await overview.click()
      for (let round = 1; round <= (comparison ? 3 : 1); round++) {
        if (round > 1) await overview.click()
        if (comparison) await page.waitForFunction(() => !window.__sceneweave3dMetrics().refining)
        const row = await measure(page, cdp, canvas, mode, comparison ? 600 : sampleFrames)
        measurements.push({ ...row, round, ...(mode === 'high' && round === 1 && { coldReadyMs: ready }) })
      }
      if (sustained && propCount === 2_000 && mode === 'balanced') {
        await overview.click()
        measurements.push(await measure(page, cdp, canvas, mode, 1440))
      }
    }
    const webglRenderer = await canvas.evaluate(element => {
      const gl = element.getContext('webgl2')
      if (!gl) throw new Error('Could not read the Studio WebGL2 context.')
      const debug = gl.getExtension('WEBGL_debug_renderer_info')
      return gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
    })
    if (measurements.some(row => row.mode === '3d' && row.propCount !== propCount)) {
      throw new Error('The mounted prop count changed during the benchmark.')
    }
    if (errors.length) throw new Error(`Studio page errors: ${errors.join(' | ')}`)
    return { scenario, propCount, roomCount: doc.rooms.length, webglRenderer, measurements }
  } finally {
    await context.close()
  }
}

function printSummary(report) {
  const lines = [
    `Browser ${report.browserChannel} ${report.browserVersion} · ${report.viewport.width}×${report.viewport.height} · ${report.webglRenderer}`,
    '',
    '| Scenario | Props | Mode | FPS avg | P50 (ms) | P95 (ms) | P99 (ms) | Over 10 ms | Draw calls | Triangles | Geometries | Textures | JS heap used / total (MB) |',
    '| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ]
  for (const { scenario, propCount, measurements } of report.scenarios) {
    for (const row of measurements) {
      const mode = row.quality ? `3D ${row.quality}${row.sampleFrames > sampleFrames ? ' sustained' : ''}` : '2D'
      const columns = [
        scenario, propCount, mode, row.fpsAvg.toFixed(2), row.frameP50Ms.toFixed(2), row.frameP95Ms.toFixed(2),
        row.frameP99Ms.toFixed(2), `${row.framesOver10Ms}/${row.sampleFrames}`,
        row.drawCalls ?? '—', row.triangles ?? '—', row.geometries ?? '—', row.textures ?? '—',
        `${row.jsHeapUsedMB.toFixed(1)} / ${row.jsHeapTotalMB.toFixed(1)}`,
      ]
      lines.push(`| ${columns.join(' | ')} |`)
    }
  }
  console.log(lines.join('\n'))
  console.log(`\nFull report written to work/perf-benchmark-report.json in ${report.elapsedSeconds.toFixed(1)} s.`)
}

async function benchmark() {
  const started = performance.now()
  const timestamp = new Date().toISOString()
  try {
    await access(new URL('dist/index.html', root))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    throw new Error('dist/index.html is missing. Run npm run build first, then retry npm run bench:perf.')
  }

  const host = '127.0.0.1'
  const forest = comparison ? await forestMap() : undefined
  const base = '/sceneweave/'
  const server = await preview({ root: fileURLToPath(root), base, preview: { host, port: 0, strictPort: true } })
  let browser
  let report
  try {
    const url = `http://${host}:${server.httpServer.address().port}${base}`
    const launched = await launchBrowser()
    browser = launched.browser
    const scenarios = []
    for (const [scenario, propCount, doc] of [['A', 500], ['B', 2_000], ...(forest ? [['forest', 10_000, forest]] : [])]) {
      console.error(`Measuring scenario ${scenario} (${propCount} props)…`)
      scenarios.push(await measureScenario(browser, url, scenario, propCount, doc))
    }
    report = {
      timestamp, browserVersion: browser.version(), browserChannel: launched.browserChannel,
      platform: `${platform()} ${release()} ${arch()}`, cpuCount: cpus().length,
      viewport, webglRenderer: scenarios[0].webglRenderer, sampleFrames, warmupFrames, scenarios,
    }
  } finally {
    try {
      await browser?.close()
    } finally {
      await server.close()
    }
  }
  report.elapsedSeconds = (performance.now() - started) / 1000
  const output = new URL('work/', root)
  await mkdir(output, { recursive: true })
  await writeFile(new URL('perf-benchmark-report.json', output), `${JSON.stringify(report, null, 2)}\n`)
  printSummary(report)
}

try {
  await benchmark()
} catch (error) {
  console.error(`Performance benchmark failed: ${error.message}`)
  process.exitCode = 1
}
