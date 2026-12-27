import assert from 'node:assert/strict'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { cpus, platform } from 'node:os'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer, preview } from 'vite'
import { buildCampus } from './perf-campus.mjs'

// Run serially on an idle GPU. A production build avoids dev tooling and HMR.
const root = new URL('../', import.meta.url)
const output = new URL(process.env.SCENEWEAVE_BENCH_OUTPUT ?? '../work/', import.meta.url)
const outDir = process.env.SCENEWEAVE_DIST ?? 'dist'
const channel = process.env.SCENEWEAVE_BROWSER_CHANNEL
const gpu = process.env.SCENEWEAVE_E2E_GPU ?? (!channel && process.platform === 'win32' ? 'vulkan' : 'auto')
const budget = 100
const rounds = Number(process.env.SCENEWEAVE_ROUNDS ?? 3)
const showcases = { river: '溪岸巡林补给站', inn: '余烬酒馆与旅舍', hub: '冷媒转运枢纽', ruins: '旧墓库' }
const scenes = ['river', 'outdoor', 'indoor', 'inn', '500', '2000', 'bank', 'waters', 'fill', 'forest', 'extensions', 'hover',
  ...[...Object.keys(showcases), 'outdoor', '2000'].map(name => 'floors-' + name), 'upper', 'walk-river', 'walk-2000']
const scenarios = process.env.SCENEWEAVE_SCENES?.split(',') ?? scenes
const viewport = { width: 1440, height: 900 }
assert(Number.isInteger(rounds) && rounds > 0)
assert(['auto', 'vulkan', 'd3d11', 'metal', 'gl'].includes(gpu))
assert(scenarios.every(name => scenes.includes(name)))

async function buildForest() {
  // Generate the same input as the woodland E2E test, before sampling the
  // production site. No dev server or module graph runs during measurement.
  const service = await createServer({ server: { middlewareMode: true, watch: null, hmr: false } })
  try {
    const { createBlankWorld, WorldStore } = await service.ssrLoadModule('/src/v2/core/index.ts')
    const { planWoodland } = await service.ssrLoadModule('/src/v2/generators/woodland-planner.ts')
    const map = createBlankWorld({ theme: 'outdoor', widthMm: 650000, heightMm: 650000 })
    const forest = planWoodland(map, map.terrainAreas[0].id, { count: 10000, seed: 73, species: 'mixed' })
    const store = new WorldStore(map)
    assert.equal(store.addPropsBatch(forest, { requireAll: true }).length, 10000)
    return store.getSnapshot()
  } finally { await service.close() }
}

