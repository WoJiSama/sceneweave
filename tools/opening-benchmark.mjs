// Trace opening separately from the steady-state GPU benchmark. Use fresh
// contexts and alternate build order so one build never owns every cold start.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'
import { preview } from 'vite'

const keys = ['sky-island', 'atlantis', 'cliff-fortress', 'canyon-city']
const gpu = process.env.SCENEWEAVE_E2E_GPU ?? (process.platform === 'win32' ? 'vulkan' : 'auto')
const samples = Number(process.env.SCENEWEAVE_SAMPLES ?? 3)
const baseline = process.env.SCENEWEAVE_BASELINE_DIST
const current = process.env.SCENEWEAVE_DIST ?? 'dist'
const budget = process.argv.includes('--budget')
const viewport = { width: 1520, height: 855 }
const output = new URL(process.env.SCENEWEAVE_BENCH_OUTPUT ?? '../work/opening-bench/', import.meta.url)
assert(['auto', 'vulkan', 'd3d11', 'metal', 'gl'].includes(gpu))
assert(Number.isInteger(samples) && samples >= 1 && samples <= 20)
if (budget) assert(baseline && samples >= 3, 'Set SCENEWEAVE_BASELINE_DIST and run at least three rounds')

async function traceTasks(session, endMs) {
  const done = new Promise(resolve => session.once('Tracing.tracingComplete', resolve))
  await session.send('Tracing.end')
  const { stream } = await done
  let json = ''
  for (;;) {
    const chunk = await session.send('IO.read', { handle: stream })
    json += chunk.data
    if (chunk.eof) break
  }
  await session.send('IO.close', { handle: stream })
  const events = JSON.parse(json).traceEvents
  const click = events.find(event => event.name === 'swOpenClick')
  assert(click, 'Missing opening click')
  const tasks = []
  for (const event of events) {
    if (event.pid !== click.pid || event.tid !== click.tid || !event.name.endsWith('RunTask')) continue
    const start = (event.ts - click.ts) / 1000
    // Count only the part of the dispatch task following the click. Include
    // the full final task if it was already running when readiness was observed.
    const duration = event.dur / 1000 + Math.min(start, 0)
    if (start < endMs && duration >= 1) tasks.push([Math.max(0, start), duration])
  }
  assert(tasks.length, 'Missing main thread trace')
  return tasks.sort((a, b) => a[0] - b[0])
}

