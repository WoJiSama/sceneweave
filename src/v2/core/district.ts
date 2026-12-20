import { boundsOfPointsMm, ringsOverlap, wallsConflict } from './assembly-geometry.js'
import { pointInPolygonMm } from './audience.js'
import { mapBuildingOverridePositions } from './building-attributes.js'
import { translatePointMm } from './drawing.js'
import { sameJsonValue } from './safe-json.js'
import type { DistrictV2, Id, PathV2, PointMm, RoofSpecV2, StreetPatternV2, TerrainAreaV2, WallV2, WorldDocumentV2 } from './world.js'

export type DistrictEdit = Pick<DistrictV2, 'areaId' | 'kind' | 'side' | 'density' | 'seed' | 'roadId' | 'pattern' | 'generationPacks'> & {
  patternAssets?: WorldDocumentV2['assets']
  /** Only used to adopt the original hand-built street during the first application. */
  sourceStreet?: { roadId: Id; anchorMm: PointMm; roomIds: Id[]; propIds: Id[]; keepIds?: Id[] }
  polygonMm?: PointMm[]
  /** Extend along the existing bearings only when the author asks for a longer street. */
  extendRoad?: boolean
  /** Used during a road edit to compare the old and new frontages at a given lot. */
  previousRoad?: PathV2
}

/** Studio supplies the generator. Core owns validation, identity reservation and history. */
export type DistrictPlanner = (doc: WorldDocumentV2, edit: DistrictEdit, reserved: ReadonlySet<Id>) => WorldDocumentV2

/** Each generation category follows the map unless explicitly frozen by a migration. */
export function resolveDistrictGenerationPack(district: Pick<DistrictV2, 'generationPacks'>, kind: keyof NonNullable<DistrictV2['generationPacks']>, docPackId: string): string {
  return district.generationPacks?.[kind] ?? docPackId
}

export function streetPatternAssets(pattern: StreetPatternV2): Set<Id> {
  const ids = new Set<Id>()
  const props = [...pattern.scenery.map(p => p.prop), ...pattern.houses.flatMap(h => h.furniture)]
  for (const h of pattern.houses) if (h.floorTextureAssetId) ids.add(h.floorTextureAssetId)
  for (const p of props) for (const id of [p.textureAssetId, p.sideTextureAssetId, p.modelAssetId]) if (id) ids.add(id)
  return ids
}

function wallsByRoom(walls: WallV2[]) {
  const groups = new Map<Id, WallV2[]>()
  for (const wall of walls) for (const room of wall.roomIds) {
    const group = groups.get(room)
    if (group) group.push(wall)
    else groups.set(room, [wall])
  }
  return groups
}

