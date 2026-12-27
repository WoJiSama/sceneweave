// Real production entry, fresh storage/context per open, normal presentation.
// Capture artifacts separately so screenshots don't distort the frame samples.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'
import { preview } from 'vite'

const gpu = process.env.SCENEWEAVE_E2E_GPU ?? (process.platform === 'win32' ? 'vulkan' : 'auto')
const quality = process.env.SCENEWEAVE_QUALITY ?? 'high'
const samples = Number(process.env.SCENEWEAVE_SAMPLES ?? 3)
const frames = Number(process.env.SCENEWEAVE_FRAMES ?? 120)
const viewport = { width: 1520, height: 855 }
const output = new URL(process.env.SCENEWEAVE_BENCH_OUTPUT ?? '../work/flagship-bench/', import.meta.url)
const round = v => Math.round(v * 10) / 10
const pct = (a, q) => round([...a].sort((x, y) => x - y)[Math.ceil(a.length * q) - 1])
const stats = a => ({ median: pct(a, .5), p95: pct(a, .95), p99: pct(a, .99), max: round(Math.max(...a)) })
const all = ['sky-island', 'atlantis', 'cliff-fortress', 'canyon-city']
const keys = process.argv.slice(2).filter(k => !k.startsWith('--'))
assert(keys.every(k => all.includes(k)))
assert(['auto', 'vulkan', 'd3d11', 'metal', 'gl'].includes(gpu))
assert(['auto', 'high', 'balanced', 'draft', 'clay'].includes(quality))
assert(Number.isInteger(frames) && frames >= 30 && frames <= 3600)
assert(Number.isInteger(samples) && samples >= 1 && samples <= 20)
await mkdir(output, { recursive: true })

async function measure(browser, base, key) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 })
  const errors = [], warnings = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => {
    if (m.type() === 'error' || /GL_INVALID|INVALID_(?:ENUM|VALUE|OPERATION)|shader error|VALIDATE_STATUS|feedback loop/i.test(m.text())) errors.push(m.text())
    else if (m.type() === 'warning') warnings.push(m.text())
  })
  try {
    await page.addInitScript(level => {
      localStorage.setItem('sceneweave-v2-render-profile', JSON.stringify({
        preset: level === 'auto' ? 'high' : level, adaptiveFallback: level === 'auto',
      }))
      const marks = window.bench = { longTasks: [] }
      // DOM event to the first presented ready canvas. Excludes Playwright actionability waits.
      window.addEventListener('click', event => {
        if (event.target.closest('[data-open-3d]')) marks.start = performance.now()
      }, true)
      new PerformanceObserver(list => {
        for (const e of list.getEntries()) marks.longTasks.push([e.startTime, e.duration])
      }).observe({ type: 'longtask' })
      const next = () => {
        if (marks.start && window.__sceneweave3dMetrics?.()?.effects?.performance?.viewpointChanges &&
          document.querySelector('.sw-viewport-3d[data-preparing="false"] .sw-three-host canvas')) marks.ready = performance.now()
        else requestAnimationFrame(next)
      }
      requestAnimationFrame(next)
    }, quality)
    await page.goto(base)
    await page.locator('[data-open-3d="' + key + '"]').click()
    await page.waitForFunction(() => window.bench.ready, null, { timeout: 60000 })
    const initial = await page.evaluate(() => {
      const canvas = document.querySelector('.sw-three-host canvas')
      const gl = canvas.getContext('webgl2')
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      const { ready, start } = window.bench
      const zip = performance.getEntriesByType('resource').find(e => e.name.endsWith('.sceneweave2.zip'))
      return { device: ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),
        readyMs: ready - start, zipRequestMs: zip?.duration, zipBytes: zip?.decodedBodySize,
        initial: window.__sceneweave3dMetrics() }
    })
    const select = page.getByLabel('切换故事机位')
    const poses = await select.locator('option').evaluateAll(items => items.map(o => o.value).filter(Boolean))
    assert.equal(poses.length, 4)
    const changes = [], shots = []
    for (const [i, pose] of [...poses, poses[0]].entries()) {
      if (i) {
        const transition = await select.evaluate(async (el, pose) => {
          const before = window.__sceneweave3dMetrics()
          const start = performance.now()
          el.value = pose
          el.dispatchEvent(new Event('change', { bubbles: true }))
          for (;;) {
            await new Promise(resolve => requestAnimationFrame(resolve))
            const m = window.__sceneweave3dMetrics?.()
            if (m && m.effects.performance.viewpointChanges > before.effects.performance.viewpointChanges &&
              m.frame > before.frame && !document.querySelector('.sw-viewport-3d[data-preparing="true"]')) {
              return { ms: performance.now() - start, installs: m.effects.performance.installations,
                activated: m.effects.performance.floorActivations - before.effects.performance.floorActivations }
            }
            if (performance.now() - start > 15000) throw new Error('No completed viewpoint')
          }
        }, pose)
        assert.equal(transition.installs, 1, 'Unexpected full remount')
        changes.push(transition)
      }
      if (i === poses.length) break
      await page.waitForTimeout(650)
      const rows = await page.evaluate(async ({ frames, staticProfile }) => {
        const list = []
        let last, previous
        while (list.length < frames) {
          const now = await new Promise(resolve => requestAnimationFrame(resolve))
          const m = window.__sceneweave3dMetrics()
          const presented = previous !== m.frame
          if (!presented && !staticProfile) {
            if (now - last > 5000) throw Error('Viewport stopped presenting')
            continue
          }
          const { passes, preset, features, directForward, shadowBytes, pendingResources, profileTiming,
            transmissionAllowed, performance: budget } = m.effects
          if (last !== undefined) list.push({ frameMs: now - last, level: budget.level, drawCalls: m.drawCalls,
            triangles: m.triangles, textures: m.textures, geometries: m.geometries, targetBytes: m.effects.targetBytes,
            preset, features, directForward, shadowBytes, pendingResources, profileTiming, transmissionAllowed,
            installations: budget.installations, passes, presented, refining: !!m.refining })
          last = now
          previous = m.frame
        }
        return list
      }, { frames, staticProfile: quality === 'draft' || quality === 'clay' })
      for (const row of rows) {
        if (quality === 'high') assert.equal(row.level, 0)
        assert.equal(row.preset, quality === 'auto' ? 'high' : quality)
        for (const [item, key] of [['drawCalls', 'calls'], ['triangles', 'triangles']]) {
          assert.equal(row[item], Object.values(row.passes).reduce((n, p) => n + p[key], 0))
          assert(Object.values(row.passes).every(p => p[key] >= 0))
        }
        assert(row.passes.shadow.updates <= 1)
      }
      const summary = Object.fromEntries(['frameMs', 'drawCalls', 'triangles', 'textures', 'targetBytes'].map(k => [k, stats(rows.map(v => v[k]))]))
      shots.push({ ...summary, presentedFrames: rows.filter(row => row.presented).length,
        shadowRefreshes: rows.filter(v => v.presented && v.passes.shadow.calls).length,
        reflectionRefreshes: rows.filter(v => v.presented && v.passes.reflection.calls).length, rows })
    }
    const longTasks = await page.evaluate(() => window.bench.longTasks.filter(([t]) => t >= window.bench.start)
      .map(([t, duration]) => [Math.round(t - window.bench.start), duration]))
    assert.deepEqual(errors, [])
    return { ...initial, shots, changes, longTasks, warnings }
  } finally { await page.close() }
}

