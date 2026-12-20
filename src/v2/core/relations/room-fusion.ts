import polygonClipping from 'polygon-clipping'
import type { MultiPolygon, Polygon, Ring } from 'polygon-clipping'
import { pointInPolygonMm } from '../audience.js'
import { cleanPointsMm, polygonAreaMm2, roundPointMm } from '../drawing.js'
import {
  clampOpeningOnWall,
  DEFAULT_WALL_STYLE,
  distancePointToSegmentMm,
  wallLengthMm,
} from '../topology.js'
import type {
  FloorV2,
  Id,
  OpeningV2,
  PathV2,
  PointMm,
  RoomV2,
  WallV2,
  WorldViewV2,
} from '../world.js'
import { createHeightSamplerMm } from './height-sample.js'
import type {
  DerivedFoundationSegmentV2,
  DerivedFoundationV2,
  DerivedRelationRecordV2,
  ResolvedRelationsConfigV2,
  RoomFusionModeV2,
} from './types.js'

const ELEVATION_COMPAT_MM = 150
const MIN_FUSION_OVERLAP_AREA_MM2 = 10_000
const WALL_CLIP_INSET_MM = 30
const MIN_CLIPPED_WALL_LENGTH_MM = 200
const MIN_FUSION_WALL_STUB_MM = 10
const MIN_AUTO_DOOR_WALL_LENGTH_MM = 1200
const MIN_AUTO_DOOR_CIRCLE_WALL_LENGTH_MM = 500
const AUTO_DOOR_APPROACH_MARGIN_MM = 1200
const AUTO_DOOR_PROBE_OFFSET_MM = 350
const AUTO_DOOR_MIN_FITTED_WIDTH_MM = 600
const AUTO_DOOR_CIRCLE_MIN_FITTED_WIDTH_MM = 400
const AUTO_DOOR_MIN_V_MM = -100
const PARTY_DOOR_TOUCH_TOL_MM = 40
const PARTY_DOOR_MIN_SHARED_MM = 800
const PARTY_DOOR_CIRCLE_MIN_SHARED_MM = 500
const PARTY_DOOR_MIN_WIDTH_MM = 600
const PARTY_DOOR_CIRCLE_MIN_WIDTH_MM = 400
const FOUNDATION_CHUNK_MAX_MM = 600
const FOUNDATION_MIN_DROP_MM = 40
const BOUNDARY_TOL_MM = 1
const PARAM_EPS = 1e-4

export interface RoomFusionResult {
  rooms: RoomV2[]
  walls: WallV2[]
  records: DerivedRelationRecordV2[]
  foundations: DerivedFoundationV2[]
  /** Maps every derived fused/clipped wall ID back to its original source wall ID. */
  wallSourceIds: Map<Id, Id>
}

export interface RoomFusionStepResult {
  rooms: RoomV2[]
  walls: WallV2[]
  records: DerivedRelationRecordV2[]
  wallSourceIds: Map<Id, Id>
}

export interface WallClipStepResult {
  walls: WallV2[]
  records: DerivedRelationRecordV2[]
  wallSourceIds: Map<Id, Id>
}

export interface AutoDoorStepResult {
  walls: WallV2[]
  records: DerivedRelationRecordV2[]
}

export interface SlopeFoundationStepResult {
  foundations: DerivedFoundationV2[]
  records: DerivedRelationRecordV2[]
}

interface Interval {
  from: number
  to: number
}

interface BBox {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

function compareIds(a: Id, b: Id): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function sortedPair(a: Id, b: Id): [Id, Id] {
  return compareIds(a, b) <= 0 ? [a, b] : [b, a]
}

function elevationCompatible(elevA: number, elevB: number): boolean {
  return Math.abs(elevA - elevB) <= ELEVATION_COMPAT_MM
}

function effectiveFusionMode(room: RoomV2): RoomFusionModeV2 {
  return room.fusionMode ?? 'open-merge'
}

function ringBBox(points: readonly PointMm[]): BBox {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  return { minX, minY, maxX, maxY }
}

function bboxesOverlap(a: BBox, b: BBox, pad = 0): boolean {
  return (
    a.maxX + pad >= b.minX &&
    b.maxX + pad >= a.minX &&
    a.maxY + pad >= b.minY &&
    b.maxY + pad >= a.minY
  )
}

function toClipPolygon(points: readonly PointMm[]): Polygon {
  return [points.map(({ x, y }) => [x, y])]
}

function ringSignedArea(ring: Ring): number {
  let area = 0
  const n = ring.length
  if (n < 3) return 0
  const last = ring[n - 1]
  const closed = last[0] === ring[0][0] && last[1] === ring[0][1]
  const count = closed ? n - 1 : n
  for (let i = 0; i < count; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % count]
    area += a[0] * b[1] - a[1] * b[0]
  }
  return area / 2
}

function multiPolygonAreaMm2(mp: MultiPolygon): number {
  let total = 0
  for (const poly of mp) {
    if (!poly.length) continue
    total += Math.abs(ringSignedArea(poly[0]))
    for (let h = 1; h < poly.length; h++) {
      total -= Math.abs(ringSignedArea(poly[h]))
    }
  }
  return Math.max(0, total)
}

function cleanRoomRing(room: RoomV2): PointMm[] {
  const cleaned = cleanPointsMm(room.polygonMm, true)
  return cleaned.length >= 3 && polygonAreaMm2(cleaned) > 0 ? cleaned : []
}

function pointToSegmentDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq <= 1e-12) return Math.hypot(px - ax, py - ay)
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t))
}

function pointInRing(px: number, py: number, ring: Ring): boolean {
  const n = ring.length
  if (n < 3) return false
  const closed = ring[n - 1][0] === ring[0][0] && ring[n - 1][1] === ring[0][1]
  const count = closed ? n - 1 : n
  let inside = false
  for (let i = 0, j = count - 1; i < count; j = i++) {
    const ax = ring[j][0]
    const ay = ring[j][1]
    const bx = ring[i][0]
    const by = ring[i][1]
    if ((ay > py) !== (by > py)) {
      const xIntersect = ax + ((py - ay) * (bx - ax)) / (by - ay)
      if (px < xIntersect) inside = !inside
    }
  }
  return inside
}

type RingLocation = 'inside' | 'boundary' | 'outside'

