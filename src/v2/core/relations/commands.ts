import polygonClipping, { type Polygon } from 'polygon-clipping'
import { cleanPointsMm, isSimpleRingMm, MIN_POLYGON_AREA_MM2, roundPointMm } from '../drawing.js'
import { sameJsonValue } from '../safe-json.js'
import {
  addRoomWithSharedWalls,
  clampOpeningOnWall,
  createWorldIdAllocator,
  distancePointToSegmentMm,
  removeRoomFromTopology,
  WALL_SNAP_MM,
  wallLengthMm,
  worldEntityIds,
} from '../topology.js'
import type {
  Id,
  OpeningV2,
  PathV2,
  PointMm,
  RoomV2,
  WallV2,
  WorldDocumentV2,
  WorldViewV2,
} from '../world.js'
import type {
  AutoArchIntentV2,
  AutoBridgeIntentV2,
  AutoDoorIntentV2,
  AutoStairIntentV2,
  DerivedRelationRecordV2,
  RoomFusionModeV2,
  WorldRelationsConfigV2,
} from './types.js'

const MIN_WALL_ALIGNMENT = Math.cos(5 * Math.PI / 180)

export type RelationEntityRef = { kind: 'room' | 'wall' | 'path'; id: Id }

export type RoomAutoRelationsPatch = {
  autoDoor?: boolean | null
  autoWaterfront?: boolean | null
  fusionMode?: RoomFusionModeV2 | null
}

export type WallAutoRelationsPatch = {
  autoArchway?: boolean | null
  autoWallClip?: boolean | null
}

export type PathAutoRelationsPatch = {
  autoBridge?: boolean | null
  autoStairs?: boolean | null
}

export type EntityAutoRelationsPatch =
  | RoomAutoRelationsPatch
  | WallAutoRelationsPatch
  | PathAutoRelationsPatch

export type DerivedStyleSlot = 'door' | 'arch' | 'bridge' | 'stairs'

export type DerivedStyleIntentPatch =
  | Partial<AutoDoorIntentV2>
  | Partial<AutoArchIntentV2>
  | Partial<AutoBridgeIntentV2>
  | Partial<AutoStairIntentV2>

export type UnpinEntityRef =
  | { kind: 'opening'; wallId: Id; id: Id }
  | { kind: 'path'; id: Id }

function isLocked(doc: Pick<WorldDocumentV2, 'layers'>, layerId?: Id): boolean {
  return layerId !== undefined && !!doc.layers?.some(layer => layer.id === layerId && layer.locked)
}

function canAssignLayerId(doc: Pick<WorldDocumentV2, 'layers'>, layerId?: Id): boolean {
  return layerId === undefined || (!!doc.layers?.some(layer => layer.id === layerId) && !isLocked(doc, layerId))
}

function appendPinnedKey(existing: readonly string[] | undefined, key: string): string[] {
  if (!key) return existing ? [...existing] : []
  if (existing?.includes(key)) return [...existing]
  return existing ? [...existing, key] : [key]
}

function unitDir(start: PointMm, end: PointMm): { ux: number; uy: number; length: number } {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const length = Math.hypot(dx, dy)
  return length > 0 ? { ux: dx / length, uy: dy / length, length } : { ux: 0, uy: 0, length: 0 }
}

export function openingWorldCenter(wall: Pick<WallV2, 'startMm' | 'endMm'>, centerOffsetMm: number): PointMm | null {
  const length = wallLengthMm(wall)
  if (length <= 0) return null
  const t = centerOffsetMm / length
  return {
    x: wall.startMm.x + (wall.endMm.x - wall.startMm.x) * t,
    y: wall.startMm.y + (wall.endMm.y - wall.startMm.y) * t,
  }
}

