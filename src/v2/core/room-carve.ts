import polygonClipping, { type MultiPolygon, type Polygon, type Ring } from 'polygon-clipping'
import { boundsOfPointsMm } from './assembly-geometry.js'
import { pointInPolygonMm } from './audience.js'
import { cleanPointsMm, isSimpleRingMm, MIN_POLYGON_AREA_MM2, polygonAreaMm2, roundPointMm } from './drawing.js'
import {
  addRoomWithSharedWalls,
  clampOpeningOnWall,
  createWorldIdAllocator,
  DEFAULT_WALL_HEIGHT_MM,
  DEFAULT_WALL_THICKNESS_MM,
  inheritWallAppearance,
  removeRoomReference,
  WALL_SNAP_MM,
  wallLengthMm,
} from './topology.js'
import type {
  BoundsMm,
  BuildingV2,
  Id,
  MaterialCategory,
  PointMm,
  RoofSpecV2,
  RoomCarveKind,
  RoomV2,
  Visibility,
  WallStyleKind,
  WallV2,
  WorldDocumentV2,
} from './world.js'

export interface RoomCarveInput {
  floorId: Id
  carveKind: RoomCarveKind
  operation: 'add' | 'erase'
  mode: 'brush' | 'rect' | 'polygon'
  /** When true, rect/polygon explicitly merges overlapping/touching same-kind rooms. */
  mergeExplicit?: boolean
  polygonMm: PointMm[]
  floorMaterial?: MaterialCategory
  wallStyle?: WallStyleKind
  wallThicknessMm?: number
  wallHeightMm?: number
  visibility?: Visibility
  layerId?: Id
  packId?: string
  name?: string
  purpose?: string
  elevationMm?: number
  seed?: number
}

export interface RoomCarveResult {
  primaryRoomId: Id | null
  affectedRoomIds: Id[]
}

export interface CarveDefaults {
  floorMaterial: MaterialCategory
  wallStyle: WallStyleKind
  wallThicknessMm: number
  wallHeightMm: number
  name: string
}

const MAX_HOLES_PER_ROOM = 32
const MAX_CAVERN_VERTICES = 140
const MAX_ROUGHEN_EDGE_MM = 650
const MIN_ALIGNMENT = Math.cos(5 * Math.PI / 180)
const EPSILON_MM = 1e-6

/** Return default materials, wall specs, and room label for a given carving archetype. */
export function defaultCarveDefaults(carveKind: RoomCarveKind): CarveDefaults {
  switch (carveKind) {
    case 'dungeon':
      return {
        floorMaterial: 'stone-floor',
        wallStyle: 'dungeon-stone',
        wallThicknessMm: 320,
        wallHeightMm: 3000,
        name: '地城厅室',
      }
    case 'cavern':
      return {
        floorMaterial: 'dirt-floor',
        wallStyle: 'cavern-rock',
        wallThicknessMm: 380,
        wallHeightMm: 3200,
        name: '天然洞穴',
      }
    case 'room':
    default:
      return {
        floorMaterial: 'wood-floor',
        wallStyle: 'tavern-masonry',
        wallThicknessMm: DEFAULT_WALL_THICKNESS_MM,
        wallHeightMm: DEFAULT_WALL_HEIGHT_MM,
        name: '房间',
      }
  }
}

/** True iff `point` lies inside `room.polygonMm` and outside every hole ring in `room.holesMm`. */
export function pointInRoomFootprintMm(
  point: PointMm,
  room: Pick<RoomV2, 'polygonMm' | 'holesMm'>,
): boolean {
  return pointInPolygonMm(point, room.polygonMm)
    && !room.holesMm?.some(hole => pointInPolygonMm(point, hole))
}

function carveKindOf(room: Pick<RoomV2, 'carveKind'>): RoomCarveKind {
  return room.carveKind ?? 'room'
}

function isLayerLockedLocal(doc: Pick<WorldDocumentV2, 'layers'>, layerId?: Id): boolean {
  return layerId !== undefined && !!doc.layers?.some(layer => layer.id === layerId && layer.locked)
}

function isRoomLocked(doc: WorldDocumentV2, room: RoomV2): boolean {
  if (isLayerLockedLocal(doc, room.layerId)) return true
  return doc.walls.some(wall =>
    wall.floorId === room.floorId
    && wall.roomIds.includes(room.id)
    && isLayerLockedLocal(doc, wall.layerId))
}

function isSpecialNonCarvableRoom(room: RoomV2): boolean {
  return room.purpose === 'district-exterior' || !!room.storeySection || !!room.tower
}

function samePoint(a: PointMm, b: PointMm): boolean {
  return a.x === b.x && a.y === b.y
}

function distance(a: PointMm, b: PointMm): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value))
}

interface SegmentFrame {
  startMm: PointMm
  endMm: PointMm
  length: number
  ux: number
  uy: number
}

function segmentFrame(startMm: PointMm, endMm: PointMm): SegmentFrame {
  const length = wallLengthMm({ startMm, endMm })
  return {
    startMm,
    endMm,
    length,
    ux: length ? (endMm.x - startMm.x) / length : 0,
    uy: length ? (endMm.y - startMm.y) / length : 0,
  }
}

function along(frame: SegmentFrame, point: PointMm): number {
  return (point.x - frame.startMm.x) * frame.ux + (point.y - frame.startMm.y) * frame.uy
}

function lineDistanceMm(frame: SegmentFrame, point: PointMm): number {
  return Math.abs((point.x - frame.startMm.x) * frame.uy - (point.y - frame.startMm.y) * frame.ux)
}

function pointAt(frame: SegmentFrame, offset: number): PointMm {
  if (offset === 0) return frame.startMm
  if (offset === frame.length) return frame.endMm
  return { x: frame.startMm.x + frame.ux * offset, y: frame.startMm.y + frame.uy * offset }
}

function collinearSegment(frame: SegmentFrame, a: PointMm, b: PointMm): boolean {
  return lineDistanceMm(frame, a) <= EPSILON_MM && lineDistanceMm(frame, b) <= EPSILON_MM
}

function bigTurn(a: PointMm, b: PointMm, c: PointMm): bigint {
  return (BigInt(b.x) - BigInt(a.x)) * (BigInt(c.y) - BigInt(a.y))
    - (BigInt(b.y) - BigInt(a.y)) * (BigInt(c.x) - BigInt(a.x))
}

function removeCollinearPoints(ring: readonly PointMm[]): PointMm[] {
  let current = cleanPointsMm(ring, true)
  if (current.length <= 3) return current
  let changed = true
  while (changed && current.length > 3) {
    changed = false
    const next: PointMm[] = []
    for (let i = 0; i < current.length; i++) {
      const prev = current[(i + current.length - 1) % current.length]
      const pt = current[i]
      const after = current[(i + 1) % current.length]
      const onLine = bigTurn(prev, pt, after) === 0n
      const between = pt.x >= Math.min(prev.x, after.x) && pt.x <= Math.max(prev.x, after.x)
        && pt.y >= Math.min(prev.y, after.y) && pt.y <= Math.max(prev.y, after.y)
      if (onLine && between) {
        changed = true
        continue
      }
      next.push(pt)
    }
    current = next
  }
  return current
}

