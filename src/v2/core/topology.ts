import { pointInPolygonMm } from './audience.js'
import { mapBuildingOverridePositions, readBuildingRoomOverrides, type BuildingRoomOverridesV2 } from './building-attributes.js'
import { cleanPointsMm, isSimpleRingMm, MIN_POLYGON_AREA_MM2, polygonAreaMm2, roundPointMm, translatePointMm } from './drawing.js'
import { createGroundSamplerMm } from './relations/ground.js'
import { roomExcavation } from './spatial/ownership.js'
import { islandOwner } from './spatial/edits.js'
import type {
  BuildingV2, Id, MaterialCategory, PointMm, PropV2, RoofSpecV2, RoomV2, Visibility, WallStyleKind,
  WallV2, WorldDocumentV2, WorldViewV2,
} from './world.js'

export interface AddRoomInput {
  floorId: Id
  /** Omit to infer a cave. Null explicitly draws on the outer terrain. */
  spaceId?: Id | null
  polygonMm: PointMm[]
  supportElevationMm?: number
  layerId?: Id
  packId?: string
  name?: string
  purpose?: string
  elevationMm?: number
  floorMaterial?: MaterialCategory
  floorTextureAssetId?: Id
  visibility?: Visibility
  wallStyle?: WallStyleKind
  wallThicknessMm?: number
  wallHeightMm?: number
}

export interface ClearanceWarning {
  id: Id
  positionMm: PointMm
  measuredMm: number
  requiredMm: number
  reason: 'narrow-door' | 'prop-in-door-swing'
}

export const WALL_SNAP_MM = 40
const MIN_ALIGNMENT = Math.cos(5 * Math.PI / 180)
const OPENING_MARGIN_MM = 50
const DOOR_SWING_MM = 600
const EPSILON_MM = 1e-6

export const DEFAULT_WALL_THICKNESS_MM = 220
export const DEFAULT_WALL_HEIGHT_MM = 2700
export const DEFAULT_WALL_STYLE: WallStyleKind = 'tavern-masonry'

/** Copy a wall finish together with its dimensions, ownership layer and explicit theme. */
export function inheritWallAppearance(wall: WallV2, source: Pick<WallV2, 'style' | 'heightMm' | 'thicknessMm' | 'elevationMm' | 'blocksSight' | 'blocksMovement' | 'layerId' | 'packId'>): WallV2 {
  const next = { ...wall, style: source.style, heightMm: source.heightMm, thicknessMm: source.thicknessMm,
    elevationMm: source.elevationMm, blocksSight: source.blocksSight, blocksMovement: source.blocksMovement }
  for (const key of ['layerId', 'packId'] as const) {
    if (source[key] === undefined) delete next[key]
    else next[key] = source[key]
  }
  return next
}

function roomExteriorAppearance(wall: WallV2, room: RoomV2): WallV2 {
  return inheritWallAppearance(wall, { ...wall, packId: room.packId, layerId: room.layerId,
    style: room.frontage?.wallStyle ?? wall.style })
}

function buildingRoomAppearance(building: BuildingV2, rooms: readonly RoomV2[]): BuildingV2 {
  if (!rooms.length) return building
  const packId = rooms.every(room => room.packId === rooms[0].packId) ? rooms[0].packId : undefined
  const next = { ...building }
  if (packId === undefined) delete next.packId
  else next.packId = packId
  const frontage = rooms.length === 1 ? rooms[0].frontage : undefined
  if (frontage) Object.assign(next, { wallStyle: frontage.wallStyle, roof: frontage.roof })
  return next
}

function buildingWithMemberOverrides(building: BuildingV2, owners: ReadonlyMap<Id, BuildingV2>): BuildingV2 {
  const profile = { ...building.profile }
  delete profile.faceOverrides
  delete profile.attachmentOverrides
  delete profile.roomOverrides
  const roomOverrides: Record<Id, BuildingRoomOverridesV2> = {}
  for (const [index, id] of building.roomIds.entries()) {
    const overrides = readBuildingRoomOverrides(owners.get(id), id)
    if (!overrides) continue
    if (index === 0) {
      if (overrides.faceOverrides) profile.faceOverrides = overrides.faceOverrides
      if (overrides.attachmentOverrides) profile.attachmentOverrides = overrides.attachmentOverrides
      const scoped = { ...overrides }
      delete scoped.faceOverrides
      delete scoped.attachmentOverrides
      if (Object.keys(scoped).length) roomOverrides[id] = scoped
    }
    else roomOverrides[id] = overrides
  }
  if (Object.keys(roomOverrides).length) profile.roomOverrides = roomOverrides
  if (!building.profile && !Object.keys(profile).length) return building
  return { ...building, profile }
}

type WallSegment = Pick<WallV2, 'startMm' | 'endMm'>

export function wallLengthMm(wall: WallSegment): number {
  return Math.hypot(wall.endMm.x - wall.startMm.x, wall.endMm.y - wall.startMm.y)
}

function segmentFrame(startMm: PointMm, endMm: PointMm) {
  const length = wallLengthMm({ startMm, endMm })
  return {
    startMm, endMm, length,
    ux: length ? (endMm.x - startMm.x) / length : 0,
    uy: length ? (endMm.y - startMm.y) / length : 0,
  }
}

type SegmentFrame = ReturnType<typeof segmentFrame>

function along(frame: SegmentFrame, point: PointMm): number {
  return (point.x - frame.startMm.x) * frame.ux + (point.y - frame.startMm.y) * frame.uy
}

function pointAt(frame: SegmentFrame, offset: number): PointMm {
  if (offset === 0) return frame.startMm
  if (offset === frame.length) return frame.endMm
  return { x: frame.startMm.x + frame.ux * offset, y: frame.startMm.y + frame.uy * offset }
}

function distance(a: PointMm, b: PointMm): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function samePoint(a: PointMm, b: PointMm): boolean {
  return a.x === b.x && a.y === b.y
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value))
}

export function distancePointToSegmentMm(pt: PointMm, a: PointMm, b: PointMm): {
  distMm: number; offsetMm: number; projectedMm: PointMm
} {
  const frame = segmentFrame(a, b)
  const offsetMm = clamp(along(frame, pt), 0, frame.length)
  const projected = pointAt(frame, offsetMm)
  return { distMm: distance(projected, pt), offsetMm, projectedMm: roundPointMm(projected) }
}

