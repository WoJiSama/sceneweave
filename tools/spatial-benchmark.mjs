import assert from 'node:assert/strict'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { cpus } from 'node:os'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer, preview } from 'vite'
import { buildCampus } from './perf-campus.mjs'

const root = new URL('../', import.meta.url)
const base = '/sceneweave/'
const host = '127.0.0.1'
const outDir = process.env.SCENEWEAVE_DIST ?? 'dist'
const gpu = process.env.SCENEWEAVE_E2E_GPU ?? (process.platform === 'win32' ? 'vulkan' : 'auto')
const rate = Number(process.env.SCENEWEAVE_CPU_RATE ?? 1)
const viewport = { width: 1440, height: 900 }
const deviceScaleFactor = Number(process.env.SCENEWEAVE_DPR ?? 1)
const frames = Number(process.env.SCENEWEAVE_FRAMES ?? 240)
const samples = Number(process.env.SCENEWEAVE_SAMPLES ?? 1)
const stress = process.argv.includes('--pressure')
const throughput = process.argv.includes('--throughput')
const profile = process.argv.includes('--profile')
const baseline = process.argv.includes('--baseline')
assert(!throughput || !stress, 'Run --throughput separately. It disables vsync, while --pressure measures normal input and presentation.')
assert(!throughput || !baseline, 'The baseline fixture has no visible mirror, roofs or grass for the pass comparison.')
assert(['auto', 'vulkan', 'd3d11', 'metal', 'gl'].includes(gpu))
assert(rate >= 1 && rate <= 20 && Number.isInteger(rate))
assert(Number.isFinite(deviceScaleFactor) && deviceScaleFactor >= 1 && deviceScaleFactor <= 3)
assert(frames >= 60 && frames <= 3600 && Number.isInteger(frames))
assert(samples >= 1 && samples <= 20 && Number.isInteger(samples))
const runId = process.env.SCENEWEAVE_SPATIAL_RUN
assert(!runId || /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(runId), 'Use a plain run name under work/spatial-bench/')
const output = new URL('work/spatial-bench/' + (runId ? runId + '/' : ''), root)
const button = (page, name) => page.getByRole('button', { name, exact: true })
const rect = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
const round = n => Math.round(n * 10) / 10
const ms = (values, fraction) => round([...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1])

