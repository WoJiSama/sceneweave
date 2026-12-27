import { afterEach, expect, it, vi } from 'vitest'
import { createBlankWorld, createNaturalSurface, filterSceneForAudience, freezeSnapshot, resolvePlanViewSlice, WorldStore, type WorldViewV2 } from '@sceneweave/core'
import { bindGeologyToView, cloudSize, geologyForView, prepareSpatialScene } from '@sceneweave/terrain'
import { PlanGround2D, planSamples, preparePlanWorker, prewarmPlanClouds, prewarmPlanGround, prewarmPlanSamples,
  type PlanGroundInput, type PlanGroundResult, type PlanSectionInput, type PlanSectionResult } from './plan-ground.js'
import { openingSamples, type SampleBatch, type SampleRequest } from './natural-tiles.js'
import { drawNaturalGround2D, PlanSurfaceCache2D } from './natural-paint.js'
import { postPlanTask, readPlanTask, type PlanPacket } from './plan-transfer.js'

const jobs: TestWorker[] = []
class TestWorker {
  onmessage!: (event: { data: PlanGroundResult }) => void
  onmessageerror!: () => void
  input!: PlanGroundInput
  terminate = vi.fn()
  postMessage(input: PlanGroundInput) { this.input = input; jobs.push(this) }
}

function setup(size = 2) {
  vi.stubGlobal('Worker', TestWorker)
  const doc = createBlankWorld()
  doc.environment.globalWaterLevelMm = 0
  doc.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols: size, rows: size, rleMm: [size * size, 1000] }
  doc.assets.secret = { id: 'secret', mimeType: 'image/png' }
  return { ground: new PlanGround2D(), host: {} as Document, redraw: vi.fn(),
    gm: prepareSpatialScene(filterSceneForAudience(doc, 'gm')),
    player: prepareSpatialScene(filterSceneForAudience(doc, 'player')) }
}

afterEach(() => { jobs.length = 0; vi.unstubAllGlobals(); vi.useRealTimers() })

it('round-trips large heightfield runs on sample and multi-floor section jobs without changing the source', () => {
  const { gm } = setup(64)
  const original = { ...gm.floors[0], assets: {}, notes: [], lights: [] }
  function floor(id: string, elevation: number) {
    const rleMm = Array.from({ length: 8192 }, (_, i) => i % 2 ? (i % 4 === 1 ? elevation : -elevation) : 1)
    return freezeSnapshot({ ...original, floor: { ...original.floor, id, heightfield: { ...original.floor.heightfield!, rleMm } } })
  }
  const view = floor('a', 50000)
  const send = (task: PlanGroundInput | SampleRequest, buffers: number) => {
    const postMessage = vi.fn((packet: PlanPacket, transfer: ArrayBuffer[] = []) => {
      expect(transfer).toHaveLength(buffers)
      const received = structuredClone(packet, { transfer })
      expect(transfer.every(data => !data.byteLength)).toBe(true)
      expect(readPlanTask(received)).toEqual(task)
    })
    postPlanTask({ postMessage } as unknown as Worker, task)
    expect(postMessage).toHaveBeenCalledOnce()
  }
  send({ view, step: 256 }, 1)
  send({ scene: { ...gm, floors: [view, floor('b', 120), original] }, floorId: 'a', clouds: false }, 2)
  expect(view.floor.heightfield!.rleMm.slice(0, 4)).toEqual([1, 50000, 1, -50000])
  for (const bad of [0.5, -0, 2 ** 32, NaN]) send({ view: floor('bad', bad), step: 256 }, 0)
})

function naturalPlan() {
  const doc = createBlankWorld({ widthMm: 32000, heightMm: 24000 })
  doc.floors[0].nature = createNaturalSurface()
  doc.floors[0].nature.strokes.push({ kind: 'biome', biome: 'snow', radiusMm: 1200, strength: 1, pointsMm: [{ x: 4900, y: 4050 }] })
  doc.assets.secret = { id: 'secret', mimeType: 'image/png' }
  const scene = freezeSnapshot(filterSceneForAudience(doc, 'gm'))
  const host = {
    defaultView: { innerWidth: 1000, innerHeight: 800, navigator: { hardwareConcurrency: 8 } },
    createElement() {
      const tile = { pixels: new Uint8ClampedArray(0), getContext: () => ({
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: (image: { data: Uint8ClampedArray<ArrayBuffer> }) => { tile.pixels = image.data },
      }) }
      return tile
    },
  } as unknown as Document
  const requests: SampleWorker[] = []
  class SampleWorker {
    onmessage!: (event: { data: SampleBatch | null }) => void
    onmessageerror!: () => void
    input!: SampleRequest
    terminate = vi.fn()
    postMessage(input: SampleRequest) { this.input = structuredClone(input); requests.push(this) }
  }
  vi.stubGlobal('Worker', SampleWorker)
  return { requests, host, view: scene.floors[0], player: freezeSnapshot(filterSceneForAudience(doc, 'player').floors[0]) }
}