/** Only ordinary edits arrive here. A generator explicitly supplies its next bindings. */
export function trackDistrictEdits(before: WorldDocumentV2, next: WorldDocumentV2): WorldDocumentV2 {
  if (!before.districts?.length || before.districts !== next.districts) return next
  const oldProps = new Map(before.props.map(p => [p.id, p]))
  const props = new Map(next.props.map(p => [p.id, p]))
  const oldRooms = new Map(before.rooms.map(r => [r.id, r]))
  const rooms = new Map(next.rooms.map(r => [r.id, r]))
  const oldBuildings = new Map(before.buildings.map(b => [b.id, b]))
  const buildings = new Map(next.buildings.map(b => [b.id, b]))
  const oldWalls = wallsByRoom(before.walls), walls = wallsByRoom(next.walls)
  const oldGround = new Map(before.terrainAreas.map(a => [a.id, a]))
  const newGround = new Map(next.terrainAreas.map(a => [a.id, a]))
  const occupants = [...next.props, ...next.lights]
  const occupied = new Set(occupants.map(p => p.roomId))
  const editedInteriors = new Set<Id>()
  if (before.props !== next.props || before.lights !== next.lights) {
    const prior = new Map([...before.props, ...before.lights].filter(p => p.roomId).map(p => [p.id, p]))
    for (const p of occupants) {
      const old = prior.get(p.id)
      prior.delete(p.id)
      if (!sameJsonValue(old, p)) {
        if (old?.roomId) editedInteriors.add(old.roomId)
        if (p.roomId) editedInteriors.add(p.roomId)
      }
    }
    for (const p of prior.values()) if (p.roomId) editedInteriors.add(p.roomId)
  }
  const added = next.props.filter(p => !oldProps.has(p.id) && !p.token && !p.roomId)
  const attached = new Set<Id>()
  const districts = before.districts.flatMap(district => {
    const ground = next.terrainAreas.find(a => a.kind === 'ground' && a.id === district.areaId && a.floorId === district.floorId)
    if (!ground) return []
    const roadId = next.paths.some(p => p.id === district.roadId && p.floorId === ground.floorId && p.kind === 'road')
      ? district.roadId : undefined
    const members = district.members.filter(m => {
      if (!m.slot.startsWith('manual:')) return true
      const prop = m.entityId && props.get(m.entityId)
      return prop && !prop.roomId && prop.floorId === ground.floorId && (prop === oldProps.get(prop.id) ||
        pointInPolygonMm(prop.positionMm, ground.polygonMm))
    }).map(member => {
      const id = member.entityId
      if (!id) return member
      if (member.kind === 'yard') {
        const yard = newGround.get(id)
        if (!yard || yard.kind !== 'ground' || yard.floorId !== ground.floorId) {
          return { kind: member.kind, slot: member.slot, clearedId: yard ? undefined : id }
        }
        return !member.pinned && !sameJsonValue(oldGround.get(id), yard) ? { ...member, pinned: true } : member
      }
      const prop = member.kind === 'prop'
      const current = prop ? props.get(id) : rooms.get(id)
      if (!current || current.floorId !== ground.floorId) {
        return { kind: member.kind, slot: member.slot, clearedId: current ? undefined : id }
      }
      if (member.pinned) return member
      const building = rooms.get(id)?.buildingId
      const changed = prop ? !sameJsonValue(oldProps.get(id), current)
        : (member.slot.startsWith('street:') ? editedInteriors.has(id) : occupied.has(id))
          || !sameJsonValue(oldRooms.get(id), current) || !sameJsonValue(oldWalls.get(id), walls.get(id))
          || (building && !sameJsonValue(oldBuildings.get(building), buildings.get(building)))
      return changed ? { ...member, pinned: true } : member
    })
    // Hand-placed scenery travels with its patch. It is never a candidate for automatic removal.
    for (const p of added) if (p.floorId === ground.floorId && p.layerId === ground.layerId &&
      !attached.has(p.id) && p.id.length <= 150 && pointInPolygonMm(p.positionMm, ground.polygonMm)) {
      members.push({ kind: 'prop', slot: 'manual:' + p.id, entityId: p.id, pinned: true })
      attached.add(p.id)
    }
    return [{ ...district, roadId, roadAnchorMm: roadId ? district.roadAnchorMm : undefined, members }]
  })
  return { ...next, districts }
}

/** Moving an entire patch is a rigid translation, so all IDs and door offsets remain unchanged. */
export function translateDistrict(doc: WorldDocumentV2, district: DistrictV2, offset: PointMm): WorldDocumentV2 {
  const move = (p: PointMm) => translatePointMm(p, offset)
  const roof = (r: RoofSpecV2) => r.chimneyPositionMm ? { ...r, chimneyPositionMm: move(r.chimneyPositionMm) } : r
  const members = new Set(district.members.flatMap(m => m.entityId ? [m.entityId] : []))
  const onFloor = (item: { floorId: Id }) => item.floorId === district.floorId
  if (district.roadId && doc.districts?.some(d => d !== district && d.roadId === district.roadId)) {
    throw new Error('这条道路被多个地区共用。')
  }
  const otherRooms = doc.rooms.filter(r => onFloor(r) && !members.has(r.id))
  const otherWalls = doc.walls.filter(w => onFloor(w) && !w.roomIds.some(id => members.has(id)))
  const rooms = doc.rooms.map(room => {
    if (!members.has(room.id)) return room
    const polygonMm = room.polygonMm.map(move)
    if (otherRooms.some(r => ringsOverlap(polygonMm, r.polygonMm)) ||
      doc.privacyMasks.some(mask => onFloor(mask) && ringsOverlap(mask.polygonMm, polygonMm))) {
      throw new Error('落点已有房间或隐私遮罩。')
    }
    return { ...room, polygonMm, ...(room.frontage && { frontage: { ...room.frontage, roof: roof(room.frontage.roof) } }),
      ...(room.tower && { tower: { ...room.tower, centerMm: move(room.tower.centerMm) } }) }
  })
  const walls = doc.walls.map(w => {
    if (!w.roomIds.some(id => members.has(id))) return w
    const moved = { ...w, startMm: move(w.startMm), endMm: move(w.endMm) }
    if (!w.roomIds.every(id => members.has(id)) || otherWalls.some(other => wallsConflict(other, moved) || wallsConflict(moved, other))) {
      throw new Error('地区存在外部共享墙或落点冲突。')
    }
    return moved
  })
  const moveObject = <T extends { id: Id; roomId?: Id; positionMm: PointMm }>(item: T) =>
    members.has(item.id) || item.roomId && members.has(item.roomId) ? { ...item, positionMm: move(item.positionMm) } : item
  return {
    ...doc, rooms, walls, props: doc.props.map(moveObject), lights: doc.lights.map(moveObject),
    terrainAreas: doc.terrainAreas.map(a => members.has(a.id) ? { ...a, polygonMm: a.polygonMm.map(move) } : a),
    buildings: doc.buildings.map(b => b.roomIds.some(id => members.has(id)) ? { ...b, roof: roof(b.roof),
      ...(b.profile && { profile: mapBuildingOverridePositions(b.profile, move) }) } : b),
    paths: doc.paths.map(p => p.id === district.roadId ? { ...p, centerlineMm: p.centerlineMm.map(move) } : p),
    districts: doc.districts!.map(d => d !== district ? d : { ...d, anchorMm: move(d.anchorMm),
      roadAnchorMm: d.roadAnchorMm && move(d.roadAnchorMm) }),
  }
}