export function clampOpeningOnWall(wall: WallV2, centerOffsetMm: number, widthMm: number, ignoreOpeningId?: Id): {
  centerOffsetMm: number; widthMm: number
} | null {
  if (!Number.isFinite(centerOffsetMm) || !Number.isFinite(widthMm)) return null
  const end = wallLengthMm(wall) - OPENING_MARGIN_MM
  const width = Math.min(Math.round(widthMm), Math.floor(end - OPENING_MARGIN_MM))
  if (width <= 0) return null

  const occupied = wall.openings.filter(opening => opening.id !== ignoreOpeningId).map(opening => ({
    start: opening.centerOffsetMm - opening.widthMm / 2,
    end: opening.centerOffsetMm + opening.widthMm / 2,
  })).sort((a, b) => a.start - b.start)
  let freeStart = OPENING_MARGIN_MM
  let closestCenter: number | undefined
  for (const span of [...occupied, { start: end, end }]) {
    const firstCenter = freeStart + width / 2
    const lastCenter = Math.min(span.start, end) - width / 2
    if (firstCenter <= lastCenter) {
      const candidate = clamp(Math.round(centerOffsetMm), firstCenter, lastCenter)
      if (closestCenter === undefined || Math.abs(centerOffsetMm - candidate) < Math.abs(centerOffsetMm - closestCenter)) {
        closestCenter = candidate
      }
    }
    freeStart = Math.max(freeStart, span.end)
  }
  return closestCenter === undefined ? null : { centerOffsetMm: closestCenter, widthMm: width }
}

/** Keep opening order and reserve enough space for every later opening when shortening a wall. */
export function resizeWallWithOpenings(wall: WallV2, startMm: PointMm, endMm: PointMm, minLengthMm = 200, widthScale = 1): WallV2 | null {
  const openings = widthScale === 1 ? wall.openings : wall.openings.map(opening => ({ ...opening, widthMm: Math.round(opening.widthMm * widthScale) }))
  const resized = { ...wall, startMm, endMm, openings }
  const length = wallLengthMm(resized)
  if (length < minLengthMm) return null
  const previousLength = wallLengthMm(wall)
  if (!openings.length || (length === previousLength && widthScale === 1)) return resized

  const empty = { ...resized, openings: [] }
  const offsets = new Map<Id, number>()
  let freeStart = OPENING_MARGIN_MM
  let remainingWidth = openings.reduce((sum, opening) => sum + opening.widthMm, 0)
  if (remainingWidth > length - 2 * OPENING_MARGIN_MM) return null
  for (const opening of openings.toSorted((a, b) => a.centerOffsetMm - b.centerOffsetMm)) {
    const placement = clampOpeningOnWall(empty, opening.centerOffsetMm / previousLength * length, opening.widthMm)
    if (!placement || placement.widthMm !== opening.widthMm) return null
    remainingWidth -= opening.widthMm
    const half = opening.widthMm / 2
    const center = clamp(placement.centerOffsetMm, freeStart + half, length - OPENING_MARGIN_MM - remainingWidth - half)
    offsets.set(opening.id, center)
    freeStart = center + half
  }
  return { ...resized, openings: openings.map(opening => ({ ...opening, centerOffsetMm: offsets.get(opening.id)! })) }
}

export function worldEntityIds(doc: WorldDocumentV2): Set<Id> {
  const ids = new Set([doc.id, ...Object.keys(doc.assets)])
  for (const entities of [doc.floors, doc.buildings, doc.rooms, doc.walls, doc.terrainAreas, doc.paths,
    doc.props, doc.lights, doc.privacyMasks, doc.notes, doc.decals ?? [], doc.enclosures ?? [], doc.escarpments ?? [], doc.excavations ?? [], doc.cameraViewpoints ?? []]) {
    for (const entity of entities) ids.add(entity.id)
  }
  for (const wall of doc.walls) for (const opening of wall.openings) ids.add(opening.id)
  for (const group of doc.assemblies ?? []) {
    ids.add(group.id)
    for (const binding of [...group.scenery?.props ?? [], ...group.scenery?.notes ?? []]) {
      if (binding.localId !== undefined) ids.add(binding.localId)
    }
  }
  for (const region of doc.regions ?? []) ids.add(region.id)
  for (const district of doc.districts ?? []) {
    if (district.id) ids.add(district.id)
    ids.add(district.areaId)
    if (district.originKey) ids.add(district.originKey)
    for (const member of district.members) {
      if (member.clearedId) ids.add(member.clearedId)
      if (member.originKey) ids.add(member.originKey)
    }
  }
  return ids
}

export function createWorldIdAllocator(doc: WorldDocumentV2, reservedIds?: ReadonlySet<Id>): (kind: string) => Id {
  const ids = worldEntityIds(doc)
  for (const item of doc.rooms) if (item.bakedWaterGroup) ids.add(item.bakedWaterGroup)
  for (const item of doc.terrainAreas) if (item.bakedWaterGroup) ids.add(item.bakedWaterGroup)
  for (const prop of doc.props) if (prop.bakedJoinGroup) ids.add(prop.bakedJoinGroup)
  for (const layer of doc.layers ?? []) ids.add(layer.id)
  let sequence = 0
  return kind => {
    let id: Id
    do { id = `${kind}-${++sequence}` } while (ids.has(id) || reservedIds?.has(id))
    return id
  }
}

function appendPoint(points: PointMm[], point: PointMm): void {
  if (!points.length || !samePoint(points[points.length - 1], point)) points.push(point)
}

function roomRing(points: readonly PointMm[], minAreaMm2: number): PointMm[] {
  const ring = cleanPointsMm(points, true)
  if (!isSimpleRingMm(ring, minAreaMm2)) throw new RangeError('Room requires a simple polygon with sufficient area')
  return ring
}

interface Span {
  from: number
  to: number
}

interface WallMatch extends Span {
  wall: WallV2
  frame: SegmentFrame
  wallFrom: number
  wallTo: number
  error: number
}

/** The span is measured along the new edge, with wall offsets allowed to run in reverse. */
function overlapOnEdge(edge: SegmentFrame, wall: WallV2): WallMatch | null {
  const frame = segmentFrame(wall.startMm, wall.endMm)
  const alignment = edge.ux * frame.ux + edge.uy * frame.uy
  if (Math.abs(alignment) < MIN_ALIGNMENT) return null
  const wallStartOnEdge = along(edge, frame.startMm)
  const wallEndOnEdge = along(edge, frame.endMm)
  const from = Math.max(0, Math.min(wallStartOnEdge, wallEndOnEdge))
  const to = Math.min(edge.length, Math.max(wallStartOnEdge, wallEndOnEdge))
  if (to - from < EPSILON_MM) return null

  const wallFrom = clamp((from - wallStartOnEdge) / alignment, 0, frame.length)
  const wallTo = clamp((to - wallStartOnEdge) / alignment, 0, frame.length)
  const error = Math.max(distance(pointAt(edge, from), pointAt(frame, wallFrom)), distance(pointAt(edge, to), pointAt(frame, wallTo)))
  if (error > WALL_SNAP_MM + EPSILON_MM) return null

  const firstEnd = alignment > 0 ? 0 : frame.length
  const lastEnd = frame.length - firstEnd
  const startSnaps = distance(edge.startMm, pointAt(frame, firstEnd)) <= WALL_SNAP_MM
  const endSnaps = distance(edge.endMm, pointAt(frame, lastEnd)) <= WALL_SNAP_MM
  return {
    wall, frame, error, from: startSnaps ? 0 : from, to: endSnaps ? edge.length : to,
    wallFrom: startSnaps ? firstEnd : wallFrom, wallTo: endSnaps ? lastEnd : wallTo,
  }
}

