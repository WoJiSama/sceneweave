import { boundsOfPointsMm, ringsOverlap, wallsConflict } from './assembly-geometry.js'
import { pointInPolygonMm } from './audience.js'
import { mapBuildingOverridePositions } from './building-attributes.js'
import { transformFluidSettingsMm } from './fluid.js'
import { translatePointMm } from './drawing.js'
import { getTokenFootprintMm } from './map-token.js'
import { sameJsonValue } from './safe-json.js'
import { getTacticalGrid } from './tactical-grid.js'
import type { DistrictMemberV2, TerrainAreaV2, DistrictV2, Id, PathV2, PointMm, PropV2, RoofSpecV2, StreetPatternV2, WallV2, WorldDocumentV2 } from './world.js'

/** Older maps encoded forest role only in the canopy. Imported members retain their own semantics. */
export function districtForestRole(district: DistrictV2, props: ReadonlyMap<Id, PropV2>): 'solid' | 'backdrop' {
  if (district.forestRole) return district.forestRole
  let pinnedSolid = false, generatedBackdrop = false
  for (const m of district.members) {
    if (!m.entityId || m.originKey || !m.slot.startsWith('tree:')) continue
    const p = props.get(m.entityId)
    if (p?.layer !== 'canopy' || p.visibility !== 'public') continue
    if (m.pinned) pinnedSolid ||= !p.publicBackdrop && !p.isDecoration
    else if (p.publicBackdrop) generatedBackdrop = true
    else return 'solid'
  }
  return pinnedSolid && !generatedBackdrop ? 'solid' : 'backdrop'
}

/** Logical outlines never create a second physical surface or island. */
export function districtGround(doc: WorldDocumentV2, district: DistrictV2): TerrainAreaV2 | undefined {
  const { areaId, floorId, domain } = district
  if (domain?.kind !== 'outline') return doc.terrainAreas.find(a => a.id === areaId && a.floorId === floorId && a.kind === 'ground')
  const floor = doc.floors.find(f => f.id === floorId)
  if (!floor) return undefined
  return { id: areaId, floorId, kind: 'ground', polygonMm: domain.polygonMm, material: 'ground-grass', priority: 0,
    visibility: domain.visibility ?? 'public', layerId: domain.layerId, spaceId: domain.spaceId,
    elevationMm: domain.elevationMm ?? floor.elevationMm }
}

/** A seam stays put when collinear vertices are inserted or removed. */
export function edgeOnRing([a, b]: [PointMm, PointMm], ring: PointMm[]): boolean {
  const axis = a.x === b.x ? 'y' : 'x'
  const lo = Math.min(a[axis], b[axis]), hi = Math.max(a[axis], b[axis])
  const dx = BigInt(b.x) - BigInt(a.x), dy = BigInt(b.y) - BigInt(a.y)
  const aligned = (p: PointMm) => dx * (BigInt(p.y) - BigInt(a.y)) === dy * (BigInt(p.x) - BigInt(a.x))
  let coverage = 0
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length]
    const length = Math.min(hi, Math.max(p[axis], q[axis])) - Math.max(lo, Math.min(p[axis], q[axis]))
    if (length > 0 && aligned(p) && aligned(q)) coverage += length
  }
  return coverage === hi - lo
}

export function seamIntact(doc: WorldDocumentV2, area: TerrainAreaV2, edge: [PointMm, PointMm]) {
  const neighbor = (a: TerrainAreaV2 | undefined) => a && a.id !== area.id && a.floorId === area.floorId &&
    a.kind === 'ground' && a.visibility === area.visibility && a.spaceId === area.spaceId && edgeOnRing(edge, a.polygonMm)
  return edgeOnRing(edge, area.polygonMm) && (doc.terrainAreas.some(neighbor) ||
    doc.districts?.some(d => d.domain?.kind === 'outline' && neighbor(districtGround(doc, d))))
}

export function pinMember(member: DistrictMemberV2): DistrictMemberV2 {
  const { seamHeld: _held, seamEdgeMm: _edge, ...rest } = member
  return { ...rest, pinned: true }
}

