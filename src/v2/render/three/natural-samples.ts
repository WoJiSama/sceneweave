import { NATURAL_BIOMES, type BoundsMm, type NaturalBiomeV2, type WorldViewV2 } from '@sceneweave/core'
import { finishBuild } from './build-steps.js'
import type { NaturalField, NaturalSample, TerrainBoundsM } from '@sceneweave/terrain'

export function terrainRandom(x: number, z: number, seed: number): number {
  let hash = Math.imul(x, 0x1f1f1f1f) ^ Math.imul(z, 0x6c8e9cf5) ^ seed
  hash = Math.imul(hash ^ hash >>> 16, 0x45d9f3b)
  return ((hash ^ hash >>> 16) >>> 0) / 0x100000000
}

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const fade = (value: number) => value * value * (3 - 2 * value)
const mix = (a: number, b: number, t: number) => (1 - t) * a + t * b
export const byte = (value: number) => Math.round(clamp(value) * 255)
export const wrap = (value: number, period: number) => (value % period + period) % period

export function terrainNoise(x: number, z: number, seed: number, periodX = 0, periodZ = periodX): number {
  const x0 = Math.floor(x), z0 = Math.floor(z)
  const u = fade(x - x0), v = fade(z - z0)
  const left = periodX ? wrap(x0, periodX) : x0
  const right = periodX ? wrap(x0 + 1, periodX) : x0 + 1
  const top = periodZ ? wrap(z0, periodZ) : z0
  const bottom = periodZ ? wrap(z0 + 1, periodZ) : z0 + 1
  return mix(mix(terrainRandom(left, top, seed), terrainRandom(right, top, seed), u),
    mix(terrainRandom(left, bottom, seed), terrainRandom(right, bottom, seed), u), v)
}

export interface Channels {
  colors: Uint8Array<ArrayBuffer>
  biomes: Uint8Array<ArrayBuffer>
  controls: Uint8Array<ArrayBuffer>
}

export interface NaturalPixels extends Channels { view: WorldViewV2; detail?: Uint8Array<ArrayBuffer> }

/** Only deterministic, scene-independent pixels may be supplied here. The
 * ground job lends them to the synchronous texture factories until disposal. */
export interface DetailSamples {
  waves?: Uint8Array<ArrayBuffer>
  grain?: Uint8Array<ArrayBuffer>
  clouds?: Uint8Array<ArrayBuffer>
  leaves?: { width: number; height: number; data: Uint8Array<ArrayBuffer> }[]
}
export let detailSamples: DetailSamples | undefined
export function lendDetailSamples(samples: DetailSamples) {
  detailSamples = samples
  return () => { if (detailSamples === samples) detailSamples = undefined }
}

export function sampleSize(bounds: TerrainBoundsM) {
  const spanX = Math.max(0.001, bounds.maxX - bounds.minX), spanZ = Math.max(0.001, bounds.maxZ - bounds.minZ)
  const spacing = Math.max(0.135, Math.sqrt(spanX * spanZ / 90000))
  const width = Math.max(2, Math.min(1024, Math.ceil(spanX / spacing)))
  const height = Math.max(2, Math.min(1024, Math.ceil(spanZ / spacing)))
  return { width, height, spanX, spanZ }
}