function findMatchingWallInDoc(
  doc: WorldDocumentV2,
  viewWall: WallV2,
  worldCenter: PointMm,
): WallV2 | undefined {
  const exact = doc.walls.find(w => w.id === viewWall.id)
  if (exact) return exact
  const viewDir = unitDir(viewWall.startMm, viewWall.endMm)
  if (viewDir.length <= 0) return undefined

  let best: { wall: WallV2; distMm: number } | undefined
  for (const candidate of doc.walls) {
    if (candidate.floorId !== viewWall.floorId) continue
    const candDir = unitDir(candidate.startMm, candidate.endMm)
    if (candDir.length <= 0) continue
    const alignment = Math.abs(viewDir.ux * candDir.ux + viewDir.uy * candDir.uy)
    if (alignment < MIN_WALL_ALIGNMENT) continue
    const proj = distancePointToSegmentMm(worldCenter, candidate.startMm, candidate.endMm)
    if (proj.distMm > WALL_SNAP_MM) continue
    if (!best || proj.distMm < best.distMm) best = { wall: candidate, distMm: proj.distMm }
  }
  return best?.wall
}

function isOpeningRelationRecord(record: DerivedRelationRecordV2): boolean {
  if (record.kind === 'room-road-door' || record.kind === 'path-wall-archway') return true
  return record.kind === 'room-room-fusion' && record.wallId !== undefined
}

function isPathRelationRecord(record: DerivedRelationRecordV2): boolean {
  return record.kind === 'path-water-bridge'
    || record.kind === 'path-water-jetty'
    || record.kind === 'path-slope-stairs'
}

export function applySetWorldRelations(
  doc: WorldDocumentV2,
  patch: Partial<WorldRelationsConfigV2> | null,
): WorldDocumentV2 | null {
  if (patch === null) {
    if (doc.relations === undefined) return null
    const next = { ...doc }
    delete next.relations
    return next
  }
  const merged: Record<string, unknown> = {
    enabled: doc.relations?.enabled ?? false,
    ...doc.relations,
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined && key !== 'enabled') delete merged[key]
    else if (value !== undefined) merged[key] = value
  }
  if (patch.enabled === false && merged.spatialVersion) merged.districtCrossings = false
  if (patch.enabled === true) delete merged.districtCrossings
  return { ...doc, relations: merged as unknown as WorldRelationsConfigV2 }
}

export function applySetRoomFusionMode(
  doc: WorldDocumentV2,
  roomId: Id,
  mode: RoomFusionModeV2 | null,
): WorldDocumentV2 | null {
  const index = doc.rooms.findIndex(room => room.id === roomId)
  if (index < 0) return null
  const room = doc.rooms[index]
  if (isLocked(doc, room.layerId)) return null
  const next: RoomV2 = { ...room }
  if (mode === null) delete next.fusionMode
  else next.fusionMode = mode
  return { ...doc, rooms: doc.rooms.with(index, next) }
}

export function applySetEntityAutoRelations(
  doc: WorldDocumentV2,
  ref: RelationEntityRef,
  patch: EntityAutoRelationsPatch,
): WorldDocumentV2 | null {
  if (ref.kind === 'room') {
    const index = doc.rooms.findIndex(room => room.id === ref.id)
    if (index < 0) return null
    const room = doc.rooms[index]
    if (isLocked(doc, room.layerId)) return null
    const next: RoomV2 = { ...room }
    const p = patch as RoomAutoRelationsPatch
    if (Object.hasOwn(p, 'autoWaterfront')) {
      if (p.autoWaterfront == null) delete next.autoWaterfront
      else next.autoWaterfront = p.autoWaterfront
    }
    if (Object.hasOwn(p, 'autoDoor')) {
      if (p.autoDoor == null) delete next.autoDoor
      else next.autoDoor = p.autoDoor
    }
    if (Object.hasOwn(p, 'fusionMode')) {
      if (p.fusionMode == null) delete next.fusionMode
      else next.fusionMode = p.fusionMode
    }
    return { ...doc, rooms: doc.rooms.with(index, next) }
  }
  if (ref.kind === 'wall') {
    const index = doc.walls.findIndex(wall => wall.id === ref.id)
    if (index < 0) return null
    const wall = doc.walls[index]
    if (isLocked(doc, wall.layerId)) return null
    const next: WallV2 = { ...wall }
    const p = patch as WallAutoRelationsPatch
    if (Object.hasOwn(p, 'autoArchway')) {
      if (p.autoArchway == null) delete next.autoArchway
      else next.autoArchway = p.autoArchway
    }
    if (Object.hasOwn(p, 'autoWallClip')) {
      if (p.autoWallClip == null) delete next.autoWallClip
      else next.autoWallClip = p.autoWallClip
    }
    return { ...doc, walls: doc.walls.with(index, next) }
  }
  if (ref.kind === 'path') {
    const index = doc.paths.findIndex(path => path.id === ref.id)
    if (index < 0) return null
    const path = doc.paths[index]
    if (isLocked(doc, path.layerId)) return null
    const next: PathV2 = { ...path }
    const p = patch as PathAutoRelationsPatch
    if (Object.hasOwn(p, 'autoBridge')) {
      if (p.autoBridge == null) delete next.autoBridge
      else next.autoBridge = p.autoBridge
    }
    if (Object.hasOwn(p, 'autoStairs')) {
      if (p.autoStairs == null) delete next.autoStairs
      else next.autoStairs = p.autoStairs
    }
    return { ...doc, paths: doc.paths.with(index, next) }
  }
  return null
}