function matchWallSpans(edge: SegmentFrame, walls: readonly WallV2[]): WallMatch[] {
  const candidates = walls.flatMap(wall => {
    const match = overlapOnEdge(edge, wall)
    return match ? [match] : []
  }).sort((a, b) => a.error - b.error || (b.to - b.from) - (a.to - a.from))
  let unshared: Span[] = [{ from: 0, to: edge.length }]
  const matches: WallMatch[] = []
  for (const candidate of candidates) {
    const offsetOnWall = (offset: number) => candidate.wallFrom
      + (candidate.wallTo - candidate.wallFrom) * (offset - candidate.from) / (candidate.to - candidate.from)
    unshared = unshared.flatMap(span => {
      const from = Math.max(span.from, candidate.from)
      const to = Math.min(span.to, candidate.to)
      if (to - from < EPSILON_MM) return [span]
      const wallFrom = offsetOnWall(from)
      const wallTo = offsetOnWall(to)
      if (samePoint(roundPointMm(pointAt(candidate.frame, wallFrom)), roundPointMm(pointAt(candidate.frame, wallTo)))) return [span]
      matches.push({ ...candidate, from, to, wallFrom, wallTo })
      const remainder: Span[] = []
      if (from > span.from) remainder.push({ from: span.from, to: from })
      if (to < span.to) remainder.push({ from: to, to: span.to })
      return remainder
    })
    if (!unshared.length) break
  }
  return matches.sort((a, b) => a.from - b.from)
}

function sharedWallSpans(wall: WallV2, spans: Span[], roomId: Id, allocate: (kind: string) => Id): WallV2[] {
  if (new Set(wall.roomIds).size >= 2) throw new RangeError('Shared wall already belongs to two rooms')
  const frame = segmentFrame(wall.startMm, wall.endMm)
  const shares: Span[] = []
  for (const span of spans.sort((a, b) => a.from - b.from)) {
    const previous = shares.at(-1)
    if (previous && (span.from <= previous.to
      || samePoint(roundPointMm(pointAt(frame, previous.to)), roundPointMm(pointAt(frame, span.from))))) {
      previous.to = Math.max(previous.to, span.to)
    } else {
      shares.push({ ...span })
    }
  }

  const segments: { from: number; to: number; shared: boolean }[] = []
  let cursor = 0
  for (const span of shares) {
    if (span.from - cursor > EPSILON_MM) segments.push({ from: cursor, to: span.from, shared: false })
    segments.push({ ...span, shared: true })
    cursor = span.to
  }
  if (frame.length - cursor > EPSILON_MM) segments.push({ from: cursor, to: frame.length, shared: false })
  const roomIds = [...wall.roomIds, roomId]
  const finish = (piece: WallV2) => {
    const next = inheritWallAppearance(piece, wall)
    if (next.roomIds.length >= 2) delete next.packId
    return next
  }
  if (segments.length === 1) return [finish({ ...wall, roomIds })]

  const pieces = segments.flatMap(segment => {
    const startMm = roundPointMm(pointAt(frame, segment.from))
    const endMm = roundPointMm(pointAt(frame, segment.to))
    if (samePoint(startMm, endMm)) return []
    const id = samePoint(startMm, wall.startMm) ? wall.id : allocate('wall')
    const piece = finish({ ...wall, id, startMm, endMm, roomIds: segment.shared ? roomIds : wall.roomIds, openings: [] })
    return [{ ...segment, piece }]
  })
  for (const opening of wall.openings) {
    const half = opening.widthMm / 2
    const target = pieces.find(({ from, to }) => opening.centerOffsetMm - half >= from - EPSILON_MM
      && opening.centerOffsetMm + half <= to + EPSILON_MM)
    if (!target) throw new RangeError('A shared-wall split would cut through an opening')
    const pieceFrame = segmentFrame(target.piece.startMm, target.piece.endMm)
    const maxCenter = pieceFrame.length - half
    if (maxCenter < half) throw new RangeError('An opening would not fit on its split wall')
    const centerOffsetMm = clamp(along(pieceFrame, pointAt(frame, opening.centerOffsetMm)), half, maxCenter)
    target.piece.openings.push({ ...opening, wallId: target.piece.id, centerOffsetMm })
  }
  return pieces.map(({ piece }) => piece)
}

function roofForWallStyle(style: WallStyleKind): RoofSpecV2 {
  if (style === 'ruins-stone') return { style: 'flat', material: 'stone', overhangMm: 180, pitchDeg: 0, ridgeAxis: 'auto' }
  if (style === 'timber-cabin') return { style: 'gable', material: 'wood-shingle', overhangMm: 450, pitchDeg: 34, ridgeAxis: 'auto' }
  return { style: 'gable', material: 'terracotta', overhangMm: 420, pitchDeg: 33, ridgeAxis: 'auto' }
}

function groupBuilding(
  doc: WorldDocumentV2, room: RoomV2, walls: WallV2[], wallStyle: WallStyleKind | undefined, allocate: (kind: string) => Id,
  original?: BuildingV2,
): { building: BuildingV2; mergedIds: Set<Id> } {
  const floorRooms = doc.rooms.filter(other => other.floorId === room.floorId)
  const floorRoomIds = new Set([...floorRooms.map(other => other.id), room.id])
  const floorBuildings = doc.buildings.filter(building => building.floorId === room.floorId)
  const buildingMembers = new Map(floorBuildings.map(building => [building.id, new Set(building.roomIds)]))
  for (const other of floorRooms) if (other.buildingId) buildingMembers.get(other.buildingId)?.add(other.id)

  type Link = { roomIds: Id[]; buildingId?: Id }
  const linksByRoom = new Map<Id, Link[]>()
  const addLink = (link: Link) => {
    for (const id of link.roomIds) {
      if (!floorRoomIds.has(id)) continue
      const links = linksByRoom.get(id)
      if (links) links.push(link)
      else linksByRoom.set(id, [link])
    }
  }
  for (const wall of walls) if (wall.floorId === room.floorId) addLink({ roomIds: wall.roomIds })
  for (const [buildingId, members] of buildingMembers) addLink({ roomIds: [...members], buildingId })

  const roomIds = new Set([room.id])
  const mergedIds = new Set<Id>()
  const seen = new Set<Link>()
  for (const id of roomIds) {
    for (const link of linksByRoom.get(id) ?? []) {
      if (seen.has(link)) continue
      seen.add(link)
      if (link.buildingId) mergedIds.add(link.buildingId)
      for (const member of link.roomIds) if (floorRoomIds.has(member)) roomIds.add(member)
    }
  }
  const visibility = room.visibility === 'public' || floorRooms.some(other => roomIds.has(other.id) && other.visibility === 'public')
    ? 'public' : 'gm'
  // Reuse the original building when its last room is reinserted, including when it absorbs a neighbor.
  if (original && !buildingMembers.get(original.id)?.size) mergedIds.add(original.id)
  const inherited = original && (visibility === 'gm' || original.visibility === 'public') ? original : undefined
  const base = inherited && mergedIds.has(inherited.id) ? inherited
    : floorBuildings.find(building => mergedIds.has(building.id) && building.visibility === visibility)
  const previousMembers = base?.roomIds.filter(id => roomIds.has(id)) ?? []
  const previousSet = new Set(previousMembers)
  const members = [...previousMembers, ...[...floorRooms.map(other => other.id), room.id]
    .filter(id => roomIds.has(id) && !previousSet.has(id))]
  const style = wallStyle ?? DEFAULT_WALL_STYLE
  // A detached room can inherit its former roof even when the neighbors still own the original ID.
  // A newly public group must only inherit publicly visible metadata.
  const metadata = inherited ?? base
  const id = base?.id ?? allocate('building')
  let building: BuildingV2 = metadata ? { ...metadata, id, roomIds: members, visibility } : {
    id, floorId: room.floorId, name: `建筑 ${doc.buildings.length + 1}`,
    roomIds: members, visibility, wallStyle: style, roof: roofForWallStyle(style),
  }
  const owners = new Map(floorBuildings.flatMap(owner => owner.roomIds.map(member => [member, owner] as const)))
  if (original) owners.set(room.id, original)
  building = buildingWithMemberOverrides(building, owners)
  return { building: buildingRoomAppearance(building, [...floorRooms.filter(other => roomIds.has(other.id)), room]), mergedIds }
}