// A reproducible, editable test load. No application or renderer knows this document.
async function archive() {
  const server = await createServer({ server: { middlewareMode: true, watch: null, hmr: false } })
  try {
    const { createBlankWorld, createNaturalSurface, addRoomWithSharedWalls, WorldStore } = await server.ssrLoadModule('/src/v2/core/index.ts')
    const { encodeHeightfieldRle } = await server.ssrLoadModule('/src/v2/terrain/index.ts')
    const { exportProjectArchiveV2 } = await server.ssrLoadModule('/src/v2/storage/project-archive.ts')
    const widthMm = 112000, heightMm = 92000
    let doc = createBlankWorld({ name: '多层空间基准', widthMm, heightMm })
    const host = doc.floors[0]
    const cols = widthMm / 500 + 1, rows = heightMm / 500 + 1
    const relief = Array.from({ length: cols * rows }, (_, i) => {
      const x = (i % cols) * .5, z = Math.floor(i / cols) * .5
      const bank = Math.max(0, Math.min(1, (28 + Math.sin(.12 * x) - z) / 4)) * 26000 + Math.sin(x / 4 + z / 12) * 1000
      const shore = baseline ? 0 : Math.max(0, Math.min(1, (x - 56) / 8, (z - 63) / 7))
      return Math.round(bank * (1 - shore) + 3400 * shore)
    })
    host.heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 500, cols, rows, rleMm: encodeHeightfieldRle(relief) }
    doc.environment = { ...doc.environment, weather: 'snow', globalWaterLevelMm: 2200, landscape: { baseFloorId: host.id },
      sky: { lowClouds: [{ baseElevationMm: 20000, thicknessMm: 3400 }], horizonMist: { nearMm: 70000, farMm: 350000 } } }
    // The original viewpoint was below the only mirror, with no roofs
    // and no grass. Give the fixed camera real work from all three systems.
    if (!baseline) {
      host.nature = createNaturalSurface()
      const cottage = addRoomWithSharedWalls(doc, { floorId: host.id, name: '守湖屋',
        polygonMm: rect(67000, 72000, 6700, 5700), elevationMm: 3400, wallStyle: 'plaster-timber' })
      doc = cottage.doc
      doc.buildings.find(b => b.id === cottage.buildingId).roof = {
        style: 'gable', material: 'terracotta', pitchDeg: 35, overhangMm: 350, ridgeAxis: 'x',
      }
      doc.terrainAreas.push({ id: 'pool', floorId: host.id, kind: 'water', material: 'water-stream', priority: 1,
        visibility: 'public', elevationMm: 3400, polygonMm: rect(75800, 71100, 8500, 9900),
        fluid: { mode: 'still', liquid: 'water', bank: 'open', surfaceElevationMm: 3400 } })
    }
    doc.floors.push({ id: 'patch', elevationMm: 29000, terrainDomain: 'patches', name: '独立地块', index: 1, boundsMm: host.boundsMm })
    doc.terrainAreas.push({ id: 'rock', floorId: 'patch', kind: 'ground', material: 'ground-rock', priority: 0, visibility: 'public',
      elevationMm: 29000, polygonMm: rect(20000, 32000, 46000, 24000), groundSupport: { mode: 'floating', depthMm: 16000 } })
    doc.terrainAreas.push({ id: 'river', floorId: 'patch', kind: 'water', material: 'water-stream', priority: 1, visibility: 'public',
      elevationMm: 29000, polygonMm: rect(40000, 41000, 3500, 18000),
      fluid: { mode: 'river', liquid: 'water', bank: 'open', surfaceElevationMm: 29000,
        centerlineMm: [{ x: 41750, y: 42000 }, { x: 41750, y: 59000 }] } })
    doc.enclosures = Array.from({ length: 8 }, (_, i) => ({
      id: 'shell' + i, floorId: host.id, baseElevationMm: -1000, centerMm: { x: 12000 + i * 12000, y: 58000 + (i % 2) * 3500 },
      shape: i % 2 ? { kind: 'vault', widthMm: 11000, lengthMm: 17000, heightMm: 5200 }
        : { kind: 'dome', radiusMm: 9300, heightMm: 8400 },
      rotationDeg: i % 2 ? 90 : 0, frame: i % 2 ? 'ribbed' : 'radial', sealMedium: true, visibility: 'public',
    }))
    doc.excavations = Array.from({ length: 6 }, (_, i) => ({
      id: 'cut' + i, floorId: host.id, terrainFloorId: host.id,
      polygonMm: rect(15000 + Math.floor(i / 2) * 20200, 10000, 8300, 21200),
      bottomElevationMm: 1000 + (i % 2) * 10500, clearHeightMm: 5800, ceiling: { kind: 'arch', riseMm: 2100, axisDeg: 88 },
      entranceFrame: 'rock', visibility: 'public',
    }))
    const campus = buildCampus(500)
    doc.props = campus.props.map(({ roomId, ...p }, i) => ({
      ...p, ...(i % 5 ? { positionMm: { x: 2000 + i * 7867 % 108000, y: 30000 + i * 3919 % 61000 } } : {
        floorId: 'patch', spaceId: 'rock', elevationMm: 29000,
        positionMm: { x: 21600 + i * 917 % 42000, y: 33500 + i * 969 % 20500 },
      }),
    }))
    doc.cameraViewpoints = [
      ['外景', 90000, 88500, 9300, 36000, 20400, 14800],
      ['玻璃内', 59600, 58100, 1300, 36000, 52000, 7500],
      ['半淹洞腔', 19100, 19000, 2800, 19000, 36000, 3900],
    ].map(([name, x, y, elevationMm, tx, ty, te], i) => ({
      id: 'pose' + i, name, floorId: host.id, visibility: 'public', composition: 'world', roofMode: 'exterior',
      verticalFovDeg: 62, positionMm: { x, y, elevationMm }, targetMm: { x: tx, y: ty, elevationMm: te },
    }))
    doc.opening3D = { kind: 'viewpoint', viewpointId: 'pose0' }
    const store = new WorldStore(doc)
    return Buffer.from(exportProjectArchiveV2(store.getSnapshot()))
  } finally { await server.close() }
}