function ringToClip(points: readonly PointMm[]): Ring {
  const closed = points.map(({ x, y }): [number, number] => [x, y])
  if (closed.length && (closed[0][0] !== closed[closed.length - 1][0] || closed[0][1] !== closed[closed.length - 1][1])) {
    closed.push([closed[0][0], closed[0][1]])
  }
  return closed
}

function clipRingToPoints(ring: Ring): PointMm[] {
  if (ring.length < 3) return []
  const raw = ring.map(([x, y]) => roundPointMm({ x, y }))
  return removeCollinearPoints(raw)
}

function roomToClipPolygon(room: Pick<RoomV2, 'polygonMm' | 'holesMm'>): Polygon {
  const outer = ringToClip(room.polygonMm)
  const holes = (room.holesMm ?? []).filter(hole => hole.length >= 3).map(ringToClip)
  return [outer, ...holes]
}

interface CarvedShape {
  outerMm: PointMm[]
  holesMm: PointMm[][]
  areaMm2: number
}

function clipMultiPolygonToShapes(mp: MultiPolygon, minAreaMm2 = MIN_POLYGON_AREA_MM2): CarvedShape[] {
  const shapes: CarvedShape[] = []
  for (const poly of mp) {
    if (!poly.length) continue
    let outerMm: PointMm[]
    try {
      outerMm = clipRingToPoints(poly[0])
    } catch {
      continue
    }
    if (!isSimpleRingMm(outerMm, minAreaMm2)) continue
    const holesMm: PointMm[][] = []
    for (let i = 1; i < poly.length; i++) {
      if (holesMm.length >= MAX_HOLES_PER_ROOM) break
      let hole: PointMm[]
      try {
        hole = clipRingToPoints(poly[i])
      } catch {
        continue
      }
      if (isSimpleRingMm(hole, minAreaMm2)) holesMm.push(hole)
    }
    shapes.push({ outerMm, holesMm, areaMm2: polygonAreaMm2(outerMm) })
  }
  return shapes.sort((a, b) => b.areaMm2 - a.areaMm2)
}

function boundsOverlapPadded(a: BoundsMm, b: BoundsMm, pad = 0): boolean {
  return a.x - pad <= b.x + b.width
    && a.x + a.width + pad >= b.x
    && a.y - pad <= b.y + b.height
    && a.y + a.height + pad >= b.y
}

function polygonsOverlapOrTouch(a: Polygon, aBounds: BoundsMm, b: Polygon, bBounds: BoundsMm, includeTouch: boolean): boolean {
  if (!boundsOverlapPadded(aBounds, bBounds, includeTouch ? 1 : 0)) return false
  if (!includeTouch) return polygonClipping.intersection(a, b).length > 0
  return polygonClipping.union(a, b).length === 1
}

function shapesEqual(a: readonly CarvedShape[], b: readonly CarvedShape[]): boolean {
  if (a.length !== b.length) return false
  const ringKey = (ring: readonly PointMm[]) => {
    const pts = ring.map(p => `${p.x},${p.y}`)
    const min = pts.reduce((best, cur, i) => (cur < pts[best] ? i : best), 0)
    const fwd = [...pts.slice(min), ...pts.slice(0, min)].join('|')
    const revPts = pts.slice().reverse()
    const revMin = revPts.reduce((best, cur, i) => (cur < revPts[best] ? i : best), 0)
    const rev = [...revPts.slice(revMin), ...revPts.slice(0, revMin)].join('|')
    return fwd < rev ? fwd : rev
  }
  const shapeKey = (s: CarvedShape) => [ringKey(s.outerMm), ...s.holesMm.map(ringKey).sort()].join(';')
  const ka = a.map(shapeKey).sort()
  const kb = b.map(shapeKey).sort()
  return ka.every((key, i) => key === kb[i])
}

function mulberry32(seed: number): () => number {
  let state = (Number.isFinite(seed) ? seed : 1337) >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let bits = Math.imul(state ^ (state >>> 15), state | 1)
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61)
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Deterministically subdivide long edges and add organic ±60–110 mm rock crags
 * for cavern brush strokes while keeping the resulting ring simple and bounded.
 */
function roughenCavernRingMm(ring: readonly PointMm[], seed = 1337): PointMm[] {
  if (ring.length < 3 || ring.length >= MAX_CAVERN_VERTICES) return [...ring]
  const tryScale = (minAmp: number, maxAmp: number): PointMm[] | null => {
    const rng = mulberry32(seed)
    const budget = MAX_CAVERN_VERTICES - ring.length
    let used = 0
    const out: PointMm[] = []
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]
      const b = ring[(i + 1) % ring.length]
      out.push(a)
      const dx = b.x - a.x
      const dy = b.y - a.y
      const len = Math.hypot(dx, dy)
      if (len <= MAX_ROUGHEN_EDGE_MM || used >= budget) continue
      const remaining = budget - used
      const maxSegs = Math.max(1, Math.floor(len / 520))
      const innerCount = Math.min(maxSegs - 1, remaining)
      if (innerCount <= 0) continue
      const nx = -dy / len
      const ny = dx / len
      for (let k = 1; k <= innerCount; k++) {
        const t = k / (innerCount + 1)
        const sign = rng() < 0.5 ? -1 : 1
        const amp = minAmp + rng() * (maxAmp - minAmp)
        const pt = roundPointMm({
          x: a.x + dx * t + nx * sign * amp,
          y: a.y + dy * t + ny * sign * amp,
        })
        out.push(pt)
        used++
      }
    }
    const cleaned = cleanPointsMm(out, true)
    if (cleaned.length > 160) return null
    return isSimpleRingMm(cleaned, MIN_POLYGON_AREA_MM2) ? cleaned : null
  }
  return tryScale(60, 110) ?? tryScale(35, 60) ?? [...ring]
}

function defaultRoofForCarveKind(carveKind: RoomCarveKind, wallStyle: WallStyleKind): RoofSpecV2 {
  if (carveKind === 'dungeon' || carveKind === 'cavern') {
    return { style: 'none', material: 'stone', overhangMm: 0, pitchDeg: 0, ridgeAxis: 'auto' }
  }
  if (wallStyle === 'ruins-stone') {
    return { style: 'flat', material: 'stone', overhangMm: 180, pitchDeg: 0, ridgeAxis: 'auto' }
  }
  if (wallStyle === 'timber-cabin') {
    return { style: 'gable', material: 'wood-shingle', overhangMm: 450, pitchDeg: 34, ridgeAxis: 'auto' }
  }
  return { style: 'gable', material: 'terracotta', overhangMm: 420, pitchDeg: 33, ridgeAxis: 'auto' }
}