async function measure(browser, url, key, view) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  try {
    await page.addInitScript(view => {
      localStorage.setItem('sceneweave-v2-three-quality', 'high')
      const marks = window.openingMarks = { long: [], maxGapMs: 0 }
      new PerformanceObserver(list => {
        for (const e of list.getEntries()) marks.long.push([e.startTime, e.duration])
      }).observe({ type: 'longtask' })
      let last, painted = false
      if (view === '2d') {
        const transform = CanvasRenderingContext2D.prototype.setTransform
        CanvasRenderingContext2D.prototype.setTransform = function (...args) {
          if (this.canvas.classList.contains('sw-canvas2d')) painted = true
          return transform.apply(this, args)
        }
      }
      addEventListener('click', event => {
        if (!event.target.closest('[data-open-3d], [data-showcase]')) return
        last = marks.click = performance.mark('swOpenClick').startTime
      }, true)
      function frame() {
        if (marks.click) {
          const now = performance.now()
          marks.maxGapMs = Math.max(marks.maxGapMs, now - last)
          last = now
          const plan = document.querySelector('.sw-canvas2d')
          const host = document.querySelector('.sw-viewport-3d')
          if (host && view === '3d') marks.preparingMs ??= now - marks.click
          if (painted && plan) marks.firstPlanMs ??= now - marks.click
          if (host?.dataset.overview && !host.inert && host.querySelector('.sw-three-host canvas')?.checkVisibility({ visibilityProperty: true })) {
            marks.overviewMs ??= now - marks.click
          }
          const ready = view === '2d' ? painted && document.querySelector('.sw-canvas2d:not([data-refining])')
            : window.__sceneweave3dMetrics?.()?.effects?.performance?.viewpointChanges &&
              document.querySelector('.sw-viewport-3d[data-preparing="false"] .sw-three-host canvas')
          if (ready) {
            marks.readyMs = now - marks.click
            marks.interactiveMs = view === '2d' ? marks.firstPlanMs : marks.overviewMs ?? marks.readyMs
            if (view === '3d') {
              marks.viewportWaitMs = marks.interactiveMs - marks.preparingMs
              const metrics = window.__sceneweave3dMetrics()
              marks.startup = metrics.effects.performance.startup
              marks.installs = metrics.effects.performance.installations
              marks.floors = metrics.worldFloors ?? 1
              marks.props = metrics.propCount
            } else if (plan?.hasAttribute('data-complete-plan-ms')) {
              marks.plan = { firstMs: Number(plan.dataset.firstPlanMs), completeMs: Number(plan.dataset.completePlanMs) }
            }
            return
          }
        }
        requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }, view)
    await page.goto(url)
    const session = await page.context().newCDPSession(page)
    await session.send('Tracing.start', { categories: 'toplevel,blink.user_timing', transferMode: 'ReturnAsStream' })
    await page.locator('[' + (view === '2d' ? 'data-showcase' : 'data-open-3d') + '="' + key + '"]').click()
    await page.waitForFunction(() => window.openingMarks.readyMs, null, { timeout: 60_000 })
    // Give PerformanceObserver time to deliver the last task.
    await page.waitForTimeout(150)
    const { click, long, ...marks } = await page.evaluate(() => window.openingMarks)
    const tasks = await traceTasks(session, marks.readyMs)
    const longTasks = long.map(([t, d]) => [t - click, d]).filter(([t]) => t >= 0 && t < marks.readyMs)
    const peakMs = Math.max(...tasks.map(t => t[1]), ...longTasks.map(t => t[1]))
    assert(Number.isFinite(marks.interactiveMs) && marks.interactiveMs > 0)
    if (view === '3d') assert.equal(marks.installs, 1, 'Duplicate scene installation')
    assert.deepEqual(errors, [])
    return { ...marks, peakMs, longTasks, tasks }
  } finally { await page.close() }
}

await mkdir(output, { recursive: true })
const servers = new Map()
const runs = [], misses = []
let browser
try {
  for (const [name, outDir] of Object.entries({ baseline, current })) {
    if (outDir) servers.set(name, await preview({ build: { outDir }, preview: { host: '127.0.0.1', port: 4321 + servers.size } }))
  }
  browser = await chromium.launch({ args: gpu === 'auto' ? [] : ['--use-gl=angle', '--use-angle=' + gpu, '--ignore-gpu-blocklist'] })
  for (let i = 0; i < samples; i++) for (const [j, key] of keys.entries()) for (const view of ['2d', '3d']) {
    const pair = { key, view, round: i + 1 }
    const order = [...servers]
    if ((i + j) % 2) order.reverse()
    for (const [name, server] of order) pair[name] = await measure(browser, server.resolvedUrls.local[0], key, view)
    if (baseline) {
      if (view === '3d') {
        assert.equal(pair.current.props, pair.baseline.props, 'Missing props at full readiness')
        assert.equal(pair.current.floors, pair.baseline.floors, 'Missing floors at full readiness')
      }
      for (const metric of ['peakMs', 'interactiveMs', 'maxGapMs', 'readyMs', ...(view === '3d' ? ['viewportWaitMs'] : [])]) {
        if (pair.current[metric] * 10 > pair.baseline[metric]) misses.push([key, view, i + 1, metric])
      }
    }
    runs.push(pair)
    console.log(key, view, i + 1, 'peak ms', pair.baseline?.peakMs.toFixed(2), pair.current.peakMs.toFixed(2),
      'interactive ms', pair.baseline?.interactiveMs.toFixed(1), pair.current.interactiveMs.toFixed(1),
      'ready ms', pair.baseline?.readyMs.toFixed(1), pair.current.readyMs.toFixed(1))
    await writeFile(new URL(gpu + '.json', output), JSON.stringify({ current, baseline, viewport, gpu, samples, runs, misses }))
  }
  if (budget) assert.deepEqual(misses, [], 'Above one tenth of baseline: ' + JSON.stringify(misses))
} finally {
  await browser?.close()
  for (const server of servers.values()) await server.close()
}