async function motion(page, canvas, duration, pressure = false, minimumMs = 0, recover = false) {
  const box = await canvas.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const gesture = await canvas.evaluateHandle(element => {
    const input = { element }
    element.ownerDocument.addEventListener('pointerdown', e => { input.down = e }, { once: true, capture: true })
    return input
  })
  await page.mouse.down({ button: 'middle' })
  let result
  try {
    result = await gesture.evaluate(async ({ element, down }, { duration, pressure, minimumMs, recover }) => {
      const { clientX, clientY, pointerId, pointerType, isPrimary, buttons } = down
      const deltas = []
      const levels = []
      const byLevel = {}
      let arc = 0, last, previous, peak = 0, triangles = 0, drawCalls = 0, targetBytes = 0
      const initial = window.__sceneweave3dMetrics().azimuth
      let started = 0, stableSince, lastX = clientX, lastY = clientY
      // A failed upgrade can impose a 60 s retry delay. After CPU release
      // allow for that delay and four steps, then verify 2 s at full detail.
      const settling = () => recover && last - started < 115000 && (stableSince === undefined || last - stableSince < 2000)
      for (let i = -12; i <= duration || last - started < minimumMs || settling(); i++) {
        const now = await new Promise(resolve => requestAnimationFrame(resolve))
        if (i === 0) started = now
        const m = window.__sceneweave3dMetrics()
        if (i > 0) {
          if (m.frame <= previous || !m.drawCalls || !m.triangles || m.worldFloors !== 2) throw Error('Missing presented world frame')
          if (m.propCount !== 500 || m.effects.composition !== 'world' || !m.effects.performance.medium) {
            throw Error('A quality change removed world content or optical transport')
          }
          deltas.push(now - last)
          const level = m.effects.performance.level
          if (levels.at(-1) !== level) levels.push(level)
          if (level === 0) stableSince ??= now
          else stableSince = undefined
          const bucket = byLevel[m.effects.performance.level] ??= { frames: 0, triangles: 0, drawCalls: 0, pixels: 0, targetBytes: 0 }
          bucket.frames++
          bucket.triangles += m.triangles
          bucket.drawCalls += m.drawCalls
          bucket.pixels += element.width * element.height
          bucket.targetBytes += m.effects.targetBytes
          arc = Math.max(arc, Math.acos(Math.cos(m.azimuth - initial)))
          peak = Math.max(m.effects.performance.level, peak)
          triangles = Math.max(triangles, m.triangles)
          drawCalls = Math.max(drawCalls, m.drawCalls)
          targetBytes = Math.max(targetBytes, m.effects.targetBytes)
        }
        last = now
        previous = m.frame
        const x = clientX + 45 * Math.sin(i / 22), y = clientY + 16 * Math.sin(i / 27)
        element.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId, pointerType, isPrimary, buttons, button: -1,
          clientX: x, clientY: y, movementX: Math.round(x) - Math.round(lastX), movementY: Math.round(y) - Math.round(lastY) }))
        lastX = x
        lastY = y
        // A deterministic main-thread load verifies adaptation only. Never call it a low-end GPU measurement.
        if (pressure) {
          const stop = performance.now() + 31
          while (performance.now() < stop) { /* controlled frame pressure */ }
        }
      }
      const m = window.__sceneweave3dMetrics()
      for (const bucket of Object.values(byLevel)) {
        bucket.triangles = Math.round(bucket.triangles / bucket.frames)
        bucket.drawCalls = Math.round(bucket.drawCalls / bucket.frames)
        bucket.pixels = Math.round(bucket.pixels / bucket.frames)
        bucket.targetBytes = Math.round(bucket.targetBytes / bucket.frames)
      }
      return { deltas, arc, elapsedMs: Math.round(last - started), levels, averages: byLevel, peak, triangles, drawCalls, targetBytes, textures: m.textures,
        geometries: m.geometries, buffer: [element.width, element.height], performance: m.effects.performance }
    }, { duration, pressure, minimumMs, recover })
  } finally {
    await page.mouse.up({ button: 'middle' })
    await gesture.dispose()
  }
  const { deltas, ...data } = result
  assert(data.arc > .04, 'Camera is stationary')
  return { ...data, p50Ms: ms(deltas, .5), p95Ms: ms(deltas, .95), p99Ms: ms(deltas, .99), worstMs: ms(deltas, 1) }
}