interface WallMatch {
  wall: WallV2
  frame: SegmentFrame
  from: number
  to: number
  wallFrom: number
  wallTo: number
  error: number
}

function overlapOnEdge(edge: SegmentFrame, wall: WallV2): WallMatch | null {
  const frame = segmentFrame(wall.startMm, wall.endMm)
  if (frame.length < EPSILON_MM || edge.length < EPSILON_MM) return null
  const alignment = edge.ux * frame.ux + edge.uy * frame.uy
  if (Math.abs(alignment) < MIN_ALIGNMENT) return null
  const wallStartOnEdge = along(edge, frame.startMm)
  const wallEndOnEdge = along(edge, frame.endMm)
  const from = Math.max(0, Math.min(wallStartOnEdge, wallEndOnEdge))
  const to = Math.min(edge.length, Math.max(wallStartOnEdge, wallEndOnEdge))
  if (to - from < EPSILON_MM) return null
  const wallFrom = clamp((from - wallStartOnEdge) / alignment, 0, frame.length)
  const wallTo = clamp((to - wallStartOnEdge) / alignment, 0, frame.length)
  const error = Math.max(
    distance(pointAt(edge, from), pointAt(frame, wallFrom)),
    distance(pointAt(edge, to), pointAt(frame, wallTo)),
  )
  if (error > WALL_SNAP_MM + EPSILON_MM) return null
  const firstEnd = alignment > 0 ? 0 : frame.length
  const lastEnd = frame.length - firstEnd
  const startSnaps = distance(edge.startMm, pointAt(frame, firstEnd)) <= WALL_SNAP_MM
  const endSnaps = distance(edge.endMm, pointAt(frame, lastEnd)) <= WALL_SNAP_MM
  return {
    wall,
    frame,
    error,
    from: startSnaps ? 0 : from,
    to: endSnaps ? edge.length : to,
    wallFrom: startSnaps ? firstEnd : wallFrom,
    wallTo: endSnaps ? lastEnd : wallTo,
  }
}

