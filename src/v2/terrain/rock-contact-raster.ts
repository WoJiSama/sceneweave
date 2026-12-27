import { pointInPolygonMm, type BoundsMm, type NaturalBiomeV2, type PointMm, type WorldViewV2 } from '@sceneweave/core'
import { clamp01, mix } from './fluid-geometry.js'
import type { RockContactFieldV3, RockContactOptionsV3 } from './rock-contacts.js'
import { naturalNoise } from './natural-noise.js'

export function segmentParameter(p: PointMm, a: PointMm, b: PointMm) {
  const x = b.x - a.x, y = b.y - a.y
  return clamp01(((p.x - a.x) * x + (p.y - a.y) * y) / (x * x + y * y || 1))
}

export function segmentDistance(p: PointMm, a: PointMm, b: PointMm, t = segmentParameter(p, a, b)) {
  return Math.hypot(p.x - mix(a.x, b.x, t), p.y - mix(a.y, b.y, t))
}

export function perimeterDistance(p: PointMm, polygon: readonly PointMm[], limit = Infinity) {
  let distance = limit
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j], b = polygon[i]
    // An edge outside the current square cannot be the nearest. Pad the
    // rejected area for interpolation roundoff at a segment endpoint.
    const radius = distance + 1e-5
    if (p.x < Math.min(a.x, b.x) - radius || p.x > Math.max(a.x, b.x) + radius ||
      p.y < Math.min(a.y, b.y) - radius || p.y > Math.max(a.y, b.y) + radius) continue
    distance = Math.min(distance, segmentDistance(p, a, b))
  }
  return distance
}

/** Distance to a filled polygon, saturated at the influence radius. A
 * raster walks one row at a time. Keep just the original directed edges
 * that can cross the row or supply its falloff, even on a long shoreline. */
export function contactFootprint(polygon: PointMm[], limit: number) {
  if (polygon.length <= 8) return (p: PointMm) => pointInPolygonMm(p, polygon) ? 0 : perimeterDistance(p, polygon, limit)
  const pad = limit + 1e-5
  const edges = polygon.map((b, i) => {
    const a = polygon[i ? i - 1 : polygon.length - 1]
    return { a, b, top: Math.min(a.y, b.y) - pad, bottom: Math.max(a.y, b.y) + pad,
      left: Math.min(a.x, b.x), right: Math.max(a.x, b.x) }
  })
  const nearby: typeof edges = []
  let row = NaN
  return (p: PointMm) => {
    if (row !== p.y) {
      row = p.y
      nearby.length = 0
      for (const edge of edges) if (edge.top <= row && edge.bottom >= row) nearby.push(edge)
    }
    let inside = false, distance = limit
    for (const { a, b, left, right } of nearby) {
      if (p.x > right + pad) continue
      // Match pointInPolygonMm, including the boundary exclusion and
      // the original direction for floating-point interpolation.
      const cross = (b.x - a.x) * (row - a.y) - (b.y - a.y) * (p.x - a.x)
      if (cross === 0 && p.x >= left && p.x <= right && row >= Math.min(a.y, b.y) && row <= Math.max(a.y, b.y)) {
        return perimeterDistance(p, polygon, limit)
      }
      if ((a.y > row) !== (b.y > row) && (b.y > a.y ? cross > 0 : cross < 0)) inside = !inside
      if (p.x >= left - pad) distance = Math.min(distance, segmentDistance(p, a, b))
    }
    return inside ? 0 : distance
  }
}

function range(values: Float32Array, upperChannel = 1) {
  let min = Infinity, max = -Infinity
  for (let i = 0; i < values.length; i += 4) {
    if (!values[i + 3]) continue
    min = Math.min(min, values[i])
    max = Math.max(max, values[i + upperChannel])
  }
  const minMm = Number.isFinite(min) ? Math.floor(min) : 0
  return { minMm, spanMm: Math.max(1, Math.ceil(max) - minMm) }
}