const server = await preview({ build: { outDir: process.env.SCENEWEAVE_DIST ?? 'dist' }, preview: { host: '127.0.0.1', port: 4298 } })
let browser
const failures = []
try {
  browser = await chromium.launch({ args: gpu === 'auto' ? [] : ['--use-gl=angle', '--use-angle=' + gpu, '--ignore-gpu-blocklist'] })
  for (const key of keys.length ? keys : all) {
    const runs = []
    for (let i = 0; i < samples; i++) runs.push(await measure(browser, server.resolvedUrls.local[0], key))
    const p1 = runs.flatMap(r => r.shots[0].rows)
    const summary = { open: stats(runs.map(r => r.readyMs)), change: stats(runs.flatMap(r => r.changes.map(c => c.ms))),
      ...Object.fromEntries(['drawCalls', 'triangles', 'textures', 'frameMs'].map(k => [k, stats(p1.map(r => r[k]))])) }
    await writeFile(new URL([key, gpu, quality].join('-') + '.json', output), JSON.stringify({ key, gpu, viewport, quality, frames, summary, runs }))
    console.log(key, runs[0].device, JSON.stringify(summary), 'warnings', runs.reduce((n, r) => n + r.warnings.length, 0))
    if (process.argv.includes('--budget')) {
      assert.equal(quality, 'high')
      if (summary.frameMs.p95 > 16.8) failures.push({ key, metric: 'p95', value: summary.frameMs.p95, limit: 16.8 })
      for (const run of runs) assert.deepEqual(run.warnings.filter(w => /WebGL|GLSL/i.test(w)), [])
      assert(samples >= 3 && frames >= 120)
      for (const [metric, value, limit] of [
        ['cold', summary.open.median, 2500], ['switch', summary.change.p95, 150],
        ['calls', summary.drawCalls.median, 800], ['triangles', summary.triangles.median, 2_000_000],
        ['textures', summary.textures.max, 60],
      ]) if (value >= limit) failures.push({ key, metric, value, limit })
    }
  }
  assert.deepEqual(failures, [], 'Exceeded budgets: ' + JSON.stringify(failures))
} finally {
  await browser?.close()
  await server.close()
}