export function addRoomWithSharedWalls(doc: WorldDocumentV2, input: AddRoomInput, reservedIds?: ReadonlySet<Id>): {
  doc: WorldDocumentV2; roomId: Id; buildingId: Id
} {
  const floor = doc.floors.find(candidate => candidate.id === input.floorId)
  if (!floor) throw new RangeError(`Unknown floor: ${input.floorId}`)
  const allocate = createWorldIdAllocator(doc, reservedIds)
  const cavity = roomExcavation(doc, input)
  const spaceId = input.spaceId ?? cavity?.id ?? islandOwner(doc, input.floorId, input.polygonMm)?.id
  const room: RoomV2 = {
    ...(spaceId && { spaceId }),
    id: allocate('room'), floorId: floor.id, name: input.name ?? '房间', purpose: input.purpose ?? '',
    ...(input.layerId !== undefined && { layerId: input.layerId }),
    ...(input.packId !== undefined && { packId: input.packId }),
    ...(input.supportElevationMm !== undefined && { supportElevationMm: input.supportElevationMm }),
    polygonMm: roomRing(input.polygonMm, 0), elevationMm: input.elevationMm ?? cavity?.bottomElevationMm ?? floor.elevationMm,
    floorMaterial: input.floorMaterial ?? 'wood-floor', visibility: input.visibility ?? 'public',
    floorTextureAssetId: input.floorTextureAssetId,
  }
  return insertRoomWithSharedWalls(doc, room, allocate, input)
}

/** Assign building metadata to an older room without rebuilding its boundary or openings. */
export function attachRoomBuilding(doc: WorldDocumentV2, room: RoomV2, reservedIds?: ReadonlySet<Id>): {
  doc: WorldDocumentV2; buildingId: Id
} {
  const original = doc.buildings.find(item => item.floorId === room.floorId && (item.id === room.buildingId || item.roomIds.includes(room.id)))
  if (original?.id === room.buildingId && original?.roomIds.includes(room.id)) return { doc, buildingId: original.id }
  const allocate = createWorldIdAllocator(doc, reservedIds)
  const wallStyle = room.frontage?.wallStyle ?? doc.walls.find(wall => wall.floorId === room.floorId && wall.roomIds.includes(room.id))?.style
  const knownBuildings = original && !original.roomIds.includes(room.id)
    ? doc.buildings.map(item => item === original ? { ...item, roomIds: [...item.roomIds, room.id] } : item) : doc.buildings
  const { building: owner, mergedIds } = groupBuilding({ ...doc, buildings: knownBuildings, rooms: doc.rooms.filter(item => item.id !== room.id) },
    room, doc.walls, wallStyle, allocate, original)
  const building = !original && !mergedIds.size && !room.frontage
    ? { ...owner, name: room.name, roof: { ...owner.roof, style: 'none' as const } } : owner
  const members = new Set(building.roomIds)
  const buildings = doc.buildings.filter(item => !mergedIds.has(item.id))
  buildings.push(building)
  return { buildingId: building.id, doc: { ...doc, buildings,
    rooms: doc.rooms.map(item => item.floorId === room.floorId && members.has(item.id) ? { ...item, buildingId: building.id } : item),
    walls: doc.walls.map(wall => wall.floorId === room.floorId && (wall.roomIds.some(id => members.has(id))
      || (wall.buildingId !== undefined && mergedIds.has(wall.buildingId))) ? { ...wall, buildingId: building.id } : wall),
  } }
}

interface RoomWallSource {
  wall: WallV2
  frame: SegmentFrame
}

function lineDistanceMm(frame: SegmentFrame, point: PointMm): number {
  return Math.abs((point.x - frame.startMm.x) * frame.uy - (point.y - frame.startMm.y) * frame.ux)
}

function collinear(frame: SegmentFrame, segment: WallSegment): boolean {
  return lineDistanceMm(frame, segment.startMm) <= EPSILON_MM && lineDistanceMm(frame, segment.endMm) <= EPSILON_MM
}

function inheritExteriorWall(wall: WallV2, sources: readonly RoomWallSource[]): WallV2 {
  let longestOverlap = 0
  let original: WallV2 | undefined
  for (const source of sources) {
    const { frame } = source
    const exact = (samePoint(frame.startMm, wall.startMm) && samePoint(frame.endMm, wall.endMm))
      || (samePoint(frame.startMm, wall.endMm) && samePoint(frame.endMm, wall.startMm))
    if (exact && source.wall.roomIds.length === 1) {
      // Keep the original direction, wall ID, and even fractional offsets on diagonal walls.
      return inheritWallAppearance({ ...source.wall, startMm: frame.startMm, endMm: frame.endMm, buildingId: wall.buildingId }, source.wall)
    }
    if (!collinear(frame, wall)) continue
    const a = along(frame, wall.startMm), b = along(frame, wall.endMm)
    const overlap = Math.min(frame.length, Math.max(a, b)) - Math.max(0, Math.min(a, b))
    if (overlap > longestOverlap) {
      longestOverlap = overlap
      original = source.wall
    }
  }
  return original ? inheritWallAppearance(wall, original) : wall
}