/** Both the vacated and the new footprint can affect adjacent vegetation. */
function changedFootprints(before: WorldDocumentV2, next: WorldDocumentV2) {
  const collect = (doc: WorldDocumentV2) => new Map<string, PathV2 | TerrainAreaV2>([
    ...doc.paths, ...doc.terrainAreas.filter(a => a.kind === 'water'),
  ].map(item => [item.id, item]))
  const a = collect(before), b = collect(next)
  const changed = [...new Set([...a.keys(), ...b.keys()])].flatMap(id => {
    const from = a.get(id), to = b.get(id)
    return sameJsonValue(from, to) ? [] : [from, to]
  })
  return changed.flatMap(item => {
    if (!item) return []
    const path = 'centerlineMm' in item
    const bounds = boundsOfPointsMm(path ? item.centerlineMm : item.polygonMm)
    // Allow for mitered paths, the shoulder and the clearance at the water's edge.
    const pad = path ? item.widthMm + 1000 : 500
    return bounds ? [{ floorId: item.floorId, x: bounds.x - pad, y: bounds.y - pad,
      right: bounds.x + bounds.width + pad, bottom: bounds.y + bounds.height + pad }] : []
  })
}

/** Geometry edits and generated content form a single undo step. */
export function refreshDistricts(
  before: WorldDocumentV2, next: WorldDocumentV2, reserved: ReadonlySet<Id>, planner?: DistrictPlanner,
) {
  if (!before.districts?.length || next.districts !== before.districts) return next
  const tracked = trackDistrictEdits(before, next)
  if (before.paths === next.paths && before.terrainAreas === next.terrainAreas) return tracked
  const changes = changedFootprints(before, next)
  const locked = new Set(next.layers?.filter(layer => layer.locked).map(layer => layer.id))
  let doc = tracked
  for (const district of tracked.districts ?? []) {
    const area = next.terrainAreas.find(a => a.id === district.areaId)!
    const old = before.terrainAreas.find(a => a.id === area.id)!
    const reshaped = !sameJsonValue(old.polygonMm, area.polygonMm)
    const previousRoad = district.roadId ? before.paths.find(p => p.id === district.roadId) : undefined
    const road = previousRoad && next.paths.find(p => p.id === district.roadId)
    if ((area.layerId && locked.has(area.layerId)) || (road?.layerId && locked.has(road.layerId))) continue
    const changedRoad = road && (previousRoad.widthMm !== road.widthMm ||
      !sameJsonValue(previousRoad.centerlineMm, road.centerlineMm))
    if (!reshaped && !changedRoad) {
      const b = boundsOfPointsMm(area.polygonMm)!
      if (!changes.some(c => c.floorId === area.floorId && c.right >= b.x && c.bottom >= b.y &&
        c.x <= b.x + b.width && c.y <= b.y + b.height)) continue
    }
    if (!planner) {
      if (reshaped || changedRoad) throw new Error('调整地区边界需要地区规划器。')
      continue
    }
    if (district.kind === 'village' && !district.roadId) continue
    // The planner compares the old and new borders when deciding which end of a street can grow.
    if (reshaped) doc = { ...doc, terrainAreas: doc.terrainAreas.map(a =>
      a.id === area.id ? { ...a, polygonMm: old.polygonMm } : a) }
    doc = planner(doc, { ...district, polygonMm: area.polygonMm, extendRoad: reshaped,
      previousRoad: changedRoad ? previousRoad : undefined }, reserved)
  }
  return doc
}
