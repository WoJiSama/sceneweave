import { resolveVisuals, sameJsonValue, type AudienceSceneV2, type PlanHostSection, type ResolvedPlanViewSlice, type WorldViewV2 } from '@sceneweave/core'
import { cloudSize, compileGeology, geologyForView, planDisplaySection, terrainRange, type GeologyV2 } from '@sceneweave/terrain'
import { hasCloudTile, prepareCloudTile } from './daylight.js'
import { naturalStep, paddedCells, tileLimit, tileRange, type SampleBatch, type TileSamples } from './natural-tiles.js'
import { postPlanTask } from './plan-transfer.js'

export interface PlanGroundInput {
  scene?: Pick<AudienceSceneV2, 'floors' | 'excavations'>
  floorId: string
  clouds: boolean
}

export interface PlanGroundResult {
  ocean: ReturnType<GeologyV2['solidSlice']>
  walls: ReturnType<GeologyV2['section']>
  clouds?: Uint8Array
}

export interface PlanSectionInput {
  kind: 'plan-section'
  version: number
  scene?: PlanGroundInput['scene']
  sections: readonly PlanHostSection[]
}

export type PlanSections = readonly ReturnType<typeof planDisplaySection>[]
export interface PlanSectionResult {
  version: number
  sections: PlanSections
}

const directSections = new WeakMap<ResolvedPlanViewSlice, PlanSections>()
export function planDisplaySections2D(slice: ResolvedPlanViewSlice) {
  let sections = directSections.get(slice)
  if (!sections) {
    sections = slice.hostSections.map(section => {
      const view = slice.scene.floors.find(floor => floor.floor.id === section.terrainFloorId)
      return view ? planDisplaySection(view, section) : { polygons: [], segments: [] }
    })
    directSections.set(slice, sections)
  }
  return sections
}

/** Preserve the worker's compiled host across elevation changes. At most
 * one cut runs at a time, and only the latest requested version can publish. */
class HostSections2D {
  private worker?: Worker
  private version = 0
  private requested?: ResolvedPlanViewSlice
  private running?: number
  private output?: PlanSections
  private timeout?: ReturnType<typeof setTimeout>
  private preparing = false
  private invalidate?: (drewWhilePending: boolean) => void
  private used = false

  get pending() { return this.preparing }

  forSlice(slice: ResolvedPlanViewSlice) {
    if (slice !== this.requested) return planDisplaySections2D(slice)
    if (!this.preparing) return this.output ?? planDisplaySections2D(slice)
    this.used = true
    return []
  }

  cancel() {
    this.stop()
    this.requested = this.output = this.invalidate = undefined
  }

  private stop() {
    clearTimeout(this.timeout)
    this.worker?.terminate()
    this.worker = undefined
    this.running = undefined
    this.preparing = false
  }

  prepare(slice: ResolvedPlanViewSlice | undefined, doc: Document, invalidate: (drewWhilePending: boolean) => void) {
    if (!slice?.hostSections.length || typeof Worker === 'undefined') return this.cancel()
    if (slice === this.requested) return
    if (this.requested?.scene === slice.scene && sameJsonValue(this.requested.hostSections, slice.hostSections)) {
      this.requested = slice
      return
    }
    const initialize = this.requested?.scene !== slice.scene || !this.worker
    if (initialize) this.stop()
    this.requested = slice
    this.output = undefined
    this.invalidate = invalidate
    this.used = false
    this.version++
    this.preparing = true
    try {
      if (initialize) {
        const worker = this.worker = groundWorker(doc)
        const fail = () => {
          if (this.worker !== worker) return
          this.stop()
          this.invalidate?.(this.used)
        }
        worker.onmessageerror = fail
        worker.onerror = event => { event.preventDefault(); fail() }
        worker.onmessage = ({ data }: MessageEvent<PlanSectionResult>) => {
          if (this.worker !== worker || data?.version !== this.running) return
          clearTimeout(this.timeout)
          this.running = undefined
          if (data.version !== this.version) {
            try { this.post() } catch { fail() }
            return
          }
          if (!Array.isArray(data.sections) || data.sections.length !== this.requested!.hostSections.length
            || data.sections.some(section => !Array.isArray(section?.segments) || !Array.isArray(section.polygons))) return fail()
          this.output = data.sections
          this.preparing = false
          this.invalidate?.(this.used)
        }
        this.post(filteredScene(slice.scene))
      } else if (this.running === undefined) this.post()
    } catch { this.stop() }
  }