function observe() {
  const samples = [], events = [], longTasks = [], paints = [], planDraws = []
  const contexts = new WeakSet()
  const get = HTMLCanvasElement.prototype.getContext
  let count = 0
  HTMLCanvasElement.prototype.getContext = function (...args) {
    const context = get.apply(this, args)
    if (context && args[0] === 'webgl2' && !contexts.has(context)) {
      contexts.add(context)
      count++
    }
    return context
  }
  new PerformanceObserver(entries => {
    for (const e of entries.getEntries()) longTasks.push({ time: e.startTime, duration: e.duration })
  }).observe({ type: 'longtask' })
  // Chromium's Event Timing includes presentation delay. It rounds to 8 ms
  // and omits continuous input such as pointermove, so keep the frame probes.
  new PerformanceObserver(entries => {
    for (const e of entries.getEntries()) if (e.interactionId) {
      paints.push({ time: e.startTime, duration: e.duration, type: e.name })
    }
  }).observe({ type: 'event', durationThreshold: 16 })
  // The observer's rAF can run before the editor draws. Sample the end of
  // the draw callback itself without reading pixels or touching app state.
  const transform = CanvasRenderingContext2D.prototype.setTransform
  let drawing = false
  CanvasRenderingContext2D.prototype.setTransform = function (...args) {
    if (!drawing && this.canvas.classList.contains('sw-canvas2d')) {
      drawing = true
      queueMicrotask(() => { planDraws.push(performance.now()); drawing = false })
    }
    return transform.apply(this, args)
  }
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'keydown', 'wheel', 'input']) {
    window.addEventListener(type, e => {
      if ((type === 'pointermove' && !e.buttons) || ['Shift', 'Control'].includes(e.key)) return
      events.push({ type, time: performance.now(), sent: e.timeStamp, frame: window.__sceneweave3dMetrics?.().frame,
        plan: e.target instanceof HTMLCanvasElement && e.target.classList.contains('sw-canvas2d') })
    }, true)
  }
  function sample() {
    const m = window.__sceneweave3dMetrics?.()
    const refining = !!m?.refining || !!document.querySelector('.sw-canvas2d[data-refining]')
    const saving = !!document.querySelector('.sw-workspace[data-saving]')
    const visible = !!m?.drawCalls && !!document.querySelector('.sw-viewport-3d[data-preparing="false"] .sw-three-host canvas')
    samples.push({ time: performance.now(), frame: m?.frame, visible, refining, saving, chunks: m?.grass?.chunks })
    requestAnimationFrame(sample)
  }
  sample()
  const ms = t => Math.round(t * 10) / 10
  window.measureEdit = {
    mark: () => ({ time: performance.now(), index: events.length, count }),
    read: start => {
      const inputs = events.slice(start.index)
      const first = inputs[0] ?? start
      const commit = inputs.findLast(e => e.type === 'pointerup') ?? inputs.at(-1) ?? first
      const from = samples.findIndex(x => x.time >= start.time)
      const frames = samples.slice(from)
      const gaps = frames.map((f, i) => f.time - (samples[from + i - 1]?.time ?? first.time))
      const renders = []
      let last = samples[from - 1]
      for (const f of frames) {
        if (!last || f.frame == null || last.frame == null) last = f
        else if (f.frame !== last.frame) {
          renders.push(f.time - last.time)
          last = f
        }
      }
      // rAF after a changed WebGL frame number is an upper bound on CPU submission,
      // not a display scan-out timestamp. Keep full 3D startup latency separate.
      const submitted = frames.find(f => f.time >= commit.time && f.frame !== commit.frame && f.frame != null)
      const after = frames.filter(f => f.time >= commit.time)
      const busy = after.findLastIndex(f => f.refining)
      // A plan can finish its own refinement while a new 3D audience is
      // still hidden. Keep the original timings, and additionally require a
      // visible post-input frame after the last observed background work.
      const settled = after.find((f, i) => i > busy && f.visible && f.frame !== commit.frame)
      const saving = after.findLastIndex(f => f.saving)
      const tasks = longTasks.filter(e => e.time + e.duration >= start.time)
      const presented = paints.filter(e => e.time >= start.time)
      const planResponses = inputs.flatMap(e => {
        if (!e.plan) return []
        const next = planDraws.find(time => time >= e.time)
        return next === undefined ? [] : [next - e.sent]
      })
      const chunks = frames.map(f => f.chunks).filter(x => x != null)
      // Include every stroke sample and every click/key in a burst. A fast
      // final mouseup must not hide a stalled first input or intermediate drag.
      const response = inputs.map(e => frames.find(f => f.time >= e.time).time - e.sent)
      const response3D = inputs.flatMap(e => {
        if (e.frame == null) return []
        const next = frames.find(f => f.time >= e.time && f.frame != null && f.frame !== e.frame)
        return next ? [next.time - e.sent] : []
      })
      return {
        firstFrame: ms(after[0].time - (commit.sent ?? commit.time)),
        first3D: submitted ? ms(submitted.time - (commit.sent ?? commit.time)) : null,
        settled3D: settled ? ms(settled.time - (commit.sent ?? commit.time)) : null,
        refined: busy >= 0 ? ms(after[busy + 1].time - (commit.sent ?? commit.time)) : null,
        saved: saving >= 0 ? ms(after[saving + 1].time - (commit.sent ?? commit.time)) : null,
        maxInputDelay: ms(Math.max(0, ...inputs.map(e => e.time - e.sent))),
        maxEventPaint: Math.max(0, ...presented.map(e => e.duration)),
        maxPlanDraw: ms(Math.max(0, ...planResponses)),
        maxResponse: ms(Math.max(0, ...response)), maxResponse3D: ms(Math.max(0, ...response3D)),
        maxFrame: ms(Math.max(...gaps)), max3DFrame: ms(Math.max(0, ...renders)),
        maxTask: ms(Math.max(0, ...tasks.map(e => e.duration))),
        newContexts: count - start.count, minGrassChunks: chunks.length ? Math.min(...chunks) : null,
        frames: gaps.map(ms),
      }
    },
  }
}