function classifyPointInMultiPolygon(
  px: number,
  py: number,
  mp: MultiPolygon,
  boundaryTolMm = BOUNDARY_TOL_MM,
): RingLocation {
  for (const poly of mp) {
    for (const ring of poly) {
      const count = ring.length
      if (count < 2) continue
      const closed = ring[count - 1][0] === ring[0][0] && ring[count - 1][1] === ring[0][1]
      const edges = closed ? count - 1 : count
      for (let i = 0; i < edges; i++) {
        const a = ring[i]
        const b = ring[(i + 1) % count]
        if (pointToSegmentDist(px, py, a[0], a[1], b[0], b[1]) <= boundaryTolMm) {
          return 'boundary'
        }
      }
    }
  }
  for (const poly of mp) {
    if (!poly.length || !pointInRing(px, py, poly[0])) continue
    let inHole = false
    for (let h = 1; h < poly.length; h++) {
      if (pointInRing(px, py, poly[h])) {
        inHole = true
        break
      }
    }
    if (!inHole) return 'inside'
  }
  return 'outside'
}

function collectSegmentSplitParams(
  ax: number,
  ay: number,
  ux: number,
  uy: number,
  length: number,
  mp: MultiPolygon,
): number[] {
  const params: number[] = [0, length]
  const pushParam = (t: number) => {
    if (t > PARAM_EPS && t < length - PARAM_EPS) params.push(t)
  }

  for (const poly of mp) {
    for (const ring of poly) {
      const count = ring.length
      if (count < 2) continue
      const closed = ring[count - 1][0] === ring[0][0] && ring[count - 1][1] === ring[0][1]
      const edges = closed ? count - 1 : count
      for (let i = 0; i < edges; i++) {
        const c = ring[i]
        const d = ring[(i + 1) % count]
        const ex = d[0] - c[0]
        const ey = d[1] - c[1]
        const denom = ux * ey - uy * ex
        const rx = c[0] - ax
        const ry = c[1] - ay
        if (Math.abs(denom) <= 1e-9) {
          // Parallel / collinear: if close to the ray line, include projected edge endpoints.
          const perp = Math.abs(rx * uy - ry * ux)
          if (perp <= BOUNDARY_TOL_MM) {
            pushParam(rx * ux + ry * uy)
            pushParam((d[0] - ax) * ux + (d[1] - ay) * uy)
          }
          continue
        }
        const t = (rx * ey - ry * ex) / denom
        const s = (rx * uy - ry * ux) / denom
        if (s >= -1e-6 && s <= 1 + 1e-6) {
          pushParam(t)
        }
      }
    }
  }

  params.sort((a, b) => a - b)
  const deduped: number[] = [params[0]]
  for (let i = 1; i < params.length; i++) {
    if (params[i] - deduped[deduped.length - 1] > PARAM_EPS) {
      deduped.push(params[i])
    }
  }
  return deduped
}

function classifyWallIntervals(
  wall: Pick<WallV2, 'startMm' | 'endMm'>,
  mp: MultiPolygon,
): { from: number; to: number; location: RingLocation }[] {
  const length = wallLengthMm(wall)
  if (length <= PARAM_EPS) return []
  const ux = (wall.endMm.x - wall.startMm.x) / length
  const uy = (wall.endMm.y - wall.startMm.y) / length
  const ts = collectSegmentSplitParams(wall.startMm.x, wall.startMm.y, ux, uy, length, mp)
  const spans: { from: number; to: number; location: RingLocation }[] = []
  for (let i = 0; i < ts.length - 1; i++) {
    const from = ts[i]
    const to = ts[i + 1]
    if (to - from <= PARAM_EPS) continue
    const mid = (from + to) / 2
    const location = classifyPointInMultiPolygon(
      wall.startMm.x + ux * mid,
      wall.startMm.y + uy * mid,
      mp,
    )
    const prev = spans[spans.length - 1]
    if (prev && prev.location === location && Math.abs(prev.to - from) <= PARAM_EPS) {
      prev.to = to
    } else {
      spans.push({ from, to, location })
    }
  }
  return spans
}

function mergeIntervals(intervals: Interval[]): Interval[] {
  if (intervals.length <= 1) return intervals.map(i => ({ ...i }))
  const sorted = intervals.slice().sort((a, b) => a.from - b.from || a.to - b.to)
  const merged: Interval[] = [{ ...sorted[0] }]
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]
    const prev = merged[merged.length - 1]
    if (cur.from <= prev.to + PARAM_EPS) {
      prev.to = Math.max(prev.to, cur.to)
    } else {
      merged.push({ ...cur })
    }
  }
  return merged
}

function subtractIntervals(length: number, removed: Interval[]): Interval[] {
  const merged = mergeIntervals(removed)
  const kept: Interval[] = []
  let cursor = 0
  for (const span of merged) {
    if (span.from > cursor + PARAM_EPS) {
      kept.push({ from: cursor, to: Math.min(span.from, length) })
    }
    cursor = Math.max(cursor, span.to)
  }
  if (cursor < length - PARAM_EPS) {
    kept.push({ from: cursor, to: length })
  }
  return kept
}

function pointAlongSegment(start: PointMm, end: PointMm, length: number, offset: number): PointMm {
  if (offset <= 0) return { x: start.x, y: start.y }
  if (offset >= length) return { x: end.x, y: end.y }
  const t = offset / length
  return { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t }
}

function remapOpeningsToSegment(
  origOpenings: readonly OpeningV2[],
  segWall: WallV2,
  from: number,
  to: number,
): OpeningV2[] {
  if (!origOpenings.length) return []
  const result: OpeningV2[] = []
  const ordered = origOpenings.slice().sort((a, b) => a.centerOffsetMm - b.centerOffsetMm || compareIds(a.id, b.id))
  for (const opening of ordered) {
    if (opening.centerOffsetMm < from - PARAM_EPS || opening.centerOffsetMm > to + PARAM_EPS) continue
    const localOffset = opening.centerOffsetMm - from
    const fit = clampOpeningOnWall({ ...segWall, openings: result }, localOffset, opening.widthMm)
    if (!fit || fit.widthMm !== opening.widthMm) continue
    result.push({
      ...opening,
      wallId: segWall.id,
      centerOffsetMm: fit.centerOffsetMm,
      widthMm: fit.widthMm,
    })
  }
  return result
}