// Returning to the same world after a plan edit used to synchronously build
// every floor. Include the click, the first present and all refinement frames.
async function returnFromPlan(page, canvas, height) {
  const original = await canvas.elementHandle()
  await button(page, '2D 平面').click()
  await page.locator('.sw-canvas2d').waitFor()
  const input = page.getByRole('spinbutton', { name: '洞腔净高', exact: true })
  await input.fill(String(height))
  await input.blur()
  assert.equal(await input.inputValue(), String(height))
  await page.waitForFunction(() => !document.querySelector('.sw-workspace[data-saving]'))
  const open = button(page, '3D 沙盘')
  const timing = await open.evaluateHandle(element => {
    const probe = {}
    element.addEventListener('pointerdown', e => {
      probe.result = (async () => {
        let last = e.timeStamp, first, worst = 0
        for (let i = 1; i <= 3600; i++) {
          await new Promise(resolve => requestAnimationFrame(resolve))
          const now = performance.now()
          first ??= now - last
          worst = Math.max(worst, now - last)
          last = now
          const m = window.__sceneweave3dMetrics?.()
          if (now - e.timeStamp > 15000) break
          if (!m) continue
          if (m.worldFloors !== 2 || m.propCount !== 500 || !m.effects.performance.medium) return null
          if (i >= 5 && !m.refining) return { first: Math.round(first * 10) / 10,
            worst: Math.ceil(worst * 10) / 10, settle: Math.round(now - e.timeStamp) }
        }
        return null
      })()
    }, { once: true })
    return probe
  })
  try {
    await open.click()
    const data = await timing.evaluate(probe => probe.result)
    assert(data, 'Incomplete world after a plan edit')
    assert(await original.evaluate(element => element === document.querySelector('.sw-three-host canvas')))
    return { height, ...data }
  } finally {
    await timing.dispose()
    await original.dispose()
  }
}