  private post(scene?: PlanGroundInput['scene']) {
    const worker = this.worker!
    this.running = this.version
    this.timeout = setTimeout(() => {
      this.stop()
      this.invalidate?.(this.used)
    }, 30_000)
    postPlanTask(worker, { kind: 'plan-section', version: this.version, sections: this.requested!.hostSections, scene })
  }
}

interface SliceScope {
  sourceId: WorldViewV2['sourceId']
  audience: WorldViewV2['audience']
  floorId: string
  level?: number
  geology?: GeologyV2
}

function sameSlice(scope: SliceScope | undefined, view: WorldViewV2, geology: GeologyV2 | undefined) {
  return scope && scope.sourceId === view.sourceId && scope.audience === view.audience &&
    scope.floorId === view.floor.id && scope.level === view.environment.globalWaterLevelMm && scope.geology === geology
}

export function needsSlice(view: WorldViewV2) {
  if (view.escarpments?.length || view.excavations?.length) return true
  const level = view.environment.globalWaterLevelMm
  if (level === undefined) return false
  const { heightfield, elevationMm, surfaceHostFloorId, terrainDomain } = view.floor
  if (surfaceHostFloorId || terrainDomain === 'patches') return true
  if (!heightfield && !view.terrainAreas.some(a => a.elevationMm !== elevationMm)) return false
  // On an ordinary continuous bed these are conservative bounds for every
  // exposed vertex. A flooded floor has no coast to send to a worker.
  return level <= elevationMm || level <= elevationMm + terrainRange(heightfield).max ||
    view.terrainAreas.some(a => a.elevationMm >= level) || view.rooms.some(r => r.elevationMm >= level)
}

// A trip to 3D can reuse a completed section of this exact filtered terrain.
const recentSlice = new WeakMap<GeologyV2, { scope: SliceScope; result: PlanGroundResult }>()
interface PendingSlice {
  scope: SliceScope
  take: () => Worker
  source?: AudienceSceneV2
  ready?: PlanGroundResult
}
const pendingSlices = new WeakMap<Document, PendingSlice>()

function filteredScene(scene: AudienceSceneV2) {
  return { floors: scene.floors, excavations: scene.excavations }
}

// Cloud density is a fixed world-space noise tile. It needs no project data,
// so it can run while the studio is still resolving the floor geometry.
const pendingSkies = new WeakMap<Document, () => Worker>()

function createWorker() {
  return new Worker(new URL('./plan-ground.worker.ts', import.meta.url), { type: 'module' })
}

// A cold module worker spends its first tasks loading the terrain parser.
// Do this once alongside an explicit 2D open. No scene is sent until after
// validation, filtering and the normal eligibility checks for each job.
const waiting = new WeakMap<Document, () => Worker>()
export function preparePlanWorker(doc: Document) {
  if (typeof Worker === 'undefined' || waiting.has(doc) || (doc.defaultView?.navigator?.hardwareConcurrency ?? 0) < 4) return
  let worker: Worker
  try { worker = createWorker() } catch { return }
  const take = () => {
    clearTimeout(timer)
    waiting.delete(doc)
    return worker
  }
  const discard = () => {
    if (waiting.get(doc) === take) take().terminate()
  }
  const timer = setTimeout(discard, 3000)
  waiting.set(doc, take)
  worker.onerror = event => { event.preventDefault(); discard() }
  worker.onmessageerror = discard
}

function groundWorker(doc: Document) {
  return waiting.get(doc)?.() ?? createWorker()
}

interface OpeningSamples {
  view: WorldViewV2
  step: number
  tiles: SampleBatch
  release(): void
}
const samples = new WeakMap<Document, OpeningSamples>()

