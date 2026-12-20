import clipping, { type Polygon } from 'polygon-clipping'
import { pointInPolygonMm, pointInResolvedMask } from '../audience.js'
import { measurePathDeckMm, type PointMm, type RoomV2, type WallV2, type WorldViewV2 } from '../world.js'
import type { DerivedRelationRecordV2, ResolvedRelationsConfigV2 } from './types.js'
import {
  clipWaterPolygon, compareId, indexWaterBounds, resolveWaterRelations, waterBounds, waterKey, waterPolygons,
  waterRingArea, type WaterBounds,
} from './water.js'
import { pointInWaterPolygon, type DerivedWaterfrontV2, type WaterEdgeV2, type WaterPolygonV2 } from './water-types.js'

const supportSpanMm = 2300
const supportSizeMm = 240
const platformDepthMm = 1850
const minimumClearanceMm = 180
type Support = DerivedWaterfrontV2['supports'][number]
type WetPiece = { polygon: WaterPolygonV2; shape: Polygon; bounds: WaterBounds; sourceId: string; level: number; group?: string }
type Obstruction = { shape: Polygon; polygon: WaterPolygonV2; bounds: WaterBounds; low: number; high: number; roomId?: string }

function rectangle(a: PointMm, b: PointMm, offset: PointMm): WaterPolygonV2 {
  return { outerMm: [a, b, { x: b.x + offset.x, y: b.y + offset.y }, { x: a.x + offset.x, y: a.y + offset.y }], holesMm: [] }
}

function linePoint(a: PointMm, axis: PointMm, distance: number): PointMm {
  return { x: Math.round(a.x + axis.x * distance), y: Math.round(a.y + axis.y * distance) }
}

function pointDistance(p: PointMm, a: PointMm, b: PointMm) {
  const dx = b.x - a.x, dy = b.y - a.y
  const length = dx * dx + dy * dy
  const t = length === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length))
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}

function doorway(room: RoomV2, wall: WallV2) {
  const dx = wall.endMm.x - wall.startMm.x, dy = wall.endMm.y - wall.startMm.y
  const length = Math.hypot(dx, dy)
  if (length < 800) return []
  const axis = { x: dx / length, y: dy / length }
  return wall.openings.flatMap(door => {
    const riseMm = wall.elevationMm + door.sillMm - room.elevationMm
    if (door.kind !== 'door' || door.secret && !door.revealed || riseMm > 340 || riseMm < -140) return []
    const center = linePoint(wall.startMm, axis, door.centerOffsetMm)
    let out = { x: axis.y, y: -axis.x }
    const sample = Math.max(45, wall.thicknessMm * 0.55)
    const outside = !pointInPolygonMm(linePoint(center, out, sample), room.polygonMm)
    const inside = pointInPolygonMm(linePoint(center, out, -sample), room.polygonMm)
    if (outside !== inside) return []
    if (!outside) out = { x: -out.x, y: -out.y }
    const width = Math.min(3000, Math.max(1400, door.widthMm + 1100))
    const left = Math.max(0, door.centerOffsetMm - width / 2)
    const right = Math.min(length, door.centerOffsetMm + width / 2)
    if (right - left < 1100) return []
    const a = linePoint(wall.startMm, axis, left), b = linePoint(wall.startMm, axis, right)
    const plan = rectangle(a, b, { x: Math.round(out.x * platformDepthMm), y: Math.round(out.y * platformDepthMm) })
    return [{ plan, out, center, riseMm,
      threshold: { startMm: linePoint(center, axis, -door.widthMm / 2), endMm: linePoint(center, axis, door.widthMm / 2) } }]
  })
}

