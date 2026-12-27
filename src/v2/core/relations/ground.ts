import { pointInPolygonMm } from '../audience.js'
import { freezeSnapshot } from '../safe-json.js'
import { distancePointToSegmentMm } from '../topology.js'
import type { PointMm, RoomV2, TerrainAreaV2, WorldViewV2 } from '../world.js'
import { createHeightSamplerMm } from './height-sample.js'
import { compareId, indexWaterBounds, waterBounds, type WaterBounds } from './water.js'
import { pointInWaterPolygon, type WaterPolygonV2 } from './water-types.js'

const edgeToleranceMm = 1e-7

/** Restore the read-only terrain outlines of an owned, detached clone.
 * Never freeze an editor draft when constructing a sampler. */
export function freezeGroundPolygons(view: Pick<WorldViewV2, 'terrainAreas' | 'derivedRelations'>) {
  for (const area of view.terrainAreas) freezeSnapshot(area.polygonMm)
  for (const region of view.derivedRelations?.waterRegions ?? []) {
    for (const fragment of region.fragments) freezeSnapshot(fragment.polygons)
  }
}

function edgeDistance(point: PointMm, ring: PointMm[], margin = edgeToleranceMm) {
  let distance = Infinity
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    // Most samples outside a lake or a foundation are nowhere near its
    // edges. Keep the exact projection for every possible contact.
    if (point.x < Math.min(a.x, b.x) - margin || point.x > Math.max(a.x, b.x) + margin ||
        point.y < Math.min(a.y, b.y) - margin || point.y > Math.max(a.y, b.y) + margin) continue
    distance = Math.min(distance, distancePointToSegmentMm(point, a, b).distMm)
    if (distance < edgeToleranceMm) return distance
  }
  return distance
}

function contains({ x, y }: PointMm, b: WaterBounds, margin = 0) {
  return x >= b.minX - margin && x <= b.maxX + margin && y >= b.minY - margin && y <= b.maxY + margin
}

function typeOrder(a: TerrainAreaV2, b: TerrainAreaV2) {
  return Number(b.kind === 'water') - Number(a.kind === 'water') || b.priority - a.priority || b.elevationMm - a.elevationMm
}

type SampleArea = { polygon: WaterPolygonV2; bounds: WaterBounds; bands?: WaterPolygonV2[] }

// Only used for rings whose vertices were checked for immutability by
// areaCells. Keep both endpoints of every edge that can touch this band.
// Every skipped chain and its replacement chord lie strictly above or
// below the band, including a 1 mm margin around near-boundary probes.
function polygonBand(entry: SampleArea, y: number, grid: { bandBudget: number }) {
  const { polygon, bounds } = entry
  const ring = polygon.outerMm
  if (ring.length < 12) return polygon
  const step = Math.max(1, Math.ceil((bounds.maxY - bounds.minY + 1) / Math.min(32, ring.length)))
  const i = Math.floor((y - bounds.minY) / step)
  const cached = entry.bands?.[i]
  if (cached) return cached
  if (grid.bandBudget < ring.length) return polygon
  grid.bandBudget -= ring.length
  const low = bounds.minY + i * step - 1, high = low + step + 2
  const outerMm: PointMm[] = []
  let a = ring[ring.length - 1], b = ring[0]
  for (let j = 0; j < ring.length; j++) {
    const c = ring[j + 1 === ring.length ? 0 : j + 1]
    if (!(b.y < low && a.y < low && c.y < low || b.y > high && a.y > high && c.y > high)) outerMm.push(b)
    a = b
    b = c
  }
  const bands = entry.bands ??= []
  return bands[i] = { outerMm, holesMm: polygon.holesMm }
}

// A polygon's inside test is constant in any cell untouched by its
// boundary. Mark a conservative span per segment and row for every ring,
// including holes and lower-priority paints. Boundary cells still use the
// full ordered query, including the original sub-mm edge convention.
function areaCells(entries: { polygon: WaterPolygonV2; bounds: WaterBounds }[], waterCount: number) {
  if (!entries.length) return
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  for (const [i, { bounds, polygon }] of entries.entries()) {
    if (i < waterCount && (!Object.isFrozen(polygon) || !Object.isFrozen(polygon.holesMm))) return
    for (const ring of [polygon.outerMm, ...polygon.holesMm]) {
      if (!Object.isFrozen(ring) || !ring.every(p => Object.isFrozen(p) &&
        Math.abs(p.x) <= 1e12 && Math.abs(p.y) <= 1e12)) return
    }
    left = Math.min(left, bounds.minX)
    top = Math.min(top, bounds.minY)
    right = Math.max(right, bounds.maxX)
    bottom = Math.max(bottom, bounds.maxY)
  }
  const step = Math.max(1800, Math.ceil(Math.max(right - left, bottom - top) / 96))
  if (!Number.isFinite(step)) return
  const width = Math.ceil((right - left) / step), height = Math.ceil((bottom - top) / step)
  if (width < 2 || height < 2) return
  const cells = new Int32Array(width * height)
  for (const { polygon } of entries) for (const ring of [polygon.outerMm, ...polygon.holesMm]) {
    for (let j = 0; j < ring.length; j++) {
      let a = ring[j], b = ring[(j + 1) % ring.length]
      if (a.y > b.y) [a, b] = [b, a]
      const y0 = Math.max(0, Math.floor((a.y - top - 1) / step))
      const y1 = Math.min(height, Math.floor((b.y - top + 1) / step) + 1)
      const dy = b.y - a.y
      for (let y = y0; y < y1; y++) {
        const start = top + y * step - a.y
        const l = dy < 1 ? a.x : a.x + (b.x - a.x) * Math.max(0, (start - 1) / dy)
        const r = dy < 1 ? b.x : a.x + (b.x - a.x) * Math.min(1, (start + step + 1) / dy)
        const x0 = Math.max(0, Math.floor((Math.min(l, r) - left - 1) / step))
        const x1 = Math.min(width, Math.floor((Math.max(l, r) - left + 1) / step) + 1)
        if (x1 > x0) cells.fill(-1, y * width + x0, y * width + x1)
      }
    }
  }
  // Bound both the number of vertices inspected when building bands and
  // the retained references on large or highly self-intersecting rings.
  return { cells, left, top, width, height, step, bandBudget: 65_536 }
}

