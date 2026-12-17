import * as THREE from 'three'
import { NATURAL_BIOMES } from '@sceneweave/core'
import type { BoundsMm, WorldViewV2 } from '@sceneweave/core'
import { createNaturalField, naturalChanges, type NaturalField, type TerrainBoundsM } from '@sceneweave/terrain'
import { detailSize, sampleDetails, samplePixels, sampleSize, type NaturalPixels, type Channels } from './natural-samples.js'
import type { BuildSteps } from './build-steps.js'

type GroundSamples = Channels & Pick<NaturalPixels, 'detail'>
let detailPixels: Uint8Array<ArrayBuffer> | undefined

/** Only the first hidden viewport can overlap a full bake with construction.
 * Its textures reference these buffers, which must be filled before any draw.
 * Later edits sample just the dirty rectangles on the already warm field. */
export function startGroundRaster(view: WorldViewV2) {
  const nature = view.floor.nature
  if (!nature || nature.enabled === false || typeof Worker === 'undefined') return
  const { x, y, width, height } = view.boundsMm
  const bounds = { minX: x / 1000, minZ: y / 1000, maxX: (x + width) / 1000, maxZ: (y + height) / 1000 }
  const size = sampleSize(bounds)
  const cells = size.width * size.height
  if (cells < 8192) return
  let worker: Worker | undefined
  const detail = detailPixels ? undefined : new Uint8Array(detailSize ** 2 * NATURAL_BIOMES.length * 4)
  let result: GroundSamples | undefined
  let failed = false
  try {
    worker = new Worker(new URL('./natural-ground.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<GroundSamples>) => { result = event.data }
    worker.onerror = event => { event.preventDefault(); failed = true }
    worker.onmessageerror = () => { failed = true }
    // Never clone embedded media or extension data into a sampling job.
    worker.postMessage({ view: { ...view, assets: {}, notes: [], lights: [], extensions: undefined }, bounds, detail: !!detail })
  } catch {
    worker?.terminate()
    return
  }
  const pixels = { view, detail, colors: new Uint8Array(cells * 4), biomes: new Uint8Array(cells * 4), controls: new Uint8Array(cells * 4) }
  const deadline = performance.now() + 1500
  function* complete(): BuildSteps<void> {
    while (!result && !failed && performance.now() < deadline) if (yield 'frame') break
    const data = result ?? (yield* samplePixels(createNaturalField(view), bounds, nature!.seed))
    pixels.colors.set(data.colors)
    pixels.biomes.set(data.biomes)
    pixels.controls.set(data.controls)
    if (detail) {
      // Only the hidden build sees this buffer until it has been filled.
      // A concurrent export or a cancelled job cannot publish blank detail.
      detail.set(result?.detail ?? detailPixels ?? sampleDetails())
      detailPixels ??= detail
    }
  }
  return { pixels, complete, dispose: () => worker.terminate() }
}

/** Repeatable albedo variation, two slope components, and roughness. */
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
  const changes = previous && (previous.view === view ? [] : naturalChanges(previous.view, view))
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
