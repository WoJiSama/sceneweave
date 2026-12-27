import * as THREE from 'three'
import { NATURAL_BIOMES } from '@sceneweave/core'
import type { BoundsMm, RenderFeatures, WorldViewV2 } from '@sceneweave/core'
import { createGroundTransfer, createNaturalField, hasRockMassHosts, naturalChanges, type NaturalField, type TerrainBoundsM } from '@sceneweave/terrain'
import { detailSize, lendDetailSamples, sampleDetails, sampleDetailSteps, samplePixels, sampleSize, type NaturalPixels, type Channels, type DetailSamples } from './natural-samples.js'
import type { BuildSteps } from './build-steps.js'

type GroundSamples = Channels & Pick<NaturalPixels, 'detail'>
let detailPixels: Uint8Array<ArrayBuffer> | undefined

type RasterJob = { pixels: NaturalPixels; bounds: TerrainBoundsM }
const pending = new WeakSet<NaturalPixels>()

/** The hidden viewport owns all floor buffers. A single worker pulls one
 * floor at a time, so opening many floors does not multiply worker memory,
 * saturate low-core machines, or generate the common biome detail twice. */
export function startGroundRasters(views: readonly WorldViewV2[], features?: RenderFeatures) {
  if (typeof Worker === 'undefined') return
  const jobs: RasterJob[] = [], pixels = new Map<string, NaturalPixels>()
  let detail: Uint8Array<ArrayBuffer> | undefined
  for (const view of views) {
    if (view.sourceId !== views[0].sourceId || view.audience !== views[0].audience || pixels.has(view.floor.id)) return
    const nature = view.floor.nature
    if (!nature || nature.enabled === false) continue
    const { x, y, width, height } = view.boundsMm
    const bounds = { minX: x / 1000, minZ: y / 1000, maxX: (x + width) / 1000, maxZ: (y + height) / 1000 }
    const size = sampleSize(bounds)
    const cells = size.width * size.height
    if (cells < 8192) continue
    if (!detailPixels && features?.detail.surfaceShader !== false) detail ??= new Uint8Array(detailSize ** 2 * NATURAL_BIOMES.length * 4)
    const bytes = cells * 4
    const channels = { view, detail, colors: new Uint8Array(bytes), biomes: new Uint8Array(bytes), controls: new Uint8Array(bytes) }
    jobs.push({ pixels: channels, bounds })
    pixels.set(view.floor.id, channels)
  }
  if (!jobs.length) return
  const extra = views.length > 1 && !detailPixels ? {
    grain: !features || features.detail.surfaceShader || features.detail.rockDetail !== 'basic',
    clouds: !features || features.postFx.volumetrics,
    waves: (!features || features.waterOptics === 'full') && views.some(v => v.terrainAreas.some(a => a.kind === 'water')),
    leaves: (!features || features.detail.edgeFoliage) && views.some(hasRockMassHosts),
  } : undefined
  let releaseSamples: (() => void) | undefined
  let worker: Worker | undefined
  let cursor = 0, deadline = 0, failed = false, disposed = false, hasDetail = false
  function post() {
    if (cursor === jobs.length) return
    const { pixels: { view }, bounds } = jobs[cursor]
    deadline = performance.now() + 1500
    const { pack, runs, buffers } = createGroundTransfer()
    worker!.postMessage({ view: pack(view), runs, bounds, detail: !!detail && !cursor,
      extra: cursor === jobs.length - 1 && extra && Object.values(extra).some(Boolean) ? extra : undefined }, buffers)
  }
  function write(data: GroundSamples) {
    const target = jobs[cursor].pixels
    const size = target.colors.length
    if (data.colors.length !== size || data.biomes.length !== size || data.controls.length !== size) {
      throw new Error('自然地表采样结果尺寸与楼层不符。')
    }
    target.colors.set(data.colors)
    target.biomes.set(data.biomes)
    target.controls.set(data.controls)
    if (detail && data.detail?.length === detail.length) {
      detail.set(data.detail)
      hasDetail = true
    }
    cursor++
  }
  try {
    worker = new Worker(new URL('./natural-ground.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<GroundSamples | { samples: DetailSamples }>) => {
      if (failed || disposed) return
      try {
        if ('samples' in event.data) {
          if (extra && cursor === jobs.length) releaseSamples = lendDetailSamples(event.data.samples)
          return
        }
        if (cursor === jobs.length) return
        write(event.data)
        post()
      } catch { failed = true }
    }
    worker.onerror = event => { event.preventDefault(); failed = true }
    worker.onmessageerror = () => { failed = true }
    post()
  } catch {
    worker?.terminate()
    return
  }
  for (const job of jobs) pending.add(job.pixels)
  function* complete(): BuildSteps<void> {
    while (cursor < jobs.length && !failed && !disposed && performance.now() < deadline) if (yield 'frame') break
    if (disposed) return
    // A timeout, broken worker or synchronous capture must finish every
    // remaining floor. Ignore late results once the main thread takes over.
    failed = true
    while (cursor < jobs.length) {
      const { pixels: { view }, bounds } = jobs[cursor]
      write(yield* samplePixels(createNaturalField(view), bounds, view.floor.nature!.seed))
    }
    if (detail) {
      if (!hasDetail) detail.set(detailPixels ?? sampleDetails())
      detailPixels ??= detail
    }
  }
  function dispose() {
    if (disposed) return
    disposed = true
    releaseSamples?.()
    worker!.terminate()
    for (const job of jobs) pending.delete(job.pixels)
  }
  return { pixels, complete, dispose }
}

export function startGroundRaster(view: WorldViewV2) {
  const task = startGroundRasters([view])
  return task && { ...task, pixels: task.pixels.get(view.floor.id)! }
}

// spatialViews attaches the visible glass and volume union to a shallow
// copy. Preserve the worker result only for the exact same filtered inputs.
// The normal incremental path stays conservative for edits with masks.
function sameRasterInput(source: WorldViewV2, target: WorldViewV2) {
  return source.sourceId === target.sourceId && source.audience === target.audience &&
    source.floor === target.floor && source.boundsMm === target.boundsMm && source.layers === target.layers &&
    source.privacyMasks === target.privacyMasks && source.derivedRelations === target.derivedRelations &&
    source.relations === target.relations && source.props === target.props && source.terrainAreas === target.terrainAreas &&
    source.paths === target.paths && source.walls === target.walls && source.rooms === target.rooms
}

/** Repeatable albedo variation, two slope components, and roughness. */
export function* createNaturalDetailTextureSteps(prepared?: Uint8Array<ArrayBuffer>) {
  const data = prepared ?? detailPixels ?? (yield* sampleDetailSteps())
  detailPixels ??= data
  return createNaturalDetailTexture(data)
}

export function createNaturalDetailTexture(prepared?: Uint8Array<ArrayBuffer>): THREE.DataArrayTexture {
  const data = prepared ?? (detailPixels ??= sampleDetails())
  const texture = new THREE.DataArrayTexture(data, detailSize, detailSize, NATURAL_BIOMES.length)
  texture.name = 'Natural material detail'
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.anisotropy = 4
  texture.needsUpdate = true
  return texture
}

function floorTexture(data: Uint8Array<ArrayBuffer>, width: number, height: number, name: string): THREE.DataTexture {
  const texture = new THREE.DataTexture(data, width, height)
  texture.name = name
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  return texture
}

/** A bounded set of samples from the filtered floor, shared by its ground and path shoulders. */
export function* createNaturalGroundTextures(field: NaturalField, bounds: TerrainBoundsM, seed: number, view: WorldViewV2, previous?: NaturalPixels) {
  const reuse = previous && (previous.view === view || (pending.has(previous) && sameRasterInput(previous.view, view)))
  const changes = previous && (reuse ? [] : naturalChanges(previous.view, view))
  const { width, height, colors, biomes, controls } = yield* samplePixels(field, bounds, seed, changes, previous)
  const albedo = floorTexture(colors, width, height, 'Natural ground albedo')
  albedo.colorSpace = THREE.SRGBColorSpace
  const weights = floorTexture(biomes, width, height, 'Natural biome weights')
  const response = floorTexture(controls, width, height, 'Natural surface response')
  for (const texture of [albedo, weights, response]) texture.needsUpdate = true
  const pixels = { view, colors, biomes, controls }
  // Publish the three channels together. A cancelled stamp must leave both
  // the displayed texture and the next incremental edit's source unchanged.
  function* patch(next: WorldViewV2, field: NaturalField, changes: BoundsMm[]) {
    if (changes.length) {
      const data = yield* samplePixels(field, bounds, seed, changes, pixels)
      albedo.image.data = pixels.colors = data.colors
      weights.image.data = pixels.biomes = data.biomes
      response.image.data = pixels.controls = data.controls
      for (const texture of [albedo, weights, response]) texture.needsUpdate = true
    }
    pixels.view = next
  }
  return { albedo, weights, response, pixels, patch }
}