// Compare the same stationary view without a display refresh cap. Drive the
// real governor with pressure, then stop that work before sampling a tier.
// A fence at the end of each run includes the GPU tail without serialising
// each frame. Use performance.now because uncapped rAF timestamps may repeat.
async function compareTiers(page, canvas) {
  await page.mouse.move(0, 0)
  await page.waitForFunction(() => !window.__sceneweave3dMetrics()?.refining)
  const levels = []
  for (const level of [0, 1, 2, 3, 4, 0]) {
    const result = await canvas.evaluate(async (element, level) => {
      const gl = element.getContext('webgl2')
      const metrics = () => window.__sceneweave3dMetrics()
      const next = () => new Promise(resolve => requestAnimationFrame(resolve))
      const deadline = performance.now() + 130000
      while (metrics().effects.performance.level !== level) {
        if (performance.now() >= deadline) throw Error('Could not stabilise at quality level ' + level)
        if (level) {
          const stop = performance.now() + 31
          while (performance.now() < stop) { /* same pressure as the orbit benchmark */ }
        }
        await next()
      }
      for (let i = 0; i < 28; i++) await next()
      let previous = metrics().frame
      const head = metrics().azimuth
      const buffer = [element.width, element.height]
      const laps = [], frames = 300
      let draws = 0, triangles = 0, targetBytes = 0
      const features = m => {
        const { aoSamples, tileInstances, clippedTiles, performance: p } = m.effects
        return { aoSamples, tileInstances, clippedTiles, bubbles: p.bubbles, shadowSize: p.sunShadowSize,
          mirrorBytes: p.mirrorBytes, grassTufts: m.grass?.tufts ?? 0, detailScale: p.detailScale }
      }
      const passes = {}
      const detail = features(metrics())
      const installs = metrics().effects.performance.installations
      const start = performance.now()
      let mark = start
      for (let i = 0; i < frames; i++) {
        await next()
        const now = performance.now()
        const m = metrics()
        if (m.frame <= previous || !m.drawCalls || !m.triangles || m.propCount !== 500 || m.worldFloors !== 2
          || m.effects.composition !== 'world' || !m.effects.performance.medium || m.effects.performance.level !== level
          || m.effects.fast || head !== m.azimuth || element.width !== buffer[0] || element.height !== buffer[1]
          || m.effects.performance.installations !== installs) {
          throw Error('Unstable tier or incomplete world at level ' + level + ', frame ' + i)
        }
        previous = m.frame
        draws += m.drawCalls
        triangles += m.triangles
        targetBytes += m.effects.targetBytes
        let calls = 0, tris = 0
        for (const [name, count] of Object.entries(m.effects.passes)) {
          const total = passes[name] ??= { activeFrames: 0, calls: 0, triangles: 0 }
          if (count.calls > 0) total.activeFrames++
          calls += count.calls
          tris += count.triangles
          total.calls += count.calls
          total.triangles += count.triangles
        }
        if (calls !== m.drawCalls || tris !== m.triangles) throw Error('Draw counters disagree at frame ' + m.frame)
        laps.push(now - mark)
        mark = now
      }
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
      if (!fence) throw Error('Cannot verify GPU completion')
      gl.flush()
      try {
        while (true) {
          const status = gl.clientWaitSync(fence, 0, 0)
          if (status === gl.WAIT_FAILED || performance.now() - mark > 5000) throw Error('GPU completion timeout')
          if (status !== gl.TIMEOUT_EXPIRED) break
          await new Promise(resolve => setTimeout(resolve, 0))
        }
      } finally { gl.deleteSync(fence) }
      const end = performance.now()
      if (gl.getError() !== gl.NO_ERROR) throw Error('WebGL error during quality comparison')
      for (const pass of Object.values(passes)) {
        pass.calls = Math.round(pass.calls / frames * 10) / 10
        pass.triangles = Math.round(pass.triangles / frames)
        pass.activeHz = Math.round(10000 * pass.activeFrames / (end - start)) / 10
      }
      return { frames, level, head, buffer, detail, passes, installs, draws: Math.round(draws / frames), triangles: Math.round(triangles / frames),
        targetBytes: Math.round(targetBytes / frames), elapsedMs: end - start, drainMs: end - mark, laps }
    }, level, { timeout: 150000 })
    const { laps, ...sample } = result
    levels.push({ ...sample, meanMs: +(sample.elapsedMs / sample.frames).toFixed(3),
      elapsedMs: round(sample.elapsedMs), drainMs: round(sample.drainMs),
      times: { count: laps.length, p50: ms(laps, .5), p95: ms(laps, .95), p99: ms(laps, .99), max: ms(laps, 1) } })
  }
  return levels
}