export type DistrictEdit = Pick<DistrictV2, 'areaId' | 'kind' | 'side' | 'density' | 'seed' | 'roadId' | 'pattern' | 'generationPacks' | 'waterForm' | 'plateauHeightMm'> & {
  /** Explicit role changes override an existing forest's saved role. */
  forestRole?: 'backdrop' | 'solid'
  patternAssets?: WorldDocumentV2['assets']
  /** Only used to adopt the original hand-built street during the first application. */
  sourceStreet?: { roadId: Id; anchorMm: PointMm; roomIds: Id[]; propIds: Id[]; keepIds?: Id[] }
  polygonMm?: PointMm[]
  /** Transient, targeted regrowth. Existing members, buildings and roads stay untouched. */
  regrow?: { slots: string[] } | { regions: PointMm[][] }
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
  const oldSurfaces = new Map([...before.terrainAreas, ...before.escarpments ?? [], ...before.paths].map(a => [a.id, a]))
  const newSurfaces = {
    terrain: newGround,
    escarpment: new Map(next.escarpments?.map(a => [a.id, a])),
    path: new Map(next.paths.map(a => [a.id, a])),
  }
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
    const ground = districtGround(next, district)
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
      if (member.kind === 'terrain' || member.kind === 'escarpment' || member.kind === 'path') {
        const current = newSurfaces[member.kind].get(id)
        const previous = oldSurfaces.get(id)
        if (!current || current.floorId !== ground.floorId) {
          const points = previous && ('guideMm' in previous ? previous.guideMm :
            'centerlineMm' in previous ? previous.centerlineMm : previous.polygonMm)
          const { pinned: _pinned, entityId: _id, ...binding } = member
          return { ...binding, clearedId: current ? undefined : id, clearedAnchorMm: points?.[0] }
        }
        return !member.pinned && !sameJsonValue(previous, current) ? pinMember(member) : member
      }
      const prop = member.kind === 'prop'
      const current = prop ? props.get(id) : rooms.get(id)
      if (!current || current.floorId !== ground.floorId) {
        return { kind: member.kind, slot: member.slot, clearedId: current ? undefined : id,
          ...(member.originKey && { originKey: member.originKey }),
          ...(prop && oldProps.has(id) && { clearedAnchorMm: oldProps.get(id)!.positionMm }) }
      }
      if (member.pinned) return member
      const building = rooms.get(id)?.buildingId
      const changed = prop ? !sameJsonValue(oldProps.get(id), current)
        : (member.slot.startsWith('street:') ? editedInteriors.has(id) : occupied.has(id))
          || !sameJsonValue(oldRooms.get(id), current) || !sameJsonValue(oldWalls.get(id), walls.get(id))
          || (building && !sameJsonValue(oldBuildings.get(building), buildings.get(building)))
      return changed ? pinMember(member) : member
    })
    // Hand-placed scenery travels with its patch. It is never a candidate for automatic removal.
    for (const p of added) if (p.floorId === ground.floorId && p.layerId === ground.layerId &&
      !attached.has(p.id) && p.id.length <= 150 && pointInPolygonMm(p.positionMm, ground.polygonMm)) {
      members.push({ kind: 'prop', slot: 'manual:' + p.id, entityId: p.id, pinned: true })
      attached.add(p.id)
    }
    if (roadId === district.roadId && members.length === district.members.length &&
      members.every((m, i) => m === district.members[i])) return [district]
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
    terrainAreas: doc.terrainAreas.map(a => members.has(a.id) ? { ...a, polygonMm: a.polygonMm.map(move),
      ...(a.fluid && { fluid: transformFluidSettingsMm(a.fluid, move) }) } : a),
    ...(doc.escarpments && { escarpments: doc.escarpments.map(c => members.has(c.id) ? { ...c, guideMm: c.guideMm.map(move) } : c) }),
    buildings: doc.buildings.map(b => b.roomIds.some(id => members.has(id)) ? { ...b, roof: roof(b.roof),
      ...(b.profile && { profile: mapBuildingOverridePositions(b.profile, move) }) } : b),
    paths: doc.paths.map(p => (p.id === district.roadId || members.has(p.id)) ? { ...p, centerlineMm: p.centerlineMm.map(move) } : p),
    districts: doc.districts!.map(d => d !== district ? d : { ...d, anchorMm: move(d.anchorMm),
      ...(d.domain?.kind === 'outline' && { domain: { ...d.domain, polygonMm: d.domain.polygonMm.map(move) } }),
      members: d.members.map((m): DistrictMemberV2 => ({
        ...m, ...(m.clearedAnchorMm && { clearedAnchorMm: move(m.clearedAnchorMm) }),
        ...(m.seamEdgeMm && { seamEdgeMm: [move(m.seamEdgeMm[0]), move(m.seamEdgeMm[1])] }),
      })),
      roadAnchorMm: d.roadAnchorMm && move(d.roadAnchorMm) }),
  }
}