export function* samplePixels(field: NaturalField, bounds: TerrainBoundsM, seed: number, changes?: BoundsMm[], previous?: NaturalPixels) {
  const { width, height, spanX, spanZ } = sampleSize(bounds)
  if (previous?.colors.length !== width * height * 4) changes = undefined
  if (changes && !changes.length && previous) {
    const { colors, biomes, controls } = previous
    return { width, height, colors, biomes, controls }
  }
  // Copy on write. The old scene may still be displayed if building the new one fails.
  const source = changes && previous
  const colors = source?.colors.slice() ?? new Uint8Array(width * height * 4)
  const biomes = source?.biomes.slice() ?? new Uint8Array(colors.length)
  const controls = source?.controls.slice() ?? new Uint8Array(colors.length)
  let css: NaturalSample | undefined, packed: NaturalSample<number> | undefined
  let count = 0
  // Restrict the scan to changed rows and columns. Half a pixel plus the
  // rounding of world millimetres can put a sample on either side of an edge.
  const ranges = changes?.map(r => ({
    left: Math.max(0, Math.floor(((r.x - 0.5) / 1000 - bounds.minX) * width / spanX)),
    top: Math.max(0, Math.floor(((r.y - 0.5) / 1000 - bounds.minZ) * height / spanZ)),
    right: Math.min(width, Math.ceil(((r.x + r.width + 0.5) / 1000 - bounds.minX) * width / spanX)),
    bottom: Math.min(height, Math.ceil(((r.y + r.height + 0.5) / 1000 - bounds.minZ) * height / spanZ)),
  })) ?? [{ left: 0, top: 0, right: width, bottom: height }]
  for (const { left, top, right, bottom } of ranges) for (let z = top; z < bottom; z++) for (let x = left; x < right; x++) {
    if (++count % 2048 === 0) yield
    const xM = bounds.minX + (x + 0.5) * spanX / width
    const zM = bounds.minZ + (z + 0.5) * spanZ / height
    const px = Math.round(xM * 1000), py = Math.round(zM * 1000)
    const sampled = field.samplePacked ? packed = field.samplePacked(px, py, packed) : css = field.sample(px, py, css)
    const i = (z * width + x) * 4
    const hex = typeof sampled.color === 'number' ? sampled.color : Number.parseInt(sampled.color.slice(1), 16)
    const grain = terrainNoise(xM * 1.3, zM * 1.3, seed + 451)
    const flecks = terrainNoise(xM * 3.2, zM * 3.2, seed + 651)
    const tone = 0.90 + 0.13 * grain + 0.047 * flecks
    colors[i] = Math.min(255, Math.round((hex >> 16 & 255) * tone))
    colors[i + 1] = Math.min(255, Math.round((hex >> 8 & 255) * tone))
    colors[i + 2] = Math.min(255, Math.round((hex & 255) * tone))
    colors[i + 3] = 255
    biomes[i] = byte(sampled.biomes.meadow)
    biomes[i + 1] = byte(sampled.biomes.sand)
    biomes[i + 2] = byte(sampled.biomes.snow)
    biomes[i + 3] = byte(sampled.biomes.mud)
    controls[i] = byte(Math.max(sampled.wear, 0.86 * sampled.indoor))
    controls[i + 1] = byte(sampled.wetness)
    controls[i + 2] = byte(sampled.rainExposure)
    controls[i + 3] = byte(grain)
  }
  return { width, height, colors, biomes, controls }
}

const smoothstep = (x: number, low: number, high: number) => fade(clamp((x - low) / (high - low)))

function cellularEdge(x: number, z: number, period: number, seed: number): number {
  let near = Infinity, next = Infinity
  const gx = Math.floor(x), gz = Math.floor(z)
  for (let iz = gz - 1; iz <= gz + 1; iz++) for (let ix = gx - 1; ix <= gx + 1; ix++) {
    const a = wrap(ix, period), b = wrap(iz, period)
    const dx = ix + 0.16 + 0.68 * terrainRandom(a, b, seed) - x
    const dz = iz + 0.16 + 0.68 * terrainRandom(a, b, seed + 31) - z
    const distance = dx * dx + dz * dz
    if (distance < near) { next = near; near = distance }
    else if (distance < next) next = distance
  }
  return Math.sqrt(next) - Math.sqrt(near)
}

interface TexturePoint { tone: number; height: number; roughness: number }