function platformForDoor(
  door: ReturnType<typeof doorway>[number], wet: readonly WetPiece[], obstructions: readonly Obstruction[],
): WaterPolygonV2[] {
  const shape = clipWaterPolygon(door.plan)
  const wetCut = clipping.intersection(shape, wet.map(piece => piece.shape))
  const area = waterPolygons(wetCut).reduce((sum, p) => sum + waterRingArea(p.outerMm) + p.holesMm.reduce((area, ring) => area + waterRingArea(ring), 0), 0)
  if (area < 500_000) return []
  const visible = waterPolygons(obstructions.length ? clipping.difference(shape, ...obstructions.map(item => item.shape)) : [shape])
  const landing = linePoint(door.center, door.out, 45)
  return visible.filter(polygon => pointInWaterPolygon(landing, polygon) && waterRingArea(polygon.outerMm) >= 900_000)
}

function doorstep(room: RoomV2, door: ReturnType<typeof doorway>[number], platform: WaterPolygonV2[]) {
  if (door.riseMm < 45) return []
  const treads = Math.ceil(door.riseMm / 170)
  const { threshold, out } = door
  return Array.from({ length: treads }, (_, i) => {
    const start = linePoint(threshold.startMm, out, i * 265), end = linePoint(threshold.endMm, out, i * 265)
    const shape = rectangle(start, end, { x: Math.round(out.x * 265), y: Math.round(out.y * 265) })
    const elevationMm = room.elevationMm + Math.round(door.riseMm * (treads - i) / treads)
    return waterPolygons(clipping.intersection(clipWaterPolygon(shape), platform.map(clipWaterPolygon)))
      .map(polygon => ({ polygon, elevationMm }))
  }).flat()
}

function supportsFor(polygons: WaterPolygonV2[], wet: readonly WetPiece[], feasible: (point: PointMm) => boolean): Support[] {
  const supports: Support[] = []
  function add(polygon: WaterPolygonV2, p: PointMm) {
    if (!pointInWaterPolygon(p, polygon) || !feasible(p) || supports.some(other =>
      Math.hypot(other.positionMm.x - p.x, other.positionMm.y - p.y) < 520)) return
    const fragment = wet.find(piece => pointInWaterPolygon(p, piece.polygon))
    if (fragment) supports.push({ positionMm: p, waterSourceId: fragment.sourceId, sizeMm: supportSizeMm })
  }
  for (const polygon of polygons) {
    const { minX, minY, maxX, maxY } = waterBounds(polygon.outerMm)
    const nx = Math.ceil((maxX - minX) / supportSpanMm), ny = Math.ceil((maxY - minY) / supportSpanMm)
    const xCount = Math.min(32, Math.max(1, nx)), yCount = Math.min(32, Math.max(1, ny))
    for (const ring of [polygon.outerMm, ...polygon.holesMm]) for (const [i, a] of ring.entries()) {
      const b = ring[(i + 1) % ring.length], length = Math.hypot(b.x - a.x, b.y - a.y)
      if (length < 420) continue
      const axis = { x: (b.x - a.x) / length, y: (b.y - a.y) / length }, normal = { x: -axis.y, y: axis.x }
      const count = Math.min(64, Math.ceil(length / supportSpanMm) + 1)
      for (let station = 0; station < count; station++) {
        const point = linePoint(a, axis, 210 + (length - 420) * station / (count - 1))
        add(polygon, linePoint(point, normal, 190))
      }
    }
    for (let i = 0; i < xCount; i++) for (let j = 0; j < yCount; j++) {
      add(polygon, { x: Math.round(minX + (maxX - minX) * (i + .5) / xCount), y: Math.round(minY + (maxY - minY) * (j + .5) / yCount) })
    }
  }
  return supports
}

function platformEdges(platforms: WaterPolygonV2[], entrances: WaterEdgeV2[], room: RoomV2, protectedAt: (point: PointMm) => boolean) {
  const rails: WaterEdgeV2[] = []
  for (const platform of platforms) for (const ring of [platform.outerMm, ...platform.holesMm]) for (const [i, startMm] of ring.entries()) {
    const endMm = ring[(i + 1) % ring.length]
    const dx = endMm.x - startMm.x, dy = endMm.y - startMm.y, length = Math.hypot(dx, dy)
    if (length < 220) continue
    const middle = { x: (startMm.x + endMm.x) * .5, y: (startMm.y + endMm.y) * .5 }
    const outside = linePoint(middle, { x: dy / length, y: -dx / length }, 90)
    if (pointInPolygonMm(outside, room.polygonMm) || protectedAt(outside)
      || entrances.some(door => pointDistance(middle, door.startMm, door.endMm) < 95)) continue
    rails.push({ startMm, endMm })
  }
  return rails
}