it.each(['complete', 'partial', 'failed'])('uses identical tiles and blades when opening samples are %s', mode => {
  const { host, requests, view } = naturalPlan()
  prewarmPlanSamples(host, view)
  prewarmPlanSamples(host, view)
  expect(requests).toHaveLength(1)
  const job = requests[0]
  expect(job.input.view).toMatchObject({ assets: {}, notes: [] })
  const batches = openingSamples(job.input)
  for (const batch of batches) {
    const transfer = [...batch.values()].flatMap(({ samples }) => Object.values(samples).map(value => value.buffer))
    job.onmessage({ data: structuredClone(batch, { transfer }) })
    if (mode !== 'complete') break
  }
  if (mode === 'complete') job.onmessage({ data: null })
  else if (mode === 'failed') job.onmessageerror()

  function draw(cache: PlanSurfaceCache2D, wheel = false) {
    const images: Uint8ClampedArray[] = []
    const queue: Generator<void>[] = []
    const ctx = { canvas: { ownerDocument: host }, drawImage: (tile: { pixels: Uint8ClampedArray }) => images.push(tile.pixels),
      save() {}, restore() {} } as unknown as CanvasRenderingContext2D
    const steps = drawNaturalGround2D(ctx, view, view.boundsMm, 32, false, wheel, steps => queue.push(steps), cache)
    let result = steps.next()
    while (!result.done) result = steps.next()
    for (const work of queue) while (!work.next().done) { /* finish deferred tiles */ }
    return { images, tufts: result.value }
  }
  const warmed = new PlanSurfaceCache2D()
  const first = draw(warmed)
  expect(job.terminate).toHaveBeenCalledOnce()
  expect(warmed.ground?.field === undefined).toBe(mode === 'complete')
  const cold = new PlanSurfaceCache2D()
  const preview = draw(cold)
  const ready = draw(warmed)
  expect(ready).toEqual(draw(cold))
  expect(first).toEqual(mode === 'complete' ? ready : preview)
  if (mode === 'complete') expect(first.images.every((pixels, i) => pixels === ready.images[i])).toBe(true)
  expect(draw(warmed, true).images.every((pixels, i) => pixels === ready.images[i])).toBe(true)
})

it('drops precomputed samples on zoom, edits, audience changes, startup errors and timeouts', () => {
  vi.useFakeTimers()
  const { host, requests, view, player } = naturalPlan()
  prewarmPlanSamples(host, { ...view })
  expect(requests).toHaveLength(0)
  const changes: [WorldViewV2, number][] = [[player, 128], [{ ...view, props: [] }, 128], [view, 256]]
  for (const [next, step] of changes) {
    prewarmPlanSamples(host, view)
    const worker = requests.at(-1)!
    expect(planSamples(host, next, step)).toBeUndefined()
    expect(worker.terminate).toHaveBeenCalledOnce()
    worker.onmessage({ data: new Map() })
    expect(planSamples(host, view, 128)).toBeUndefined()
  }
  prewarmPlanSamples(host, view)
  vi.advanceTimersByTime(5000)
  expect(requests.at(-1)!.terminate).toHaveBeenCalledOnce()
  expect(planSamples(host, view, 128)).toBeUndefined()
  vi.stubGlobal('Worker', class { constructor() { throw new Error('unavailable') } })
  expect(() => prewarmPlanSamples(host, view)).not.toThrow()
  expect(vi.getTimerCount()).toBe(0)
})

it('rejects wrong-resolution, duplicate and malformed samples before drawing', () => {
  const { host, requests, view } = naturalPlan()
  for (const issue of ['resolution', 'duplicate', 'size', 'buffer']) {
    prewarmPlanSamples(host, view)
    const worker = requests.at(-1)!
    const batch = openingSamples(worker.input).next().value!
    const [key, tile] = [...batch][0]
    if (issue === 'duplicate') worker.onmessage({ data: batch })
    if (issue === 'size') tile.samples.coverage = new Float64Array(1)
    if (issue === 'buffer') tile.samples.colors = new Uint32Array(65536).subarray(0, tile.samples.colors.length)
    worker.onmessage({ data: new Map([[issue === 'resolution' ? '32/0/0' : key, tile]]) })
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(planSamples(host, view, worker.input.step)).toBeUndefined()
  }
})