const byte = (v: number) => Math.round(clamp01(v) * 255)
const sediment = { meadow: 0, sand: 1, snow: 2, rock: 3, mud: 4 }
// Both sides of the junction blend with Three's linear diffuse.
const pigment = [0x998467, 0xc3a476, 0xc3c5c4, 0x85817b, 0x816448].map(rgb =>
  [16, 8, 0].map(shift => (((rgb >> shift & 255) / 255 + .055) / 1.055) ** 2.4))
const stride = 16
export const contactByteLimit = 4 * 1024 * 1024

/** Temporary intervals stay in millimetres until all visible inputs have been
 * rasterized. Quantization ranges therefore never depend on rejected sources. */
export function contactRaster(view: WorldViewV2, options: RockContactOptionsV3,
  masked: (p: PointMm, low: number, high: number) => boolean) {
  const boundsMm: BoundsMm = { ...view.boundsMm }
  const { x, y, width: w, height: h } = boundsMm
  const budget = Math.floor(Math.min(contactByteLimit, options.maxBytes ?? contactByteLimit) / stride)
  const limit = Math.floor(Math.min(options.maxDimension ?? 512, 512))
  if (!(budget >= 1 && limit >= 1 && w > 0 && h > 0)) return
  const spacing = Math.max(options.quality === 'balanced' ? 400 : 250, w / limit, h / limit)
  let width = Math.min(limit, Math.ceil(w / spacing)), height = Math.min(limit, Math.ceil(h / spacing))
  if (width * height > budget) {
    const scale = Math.sqrt(budget / (width * height))
    width = Math.max(1, Math.min(budget, Math.floor(width * scale)))
    height = Math.max(1, Math.min(Math.floor(budget / width), Math.floor(height * scale)))
  }
  const dx = w / width, dy = h / height
  const size = width * height * 4
  const toe = new Float32Array(size), water = new Float32Array(size), shelter = new Float32Array(size)
  const fallback = view.floor.nature?.biome ?? 'meadow'
  const seed = view.floor.nature?.seed ?? 0
  const xs = Float64Array.from({ length: width }, (_, col) => Math.round(x + (col + .5) * dx))
  const ys = Float64Array.from({ length: height }, (_, row) => Math.round(y + (row + .5) * dy))
  const pixel = { x: 0, y: 0 }
  function visit(points: readonly PointMm[], margin: number, sample: (i: number, p: PointMm) => void) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (const p of points) {
      left = Math.min(left, p.x)
      top = Math.min(top, p.y)
      right = Math.max(right, p.x)
      bottom = Math.max(bottom, p.y)
    }
    const x0 = Math.max(0, Math.floor((left - margin - x) / dx)), x1 = Math.min(width, Math.ceil((right + margin - x) / dx))
    const y0 = Math.max(0, Math.floor((top - margin - y) / dy)), y1 = Math.min(height, Math.ceil((bottom + margin - y) / dy))
    for (let row = y0; row < y1; row++) for (let col = x0; col < x1; col++) {
      pixel.x = xs[col]
      pixel.y = ys[row]
      sample(4 * (row * width + col), pixel)
    }
  }

  // Competing records never bridge a vertical gap. Keep the strongest complete
  // interval, including its own peak and limits, even when two supports overlap.
  function toeProximity(i: number, distance: number, pressure: number) {
    const proximity = 1 - distance / (500 + 1500 * pressure)
    return proximity > 0 && proximity * (1 + pressure * .3) > toe[i + 2] * (1 + toe[i + 3] * .3) ? proximity : 0
  }
  function deposit(i: number, p: PointMm, elevation: number, distance: number, pressure: number,
    biome: NaturalBiomeV2 = fallback) {
    const proximity = toeProximity(i, distance, pressure)
    if (!proximity || masked(p, elevation, elevation + 350 + 1250 * pressure)) return
    toe[i] = elevation
    toe[i + 1] = sediment[biome]
    toe[i + 2] = proximity
    toe[i + 3] = pressure
  }
  function wet(i: number, p: PointMm, low: number, high: number, peak: number, strength: number, sheet = false) {
    // A source pool or impact foam can be stronger than its suspended
    // sheet. Keep the sheet only where the two height ranges really meet.
    if (sheet && water[i + 3] && low <= water[i + 1] && high >= water[i] && high - low > water[i + 1] - water[i]) {
      strength = Math.max(strength, water[i + 3])
      low = Math.min(low, water[i])
      high = Math.max(high, water[i + 1])
    } else if (strength <= water[i + 3]) return
    if (masked(p, low, high)) return
    water[i] = low
    water[i + 1] = high
    water[i + 2] = peak
    water[i + 3] = strength
  }
  function shade(i: number, p: PointMm, low: number, high: number, occlusion: number, cover: number) {
    if (occlusion + .45 * cover <= shelter[i + 2] + .45 * shelter[i + 3] || masked(p, low, high)) return
    shelter[i] = low
    shelter[i + 1] = high
    shelter[i + 2] = occlusion
    shelter[i + 3] = Math.max(1 / 255, cover)
  }

  function finish(): RockContactFieldV3 | undefined {
    const toeRangeMm = range(toe, 0), moistureRangeMm = range(water), shelterRangeMm = range(shelter)
    const pixels = new Uint8Array(size * 4)
    let hasToe = false, hasMoisture = false, hasShelter = false
    for (let i = 0; i < size; i += 4) {
      if (toe[i + 3]) {
        hasToe = true
        const value = Math.round(65535 * (toe[i] - toeRangeMm.minMm) / toeRangeMm.spanMm)
        pixels[i] = value >>> 8
        pixels[i + 1] = value & 255
        pixels[i + 2] = byte(toe[i + 2])
        pixels[i + 3] = 255
        const px = x + ((i / 4) % width + .5) * dx, py = y + (Math.floor(i / 4 / width) + .5) * dy
        const tint = .89 + .22 * naturalNoise(px / 2200, py / 2200, seed)
        const color = pigment[toe[i + 1]]
        for (let c = 0; c < 3; c++) pixels[size + i + c] = byte(tint * color[c])
        pixels[size + i + 3] = byte(toe[i + 3])
      }
      if (water[i + 3]) {
        hasMoisture = true
        for (let c = 0; c < 3; c++) pixels[2 * size + i + c] = byte((water[i + c] - moistureRangeMm.minMm) / moistureRangeMm.spanMm)
        pixels[2 * size + i + 3] = byte(water[i + 3])
      }
      if (shelter[i + 3]) {
        hasShelter = true
        for (let c = 0; c < 2; c++) pixels[3 * size + i + c] = byte((shelter[i + c] - shelterRangeMm.minMm) / shelterRangeMm.spanMm)
        pixels[3 * size + i + 2] = byte(shelter[i + 2])
        pixels[3 * size + i + 3] = byte(shelter[i + 3])
      }
    }
    if (!hasToe && !hasMoisture && !hasShelter) return
    let hash = 2166136261
    for (let i = 0; i < pixels.length; i++) hash = Math.imul(hash ^ pixels[i], 16777619)
    const { floor: { id: floorId }, audience, sourceId } = view
    const signature = JSON.stringify([sourceId, audience, floorId, boundsMm, width, height, toeRangeMm, moistureRangeMm, shelterRangeMm, hash])
    return { sourceId, floorId, audience, boundsMm, width, height, pixels, layerCount: 4, byteLength: pixels.byteLength,
      layerOrder: ['toe', 'pigment', 'moisture', 'shelter'], hasToe, hasPigment: hasToe, hasMoisture, hasShelter,
      toeRangeMm, moistureRangeMm, shelterRangeMm, signature }
  }
  return { visit, wet, shade, deposit, toeProximity, finish, dx, dy, width, height, masked }
}

export type ContactRaster = NonNullable<ReturnType<typeof contactRaster>>
