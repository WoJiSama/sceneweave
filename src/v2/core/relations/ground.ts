import { pointInPolygonMm } from '../audience.js'
import { distancePointToSegmentMm } from '../topology.js'
import type { PointMm, RoomV2, TerrainAreaV2, WorldViewV2 } from '../world.js'
import { createHeightSamplerMm } from './height-sample.js'
import { compareId, indexWaterBounds, waterBounds, type WaterBounds } from './water.js'
import { pointInWaterPolygon } from './water-types.js'

const edgeToleranceMm = 1e-7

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

/** Sample public world ground in millimetres, before paths and elevated platforms. */
export function createGroundSamplerMm(view: WorldViewV2, blendMm = 500) {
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
  const areas = indexWaterBounds([
    ...water,
    ...authored.map(area => ({ area, polygon: { outerMm: area.polygonMm, holesMm: [] as PointMm[][] } })),
  ].map((entry, rank) => ({ ...entry, rank, bounds: waterBounds(entry.polygon.outerMm) })))
  const rooms = indexWaterBounds(view.rooms.filter(onGround).map((room, rank) => {
    const ring = waterBounds(room.polygonMm)
    return { room, rank, ring, bounds: { minX: ring.minX - blendMm, minY: ring.minY - blendMm,
      maxX: ring.maxX + blendMm, maxY: ring.maxY + blendMm } }
  }))
  const raisedOrWater = water.length > 0 || authored.some(area => area.kind === 'water' || area.elevationMm !== datum)

  function areaAt(point: PointMm) {
    let found: TerrainAreaV2 | undefined, first = Infinity
    areas.atPoint(point, ({ area, polygon, bounds, rank }) => {
      if (rank >= first || !contains(point, bounds)) return
      if (pointInWaterPolygon(point, polygon) || edgeDistance(point, polygon.outerMm) < edgeToleranceMm) {
        first = rank
        found = area
      }
    })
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
    if (view.rooms.length) rooms.atPoint(point, ({ room, bounds, rank }) => {
      if (!contains(point, bounds)) return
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