function mergeIntentObject(
  current: Record<string, unknown> | undefined,
  patch: Record<string, unknown> | null,
): Record<string, unknown> | undefined {
  if (patch === null) return undefined
  const merged: Record<string, unknown> = current ? { ...current } : {}
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete merged[key]
    else merged[key] = value
  }
  return Object.keys(merged).length ? merged : undefined
}

export function applyUpdateDerivedStyleIntent(
  doc: WorldDocumentV2,
  owner: DerivedRelationRecordV2['intentOwner'],
  slot: DerivedStyleSlot,
  patch: DerivedStyleIntentPatch | null,
): WorldDocumentV2 | null {
  const rawPatch = patch === null ? null : (patch as Record<string, unknown>)

  if (owner.kind === 'room' && slot === 'door') {
    const index = doc.rooms.findIndex(room => room.id === owner.id)
    if (index < 0) return null
    const room = doc.rooms[index]
    if (isLocked(doc, room.layerId)) return null
    const nextIntent = mergeIntentObject(room.autoDoorIntent as Record<string, unknown> | undefined, rawPatch)
    const next: RoomV2 = { ...room }
    if (nextIntent === undefined) delete next.autoDoorIntent
    else next.autoDoorIntent = nextIntent as AutoDoorIntentV2
    return { ...doc, rooms: doc.rooms.with(index, next) }
  }

  if (owner.kind === 'wall' && slot === 'arch') {
    const index = doc.walls.findIndex(wall => wall.id === owner.id)
    if (index < 0) return null
    const wall = doc.walls[index]
    if (isLocked(doc, wall.layerId)) return null
    const nextIntent = mergeIntentObject(wall.autoArchIntent as Record<string, unknown> | undefined, rawPatch)
    const next: WallV2 = { ...wall }
    if (nextIntent === undefined) delete next.autoArchIntent
    else next.autoArchIntent = nextIntent as AutoArchIntentV2
    return { ...doc, walls: doc.walls.with(index, next) }
  }

  if (owner.kind === 'path' && slot === 'bridge') {
    const index = doc.paths.findIndex(path => path.id === owner.id)
    if (index < 0) return null
    const path = doc.paths[index]
    if (isLocked(doc, path.layerId)) return null
    const nextIntent = mergeIntentObject(path.autoBridgeIntent as Record<string, unknown> | undefined, rawPatch)
    const next: PathV2 = { ...path }
    if (nextIntent === undefined) delete next.autoBridgeIntent
    else next.autoBridgeIntent = nextIntent as AutoBridgeIntentV2
    return { ...doc, paths: doc.paths.with(index, next) }
  }

  if (owner.kind === 'path' && slot === 'stairs') {
    const index = doc.paths.findIndex(path => path.id === owner.id)
    if (index < 0) return null
    const path = doc.paths[index]
    if (isLocked(doc, path.layerId)) return null
    const nextIntent = mergeIntentObject(path.autoStairIntent as Record<string, unknown> | undefined, rawPatch)
    const next: PathV2 = { ...path }
    if (nextIntent === undefined) delete next.autoStairIntent
    else next.autoStairIntent = nextIntent as AutoStairIntentV2
    return { ...doc, paths: doc.paths.with(index, next) }
  }

  return null
}

/** Compare the actual opening or span, including its source provenance. A
 * stable relation key alone can survive a wall move or a different crossing. */