function validSamples(tile?: TileSamples) {
  const size = paddedCells ** 2
  const full = (array: Uint32Array | Float64Array | Uint8Array) =>
    array.length === size && array.buffer.byteLength === array.byteLength
  return tile?.colors instanceof Uint32Array && full(tile.colors) &&
    tile.coverage instanceof Float64Array && full(tile.coverage) &&
    tile.protection instanceof Float64Array && full(tile.protection) &&
    tile.blocked instanceof Uint8Array && full(tile.blocked)
}

/** A fitted plan normally uses the same power-of-two resolution as the
 * enclosing window. Accept samples only on the exact filtered floor and
 * resolution. A resize, edit or audience change falls back to local tiles. */
export function prewarmPlanSamples(doc: Document, view: WorldViewV2, mmPerPixel?: number) {
  const previous = samples.get(doc)
  if (previous?.view !== view) previous?.release()
  const host = doc.defaultView
  const nature = view.floor.nature
  if (!host || typeof Worker === 'undefined' || (host.navigator?.hardwareConcurrency ?? 0) < 4 ||
    !nature || nature.enabled === false || !Object.isFrozen(view)) return
  const { width, height } = view.boundsMm
  const pixel = mmPerPixel ?? Math.max(width / host.innerWidth, height / host.innerHeight)
  if (!(width > 0 && height > 0) || !Number.isFinite(pixel) || pixel <= 0) return
  const step = naturalStep(view.boundsMm, pixel)
  if (previous?.view === view) {
    if (previous.step === step) return
    previous.release()
  }
  const { firstCol, firstRow, endCol, endRow } = tileRange(view.boundsMm, step)
  const count = (endCol - firstCol) * (endRow - firstRow)
  if (!(count > 12 && count <= tileLimit)) return
  let worker: Worker
  try { worker = groundWorker(doc) } catch { return }
  const tiles: SampleBatch = new Map()
  // Bound replies to the two requested resolutions, including partial
  // edge tiles on maps with a negative origin.
  const expected = new Set<string>()
  for (const size of [step * 4, step]) {
    const range = tileRange(view.boundsMm, size)
    for (let y = range.firstRow; y < range.endRow; y++) for (let x = range.firstCol; x < range.endCol; x++) {
      expected.add(`${size}/${x}/${y}`)
    }
  }
  let complete = false
  const release = () => {
    if (samples.get(doc)?.tiles !== tiles) return
    clearTimeout(timer)
    samples.delete(doc)
    if (!complete) worker.terminate()
  }
  const timer = setTimeout(release, 5000)
  samples.set(doc, { view, step, tiles, release })
  worker.onerror = event => { event.preventDefault(); release() }
  worker.onmessageerror = release
  worker.onmessage = ({ data }: MessageEvent<SampleBatch | null>) => {
    if (complete || samples.get(doc)?.tiles !== tiles) return
    if (data === null) {
      complete = true
      worker.terminate()
      return
    }
    if (!(data instanceof Map) || data.size > expected.size) return release()
    for (const [key, tile] of data) if (!expected.delete(key) || !validSamples(tile?.samples)) return release()
    for (const [key, tile] of data) tiles.set(key, tile)
  }
  try {
    postPlanTask(worker, { view, step })
  } catch { release() }
}

export function planSamples(doc: Document, view: WorldViewV2, step: number) {
  const pending = samples.get(doc)
  if (pending?.view === view && pending.step === step) return pending
  pending?.release()
}

function cloudSamples(data?: PlanGroundResult) {
  if (data?.clouds instanceof Uint8Array && data.clouds.length === cloudSize ** 2) return data.clouds
}

/** A filtered host can start its section while other floors are lifted.
 * Keep it private until the final projection confirms the same floor and
 * exact geology. A changed foundation or shell discards the early job. */