function resolveRoomBoundary(ring: readonly PointMm[], floorWalls: readonly WallV2[], minAreaMm2: number) {
  const edges = ring.map((start, index) => {
    const frame = segmentFrame(start, ring[(index + 1) % ring.length])
    return { frame, matches: matchWallSpans(frame, floorWalls) }
  })
  const vertices = edges.map(({ matches }, index) => {
    const previous = edges[(index + ring.length - 1) % ring.length]
    const entering = previous.matches.at(-1)
    const leaving = matches[0]
    const start = leaving && leaving.from <= EPSILON_MM ? roundPointMm(pointAt(leaving.frame, leaving.wallFrom)) : undefined
    const end = entering && entering.to >= previous.frame.length - EPSILON_MM
      ? roundPointMm(pointAt(entering.frame, entering.wallTo)) : undefined
    if (start && end) return distance(start, ring[index]) <= distance(end, ring[index]) ? start : end
    return start ?? end ?? ring[index]
  })

  const claims = new Map<Id, Span[]>()
  const boundary: PointMm[] = []
  const exterior: WallSegment[] = []
  const addExterior = (startMm: PointMm, endMm: PointMm) => {
    if (!samePoint(startMm, endMm)) exterior.push({ startMm, endMm })
    appendPoint(boundary, endMm)
  }
  for (const [index, { matches }] of edges.entries()) {
    let start = vertices[index]
    appendPoint(boundary, start)
    for (const match of matches) {
      addExterior(start, roundPointMm(pointAt(match.frame, match.wallFrom)))
      start = roundPointMm(pointAt(match.frame, match.wallTo))
      appendPoint(boundary, start)
      const spans = claims.get(match.wall.id) ?? []
      spans.push({ from: Math.min(match.wallFrom, match.wallTo), to: Math.max(match.wallFrom, match.wallTo) })
      claims.set(match.wall.id, spans)
    }
    addExterior(start, vertices[(index + 1) % vertices.length])
  }

  return { polygonMm: roomRing(boundary, minAreaMm2), claims, exterior }
}

function bigTurn(a: PointMm, b: PointMm, c: PointMm): bigint {
  return (BigInt(b.x) - BigInt(a.x)) * (BigInt(c.y) - BigInt(a.y))
    - (BigInt(b.y) - BigInt(a.y)) * (BigInt(c.x) - BigInt(a.x))
}

function hasSelfIntersectionOrFold(ring: readonly PointMm[]): boolean {
  for (let i = 0; i < ring.length; i++) {
    const prev = ring[(i + ring.length - 1) % ring.length]
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    if (samePoint(a, b)) return true
    if (bigTurn(prev, a, b) === 0n && (a.x < Math.min(prev.x, b.x) || a.x > Math.max(prev.x, b.x)
      || a.y < Math.min(prev.y, b.y) || a.y > Math.max(prev.y, b.y))) return true
    for (let j = i + 2; j < ring.length; j++) {
      if (i === 0 && j === ring.length - 1) continue
      const c = ring[j]
      const d = ring[(j + 1) % ring.length]
      if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x)
        || Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) continue
      if (bigTurn(a, b, c) * bigTurn(a, b, d) <= 0n && bigTurn(c, d, a) * bigTurn(c, d, b) <= 0n) return true
    }
  }
  return false
}

function diagnoseRingReason(points: readonly PointMm[], minAreaMm2: number): string {
  try {
    const ring = cleanPointsMm(points, true)
    if (ring.length < 3) return '面积过小或轮廓坍缩，请画大一些'
    if (hasSelfIntersectionOrFold(ring)) return '轮廓存在自交或重叠边，请调整顶点'
    const area = polygonAreaMm2(ring)
    if (area === 0 || area < minAreaMm2) return '面积过小或轮廓坍缩，请画大一些'
  } catch {
    return '面积过小或轮廓坍缩，请画大一些'
  }
  return '轮廓存在自交或重叠边，请调整顶点'
}

export type RoomBoundaryDiagnosis =
  | { boundary: PointMm[] }
  | { boundary: null; reason: string }

/** Resolve the draft ring against the current floor's walls and explain failures in Chinese. */
export function diagnoseRoomBoundaryFailureMm(
  points: readonly PointMm[],
  floorWalls: readonly WallV2[],
  options?: Id | { editingRoomId?: Id; minAreaMm2?: number },
): RoomBoundaryDiagnosis {
  const editingRoomId = typeof options === 'string' ? options : options?.editingRoomId
  const minAreaMm2 = typeof options === 'object' && options?.minAreaMm2 !== undefined
    ? options.minAreaMm2
    : MIN_POLYGON_AREA_MM2
  let ring: PointMm[]
  try {
    ring = roomRing(points, minAreaMm2)
  } catch {
    return { boundary: null, reason: diagnoseRingReason(points, minAreaMm2) }
  }
  const walls = editingRoomId === undefined ? floorWalls : detachRoomWalls(floorWalls, editingRoomId)
  let polygonMm: PointMm[]
  let claims: Map<Id, Span[]>
  try {
    ({ polygonMm, claims } = resolveRoomBoundary(ring, walls, minAreaMm2))
  } catch {
    // Check whether wall snapping collapsed the polygon area or introduced self-intersection.
    try {
      const relaxed = resolveRoomBoundary(ring, walls, 0)
      if (relaxed.polygonMm.length < 3 || polygonAreaMm2(relaxed.polygonMm) < minAreaMm2) {
        return { boundary: null, reason: '面积过小或轮廓坍缩，请画大一些' }
      }
      return { boundary: null, reason: '轮廓存在自交或重叠边，请调整顶点' }
    } catch {
      return { boundary: null, reason: '面积过小或轮廓坍缩，请画大一些' }
    }
  }
  try {
    for (const wall of walls) {
      const spans = claims.get(wall.id)
      if (spans) sharedWallSpans(wall, spans, editingRoomId ?? '', () => wall.id)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message.includes('already belongs to two rooms')) {
      return { boundary: null, reason: '边界与已有两间房的共墙重合，请错开位置' }
    }
    if (message.includes('opening')) {
      return { boundary: null, reason: '边界穿过现有门窗，请避开门窗位置' }
    }
    return { boundary: null, reason: '轮廓存在自交或重叠边，请调整顶点' }
  }
  return { boundary: polygonMm }
}

/** Resolve the draft ring against the current floor's walls before editing the topology. */
export function previewRoomBoundaryMm(
  points: readonly PointMm[], floorWalls: readonly WallV2[], editingRoomId?: Id,
): readonly PointMm[] | null {
  const result = diagnoseRoomBoundaryFailureMm(points, floorWalls, {
    editingRoomId,
    minAreaMm2: editingRoomId === undefined ? 0 : MIN_POLYGON_AREA_MM2,
  })
  return result.boundary
}