export function sameDerivedPlacement(record: DerivedRelationRecordV2, source: WorldViewV2, target: WorldViewV2): boolean {
  if (source.sourceId !== target.sourceId || source.floor.id !== target.floor.id) return false
  const matches = (view: WorldViewV2) => view.derivedRelations?.records.some(r => r.key === record.key && sameJsonValue(r, record))
  if (!matches(source) || !matches(target)) return false
  const placement = (view: WorldViewV2) => {
    if (isOpeningRelationRecord(record)) {
      const wall = view.walls.find(w => w.id === record.wallId)
      const opening = wall?.openings.find(o => o.id === record.entityId)
      return wall && opening && [wall.startMm, wall.endMm, wall.elevationMm, opening]
    }
    if (isPathRelationRecord(record)) {
      const path = view.paths.find(p => p.id === record.entityId)
      return path && { ...path, layerId: undefined, pinnedRelationKeys: undefined }
    }
    return view.props.find(prop => prop.id === record.entityId)?.mount
  }
  const current = placement(source)
  return !!current && sameJsonValue(current, placement(target))
}

export function applyPinDerivedRelation(
  doc: WorldDocumentV2,
  record: DerivedRelationRecordV2,
  view: WorldViewV2,
  overridePatch?: Partial<OpeningV2> | Partial<PathV2>,
  reservedIds?: ReadonlySet<Id>,
  bakedWaterGroup?: Id,
): { doc: WorldDocumentV2; entityId: Id } | null {
  const allocate = createWorldIdAllocator(doc, reservedIds)

  if (isOpeningRelationRecord(record)) {
    if (!record.wallId) return null
    const viewWall = view.walls.find(w => w.id === record.wallId)
    const derivedOpening = viewWall?.openings.find(o => o.id === record.entityId)
    if (!viewWall || !derivedOpening) return null

    const worldCenter = openingWorldCenter(viewWall, derivedOpening.centerOffsetMm)
    if (!worldCenter) return null
    const targetWall = findMatchingWallInDoc(doc, viewWall, worldCenter)
    if (!targetWall || isLocked(doc, targetWall.layerId)) return null

    const patch = (overridePatch ?? {}) as Partial<OpeningV2>
    const desiredOffset = patch.centerOffsetMm !== undefined
      ? patch.centerOffsetMm
      : targetWall.id === viewWall.id
        ? derivedOpening.centerOffsetMm
        : distancePointToSegmentMm(worldCenter, targetWall.startMm, targetWall.endMm).offsetMm
    const desiredWidth = patch.widthMm ?? derivedOpening.widthMm
    const placement = clampOpeningOnWall(targetWall, desiredOffset, desiredWidth)
    if (!placement) return null

    const newId = allocate('opening')
    const ownerWallId = record.intentOwner.kind === 'wall' ? record.intentOwner.id : targetWall.id
    const opening: OpeningV2 = {
      ...derivedOpening,
      ...patch,
      id: newId,
      wallId: targetWall.id,
      centerOffsetMm: placement.centerOffsetMm,
      widthMm: placement.widthMm,
      pinnedSource: record.kind === 'room-road-door' && record.intentOwner.kind === 'room'
        ? { kind: 'room', id: record.intentOwner.id, key: record.key, ...(bakedWaterGroup && { bakedWaterGroup }) }
        : { kind: 'wall', id: ownerWallId, key: record.key },
    }

    if (record.kind === 'room-road-door') {
      if (record.intentOwner.kind !== 'room') return null
      const roomIndex = doc.rooms.findIndex(r => r.id === record.intentOwner.id)
      if (roomIndex < 0) return null
      const ownerRoom = doc.rooms[roomIndex]
      if (isLocked(doc, ownerRoom.layerId)) return null

      const wallIndex = doc.walls.findIndex(w => w.id === targetWall.id)
      const walls = doc.walls.with(wallIndex, {
        ...targetWall,
        openings: [...targetWall.openings, opening],
      })
      const rooms = doc.rooms.with(roomIndex, { ...ownerRoom, pinnedAutoDoor: true })
      return { doc: { ...doc, walls, rooms }, entityId: newId }
    }

    const ownerWall = doc.walls.find(w => w.id === ownerWallId)
    if (!ownerWall || isLocked(doc, ownerWall.layerId)) return null

    const walls = doc.walls.map(w => {
      if (w.id === targetWall.id && w.id === ownerWall.id) {
        return {
          ...w,
          openings: [...w.openings, opening],
          pinnedRelationKeys: appendPinnedKey(w.pinnedRelationKeys, record.key),
        }
      }
      if (w.id === targetWall.id) return { ...w, openings: [...w.openings, opening] }
      if (w.id === ownerWall.id) return { ...w, pinnedRelationKeys: appendPinnedKey(w.pinnedRelationKeys, record.key) }
      return w
    })
    return { doc: { ...doc, walls }, entityId: newId }
  }

  if (isPathRelationRecord(record)) {
    const derivedPath = view.paths.find(p => p.id === record.entityId)
    if (!derivedPath) return null

    const ownerPathId = record.intentOwner.kind === 'path' ? record.intentOwner.id : record.sourceIds[0]
    if (!ownerPathId) return null
    const ownerIndex = doc.paths.findIndex(p => p.id === ownerPathId)
    if (ownerIndex < 0) return null
    const ownerPath = doc.paths[ownerIndex]
    if (ownerPath.floorId !== derivedPath.floorId || isLocked(doc, ownerPath.layerId)) return null

    const patch = (overridePatch ?? {}) as Partial<PathV2>
    if (Object.hasOwn(patch, 'layerId') && !canAssignLayerId(doc, patch.layerId)) return null

    const newId = allocate('path')
    const rawCenterline = patch.centerlineMm ?? derivedPath.centerlineMm
    const newPath: PathV2 = {
      ...derivedPath,
      ...patch,
      id: newId,
      floorId: derivedPath.floorId,
      centerlineMm: rawCenterline.map(roundPointMm),
      pinnedSource: { kind: 'path', id: ownerPathId, key: record.key },
    }
    if (newPath.kind === 'bridge') {
      newPath.bridgeProfile = patch.bridgeProfile ?? derivedPath.bridgeProfile ?? (record.kind === 'path-water-jetty' ? 'jetty' : 'arch')
    } else delete newPath.bridgeProfile
    delete newPath.autoBridge
    delete newPath.autoBridgeIntent
    delete newPath.autoStairs
    delete newPath.autoStairIntent
    delete newPath.pinnedRelationKeys

    if (!doc.floors.some(f => f.id === newPath.floorId)) return null

    const updatedOwner: PathV2 = {
      ...ownerPath,
      pinnedRelationKeys: appendPinnedKey(ownerPath.pinnedRelationKeys, record.key),
    }
    const paths = doc.paths.with(ownerIndex, updatedOwner)
    paths.push(newPath)
    return { doc: { ...doc, paths }, entityId: newId }
  }

  return null
}