function buildDerivedWallSegment(
  orig: WallV2,
  id: Id,
  startMm: PointMm,
  endMm: PointMm,
  from: number,
  to: number,
): WallV2 {
  const seg: WallV2 = {
    ...orig,
    id,
    startMm,
    endMm,
    roomIds: orig.roomIds.slice(),
    ...(orig.pinnedRelationKeys !== undefined && { pinnedRelationKeys: orig.pinnedRelationKeys.slice() }),
    openings: [],
  }
  seg.openings = remapOpeningsToSegment(orig.openings, seg, from, to)
  return seg
}

function roomsOverlapAreaMm2(
  ringA: readonly PointMm[],
  bboxA: BBox,
  ringB: readonly PointMm[],
  bboxB: BBox,
): number {
  if (!bboxesOverlap(bboxA, bboxB, 0)) return 0
  try {
    const inter = polygonClipping.intersection(toClipPolygon(ringA), toClipPolygon(ringB))
    return inter.length ? multiPolygonAreaMm2(inter) : 0
  } catch {
    return 0
  }
}

function flushOverlap(
  a: PointMm,
  b: PointMm,
  ring: readonly PointMm[],
  tolMm: number,
): Interval | undefined {
  const len = wallLengthMm({ startMm: a, endMm: b })
  if (len <= PARAM_EPS) return
  const ux = (b.x - a.x) / len
  const uy = (b.y - a.y) / len
  let best: Interval | undefined
  for (let i = 0; i < ring.length; i++) {
    const c = ring[i]
    const d = ring[(i + 1) % ring.length]
    const edgeLen = wallLengthMm({ startMm: c, endMm: d })
    if (edgeLen <= PARAM_EPS) continue
    const vx = (d.x - c.x) / edgeLen
    const vy = (d.y - c.y) / edgeLen
    const alignment = Math.abs(ux * vx + uy * vy)
    if (alignment < Math.cos(5 * Math.PI / 180)) continue
    const tc = (c.x - a.x) * ux + (c.y - a.y) * uy
    const td = (d.x - a.x) * ux + (d.y - a.y) * uy
    const lo = Math.max(0, Math.min(tc, td))
    const hi = Math.min(len, Math.max(tc, td))
    if (hi - lo <= (best ? best.to - best.from : 0)) continue
    const pLo = pointAlongSegment(a, b, len, lo)
    const pHi = pointAlongSegment(a, b, len, hi)
    const dLo = distancePointToSegmentMm(pLo, c, d).distMm
    const dHi = distancePointToSegmentMm(pHi, c, d).distMm
    if (dLo <= tolMm && dHi <= tolMm) {
      best = { from: lo, to: hi }
    }
  }
  return best
}

function ringsTouchAlongEdge(ringA: readonly PointMm[], ringB: readonly PointMm[], tolMm = PARTY_DOOR_TOUCH_TOL_MM): boolean {
  for (let i = 0; i < ringA.length; i++) {
    const a = ringA[i]
    const b = ringA[(i + 1) % ringA.length]
    const span = flushOverlap(a, b, ringB, tolMm)
    if (span && span.to - span.from >= 1) return true
  }
  return false
}

/** Keep a single partition across an overlap. The second perimeter otherwise blocks the new doorway. */
function trimOppositePerimeter(
  walls: WallV2[], oppositeId: Id, dividerRing: PointMm[], wallSourceIds: Map<Id, Id>,
): WallV2[] {
  const mp = [toClipPolygon(dividerRing)]
  return walls.flatMap(wall => {
    if (wall.roomIds.length !== 1 || wall.roomIds[0] !== oppositeId) return [wall]
    const spans = classifyWallIntervals(wall, mp)
    if (!spans.some(s => s.location === 'inside')) return [wall]
    const length = wallLengthMm(wall)
    const originalId = wallSourceIds.get(wall.id) ?? wall.id
    return mergeIntervals(spans.filter(s => s.location !== 'inside')).flatMap(({ from, to }, i) => {
      if (to - from < MIN_FUSION_WALL_STUB_MM) return []
      const start = roundPointMm(pointAlongSegment(wall.startMm, wall.endMm, length, from))
      const end = roundPointMm(pointAlongSegment(wall.startMm, wall.endMm, length, to))
      const id = `derived:divider:${wall.id}:${i}`
      wallSourceIds.set(id, originalId)
      return [buildDerivedWallSegment(wall, id, start, end, from, to)]
    })
  })
}

function buildUnionFind(ids: readonly Id[]) {
  const parent = new Map<Id, Id>()
  for (const id of ids) parent.set(id, id)
  const find = (x: Id): Id => {
    let root = x
    while (parent.get(root) !== root) root = parent.get(root)!
    let cur = x
    while (cur !== root) {
      const next = parent.get(cur)!
      parent.set(cur, root)
      cur = next
    }
    return root
  }
  const union = (a: Id, b: Id) => {
    const ra = find(a)
    const rb = find(b)
    if (ra === rb) return
    if (compareIds(ra, rb) < 0) parent.set(rb, ra)
    else parent.set(ra, rb)
  }
  return { find, union }
}

/**
 * Non-destructive Room × Room fusion:
 * - `'open-merge'` overlapping clusters (`intersection > 10,000 mm²`): suppress interior walls
 *   strictly inside the union polygon while preserving outer perimeter walls and openings.
 * - `'open-merge'` non-overlapping adjacent rooms touching edge-to-edge keep their shared wall.
 * - `'party-door'` pairs (overlapping or sharing an edge): keep the primary divider wall and
 *   open a connecting archway/door if none exists yet.
 * - `'exterior-only'` pairs: leave walls untouched and record the relation.
 */