export function prewarmPlanGround(doc: Document, scene: AudienceSceneV2, floorId: string, beforeSupports = false) {
  if (typeof Worker === 'undefined') return
  if (beforeSupports && (!Object.isFrozen(scene) || !scene.floors.some(v => v.floor.surfaceHostFloorId))) return
  const view = scene.floors.find(v => v.floor.id === floorId)
  if (!view || !needsSlice(view) ||
    scene.floors.some(v => v.sourceId !== scene.sourceId || v.audience !== scene.audience)) return
  if (beforeSupports && (view.floor.surfaceHostFloorId || view.rooms.some(room => room.supportElevationMm !== undefined))) return
  const geology = beforeSupports ? undefined : geologyForView(view)
  const pending = pendingSlices.get(doc)
  if (geology && pending?.source && pending.scope.floorId === floorId && pending.source.floors.includes(view)
    && compileGeology(pending.source) === geology) {
    pending.scope.geology = geology
    pending.source = undefined
    if (pending.ready) {
      pending.take().terminate()
      recentSlice.set(geology, { scope: pending.scope, result: pending.ready })
    }
    return
  }
  if (sameSlice(pending?.scope, view, geology) && (!pending?.source || pending.source === scene)) return
  pending?.take().terminate()
  if (geology && sameSlice(recentSlice.get(geology)?.scope, view, geology)) return
  const scope: SliceScope = { sourceId: view.sourceId, audience: view.audience, floorId, level: view.environment.globalWaterLevelMm, geology }
  let worker: Worker
  try { worker = groundWorker(doc) } catch { return }
  const take = () => {
    clearTimeout(timer)
    pendingSlices.delete(doc)
    return worker
  }
  const finish = (data?: PlanGroundResult) => {
    const job = pendingSlices.get(doc)
    if (job?.take !== take) return
    if (Array.isArray(data?.walls) && Array.isArray(data.ocean)) {
      if (!scope.geology) {
        job.ready = data
        return
      }
      recentSlice.set(scope.geology, { scope, result: data })
    }
    take().terminate()
  }
  const timer = setTimeout(finish, 30_000)
  pendingSlices.set(doc, { scope, take, source: beforeSupports ? scene : undefined })
  worker.onmessage = ({ data }: MessageEvent<PlanGroundResult>) => finish(data)
  worker.onerror = event => { event.preventDefault(); finish() }
  worker.onmessageerror = () => finish()
  try { postPlanTask(worker, { scene: filteredScene(scene), floorId, clouds: false }) } catch { finish() }
}

export function prewarmPlanClouds(doc: Document, environment: WorldViewV2['environment']) {
  if (typeof Worker === 'undefined' || pendingSkies.has(doc) || hasCloudTile(doc)) return
  const { light, air } = resolveVisuals(environment)
  if (!light.sun || !air.clouds) return
  let worker: Worker
  try { worker = groundWorker(doc) } catch { return }
  const take = () => {
    clearTimeout(timer)
    pendingSkies.delete(doc)
    return worker
  }
  const finish = (data?: PlanGroundResult) => {
    if (pendingSkies.get(doc) !== take) return
    take().terminate()
    const density = cloudSamples(data)
    if (density) prepareCloudTile(doc, density)
  }
  const timer = setTimeout(finish, 30_000)
  pendingSkies.set(doc, take)
  worker.onmessage = ({ data }: MessageEvent<PlanGroundResult>) => finish(data)
  worker.onerror = event => { event.preventDefault(); finish() }
  worker.onmessageerror = () => finish()
  try { worker.postMessage({ floorId: '', clouds: true } satisfies PlanGroundInput) } catch { finish() }
}

/** Only the interactive plan can draw while a slice is pending. Export and
 * sight lines still evaluate the full synchronous geometry. */
export class PlanGround2D {
  private readonly sections = new HostSections2D()
  private view?: WorldViewV2
  private readonly workers = new Set<Worker>()
  private timeout?: ReturnType<typeof setTimeout>
  private result?: PlanGroundResult
  private scope?: SliceScope
  private cloudDocument?: Document
  private drewWhilePending = false

  get pending() { return !!this.workers.size || this.sections.pending }

  forSlice(slice: ResolvedPlanViewSlice) {
    return this.sections.forSlice(slice)
  }

  forView(view: WorldViewV2) {
    if (view === this.view && sameSlice(this.scope, view, this.scope?.geology && geologyForView(view))) {
      if (!this.workers.size) return this.result
      this.drewWhilePending = true
      return null
    }
  }

  private stopWorkers() {
    clearTimeout(this.timeout)
    for (const worker of this.workers) worker.terminate()
    this.workers.clear()
  }

  cancel() {
    this.sections.cancel()
    this.reset()
  }

  private reset() {
    this.stopWorkers()
    this.drewWhilePending = false
    this.view = this.result = this.scope = this.cloudDocument = undefined
  }

