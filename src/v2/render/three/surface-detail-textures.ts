import * as THREE from 'three'
import { pointInWaterPolygon, resolveFluidSettings, type PointMm, type WaterEdgeV2, type WaterPolygonV2, type WorldViewV2 } from '@sceneweave/core'
import { getFluidSurfaceElevationMm } from '@sceneweave/terrain'
import type { ResourceTracker } from './resource-tracker.js'
import { detailSamples } from './natural-samples.js'

const SIZE = 256
const BANK_MM = 1500

function hash(x: number, y: number, seed: number) {
  let n = Math.imul(x + 37 * seed, 0x1f123bb5) ^ Math.imul(y + 83 * seed, 0x5f356495)
  n = Math.imul(n ^ (n >>> 15), 0x45d9f3b)
  return ((n ^ (n >>> 16)) >>> 0) / 0x100000000
}

function repeat(value: number, period: number) {
  return (value % period + period) % period
}

function lattice(u: number, v: number, period: number, seed: number) {
  const x = Math.floor(u), y = Math.floor(v)
  const fade = (t: number) => t * t * (3 - 2 * t)
  const fx = fade(u - x), fy = fade(v - y)
  const sample = (i: number, j: number) => hash(repeat(x + i, period), repeat(y + j, period), seed)
  return THREE.MathUtils.lerp(THREE.MathUtils.lerp(sample(0, 0), sample(1, 0), fx),
    THREE.MathUtils.lerp(sample(0, 1), sample(1, 1), fx), fy)
}

/** Fine grain, cellular joints, low-frequency weather and cell variation share a tile. */
export function sampleSurfaceNoise(u: number, v: number): [number, number, number, number] {
  const x = u * 16, y = v * 16
  const ix = Math.floor(x), iy = Math.floor(y)
  let nearest = Infinity, second = Infinity, cell = 0
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const cx = ix + i, cy = iy + j
    const a = repeat(cx, 16), b = repeat(cy, 16)
    const px = cx + 0.16 + hash(a, b, 5) * 0.68
    const py = cy + 0.16 + hash(a, b, 7) * 0.68
    const d = (x - px) ** 2 + (y - py) ** 2
    if (d < nearest) { second = nearest; nearest = d; cell = hash(a, b, 9) }
    else if (d < second) second = d
  }
  const joint = Math.min(1, (Math.sqrt(second) - Math.sqrt(nearest)) * 1.6)
  const grain = lattice(u * 64, v * 64, 64, 2) * .68 + lattice(u * 128, v * 128, 128, 3) * .32
  const weather = lattice(u * 6, v * 6, 6, 11) * .68 + lattice(u * 24, v * 24, 24, 13) * .32
  return [grain, joint, weather, cell]
}

/** Only position-independent pixels may be leased across views. Hold one
 * texture until the last tracker using it retires, even for material maps. */
export function sharedDetailTexture(create: () => THREE.DataTexture) {
  const users = new WeakSet<ResourceTracker>()
  let shared: THREE.DataTexture | undefined, count = 0
  return (tracker: ResourceTracker) => {
    const texture = shared ??= create()
    if (!users.has(tracker)) {
      users.add(tracker)
      count++
      tracker.trackSharedTexture(texture)
      tracker.trackMaterial(new THREE.Material()).addEventListener('dispose', () => {
        if (!users.delete(tracker) || --count) return
        texture.dispose()
        shared = undefined
      })
    }
    return texture
  }
}

export function sampleSurfaceGrain() {
  const bytes = new Uint8Array(SIZE * SIZE * 4)
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const sample = sampleSurfaceNoise((x + .5) / SIZE, (y + .5) / SIZE)
    const offset = (y * SIZE + x) * 4
    for (let channel = 0; channel < 4; channel++) bytes[offset + channel] = Math.round(255 * sample[channel])
  }
  return bytes
}

let noiseBytes: Uint8Array | undefined
export const surfaceNoiseTexture = sharedDetailTexture(() => {
  const grain = detailSamples?.grain
  noiseBytes ??= grain?.length === SIZE * SIZE * 4 ? grain : sampleSurfaceGrain()
  const texture = new THREE.DataTexture(noiseBytes, SIZE, SIZE)
  texture.name = 'Sceneweave periodic surface grain'
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  return texture
})