it('isolates late samples through heightfield edits, undo, redo and another project with the same IDs', () => {
  const { host, requests } = naturalPlan()
  const doc = createBlankWorld({ widthMm: 32000, heightMm: 24000 })
  const floor = doc.floors[0]
  const field = { originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols: 3, rows: 2, rleMm: [2, -1500, 4, 500] }
  floor.nature = createNaturalSurface()
  floor.heightfield = field
  floor.terrainLandforms = [{ id: 'hill', kind: 'hill', centerMm: field.originMm, radiusMm: 800, heightMm: 500,
    hardness: 0, falloff: 'smooth', contribution: { ...field, rleMm: [2, 0, 4, 500] } }]
  const store = new WorldStore(doc)
  const project = (source: WorldStore) => freezeSnapshot(filterSceneForAudience(source.getSnapshot(), 'gm').floors[0])
  const first = project(store)
  prewarmPlanSamples(host, first)
  expect(requests[0].input.view.floor.terrainLandforms).toBeUndefined()
  expect(store.getSnapshot().floors[0].terrainLandforms).toHaveLength(1)
  const late = openingSamples(requests[0].input).next().value!
  expect(store.setFloorHeightfield(floor.id, { ...field, cols: 2, rows: 3, cellSizeMm: 500 })).toBe(true)
  const edited = project(store)
  expect(store.undo()).toBe(true)
  expect(store.getSnapshot().floors[0].heightfield).toEqual(first.floor.heightfield)
  expect(store.redo()).toBe(true)
  expect(store.getSnapshot().floors[0].heightfield).toEqual(edited.floor.heightfield)
  const other = project(new WorldStore(doc))
  for (const next of [edited, first, edited, other]) {
    const stale = requests.at(-1)!
    prewarmPlanSamples(host, next)
    expect(stale.terminate).toHaveBeenCalledOnce()
    stale.onmessage({ data: late })
    const current = requests.at(-1)!
    expect(current.input.view.floor.heightfield).toEqual(next.floor.heightfield)
    expect(planSamples(host, next, current.input.step)?.tiles.size).toBe(0)
  }
  prewarmPlanSamples(host, other, 500)
  expect(requests.at(-1)!.terminate).toHaveBeenCalledOnce()
})