export function fuseOverlappingRooms(
  rooms: readonly RoomV2[],
  walls: readonly WallV2[],
  reservedDoorWalls?: ReadonlySet<Id>,
): RoomFusionStepResult {
  const records: DerivedRelationRecordV2[] = []
  const wallSourceIds = new Map<Id, Id>()
  const validRooms = rooms
    .map(room => {
      const ring = cleanRoomRing(room)
      return ring.length >= 3 ? { room, ring, bbox: ringBBox(ring), mode: effectiveFusionMode(room) } : null
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .sort((a, b) => compareIds(a.room.id, b.room.id))

  if (validRooms.length < 2) {
    return { rooms: rooms.slice(), walls: walls.slice(), records, wallSourceIds }
  }

  const roomEntryById = new Map(validRooms.map(entry => [entry.room.id, entry]))
  const uf = buildUnionFind(validRooms.map(entry => entry.room.id))
  const partyDoorPairs: { a: (typeof validRooms)[number]; b: (typeof validRooms)[number]; overlapArea: number }[] = []

  const hasSharedWall = (idA: Id, idB: Id) =>
    walls.some(w => w.roomIds.length === 2 && w.roomIds.includes(idA) && w.roomIds.includes(idB))

  for (let i = 0; i < validRooms.length; i++) {
    const a = validRooms[i]
    for (let j = i + 1; j < validRooms.length; j++) {
      const b = validRooms[j]
      if (!elevationCompatible(a.room.elevationMm, b.room.elevationMm)) continue
      if (!bboxesOverlap(a.bbox, b.bbox, PARTY_DOOR_TOUCH_TOL_MM)) continue

      const overlapArea = roomsOverlapAreaMm2(a.ring, a.bbox, b.ring, b.bbox)
      const isOverlapping = overlapArea > MIN_FUSION_OVERLAP_AREA_MM2
      const sharedWall = hasSharedWall(a.room.id, b.room.id)
      const touchesEdge = !isOverlapping && (sharedWall || ringsTouchAlongEdge(a.ring, b.ring))

      if (!isOverlapping && !touchesEdge) continue

      const pair = sortedPair(a.room.id, b.room.id)

      if (a.mode === 'exterior-only' || b.mode === 'exterior-only') {
        records.push({
          key: `fusion:${pair.join('+')}`,
          kind: 'room-room-fusion',
          entityId: pair[0],
          sourceIds: pair,
          intentOwner: { kind: 'room', id: pair[0] },
          mode: 'exterior-only',
        })
        continue
      }

      if (a.mode === 'party-door' || b.mode === 'party-door') {
        partyDoorPairs.push({ a, b, overlapArea })
        continue
      }

      // Both are 'open-merge': only merge when rooms actually overlap in area.
      if (isOverlapping) {
        uf.union(a.room.id, b.room.id)
      }
    }
  }

  // Group open-merge clusters with size >= 2.
  const clusterGroups = new Map<Id, Id[]>()
  for (const entry of validRooms) {
    if (entry.mode !== 'open-merge') continue
    const root = uf.find(entry.room.id)
    const list = clusterGroups.get(root) ?? []
    list.push(entry.room.id)
    clusterGroups.set(root, list)
  }

  interface OpenMergeCluster {
    key: string
    ids: Id[]
    idSet: Set<Id>
    unionMp: MultiPolygon
  }
  const clusters: OpenMergeCluster[] = []
  for (const ids of clusterGroups.values()) {
    if (ids.length < 2) continue
    ids.sort(compareIds)
    const polys = ids.map(id => toClipPolygon(roomEntryById.get(id)!.ring))
    const [first, ...rest] = polys
    const unionMp = polygonClipping.union(first, ...rest)
    if (!unionMp.length) continue
    const key = `fusion:${ids.join('+')}`
    clusters.push({ key, ids, idSet: new Set(ids), unionMp })
    records.push({
      key,
      kind: 'room-room-fusion',
      entityId: ids[0],
      sourceIds: ids,
      intentOwner: { kind: 'room', id: ids[0] },
      mode: 'open-merge',
    })
  }

  // Clip/suppress walls belonging exclusively to an open-merge overlapping cluster.
  let nextWalls: WallV2[] = []
  if (!clusters.length) {
    nextWalls = walls.slice()
  } else {
    for (const wall of walls) {
      if (!wall.roomIds.length) {
        nextWalls.push(wall)
        continue
      }
      const ownerCluster = clusters.find(c => wall.roomIds.every(id => c.idSet.has(id)))
      if (!ownerCluster || wall.pinnedRelationKeys?.includes(ownerCluster.key)) {
        nextWalls.push(wall)
        continue
      }
      const length = wallLengthMm(wall)
      if (length <= PARAM_EPS) continue
      const spans = classifyWallIntervals(wall, ownerCluster.unionMp)
      const kept = mergeIntervals(
        spans
          .filter(s => s.location !== 'inside')
          .map(({ from, to }) => ({ from, to })),
      ).filter(s => s.to - s.from >= MIN_FUSION_WALL_STUB_MM)

      if (!kept.length) {
        // Wall is entirely strictly inside the merged union interior -> suppress.
        continue
      }
      if (kept.length === 1 && kept[0].from <= BOUNDARY_TOL_MM && kept[0].to >= length - BOUNDARY_TOL_MM) {
        // Entire wall lies on the outer perimeter -> preserve unchanged.
        nextWalls.push(wall)
        continue
      }
      let segIdx = 0
      for (const span of kept) {
        const startMm = roundPointMm(pointAlongSegment(wall.startMm, wall.endMm, length, span.from))
        const endMm = roundPointMm(pointAlongSegment(wall.startMm, wall.endMm, length, span.to))
        if (startMm.x === endMm.x && startMm.y === endMm.y) continue
        const derivedId = `derived:fusion-wall:${wall.id}:${segIdx}`
        wallSourceIds.set(derivedId, wall.id)
        nextWalls.push(
          buildDerivedWallSegment(
            wall,
            derivedId,
            startMm,
            endMm,
            span.from,
            span.to,
          ),
        )
        segIdx++
      }
    }
  }

  // Handle 'party-door' pairs: keep primary divider wall and insert connecting door/archway.
  for (const { a, b, overlapArea } of partyDoorPairs) {
    const pair = sortedPair(a.room.id, b.room.id)
    const fusionKey = `fusion:${pair.join('+')}`
    const doorKey = `fusion-door:${pair.join('+')}`
    const intentOwnerRoom = a.mode === 'party-door' ? a.room : b.room
    const otherRoom = intentOwnerRoom.id === a.room.id ? b.room : a.room

    // First look for explicit shared walls (`roomIds` contains both rooms).
    const sharedCandidates = nextWalls
      .map((wall, idx) => ({ wall, idx, from: 0, len: wallLengthMm(wall) }))
      .filter(({ wall }) => wall.roomIds.length === 2 && wall.roomIds.includes(a.room.id) && wall.roomIds.includes(b.room.id))

    const involvesCircle = a.room.footprintKind === 'circle' || b.room.footprintKind === 'circle'
    const minSharedMm = involvesCircle ? PARTY_DOOR_CIRCLE_MIN_SHARED_MM : PARTY_DOOR_MIN_SHARED_MM
    const minDoorWidthMm = involvesCircle ? PARTY_DOOR_CIRCLE_MIN_WIDTH_MM : PARTY_DOOR_MIN_WIDTH_MM

    let candidates = sharedCandidates
    if (!candidates.length) {
      // Each visible chord of a tower and each disjoint interval of a concave room is a separate candidate.
      const overlap = overlapArea > MIN_FUSION_OVERLAP_AREA_MM2
      const mpA = [toClipPolygon(a.ring)], mpB = [toClipPolygon(b.ring)]
      candidates = nextWalls.flatMap((wall, idx) => {
        const owner = wall.roomIds[0]
        if (wall.roomIds.length !== 1 || (owner !== a.room.id && owner !== b.room.id)) return []
        const spans: Interval[] = []
        if (overlap) {
          spans.push(...classifyWallIntervals(wall, owner === a.room.id ? mpB : mpA).filter(s => s.location === 'inside'))
        } else {
          const flush = flushOverlap(wall.startMm, wall.endMm, owner === a.room.id ? b.ring : a.ring, PARTY_DOOR_TOUCH_TOL_MM)
          if (flush) spans.push(flush)
        }
        return spans.filter(span => span.to - span.from >= minSharedMm)
          .map(({ from, to }) => ({ wall, idx, from, len: to - from }))
      })
    }

    if (!candidates.length) continue
    const trim = (divider: WallV2) => {
      if (divider.roomIds.length !== 1 || overlapArea <= MIN_FUSION_OVERLAP_AREA_MM2) return
      const ownA = divider.roomIds[0] === a.room.id
      nextWalls = trimOppositePerimeter(nextWalls, ownA ? b.room.id : a.room.id, ownA ? a.ring : b.ring, wallSourceIds)
    }
    candidates.sort((x, y) => y.len - x.len || compareIds(x.wall.id, y.wall.id) || x.from - y.from)
    const fixed = candidates.find(({ wall, from, len }) =>
      reservedDoorWalls?.has(wallSourceIds.get(wall.id) ?? wall.id) ||
      wall.pinnedRelationKeys?.some(key => key === doorKey || key === fusionKey) ||
      wall.openings.some(o => o.kind === 'door' && o.centerOffsetMm >= from && o.centerOffsetMm <= from + len))
    if (fixed) {
      trim(fixed.wall)
      continue
    }
    const intent = intentOwnerRoom.autoDoorIntent ?? otherRoom.autoDoorIntent
    const style = intent?.style ?? 'archway'
    const desiredWidth = intent?.widthMm ?? 1000
    const sillMm = intent?.sillMm ?? 0
    const chosen = candidates.map(({ wall, idx, from, len }) => {
      if (wall.heightMm - sillMm < 100) return
      const width = Math.min(desiredWidth, Math.floor(len - 100))
      if (width < Math.min(minDoorWidthMm, desiredWidth)) return
      const fit = clampOpeningOnWall(wall, from + len / 2, width)
      if (!fit || fit.centerOffsetMm - fit.widthMm / 2 < from || fit.centerOffsetMm + fit.widthMm / 2 > from + len) return
      return { wall, idx, fit }
    }).find(item => item !== undefined)
    if (!chosen) continue
    const { wall, fit } = chosen
    const maxHeight = Math.max(100, wall.heightMm - sillMm)
    const desiredHeight = intent?.heightMm ?? Math.min(2100, Math.max(100, wall.heightMm - 200))
    const heightMm = Math.min(desiredHeight, maxHeight)

    const opening: OpeningV2 = {
      id: `derived:${doorKey}`,
      wallId: wall.id,
      kind: 'door',
      centerOffsetMm: fit.centerOffsetMm,
      widthMm: fit.widthMm,
      sillMm,
      heightMm,
      state: style === 'archway' ? 'open' : 'closed',
      locked: false,
      secret: false,
      revealed: true,
      style,
      ...(intent?.packId !== undefined && { packId: intent.packId }),
      ...(intent?.assetRef !== undefined && { assetRef: intent.assetRef }),
      ...(intent?.hingeSide !== undefined && { hingeSide: intent.hingeSide }),
      ...(intent?.swingDirection !== undefined && { swingDirection: intent.swingDirection }),
    }
    nextWalls[chosen.idx] = { ...wall, openings: [...wall.openings, opening] }
    trim(wall)
    records.push({
      key: doorKey,
      kind: 'room-room-fusion',
      entityId: opening.id,
      wallId: wall.id,
      sourceIds: pair,
      intentOwner: { kind: 'room', id: intentOwnerRoom.id },
      mode: 'party-door',
    })
  }

  return { rooms: rooms.slice(), walls: nextWalls, records, wallSourceIds }
}

/**
 * Wall × Room clipping for freestanding walls (`roomIds.length === 0` and `autoWallClip !== false`).
 * Suppresses portions inside any elevation-compatible room polygon with a 30mm exterior inset
 * and discards tiny surviving stubs shorter than 200mm.
 */
export function clipFreestandingWallsToRooms(
  walls: readonly WallV2[],
  rooms: readonly RoomV2[],
): WallClipStepResult {
  const preparedRooms = rooms
    .map(room => {
      const ring = cleanRoomRing(room)
      return ring.length >= 3
        ? { id: room.id, elevationMm: room.elevationMm, bbox: ringBBox(ring), mp: [toClipPolygon(ring)] as MultiPolygon }
        : null
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)

  if (!preparedRooms.length) {
    return { walls: walls.slice(), records: [], wallSourceIds: new Map() }
  }

  const nextWalls: WallV2[] = []
  const records: DerivedRelationRecordV2[] = []
  const wallSourceIds = new Map<Id, Id>()

  for (const wall of walls) {
    if (wall.roomIds.length > 0 || wall.autoWallClip === false) {
      nextWalls.push(wall)
      continue
    }
    if (wall.pinnedRelationKeys?.includes(`wall-clip:${wall.id}`)) {
      nextWalls.push(wall)
      continue
    }
    const length = wallLengthMm(wall)
    if (length <= PARAM_EPS) continue
    const wallBox: BBox = {
      minX: Math.min(wall.startMm.x, wall.endMm.x),
      minY: Math.min(wall.startMm.y, wall.endMm.y),
      maxX: Math.max(wall.startMm.x, wall.endMm.x),
      maxY: Math.max(wall.startMm.y, wall.endMm.y),
    }

    const removed: Interval[] = []
    const clippingRoomIds: Id[] = []

    for (const room of preparedRooms) {
      if (!elevationCompatible(room.elevationMm, wall.elevationMm)) continue
      if (!bboxesOverlap(wallBox, room.bbox, WALL_CLIP_INSET_MM)) continue
      const spans = classifyWallIntervals(wall, room.mp)
      const insideSpans = spans.filter(s => s.location === 'inside')
      if (!insideSpans.length) continue
      clippingRoomIds.push(room.id)
      for (const s of insideSpans) {
        removed.push({
          from: Math.max(0, s.from - WALL_CLIP_INSET_MM),
          to: Math.min(length, s.to + WALL_CLIP_INSET_MM),
        })
      }
    }

    if (!clippingRoomIds.length) {
      nextWalls.push(wall)
      continue
    }

    clippingRoomIds.sort(compareIds)
    const surviving = subtractIntervals(length, removed).filter(
      span => span.to - span.from >= MIN_CLIPPED_WALL_LENGTH_MM,
    )

    if (!surviving.length) {
      records.push({
        key: `wall-clip:${wall.id}`,
        kind: 'wall-room-clip',
        entityId: wall.id,
        wallId: wall.id,
        sourceIds: [wall.id, ...clippingRoomIds],
        intentOwner: { kind: 'wall', id: wall.id },
        mode: 'suppressed',
      })
      continue
    }

    let segIdx = 0
    for (const span of surviving) {
      const startMm = roundPointMm(pointAlongSegment(wall.startMm, wall.endMm, length, span.from))
      const endMm = roundPointMm(pointAlongSegment(wall.startMm, wall.endMm, length, span.to))
      if (startMm.x === endMm.x && startMm.y === endMm.y) continue
      const id = `derived:wall-clip:${wall.id}:${segIdx}`
      wallSourceIds.set(id, wall.id)
      nextWalls.push(buildDerivedWallSegment(wall, id, startMm, endMm, span.from, span.to))
      records.push({
        key: `wall-clip:${wall.id}:${segIdx}`,
        kind: 'wall-room-clip',
        entityId: id,
        wallId: id,
        sourceIds: [wall.id, ...clippingRoomIds],
        intentOwner: { kind: 'wall', id: wall.id },
      })
      segIdx++
    }
  }

  return { walls: nextWalls, records, wallSourceIds }
}

function signedAreaMm2(ring: readonly PointMm[]): number {
  let area = 0
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    area += a.x * b.y - a.y * b.x
  }
  return area / 2
}

function wallOutwardNormal(wall: WallV2, roomRing: readonly PointMm[]): { nx: number; ny: number } {
  const len = wallLengthMm(wall)
  const ux = (wall.endMm.x - wall.startMm.x) / len
  const uy = (wall.endMm.y - wall.startMm.y) / len
  const n1x = -uy
  const n1y = ux
  const n2x = uy
  const n2y = -ux
  const midX = (wall.startMm.x + wall.endMm.x) / 2
  const midY = (wall.startMm.y + wall.endMm.y) / 2
  const p1 = { x: midX + n1x * 50, y: midY + n1y * 50 }
  const p2 = { x: midX + n2x * 50, y: midY + n2y * 50 }
  const mp: MultiPolygon = [toClipPolygon(roomRing)]
  const loc1 = classifyPointInMultiPolygon(p1.x, p1.y, mp, 0.5)
  const loc2 = classifyPointInMultiPolygon(p2.x, p2.y, mp, 0.5)
  if (loc1 === 'outside' && loc2 === 'inside') return { nx: n1x, ny: n1y }
  if (loc2 === 'outside' && loc1 === 'inside') return { nx: n2x, ny: n2y }
  // Fallback from polygon winding orientation.
  return signedAreaMm2(roomRing) >= 0 ? { nx: uy, ny: -ux } : { nx: -uy, ny: ux }
}

function isCandidateDoorBlocked(
  wallStart: PointMm,
  ux: number,
  uy: number,
  nx: number,
  ny: number,
  centerOffsetMm: number,
  widthMm: number,
  roomId: Id,
  otherRooms: readonly { id: Id; ring: PointMm[]; bbox: BBox }[],
): boolean {
  const half = widthMm / 2
  const probes = [centerOffsetMm - half, centerOffsetMm, centerOffsetMm + half]
  for (const u of probes) {
    const pt = roundPointMm({
      x: wallStart.x + ux * u + nx * AUTO_DOOR_PROBE_OFFSET_MM,
      y: wallStart.y + uy * u + ny * AUTO_DOOR_PROBE_OFFSET_MM,
    })
    for (const other of otherRooms) {
      if (other.id === roomId) continue
      if (pt.x < other.bbox.minX || pt.x > other.bbox.maxX || pt.y < other.bbox.minY || pt.y > other.bbox.maxY) {
        continue
      }
      if (pointInPolygonMm(pt, other.ring)) return true
    }
  }
  return false
}

/**
 * Room × Path → automatic road-facing door placement honoring persistent `room.autoDoorIntent`.
 * Deterministic regardless of road drawing direction or path ordering.
 */
export function solveRoomRoadAutoDoors(
  rooms: readonly RoomV2[],
  walls: readonly WallV2[],
  paths: readonly PathV2[],
  occupied?: (wallId: Id) => boolean,
): AutoDoorStepResult {
  const roads = paths.filter(path => path.kind === 'road' && path.centerlineMm.length >= 2)
  if (!roads.length || !rooms.length || !walls.length) {
    return { walls: walls.slice(), records: [] }
  }

  const nextWalls = walls.slice()
  const records: DerivedRelationRecordV2[] = []

  const preparedRooms = rooms
    .map(room => {
      const ring = cleanRoomRing(room)
      return ring.length >= 3 ? { id: room.id, room, ring, bbox: ringBBox(ring) } : null
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .sort((a, b) => compareIds(a.id, b.id))

  const clampNum = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

  for (const { room, ring } of preparedRooms) {
    if (room.autoDoor === false || room.pinnedAutoDoor === true) continue

    const exteriorIndices: number[] = []
    for (let i = 0; i < nextWalls.length; i++) {
      const w = nextWalls[i]
      if (w.roomIds.length === 1 && w.roomIds[0] === room.id) {
        exteriorIndices.push(i)
      }
    }
    if (!exteriorIndices.length) continue

    // Preserve hand-authored rooms that already have an explicit exterior door unless autoDoor is explicitly true.
    if (room.autoDoor === undefined) {
      const hasAuthoredExteriorDoor = exteriorIndices.some(idx =>
        occupied?.(nextWalls[idx].id) ||
        nextWalls[idx].openings.some(o => o.kind === 'door' && !o.id.startsWith('derived:')),
      )
      if (hasAuthoredExteriorDoor) continue
    }

    const relationKey = `room-door:${room.id}`
    const intent = room.autoDoorIntent
    const style = intent?.style ?? 'single'
    const desiredWidthMm = intent?.widthMm ?? 1000
    const sillMm = intent?.sillMm ?? 0
    const isCircleRoom = room.footprintKind === 'circle'
    const minWallLengthMm = isCircleRoom ? MIN_AUTO_DOOR_CIRCLE_WALL_LENGTH_MM : MIN_AUTO_DOOR_WALL_LENGTH_MM
    const minFittedWidthMm = isCircleRoom ? AUTO_DOOR_CIRCLE_MIN_FITTED_WIDTH_MM : AUTO_DOOR_MIN_FITTED_WIDTH_MM

    interface CandidateDoor {
      score: number
      wallIdx: number
      wallId: Id
      roadId: Id
      centerOffsetMm: number
      widthMm: number
      heightMm: number
    }
    let best: CandidateDoor | null = null

    for (const wallIdx of exteriorIndices) {
      const wall = nextWalls[wallIdx]
      if (wall.pinnedRelationKeys?.includes(relationKey)) continue
      const length = wallLengthMm(wall)
      if (length < minWallLengthMm) continue
      const ux = (wall.endMm.x - wall.startMm.x) / length
      const uy = (wall.endMm.y - wall.startMm.y) / length
      const { nx, ny } = wallOutwardNormal(wall, ring)
      const maxHeight = Math.max(100, wall.heightMm - sillMm)
      const desiredHeight = intent?.heightMm ?? Math.min(2100, Math.max(100, wall.heightMm - 200))
      const heightMm = Math.min(desiredHeight, maxHeight)
      const midU = length / 2

      const toLocal = (p: PointMm) => ({
        u: (p.x - wall.startMm.x) * ux + (p.y - wall.startMm.y) * uy,
        v: (p.x - wall.startMm.x) * nx + (p.y - wall.startMm.y) * ny,
      })

      const tryCandidate = (roadId: Id, rawU: number, rawV: number, isEndpointApproach: boolean) => {
        if (rawV < AUTO_DOOR_MIN_V_MM) return
        const fit = clampOpeningOnWall(wall, clampNum(rawU, 0, length), desiredWidthMm)
        if (!fit || fit.widthMm < Math.min(minFittedWidthMm, desiredWidthMm)) return
        if (isCandidateDoorBlocked(wall.startMm, ux, uy, nx, ny, fit.centerOffsetMm, fit.widthMm, room.id, preparedRooms)) {
          return
        }
        const distV = Math.max(0, rawV)
        const centerDist = Math.abs(fit.centerOffsetMm - midU)
        const score = (isEndpointApproach ? 0 : 1_000_000) + Math.round(distV * 100) + Math.round(centerDist)
        if (
          !best ||
          score < best.score ||
          (score === best.score && compareIds(wall.id, best.wallId) < 0) ||
          (score === best.score && wall.id === best.wallId && fit.centerOffsetMm < best.centerOffsetMm)
        ) {
          best = {
            score,
            wallIdx,
            wallId: wall.id,
            roadId,
            centerOffsetMm: fit.centerOffsetMm,
            widthMm: fit.widthMm,
            heightMm,
          }
        }
      }

      for (const road of roads) {
        if (road.floorId !== room.floorId) continue
        const maxReach = road.widthMm / 2 + AUTO_DOOR_APPROACH_MARGIN_MM
        const pts = road.centerlineMm
        for (let i = 0; i < pts.length - 1; i++) {
          const p0 = toLocal(pts[i])
          const p1 = toLocal(pts[i + 1])

          // Road endpoint approach bonus (direction-invariant: checks both first and last vertices).
          if (i === 0 && p0.v >= AUTO_DOOR_MIN_V_MM && p0.v <= maxReach && p0.u >= -100 && p0.u <= length + 100) {
            const pointingTowardWall = p1.v >= p0.v - 10
            if (pointingTowardWall) tryCandidate(road.id, p0.u, p0.v, true)
          }
          if (i + 1 === pts.length - 1 && p1.v >= AUTO_DOOR_MIN_V_MM && p1.v <= maxReach && p1.u >= -100 && p1.u <= length + 100) {
            const pointingTowardWall = p0.v >= p1.v - 10
            if (pointingTowardWall) tryCandidate(road.id, p1.u, p1.v, true)
          }

          // General segment approach: evaluate point on segment in outward half-plane.
          const du = p1.u - p0.u
          const dv = p1.v - p0.v
          const segLenSq = du * du + dv * dv

          // 1) Closest point along segment to wall midpoint (ideal for passing parallel streets).
          if (segLenSq > 1e-6) {
            const tMid = clampNum(((midU - p0.u) * du + (0 - p0.v) * dv) / segLenSq, 0, 1)
            const uMid = p0.u + du * tMid
            const vMid = p0.v + dv * tMid
            if (vMid >= AUTO_DOOR_MIN_V_MM && vMid <= maxReach && uMid >= -100 && uMid <= length + 100) {
              tryCandidate(road.id, uMid, vMid, false)
            }
          }

          // 2) Check segment endpoints and clamped span intersection with [0, length].
          if (p0.v >= AUTO_DOOR_MIN_V_MM && p0.v <= maxReach && p0.u >= -100 && p0.u <= length + 100) {
            tryCandidate(road.id, p0.u, p0.v, false)
          }
          if (p1.v >= AUTO_DOOR_MIN_V_MM && p1.v <= maxReach && p1.u >= -100 && p1.u <= length + 100) {
            tryCandidate(road.id, p1.u, p1.v, false)
          }
          if (Math.abs(du) > 1e-6) {
            const tStart = (0 - p0.u) / du
            const tEnd = (length - p0.u) / du
            const loT = Math.max(0, Math.min(tStart, tEnd))
            const hiT = Math.min(1, Math.max(tStart, tEnd))
            if (loT <= hiT) {
              for (const t of [loT, hiT]) {
                const u = p0.u + du * t
                const v = p0.v + dv * t
                if (v >= AUTO_DOOR_MIN_V_MM && v <= maxReach) {
                  tryCandidate(road.id, u, v, false)
                }
              }
            }
          }
        }
      }
    }

    if (!best) continue
    const chosen: CandidateDoor = best
    const wall = nextWalls[chosen.wallIdx]
    // A suppressed door must not cause a new visible entrance, even on a
    // different face. Score visible geometry first and discard the proposal.
    if (occupied?.(wall.id)) continue
    const opening: OpeningV2 = {
      id: `derived:${relationKey}`,
      wallId: wall.id,
      kind: 'door',
      centerOffsetMm: chosen.centerOffsetMm,
      widthMm: chosen.widthMm,
      sillMm,
      heightMm: chosen.heightMm,
      state: 'closed',
      locked: false,
      secret: false,
      revealed: true,
      style,
      ...(intent?.packId !== undefined && { packId: intent.packId }),
      ...(intent?.assetRef !== undefined && { assetRef: intent.assetRef }),
      ...(intent?.hingeSide !== undefined && { hingeSide: intent.hingeSide }),
      ...(intent?.swingDirection !== undefined && { swingDirection: intent.swingDirection }),
    }
    nextWalls[chosen.wallIdx] = { ...wall, openings: [...wall.openings, opening] }
    records.push({
      key: relationKey,
      kind: 'room-road-door',
      entityId: opening.id,
      wallId: wall.id,
      sourceIds: [room.id, chosen.roadId],
      intentOwner: { kind: 'room', id: room.id },
    })
  }

  return { walls: nextWalls, records }
}

/**
 * Room × Sloped Terrain → exposed masonry foundation segments on downhill edges.
 * Only emits foundations when `floor.heightfield` is present and the exposed drop >= 40mm.
 */
export function computeSlopeFoundations(
  floor: Pick<FloorV2, 'elevationMm' | 'heightfield'>,
  rooms: readonly RoomV2[],
): SlopeFoundationStepResult {
  const sampler = createHeightSamplerMm(floor)
  if (!sampler.hasHeightfield) {
    return { foundations: [], records: [] }
  }

  const foundations: DerivedFoundationV2[] = []
  const records: DerivedRelationRecordV2[] = []

  for (const room of rooms) {
    const ring = cleanRoomRing(room)
    if (ring.length < 3) continue

    const segments: DerivedFoundationSegmentV2[] = []
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]
      const b = ring[(i + 1) % ring.length]
      const edgeLen = wallLengthMm({ startMm: a, endMm: b })
      if (edgeLen < 1) continue
      const chunks = Math.max(1, Math.ceil(edgeLen / FOUNDATION_CHUNK_MAX_MM))
      for (let c = 0; c < chunks; c++) {
        const t0 = c / chunks
        const t1 = (c + 1) / chunks
        const tm = (t0 + t1) / 2
        const startPt = { x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0 }
        const midPt = { x: a.x + (b.x - a.x) * tm, y: a.y + (b.y - a.y) * tm }
        const endPt = { x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1 }
        const minGround = Math.min(
          sampler.sampleMm(startPt.x, startPt.y),
          sampler.sampleMm(midPt.x, midPt.y),
          sampler.sampleMm(endPt.x, endPt.y),
        )
        if (room.elevationMm - minGround >= FOUNDATION_MIN_DROP_MM) {
          segments.push({
            startMm: roundPointMm(startPt),
            endMm: roundPointMm(endPt),
            topElevationMm: room.elevationMm,
            bottomElevationMm: Math.round(minGround),
          })
        }
      }
    }

    if (!segments.length) continue
    const foundation: DerivedFoundationV2 = {
      id: `derived:foundation:${room.id}`,
      roomId: room.id,
      segments,
      style: room.frontage?.wallStyle ?? DEFAULT_WALL_STYLE,
      ...(room.packId !== undefined && { packId: room.packId }),
    }
    foundations.push(foundation)
    records.push({
      key: `foundation:${room.id}`,
      kind: 'slope-foundation',
      entityId: foundation.id,
      sourceIds: [room.id],
      intentOwner: { kind: 'room', id: room.id },
    })
  }

  return { foundations, records }
}

/**
 * Combined Stage 2B solver executing non-destructive room fusion, wall-room clipping,
 * auto road-facing door placement, and sloped foundation generation in pure L1 `core`.
 */
export function solveRoomAndWallFusion(
  view: WorldViewV2,
  config: ResolvedRelationsConfigV2,
  reservedDoorWalls?: ReadonlySet<Id>,
): RoomFusionResult {
  const wallSourceIds = new Map<Id, Id>()
  if (!config.enabled) {
    return {
      rooms: view.rooms.slice(),
      walls: view.walls.slice(),
      records: [],
      foundations: [],
      wallSourceIds,
    }
  }

  let rooms = view.rooms.slice()
  let walls = view.walls.slice()
  const records: DerivedRelationRecordV2[] = []
  let foundations: DerivedFoundationV2[] = []

  if (config.autoRoomFusion) {
    const fusion = fuseOverlappingRooms(rooms, walls, reservedDoorWalls)
    rooms = fusion.rooms
    walls = fusion.walls
    records.push(...fusion.records)
    for (const [derivedId, sourceId] of fusion.wallSourceIds) {
      wallSourceIds.set(derivedId, sourceId)
    }
  }

  if (config.autoWallClip) {
    const clipped = clipFreestandingWallsToRooms(walls, rooms)
    walls = clipped.walls
    records.push(...clipped.records)
    for (const [derivedId, sourceId] of clipped.wallSourceIds) {
      wallSourceIds.set(derivedId, wallSourceIds.get(sourceId) ?? sourceId)
    }
  }

  if (config.autoRoadDoor) {
    const doors = solveRoomRoadAutoDoors(rooms, walls, view.paths, reservedDoorWalls
      ? id => reservedDoorWalls.has(wallSourceIds.get(id) ?? id) : undefined)
    walls = doors.walls
    records.push(...doors.records)
  }

  if (config.autoSlopeFoundation) {
    const slope = computeSlopeFoundations(view.floor, rooms)
    foundations = slope.foundations
    records.push(...slope.records)
  }

  return { rooms, walls, records, foundations, wallSourceIds }
}