interface WaterPolygon {
  shapes: WaterPolygonV2[]
  shores: WaterEdgeV2[]
  elevation: number
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface SurfaceWaterDetails {
  readonly region: THREE.Vector4
  readonly elevations: THREE.Vector2
  readonly pixels: Uint8Array
  readonly width: number
  readonly height: number
}

const waterDetails = new WeakMap<WorldViewV2, SurfaceWaterDetails | null>()

function shorelineDistance(point: PointMm, shapes: WaterPolygonV2[], shores: WaterEdgeV2[]) {
  if (shapes.some(shape => pointInWaterPolygon(point, shape))) return 0
  let closest = BANK_MM ** 2
  for (const { startMm: a, endMm: b } of shores) {
    if (point.x < Math.min(a.x, b.x) - BANK_MM || point.x > Math.max(a.x, b.x) + BANK_MM) continue
    const dx = b.x - a.x, dy = b.y - a.y
    const lengthSquared = dx * dx + dy * dy
    const x = point.x - a.x, y = point.y - a.y
    const t = lengthSquared ? THREE.MathUtils.clamp((x * dx + y * dy) / lengthSquared, 0, 1) : 0
    closest = Math.min(closest, (x - t * dx) ** 2 + (y - t * dy) ** 2)
  }
  return Math.sqrt(closest)
}

/** Encode each visible water elevation and its horizontal bank proximity. */
export function surfaceWaterDetails(view: WorldViewV2): SurfaceWaterDetails | undefined {
  if (view.audience === 'player' && view.privacyMasks.length) return
  const cached = waterDetails.get(view)
  if (cached !== undefined) return cached ?? undefined
  const describe = (shapes: WaterPolygonV2[], shores: WaterEdgeV2[], elevation: number): WaterPolygon => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const shape of shapes) for (const point of shape.outerMm) {
      minX = Math.min(minX, point.x)
      minY = Math.min(minY, point.y)
      maxX = Math.max(maxX, point.x)
      maxY = Math.max(maxY, point.y)
    }
    return { shapes, shores, elevation, minX: minX - BANK_MM, minY: minY - BANK_MM, maxX: maxX + BANK_MM, maxY: maxY + BANK_MM }
  }
  const polygons = view.derivedRelations?.waterRegions?.flatMap(region => region.liquid === 'water'
    ? [describe(region.polygons, region.shores, region.surfaceElevationMm)] : []) ?? view.terrainAreas.flatMap(area => {
    if (area.kind !== 'water' || resolveFluidSettings(area).liquid !== 'water') return []
    const ring = area.polygonMm
    return [describe([{ outerMm: ring, holesMm: [] }], ring.map((startMm, i) => ({ startMm, endMm: ring[(i + 1) % ring.length] })),
      getFluidSurfaceElevationMm(view, area))]
  })
  if (!polygons.length) {
    waterDetails.set(view, null)
    return
  }
  const minX = Math.min(...polygons.map(item => item.minX)), minY = Math.min(...polygons.map(item => item.minY))
  const spanX = Math.max(...polygons.map(item => item.maxX)) - minX
  const spanY = Math.max(...polygons.map(item => item.maxY)) - minY
  const low = Math.min(...polygons.map(item => item.elevation))
  const range = Math.max(1, Math.max(...polygons.map(item => item.elevation)) - low)
  const step = Math.max(100, spanX / 128, spanY / 128)
  const width = Math.max(2, Math.ceil(spanX / step)), height = Math.max(2, Math.ceil(spanY / step))
  const pixels = new Uint8Array(width * height * 4)
  for (const { minX: x0, minY: y0, maxX: x1, maxY: y1, elevation, shapes, shores } of polygons) {
    const i0 = Math.max(0, Math.floor((x0 - minX) / spanX * width))
    const j0 = Math.max(0, Math.floor((y0 - minY) / spanY * height))
    const i1 = Math.min(width, Math.ceil((x1 - minX) / spanX * width))
    const j1 = Math.min(height, Math.ceil((y1 - minY) / spanY * height))
    const heightByte = Math.round((elevation - low) / range * 255)
    for (let j = j0; j < j1; j++) {
      const y = minY + (j + .5) * spanY / height
      // Retain both endpoints of every scanline crossing, including horizontal
      // edges. The omitted runs stay strictly on one side of the scanline.
      const touches = (a: PointMm, b: PointMm, margin = 0) =>
        y >= Math.min(a.y, b.y) - margin && y <= Math.max(a.y, b.y) + margin
      const trim = (ring: PointMm[]) => ring.filter((p, k) =>
        touches(p, ring[(k + 1) % ring.length]) || touches(p, ring[(k || ring.length) - 1]))
      const row = shapes.map(shape => ({ outerMm: trim(shape.outerMm), holesMm: shape.holesMm.map(trim) }))
      const nearby = shores.filter(edge => touches(edge.startMm, edge.endMm, BANK_MM))
      for (let i = i0; i < i1; i++) {
        const point = { x: minX + (i + .5) * spanX / width, y }
        const closeness = Math.round(255 * (1 - shorelineDistance(point, row, nearby) / BANK_MM))
        if (!closeness) continue
        const offset = (j * width + i) * 4
        if (closeness < pixels[offset + 1] || (closeness === pixels[offset + 1] && heightByte <= pixels[offset])) continue
        pixels[offset] = heightByte
        pixels[offset + 1] = closeness
        pixels[offset + 3] = 255
      }
    }
  }
  const result = { pixels, width, height, region: new THREE.Vector4(minX / 1000, minY / 1000, 1000 / spanX, 1000 / spanY),
    elevations: new THREE.Vector2(low / 1000, range / 1000) }
  waterDetails.set(view, result)
  return result
}

const atlases = new WeakMap<ResourceTracker, WeakMap<SurfaceWaterDetails, THREE.DataTexture>>()

export function surfaceWaterTexture(tracker: ResourceTracker, water: SurfaceWaterDetails) {
  let entries = atlases.get(tracker)
  if (!entries) { entries = new WeakMap(); atlases.set(tracker, entries) }
  const existing = entries.get(water)
  if (existing) return existing
  const texture = tracker.trackTexture(new THREE.DataTexture(water.pixels, water.width, water.height))
  texture.name = 'Sceneweave visible shore elevations'
  texture.magFilter = texture.minFilter = THREE.NearestFilter
  texture.needsUpdate = true
  entries.set(water, texture)
  return texture
}