/** Sample public world ground in millimetres, before paths and elevated platforms. */
export function createGroundSamplerMm(view: Pick<WorldViewV2, 'floor' | 'rooms' | 'terrainAreas' | 'excavations' | 'derivedRelations'>, blendMm = 500) {
  if (!Number.isFinite(blendMm) || blendMm < 0) throw new RangeError('Invalid foundation blend distance')
  const { elevationMm: datum } = view.floor
  const heightfield = createHeightSamplerMm(view.floor)
  const effectiveWater = view.derivedRelations?.waterRegions
  const cavities = new Set(view.excavations?.map(cavity => cavity.id))
  const onGround = (entity: { spaceId?: string }) => !entity.spaceId || !cavities.has(entity.spaceId)
  const authored = view.terrainAreas.filter(area => onGround(area) && (!effectiveWater || area.kind !== 'water')).toSorted(typeOrder)
  const waterSources = effectiveWater ? new Map(view.terrainAreas.map(area => [area.id, area])) : undefined
  const water = effectiveWater?.flatMap(region => region.fragments.flatMap(fragment => {
    const area = waterSources?.get(fragment.sourceId)
    return area && onGround(area) ? fragment.polygons.map(polygon => ({ area, polygon })) : []
  })).sort((a, b) => typeOrder(a.area, b.area) || compareId(a.area.id, b.area.id)) ?? []
  const entries = [
    ...water,
    ...authored.map(area => ({ area, polygon: { outerMm: area.polygonMm, holesMm: [] as PointMm[][] } })),
  ].map((entry, rank) => ({ ...entry, rank, bounds: waterBounds(entry.polygon.outerMm) }))
  const areas = indexWaterBounds(entries)
  const rooms = indexWaterBounds(view.rooms.filter(onGround).map((room, rank) => {
    const ring = waterBounds(room.polygonMm)
    return { room, rank, ring, bounds: { minX: ring.minX - blendMm, minY: ring.minY - blendMm,
      maxX: ring.maxX + blendMm, maxY: ring.maxY + blendMm } }
  }))
  const raisedOrWater = water.length > 0 || authored.some(area => area.kind === 'water' || area.elevationMm !== datum)

  let probes = 0, grid: ReturnType<typeof areaCells>
  function areaAt(point: PointMm) {
    // A single pick or placement need not build a sample grid.
    if (++probes === 128) grid = areaCells(entries, water.length)
    let slot = -1
    if (grid) {
      const x = Math.floor((point.x - grid.left) / grid.step), y = Math.floor((point.y - grid.top) / grid.step)
      if (x >= 0 && x < grid.width && y >= 0 && y < grid.height) {
        const i = y * grid.width + x, cached = grid.cells[i]
        if (cached > 0) return entries[cached - 1].area
        if (cached === -2) return
        if (!cached) slot = i
      }
    }
    let found: TerrainAreaV2 | undefined, first = Infinity
    areas.atPoint(point, entry => {
      const { area, rank } = entry
      if (rank >= first) return
      const polygon = grid ? polygonBand(entry, point.y, grid) : entry.polygon
      if (pointInWaterPolygon(point, polygon) || edgeDistance(point, polygon.outerMm) < edgeToleranceMm) {
        first = rank
        found = area
      }
    })
    if (grid && slot >= 0) grid.cells[slot] = found ? first + 1 : -2
    return found
  }

  function roomAt(point: PointMm) {
    let found: RoomV2 | undefined, first = Infinity
    rooms.atPoint(point, ({ room, ring, rank }) => {
      if (rank >= first || !contains(point, ring)) return
      if (pointInPolygonMm(point, room.polygonMm) || edgeDistance(point, room.polygonMm) < edgeToleranceMm) {
        first = rank
        found = room
      }
    })
    return found
  }

  function sample(point: PointMm): number {
    let level: number | undefined, first = Infinity
    let foundationWeight = 0, weightedElevation = 0
    if (view.rooms.length) rooms.atPoint(point, ({ room, rank }) => {
      const distance = pointInPolygonMm(point, room.polygonMm) ? 0 : edgeDistance(point, room.polygonMm, Math.max(edgeToleranceMm, blendMm))
      if (distance < edgeToleranceMm && rank < first) {
        level = room.elevationMm
        first = rank
      } else if (distance < blendMm) {
        // Combine foundation weights as odds so a single edge keeps the original
        // smoothstep blend and adjacent foundations meet without a step.
        const fraction = distance / blendMm
        const terrainWeight = fraction * fraction * (3 - 2 * fraction)
        const weight = (1 - terrainWeight) / Math.max(terrainWeight, Number.EPSILON)
        foundationWeight += weight
        weightedElevation += weight * room.elevationMm
      }
    })
    if (level !== undefined) return level
    const area = raisedOrWater ? areaAt(point) : undefined
    const base = area && (area.kind === 'water' || area.elevationMm !== datum) ? area.elevationMm : heightfield.sampleMm(point.x, point.y)
    return (base + weightedElevation) / (1 + foundationWeight)
  }
  return Object.assign(sample, { areaAt, roomAt })
}