function stripPinnedKeyFromWall(wall: WallV2, key: string): WallV2 | null {
  if (!wall.pinnedRelationKeys?.includes(key)) return null
  const remaining = wall.pinnedRelationKeys.filter(k => k !== key)
  const next: WallV2 = { ...wall }
  if (remaining.length) next.pinnedRelationKeys = remaining
  else delete next.pinnedRelationKeys
  return next
}

export function applyUnpinDerivedRelation(
  doc: WorldDocumentV2,
  owner: DerivedRelationRecordV2['intentOwner'],
  relationKey: string,
  removeEntity?: UnpinEntityRef,
): WorldDocumentV2 | null {
  if (!relationKey) return null

  let changed = false
  let rooms = doc.rooms
  let walls = doc.walls
  let paths = doc.paths
  let strippedFromWall = false

  if (owner.kind === 'room') {
    const index = rooms.findIndex(r => r.id === owner.id)
    if (index < 0) return null
    const room = rooms[index]
    if (isLocked(doc, room.layerId)) return null
    if (relationKey.startsWith('room-door:') && room.pinnedAutoDoor !== undefined) {
      const next: RoomV2 = { ...room }
      delete next.pinnedAutoDoor
      rooms = rooms.with(index, next)
      changed = true
    }
  } else if (owner.kind === 'wall') {
    const index = walls.findIndex(w => w.id === owner.id)
    if (index < 0) return null
    const wall = walls[index]
    if (isLocked(doc, wall.layerId)) return null
    const stripped = stripPinnedKeyFromWall(wall, relationKey)
    if (stripped) {
      walls = walls.with(index, stripped)
      changed = true
      strippedFromWall = true
    }
  } else if (owner.kind === 'path') {
    const index = paths.findIndex(p => p.id === owner.id)
    if (index < 0) return null
    const path = paths[index]
    if (isLocked(doc, path.layerId)) return null
    if (path.pinnedRelationKeys?.includes(relationKey)) {
      if (!removeEntity) {
        const matching = paths.filter(candidate => candidate.id !== path.id && candidate.floorId === path.floorId
          && candidate.pinnedSource?.kind === 'path' && candidate.pinnedSource.id === path.id && candidate.pinnedSource.key === relationKey)
        if (matching.length > 1 || matching.some(candidate => isLocked(doc, candidate.layerId))) return null
        if (matching.length) removeEntity = { kind: 'path', id: matching[0].id }
      }
      const remaining = path.pinnedRelationKeys.filter(k => k !== relationKey)
      const next: PathV2 = { ...path }
      if (remaining.length) next.pinnedRelationKeys = remaining
      else delete next.pinnedRelationKeys
      paths = paths.with(index, next)
      changed = true
    }
  } else {
    return null
  }

  if (removeEntity?.kind === 'opening') {
    const wallIndex = walls.findIndex(w => w.id === removeEntity.wallId)
    if (wallIndex >= 0) {
      const wall = walls[wallIndex]
      if (isLocked(doc, wall.layerId)) return null
      const remaining = wall.openings.filter(o => o.id !== removeEntity.id)
      const openingsChanged = remaining.length < wall.openings.length
      const stripped = stripPinnedKeyFromWall(wall, relationKey)
      if (openingsChanged || stripped) {
        const nextWall: WallV2 = {
          ...(stripped ?? wall),
          ...(openingsChanged && { openings: remaining }),
        }
        walls = walls.with(wallIndex, nextWall)
        changed = true
        if (stripped) strippedFromWall = true
      }
    }
  } else if (removeEntity?.kind === 'path') {
    const target = paths.find(p => p.id === removeEntity.id)
    if (target) {
      if (isLocked(doc, target.layerId)) return null
      paths = paths.filter(p => p.id !== removeEntity.id)
      changed = true
    }
  }

  if (owner.kind === 'room' && !relationKey.startsWith('room-door:') && !strippedFromWall) {
    let nextWalls: WallV2[] | undefined
    for (let i = 0; i < walls.length; i++) {
      const wall = walls[i]
      const stripped = stripPinnedKeyFromWall(wall, relationKey)
      if (!stripped) continue
      if (isLocked(doc, wall.layerId)) return null
      nextWalls ??= walls.slice()
      nextWalls[i] = stripped
      changed = true
    }
    if (nextWalls) walls = nextWalls
  }

  if (!changed) return null
  return { ...doc, rooms, walls, paths }
}