async function run(page, scenario, round, report) {
  const errors = []
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)) })
  const button = name => page.getByRole('button', { name, exact: true })
  const rail = name => page.getByRole('navigation', { name: '绘图工具' }).getByRole('button', { name, exact: true })
  const sculptTool = async () => {
    await rail('地形水域').click()
    await button('工具：雕塑').click()
  }
  const ready = () => page.waitForFunction(() => window.__sceneweave3dMetrics?.()?.drawCalls > 0 &&
    document.querySelector('.sw-viewport-3d[data-preparing="false"] .sw-three-host canvas'))
  const metrics = () => page.evaluate(() => window.__sceneweave3dMetrics?.())
  const plan = page.getByLabel('编辑战术地图', { exact: true })
  const canvas = page.locator('.sw-three-host canvas')
  const solid = page.getByLabel('3D 工具')
  const floors = scenario.startsWith('floors-')
  const map = ['bank', 'hover'].includes(scenario) ? 'river' : scenario.replace(/^(?:floors|walk)-/, '')
  const river = map === 'river'
  const campus = ['500', '2000', 'fill', 'extensions', 'upper', 'waters'].includes(map)
  if (campus || scenario === 'forest') {
    const doc = scenario === 'forest' ? forestDoc : buildCampus(['500', 'fill', 'waters'].includes(map) ? 500 : 2000)
    if (scenario === 'waters') {
      // Eight tributaries intersect the main channel at alternating banks.
      const channel = doc.terrainAreas.find(t => t.id === 'river')
      for (let i = 0; i < 8; i++) {
        const x = 6000 + i * 23500, y = i % 2 ? 43500 : 28000
        const d = i % 2 ? -1250 : 2000
        doc.terrainAreas.push({ ...channel, id: 'tributary-' + i, priority: i + 2, polygonMm: [
          { x, y }, { x: x + 3800, y }, { x: x + 4300 + d, y: y + 3600 }, { x: x + 3600 + d, y: y + 7500 },
          { x: x + 2300, y: y + 13500 }, { x: x - 800, y: y + 13500 }, { x: x + d, y: y + 8200 }, { x: x - 500 + d, y: y + 4100 },
        ] })
      }
    }
    if (scenario === 'extensions') {
      const motions = ['spin', 'float', 'sway', 'patrol', 'pulse']
      doc.extensions = {
        'atmosphere-plus': { propMotions: Object.fromEntries(motions.map((motion, i) => [doc.props[i].id, motion])), skyEffect: 'aurora' },
        'surface-materials': { grassStyle: 'meadow', slots: { wall: { color: '#9b7641' } } },
      }
    } else if (scenario === 'upper') {
      doc.floors[0].index = 1
      doc.floors.unshift({ ...doc.floors[0], id: 'under', name: 'Under', index: 0, elevationMm: -3200 })
    }
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('导入地图 / 工程').click()])
    await chooser.setFiles({ name: 'campus.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) })
    await page.locator('.sw-map-counts').filter({ hasText: '物件 ' + (scenario === 'upper' ? 0 : doc.props.length) }).waitFor()
    await button('适应画布').click()
  } else if (map === 'hub') {
    // The archived sample is still reachable by its public shortcut.
    const shortcut = new URL(page.url())
    shortcut.searchParams.set('scene', 'cyberpunk-hub')
    await page.goto(shortcut.href)
    await plan.waitFor()
  } else if (Object.hasOwn(showcases, map)) {
    const title = showcases[map]
    await button('经典').click()
    await page.locator('.sw-showcase-item').filter({ hasText: title }).locator('button').first().click()
  } else {
    await button('新建地图').click()
    const dialog = page.getByRole('dialog', { name: '新建地图' })
    await dialog.getByRole('button', { name: '空白地图' }).click()
    if (map === 'outdoor') await dialog.getByLabel('场景').selectOption('outdoor')
    await dialog.getByRole('button', { name: '创建地图' }).click()
  }
  await button('2D 平面').click()
  await plan.waitFor()
  await sculptTool()
  await page.waitForLoadState('networkidle')
  await page.evaluate(observe)
  const measure = async (name, action, check) => {
    const start = await page.evaluate(() => window.measureEdit.mark())
    await action()
    await page.evaluate(async () => {
      const end = performance.now() + 350
      let idle = 0
      do {
        await new Promise(requestAnimationFrame)
        if (performance.now() > end + 12_000) throw Error('Viewport never settled')
        // The autosave timer fires 600 ms after an edit. Otherwise a series
        // of short tests may keep postponing the write until the page closes.
        const saving = document.querySelector('.sw-workspace[data-saving]')
        idle = saving || window.__sceneweave3dMetrics?.().refining || document.querySelector('.sw-canvas2d[data-refining]') ? 0 : idle + 1
      } while (performance.now() < end || idle < 8)
    })
    const data = await page.evaluate(mark => window.measureEdit.read(mark), start)
    const transition = ['cold', '玩家', '主持人 GM', 'floor-new', 'floor-return', 'floor-hop'].includes(name)
    const worst = Math.max(data.maxFrame, data.max3DFrame, data.maxTask, data.maxInputDelay, data.maxResponse, data.maxEventPaint, data.maxPlanDraw,
      data.firstFrame, transition ? 0 : Math.max(data.first3D ?? 0, data.maxResponse3D))
    const alerts = await page.getByRole('alert').allTextContents()
    const state = check ? await metrics() : undefined
    const profileChange = name === '流畅模式' || name === '高画质'
    console.log([round, scenario, name, data.firstFrame, data.first3D ?? '-', data.refined ?? '-', data.saved ?? '-', worst, worst > budget ? 'OVER' : ''].join('\t'))
    report.results.push({ scenario, round, name, transition, worst, ...data,
      ...(profileChange && { effects: state?.effects }) })
    assert.deepEqual([...errors, ...alerts], [], name)
    const viewportActive = name !== 'hover' && !name.endsWith('to-plan') && !name.startsWith('plan-') && !name.startsWith('dialog-')
    if (viewportActive) assert.notEqual(data.first3D, null, name)
    if (check) await check(state, data)
  }
  const three = async () => { await button('3D 沙盘').click(); await ready() }
  const xy = async (target, rx, ry) => {
    const { x, y, width, height } = await target.boundingBox()
    return [x + width * rx, y + height * ry]
  }
  const key = k => () => page.keyboard.press(k)
  const undo = key('Control+z')
  const valid = async () => assert(await button('撤销').isEnabled(), 'Missing edit')
  const drag = async ([x, y], dx, dy, button = 'left') => {
    await page.mouse.move(x, y)
    await page.mouse.down({ button })
    await page.mouse.move(x + dx, y + dy, { steps: 16 })
    await page.mouse.up({ button })
  }
  if (scenario === 'hover') {
    await measure('hover', async () => {
      await button('3D 沙盘').hover()
      await page.locator('.sw-viewport-3d[data-preparing="false"]').waitFor({ state: 'attached' })
    }, async (m, data) => {
      assert.equal(data.newContexts, 1)
      assert.equal(m, undefined)
      assert(await plan.isVisible() && !await canvas.isVisible())
    })
    await measure('hover-enter', three, (_m, data) => assert.equal(data.newContexts, 0))
    return
  }
  await measure('cold', three)
  const initial = await metrics()
  report.renderer = await canvas.evaluate(element => {
    const gl = element.getContext('webgl2')
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    return gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER)
  })
  const original = await canvas.elementHandle()
  const props = n => m => assert.equal(m.propCount, initial.propCount + n)
  if (scenario.startsWith('walk-')) {
    await solid.selectOption('select')
    const walk = page.locator('.sw-viewport3d-extensions')
    const set = async (name, pressed = true) => {
      const control = walk.getByRole('button', { name, exact: true })
      await measure(name + (pressed ? '' : '-off'), () => control.click(), async m => {
        props(0)(m)
        assert.equal(await control.getAttribute('aria-pressed'), String(pressed))
      })
    }
    const center = await xy(canvas, 0.52, 0.5)
    const move = async key => {
      await page.evaluate(() => {
        // Installed after the walk controller. A focused button would
        // otherwise consume Space and silently skip the jump.
        window.walkInput = false
        window.addEventListener('keydown', e => { window.walkInput = e.defaultPrevented }, { once: true })
      })
      await page.keyboard.down(key)
      await page.evaluate(async () => {
        for (let i = 0; i < 45; i++) await new Promise(requestAnimationFrame)
      })
      await page.keyboard.up(key)
      assert(await page.evaluate(() => window.walkInput), 'Walk controller missed ' + key)
    }
    await set('1P 漫游')
    await measure('look-around', () => drag(center, 124, 39))
    await measure('walk-forward', () => move('w'))
    await set('3D 迷雾')
    await measure('walk-fog', () => move('ArrowRight'))
    await set('3P 漫游')
    await measure('follow-look', () => drag(center, -90, -30))
    await measure('walk-jump', () => move('Space'))
    await measure('follow-move', () => move('d'))
    await set('3D 迷雾', false)
    await set('自由')
    return
  }
  if (scenario === 'waters') assert.equal(initial.fluid.surfaces, 9)
  if (scenario === 'extensions') assert.equal(initial.unbatchedProps, 5)
  if (floors || scenario === 'upper') {
    if (floors) {
      const dialog = page.getByRole('dialog', { name: '扩大地图' })
      const expand = button('扩大地图')
      const before = await expand.innerText()
      await measure('dialog-expand', () => expand.click())
      await dialog.getByLabel('向右').fill('4')
      await dialog.getByLabel('向上').fill('2')
      await measure('expand', () => button('确认扩图').click(), props(0))
      assert.notEqual(await expand.innerText(), before)
      await measure('undo-expand', undo, props(0))
      assert.equal(await expand.innerText(), before)
      await measure('redo-expand', key('Control+y'), props(0))
      await measure('undo-expand-again', undo, props(0))
      const pt = await xy(canvas, 0.48, 0.64)
      await measure('sculpt', () => page.mouse.click(...pt), valid)
      await measure('undo-sculpt', undo, props(0))
      await measure('floor-new', async () => { await button('新增楼层').click(); await ready() }, m => assert.equal(m.propCount, 0))
    }
    const stack = () => button('叠层透视').click()
    const unstack = () => button('单层').click()
    const stacked = m => assert(m.stackedFloors > 0)
    const single = m => assert.equal(m.stackedFloors, undefined)
    await measure('stack', stack, stacked)
    const start = await xy(canvas, 0.3, 0.35)
    await measure('stack-orbit', () => drag(start, 70, -25), stacked)
    await measure('stack-off', unstack, single)
    await measure('stack-on', stack, stacked)
    if (floors) {
      const change = label => async () => {
        await button(label).click()
        await ready()
        assert.equal(await button(label).getAttribute('aria-pressed'), 'true')
      }
      const checkFirst = m => { props(0)(m); stacked(m) }
      await measure('floor-return', change('1F'), checkFirst)
      await measure('floor-hop', change('2F'), stacked)
      await measure('floor-return', change('1F'), checkFirst)
    } else await measure('stack-off', unstack, single)
    return
  }
  if (scenario === 'bank') {
    await measure('split', () => button('分屏').click())
    await rail('选择').click()
    const blueprint = async () => {
      await button('更多工具').click()
      await page.getByRole('menuitem', { name: '蓝图 JSON' }).click()
      const modal = page.getByRole('dialog', { name: '工程蓝图' })
      await modal.getByRole('tab', { name: /查看.*当前蓝图/ }).click()
      const doc = JSON.parse(await modal.getByLabel('格式化工程蓝图').innerText())
      await modal.getByRole('button', { name: '关闭', exact: true }).click()
      return doc
    }
    const doc = await blueprint()
    const bridge = doc.paths.find(p => p.kind === 'bridge'), rock = doc.props.find(p => p.category === 'boulder')
    const [a, b] = bridge.centerlineMm
    // The midpoint inserts a vertex. In the split viewport the bridge only
    // spans ~52 px. Grab the east half, clear of the willow on the west bank.
    const anchor = { x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 }
    const locate = async point => {
      const { x, y, width, height } = await plan.boundingBox()
      const bounds = doc.floors[0].boundsMm
      const scale = Math.min((width - 56) / bounds.width, (height - 56) / bounds.height)
      return [x + width / 2 + (point.x - bounds.x - bounds.width / 2) * scale,
        y + height / 2 + (point.y - bounds.y - bounds.height / 2) * scale]
    }
    for (const name of ['rock-3d', 'rock', 'bridge']) {
      const path = name === 'bridge'
      const read = async () => path ? (await blueprint()).paths.find(p => p.id === bridge.id).centerlineMm
        : (await blueprint()).props.find(p => p.id === rock.id).positionMm
      const before = path ? bridge.centerlineMm : rock.positionMm
      await button('适应画布').click()
      const point = path ? anchor : rock.positionMm
      await page.mouse.click(...await locate(point))
      if (path) await page.getByText('桥梁', { exact: true }).first().waitFor()
      const shift = name === 'rock-3d'
      const modifier = shift ? 'Shift' : 'Alt'
      await page.keyboard.down(modifier)
      await measure('move-' + name, async () => drag(shift ? await xy(canvas, 0.48, 0.72) : await locate(point), 16, 15))
      await page.keyboard.up(modifier)
      const moved = await read()
      assert.notDeepEqual(moved, before)
      if (path) {
        assert.equal(moved.length, before.length)
        assert(moved.every((p, i) => p.x - before[i].x === moved[0].x - a.x && p.y - before[i].y === moved[0].y - a.y))
      }
      await measure('undo-' + name, undo)
      assert.deepEqual(await read(), before)
    }
    return
  }
  if (scenario === 'fill') {
    await rail('分区填充').click()
    const dialog = page.getByRole('dialog', { name: '批量填充' })
    const place = dialog.getByRole('button', { name: /^放置 [1-9]\d* 件$/, disabled: false })
    for (const count of [96, 512, 2000]) {
      if (!(await button('批量填充').isVisible())) await rail('分区填充').click()
      await measure('dialog-open-' + count, async () => {
        await button('批量填充').click()
        await place.waitFor()
      })
      await measure('dialog-plan-' + count, async () => {
        await dialog.getByLabel('快速组合').selectOption('meadow')
        await dialog.getByLabel('数量上限').fill(String(count))
        await place.waitFor()
      })
      assert.equal(await place.innerText(), '放置 ' + count + ' 件')
      await measure('fill-' + count, () => place.click(), props(count))
      await measure('undo-fill-' + count, undo, props(0))
      await measure('redo-fill-' + count, key('Control+y'), props(count))
      await measure('undo-redo-fill-' + count, undo, props(0))
    }
    return
  }
  if (scenario === 'forest') {
    const [x, y] = await xy(canvas, 0.5, 0.52)
    const orbit = () => drag([x, y], 115, -8, 'middle')
    assert(initial.drawCalls > 0 && initial.drawCalls < 100 && initial.propCount === 10000)
    // At fit zoom the plan must redraw every tree and its shadow.
    await measure('to-plan', async () => { await button('2D 平面').click(); await plan.waitFor() })
    const center = await xy(plan, 0.46, 0.49)
    const reset = async () => assert(await button('撤销').isDisabled(), 'Forest history did not return to start')
    await measure('plan-raise', () => page.mouse.click(...center), valid)
    await measure('plan-undo', undo, reset)
    await measure('plan-stroke', () => drag(center, 94, 45), valid)
    await measure('plan-undo-stroke', undo, reset)
    await rail('物品棋子').click()
    await button('木架长桌').click()
    await measure('plan-place', () => page.mouse.click(...center), valid)
    await measure('plan-undo-place', undo, reset)
    await sculptTool()
    await measure('plan-pan-overview', async () => {
      await page.keyboard.down('Space')
      await drag(center, 31, 12)
      await page.keyboard.up('Space')
    })
    await measure('plan-fit', () => button('适应画布').click())
    await measure('warm', three, (m, data) => {
      props(0)(m)
      assert.equal(data.newContexts, 0)
      assert(m.drawCalls < 100)
    })
    await measure('orbit-far', orbit)
    await page.mouse.move(x, y)
    const near = m => assert(m.drawCalls > initial.drawCalls && m.geometries < 150)
    await measure('zoom-in', () => page.mouse.wheel(0, -5000), near)
    await measure('orbit-near', orbit, near)
    await measure('raise', () => page.mouse.click(x, y), valid)
    await measure('undo-raise', undo)
    await solid.selectOption('prop')
    await button('木架长桌').click()
    await page.getByLabel('3D 放置面').selectOption('ground')
    await measure('place', () => page.mouse.click(x, y), props(1))
    await measure('undo-place', undo, props(0))
    await measure('zoom-out', () => page.mouse.wheel(0, 5000), m => assert(m.drawCalls < 100))
    await measure('zoom-in-again', () => page.mouse.wheel(0, -5000), near)
    await measure('to-plan', async () => { await button('2D 平面').click(); await plan.waitFor() })
    await measure('plan-pan', async () => drag(await xy(plan, 0.38, 0.52), 150, 0, 'middle'))
    await measure('warm', three, props(0))
    for (const label of ['玩家', '主持人 GM']) {
      await measure(label, async () => { await button(label).click(); await ready() }, props(0))
    }
    return
  }
  await measure('to-plan', async () => { await button('2D 平面').click(); await plan.waitFor() })
  {
    const center = await xy(plan, 0.46, 0.49)
    const reset = async () => assert(await button('撤销').isDisabled(), 'Expected one undoable edit')
    await measure('plan-raise', () => page.mouse.click(...center), valid)
    await measure('plan-undo', undo, reset)
    await measure('plan-stroke', () => drag(center, 125, 32), valid)
    await measure('plan-stroke-undo', undo, reset)
  }
  await measure('warm', three, async (m, data) => {
    assert.equal(m.propCount, initial.propCount)
    assert.equal(data.newContexts, 0)
    assert(await original.evaluate(el => el === document.querySelector('.sw-three-host canvas')))
  })

  // Keep the entire stamp and sculpt burst on dry ground, off the bridge.
  const target = () => campus ? xy(canvas, 0.5, 0.59) : xy(canvas, river ? 0.20 : 0.47, river ? 0.87 : 0.50)
  {
    const [x, y] = await target()
    await page.mouse.move(x, y)
    await measure('raise', () => page.mouse.click(x, y), valid)
    await measure('undo-raise', undo)
    await measure('redo-raise', key('Control+y'), valid)
    await measure('drag-raise', async () => {
      await page.keyboard.down('Shift')
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 32, y + 14, { steps: 8 })
      await page.mouse.up()
      await page.keyboard.up('Shift')
    }, valid)
    await measure('undo-drag', undo)
    await measure('undo-raise-again', undo)
    await measure('rapid-raise', async () => {
      for (let i = 0; i < 6; i++) await page.mouse.click(x + i * 6, y + i)
    }, valid)
    await measure('undo-rapid-raise', async () => {
      for (let i = 0; i < 6; i++) await undo()
    }, async () => assert(await button('撤销').isDisabled(), 'Sculpt history did not return to start'))
  }
  // A roof can cover a usable floor after restoring the 3D viewport. Open it
  // before choosing the tool so both measured clicks still use its ground picker.
  if (campus && await button('剖切').getAttribute('aria-pressed') !== 'true') {
    await button('剖切').click()
    await ready()
  }
  for (const mode of ['room', 'terrain', 'water']) {
    await solid.selectOption(mode)
    // Both corners need a dry placement surface.
    const [left, top] = campus ? [0.46, 0.57] : river ? [0.19, 0.835] : [0.42, 0.46]
    const [x, y] = await xy(canvas, left, top)
    const next = await xy(canvas, left + (campus ? 0.055 : 0.16), top + (river ? 0.095 : 0.05))
    const before = await metrics()
    // Alt now gives the 3D gesture to the camera. Check the second-corner
    // prompt specifically, since the resting hint also mentions diagonals.
    await measure(mode + '-corner', () => page.mouse.click(x, y))
    assert.match(await page.locator('.sw-ws-hint').innerText(), /请点选对角/)
    await measure(mode, () => page.mouse.click(...next), async m => {
      await valid()
      if (mode === 'water') assert((m.fluid?.surfaces ?? 0) > (before.fluid?.surfaces ?? 0))
    })
    await measure('undo-' + mode, undo)
  }
  await solid.selectOption('prop')
  await button('木架长桌').click()
  await page.getByRole('checkbox', { name: '连续放置' }).check()
  await page.getByLabel('3D 放置面').selectOption('ground')
  const [x, y] = await target()
  await page.mouse.move(x, y)
  await measure('place', () => page.mouse.click(x, y), (m, data) => {
    props(1)(m)
    assert.equal(data.newContexts, 0)
  })
  await measure('turn-stamp', key('r'), async () => assert.match(await button('旋转印章').innerText(), /45°/))
  await measure('undo-place', undo, props(0))
  await measure('redo-place', key('Control+y'), props(1))
  const burst = 6
  await measure('rapid-place', async () => {
    for (let i = 1; i <= burst; i++) await page.mouse.click(x + i * 9, y + i)
  }, (m, data) => {
    props(burst + 1)(m)
    assert.equal(data.newContexts, 0)
  })
  await measure('rapid-undo', async () => {
    for (let i = 0; i < burst; i++) await undo()
  }, props(1))
  await button('暖光提灯').click()
  await measure('place-lamp', () => page.mouse.click(x + 20, y + 12), props(2))
  const properties = page.getByRole('complementary', { name: '对象属性', exact: true })
  const inspector = properties.getByRole('region', { name: '所选物件', exact: true })
  if (await inspector.isVisible()) await button('收起属性').click()
  await measure('inspect-prop', async () => {
    await button('属性').click()
    await inspector.waitFor()
    const thumbnail = inspector.locator('.sw-prop-inspector img')
    await thumbnail.waitFor()
    assert.equal(await inspector.getByRole('textbox', { name: '物件名称' }).inputValue(), '暖光提灯')
  }, (_m, data) => assert.equal(data.newContexts, 0))
  const rotation = inspector.getByRole('spinbutton', { name: /^旋转角度/ })
  const elevation = inspector.getByRole('spinbutton', { name: '离地高度', exact: true })
  const angle = await rotation.inputValue(), height = await elevation.inputValue()
  await measure('rotate', () => button('+15°').click(), async () => assert.notEqual(await rotation.inputValue(), angle))
  // The support toggle is beside the inspector. The drawing toolbar also
  // has a checkbox with this label, which affects future stamps only.
  const airborne = properties.getByRole('checkbox', { name: '允许悬空', exact: true })
  assert.equal(await airborne.isChecked(), false)
  await measure('allow-airborne', () => airborne.check(), async m => {
    props(2)(m)
    assert(await airborne.isChecked())
  })
  await measure('elevate', () => button('+0.1 米').click(), async () => assert.notEqual(await elevation.inputValue(), height))
  const position = () => Promise.all(['位置 X', '位置 Y'].map(name => inspector.getByRole('spinbutton', { name, exact: true }).inputValue()))
  const origin = await position()
  await measure('drag-prop', async () => {
    await page.keyboard.down('Shift')
    await page.mouse.move(x + 20, y + 12)
    await page.mouse.down()
    await page.mouse.move(x + 53, y + 4, { steps: 10 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
  }, async m => {
    props(2)(m)
    assert.notDeepEqual(await position(), origin, 'Drag did not move the selected prop')
  })
  await measure('undo-drag-prop', undo, async m => {
    props(2)(m)
    assert.deepEqual(await position(), origin)
    assert.notEqual(await elevation.inputValue(), height, 'Drag did not create a history entry')
  })
  await measure('duplicate', key('Control+d'), props(3))
  await measure('delete', key('Delete'), props(2))
  await measure('orbit', async () => {
    await page.mouse.move(x, y)
    await page.mouse.down({ button: 'middle' })
    await page.mouse.move(x + 90, y - 34, { steps: 18 })
    await page.mouse.up({ button: 'middle' })
  }, props(2))
  await measure('zoom', () => page.mouse.wheel(0, -90))
  await solid.selectOption('terrain-sculpt')
  await measure('split', () => button('分屏').click())
  {
    const center = await xy(plan, 0.46, 0.49)
    await measure('split-raise', () => page.mouse.click(...center), valid)
    await measure('split-undo', undo, props(2))
  }
  await measure('full', three)
  for (const label of ['玩家', '主持人 GM']) {
    await measure(label, async () => { await button(label).click(); await ready() })
  }
  // Some maps start cut away. Visit each roof state with a real transition.
  const cutaway = await button('剖切').getAttribute('aria-pressed') === 'true'
  for (const label of cutaway ? ['分层', '剖切', '带顶'] : ['剖切', '分层', '带顶']) {
    await measure(label, () => button(label).click(), async () => assert.equal(await button(label).getAttribute('aria-pressed'), 'true'))
  }
  await solid.selectOption('terrain-sculpt')
  if (!await button('无限远景山丘').isVisible()) await page.getByText('3D 舞台边缘', {exact: true}).click()
  const originalStage = await button('无限远景山丘').getAttribute('aria-pressed') === 'true'
  for (const label of originalStage ? ['沙盘底座', '无限远景山丘'] : ['无限远景山丘', '沙盘底座']) {
    await measure(label, () => button(label).click(), async () => assert.equal(await button(label).getAttribute('aria-pressed'), 'true'))
  }
  await button('更多工具').click()
  await page.getByRole('menuitem', { name: '场景', exact: true }).click()
  for (const label of ['深夜', '正午', '晴朗', '细雨', '飘雪', '薄雾', '晴朗']) {
    if (await button(label).getAttribute('aria-pressed') !== 'true') await measure(label, () => button(label).click())
  }
  await button('空气').click()
  const fog = page.getByRole('slider', { name: '贴地雾', exact: true })
  for (const value of ['80', '0']) {
    await measure('mist-' + value, () => fog.fill(value), async () => assert.equal(await fog.inputValue(), value))
  }
  for (const label of ['流畅模式', '高画质', '纯 3D PBR', '2D 血脉融合']) {
    await measure(label, async () => { await button(label).click(); await ready() }, async m => {
      props(2)(m)
      assert.equal(await button(label).getAttribute('aria-pressed'), 'true')
      if (label === '流畅模式' || label === '高画质') {
        const preset = label === '流畅模式' ? 'balanced' : 'high'
        assert.equal(m.quality, preset)
        assert.equal(m.effects.preset, preset)
      }
    })
  }
  await measure('mixed-to-plan', async () => { await button('2D 平面').click(); await plan.waitFor() })
  await measure('plan-rain', () => button('细雨').click())
  await sculptTool()
  const xyPlan = await xy(plan, 0.44, 0.48)
  await measure('plan-sculpt', () => page.mouse.click(...xyPlan), valid)
  await rail('物品棋子').click()
  await button('木架长桌').click()
  await measure('plan-place', () => page.mouse.click(...xyPlan), valid)
  await measure('warm-combined', three, async (m, data) => {
    props(3)(m)
    assert.equal(data.newContexts, 0)
    assert(await original.evaluate(el => el === document.querySelector('.sw-three-host canvas')))
  })
  await measure('undo-combined', async () => {
    for (let i = 0; i < 3; i++) await undo()
  }, props(2))
}

await access(new URL(outDir + '/index.html', root))
const forestDoc = scenarios.includes('forest') ? await buildForest() : null
const host = '127.0.0.1', base = '/sceneweave/'
const server = await preview({ root: fileURLToPath(root), base, build: { outDir }, preview: { host, port: 0, strictPort: true } })
const report = { budget, rounds, scenarios, viewport, platform: platform(), cpu: cpus()[0]?.model, results: [] }
let browser
try {
  const url = `http://${host}:${server.httpServer.address().port}${base}`
  const args = gpu === 'auto' ? [] : ['--use-gl=angle', `--use-angle=${gpu}`, '--ignore-gpu-blocklist']
  browser = await chromium.launch({ channel, args })
  report.channel = channel ?? 'chromium'
  report.browser = browser.version()
  console.log('round\tscene\taction\tfirst\tfirst3D\trefined\tsaved\tworst (ms)')
  for (let round = 1; round <= rounds; round++) for (const scenario of scenarios) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1 })
    try {
      // Coordinate-based edits need the inspector and the 3D tool selector
      // docked, just like the map editor's interactive regression tests.
      await page.addInitScript(() => localStorage.setItem('sceneweave.v2.workspace-layout', 'professional'))
      await page.goto(url)
      await run(page, scenario, round, report)
    } catch (error) {
      await mkdir(output, { recursive: true })
      await page.screenshot({ path: fileURLToPath(new URL(`edit-latency-${scenario}-${round}.png`, output)) })
      throw error
    } finally { await page.close() }
  }
  const failed = report.results.filter(row => row.worst > budget)
  console.log(`${failed.length} of ${report.results.length} interactions exceeded ${budget} ms.`)
  if (failed.length) process.exitCode = 1
} finally {
  await browser?.close()
  await server.close()
  await mkdir(output, { recursive: true })
  await writeFile(new URL('edit-latency.json', output), JSON.stringify(report, null, 2) + '\n')
}