/** Both the vacated and the new footprint can affect adjacent vegetation. */
function changedFootprints(before: WorldDocumentV2, next: WorldDocumentV2) {
  type Item = { id: Id; floorId: Id }
  const changes: { floorId: Id; owner?: Id; x: number; y: number; right: number; bottom: number }[] = []
  function add(item: Item, points: PointMm[], pad: number, owner?: Id) {
    const b = boundsOfPointsMm(points)
    if (b) changes.push({ floorId: item.floorId, owner, x: b.x - pad, y: b.y - pad,
      right: b.x + b.width + pad, bottom: b.y + b.height + pad })
  }
  function diff<T extends Item>(old: T[], current: T[], visit: (item: T, doc: WorldDocumentV2) => void,
    affected?: (item: T) => boolean) {
    if (old === current && !affected) return
    const prior = new Map(old.map(item => [item.id, item]))
    for (const item of current) {
      const from = prior.get(item.id)
      prior.delete(item.id)
      if (sameJsonValue(from, item) && !affected?.(item)) continue
      if (from) visit(from, before)
      visit(item, next)
    }
    for (const item of prior.values()) visit(item, before)
  }
  // Broad phase only. The planner compares the exact projected obstacles, including derived paths.
  diff(before.paths, next.paths, p => add(p, p.centerlineMm, p.widthMm + 1000))
  diff(before.terrainAreas, next.terrainAreas, a => {
    if (a.kind === 'water') add(a, a.polygonMm, 500)
  })
  diff(before.privacyMasks, next.privacyMasks, m => add(m, m.polygonMm, 150))
  diff(before.walls, next.walls, w => add(w, [w.startMm, w.endMm], w.thicknessMm / 2 + 900,
    w.roomIds.length === 1 ? w.roomIds[0] : undefined))
  if (before.rooms !== next.rooms || before.buildings !== next.buildings) {
    const roofs = (doc: WorldDocumentV2) => new Map(doc.buildings.map(b => [b.id, b.roof]))
    const old = roofs(before), current = roofs(next)
    diff(before.rooms, next.rooms, (room, doc) => {
      const roof = room.frontage?.roof ?? (room.buildingId ? (doc === before ? old : current).get(room.buildingId) : undefined)
      add(room, room.polygonMm, 2 * (roof?.overhangMm ?? 0) + 500, room.id)
    }, room => !!room.buildingId && !sameJsonValue(old.get(room.buildingId), current.get(room.buildingId)))
  }
  const gridChanged = !sameJsonValue(before.grid, next.grid)
  diff(before.props, next.props, (prop, doc) => {
    const { width, depth } = prop.token ? getTokenFootprintMm(prop.token, getTacticalGrid(doc)) : prop.sizeMm
    let radius = Math.hypot(width, depth) * (prop.token ? 1 : prop.scale ?? 1) / 2
    for (const line of prop.sightlineSegmentsMm ?? []) for (const p of line) {
      radius = Math.max(radius, Math.hypot(p.x, p.y) * (prop.scale ?? 1))
    }
    add(prop, [prop.positionMm], radius + 550, prop.roomId ?? prop.id)
  }, gridChanged ? p => !!p.token : undefined)
  return changes
}

/** Geometry edits and generated content form a single undo step. */
export function refreshDistricts(
  before: WorldDocumentV2, next: WorldDocumentV2, reserved: ReadonlySet<Id>, planner?: DistrictPlanner,
) {
  if (!before.districts?.length || next.districts !== before.districts) return next
  const tracked = trackDistrictEdits(before, next)
  const changedWaterLevel = before.environment.globalWaterLevelMm !== next.environment.globalWaterLevelMm
  const priorFields = new Map(before.floors.map(f => [f.id, f.heightfield]))
  const changedFields = new Set(next.floors.filter(f => priorFields.get(f.id) !== f.heightfield).map(f => f.id))
  if (!changedWaterLevel && !changedFields.size && before.escarpments === next.escarpments && before.paths === next.paths && before.terrainAreas === next.terrainAreas && before.rooms === next.rooms &&
    before.walls === next.walls && before.props === next.props && before.buildings === next.buildings &&
    before.privacyMasks === next.privacyMasks && before.grid === next.grid) return tracked
  const changes = changedFootprints(before, next)
  const locked = new Set(next.layers?.filter(layer => layer.locked).map(layer => layer.id))
  let doc = tracked
  for (const district of tracked.districts ?? []) {
    const area = districtGround(next, district)!
    const old = districtGround(before, district)!
    const reshaped = !sameJsonValue(old.polygonMm, area.polygonMm)
    const changedSurface = old.visibility !== area.visibility || old.elevationMm !== area.elevationMm || old.layerId !== area.layerId
    const previousRoad = district.roadId ? before.paths.find(p => p.id === district.roadId) : undefined
    const road = previousRoad && next.paths.find(p => p.id === district.roadId)
    if ((area.layerId && locked.has(area.layerId)) || (road?.layerId && locked.has(road.layerId))) continue
    const changedRoad = road && (previousRoad.widthMm !== road.widthMm ||
      !sameJsonValue(previousRoad.centerlineMm, road.centerlineMm))
    // Re-evaluate automatic water in the same command as a terrain edit.
    // Never replace a hand-edited shoreline or a manually removed surface.
    const changedRelief = district.kind === 'water' && (district.waterForm ?? 'auto') === 'auto'
      && district.members.some(m => m.slot === 'eco:water:surface:0' && m.entityId && !m.pinned)
      && (changedWaterLevel || changedFields.has(area.floorId) || before.escarpments !== next.escarpments
        || before.terrainAreas !== next.terrainAreas)
    if (!reshaped && !changedRoad && !changedSurface && !changedRelief &&
      !district.members.some(m => m.seamEdgeMm && !seamIntact(next, area, m.seamEdgeMm))) {
      const b = boundsOfPointsMm(area.polygonMm)!
      // Editing a house or its furnishings must not regenerate the same street around it.
      const own = district.kind === 'village' ? new Set(district.members.map(m => m.entityId)) : undefined
      if (!changes.some(c => !(c.owner && own?.has(c.owner)) && c.floorId === area.floorId && c.right >= b.x && c.bottom >= b.y &&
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