// Verify the actual visible work, not only the governor's requested scale.
// Compare scene geometry separately: a timed mirror or shadow refresh may
// legitimately fall into a different frame or interval on each device.
function verifyTiers(levels) {
  const full = levels[0], low = levels[4], restored = levels.at(-1)
  assert(levels.every(s => s.head === full.head && s.installs === full.installs), 'Changing quality moved or rebuilt the world')
  assert(full.detail.tileInstances > 0 && full.detail.grassTufts > 0 && full.detail.bubbles > 0, 'Missing adaptive geometry')
  assert(full.detail.mirrorBytes > 0 && full.passes.reflection.activeFrames > 0, 'Fixture is not exercising water reflections')
  for (let i = 1; i <= 4; i++) {
    const prev = levels[i - 1], next = levels[i]
    assert(next.detail.detailScale < prev.detail.detailScale && next.detail.aoSamples < prev.detail.aoSamples
      && next.detail.bubbles < prev.detail.bubbles && next.detail.shadowSize <= prev.detail.shadowSize,
    'Pass budgets did not decrease at level ' + i)
    assert(next.targetBytes < prev.targetBytes, 'Render targets did not shrink at level ' + i)
  }
  assert(low.detail.shadowSize > 0 && low.detail.shadowSize < full.detail.shadowSize, 'Sun shadow did not resize')
  assert(low.detail.mirrorBytes === 0 && low.passes.reflection.activeFrames === 0, 'Mirror still active at minimum detail')
  assert(low.detail.tileInstances === 0 && low.detail.grassTufts < full.detail.grassTufts
    && low.passes.scene.triangles < full.passes.scene.triangles, 'Geometry budget did not reduce visible work')
  assert.deepEqual(restored.buffer, full.buffer, 'Resolution did not recover')
  assert.deepEqual(restored.detail, full.detail, 'Pass budgets did not recover')
  assert(restored.passes.reflection.activeFrames > 0, 'Mirror did not recover')
}