function tryShareWallSpans(wall: WallV2, spans: { from: number; to: number }[], roomId: Id, allocate: (kind: string) => Id): WallV2[] | null {
  if (new Set(wall.roomIds).size >= 2) return null
  const frame = segmentFrame(wall.startMm, wall.endMm)
  const shares: { from: number; to: number }[] = []
  for (const span of spans.toSorted((a, b) => a.from - b.from)) {
    const prev = shares.at(-1)
    if (prev && (span.from <= prev.to
      || samePoint(roundPointMm(pointAt(frame, prev.to)), roundPointMm(pointAt(frame, span.from))))) {
      prev.to = Math.max(prev.to, span.to)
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
    if (!target) return null
    const pieceFrame = segmentFrame(target.piece.startMm, target.piece.endMm)
    const maxCenter = pieceFrame.length - half
    if (maxCenter < half) return null
    const centerOffsetMm = clamp(along(pieceFrame, pointAt(frame, opening.centerOffsetMm)), half, maxCenter)
    target.piece.openings.push({ ...opening, wallId: target.piece.id, centerOffsetMm })
  }
  return pieces.map(({ piece }) => piece)
}

function cleanBuildingOverrides(building: BuildingV2, survivingRoomIds: ReadonlySet<Id>): BuildingV2 {
  if (!building.profile?.roomOverrides) return building
  const entries = Object.entries(building.profile.roomOverrides).filter(([roomId]) => survivingRoomIds.has(roomId))
  if (entries.length === Object.keys(building.profile.roomOverrides).length) return building
  const profile = { ...building.profile }
  if (entries.length) profile.roomOverrides = Object.fromEntries(entries)
  else delete profile.roomOverrides
  return { ...building, profile }
}

interface WallDefaults {
  style: WallStyleKind
  thicknessMm: number
  heightMm: number
  elevationMm: number
  layerId?: Id
  packId?: string
  spaceId?: Id
}

interface ReplacementRoomSpec {
  room: RoomV2
  sourceWalls: WallV2[]
  wallDefaults: WallDefaults
  preferredBuilding?: BuildingV2
}

/**
 * Atomically replace `removedRoomIds` on `floorId` with `replacements`,
 * detaching surviving neighbor walls, removing internal walls, rebuilding
 * outer + hole perimeter walls, preserving surviving wall IDs/openings, and
 * keeping buildings/props/lights/paths valid for `parseWorldBlueprint`.
 */
function rebuildRoomsTopology(
  doc: WorldDocumentV2,
  floorId: Id,
  removedRoomIds: ReadonlySet<Id>,
  oldRoomsById: ReadonlyMap<Id, RoomV2>,
  replacements: readonly ReplacementRoomSpec[],
  allocate: (kind: string) => Id,
): WorldDocumentV2 {
  const retainedOldWallIds = new Set<Id>()
  const removedExclusiveWalls: WallV2[] = []

  // Detach removed rooms from surviving walls, drop walls exclusive to removed rooms.
  let survivingWalls: WallV2[] = doc.walls.flatMap(wall => {
    if (wall.floorId !== floorId) return [wall]
    const hadRemoved = wall.roomIds.some(id => removedRoomIds.has(id))
    if (!hadRemoved) return [wall]
    const remainingIds = wall.roomIds.filter(id => !removedRoomIds.has(id))
    if (!remainingIds.length) {
      removedExclusiveWalls.push(wall)
      return []
    }
    return [{ ...wall, roomIds: remainingIds }]
  })

  // Track detached buildings so we can reuse or clean up references.
  const emptyBuildingIds = new Set<Id>()
  const replacementRoomIds = new Set(replacements.map(r => r.room.id))
  let buildings: BuildingV2[] = doc.buildings.flatMap(building => {
    if (building.floorId !== floorId) return [building]
    const touchesRemoved = building.roomIds.some(id => removedRoomIds.has(id))
    if (!touchesRemoved) return [building]
    const remaining = building.roomIds.filter(id => !removedRoomIds.has(id))
    if (!remaining.length) {
      emptyBuildingIds.add(building.id)
      return []
    }
    return [cleanBuildingOverrides({ ...building, roomIds: remaining }, new Set(remaining))]
  })

  const survivingRooms = doc.rooms.filter(room => !removedRoomIds.has(room.id))
  const roomsById = new Map<Id, RoomV2>(survivingRooms.map(room => [room.id, room]))
  const layersById = new Map(doc.layers?.map(layer => [layer.id, layer.assemblyId]))

  const createdRooms: RoomV2[] = []
  const createdWalls: WallV2[] = []
  const newWallTargetIndices = new Set<number>()

  const pickExactSourceWall = (a: PointMm, b: PointMm, sourceWalls: readonly WallV2[]): WallV2 | undefined => {
    for (const src of sourceWalls) {
      if (retainedOldWallIds.has(src.id) || src.roomIds.some(id => !removedRoomIds.has(id))) continue
      const exact = (samePoint(src.startMm, a) && samePoint(src.endMm, b))
        || (samePoint(src.startMm, b) && samePoint(src.endMm, a))
      if (exact) return src
    }
    return undefined
  }

  const pickCollinearSourceWall = (a: PointMm, b: PointMm, sourceWalls: readonly WallV2[]): WallV2 | undefined => {
    const edge = segmentFrame(a, b)
    let bestOverlap = 0
    let bestWall: WallV2 | undefined
    for (const src of sourceWalls) {
      const srcFrame = segmentFrame(src.startMm, src.endMm)
      if (srcFrame.length < EPSILON_MM) continue
      const alignment = Math.abs(edge.ux * srcFrame.ux + edge.uy * srcFrame.uy)
      if (alignment < MIN_ALIGNMENT) continue
      if (!collinearSegment(srcFrame, a, b)) continue
      const u0 = along(srcFrame, a)
      const u1 = along(srcFrame, b)
      const overlap = Math.min(srcFrame.length, Math.max(u0, u1)) - Math.max(0, Math.min(u0, u1))
      if (overlap > bestOverlap) {
        bestOverlap = overlap
        bestWall = src
      }
    }
    return bestWall
  }

  const usedBuildingIds = new Set(buildings.map(b => b.id))

  for (const spec of replacements) {
    const roomKind = carveKindOf(spec.room)
    const { preferredBuilding, wallDefaults } = spec

    // Resolve building ID cleanly: reuse preferredBuilding if it is no longer active or already belongs to this room.
    let building: BuildingV2 | undefined
    if (preferredBuilding && !usedBuildingIds.has(preferredBuilding.id)) {
      building = {
        ...cleanBuildingOverrides(preferredBuilding, new Set([spec.room.id])),
        roomIds: [spec.room.id],
        visibility: spec.room.visibility,
        wallStyle: wallDefaults.style,
        roof: (roomKind === 'dungeon' || roomKind === 'cavern')
          ? { ...preferredBuilding.roof, style: 'none' }
          : preferredBuilding.roof,
      }
      if (spec.room.packId !== undefined) building.packId = spec.room.packId
      else delete building.packId
      buildings.push(building)
      usedBuildingIds.add(building.id)
    } else {
      const buildingId = allocate('building')
      building = {
        id: buildingId,
        floorId,
        name: spec.room.name,
        roomIds: [spec.room.id],
        visibility: spec.room.visibility,
        wallStyle: wallDefaults.style,
        roof: defaultRoofForCarveKind(roomKind, wallDefaults.style),
        ...(spec.room.packId !== undefined && { packId: spec.room.packId }),
      }
      buildings.push(building)
      usedBuildingIds.add(buildingId)
    }

    const room: RoomV2 = {
      ...spec.room,
      buildingId: building.id,
    }
    if (!room.holesMm?.length) delete room.holesMm
    createdRooms.push(room)
    roomsById.set(room.id, room)

    // Eligible surviving walls for sharing outer edges (same visibility & kind safety, unlocked, spaceId match).
    const roomOwnerAssembly = layersById.get(room.layerId ?? '')
    const canShareWithWall = (wall: WallV2): boolean => {
      if (wall.floorId !== floorId || wall.roomIds.length !== 1) return false
      if (wall.spaceId !== room.spaceId) return false
      if (isLayerLockedLocal(doc, wall.layerId)) return false
      const ownerRoom = roomsById.get(wall.roomIds[0])
      if (!ownerRoom) return false
      // Privacy firewall: public rooms MUST NEVER share or alter GM secret rooms' walls.
      if (room.visibility !== 'gm' && ownerRoom.visibility !== 'public') return false
      // Keep dungeon/cavern independent from pitched-roof rooms so roofs never mix.
      if (carveKindOf(ownerRoom) !== roomKind) return false
      if (isRoomLocked(doc, ownerRoom)) return false
      if (doc.assemblies?.length) {
        const otherAssembly = layersById.get(ownerRoom.layerId ?? '')
        if (otherAssembly !== roomOwnerAssembly) return false
        if (wall.layerId !== undefined && layersById.get(wall.layerId) !== roomOwnerAssembly) return false
      }
      return true
    }

    const makeWall = (startMm: PointMm, endMm: PointMm, isOuter: boolean): WallV2 => {
      const exact = pickExactSourceWall(startMm, endMm, spec.sourceWalls)
      if (exact) {
        retainedOldWallIds.add(exact.id)
        const preserved: WallV2 = {
          ...exact,
          buildingId: building!.id,
          roomIds: [room.id],
          openings: exact.openings.map(o => ({ ...o, wallId: exact.id })),
        }
        return preserved
      }
      const base: WallV2 = {
        id: allocate('wall'),
        floorId,
        buildingId: building!.id,
        startMm,
        endMm,
        thicknessMm: wallDefaults.thicknessMm,
        heightMm: wallDefaults.heightMm,
        elevationMm: wallDefaults.elevationMm,
        style: wallDefaults.style,
        roomIds: [room.id],
        blocksSight: true,
        blocksMovement: true,
        openings: [],
        ...(room.spaceId && { spaceId: room.spaceId }),
        ...(wallDefaults.layerId !== undefined && { layerId: wallDefaults.layerId }),
        ...(wallDefaults.packId !== undefined && { packId: wallDefaults.packId }),
      }
      if (!isOuter) return base
      const collinear = pickCollinearSourceWall(startMm, endMm, spec.sourceWalls)
      return collinear ? inheritWallAppearance(base, collinear) : base
    }

    // Build outer perimeter walls (with safe wall sharing against eligible neighbors).
    const outer = room.polygonMm
    for (let i = 0; i < outer.length; i++) {
      const startMm = outer[i]
      const endMm = outer[(i + 1) % outer.length]
      if (samePoint(startMm, endMm)) continue
      const edge = segmentFrame(startMm, endMm)

      // Attempt to match surviving walls on this edge.
      const shareMatches: { wallIndex: number; match: WallMatch }[] = []
      let covered: { from: number; to: number }[] = [{ from: 0, to: edge.length }]
      const candidates = survivingWalls.flatMap((wall, wallIndex) => {
        if (!canShareWithWall(wall)) return []
        const match = overlapOnEdge(edge, wall)
        return match ? [{ wallIndex, match }] : []
      }).sort((a, b) => a.match.error - b.match.error || (b.match.to - b.match.from) - (a.match.to - a.match.from))

      const acceptedByWall = new Map<number, { from: number; to: number }[]>()
      for (const candidate of candidates) {
        const { match, wallIndex } = candidate
        const offsetOnWall = (off: number) => match.wallFrom
          + (match.wallTo - match.wallFrom) * (off - match.from) / (match.to - match.from)
        const nextCovered: { from: number; to: number }[] = []
        for (const span of covered) {
          const from = Math.max(span.from, match.from)
          const to = Math.min(span.to, match.to)
          if (to - from < EPSILON_MM) {
            nextCovered.push(span)
            continue
          }
          const wFrom = offsetOnWall(from)
          const wTo = offsetOnWall(to)
          if (samePoint(roundPointMm(pointAt(match.frame, wFrom)), roundPointMm(pointAt(match.frame, wTo)))) {
            nextCovered.push(span)
            continue
          }
          const spans = acceptedByWall.get(wallIndex) ?? []
          spans.push({ from: Math.min(wFrom, wTo), to: Math.max(wFrom, wTo) })
          acceptedByWall.set(wallIndex, spans)
          shareMatches.push({ wallIndex, match: { ...match, from, to, wallFrom: wFrom, wallTo: wTo } })
          if (from > span.from) nextCovered.push({ from: span.from, to: from })
          if (to < span.to) nextCovered.push({ from: to, to: span.to })
        }
        covered = nextCovered
        if (!covered.length) break
      }

      // Verify every wall split succeeds without slicing an opening.
      const splitResults = new Map<number, WallV2[]>()
      let splitFailed = false
      for (const [wallIndex, spans] of acceptedByWall) {
        const split = tryShareWallSpans(survivingWalls[wallIndex], spans, room.id, allocate)
        if (!split) {
          splitFailed = true
          break
        }
        splitResults.set(wallIndex, split)
      }

      if (splitFailed || !shareMatches.length) {
        // Fallback: emit independent exterior wall.
        const wall = makeWall(startMm, endMm, true)
        newWallTargetIndices.add(createdWalls.length)
        createdWalls.push(wall)
        continue
      }

      // Commit splits into survivingWalls.
      const nextSurviving: WallV2[] = []
      for (let w = 0; w < survivingWalls.length; w++) {
        const pieces = splitResults.get(w)
        if (pieces) nextSurviving.push(...pieces)
        else nextSurviving.push(survivingWalls[w])
      }
      survivingWalls = nextSurviving

      // Emit exterior walls for any uncovered gaps along the edge.
      shareMatches.sort((a, b) => a.match.from - b.match.from)
      let cursor = startMm
      for (const { match } of shareMatches) {
        const segStart = roundPointMm(pointAt(match.frame, match.wallFrom))
        if (!samePoint(cursor, segStart)) {
          const wall = makeWall(cursor, segStart, true)
          newWallTargetIndices.add(createdWalls.length)
          createdWalls.push(wall)
        }
        cursor = roundPointMm(pointAt(match.frame, match.wallTo))
      }
      if (!samePoint(cursor, endMm)) {
        const wall = makeWall(cursor, endMm, true)
        newWallTargetIndices.add(createdWalls.length)
        createdWalls.push(wall)
      }
    }

    // Build solid closed perimeter walls around every carved interior hole (rock pillars).
    for (const hole of room.holesMm ?? []) {
      for (let i = 0; i < hole.length; i++) {
        const startMm = hole[i]
        const endMm = hole[(i + 1) % hole.length]
        if (samePoint(startMm, endMm)) continue
        const wall = makeWall(startMm, endMm, false)
        newWallTargetIndices.add(createdWalls.length)
        createdWalls.push(wall)
      }
    }
  }

  // Re-attach surviving openings from non-retained removed exclusive walls onto matching rebuilt edges.
  const targetList = createdWalls.flatMap((wall, index) => (newWallTargetIndices.has(index)
    ? [{ index, frame: segmentFrame(wall.startMm, wall.endMm) }]
    : []))
  for (const srcWall of removedExclusiveWalls) {
    // Internal walls between merged rooms are removed along with their openings.
    if (srcWall.roomIds.length !== 1 || retainedOldWallIds.has(srcWall.id) || !srcWall.openings.length) continue
    const srcFrame = segmentFrame(srcWall.startMm, srcWall.endMm)
    if (srcFrame.length < EPSILON_MM) continue
    for (const opening of srcWall.openings) {
      const center = pointAt(srcFrame, opening.centerOffsetMm)
      let best: { index: number; offset: number; dot: number; dist: number } | undefined
      for (const target of targetList) {
        const targetWall = createdWalls[target.index]
        if (isLayerLockedLocal(doc, targetWall.layerId)) continue
        const dot = srcFrame.ux * target.frame.ux + srcFrame.uy * target.frame.uy
        if (Math.abs(dot) < MIN_ALIGNMENT) continue
        if (lineDistanceMm(target.frame, center) > WALL_SNAP_MM + EPSILON_MM) continue
        const offset = along(target.frame, center)
        if (offset < -EPSILON_MM || offset > target.frame.length + EPSILON_MM) continue
        const placement = clampOpeningOnWall(targetWall, offset, opening.widthMm)
        if (!placement || placement.widthMm !== opening.widthMm) continue
        const placedPt = pointAt(target.frame, placement.centerOffsetMm)
        const dist = distance(center, placedPt)
        if (dist > WALL_SNAP_MM + EPSILON_MM) continue
        if (!best || dist < best.dist) {
          best = { index: target.index, offset: placement.centerOffsetMm, dot, dist }
        }
      }
      if (!best) continue
      const targetWall = createdWalls[best.index]
      const reversed = best.dot < 0
      const hingeSide = reversed && opening.hingeSide
        ? (opening.hingeSide === 'left' ? 'right' as const : 'left' as const)
        : opening.hingeSide
      createdWalls[best.index] = {
        ...targetWall,
        openings: [
          ...targetWall.openings,
          {
            ...opening,
            wallId: targetWall.id,
            centerOffsetMm: best.offset,
            ...(hingeSide !== undefined && { hingeSide }),
          },
        ],
      }
    }
  }

  // Clear dangling building references from any surviving wall/room whose old building was removed.
  const clearBuildingRef = <T extends { buildingId?: Id }>(entity: T): T => {
    if (entity.buildingId === undefined || !emptyBuildingIds.has(entity.buildingId)) return entity
    const next = { ...entity }
    delete next.buildingId
    return next
  }

  const finalWalls = [...survivingWalls.map(clearBuildingRef), ...createdWalls]
  const finalRooms = [...survivingRooms.map(clearBuildingRef), ...createdRooms]

  // Reassign props/lights that belonged to removed rooms (or fell into a newly carved hole/erased area).
  const newRoomsOnFloor = createdRooms
  const updateOccupant = <T extends { floorId: Id; roomId?: Id; spaceId?: Id; positionMm: PointMm; visibility: Visibility }>(entity: T): T => {
    if (entity.floorId !== floorId) return entity
    const oldRoom = entity.roomId !== undefined && removedRoomIds.has(entity.roomId) ? oldRoomsById.get(entity.roomId) : undefined
    const matchedNew = newRoomsOnFloor.findLast(room => pointInRoomFootprintMm(entity.positionMm, room))
    if (oldRoom) {
      if (matchedNew) {
        const preservePrivacy = oldRoom.visibility === 'gm' || matchedNew.visibility === 'gm'
        return {
          ...entity,
          roomId: matchedNew.id,
          visibility: preservePrivacy ? 'gm' : entity.visibility,
        }
      }
      return removeRoomReference(entity, oldRoom)
    }
    if (entity.roomId === undefined && matchedNew) {
      // Only check privacy preservation if entity is inside a GM-only carved room.
      if (matchedNew.visibility === 'gm' && entity.visibility !== 'gm') {
        return { ...entity, visibility: 'gm' }
      }
    }
    return entity
  }

  // Clean up any stairConnection paths that reference deleted or relocated rooms.
  const finalPaths = doc.paths.flatMap(path => {
    const conn = path.stairConnection
    if (!conn) return [path]
    const touchesRemoved = removedRoomIds.has(conn.fromRoomId) || removedRoomIds.has(conn.toRoomId)
    if (!touchesRemoved) return [path]
    const startPt = path.centerlineMm[0]
    const endPt = path.centerlineMm.at(-1)
    if (!startPt || !endPt) return []
    const resolveRoom = (oldId: Id, pt: PointMm): RoomV2 | undefined => {
      if (!removedRoomIds.has(oldId)) return roomsById.get(oldId)
      return newRoomsOnFloor.find(room => pointInRoomFootprintMm(pt, room))
    }
    const fromRoom = resolveRoom(conn.fromRoomId, startPt)
    const toRoom = resolveRoom(conn.toRoomId, endPt)
    if (!fromRoom || !toRoom || fromRoom.floorId === toRoom.floorId) return []
    if (!pointInPolygonMm(startPt, fromRoom.polygonMm) || !pointInPolygonMm(endPt, toRoom.polygonMm)) return []
    if (!replacementRoomIds.has(fromRoom.id) && !replacementRoomIds.has(toRoom.id)) return [path]
    return [{
      ...path,
      stairConnection: { fromRoomId: fromRoom.id, toRoomId: toRoom.id },
      visibility: fromRoom.visibility === 'gm' || toRoom.visibility === 'gm' ? 'gm' as const : path.visibility,
    }]
  })

  return {
    ...doc,
    buildings,
    rooms: finalRooms,
    walls: finalWalls,
    paths: finalPaths,
    props: doc.props.map(updateOccupant),
    lights: doc.lights.map(updateOccupant),
  }
}

function getRoomWallDefaults(
  doc: WorldDocumentV2,
  room: RoomV2,
  fallback: CarveDefaults,
  override?: Partial<Pick<RoomCarveInput, 'wallStyle' | 'wallThicknessMm' | 'wallHeightMm'>>,
): WallDefaults {
  const roomWalls = doc.walls.filter(w => w.floorId === room.floorId && w.roomIds.includes(room.id))
  const exclusive = roomWalls.filter(w => w.roomIds.length === 1)
  const building = room.buildingId ? doc.buildings.find(b => b.id === room.buildingId) : undefined
  const ref = exclusive.find(w => w.style === building?.wallStyle) ?? exclusive[0] ?? roomWalls[0]
  return {
    style: override?.wallStyle ?? ref?.style ?? building?.wallStyle ?? fallback.wallStyle,
    thicknessMm: override?.wallThicknessMm ?? ref?.thicknessMm ?? fallback.wallThicknessMm,
    heightMm: override?.wallHeightMm ?? ref?.heightMm ?? fallback.wallHeightMm,
    elevationMm: room.elevationMm,
    ...(room.layerId !== undefined && { layerId: room.layerId }),
    ...(room.packId !== undefined && { packId: room.packId }),
    ...(room.spaceId !== undefined && { spaceId: room.spaceId }),
  }
}

/**
 * Unified L1 pure boolean carve / merge / erase engine for rooms, dungeon halls, and caverns.
 * Enforces privacy firewalls (public strokes never alter or leak GM secret rooms) and
 * maintains complete wall/opening/building integrity with integer-mm coordinates.
 */
export function carveRoomSpace(
  doc: WorldDocumentV2,
  input: RoomCarveInput,
  reservedIds?: ReadonlySet<Id>,
): { doc: WorldDocumentV2; result: RoomCarveResult } | null {
  const floor = doc.floors.find(candidate => candidate.id === input.floorId)
  if (!floor) return null

  const defaults = defaultCarveDefaults(input.carveKind)
  const visibility: Visibility = input.visibility ?? 'public'
  const elevationMm = input.elevationMm ?? floor.elevationMm
  const floorMaterial = input.floorMaterial ?? defaults.floorMaterial
  const wallStyle = input.wallStyle ?? defaults.wallStyle
  const wallThicknessMm = input.wallThicknessMm ?? defaults.wallThicknessMm
  const wallHeightMm = input.wallHeightMm ?? defaults.wallHeightMm

  let rawRing: PointMm[]
  try {
    rawRing = removeCollinearPoints(input.polygonMm)
  } catch {
    return null
  }
  if (!isSimpleRingMm(rawRing, MIN_POLYGON_AREA_MM2)) return null

  // Optional deterministic organic crags for cavern brush additions.
  if (input.operation === 'add' && input.carveKind === 'cavern' && input.mode === 'brush') {
    rawRing = roughenCavernRingMm(rawRing, input.seed)
  }

  let strokeClip: Polygon[] = [[ringToClip(rawRing)]]
  const floorRooms = doc.rooms.filter(room => room.floorId === floor.id)

  // Privacy firewall: public operations must never touch or overlap GM secret rooms.
  let clippedBySecret = false
  if (visibility !== 'gm') {
    const secretClips = floorRooms
      .filter(room => room.visibility !== 'public')
      .map(roomToClipPolygon)
    if (secretClips.length) {
      const beforeClip = strokeClip
      strokeClip = polygonClipping.difference(strokeClip, ...secretClips)
      if (!strokeClip.length) return null
      if (secretClips.some(secret => polygonClipping.intersection(beforeClip, secret).length > 0)) {
        clippedBySecret = true
      }
    }
  }

  const allocate = createWorldIdAllocator(doc, reservedIds)
  const oldRoomsById = new Map(floorRooms.map(room => [room.id, room]))

  if (input.operation === 'add') {
    const lockedOrSpecial = (room: RoomV2) => isRoomLocked(doc, room) || isSpecialNonCarvableRoom(room)
    const eligibleRooms = floorRooms.filter(room =>
      !lockedOrSpecial(room)
      && carveKindOf(room) === input.carveKind
      && room.visibility === visibility
      && room.elevationMm === elevationMm)
    const eligibleIds = new Set(eligibleRooms.map(room => room.id))
    const obstacleRooms = floorRooms.filter(room => !eligibleIds.has(room.id))

    const strokeShapes = clipMultiPolygonToShapes(strokeClip)
    if (!strokeShapes.length) return null

    // Check whether rect/polygon without mergeExplicit has positive-area overlap with any existing room.
    if ((input.mode === 'rect' || input.mode === 'polygon') && !input.mergeExplicit && !clippedBySecret) {
      const hasAnyOverlap = floorRooms.some(room => {
        const roomPoly = roomToClipPolygon(room)
        const roomBounds = boundsOfPointsMm(room.polygonMm)
        if (!roomBounds) return false
        return strokeShapes.some(shape => {
          const shapeBounds = boundsOfPointsMm(shape.outerMm)
          if (!shapeBounds) return false
          return polygonsOverlapOrTouch([ringToClip(shape.outerMm), ...shape.holesMm.map(ringToClip)], shapeBounds, roomPoly, roomBounds, false)
        })
      })
      if (!hasAnyOverlap && strokeShapes.length === 1 && strokeShapes[0].holesMm.length === 0) {
        let inserted: ReturnType<typeof addRoomWithSharedWalls>
        try {
          inserted = addRoomWithSharedWalls(doc, {
            floorId: floor.id,
            polygonMm: strokeShapes[0].outerMm,
            floorMaterial,
            wallStyle,
            wallThicknessMm,
            wallHeightMm,
            visibility,
            elevationMm,
            name: input.name ?? defaults.name,
            purpose: input.purpose ?? '',
            ...(input.layerId !== undefined && { layerId: input.layerId }),
            ...(input.packId !== undefined && { packId: input.packId }),
          }, reservedIds)
        } catch (error) {
          if (error instanceof RangeError) return null
          throw error
        }
        let nextDoc = inserted.doc
        const roomIndex = nextDoc.rooms.findIndex(r => r.id === inserted.roomId)
        if (roomIndex >= 0) {
          nextDoc = {
            ...nextDoc,
            rooms: nextDoc.rooms.with(roomIndex, {
              ...nextDoc.rooms[roomIndex],
              carveKind: input.carveKind,
            }),
          }
        }
        if (input.carveKind === 'dungeon' || input.carveKind === 'cavern') {
          const bIndex = nextDoc.buildings.findIndex(b => b.id === inserted.buildingId)
          if (bIndex >= 0) {
            const building = nextDoc.buildings[bIndex]
            const allCaveLike = building.roomIds.every(id => {
              const r = nextDoc.rooms.find(room => room.id === id)
              const k = r ? carveKindOf(r) : 'room'
              return k === 'dungeon' || k === 'cavern'
            })
            if (allCaveLike && building.roof.style !== 'none') {
              nextDoc = {
                ...nextDoc,
                buildings: nextDoc.buildings.with(bIndex, {
                  ...building,
                  roof: { ...building.roof, style: 'none' },
                }),
              }
            }
          }
        }
        return {
          doc: nextDoc,
          result: { primaryRoomId: inserted.roomId, affectedRoomIds: [inserted.roomId] },
        }
      }
    }

    // Merge path: subtract non-eligible obstacle rooms (locked, different visibility, different carveKind, etc.).
    let effectiveStrokes = strokeClip
    if (obstacleRooms.length) {
      effectiveStrokes = polygonClipping.difference(effectiveStrokes, ...obstacleRooms.map(roomToClipPolygon))
    }
    const cleanStrokes = clipMultiPolygonToShapes(effectiveStrokes)
    if (!cleanStrokes.length) return null
    const effectivePolys: Polygon[] = cleanStrokes.map(s => [ringToClip(s.outerMm), ...s.holesMm.map(ringToClip)])
    const effectiveBounds = cleanStrokes.map(s => boundsOfPointsMm(s.outerMm)!)

    // Match eligible rooms that overlap OR touch any effective stroke polygon.
    const includeTouch = input.mode === 'brush' || input.mergeExplicit === true
    const matchedRooms = eligibleRooms.filter(room => {
      const roomPoly = roomToClipPolygon(room)
      const roomBounds = boundsOfPointsMm(room.polygonMm)
      if (!roomBounds) return false
      return effectivePolys.some((poly, idx) =>
        polygonsOverlapOrTouch(poly, effectiveBounds[idx], roomPoly, roomBounds, includeTouch))
    })

    // Union effective strokes with matched rooms.
    const unionInputs: Polygon[] = [
      ...effectivePolys,
      ...matchedRooms.map(roomToClipPolygon),
    ]
    const unionResult = polygonClipping.union(unionInputs[0], ...unionInputs.slice(1))
    const mergedShapes = clipMultiPolygonToShapes(unionResult)
    if (!mergedShapes.length) return null

    // Skip no-op when brushing purely inside an existing matching room without changing shape.
    if (matchedRooms.length === mergedShapes.length) {
      const beforeShapes: CarvedShape[] = matchedRooms.map(r => ({
        outerMm: removeCollinearPoints(r.polygonMm),
        holesMm: (r.holesMm ?? []).map(removeCollinearPoints),
        areaMm2: polygonAreaMm2(r.polygonMm),
      }))
      if (shapesEqual(beforeShapes, mergedShapes)) return null
    }

    // Pick primary existing room (largest matched room).
    const sortedMatched = matchedRooms.toSorted((a, b) => polygonAreaMm2(b.polygonMm) - polygonAreaMm2(a.polygonMm))
    const primaryRoom = sortedMatched[0]
    const removedRoomIds = new Set(matchedRooms.map(r => r.id))
    const allSourceWalls = doc.walls.filter(w => w.floorId === floor.id && w.roomIds.some(id => removedRoomIds.has(id)))

    const preferredBuilding = primaryRoom?.buildingId
      ? doc.buildings.find(b => b.id === primaryRoom.buildingId)
      : primaryRoom
        ? doc.buildings.find(b => b.floorId === floor.id && b.roomIds.includes(primaryRoom.id))
        : undefined

    const baseWallDefaults: WallDefaults = primaryRoom
      ? getRoomWallDefaults(doc, primaryRoom, defaults, {
          wallStyle: input.wallStyle,
          wallThicknessMm: input.wallThicknessMm,
          wallHeightMm: input.wallHeightMm,
        })
      : {
          style: wallStyle,
          thicknessMm: wallThicknessMm,
          heightMm: wallHeightMm,
          elevationMm,
          ...(input.layerId !== undefined && { layerId: input.layerId }),
          ...(input.packId !== undefined && { packId: input.packId }),
        }

    const replacements: ReplacementRoomSpec[] = mergedShapes.map((shape, index) => {
      const isPrimary = index === 0 && primaryRoom !== undefined
      const roomId = isPrimary ? primaryRoom.id : allocate('room')
      const baseRoom: RoomV2 = primaryRoom
        ? {
            id: roomId,
            floorId: floor.id,
            name: primaryRoom.name,
            purpose: primaryRoom.purpose,
            polygonMm: shape.outerMm,
            ...(shape.holesMm.length > 0 && { holesMm: shape.holesMm }),
            carveKind: input.carveKind,
            elevationMm: primaryRoom.elevationMm,
            floorMaterial: primaryRoom.floorMaterial,
            visibility: primaryRoom.visibility,
            ...(primaryRoom.layerId !== undefined && { layerId: primaryRoom.layerId }),
            ...(primaryRoom.packId !== undefined && { packId: primaryRoom.packId }),
            ...(primaryRoom.spaceId !== undefined && { spaceId: primaryRoom.spaceId }),
            ...(primaryRoom.floorTextureAssetId !== undefined && { floorTextureAssetId: primaryRoom.floorTextureAssetId }),
            ...(primaryRoom.surfaceAssetRef !== undefined && { surfaceAssetRef: primaryRoom.surfaceAssetRef }),
            ...(isPrimary && primaryRoom.mapLabel !== undefined && { mapLabel: primaryRoom.mapLabel }),
            ...(isPrimary && primaryRoom.address !== undefined && { address: primaryRoom.address }),
            ...(primaryRoom.supportElevationMm !== undefined && { supportElevationMm: primaryRoom.supportElevationMm }),
            ...(primaryRoom.fusionMode !== undefined && { fusionMode: primaryRoom.fusionMode }),
          }
        : {
            id: roomId,
            floorId: floor.id,
            name: input.name ?? defaults.name,
            purpose: input.purpose ?? '',
            polygonMm: shape.outerMm,
            ...(shape.holesMm.length > 0 && { holesMm: shape.holesMm }),
            carveKind: input.carveKind,
            elevationMm,
            floorMaterial,
            visibility,
            ...(input.layerId !== undefined && { layerId: input.layerId }),
            ...(input.packId !== undefined && { packId: input.packId }),
          }
      return {
        room: baseRoom,
        sourceWalls: allSourceWalls,
        wallDefaults: baseWallDefaults,
        preferredBuilding: isPrimary ? preferredBuilding : undefined,
      }
    })

    const nextDoc = rebuildRoomsTopology(doc, floor.id, removedRoomIds, oldRoomsById, replacements, allocate)
    const affectedRoomIds = replacements.map(r => r.room.id)
    return {
      doc: nextDoc,
      result: {
        primaryRoomId: affectedRoomIds[0] ?? null,
        affectedRoomIds,
      },
    }
  }

  // operation === 'erase'
  const erasePolys = clipMultiPolygonToShapes(strokeClip).map(s => [ringToClip(s.outerMm), ...s.holesMm.map(ringToClip)] as Polygon)
  if (!erasePolys.length) return null
  const eraseMulti: MultiPolygon = erasePolys

  const candidateRooms = floorRooms.filter(room => {
    if (isRoomLocked(doc, room) || isSpecialNonCarvableRoom(room)) return false
    if (visibility !== 'gm' && room.visibility !== 'public') return false
    return true
  })

  const removedRoomIds = new Set<Id>()
  const replacements: ReplacementRoomSpec[] = []
  const affectedRoomIds: Id[] = []
  let primaryRoomId: Id | null = null
  let anyChanged = false

  for (const room of candidateRooms) {
    const roomPoly = roomToClipPolygon(room)
    const roomBounds = boundsOfPointsMm(room.polygonMm)
    if (!roomBounds) continue
    const touchesErase = erasePolys.some(erasePoly => {
      const eBounds = boundsOfPointsMm(erasePoly[0].map(([x, y]) => ({ x, y })))
      return eBounds ? polygonsOverlapOrTouch(erasePoly, eBounds, roomPoly, roomBounds, false) : false
    })
    if (!touchesErase) continue

    const diff = polygonClipping.difference(roomPoly, ...eraseMulti)
    const remainingShapes = clipMultiPolygonToShapes(diff)
    const originalShape: CarvedShape = {
      outerMm: removeCollinearPoints(room.polygonMm),
      holesMm: (room.holesMm ?? []).map(removeCollinearPoints),
      areaMm2: polygonAreaMm2(room.polygonMm),
    }
    if (shapesEqual([originalShape], remainingShapes)) continue

    anyChanged = true
    removedRoomIds.add(room.id)

    if (!remainingShapes.length) {
      // Room completely erased.
      affectedRoomIds.push(room.id)
      continue
    }

    const roomSourceWalls = doc.walls.filter(w => w.floorId === floor.id && w.roomIds.includes(room.id))
    const roomBuilding = room.buildingId
      ? doc.buildings.find(b => b.id === room.buildingId)
      : doc.buildings.find(b => b.floorId === floor.id && b.roomIds.includes(room.id))
    const wallDefaults = getRoomWallDefaults(doc, room, defaultCarveDefaults(carveKindOf(room)))

    remainingShapes.forEach((shape, index) => {
      const keepOriginalId = index === 0
      const roomId = keepOriginalId ? room.id : allocate('room')
      affectedRoomIds.push(roomId)
      if (primaryRoomId === null) primaryRoomId = roomId

      const nextRoom: RoomV2 = {
        id: roomId,
        floorId: room.floorId,
        name: room.name,
        purpose: room.purpose,
        polygonMm: shape.outerMm,
        ...(shape.holesMm.length > 0 && { holesMm: shape.holesMm }),
        ...(room.carveKind !== undefined && { carveKind: room.carveKind }),
        elevationMm: room.elevationMm,
        floorMaterial: room.floorMaterial,
        visibility: room.visibility,
        ...(room.layerId !== undefined && { layerId: room.layerId }),
        ...(room.packId !== undefined && { packId: room.packId }),
        ...(room.spaceId !== undefined && { spaceId: room.spaceId }),
        ...(room.floorTextureAssetId !== undefined && { floorTextureAssetId: room.floorTextureAssetId }),
        ...(room.surfaceAssetRef !== undefined && { surfaceAssetRef: room.surfaceAssetRef }),
        ...(keepOriginalId && room.mapLabel !== undefined && { mapLabel: room.mapLabel }),
        ...(keepOriginalId && room.address !== undefined && { address: room.address }),
        ...(room.supportElevationMm !== undefined && { supportElevationMm: room.supportElevationMm }),
        ...(room.fusionMode !== undefined && { fusionMode: room.fusionMode }),
      }

      replacements.push({
        room: nextRoom,
        sourceWalls: roomSourceWalls,
        wallDefaults,
        preferredBuilding: keepOriginalId ? roomBuilding : undefined,
      })
    })
  }

  if (!anyChanged) return null

  const nextDoc = rebuildRoomsTopology(doc, floor.id, removedRoomIds, oldRoomsById, replacements, allocate)
  return {
    doc: nextDoc,
    result: {
      primaryRoomId,
      affectedRoomIds,
    },
  }
}