function toClippingPolygon(points: readonly PointMm[]): Polygon {
  const clean = cleanPointsMm(points, true)
  const ring = clean.map(p => [p.x, p.y] as [number, number])
  if (ring.length && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) {
    ring.push([ring[0][0], ring[0][1]])
  }
  return [ring]
}

function simplifyCollinearRing(ring: readonly PointMm[]): PointMm[] {
  if (ring.length <= 3) return [...ring]
  const result: PointMm[] = []
  for (let i = 0; i < ring.length; i++) {
    const prev = ring[(i - 1 + ring.length) % ring.length]
    const curr = ring[i]
    const next = ring[(i + 1) % ring.length]
    const cross = (BigInt(curr.x) - BigInt(prev.x)) * (BigInt(next.y) - BigInt(prev.y))
      - (BigInt(curr.y) - BigInt(prev.y)) * (BigInt(next.x) - BigInt(prev.x))
    if (cross !== 0n) result.push(curr)
  }
  return result
}

interface SavedExteriorOpening {
  opening: OpeningV2
  worldCenter: PointMm
  dir: { ux: number; uy: number; length: number }
}

export function applyBakeRoomFusion(
  doc: WorldDocumentV2,
  roomIds: readonly Id[],
  reservedIds?: ReadonlySet<Id>,
): { doc: WorldDocumentV2; roomId: Id } | null {
  const uniqueIds = [...new Set(roomIds)]
  if (uniqueIds.length < 2) return null

  const rooms: RoomV2[] = []
  for (const id of uniqueIds) {
    const room = doc.rooms.find(r => r.id === id)
    if (!room) return null
    rooms.push(room)
  }

  const primary = rooms[0]
  if (!doc.floors.some(f => f.id === primary.floorId)) return null
  if (rooms.some(r => r.floorId !== primary.floorId || r.visibility !== primary.visibility || isLocked(doc, r.layerId))) {
    return null
  }

  const dissolvedSet = new Set(uniqueIds)

  // Reject if any affected wall, prop, or light sits on a locked layer.
  if (doc.walls.some(w => w.floorId === primary.floorId && w.roomIds.some(id => dissolvedSet.has(id)) && isLocked(doc, w.layerId))) {
    return null
  }
  const reassignedPropIds = new Set(
    doc.props.filter(p => p.roomId !== undefined && dissolvedSet.has(p.roomId)).map(p => p.id),
  )
  const reassignedLightIds = new Set(
    doc.lights.filter(l => l.roomId !== undefined && dissolvedSet.has(l.roomId)).map(l => l.id),
  )
  if (doc.props.some(p => reassignedPropIds.has(p.id) && isLocked(doc, p.layerId))) return null
  if (doc.lights.some(l => reassignedLightIds.has(l.id) && isLocked(doc, l.layerId))) return null

  // Compute polygon union via polygon-clipping.
  const clippingPolys = rooms.map(r => toClippingPolygon(r.polygonMm))
  const unioned = polygonClipping.union(clippingPolys[0], ...clippingPolys.slice(1))
  if (unioned.length !== 1 || unioned[0].length !== 1) return null

  const outerRaw = unioned[0][0].map(([x, y]) => ({ x, y }))
  const mergedRing = simplifyCollinearRing(cleanPointsMm(outerRaw, true))
  if (!isSimpleRingMm(mergedRing, MIN_POLYGON_AREA_MM2)) return null

  // Capture exterior openings belonging solely to the dissolved rooms (neighbor shared walls survive topology removal).
  const savedOpenings: SavedExteriorOpening[] = []
  let refWall: WallV2 | undefined
  for (const wall of doc.walls) {
    if (wall.floorId !== primary.floorId) continue
    const ownedByDissolved = wall.roomIds.length === 1 && dissolvedSet.has(wall.roomIds[0])
    if (!refWall && ownedByDissolved && wall.roomIds[0] === primary.id) refWall = wall
    if (!ownedByDissolved || !wall.openings.length) continue
    const dir = unitDir(wall.startMm, wall.endMm)
    if (dir.length <= 0) continue
    for (const opening of wall.openings) {
      const worldCenter = openingWorldCenter(wall, opening.centerOffsetMm)
      if (worldCenter) savedOpenings.push({ opening, worldCenter, dir })
    }
  }
  if (!refWall) {
    refWall = doc.walls.find(w => w.floorId === primary.floorId && w.roomIds.some(id => dissolvedSet.has(id)))
  }

  const primaryBuilding = primary.buildingId !== undefined
    ? doc.buildings.find(b => b.id === primary.buildingId)
    : undefined

  // Reserve all prior IDs so the baked room and walls get strictly fresh IDs.
  const usedIds = new Set(reservedIds)
  for (const id of worldEntityIds(doc)) usedIds.add(id)

  let next = doc
  for (const id of uniqueIds) next = removeRoomFromTopology(next, id)

  let inserted: { doc: WorldDocumentV2; roomId: Id; buildingId: Id }
  try {
    inserted = addRoomWithSharedWalls(
      next,
      {
        floorId: primary.floorId,
        polygonMm: mergedRing,
        name: primary.name,
        purpose: primary.purpose,
        floorMaterial: primary.floorMaterial,
        elevationMm: primary.elevationMm,
        visibility: primary.visibility,
        ...(primary.floorTextureAssetId !== undefined && { floorTextureAssetId: primary.floorTextureAssetId }),
        ...(primary.layerId !== undefined && { layerId: primary.layerId }),
        ...(primary.packId !== undefined && { packId: primary.packId }),
        ...(refWall && {
          wallStyle: refWall.style,
          wallThicknessMm: refWall.thicknessMm,
          wallHeightMm: refWall.heightMm,
        }),
      },
      usedIds,
    )
  } catch (error) {
    if (error instanceof RangeError) return null
    throw error
  }

  const newRoomId = inserted.roomId
  next = inserted.doc

  // Preserve primary metadata not carried by AddRoomInput.
  const newRoomIndex = next.rooms.findIndex(r => r.id === newRoomId)
  if (newRoomIndex >= 0) {
    const mergedRoom: RoomV2 = {
      ...next.rooms[newRoomIndex],
      ...(primary.surfaceAssetRef !== undefined && { surfaceAssetRef: primary.surfaceAssetRef }),
      ...(primary.frontage !== undefined && { frontage: primary.frontage }),
      ...(primary.autoDoor !== undefined && { autoDoor: primary.autoDoor }),
      ...(primary.autoWaterfront !== undefined && { autoWaterfront: primary.autoWaterfront }),
      ...(primary.autoDoorIntent !== undefined && { autoDoorIntent: primary.autoDoorIntent }),
    }
    next = { ...next, rooms: next.rooms.with(newRoomIndex, mergedRoom) }
  }

  if (primaryBuilding) {
    const newBuildingIndex = next.buildings.findIndex(b => b.id === inserted.buildingId)
    if (newBuildingIndex >= 0) {
      const mergedBuilding = {
        ...next.buildings[newBuildingIndex],
        roof: primaryBuilding.roof,
        ...(primaryBuilding.facade !== undefined && { facade: primaryBuilding.facade }),
      }
      next = { ...next, buildings: next.buildings.with(newBuildingIndex, mergedBuilding) }
    }
  }

  // Re-project surviving exterior openings onto the new merged exterior walls.
  if (savedOpenings.length) {
    const walls = next.walls.slice()
    const exteriorIndices = walls.flatMap((w, i) =>
      w.floorId === primary.floorId && w.roomIds.length === 1 && w.roomIds[0] === newRoomId ? [i] : [],
    )

    for (const saved of savedOpenings) {
      let best: { index: number; distMm: number; centerOffsetMm: number; widthMm: number } | undefined
      for (const index of exteriorIndices) {
        const wall = walls[index]
        const candDir = unitDir(wall.startMm, wall.endMm)
        if (candDir.length <= 0) continue
        if (Math.abs(saved.dir.ux * candDir.ux + saved.dir.uy * candDir.uy) < MIN_WALL_ALIGNMENT) continue
        const proj = distancePointToSegmentMm(saved.worldCenter, wall.startMm, wall.endMm)
        if (proj.distMm > WALL_SNAP_MM) continue
        const placement = clampOpeningOnWall(wall, proj.offsetMm, saved.opening.widthMm)
        if (!placement || placement.widthMm !== saved.opening.widthMm) continue
        if (!best || proj.distMm < best.distMm) {
          best = { index, distMm: proj.distMm, centerOffsetMm: placement.centerOffsetMm, widthMm: placement.widthMm }
        }
      }
      if (!best) continue
      const target = walls[best.index]
      walls[best.index] = {
        ...target,
        openings: [
          ...target.openings,
          {
            ...saved.opening,
            wallId: target.id,
            centerOffsetMm: best.centerOffsetMm,
            widthMm: best.widthMm,
          },
        ],
      }
    }
    next = { ...next, walls }
  }

  // Re-assign props and lights from the dissolved rooms to the new baked room.
  if (reassignedPropIds.size) {
    next = {
      ...next,
      props: next.props.map(p => reassignedPropIds.has(p.id) ? { ...p, roomId: newRoomId } : p),
    }
  }
  if (reassignedLightIds.size) {
    next = {
      ...next,
      lights: next.lights.map(l => reassignedLightIds.has(l.id) ? { ...l, roomId: newRoomId } : l),
    }
  }

  return { doc: next, roomId: newRoomId }
}