  prepare(view: WorldViewV2, scene: AudienceSceneV2 | undefined, doc: Document, invalidate: (drewWhilePending: boolean) => void,
    slice?: ResolvedPlanViewSlice) {
    this.sections.prepare(slice, doc, invalidate)
    const pending = pendingSlices.get(doc)
    if (!scene || typeof Worker === 'undefined' || !scene.floors.includes(view) ||
      scene.floors.some(v => v.sourceId !== scene.sourceId || v.audience !== scene.audience)) {
      pending?.take().terminate()
      return this.reset()
    }
    const { light, air } = resolveVisuals(view.environment)
    const clouds = !!(light.sun && air.clouds && !hasCloudTile(doc))
    const { id: floorId } = view.floor
    const level = view.environment.globalWaterLevelMm
    const slices = (!slice || slice.showOcean) && needsSlice(view)
    // The terrain cache already compares the complete filtered geometry.
    // Moving a prop or changing the lighting need not recut an unchanged coast.
    const geology = slices ? geologyForView(view) : undefined
    const prewarmed = pending && !pending.source && sameSlice(pending.scope, view, geology) ? pending : undefined
    if (pending && !prewarmed) pending.take().terminate()
    if (!slices && !clouds) return this.reset()
    if (sameSlice(this.scope, view, geology) && (!clouds || this.cloudDocument === doc)) {
      this.view = view
      return
    }
    this.reset()
    this.view = view
    const scope = this.scope = { sourceId: view.sourceId, audience: view.audience, floorId, level, geology }
    const previous = geology && recentSlice.get(geology)
    const cached = previous && sameSlice(previous.scope, view, geology) ? previous.result : undefined
    if (cached && !clouds) {
      this.result = cached
      return
    }
    if (clouds) this.cloudDocument = doc
    let result = cached
    let density: Uint8Array | undefined
    const finish = () => {
      this.stopWorkers()
      if (density) prepareCloudTile(doc, density)
      this.result = result
      if (result && geology) recentSlice.set(geology, { scope, result })
      invalidate(this.drewWhilePending)
    }
    const run = (input: PlanGroundInput, section?: Worker) => {
      // A late tile changes ownership instead of starting a second solve.
      const sky = input.clouds && !input.scene ? pendingSkies.get(doc)?.() : undefined
      const worker = section ?? sky ?? groundWorker(doc)
      this.workers.add(worker)
      const complete = (data?: PlanGroundResult) => {
        if (!this.workers.delete(worker)) return
        worker.terminate()
        if ((section || input.scene) && Array.isArray(data?.walls) && Array.isArray(data.ocean)) {
          result = { walls: data.walls, ocean: data.ocean }
        }
        if (input.clouds) density = cloudSamples(data)
        if (!this.workers.size) finish()
      }
      worker.onmessage = ({ data }: MessageEvent<PlanGroundResult>) => complete(data)
      worker.onerror = event => { event.preventDefault(); complete() }
      worker.onmessageerror = () => complete()
      if (sky || section) return
      try {
        postPlanTask(worker, input)
      } catch (error) {
        this.workers.delete(worker)
        worker.terminate()
        throw error
      }
    }
    try {
      this.timeout = setTimeout(() => { if (this.scope === scope && this.workers.size) finish() }, 30_000)
      if (!geology || cached) return run({ floorId, clouds })
      if (prewarmed) {
        run({ floorId, clouds: false }, prewarmed.take())
        if (clouds) run({ floorId, clouds: true })
        return
      }
      // Overlap the one-time cloud tile with a large section on multicore
      // hosts. Only one worker ever receives the filtered scene.
      const grid = view.floor.heightfield
      const parallel = clouds && (pendingSkies.has(doc) || grid && grid.cols * grid.rows >= 4096 &&
        typeof navigator !== 'undefined' && navigator.hardwareConcurrency >= 6)
      run({ scene: filteredScene(scene), floorId, clouds: clouds && !parallel })
      if (parallel) run({ floorId, clouds: true })
    } catch {
      // If the extra worker cannot start, keep the section already in flight.
      if (!this.workers.size) this.reset()
    }
  }
}