function insertRoomWithSharedWalls(
  doc: WorldDocumentV2, room: RoomV2, allocate: (kind: string) => Id,
  defaults: Pick<AddRoomInput, 'wallStyle' | 'wallHeightMm' | 'wallThicknessMm'>,
  original?: { building?: BuildingV2; walls: RoomWallSource[] },
) {
  const { id: roomId, floorId, polygonMm: ring } = room
  const floorWalls = doc.walls.filter(wall => wall.floorId === floorId && wall.spaceId === room.spaceId)
  const { polygonMm, claims, exterior } = resolveRoomBoundary(ring, floorWalls, original ? MIN_POLYGON_AREA_MM2 : 0)
  if (doc.assemblies?.length && claims.size) {
    const layers = new Map(doc.layers?.map(layer => [layer.id, layer.assemblyId]))
    const roomLayers = new Map(doc.rooms.map(room => [room.id, room.layerId]))
    const owner = layers.get(room.layerId ?? '')
    for (const wall of floorWalls) {
      if (!claims.has(wall.id)) continue
      const adjacentLayers = wall.roomIds.map(id => roomLayers.get(id))
      if (wall.layerId !== undefined || !wall.roomIds.length) adjacentLayers.push(wall.layerId)
      if (adjacentLayers.some(layer => layers.get(layer ?? '') !== owner)) throw new RangeError('不同建筑组不能共用墙体。')
    }
  }
  const walls = doc.walls.flatMap(wall => {
    const shares = wall.floorId === floorId ? claims.get(wall.id) : undefined
    return shares ? sharedWallSpans(wall, shares, roomId, allocate) : [wall]
  })
  const { building, mergedIds } = groupBuilding(doc, room, walls, defaults.wallStyle, allocate, original?.building)
  const members = new Set(building.roomIds)
  const buildingId = building.id
  const newWalls = exterior.map(segment => inheritExteriorWall({
    ...segment, id: allocate('wall'), floorId, buildingId, roomIds: [roomId], openings: [],
    ...(room.spaceId && { spaceId: room.spaceId }),
    ...(room.layerId !== undefined && { layerId: room.layerId }),
    ...(room.packId !== undefined && { packId: room.packId }),
    thicknessMm: defaults.wallThicknessMm ?? DEFAULT_WALL_THICKNESS_MM,
    heightMm: defaults.wallHeightMm ?? DEFAULT_WALL_HEIGHT_MM, elevationMm: room.elevationMm,
    style: defaults.wallStyle ?? building.wallStyle, blocksSight: true, blocksMovement: true,
  }, original?.walls ?? []))
  const buildings = doc.buildings.flatMap(existing => {
    if (!mergedIds.has(existing.id)) return [existing]
    return existing.id === buildingId ? [building] : []
  })
  if (!buildings.some(item => item.id === buildingId)) buildings.push(building)
  return {
    doc: {
      ...doc, buildings,
      rooms: [...doc.rooms.map(other => other.floorId === floorId && members.has(other.id) ? { ...other, buildingId } : other),
        { ...room, polygonMm, buildingId }],
      walls: [...walls.map(wall => wall.floorId === floorId && (wall.roomIds.some(id => members.has(id))
        || (wall.buildingId !== undefined && mergedIds.has(wall.buildingId))) ? { ...wall, buildingId } : wall), ...newWalls],
    },
    roomId, buildingId,
  }
}

function detachRoomWalls(walls: readonly WallV2[], roomId: Id, floorId?: Id, rooms?: readonly RoomV2[]): WallV2[] {
  return walls.flatMap(wall => {
    if ((floorId !== undefined && wall.floorId !== floorId) || !wall.roomIds.includes(roomId)) return [wall]
    const roomIds = wall.roomIds.filter(id => id !== roomId)
    if (!roomIds.length) return []
    const owner = roomIds.length === 1 ? rooms?.find(room => room.id === roomIds[0]) : undefined
    const next = { ...wall, roomIds }
    return [owner ? roomExteriorAppearance(next, owner) : next]
  })
}

function sameRing(a: readonly PointMm[], b: readonly PointMm[]): boolean {
  if (a.length !== b.length) return false
  const first = b.findIndex(point => samePoint(point, a[0]))
  return first >= 0 && (a.every((point, i) => samePoint(point, b[(first + i) % b.length]))
    || a.every((point, i) => samePoint(point, b[(first - i + b.length) % b.length])))
}

function restoreRoomOpenings(walls: WallV2[], room: RoomV2, sources: RoomWallSource[], moving: boolean): WallV2[] | null {
  const result = walls.slice()
  const targets = walls.flatMap((wall, index) => wall.floorId === room.floorId && wall.roomIds.includes(room.id)
    ? [{ index, frame: segmentFrame(wall.startMm, wall.endMm) }] : [])
  const retainedIds = new Set(targets.map(({ index }) => walls[index].id))
  for (const { wall, frame } of sources) {
    // A neighbor retains every shared opening. A surviving exclusive wall already carries its own openings.
    if (wall.roomIds.length !== 1 || !wall.openings.length || retainedIds.has(wall.id)) continue
    const candidates = targets.filter(target => collinear(frame, target.frame) || (moving && overlapOnEdge(frame, walls[target.index])))
    for (const opening of wall.openings) {
      const center = pointAt(frame, opening.centerOffsetMm)
      let covered = false
      let best: { index: number; offset: number; error: number } | undefined
      for (const target of candidates) {
        const offset = along(target.frame, center)
        if (offset < -EPSILON_MM || offset > target.frame.length + EPSILON_MM) continue
        covered = true
        const placement = clampOpeningOnWall(result[target.index], offset, opening.widthMm)
        if (placement?.widthMm !== opening.widthMm) continue
        const error = distance(center, pointAt(target.frame, placement.centerOffsetMm))
        if (!best || error < best.error) best = { index: target.index, offset: placement.centerOffsetMm, error }
      }
      if (!best) {
        // Deleting an edge removes its openings. A surviving edge or a translation must accommodate the full width.
        if (covered || moving) return null
        continue
      }
      const target = result[best.index]
      const reversed = (target.endMm.x - target.startMm.x) * frame.ux + (target.endMm.y - target.startMm.y) * frame.uy < 0
      const hingeSide = reversed && opening.hingeSide ? (opening.hingeSide === 'left' ? 'right' as const : 'left' as const) : opening.hingeSide
      result[best.index] = { ...target, openings: [...target.openings, { ...opening, wallId: target.id, centerOffsetMm: best.offset,
        ...(hingeSide !== undefined && { hingeSide }) }] }
    }
  }
  return result
}