// These are metre-scale materials with periodic noise, grain and different surface profiles.
function detailPoint(biome: NaturalBiomeV2, u: number, v: number, grain: number): TexturePoint {
  const patches = terrainNoise(u * 4, v * 4, 413, 4)
  const flecks = terrainNoise(u * 23, v * 23, 233, 23)
  const fine = terrainNoise(u * 49, v * 49, 537, 49)
  switch (biome) {
    case 'meadow': {
      const moss = terrainNoise(u * 9, v * 8, 522, 9, 8)
      const leaf = terrainNoise(u * 54 + Math.sin(v * Math.PI * 2) * 3.4, v * 17, 637, 54, 17)
      const tuft = smoothstep(moss * 0.55 + flecks * 0.45, 0.36, 0.77)
      return { tone: 0.21 + 0.29 * patches + 0.25 * tuft + 0.17 * leaf + 0.10 * grain,
        height: 0.48 * tuft + 0.28 * leaf + 0.24 * fine, roughness: 0.78 + 0.16 * tuft }
    }
    case 'sand': {
      const curl = terrainNoise(u * 3, v * 2, 92, 3, 2)
      const phase = (u * 3 + v * 10 + 1.16 * patches + 0.93 * curl) * Math.PI * 2
      const ripple = Math.pow(0.5 + 0.5 * Math.sin(phase), 2.1)
      const lee = terrainNoise(u * 6, v * 5, 774, 6, 5)
      const drift = 0.14 + 0.86 * smoothstep(0.53 * curl + 0.47 * lee, 0.32, 0.76)
      return { tone: 0.37 + (ripple - 0.48) * 0.17 * drift + 0.15 * patches + 0.17 * grain + 0.05 * flecks,
        height: 0.40 * ripple * drift + 0.20 * flecks + 0.22 * fine, roughness: 0.83 + 0.15 * flecks }
    }
    case 'snow': {
      const crust = terrainNoise(u * 13, v * 13, 531, 13)
      return { tone: 0.50 + 0.16 * patches + 0.12 * crust + 0.09 * fine + 0.04 * grain,
        height: 0.36 * crust + 0.17 * fine + 0.12 * grain, roughness: 0.71 + 0.15 * crust + 0.12 * fine }
    }
    case 'mud': {
      const chips = cellularEdge(u * 7 + 0.49 * patches, v * 7 + 0.42 * flecks, 7, 1214)
      const clod = smoothstep(chips, 0.018, 0.17)
      const sediment = terrainNoise(u * 9 + Math.sin(v * Math.PI * 2) * 1.5, v * 18, 409, 9, 18)
      return { tone: 0.23 + 0.22 * clod + 0.27 * sediment + 0.12 * fine + 0.08 * grain,
        height: 0.31 * clod + 0.34 * sediment + 0.15 * fine, roughness: 0.54 + 0.36 * sediment }
    }
    case 'rock': {
      const warp = terrainNoise(u * 8, v * 8, 237, 8)
      const cracks = cellularEdge(u * 5 + 0.62 * patches + 0.19 * warp, v * 5 + 0.26 * patches + 0.44 * warp, 5, 306)
      const plates = smoothstep(cracks, 0.026, 0.16)
      const strata = terrainNoise(u * 5 + v * 10, v * 24, 431, 5, 24)
      const breaks = 0.30 + 0.70 * smoothstep(warp * 0.66 + flecks * 0.34, 0.28, 0.64)
      return { tone: 0.33 + 0.25 * (plates - 0.54) * breaks + 0.18 * strata + 0.17 * flecks + 0.08 * grain,
        height: 0.37 * plates * breaks + 0.36 * strata + 0.19 * flecks + 0.09 * fine, roughness: 0.68 + 0.30 * strata }
    }
  }
}

export const detailSize = 128
export function sampleDetails() { return finishBuild(sampleDetailSteps()) }

export function* sampleDetailSteps() {
  const area = detailSize ** 2
  const detailPixels = new Uint8Array(area * NATURAL_BIOMES.length * 4)
  const heights = new Float32Array(area)
  const relief = { meadow: 1.4, sand: 0.94, snow: 0.80, mud: 1.8, rock: 2.4 }
  for (const [layer, biome] of NATURAL_BIOMES.entries()) {
    const base = layer * area * 4
    for (let z = 0; z < detailSize; z++) for (let x = 0; x < detailSize; x++) {
      if (x === 0 && (z & 7) === 0) yield
      const i = z * detailSize + x
      const point = detailPoint(biome, x / detailSize, z / detailSize, terrainRandom(x, z, layer + 611))
      heights[i] = point.height
      detailPixels[base + i * 4] = byte(point.tone)
      detailPixels[base + i * 4 + 3] = byte(point.roughness)
    }
    const heightAt = (x: number, z: number) => heights[wrap(z, detailSize) * detailSize + wrap(x, detailSize)]
    for (let z = 0; z < detailSize; z++) for (let x = 0; x < detailSize; x++) {
      if (x === 0 && (z & 7) === 0) yield
      const i = base + (z * detailSize + x) * 4
      const scale = relief[biome]
      detailPixels[i + 1] = byte(0.5 + (heightAt(x + 1, z) - heightAt(x - 1, z)) * scale)
      detailPixels[i + 2] = byte(0.5 + (heightAt(x, z + 1) - heightAt(x, z - 1)) * scale)
    }
  }
  return detailPixels
}