async function measure(browser, url, buffer, index) {
  const page = await browser.newPage({ viewport, deviceScaleFactor })
  const cdp = await page.context().newCDPSession(page)
  if (rate > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate })
  const startProfile = async () => {
    if (!profile) return
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 400 })
    await cdp.send('Profiler.start')
  }
  const endProfile = async name => {
    if (!profile) return
    const { profile: data } = await cdp.send('Profiler.stop')
    await cdp.send('Profiler.disable')
    await writeFile(new URL(name + '-' + index + '.cpuprofile', output), JSON.stringify(data))
  }
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  page.on('console', msg => {
    if (msg.type() === 'error' || /GL_INVALID|WebGLProgram.*error|Shader Error|feedback loop|warning X\d+/i.test(msg.text())) errors.push(msg.text())
  })
  page.setDefaultTimeout(90000)
  await page.addInitScript(() => localStorage.setItem('sceneweave-v2-render-profile', JSON.stringify({
    preset: 'high', adaptiveFallback: true,
  })))
  await page.goto(url)
  const file = page.locator('input[type=file][accept*=".zip"]')
  const start = performance.now()
  await file.setInputFiles({ name: '空间基准.sceneweave2.zip', mimeType: 'application/zip', buffer })
  await page.locator('.sw-canvas2d').waitFor()
  const planMs = round(performance.now() - start)
  const canvas = page.locator('.sw-viewport-3d[data-preparing="false"] .sw-three-host canvas')
  await startProfile()
  const cold = performance.now()
  await button(page, '3D 沙盘').click()
  await canvas.waitFor()
  const worldMs = round(performance.now() - cold)
  await endProfile('setup')
  const initial = await page.evaluate(() => window.__sceneweave3dMetrics())
  assert.equal(initial.worldFloors, 2)
  assert.equal(initial.propCount, 500)
  assert.equal(initial.effects.performance.automatic, true)
  assert.equal(initial.effects.preset, 'high')
  const renderer = await canvas.evaluate(canvas => {
    const gl = canvas.getContext('webgl2')
    const debug = gl.getExtension('WEBGL_debug_renderer_info')
    return gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
  })
  if (throughput) {
    const levels = await compareTiers(page, canvas)
    await page.close()
    assert.deepEqual(errors, [])
    return { renderer, planMs, worldMs, startup: initial.effects.performance.startup, initialEffects: initial.effects, levels }
  }
  const poses = []
  for (let i = 0; i < 3; i++) {
    const switching = performance.now()
    if (i) await page.getByLabel('切换故事机位').selectOption('pose' + i)
    await page.waitForFunction(() => !window.__sceneweave3dMetrics()?.refining)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const switchMs = i ? round(performance.now() - switching) : undefined
    if (index === 0) await page.screenshot({ path: fileURLToPath(new URL('view-' + i + '.png', output)) })
    poses.push({ ...await motion(page, canvas, frames), switchMs })
  }
  // The governor uses elapsed time. On fast GPUs the old frame-only run
  // stopped mid-window, and the next downshift landed after load removal.
  const pressure = stress ? await motion(page, canvas, 145, true, 7500) : undefined
  if (stress) assert(pressure.peak > 0, 'Adaptive quality did not respond to sustained load')
  // Allow an 8 s observation window plus cooldown and bucket alignment for
  // every level, including on high refresh displays. Check full restoration.
  const recovery = stress ? await motion(page, canvas, 780, false, 11000 * pressure.peak + 3000) : undefined
  await page.getByLabel('切换故事机位').selectOption('pose0')
  await button(page, '更多工具').click()
  await page.getByRole('menuitem', { name: '世界建造' }).click()
  await button(page, '透明围护').click()
  await page.getByLabel('本层围护').selectOption('shell0')
  await startProfile()
  const changes = []
  async function edit(name, next) {
    const input = page.getByRole('spinbutton', { name, exact: true })
    await input.fill(String(next))
    const result = await input.evaluate(async input => {
      const before = window.__sceneweave3dMetrics().frame
      const start = performance.now()
      input.blur()
      const frames = []
      let last = start
      do {
        await new Promise(resolve => requestAnimationFrame(resolve))
        const now = performance.now()
        frames.push(now - last)
        last = now
        if (now - start > 15000) throw Error('Editing stalled')
      } while (frames.length < 4 || window.__sceneweave3dMetrics().frame <= before || window.__sceneweave3dMetrics().refining)
      // Never let rounding hide a small overrun of the 100 ms gate.
      return { first: Math.round(frames[0] * 10) / 10, worst: Math.ceil(Math.max(...frames) * 10) / 10, settle: Math.round(last - start) }
    })
    assert.equal(await input.inputValue(), String(next))
    const settled = await page.evaluate(() => window.__sceneweave3dMetrics())
    assert.equal(settled.worldFloors, 2)
    assert.equal(settled.propCount, 500)
    assert(settled.triangles > 0 && settled.effects.performance.medium)
    changes.push({ name, ...result })
  }
  for (const next of [8.7, 9.8, 9.3]) await edit('半径', next)
  await endProfile('edit')
  await button(page, '凿岩掏洞').click()
  await page.getByLabel('本层洞腔').selectOption('cut0')
  await startProfile()
  for (const next of [5.2, 5.8]) await edit('洞腔净高', next)
  await endProfile('tunnel')
  const returns = []
  for (const height of [5.4, 5.8]) returns.push(await returnFromPlan(page, canvas, height))
  // Keep the CPU limit in force for every original measurement, including
  // the entire edit sequence. In a separate control, remove both sources of
  // pressure so a machine with headroom can demonstrate a complete return.
  let release
  if (stress && rate > 1) {
    await page.getByLabel('切换故事机位').selectOption('pose2')
    await page.waitForFunction(() => !window.__sceneweave3dMetrics()?.refining)
    const loaded = await motion(page, canvas, 85, true, 3400)
    assert(loaded.performance.level > 0, 'Expected reduced detail before CPU release')
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    const free = await motion(page, canvas, 240, false, 0, true)
    release = { loaded, free }
  }
  await page.close()
  assert.deepEqual(errors, [])
  return { renderer, planMs, worldMs, setupMs: round(initial.effects.performance.setupMs), initialEffects: initial.effects,
    poses, pressure, recovery, changes, returns, release }
}