/** Rebuild the changed rooms together so a wall is shared using their final positions. */
export function transformRoomsWithSharedWalls(
  doc: WorldDocumentV2, replacements: ReadonlyMap<Id, RoomV2>,
  mapWall: (wall: WallV2, room: RoomV2) => WallV2 | null,
  reservedIds?: ReadonlySet<Id>,
): WorldDocumentV2 | null {
  const originalRooms = new Map(doc.rooms.map(room => [room.id, room]))
  const originalBuildings = new Map(doc.buildings.map(building => [building.id, building]))
  const pending = new Set(replacements.keys())
  const allocate = createWorldIdAllocator(doc, reservedIds)
  let working = { ...doc, rooms: doc.rooms.filter(room => !pending.has(room.id)),
    buildings: doc.buildings.flatMap(building => {
      const roomIds = building.roomIds.filter(id => !pending.has(id))
      return roomIds.length || !building.roomIds.length ? [buildingWithMemberOverrides({ ...building, roomIds },
        new Map(roomIds.map(id => [id, building])))] : []
    }),
    walls: doc.walls.flatMap(wall => {
      const roomIds = wall.roomIds.filter(id => !pending.has(id))
      if (roomIds.length === wall.roomIds.length) return [wall]
      if (!roomIds.length) return []
      const remaining = { ...wall, roomIds }
      const owner = roomIds.length === 1 ? originalRooms.get(roomIds[0]) : undefined
      return [owner ? roomExteriorAppearance(remaining, owner) : remaining]
    }),
  }
  try {
    for (const [id, replacement] of replacements) {
      const room = originalRooms.get(id)
      if (!room) return null
      const building = room.buildingId ? originalBuildings.get(room.buildingId) : undefined
      const sources: RoomWallSource[] = []
      for (const wall of doc.walls) {
        if (wall.floorId !== room.floorId || !wall.roomIds.includes(id)) continue
        const ownsMovedWall = wall.roomIds.every(ownerId => replacements.has(ownerId)) && wall.roomIds.every(ownerId => pending.has(ownerId))
        const candidate = mapWall({ ...wall, roomIds: [id], openings: ownsMovedWall ? wall.openings : [] }, room)
        if (!candidate && ownsMovedWall) return null
        if (!candidate) continue
        if (ownsMovedWall) sources.push({ wall: candidate, frame: segmentFrame(candidate.startMm, candidate.endMm) })
      }
      const reference = sources[0]?.wall ?? doc.walls.find(wall => wall.roomIds.includes(id))
      const inserted = insertRoomWithSharedWalls(working, replacement, allocate, {
        wallStyle: reference?.style ?? building?.wallStyle, wallThicknessMm: reference?.thicknessMm,
        wallHeightMm: reference?.heightMm,
      }, { building, walls: sources })
      const walls = restoreRoomOpenings(inserted.doc.walls, replacement, sources, true)
      if (!walls) return null
      working = { ...inserted.doc, walls }
      pending.delete(id)
    }
  } catch (error) {
    if (error instanceof RangeError) return null
    throw error
  }
  const restoreOrder = <T extends { id: Id }>(original: readonly T[], revised: T[]): T[] => {
    const origins = new Map(original.map((item, i) => [item.id, i]))
    return revised.sort((a, b) => (origins.get(a.id) ?? Infinity) - (origins.get(b.id) ?? Infinity))
  }
  return { ...working, rooms: restoreOrder(doc.rooms, working.rooms), walls: restoreOrder(doc.walls, working.walls),
    buildings: restoreOrder(doc.buildings, working.buildings) }
}

/** Rebuild a room boundary. A move supplies the displacement of the original wall frames. */
export function reshapeRoomWithSharedWalls(
  doc: WorldDocumentV2, roomId: Id, polygonMm: readonly PointMm[], reservedIds?: ReadonlySet<Id>, translationMm?: PointMm,
): WorldDocumentV2 | null {
  const room = doc.rooms.find(candidate => candidate.id === roomId)
  if (!room || !doc.floors.some(floor => floor.id === room.floorId)) return null
  try {
    const ring = roomRing(polygonMm, MIN_POLYGON_AREA_MM2)
    const previousRing = cleanPointsMm(room.polygonMm, true)
    if (sameRing(ring, previousRing)) return doc
    const offset = translationMm && roundPointMm(translationMm)
    const originals = doc.walls.filter(wall => wall.floorId === room.floorId && wall.roomIds.includes(roomId)).map(wall => ({
      wall, frame: segmentFrame(offset ? translatePointMm(wall.startMm, offset) : wall.startMm,
        offset ? translatePointMm(wall.endMm, offset) : wall.endMm),
    }))
    const building = doc.buildings.find(candidate => candidate.floorId === room.floorId && candidate.id === room.buildingId)
      ?? doc.buildings.find(candidate => candidate.floorId === room.floorId && candidate.roomIds.includes(roomId))
    const detached = {
      ...doc, rooms: doc.rooms.filter(other => other !== room), walls: detachRoomWalls(doc.walls, roomId, room.floorId, doc.rooms),
      buildings: doc.buildings.map(other => other.roomIds.includes(roomId)
        ? buildingRoomAppearance(buildingWithMemberOverrides({ ...other, roomIds: other.roomIds.filter(id => id !== roomId) },
          new Map(other.roomIds.map(id => [id, other]))),
          doc.rooms.filter(member => member.id !== roomId && other.roomIds.includes(member.id))) : other),
    }
    const exclusive = originals.filter(({ wall }) => wall.roomIds.length === 1)
    const reference = (exclusive.find(({ wall }) => wall.style === building?.wallStyle) ?? exclusive[0] ?? originals[0])?.wall
    const defaults = {
      wallStyle: reference?.style ?? building?.wallStyle, wallThicknessMm: reference?.thicknessMm, wallHeightMm: reference?.heightMm,
    }
    const changedRoom = { ...room, polygonMm: ring }
    if (room.tower) {
      if (offset) changedRoom.tower = { ...room.tower, centerMm: translatePointMm(room.tower.centerMm, offset) }
      else {
        changedRoom.footprintKind = 'polygon'
        delete changedRoom.tower
      }
    }
    const chimney = room.frontage?.roof.chimneyPositionMm
    if (room.frontage && chimney && offset) {
      changedRoom.frontage = { ...room.frontage, roof: { ...room.frontage.roof, chimneyPositionMm: translatePointMm(chimney, offset) } }
    }
    let originalBuilding = building
    if (building && offset) {
      const position = (point: PointMm) => translatePointMm(point, offset)
      const profile = building.profile
      const overrides = readBuildingRoomOverrides(building, roomId)
      if (profile && overrides) {
        const moved = mapBuildingOverridePositions(overrides, position)
        originalBuilding = { ...building, profile: { ...profile, roomOverrides: { ...profile.roomOverrides, [roomId]: moved } } }
      }
      if (building.roof.chimneyPositionMm) originalBuilding = { ...originalBuilding!,
        roof: { ...building.roof, chimneyPositionMm: position(building.roof.chimneyPositionMm) } }
    }
    const { doc: next, buildingId } = insertRoomWithSharedWalls(detached, changedRoom, createWorldIdAllocator(doc, reservedIds),
      defaults, { building: originalBuilding, walls: originals.map(source => source.wall.roomIds.length >= 2
        ? { ...source, wall: roomExteriorAppearance(source.wall, room) } : source) })
    const standalone = next.buildings.find(item => item.id === buildingId && item.roomIds.length === 1)
    if (standalone && changedRoom.frontage) {
      standalone.roof = changedRoom.frontage.roof
      standalone.wallStyle = changedRoom.frontage.wallStyle
    }
    const roomsById = new Map(next.rooms.map(other => [other.id, other]))
    const reshaped = roomsById.get(roomId)!
    if (sameRing(reshaped.polygonMm, previousRing)) return doc
    const walls = restoreRoomOpenings(next.walls, room, originals, !!offset)
    if (!walls) return null
    // Retain entity and shared-owner order for picking and locked-layer comparisons.
    const wallsById = new Map(walls.map(wall => [wall.id, wall]))
    const orderedWalls: WallV2[] = []
    for (const old of doc.walls) {
      const wall = wallsById.get(old.id)
      if (!wall) continue
      wallsById.delete(old.id)
      const sameOwners = wall.roomIds.length === old.roomIds.length && old.roomIds.every(id => wall.roomIds.includes(id))
      orderedWalls.push(sameOwners ? { ...wall, roomIds: old.roomIds } : wall)
    }
    const updateOccupant = <T extends Pick<PropV2, 'floorId' | 'roomId' | 'positionMm' | 'visibility'>>(entity: T) =>
      entity.floorId !== room.floorId || pointInPolygonMm(entity.positionMm, reshaped.polygonMm) ? entity : removeRoomReference(entity, room)
    return {
      ...next, rooms: doc.rooms.map(other => roomsById.get(other.id)!), walls: [...orderedWalls, ...wallsById.values()],
      props: doc.props.map(updateOccupant), lights: doc.lights.map(updateOccupant),
    }
  } catch (error) {
    if (error instanceof RangeError) return null
    throw error
  }
}