it('uses one empty worker per explicit open, adopting it only after filtering or releasing it if unused', () => {
  vi.useFakeTimers()
  const { host, view } = naturalPlan()
  const workers: TestWorker[] = []
  vi.stubGlobal('Worker', class extends TestWorker {
    constructor() { super(); workers.push(this) }
  })
  preparePlanWorker(host)
  preparePlanWorker(host)
  expect(workers).toHaveLength(1)
  expect(jobs).toHaveLength(0)
  vi.advanceTimersByTime(3000)
  expect(workers[0].terminate).toHaveBeenCalledOnce()
  preparePlanWorker(host)
  prewarmPlanSamples(host, view)
  expect(workers).toHaveLength(2)
  expect(jobs[0]).toBe(workers[1])
  vi.advanceTimersByTime(3000)
  expect(workers[1].terminate).not.toHaveBeenCalled()
  planSamples(host, view, 128)!.release()
  expect(workers[1].terminate).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it.each([true, false])('claims a prewarmed section exactly once (already completed: %s)', ready => {
  const { ground, host, redraw, gm } = setup()
  const view = gm.floors[0]
  const result: PlanGroundResult = { walls: [], ocean: [[[[1, 2], [2, 3], [3, 2], [1, 2]]]] }
  prewarmPlanGround(host, gm, view.floor.id)
  if (ready) jobs[0].onmessage({ data: result })
  prewarmPlanGround(host, gm, view.floor.id)
  ground.prepare(view, gm, host, redraw)
  expect(jobs).toHaveLength(1)
  expect(jobs[0].input.scene!.floors[0]).toMatchObject({ assets: {}, notes: [] })
  if (!ready) {
    expect(ground.forView(view)).toBeNull()
    jobs[0].onmessage({ data: result })
  }
  expect(jobs[0].terminate).toHaveBeenCalledOnce()
  expect(ground.forView(view)).toEqual(result)
  expect(redraw).toHaveBeenCalledTimes(ready ? 0 : 1)
})

it.each(['complete', 'pending', 'changed'])('only adopts an early section after checking the final supported geology (%s)', mode => {
  const { ground, host, redraw, gm } = setup()
  const view = gm.floors[0]
  const deck = { ...view, floor: { ...view.floor, id: 'deck', surfaceHostFloorId: view.floor.id, terrainDomain: 'none' as const } }
  const raw = freezeSnapshot({ ...gm, floors: [view, deck] })
  const result: PlanGroundResult = { walls: [], ocean: [] }
  prewarmPlanGround(host, raw, view.floor.id, true)
  expect(jobs).toHaveLength(1)
  if (mode === 'complete') jobs[0].onmessage({ data: result })
  const ready = prepareSpatialScene(raw)
  if (mode === 'changed') bindGeologyToView(view, { ...geologyForView(view) })
  prewarmPlanGround(host, ready, view.floor.id)
  ground.prepare(view, ready, host, redraw)
  expect(jobs).toHaveLength(mode === 'changed' ? 2 : 1)
  if (mode === 'changed') {
    expect(jobs[0].terminate).toHaveBeenCalledOnce()
    jobs[0].onmessage({ data: result })
    expect(ground.forView(view)).toBeNull()
  }
  if (mode !== 'complete') jobs.at(-1)!.onmessage({ data: result })
  expect(ground.forView(view)).toEqual(result)
  expect(jobs.at(-1)!.terminate).toHaveBeenCalledOnce()
  ground.cancel()
})

it('expires abandoned sections and discards late replies after an audience change', () => {
  vi.useFakeTimers()
  const { ground, host, redraw, gm, player } = setup()
  const view = gm.floors[0]
  prewarmPlanGround(host, gm, view.floor.id)
  vi.advanceTimersByTime(30_000)
  expect(jobs[0].terminate).toHaveBeenCalledOnce()
  prewarmPlanGround(host, gm, view.floor.id)
  ground.prepare(player.floors[0], player, host, redraw)
  expect(jobs[1].terminate).toHaveBeenCalledOnce()
  jobs[1].onmessage({ data: { walls: [], ocean: [] } })
  expect(ground.forView(player.floors[0])).toBeNull()
  ground.prepare(view, gm, host, redraw)
  expect(jobs).toHaveLength(4)
  expect(redraw).not.toHaveBeenCalled()
  ground.cancel()
})

it('does not publish stale terrain to another audience and excludes asset and note payloads', () => {
  const { ground, host, redraw, gm, player } = setup()
  const view = player.floors[0]
  ground.prepare(gm.floors[0], gm, host, redraw)
  expect(jobs[0].input.scene!.floors[0]).toMatchObject({ assets: {}, notes: [] })
  ground.prepare(view, player, host, redraw)
  expect(jobs[0].terminate).toHaveBeenCalledOnce()
  jobs[0].onmessage({ data: { walls: [], ocean: [] } })
  expect(redraw).not.toHaveBeenCalled()
  expect(ground.forView(view)).toBeNull()
  expect(ground.forView(gm.floors[0])).toBeUndefined()
  jobs[1].onmessage({ data: { walls: [], ocean: [] } })
  expect(redraw).toHaveBeenCalledOnce()
  const updated = bindGeologyToView({ ...view, props: [] }, geologyForView(view))
  ground.prepare(updated, { ...player, floors: [updated] }, host, redraw)
  expect(ground.forView(updated)).toEqual({ walls: [], ocean: [] })
  expect(jobs).toHaveLength(2)
  ground.prepare(view, gm, host, redraw)
  expect(ground.forView(view)).toBeUndefined()
  expect(jobs).toHaveLength(2)
})

it('reuses a completed section on remount, never across changes to water level or audience', () => {
  const { ground, host, redraw, gm, player } = setup()
  const view = gm.floors[0]
  const result: PlanGroundResult = { walls: [], ocean: [[[[1, 2], [2, 3], [3, 2], [1, 2]]]] }
  ground.prepare(view, gm, host, redraw)
  jobs[0].onmessage({ data: result })
  ground.cancel()
  const next = new PlanGround2D()
  next.prepare(view, gm, host, redraw)
  expect(next.forView(view)).toEqual(result)
  expect(next.pending).toBe(false)
  const changed = bindGeologyToView({ ...view, environment: { ...view.environment, globalWaterLevelMm: 20 } }, geologyForView(view))
  next.prepare(changed, { ...gm, floors: [changed] }, host, redraw)
  expect(next.forView(changed)).toBeNull()
  next.prepare(player.floors[0], player, host, redraw)
  expect(next.forView(player.floors[0])).toBeNull()
  expect(jobs).toHaveLength(3)
  next.cancel()
})

it('checks the project and audience even when a geology instance is rebound', () => {
  const { ground, host, redraw, gm, player } = setup()
  const view = gm.floors[0]
  const shared = { ...geologyForView(view) }
  bindGeologyToView(view, shared)
  ground.prepare(view, gm, host, redraw)
  jobs[0].onmessage({ data: { walls: [], ocean: [] } })
  ground.cancel()

  const other = { ...view, sourceId: 'other' }
  shared.sourceId = other.sourceId
  bindGeologyToView(other, shared)
  ground.prepare(other, { ...gm, sourceId: other.sourceId, floors: [other] }, host, redraw)
  expect(ground.forView(other)).toBeNull()
  ground.cancel()
  shared.sourceId = view.sourceId
  shared.audience = 'player'
  bindGeologyToView(player.floors[0], shared)
  ground.prepare(player.floors[0], player, host, redraw)
  expect(ground.forView(player.floors[0])).toBeNull()
  expect(jobs).toHaveLength(3)
  ground.cancel()
})

it('does not share a section between same-ID snapshots with reshaped heightfields, even at equal water levels', () => {
  const { ground, host, redraw } = setup()
  const doc = createBlankWorld()
  doc.environment.globalWaterLevelMm = 0
  const field = { originMm: { x: 0, y: 0 }, cellSizeMm: 500, cols: 3, rows: 2, rleMm: [2, 100, 2, -250, 2, 0] }
  doc.floors[0].heightfield = field
  const store = new WorldStore(doc)
  const project = (source: WorldStore) => prepareSpatialScene(freezeSnapshot(filterSceneForAudience(source.getSnapshot(), 'gm')))
  const before = project(store)
  const view = before.floors[0]
  ground.prepare(view, before, host, redraw)
  expect(store.setFloorHeightfield(view.floor.id, { ...field, cols: 2, rows: 3 })).toBe(true)
  const changed = project(store)
  ground.prepare(changed.floors[0], changed, host, redraw)
  expect(jobs[0].terminate).toHaveBeenCalledOnce()
  jobs[0].onmessage({ data: { walls: [], ocean: [] } })
  expect(ground.forView(changed.floors[0])).toBeNull()
  jobs[1].onmessage({ data: { walls: [], ocean: [] } })
  expect(store.undo()).toBe(true)
  ground.prepare(view, before, host, redraw)
  expect(ground.forView(view)).toBeNull()
  expect(store.redo()).toBe(true)
  ground.prepare(changed.floors[0], changed, host, redraw)
  expect(ground.forView(changed.floors[0])).toEqual({ walls: [], ocean: [] })
  expect(jobs[2].terminate).toHaveBeenCalledOnce()
  const other = project(new WorldStore(doc))
  ground.prepare(other.floors[0], other, host, redraw)
  expect(ground.forView(other.floors[0])).toBeNull()
  expect(jobs).toHaveLength(4)
  ground.cancel()
})

it('discards a section after the same plan is rebound to a revised geology or water level', () => {
  const { ground, host, redraw, gm } = setup()
  const view = gm.floors[0]
  ground.prepare(view, gm, host, redraw)
  jobs[0].onmessage({ data: { walls: [], ocean: [] } })
  bindGeologyToView(view, { ...geologyForView(view) })
  expect(ground.forView(view)).toBeUndefined()
  ground.prepare(view, gm, host, redraw)
  expect(ground.forView(view)).toBeNull()
  view.environment = { ...view.environment, globalWaterLevelMm: 300 }
  ground.prepare(view, gm, host, redraw)
  expect(jobs[1].terminate).toHaveBeenCalledOnce()
  jobs[1].onmessage({ data: { walls: [], ocean: [] } })
  expect(ground.forView(view)).toBeNull()
  expect(jobs).toHaveLength(3)
  ground.cancel()
})

it('requests cloud density without cloning terrain and keeps pending work on prop changes', () => {
  const { ground, host, redraw, gm } = setup()
  const view = gm.floors[0]
  view.environment = { ...view.environment, globalWaterLevelMm: undefined,
    visuals3D: { light: { sun: 80 }, air: { clouds: 45 } } }
  ground.prepare(view, gm, host, redraw)
  expect(jobs[0].input).toEqual({ floorId: view.floor.id, clouds: true })
  const moved = { ...view, props: [] }
  ground.prepare(moved, { ...gm, floors: [moved] }, host, redraw)
  expect(jobs).toHaveLength(1)
  expect(ground.forView(moved)).toBeNull()
  ground.cancel()
})

it('avoids worker startup only when all continuous ground is strictly underwater', () => {
  const { ground, host, redraw, gm } = setup()
  const view = gm.floors[0]
  view.environment = { ...view.environment, globalWaterLevelMm: 1001 }
  ground.prepare(view, gm, host, redraw)
  expect(ground.pending).toBe(false)
  expect(jobs).toHaveLength(0)
  expect(geologyForView(view).solidSlice(view.floor.id, 1001, 'surface')).toEqual([])

  view.environment = { ...view.environment, globalWaterLevelMm: 1000 }
  ground.prepare(view, gm, host, redraw)
  expect(jobs[0].input.scene).toBeDefined()
  view.environment = { ...view.environment, globalWaterLevelMm: 1001 }
  view.terrainAreas = [{ ...view.terrainAreas[0], elevationMm: 1002 }]
  ground.prepare(view, gm, host, redraw)
  expect(jobs[1].input.scene).toBeDefined()
  ground.cancel()
})

function withClouds(host: Document, view: WorldViewV2) {
  Object.assign(host, { createElement: () => ({
    width: 0, height: 0, getContext: () => ({
      createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: vi.fn(),
    }),
  }) })
  view.environment = { ...view.environment, visuals3D: { light: { sun: 80 }, air: { clouds: 45 } } }
}

it('prepares the shared cloud tile once without posting a scene or repainting a completed plan', () => {
  const { ground, host, redraw, gm } = setup()
  const view = gm.floors[0]
  withClouds(host, view)
  view.environment = { ...view.environment, globalWaterLevelMm: undefined }
  prewarmPlanClouds(host, view.environment)
  prewarmPlanClouds(host, view.environment)
  expect(jobs.map(job => job.input)).toEqual([{ floorId: '', clouds: true }])
  jobs[0].onmessage({ data: { walls: [], ocean: [], clouds: new Uint8Array(cloudSize ** 2) } })
  prewarmPlanClouds(host, view.environment)
  ground.prepare(view, gm, host, redraw)
  expect(jobs).toHaveLength(1)
  expect(jobs[0].terminate).toHaveBeenCalledOnce()
  expect(ground.pending).toBe(false)
  expect(redraw).not.toHaveBeenCalled()
})

it('adopts a pending sky alongside an audience-specific section and ignores expired replies', () => {
  vi.useFakeTimers()
  const { ground, host, redraw, gm } = setup()
  const view = gm.floors[0]
  withClouds(host, view)
  prewarmPlanClouds(host, view.environment)
  vi.advanceTimersByTime(30_000)
  expect(jobs[0].terminate).toHaveBeenCalledOnce()
  prewarmPlanClouds(host, view.environment)
  jobs[0].onmessage({ data: { walls: [], ocean: [], clouds: new Uint8Array(cloudSize ** 2) } })
  ground.prepare(view, gm, host, redraw)
  expect(jobs).toHaveLength(3)
  expect(jobs[2].input).toMatchObject({ floorId: view.floor.id, clouds: false })
  jobs[2].onmessage({ data: { walls: [], ocean: [] } })
  expect(redraw).not.toHaveBeenCalled()
  jobs[1].onmessage({ data: { walls: [], ocean: [], clouds: new Uint8Array(cloudSize ** 2) } })
  expect(redraw).toHaveBeenCalledOnce()
  expect(ground.forView(view)).toEqual({ walls: [], ocean: [] })
  expect(jobs.every(job => job.terminate.mock.calls.length === 1)).toBe(true)
})

it('does not restart a completed cloud job for the same filtered scope', () => {
  const { ground, host, redraw, gm } = setup()
  const view = gm.floors[0]
  withClouds(host, view)
  view.environment = { ...view.environment, globalWaterLevelMm: undefined }
  ground.prepare(view, gm, host, redraw)
  jobs[0].onmessage({ data: { walls: [], ocean: [], clouds: new Uint8Array(cloudSize ** 2) } })
  ground.prepare(view, gm, host, redraw)
  expect(jobs).toHaveLength(1)
  expect(ground.forView(view)).toBeUndefined()
  ground.cancel()
})

it.each([0, 1])('publishes one plan when cloud and section jobs finish in either order (%i first)', first => {
  vi.stubGlobal('navigator', { hardwareConcurrency: 8 })
  const { ground, host, redraw, gm } = setup(64)
  const view = gm.floors[0]
  withClouds(host, view)
  ground.prepare(view, gm, host, redraw)
  expect(jobs).toHaveLength(2)
  expect(jobs[0].input.scene).toBeDefined()
  expect(jobs[0].input.clouds).toBe(false)
  expect(jobs[1].input).toEqual({ floorId: view.floor.id, clouds: true })
  const geometry: PlanGroundResult = { walls: [], ocean: [[[[1, 1], [1, 3], [3, 3], [1, 1]]]] }
  const replies = [geometry, { walls: [], ocean: [], clouds: new Uint8Array(cloudSize ** 2) }]
  jobs[first].onmessage({ data: replies[first] })
  expect(ground.forView(view)).toBeNull()
  expect(redraw).not.toHaveBeenCalled()
  jobs[1 - first].onmessage({ data: replies[1 - first] })
  expect(ground.forView(view)).toEqual(geometry)
  expect(redraw).toHaveBeenCalledOnce()
  ground.prepare(view, gm, host, redraw)
  expect(jobs).toHaveLength(2)
  expect(jobs.every(job => job.terminate.mock.calls.length === 1)).toBe(true)
})

it('cancels both jobs on an audience change and ignores late replies from either', () => {
  vi.stubGlobal('navigator', { hardwareConcurrency: 8 })
  const { ground, host, redraw, gm, player } = setup(64)
  withClouds(host, gm.floors[0])
  ground.prepare(gm.floors[0], gm, host, redraw)
  ground.prepare(player.floors[0], player, host, redraw)
  expect(jobs).toHaveLength(3)
  for (const job of jobs.slice(0, 2)) {
    expect(job.terminate).toHaveBeenCalledOnce()
    job.onmessage({ data: { walls: [], ocean: [], clouds: new Uint8Array(cloudSize ** 2) } })
  }
  expect(redraw).not.toHaveBeenCalled()
  expect(ground.forView(player.floors[0])).toBeNull()
  ground.cancel()
})

it('keeps the scene on one thread with few cores and preserves its section if the cloud response is malformed', () => {
  vi.stubGlobal('navigator', { hardwareConcurrency: 4 })
  const { ground, host, redraw, gm } = setup(64)
  const view = gm.floors[0]
  withClouds(host, view)
  ground.prepare(view, gm, host, redraw)
  expect(jobs).toHaveLength(1)
  expect(jobs[0].input.scene).toBeDefined()
  expect(jobs[0].input.clouds).toBe(true)
  jobs[0].onmessage({ data: { walls: [], ocean: [], clouds: new Uint8Array(4) } })
  expect(ground.forView(view)).toEqual({ walls: [], ocean: [] })
  expect(redraw).toHaveBeenCalledOnce()
})

it('retains the section when the optional cloud worker cannot post its request', () => {
  vi.stubGlobal('navigator', { hardwareConcurrency: 8 })
  const { ground, host, redraw, gm } = setup(64)
  vi.stubGlobal('Worker', class extends TestWorker {
    postMessage(input: PlanGroundInput) {
      super.postMessage(input)
      if (input.clouds) throw new Error('Cannot start cloud job')
    }
  })
  const view = gm.floors[0]
  withClouds(host, view)
  ground.prepare(view, gm, host, redraw)
  expect(jobs[1].terminate).toHaveBeenCalledOnce()
  expect(ground.forView(view)).toBeNull()
  jobs[0].onmessage({ data: { walls: [], ocean: [] } })
  expect(ground.forView(view)).toEqual({ walls: [], ocean: [] })
  expect(redraw).toHaveBeenCalledOnce()
})

it('keeps a completed section if cloud generation stalls and ignores a late cloud tile', () => {
  vi.useFakeTimers()
  vi.stubGlobal('navigator', { hardwareConcurrency: 8 })
  const { ground, host, redraw, gm } = setup(64)
  const view = gm.floors[0]
  withClouds(host, view)
  ground.prepare(view, gm, host, redraw)
  jobs[0].onmessage({ data: { walls: [], ocean: [] } })
  expect(ground.forView(view)).toBeNull()
  vi.advanceTimersByTime(30_000)
  expect(ground.forView(view)).toEqual({ walls: [], ocean: [] })
  jobs[1].onmessage({ data: { walls: [], ocean: [], clouds: new Uint8Array(cloudSize ** 2) } })
  expect(redraw).toHaveBeenCalledOnce()
  expect(jobs.every(job => job.terminate.mock.calls.length === 1)).toBe(true)
})

it('adds clouds when the same terrain later enables a cloud layer', () => {
  const { ground, host, redraw, gm } = setup()
  const view = gm.floors[0]
  ground.prepare(view, gm, host, redraw)
  jobs[0].onmessage({ data: { walls: [], ocean: [] } })
  view.environment = { ...view.environment, visuals3D: { light: { sun: 80 }, air: { clouds: 45 } } }
  ground.prepare(view, gm, host, redraw)
  expect(jobs).toHaveLength(2)
  expect(jobs[1].input.clouds).toBe(true)
  ground.cancel()
})

it('falls back to synchronous geometry after an unreadable or stalled worker and cancels on disposal', () => {
  vi.useFakeTimers()
  const { ground, host, redraw, gm, player } = setup()
  ground.prepare(gm.floors[0], gm, host, redraw)
  jobs[0].onmessageerror()
  expect(ground.forView(gm.floors[0])).toBeUndefined()
  ground.prepare(player.floors[0], player, host, redraw)
  vi.advanceTimersByTime(30000)
  expect(ground.pending).toBe(false)
  expect(ground.forView(player.floors[0])).toBeUndefined()
  ground.prepare(gm.floors[0], gm, host, redraw)
  ground.cancel()
  jobs[2].onmessage({ data: { walls: [], ocean: [] } })
  expect(redraw).toHaveBeenCalledTimes(2)
  expect(jobs.every(job => job.terminate.mock.calls.length === 1)).toBe(true)
})

it('versions host sections, coalesces slider requests and drops replies after an audience change', () => {
  const { ground, host, redraw } = setup()
  const doc = createBlankWorld({ widthMm: 12000, heightMm: 12000 })
  const id = doc.floors[0].id
  doc.excavations = [{ id: 'cave', floorId: id, terrainFloorId: id, visibility: 'public',
    bottomElevationMm: -3000, clearHeightMm: 3500,
    polygonMm: [{ x: 2000, y: 2000 }, { x: 8000, y: 2000 }, { x: 8000, y: 8000 }, { x: 2000, y: 8000 }] }]
  const workers: SectionWorker[] = []
  class SectionWorker {
    requests: PlanSectionInput[] = []
    onmessage!: (event: { data: PlanSectionResult }) => void
    terminate = vi.fn()
    constructor() { workers.push(this) }
    postMessage(packet: PlanSectionInput) { this.requests.push(packet) }
  }
  vi.stubGlobal('Worker', SectionWorker)
  const gm = prepareSpatialScene(filterSceneForAudience(doc, 'gm'))
  const player = prepareSpatialScene(filterSceneForAudience(doc, 'player'))
  const slice = (scene: typeof gm, elevationMm: number) =>
    resolvePlanViewSlice(scene, id, { elevationMm, belowMode: 'depth-fade', aboveCue: 'none' })
  const first = slice(gm, 0), second = slice(gm, 1), third = slice(gm, 2)
  ground.prepare(gm.floors[0], gm, host, redraw, first)
  expect(workers).toHaveLength(1)
  expect(workers[0].requests[0]).toMatchObject({ version: 1, kind: 'plan-section', sections: first.hostSections, scene: { floors: [{ assets: {} }] } })
  ground.prepare(gm.floors[0], gm, host, redraw, second)
  ground.prepare(gm.floors[0], gm, host, redraw, third)
  expect(workers[0].requests).toHaveLength(1)
  expect(ground.forSlice(third)).toEqual([])
  const shape = { polygons: [], segments: [[{ x: 1, y: 2 }, { x: 3, y: 4 }]] } satisfies PlanSectionResult['sections'][number]
  workers[0].onmessage({ data: { version: 1, sections: [shape] } })
  expect(redraw).not.toHaveBeenCalled()
  expect(workers[0].requests[1]).toMatchObject({ version: 3, kind: 'plan-section', sections: third.hostSections, scene: undefined })
  workers[0].onmessage({ data: { version: 3, sections: [shape] } })
  expect(ground.forSlice(third)).toEqual([shape])
  expect(redraw).toHaveBeenLastCalledWith(true)
  const filtered = slice(player, 3)
  ground.prepare(player.floors[0], player, host, redraw, filtered)
  expect(workers[0].terminate).toHaveBeenCalledOnce()
  workers[0].onmessage({ data: { version: 4, sections: [shape] } })
  expect(ground.forSlice(filtered)).toEqual([])
  expect(redraw).toHaveBeenCalledOnce()
  ground.cancel()
  expect(workers[1].terminate).toHaveBeenCalledOnce()
})