export function resolveWaterfronts(view: WorldViewV2, config: ResolvedRelationsConfigV2) {
  const records: DerivedRelationRecordV2[] = [], waterfronts: DerivedWaterfrontV2[] = []
  if (!config.enabled || !view.rooms.some(room => room.floorId === view.floor.id &&
      (room.bakedWaterGroup !== undefined || config.autoWaterfront && room.autoWaterfront !== false))) return { waterfronts, records }
  const regions = view.derivedRelations?.waterRegions ?? resolveWaterRelations(view, {
    ...config, autoWaterMerge: config.autoWaterfront || config.autoWaterMerge,
  }).waterRegions
  if (!regions.length) return { waterfronts, records }
  const hidden = new Set(view.layers?.filter(layer => !layer.visible).map(layer => layer.id))
  const exposed = (item: { floorId: string; layerId?: string; visibility?: string }) =>
    item.floorId === view.floor.id && (!item.layerId || !hidden.has(item.layerId))
    && (view.audience !== 'player' || item.visibility === undefined || item.visibility === 'public')
  const sourceGroups = new Map(view.terrainAreas.filter(area => area.floorId === view.floor.id)
    .map(area => [area.id, area.bakedWaterGroup]))
  const wetPieces = regions.filter(region => region.liquid === 'water' && region.floorId === view.floor.id).flatMap(region =>
    region.fragments.flatMap(fragment => fragment.polygons.map(polygon => ({ polygon, shape: clipWaterPolygon(polygon),
      bounds: waterBounds(polygon.outerMm), sourceId: fragment.sourceId, level: region.surfaceElevationMm, group: sourceGroups.get(fragment.sourceId) }))))
  const wetNearby = indexWaterBounds(wetPieces)
  const blockers: Obstruction[] = []
  const addBlocker = (polygon: WaterPolygonV2, low: number, high: number, roomId?: string) => {
    blockers.push({ polygon, shape: clipWaterPolygon(polygon), bounds: waterBounds(polygon.outerMm), low, high, roomId })
  }
  const rooms = view.rooms.filter(exposed).sort((a, b) => a.elevationMm - b.elevationMm || compareId(a.id, b.id))
  for (const room of rooms) addBlocker({ outerMm: room.polygonMm, holesMm: [] }, -Infinity, room.elevationMm + 1500, room.id)
  const masks = view.audience === 'player' ? view.privacyMasks : []
  for (const mask of masks) addBlocker(mask, -Infinity, Infinity)
  for (const path of view.paths.filter(exposed)) {
    const deck = measurePathDeckMm(path)
    if (!deck) continue
    const first = path.fromElevationMm ?? path.elevationMm, last = path.toElevationMm ?? path.elevationMm
    for (const [i, start] of deck.corners.slice(0, -1).entries()) {
      const end = deck.corners[i + 1]
      addBlocker({ outerMm: [start.left, end.left, end.right, start.right], holesMm: [] },
        Math.min(first, last) - 180, Math.max(first, last) + 1050)
    }
  }
  for (const area of view.terrainAreas.filter(exposed)) {
    if (area.kind === 'ground' && area.elevationMm > view.floor.elevationMm + 120) {
      addBlocker({ outerMm: area.polygonMm, holesMm: [] }, -Infinity, area.elevationMm)
    }
  }
  const nearbyBlockers = indexWaterBounds(blockers)
  const buildingFloor = new Map<string, number>()
  const wallsByRoom = new Map<string, WallV2[]>()
  for (const wall of view.walls.filter(exposed)) {
    if (wall.roomIds.length !== 1) continue
    const id = wall.roomIds[0], found = wallsByRoom.get(id)
    if (found) found.push(wall)
    else wallsByRoom.set(id, [wall])
  }
  const earlierDecks: Obstruction[] = []
  const foundations = new Map(view.derivedRelations?.foundations.map(foundation => [foundation.roomId, foundation.segments]))
  const roomStyle = new Map(view.buildings.map(building => [building.id, building.packId]))
  for (const room of rooms) {
    if (room.buildingId && !buildingFloor.has(room.buildingId)) buildingFloor.set(room.buildingId, room.elevationMm)
    const fixed = room.bakedWaterGroup !== undefined
    if (!fixed && (!config.autoWaterfront || room.autoWaterfront === false)) continue
    if (room.buildingId && room.elevationMm > buildingFloor.get(room.buildingId)!) continue
    const base = { outerMm: room.polygonMm, holesMm: [] }
    const bounds = waterBounds(room.polygonMm)
    const reach = { minX: bounds.minX - platformDepthMm, minY: bounds.minY - platformDepthMm,
      maxX: bounds.maxX + platformDepthMm, maxY: bounds.maxY + platformDepthMm }
    const wet = wetNearby(reach).filter(piece => piece.level <= room.elevationMm - minimumClearanceMm &&
      (!fixed || piece.group === room.bakedWaterGroup))
    if (!wet.length) continue
    const occupied = [...nearbyBlockers(reach), ...earlierDecks].filter(item => item.roomId !== room.id &&
      room.elevationMm >= item.low && room.elevationMm <= item.high)
    const platforms: WaterPolygonV2[] = [], entrances: WaterEdgeV2[] = []
    const steps: NonNullable<DerivedWaterfrontV2['steps']> = []
    for (const wall of (wallsByRoom.get(room.id) ?? []).sort((a, b) => compareId(a.id, b.id))) {
      for (const door of doorway(room, wall)) {
        const platform = platformForDoor(door, wet, occupied)
        if (!platform.length) continue
        platforms.push(...platform)
        entrances.push(door.threshold)
        steps.push(...doorstep(room, door, platform))
      }
    }
    const plans = platforms.map(clipWaterPolygon)
    const merged = plans.length ? waterPolygons(clipping.union(plans[0], ...plans.slice(1))) : []
    const footprints = [clipWaterPolygon(base), ...merged.map(clipWaterPolygon)]
    const wetted = clipping.intersection(footprints, wet.map(piece => piece.shape))
    if (!wetted.length) continue
    const protectedFoundation = (p: PointMm) => (foundations.get(room.id) ?? []).some(segment =>
      segment.topElevationMm > room.elevationMm - 260 && pointDistance(p, segment.startMm, segment.endMm) < 220)
    const protectedAt = (p: PointMm) => masks.some(mask => pointInResolvedMask(mask, p))
      || occupied.some(item => pointInWaterPolygon(p, item.polygon))
    const supports = supportsFor(waterPolygons(wetted), wet, point => !protectedAt(point) && !protectedFoundation(point))
    if (!supports.length && !merged.length) continue
    const sourceIds = [...new Set([...supports.map(part => part.waterSourceId),
      ...wet.filter(piece => clipping.intersection(wetted, piece.shape).length).map(piece => piece.sourceId)])].sort(compareId)
    const key = waterKey('waterfront-pier', [view.floor.id, room.id, sourceIds])
    const id = `derived:${key}`
    const rails = platformEdges(merged, entrances, room, protectedAt)
    waterfronts.push({ id, floorId: view.floor.id, roomId: room.id, sourceIds,
      packId: room.packId ?? (room.buildingId ? roomStyle.get(room.buildingId) : undefined),
      elevationMm: room.elevationMm, platforms: merged, supports, rails, entrances, ...(steps.length && { steps }) })
    records.push({ key, kind: 'waterfront-pier', entityId: id, sourceIds: [room.id, ...sourceIds], intentOwner: { kind: 'room', id: room.id } })
    for (const polygon of merged) earlierDecks.push({
      polygon, shape: clipWaterPolygon(polygon), bounds: waterBounds(polygon.outerMm), low: room.elevationMm - 180, high: room.elevationMm + 1100,
    })
  }
  return { waterfronts, records }
}