export function removeRoomReference<T extends { roomId?: Id; spaceId?: Id; floorId: Id; positionMm: PointMm; visibility: Visibility }>(
  entity: T, room: RoomV2,
): T {
  const wasAssigned = entity.roomId === room.id
  const preservePrivacy = room.visibility === 'gm' && (wasAssigned || (entity.floorId === room.floorId
    && pointInPolygonMm(entity.positionMm, room.polygonMm)))
  if (!wasAssigned && (!preservePrivacy || entity.visibility === 'gm')) return entity
  const next = { ...entity, visibility: preservePrivacy ? 'gm' as const : entity.visibility }
  if (wasAssigned) {
    delete next.roomId
    // An imported occupant may have inherited the room's space implicitly.
    if (!next.spaceId && room.spaceId) next.spaceId = room.spaceId
  }
  return next
}

export function removeRoomFromTopology(doc: WorldDocumentV2, roomId: Id): WorldDocumentV2 {
  const removed = doc.rooms.find(room => room.id === roomId)
  if (!removed) return doc
  const emptyBuildings = new Set<Id>()
  const buildings = doc.buildings.flatMap(building => {
    if (!building.roomIds.includes(roomId) && building.id !== removed.buildingId) return [building]
    const roomIds = building.roomIds.filter(id => id !== roomId)
    if (roomIds.length) return [buildingRoomAppearance(buildingWithMemberOverrides({ ...building, roomIds },
      new Map(roomIds.map(id => [id, building]))), doc.rooms.filter(room => roomIds.includes(room.id)))]
    emptyBuildings.add(building.id)
    return []
  })
  function clearBuildingRef<T extends { buildingId?: Id }>(entity: T): T {
    if (entity.buildingId === undefined || !emptyBuildings.has(entity.buildingId)) return entity
    const next = { ...entity }
    delete next.buildingId
    return next
  }
  const baseId = removed.storeySection?.sourceRoomId
  const base = baseId ? doc.rooms.find(room => room.id === baseId) : undefined
  const siblings = base ? doc.rooms.filter(room => room.id !== roomId &&
    (room.id === base.id || room.storeySection?.sourceRoomId === base.id)).toSorted((a, b) => a.storeySection!.storeyNumber - b.storeySection!.storeyNumber) : []
  const sections = new Map(siblings.map((room, index) => {
    const section = room.storeySection!
    const next = siblings[index + 1]?.storeySection
    const afterRoof = Math.max(removed.storeySection!.storeyNumber + removed.storeySection!.storeys,
      ...siblings.map(item => item.storeySection!.storeyNumber + item.storeySection!.storeys))
    return [room.id, { ...section, storeys: ((next?.storeyNumber ?? afterRoof) - section.storeyNumber) as typeof section.storeys,
      hasRoof: next === undefined }]
  }))
  const lower = doc.paths.find(path => path.stairConnection?.toRoomId === roomId)
  const upper = doc.paths.find(path => path.stairConnection?.fromRoomId === roomId)
  const upperRoom = upper && doc.rooms.find(room => room.id === upper.stairConnection?.toRoomId)
  const endpoint = lower?.centerlineMm.at(-1)
  const reconnect = lower && upperRoom && endpoint && pointInPolygonMm(endpoint, upperRoom.polygonMm) ? {
    ...lower, toElevationMm: upperRoom.elevationMm, stairConnection: { ...lower.stairConnection!, toRoomId: upperRoom.id },
    visibility: lower.visibility === 'gm' || upperRoom.visibility === 'gm' ? 'gm' as const : 'public' as const,
  } : undefined
  return {
    ...doc, buildings,
    rooms: doc.rooms.filter(room => room.id !== roomId).map(room => {
      const next = clearBuildingRef(room)
      const section = sections.get(room.id)
      if (section) return { ...next, storeySection: section }
      if (room.storeySection?.sourceRoomId !== roomId) return next
      return { ...next, storeySection: { ...room.storeySection, sourceRoomId: undefined } }
    }),
    walls: detachRoomWalls(doc.walls, roomId, removed.floorId, doc.rooms).map(clearBuildingRef),
    paths: doc.paths.flatMap(path => path.stairConnection?.fromRoomId !== roomId && path.stairConnection?.toRoomId !== roomId
      ? [path] : path === lower && reconnect ? [reconnect] : []),
    props: doc.props.map(prop => removeRoomReference(prop, removed)),
    lights: doc.lights.map(light => removeRoomReference(light, removed)),
  }
}

function distanceToPropFootprint(point: PointMm, prop: PropV2): number {
  const angle = prop.rotationDeg * Math.PI / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const dx = point.x - prop.positionMm.x
  const dy = point.y - prop.positionMm.y
  const scale = prop.scale ?? 1
  return Math.hypot(
    Math.max(0, Math.abs(dx * cos + dy * sin) - prop.sizeMm.width * scale / 2),
    Math.max(0, Math.abs(dy * cos - dx * sin) - prop.sizeMm.depth * scale / 2),
  )
}

export function computeClearanceWarnings(view: WorldViewV2, minClearanceMm = 850): ClearanceWarning[] {
  const warnings: ClearanceWarning[] = []
  let ground: ReturnType<typeof createGroundSamplerMm> | undefined
  for (const wall of view.walls) {
    const frame = segmentFrame(wall.startMm, wall.endMm)
    for (const door of wall.openings) {
      if (door.kind !== 'door') continue
      const center = pointAt(frame, door.centerOffsetMm)
      const positionMm = roundPointMm(center)
      if (door.widthMm < minClearanceMm) {
        warnings.push({ id: `${door.id}:width`, positionMm, measuredMm: door.widthMm, requiredMm: minClearanceMm, reason: 'narrow-door' })
      }
      const sill = wall.elevationMm + door.sillMm
      for (const prop of view.props) {
        if (!prop.sizeMm.height || prop.volumeKind === 'flat') continue
        const measuredMm = distanceToPropFootprint(center, prop)
        if (measuredMm > DOOR_SWING_MM) continue
        // Only free-standing props follow terrain. Mounted signs above the lintel leave the door clear.
        const base = prop.roomId || prop.mount || prop.pinnedMount || prop.growth ? prop.elevationMm
          : (ground ??= createGroundSamplerMm(view))(prop.positionMm) + prop.elevationMm - view.floor.elevationMm
        if (base >= sill + door.heightMm || base + prop.sizeMm.height * (prop.scale ?? 1) <= sill) continue
        warnings.push({ id: `${door.id}:${prop.id}:swing`, positionMm, measuredMm, requiredMm: DOOR_SWING_MM, reason: 'prop-in-door-swing' })
      }
    }
  }
  return warnings
}