await access(new URL(outDir + '/index.html', root))
await mkdir(output, { recursive: true })
const buffer = await archive()
// Reopen the exact input on another machine, with no benchmark hooks.
await writeFile(new URL('spatial-benchmark.sceneweave2.zip', output), buffer)
const server = await preview({ root: fileURLToPath(root), build: { outDir }, base, preview: { host, port: 0, strictPort: true } })
let browser
try {
  const url = 'http://' + host + ':' + server.httpServer.address().port + base
  const args = gpu === 'auto' ? [] : ['--use-gl=angle', '--use-angle=' + gpu, '--ignore-gpu-blocklist']
  if (throughput) args.push('--disable-frame-rate-limit', '--disable-gpu-vsync')
  browser = await chromium.launch({ args, channel: process.env.SCENEWEAVE_BROWSER_CHANNEL })
  const result = { viewport, deviceScaleFactor, frames: throughput ? 300 : frames, rate, gpu, zipBytes: buffer.length,
    fixtureVersion: baseline ? 1 : 2, conditions: { vsync: !throughput, cpuThrottle: rate, proxy: rate > 1 || stress || throughput,
      workload: throughput ? 'fixed view, pressure released before sampling' : stress ? 'orbit with synthetic frame pressure and recovery' : 'orbit',
      device: 'actual renderer reported per sample, no GPU emulation' },
    cpu: cpus()[0].model, version: browser.version(), samples: [] }
  const filename = throughput ? 'throughput-' + gpu + '.json' : 'report.json'
  for (let i = 0; i < samples; i++) {
    const run = await measure(browser, url, buffer, i)
    result.samples.push(run)
    console.log(JSON.stringify(run, null, 2))
    await writeFile(new URL(filename, output), JSON.stringify(result, null, 2) + '\n')
  }
  for (const { poses, pressure, recovery, release, levels } of result.samples) {
    if (throughput) verifyTiers(levels)
    if (!stress) continue
    // Even if adaptive quality was active before the pressure interval,
    // compare the working resolution of its first and lowest levels.
    const first = pressure.levels[0]
    if (first < pressure.peak) {
      assert(pressure.averages[pressure.peak].pixels < pressure.averages[first].pixels,
        'No reduction in rendered pixels at the lower quality level')
    }
    if (poses[2].p95Ms <= 18 && recovery.p95Ms <= 18) {
      assert.equal(recovery.performance.level, 0, 'Adaptive quality did not fully recover on a fast device')
      if (poses[2].performance.level === 0) {
        assert.deepEqual(recovery.buffer, poses[2].buffer, 'Render resolution did not recover')
        assert.equal(recovery.performance.bubbles, poses[2].performance.bubbles, 'Particle budget did not recover')
      }
    }
    if (release && release.free.p95Ms <= 18) {
      assert.equal(release.free.performance.level, 0, 'Quality did not recover after releasing CPU pressure')
      if (poses[2].performance.level === 0) {
        assert.deepEqual(release.free.buffer, poses[2].buffer, 'CPU release did not restore the drawing buffer')
        assert.equal(release.free.performance.bubbles, poses[2].performance.bubbles, 'CPU release did not restore particles')
      }
    }
  }
  if (!throughput && result.samples.some(s => [...s.changes, ...s.returns].some(change => change.worst > 100))) {
    console.error('Spatial edit exceeded the 100 ms interaction budget.')
    process.exitCode = 1
  }
} finally {
  await browser?.close()
  await server.close()
}
