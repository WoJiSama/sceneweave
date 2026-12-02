import type { BoundsMm, GroundSurfaceRef, Issue, Opening, Path, PointMm, Prop, Region, Room, SceneDocument, SurfaceRef, SurfaceStyle, TerrainArea, Wall } from '../model/scene.js'
import { connectionCenterline, connectionRouteSchema, type ConnectionRouteGeometry } from './connection-route.js'
import { planStaircase } from '../stairs/geometry.js'
import { isSupportedScatterAlgorithm } from './scatter-algorithm.js'
import { visualBase } from '../visual/base.js'
import { validateFloorSettings } from '../floors/output.js'
import {inspectPathChecks} from './path-checks.js'
import { createSupportQuery, rootSurfaceElevation as elevation } from './support-sample.js'
import { carvedStripCenterline, carvedStripFootprint, inspectCarvedStrip } from '../carved-rock/index.js'
import { inspectTerrainInlay, terrainInlayFootprint } from '../terrain-inlay/scene.js'
import { createRockShellSampler, inspectRockShell } from '../rock-shell/index.js'
import { assertRockShellCutClearance } from '../rock-shell/dependencies.js'
import { resolvePropContact } from '../attachments/contact.js'
import { bridgeDeckIds } from '../path-assembly/contracts.js'
import { routeWidthFrame } from './route-width.js'
import { propSightLine } from './sight-occluder.js'
import { AUTOMATIC_ROAD_VERSION, roadSurfaceFrame } from './road-surface.js'
import { validateAdoptedRoad } from './road-domain.js'
import { isFlatCanvasGround, isFloorSizedCanvasGround } from '../model/canvas-ground.js'
import { indexEdges, observeGeometryPairs } from './edge-index.js'
import { reliefBounds } from './terrain-relief.js'

const EPS = 1e-7
const own = <T>(record: Record<string, T>, id: string): T | undefined => Object.hasOwn(record, id) ? record[id] : undefined
const same = (a: PointMm, b: PointMm) => a.x === b.x && a.y === b.y
const cross = (a: PointMm, b: PointMm, c: PointMm): number => {
  const bx = b.x - a.x, by = b.y - a.y, cx = c.x - a.x, cy = c.y - a.y
  if (Math.max(Math.abs(bx), Math.abs(by), Math.abs(cx), Math.abs(cy)) > 2 ** 25
    && [a.x, a.y, b.x, b.y, c.x, c.y].every(Number.isSafeInteger)) {
    return Number((BigInt(b.x) - BigInt(a.x)) * (BigInt(c.y) - BigInt(a.y)) - (BigInt(b.y) - BigInt(a.y)) * (BigInt(c.x) - BigInt(a.x)))
  }
  return bx * cy - by * cx
}
const area = (points: PointMm[]): number => {
  if (points.every(p => Number.isSafeInteger(p.x) && Number.isSafeInteger(p.y))) {
    let sum = 0n
    for (let i = 0; i < points.length; i++) sum += BigInt(points[i].x) * BigInt(points[(i + 1) % points.length].y) - BigInt(points[(i + 1) % points.length].x) * BigInt(points[i].y)
    return Number(sum) / 2
  }
  return points.reduce((sum, p, i) => sum + p.x * points[(i + 1) % points.length].y - points[(i + 1) % points.length].x * p.y, 0) / 2
}
const onSegment = (p: PointMm, a: PointMm, b: PointMm): boolean => {
  if (p.x < Math.min(a.x, b.x) - EPS || p.x > Math.max(a.x, b.x) + EPS
    || p.y < Math.min(a.y, b.y) - EPS || p.y > Math.max(a.y, b.y) + EPS) return false
  const tolerance = [p.x, p.y, a.x, a.y, b.x, b.y].every(Number.isSafeInteger) ? 0 : EPS * Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))
  return Math.abs(cross(a, b, p)) <= tolerance
}
const properCross = (a: PointMm, b: PointMm, c: PointMm, d: PointMm): boolean => {
  const ac = cross(a, b, c), ad = cross(a, b, d), ca = cross(c, d, a), cb = cross(c, d, b)
  if (!((ac < 0 && ad > 0) || (ac > 0 && ad < 0)) || !((ca < 0 && cb > 0) || (ca > 0 && cb < 0))) return false
  // Derived rails and their shoulder triangles can represent the same point
  // through different interpolations. Use the same contact test as pointInPolygon.
  return !onSegment(c, a, b) && !onSegment(d, a, b) && !onSegment(a, c, d) && !onSegment(b, c, d)
}
const meet = (a: PointMm, b: PointMm, c: PointMm, d: PointMm): boolean => {
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) - EPS || Math.max(c.x, d.x) < Math.min(a.x, b.x) - EPS
    || Math.max(a.y, b.y) < Math.min(c.y, d.y) - EPS || Math.max(c.y, d.y) < Math.min(a.y, b.y) - EPS) return false
  return properCross(a, b, c, d) || onSegment(a, c, d) || onSegment(b, c, d) || onSegment(c, a, b) || onSegment(d, a, b)
}
const edges = (polygon: PointMm[]): [PointMm, PointMm][] => polygon.map((p, i) => [p, polygon[(i + 1) % polygon.length]])
const at = (a: PointMm, b: PointMm, t: number): PointMm => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
/** Keep axis-aligned millimetre offsets exact; diagonal derived points remain fractional. */
export function wallOffsetPoint(a: PointMm, b: PointMm, distanceMm: number): PointMm {
  if (a.x === b.x) return { x: a.x, y: a.y + Math.sign(b.y - a.y) * distanceMm }
  if (a.y === b.y) return { x: a.x + Math.sign(b.x - a.x) * distanceMm, y: a.y }
  return at(a, b, distanceMm / Math.hypot(b.x - a.x, b.y - a.y))
}
const boundsContain = (p: PointMm, b: BoundsMm): boolean => p.x >= b.x - EPS && p.y >= b.y - EPS && p.x <= b.x + b.width + EPS && p.y <= b.y + b.height + EPS
const boundsPolygon = (b: BoundsMm): PointMm[] => [{ x: b.x, y: b.y }, { x: b.x + b.width, y: b.y }, { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height }]
const edgeKey = (a: string, b: string): string => [a, b].sort().join('\0')
export const terrainPoints = (area: TerrainArea): PointMm[] => area.boundaryMm.map(vertex => vertex.positionMm)
export function roomPoints(scene: Pick<SceneDocument, 'vertices'>, room: Room): PointMm[] {
  return room.boundaryVertexIds.flatMap(id => { const v = own(scene.vertices, id); return v ? [{ x: v.xMm, y: v.yMm }] : [] })
}
export function pointInPolygon(p: PointMm, polygon: PointMm[], includeBoundary = true): boolean {
  let inside = false
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length]
    if (onSegment(p, a, b)) return includeBoundary
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}
export function polygonValid(points: PointMm[], positive: boolean, onInvalid?: (at: PointMm) => void): boolean {
  const seen = new Set<string>()
  for (const point of points) {
    const key = `${point.x}\0${point.y}`
    if (seen.has(key)) { onInvalid?.(point); return false }
    seen.add(key)
  }
  if (points.length < 3) return false
  const signed = area(points)
  if (signed === 0 || positive && signed < 0) { onInvalid?.(points[0]); return false }
  const segments = edges(points)
  const candidates = points.length > 16 ? indexEdges(segments) : undefined
  for (let i = 0; i < segments.length; i++) {
    const [a, b] = segments[i], c = points[(i + 2) % points.length]
    if (same(a, b) || (cross(a, b, c) === 0 && (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) < 0)) { onInvalid?.(b); return false }
    const other = candidates?.(a, b, EPS)
    const last = segments.length - (i === 0 ? 1 : 0)
    let hit: number | undefined
    if (other) {
      const possible = other.filter(j => j > i + 1 && j < last)
      observeGeometryPairs(possible.length)
      hit = possible.find(j => meet(a, b, ...segments[j]))
    } else {
      observeGeometryPairs(Math.max(0, last - i - 2))
      for (let j = i + 2; j < last; j++) if (meet(a, b, ...segments[j])) { hit = j; break }
    }
    if (hit !== undefined) {
      if (onInvalid) {
        const other = segments[hit]
        const shared = [a, b].find(p => onSegment(p, ...other)) ?? other.find(p => onSegment(p, a, b))
        onInvalid(shared ?? at(a, b, segmentCuts(a, b, [other])[1]))
      }
      return false
    }
  }
  return true
}
const scanIntervals = (polygon: PointMm[], y: number): [number, number][] => {
  const xs = edges(polygon).flatMap(([a, b]) => (a.y > y) !== (b.y > y) ? [a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y)] : []).sort((a, b) => a - b)
  return xs.filter((_x, i) => i % 2 === 0).map((x, i) => [x, xs[i * 2 + 1]])
}
/** Positive area overlap includes coincident/contained polygons; boundary touching is allowed. */
export function polygonsOverlap(a: PointMm[], b: PointMm[]): boolean {
  if (!a.length || !b.length) return false
  const aY = a.map(p => p.y), bY = b.map(p => p.y)
  const fromY = Math.max(Math.min(...aY), Math.min(...bY)), toY = Math.min(Math.max(...aY), Math.max(...bY))
  if (fromY >= toY) return false
  const aX = a.map(p => p.x), bX = b.map(p => p.x)
  if (Math.max(...aX) <= Math.min(...bX) || Math.max(...bX) <= Math.min(...aX)) return false
  const other = edges(b), candidates = Math.max(a.length, b.length) > 16 ? indexEdges(other) : undefined
  for (const [a1, a2] of edges(a)) {
    if (candidates) {
      const possible = candidates(a1, a2, EPS)
      observeGeometryPairs(possible.length)
      if (possible.some(i => properCross(a1, a2, ...other[i]))) return true
    } else {
      observeGeometryPairs(other.length)
      if (other.some(([b1, b2]) => properCross(a1, a2, b1, b2))) return true
    }
  }
  // Containment and coincident edges can only share area within both y ranges.
  const ys = [...new Set([fromY, toY, ...aY.filter(y => y > fromY && y < toY), ...bY.filter(y => y > fromY && y < toY)])].sort((x, y) => x - y)
  for (let i = 1; i < ys.length; i++) {
    const y = (ys[i - 1] + ys[i]) / 2
    for (const [x1, x2] of scanIntervals(a, y)) for (const [z1, z2] of scanIntervals(b, y)) if (Math.min(x2, z2) > Math.max(x1, z1) + EPS) return true
  }
  return false
}
/** Includes exact shared corners, overlapping segments and crossings. */
export function polygonBoundariesMeet(a: PointMm[], b: PointMm[]): boolean {
  const other = edges(b), candidates = indexEdges(other)
  return edges(a).some(([from, to]) => {
    const possible = candidates(from, to, EPS)
    observeGeometryPairs(possible.length)
    return possible.some(index => meet(from, to, ...other[index]))
  })
}
export function segmentCuts(a: PointMm, b: PointMm, boundaries: [PointMm, PointMm][]): number[] {
  const result = [0, 1], dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy
  if (!length2) return result
  const minX = Math.min(a.x, b.x) - EPS, maxX = Math.max(a.x, b.x) + EPS
  const minY = Math.min(a.y, b.y) - EPS, maxY = Math.max(a.y, b.y) + EPS
  let compared = 0
  for (const [c, d] of boundaries) {
    if (Math.min(c.x, d.x) > maxX || Math.max(c.x, d.x) < minX || Math.min(c.y, d.y) > maxY || Math.max(c.y, d.y) < minY) continue
    compared++
    const ex = d.x - c.x, ey = d.y - c.y, determinant = dx * ey - dy * ex
    if (determinant !== 0) {
      const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / determinant
      const u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / determinant
      if (t > 0 && t < 1 && u >= 0 && u <= 1) result.push(t)
    } else if (cross(a, b, c) === 0) for (const p of [c, d]) {
      const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2
      if (t > 0 && t < 1) result.push(t)
    }
  }
  observeGeometryPairs(compared)
  return [...new Set(result)].sort((x, y) => x - y)
}
export function polygonInside(subject: PointMm[], container: PointMm[], onOutside?: (at: PointMm) => void): boolean {
  if (!subject.length || container.length < 3) return false
  const outside = subject.find(p => !pointInPolygon(p, container))
  if (outside) { onOutside?.(outside); return false }
  const boundary = edges(container)
  for (const [a, b] of edges(subject)) {
    const cuts = segmentCuts(a, b, boundary)
    for (let i = 1; i < cuts.length; i++) {
      const point = at(a, b, (cuts[i - 1] + cuts[i]) / 2)
      if (!pointInPolygon(point, container)) { onOutside?.(point); return false }
    }
  }
  return true
}
export function propFootprint(prop: Pick<Prop, 'positionMm' | 'rotationDeg' | 'footprintMm' | 'footprintOffsetMm'>): PointMm[] {
  const b = { x: prop.footprintOffsetMm.x - prop.footprintMm.width / 2, y: prop.footprintOffsetMm.y - prop.footprintMm.height / 2, ...prop.footprintMm }
  return transformBounds(b, prop.positionMm, prop.rotationDeg)
}
export const transformBounds = (bounds: BoundsMm, position: PointMm, rotation: number): PointMm[] => {
  const radians = rotation * Math.PI / 180, cos = Math.cos(radians), sin = Math.sin(radians)
  return boundsPolygon(bounds).map(p => ({ x: position.x + p.x * cos - p.y * sin, y: position.y + p.x * sin + p.y * cos }))
}
export function openingEndpoints(scene: Pick<SceneDocument, 'vertices' | 'walls'>, opening: Opening): [PointMm, PointMm] {
  const wall = own(scene.walls, opening.wallId)
  if (!wall || ![wall.startVertexId, wall.endVertexId].includes(opening.offsetReferenceVertexId)) throw new Error('开口缺少有效的附着墙/稳定计量端点。')
  const reference = own(scene.vertices, opening.offsetReferenceVertexId), other = own(scene.vertices, wall.startVertexId === opening.offsetReferenceVertexId ? wall.endVertexId : wall.startVertexId)
  if (!reference || !other) throw new Error('开口附着墙缺少顶点。')
  const a = { x: reference.xMm, y: reference.yMm }, b = { x: other.xMm, y: other.yMm }, length = Math.hypot(b.x - a.x, b.y - a.y)
  if (!length) throw new Error('开口附着墙不能为零长。')
  return [wallOffsetPoint(a, b, opening.offsetMm), wallOffsetPoint(a, b, opening.offsetMm + opening.widthMm)]
}
export function supportSurfaceAt(scene: SceneDocument, point: PointMm, floorId: string): GroundSurfaceRef | null {
  return createSupportQuery(scene, floorId).rootAt(point)
}
const refEqual = (a: SurfaceRef, b: SurfaceRef): boolean => a.kind === b.kind && a.id === b.id
type SupportQuery = ReturnType<typeof createSupportQuery>
export function pointOnSurface(scene: SceneDocument, p: PointMm, ref: SurfaceRef, floorId: string): boolean {
  return pointOnQueriedSurface(scene, p, ref, floorId, createSupportQuery(scene, floorId))
}
/** The road sketch uses the same full-band support rules as an authored route. */
export function createRouteSupportCheck(scene: SceneDocument, floorId: string, refs: readonly SurfaceRef[]) {
  const query = createSupportQuery(scene, floorId)
  const boundaries = [...query.boundaries, ...refs.flatMap(ref => {
    const room = ref.kind === 'room' ? own(scene.rooms, ref.id) : undefined
    return room ? [roomPoints(scene, room)] : []
  })]
  const point = (p: PointMm) => refs.some(ref => pointOnQueriedSurface(scene, p, ref, floorId, query, true))
  return {
    point,
    band: (polygon: PointMm[]) => polygonValid(polygon, true) && coveredEverywhere(polygon, boundaries, point),
  }
}
function pointOnQueriedSurface(scene: SceneDocument, p: PointMm, ref: SurfaceRef, floorId: string, query: SupportQuery | undefined, allowRelief = false): boolean {
  const floor = own(scene.floors, floorId)
  if (!floor || !boundsContain(p, floor.boundsMm)) return false
  if (ref.kind === 'room') {
    const room = own(scene.rooms, ref.id)
    return !!room && room.floorId === floorId && pointInPolygon(p, roomPoints(scene, room)) && pointOnQueriedSurface(scene, p, room.supportRef, floorId, query)
  }
  const candidate = ref.kind === 'terrainArea' ? own(scene.terrainAreas, ref.id) : undefined
  if (allowRelief && candidate?.relief && candidate.floorId === floorId) {
    const actual = query?.sample(p)
    return !!actual && refEqual(actual.rootSupportRef, ref) && !actual.sourceConnectionId && !actual.sourceRockShellAreaId
  }
  if (ref.kind === 'floor' ? ref.id !== floorId : !candidate || candidate.floorId !== floorId || !pointInPolygon(p, terrainPoints(candidate))) return false
  return !Object.values(scene.terrainAreas).some(item => item.floorId === floorId
    && (candidate ? item.coveragePriority > candidate.coveragePriority : !isFlatCanvasGround(item))
    && pointInPolygon(p, terrainPoints(item), false)) && !!query?.flatOn(p, ref)
}
export function supportedPolygon(scene: SceneDocument, polygon: PointMm[], ref: SurfaceRef, floorId: string): boolean {
  return polygonOnQueriedSurface(scene, polygon, ref, floorId, createSupportQuery(scene, floorId), true)
}
function polygonOnQueriedSurface(scene: SceneDocument, polygon: PointMm[], ref: SurfaceRef, floorId: string, query: SupportQuery | undefined, allowRelief = false): boolean {
  if (ref.kind === 'room') {
    const room = own(scene.rooms, ref.id)
    return !!room && room.floorId === floorId && polygonInside(polygon, roomPoints(scene, room)) && polygonOnQueriedSurface(scene, polygon, room.supportRef, floorId, query)
  }
  const floor = own(scene.floors, floorId), candidate = ref.kind === 'terrainArea' ? own(scene.terrainAreas, ref.id) : undefined
  if (!floor || polygon.some(p => !boundsContain(p, floor.boundsMm))) return false
  if (ref.kind === 'floor' ? ref.id !== floorId : !candidate || candidate.floorId !== floorId || !polygonInside(polygon, terrainPoints(candidate))) return false
  if (Object.values(scene.terrainAreas).some(item => item.floorId === floorId
    && (candidate ? item.coveragePriority > candidate.coveragePriority : !isFlatCanvasGround(item))
    && polygonsOverlap(polygon, terrainPoints(item)))) return false
  if (!query) return false
  if (candidate?.relief && allowRelief) return coveredEverywhere(polygon, query.boundaries, p => pointOnQueriedSurface(scene, p, ref, floorId, query, true))
  // Failed samplers are absent from query arrays but must still reject support.
  return !Object.values(scene.terrainConnections).some(row => row.floorId === floorId && (row.carvedStrip || row.terrainInlay))
    && !Object.values(scene.terrainAreas).some(row => row.floorId === floorId && (row.rockBody?.shell || row.relief))
    || coveredEverywhere(polygon, query.boundaries, point => query.flatOn(point, ref))
}
export function corridor(a: PointMm, b: PointMm, width: number, squareCaps = false): PointMm[] {
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  if (!length) return []
  const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length, r = width / 2, extension = squareCaps ? r : 0
  return [{ x: a.x - ux * extension - uy * r, y: a.y - uy * extension + ux * r }, { x: a.x - ux * extension + uy * r, y: a.y - uy * extension - ux * r }, { x: b.x + ux * extension + uy * r, y: b.y + uy * extension - ux * r }, { x: b.x + ux * extension - uy * r, y: b.y + uy * extension + ux * r }]
}
/** Square caps, miter joins capped at twice half-width, then bevel. No stored second contour. */
export function pathPolygon(path: Path): PointMm[] {
  if (path.roadSurface) {
    try { return roadSurfaceFrame(path).coreMm } catch { return [] }
  }
  if (path.widthSections?.length) return widthProfileBand(path.centerlineMm, path.widthMm, path.widthSections)
  return path.assembly?.bridge ? connectionBand(path.centerlineMm, path.widthMm) : polylineBand(path.centerlineMm, path.widthMm, true)
}

export function widthProfileBand(points: readonly PointMm[], widthMm: number, sections: NonNullable<Path['widthSections']>): PointMm[] {
  if (points.length < 2 || points.some((point, index) => index > 0 && same(point, points[index - 1]))) return []
  const { stations } = routeWidthFrame(points, widthMm, sections)
  return polylineBand(stations.map(station => station.positionMm), stations.map(station => station.widthMm), true)
}
/** One continuous miter2/bevel band; caps are explicit so legacy paths and
 * legacy straight connections retain their distinct historical contracts. */
export function polylineSides(p: readonly PointMm[], widthMm: number | readonly number[], squareCaps = false) {
  const radius = (index: number) => (typeof widthMm === 'number' ? widthMm : widthMm[index]) / 2
  const lastIndex = p.length - 1
  if (p.length < 2 || p.some((point, i) => i > 0 && same(point, p[i - 1]))) return { left: [], right: [], leftEnds: [], rightEnds: [] }
  const directions = p.slice(1).map((point, i) => { const length = Math.hypot(point.x - p[i].x, point.y - p[i].y); return { x: (point.x - p[i].x) / length, y: (point.y - p[i].y) / length } })
  const side = (sign: number): { points: PointMm[]; ends: number[] } => {
    const first = directions[0], last = directions.at(-1)!
    const firstRadius = radius(0), firstExtension = squareCaps ? firstRadius : 0
    const result: PointMm[] = [{ x: p[0].x - first.x * firstExtension - first.y * firstRadius * sign, y: p[0].y - first.y * firstExtension + first.x * firstRadius * sign }]
    const ends = [0]
    for (let i = 1; i < p.length - 1; i++) {
      const before = directions[i - 1], after = directions[i]
      const r = radius(i)
      const a = { x: p[i].x - before.y * r * sign, y: p[i].y + before.x * r * sign }, b = { x: p[i].x - after.y * r * sign, y: p[i].y + after.x * r * sign }
      const determinant = before.x * after.y - before.y * after.x
      if (Math.abs(determinant) < 1e-12) {
        if (before.x * after.x + before.y * after.y < 0) return { points: [], ends: [] }
        result.push(a)
      } else {
        const t = ((b.x - a.x) * after.y - (b.y - a.y) * after.x) / determinant
        const intersection = { x: a.x + before.x * t, y: a.y + before.y * t }
        if (Math.hypot(intersection.x - p[i].x, intersection.y - p[i].y) <= 2 * r + EPS) result.push(intersection)
        else result.push(a, b)
      }
      ends.push(result.length - 1)
    }
    const lastRadius = radius(lastIndex), lastExtension = squareCaps ? lastRadius : 0
    result.push({ x: p[lastIndex].x + last.x * lastExtension - last.y * lastRadius * sign, y: p[lastIndex].y + last.y * lastExtension + last.x * lastRadius * sign })
    ends.push(result.length - 1)
    return { points: result, ends }
  }
  const left = side(-1), right = side(1)
  return { left: left.points, right: right.points, leftEnds: left.ends, rightEnds: right.ends }
}

export function polylineBand(p: readonly PointMm[], widthMm: number | readonly number[], squareCaps = false): PointMm[] {
  const { left, right } = polylineSides(p, widthMm, squareCaps)
  if (!left.length || !right.length) return []
  const polygon = [...left, ...right.reverse()]
  return area(polygon) < 0 ? polygon.reverse() : polygon
}
/** All physical/render/selection consumers share the exact saved-route band. */
export function connectionBand(points: readonly PointMm[], widthMm: number): PointMm[] {
  return polylineBand(connectionBandCenterline(points), widthMm)
}

export function connectionBandCenterline(points: readonly PointMm[]): PointMm[] {
  // Tessellation adds collinear points near polyline corners. They must not
  // introduce short offset edges that backtrack across the true miter join.
  // Only redundant points on the exact same forward segment are removed;
  // the saved centreline and all non-collinear geometry remain authoritative.
  const reduced: PointMm[] = []
  for (const point of points) {
    while (reduced.length >= 2) {
      const a = reduced.at(-2)!, b = reduced.at(-1)!
      if (cross(a, b, point) !== 0 || (b.x - a.x) * (point.x - b.x) + (b.y - a.y) * (point.y - b.y) <= 0) break
      reduced.pop()
    }
    reduced.push(point)
  }
  return reduced
}
export function connectionFootprint(connection: ConnectionRouteGeometry & { carvedStrip?: import('../carved-rock/contracts.js').CarvedStrip }): PointMm[] {
  if (connection.terrainInlay) return connection.terrainInlay.geometry.walkBoundaryVertexIds.map(id => {
    const point = connection.terrainInlay!.geometry.verticesMm[id]; return { x: point.x, y: point.y }
  })
  return connection.carvedStrip ? carvedStripFootprint(connection.carvedStrip) : connection.route ? connectionBand(connectionCenterline(connection), connection.widthMm) : corridor(connection.from.positionMm, connection.to.positionMm, connection.widthMm)
}
/** Current born IDs only. References and dependency/history snapshots are not
 * traversed: their repeated IDs are evidence, not additional live entities. */
function connectionRouteReservedIds(scene: SceneDocument): Set<string> {
  const ids = new Set<string>([scene.sceneId])
  for (const key of ['floors', 'vertices', 'rooms', 'walls', 'openings', 'props', 'regions', 'notes', 'assets', 'propDefinitions', 'materials', 'terrainAreas', 'terrainEdges', 'terrainConnections', 'paths', 'prefabDefinitions', 'prefabInstances', 'scatterGroups', 'styleThemes', 'userLayers'] as const) for (const id of Object.keys(scene[key])) ids.add(id)
  for (const record of [scene.decorations ?? {}, scene.decorationClusters ?? {}, scene.surfaceRules ?? {}, scene.aggregateCoordinates?.groups ?? {}]) for (const id of Object.keys(record)) ids.add(id)
  for (const record of [scene.attachmentSurfaces ?? {}, scene.attachments ?? {}, scene.pathAttachments ?? {}]) for (const id of Object.keys(record)) ids.add(id)
  for (const row of Object.values(scene.terrainAreas)) for (const point of row.boundaryMm) { ids.add(point.id); ids.add(point.segmentId) }
  for (const check of scene.constraints.pathChecks) ids.add(check.id)
  for (const row of [...Object.values(scene.rooms), ...Object.values(scene.walls), ...Object.values(scene.terrainAreas), ...Object.values(scene.terrainEdges), ...Object.values(scene.terrainConnections), ...Object.values(scene.paths)]) {
    const style = 'floorStyle' in row ? row.floorStyle : 'topStyle' in row ? row.topStyle : row.surfaceStyle
    for (const overlay of style?.overlays ?? []) ids.add(overlay.id)
  }
  const visual = visualBase(scene)
  if (visual) {
    for (const key of ['boundaries', 'edgeLooks', 'lights', 'fogs', 'filters'] as const) for (const id of Object.keys(visual[key])) ids.add(id)
    for (const row of Object.values(visual.boundaries)) for (const segment of row.segments) ids.add(segment.id)
  }
  const visual2 = scene.visual.base
  for (const row of Object.values(visual2?.materializedEdges ?? {})) { ids.add(row.id); for (const stroke of row.strokes) ids.add(stroke.id) }
  if (scene.visual?.version === 3) for (const row of Object.values(scene.visual.transitions)) { ids.add(row.id); for (const item of [...row.polygons, ...row.strokes]) ids.add(item.id) }
  if (scene.regional) {
    for (const key of ['areas', 'lines', 'landmarks', 'symbols', 'symbolDefinitions'] as const) for (const id of Object.keys(scene.regional[key])) ids.add(id)
    for (const line of Object.values(scene.regional.lines)) for (const point of line.pointsMm) ids.add(point.id)
  }
  const generations = scene.generation?.version === 5 ? [scene.generation, scene.generation.legacy] : scene.generation ? [scene.generation] : []
  for (const generation of generations) for (const [key, collection] of Object.entries(generation)) {
    if (key === 'legacy' || key === 'version' || !collection || typeof collection !== 'object' || Array.isArray(collection)) continue
    for (const [id, record] of Object.entries(collection)) if (record && typeof record === 'object' && 'id' in record && record.id === id) ids.add(id)
  }
  for (const group of Object.values(scene.scatterGroups)) for (const exclusion of group.exclusions) ids.add(exclusion.id)
  return ids
}
export function distanceToSegment(p: PointMm, a: PointMm, b: PointMm): number {
  const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy
  const t = length2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2)) : 0
  const q = at(a, b, t)
  return Math.hypot(q.x - p.x, q.y - p.y)
}
export function polygonDistance(a: PointMm[], b: PointMm[]): number {
  if (polygonsOverlap(a, b)) return 0
  let distance = Infinity
  for (const [a1, a2] of edges(a)) for (const [b1, b2] of edges(b)) {
    if (meet(a1, a2, b1, b2)) return 0
    distance = Math.min(distance, distanceToSegment(a1, b1, b2), distanceToSegment(a2, b1, b2), distanceToSegment(b1, a1, a2), distanceToSegment(b2, a1, a2))
  }
  return distance
}
/** Every face of the segment arrangement is sampled on both sides of its split edges. */
export function coveredEverywhere(polygon: PointMm[], boundaries: PointMm[][], predicate: (p: PointMm) => boolean): boolean {
  if (!polygon.length) return false
  if (polygon.some(p => !predicate(p))) return false
  const allEdges = [...edges(polygon), ...boundaries.flatMap(edges)]
  const edgeIndex = allEdges.length > 20 ? indexEdges(allEdges) : undefined
  const maxOffset = 0.1
  // A sample can reach at most maxOffset from its midpoint. Edges more than
  // four times that distance from the midpoint cannot reduce its offset.
  const padding = maxOffset * 5 + EPS
  let minX = polygon[0].x, maxX = minX, minY = polygon[0].y, maxY = minY
  for (const point of polygon) {
    minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x)
    minY = Math.min(minY, point.y); maxY = Math.max(maxY, point.y)
  }
  const nearby = allEdges.filter(([a, b]) =>
    Math.max(a.x, b.x) >= minX - padding && Math.min(a.x, b.x) <= maxX + padding
    && Math.max(a.y, b.y) >= minY - padding && Math.min(a.y, b.y) <= maxY + padding)
  for (const [a, b] of nearby) {
    // Distant intersections can still split a long edge. Keep its full cuts.
    const cuts = segmentCuts(a, b, edgeIndex ? edgeIndex(a, b, EPS).map(index => allEdges[index]) : allEdges)
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (!length) continue
    for (let i = 1; i < cuts.length; i++) {
      const midpoint = at(a, b, (cuts[i - 1] + cuts[i]) / 2)
      let offset = Math.min(maxOffset, length * (cuts[i] - cuts[i - 1]) / 10)
      const local = edgeIndex ? edgeIndex(midpoint, midpoint, padding).map(index => allEdges[index]) : nearby
      observeGeometryPairs(local.length)
      for (const [c, d] of local) { const distance = distanceToSegment(midpoint, c, d); if (distance > EPS) offset = Math.min(offset, distance / 4) }
      for (const sign of [-1, 1]) {
        const p = { x: midpoint.x - (b.y - a.y) / length * offset * sign, y: midpoint.y + (b.x - a.x) / length * offset * sign }
        if (pointInPolygon(p, polygon, false) && !predicate(p)) return false
      }
    }
  }
  return true
}

/** Exact local geometry checks shared by complete and proven position-only
 * candidate validation. This helper grants no scene certification. */
export function validatePropGeometry(scene: SceneDocument, props: readonly Prop[]): Issue[] {
  const queries = new Map([...new Set(props.map(prop => prop.floorId))].map(id => [id, createSupportQuery(scene, id)]))
  return validateQueriedPropGeometry(scene, props, queries)
}
/** Reuse only queries built for this synchronous validation and exact scene. */
function validateQueriedPropGeometry(scene: SceneDocument, props: readonly Prop[], queries: ReadonlyMap<string, SupportQuery>): Issue[] {
  const errors: Issue[] = []
  const error = (code: string, message: string, entityId: string) => errors.push({ code, message, entityId })
  const withinFloor = (points: PointMm[], prop: Prop) => {
    const floor = own(scene.floors, prop.floorId)
    if (floor && points.some(point => !boundsContain(point, floor.boundsMm))) error('OUTSIDE_FLOOR', '实际几何越过 Floor 世界边界。', prop.id)
  }
  for (const prop of props) {
    if (!Number.isSafeInteger(prop.visualBoundsMm.x + prop.visualBoundsMm.width) || !Number.isSafeInteger(prop.visualBoundsMm.y + prop.visualBoundsMm.height)) error('UNSAFE_BOUNDS', '边界端点超出安全整数范围。', prop.id)
    const physical = propFootprint(prop)
    withinFloor(physical, prop); withinFloor(transformBounds(prop.visualBoundsMm, prop.positionMm, prop.rotationDeg), prop)
    if (prop.sightOccluder) withinFloor(propSightLine(prop), prop)
    const attached = Object.values(scene.attachments ?? {}).some(row => row.child.kind === 'prop' && row.child.id === prop.id)
    if (attached) {
      try { resolvePropContact(scene, prop.id) } catch (cause) { error('PROP_SUPPORT', cause instanceof Error ? cause.message : '附着物件实际接触校验失败。', prop.id) }
    } else if (!polygonOnQueriedSurface(scene, physical, prop.supportRef, prop.floorId, queries.get(prop.floorId), true)) {
      const detail = prop.visibility === 'public' ? ` 物件「${prop.id}」的锚点为 (${prop.positionMm.x},${prop.positionMm.y}) mm。` : ''
      error('PROP_SUPPORT', `完整旋转占地须位于声明的有效支撑面内。${detail}`, prop.id)
    }
  }
  return errors
}

/** Internal differential solver only. The caller must have strictly parsed the
 * candidate and proved that its exact certified baseline differs solely in the
 * positions/angles of these existing, independently owned props. Every other
 * geometry/dependency conclusion must be unchanged; no certificate is issued. */
export function validatePropMoveGeometry(scene: SceneDocument, changedIds: readonly string[], baselineWarnings: readonly Issue[]): { errors: Issue[]; warnings: Issue[] } {
  const changed = new Set(changedIds)
  // Preserve full-scene record order, including multiple blockers on one route.
  const props = Object.values(scene.props).filter(prop => changed.has(prop.id))
  const errors = validatePropGeometry(scene, props)
  for (const connection of Object.values(scene.terrainConnections)) {
    const band = connectionFootprint(connection)
    for (const prop of props) if (prop.floorId === connection.floorId && prop.blocksMovement && polygonsOverlap(band, propFootprint(prop))) {
      errors.push({ code: 'CONNECTION_OBSTACLE', message: '连接净宽带被物件占地阻挡。', entityId: connection.id })
    }
  }
  if(!errors.length&&scene.constraints.pathChecks.length)errors.push(...inspectPathChecks(scene).errors)
  return { errors, warnings: baselineWarnings.map(warning => ({ ...warning })) }
}

/** Hard geometry validity only. This deliberately does not claim a general movement/path solver. */
export function validateGeometry(scene: SceneDocument): { errors: Issue[]; warnings: Issue[] } {
  const errors: Issue[] = [], warnings: Issue[] = []
  const error = (code: string, message: string, entityId?: string) => errors.push({ code, message, ...(entityId ? { entityId } : {}) })
  const polygon = (points: PointMm[], id: string, positive = true) => {
    if (!polygonValid(points, positive)) { error('INVALID_POLYGON', '轮廓必须是非零面积的简单多边形，无重复点、自接触或折返；地形/房间须正方向。', id); return false }
    return true
  }
  const withinFloor = (points: PointMm[], floorId: string, id: string) => {
    const floor = own(scene.floors, floorId)
    if (floor && points.some(p => !boundsContain(p, floor.boundsMm))) error('OUTSIDE_FLOOR', '实际几何越过 Floor 世界边界。', id)
  }
  const validBounds = (bounds: BoundsMm, id: string) => {
    if (!Number.isSafeInteger(bounds.x + bounds.width) || !Number.isSafeInteger(bounds.y + bounds.height)) error('UNSAFE_BOUNDS', '边界端点超出安全整数范围。', id)
  }
  errors.push(...validateFloorSettings(scene))
  validBounds(scene.exportBoundsMm, scene.sceneId)
  for (const floor of Object.values(scene.floors)) validBounds(floor.boundsMm, floor.id)
  for (const definition of Object.values(scene.propDefinitions)) validBounds(definition.defaultVisualBoundsMm, definition.id)
  for (const definition of Object.values(scene.prefabDefinitions)) for (const member of definition.members) validBounds(member.propTemplate.visualBoundsMm, definition.id)
  if (scene.constraints.minPathWidthMm !== undefined) error('UNSUPPORTED_PATH_CLEARANCE', 'B1 尚未实现全图通行净宽求解，不能接受 minPathWidthMm 硬声明。')
  const styleGeometry = (style: SurfaceStyle | null) => { if (style) for (const overlay of style.overlays) polygon(overlay.boundaryMm, overlay.id, false) }
  const areas = Object.values(scene.terrainAreas), validAreas: TerrainArea[] = []
  for (const item of areas) {
    const outline = terrainPoints(item)
    if (polygon(outline, item.id)) validAreas.push(item)
    withinFloor(outline, item.floorId, item.id); styleGeometry(item.surfaceStyle)
    if (item.rockBody && item.rockBody.baseElevationMm >= item.groundElevationMm) error('ROCK_BODY_HEIGHT', '有限岩体底高必须严格低于顶高。', item.id)
  }
  const shellRows: { area: TerrainArea; triangles: PointMm[][] }[] = []
  for (const item of areas) if (item.rockBody?.shell) {
    const shell = item.rockBody.shell
    const host = { id: item.id, floorId: item.floorId, boundaryMm: item.boundaryMm, groundElevationMm: item.groundElevationMm, rockBody: item.rockBody }
    const issues = inspectRockShell(host, shell)
    errors.push(...issues.map(issue => ({ ...issue, entityId: item.id })))
    withinFloor(Object.values(shell.verticesMm).map(({ x, y }) => ({ x, y })), item.floorId, item.id)
    if (issues.length) continue
    const triangles = createRockShellSampler(shell).triangles.map(face => face.verticesMm.map(({ x, y }) => ({ x, y })))
    shellRows.push({ area: item, triangles })
    if (areas.some(other => other.id !== item.id && other.floorId === item.floorId && !isFlatCanvasGround(other)
      && triangles.some(face => polygonsOverlap(face, terrainPoints(other))))) {
      error('ROCK_SHELL_TERRAIN_OVERLAP', '岩体实际侧壳只能落在同 Floor 的零高空地，不能侵入其他地形的真实占地。', item.id)
    }
  }
  for (let i = 0; i < shellRows.length; i++) for (let j = i + 1; j < shellRows.length; j++) {
    const a = shellRows[i], b = shellRows[j]
    if (a.area.floorId === b.area.floorId && a.triangles.some(face => b.triangles.some(other => polygonsOverlap(face, other)))) error('ROCK_SHELL_OVERLAP', '不同岩体的实际外侧壳不可互相侵入。', b.area.id)
  }
  const bridgeDecks = bridgeDeckIds(scene)
  const terrainTopology = validAreas.map(area => {
    const points = terrainPoints(area), segments = edges(points)
    return { points, segments, candidates: indexEdges(segments), bounds: reliefBounds(points) }
  })
  for (let i = 0; i < validAreas.length; i++) for (let j = i + 1; j < validAreas.length; j++) {
    const a = validAreas[i], b = validAreas[j], left = terrainTopology[i], right = terrainTopology[j]
    if (a.floorId !== b.floorId) continue
    const l = left.bounds, r = right.bounds
    if (l.x > r.x + r.width + EPS || r.x > l.x + l.width + EPS || l.y > r.y + r.height + EPS || r.y > l.y + l.height + EPS) continue
    if (a.coveragePriority === b.coveragePriority && polygonsOverlap(left.points, right.points)) {
      const detail = a.visibility === 'public' && b.visibility === 'public' ? ` 地形「${a.id}」和「${b.id}」的优先级同为 ${a.coveragePriority}。` : ''
      error('TERRAIN_PRIORITY_OVERLAP', `同覆盖优先级地形不可正面积重叠。${detail}`, b.id)
    }
    // A deck crosses independent ground boundaries without sharing their segments.
    const floor = scene.floors[a.floorId]
    if (bridgeDecks.has(a.id) || bridgeDecks.has(b.id) || floor && (isFloorSizedCanvasGround(a, floor) || isFloorSizedCanvasGround(b, floor))) continue
    terrainPair: for (const [edge, [a1, a2]] of left.segments.entries()) {
      const candidates = right.candidates(a1, a2, EPS)
      observeGeometryPairs(candidates.length)
      for (const other of candidates) {
        const [b1, b2] = right.segments[other]
        if (!meet(a1, a2, b1, b2)) continue
        const sharedFull = (same(a1, b1) && same(a2, b2)) || (same(a1, b2) && same(a2, b1))
        const sharedEndpoint = [a1, a2].some(p => same(p, b1) || same(p, b2))
        const collinear = cross(a1, a2, b1) === 0 && cross(a1, a2, b2) === 0
        const partialOverlap = collinear && !sharedFull && ((onSegment(b1, a1, a2) && !same(b1, a1) && !same(b1, a2)) || (onSegment(b2, a1, a2) && !same(b2, a1) && !same(b2, a2)) || (onSegment(a1, b1, b2) && !same(a1, b1) && !same(a1, b2)))
        if ((!sharedEndpoint && !sharedFull) || partialOverlap) {
          const detail = a.visibility === 'public' && b.visibility === 'public'
            ? ` 地形「${a.id}」第 ${edge + 1} 段与「${b.id}」第 ${other + 1} 段在 (${a1.x},${a1.y})–(${a2.x},${a2.y}) 附近。` : ''
          error('UNSPLIT_TERRAIN_INTERSECTION', `地形交点及共边端点必须显式分段。${detail}`, b.id)
          break terrainPair
        }
      }
    }
  }
  const terrainBoundariesByFloor = new Map<string,PointMm[][]>()
  for (const item of validAreas) {
    const boundaries=terrainBoundariesByFloor.get(item.floorId)??[]
    boundaries.push(terrainPoints(item));terrainBoundariesByFloor.set(item.floorId,boundaries)
  }
  const supportQueries = new Map(Object.keys(scene.floors).map(id => [id, createSupportQuery(scene, id)]))
  for (const [floorId, query] of supportQueries) {
    const boundaries = terrainBoundariesByFloor.get(floorId) ?? []
    boundaries.push(...query.strips.flatMap(row => row.sampler.cutFootprints), ...query.shellBoundaries, ...query.inlayBoundaries); terrainBoundariesByFloor.set(floorId, boundaries)
  }
  const terrainBoundaries = (floorId: string): PointMm[][] => terrainBoundariesByFloor.get(floorId)??[]
  const groundEdgeQueries = new Map<string, ReturnType<typeof createSupportQuery>>()
  const floorEdgeIndexes = new Map([...terrainBoundariesByFloor].map(([id, rings]) => {
    const segments = rings.flatMap(edges)
    return [id, { segments, find: indexEdges(segments) }] as const
  }))
  const edgeSources = new Set<string>()
  for (const edge of Object.values(scene.terrainEdges)) {
    styleGeometry(edge.surfaceStyle)
    const source = own(scene.terrainAreas, edge.source.areaId), index = source?.boundaryMm.findIndex(vertex => vertex.segmentId === edge.source.segmentId) ?? -1
    if (!source || index < 0) { error('MISSING_EDGE_SOURCE', '地形边缘必须引用现存轮廓边段。', edge.id); continue }
    if (source.floorId !== edge.floorId) error('CROSS_FLOOR_REFERENCE', '地形边缘来源须同 Floor。', edge.id)
    const key = `${source.id}\0${edge.source.segmentId}`
    if (edgeSources.has(key)) error('DUPLICATE_EDGE_SOURCE', '每条有效源边段至多一个 TerrainEdge。', edge.id)
    edgeSources.add(key)
    const a = source.boundaryMm[index].positionMm, b = source.boundaryMm[(index + 1) % source.boundaryMm.length].positionMm, midpoint = at(a, b, 0.5), length = Math.hypot(b.x - a.x, b.y - a.y)
    if (!length) continue
    let offset = Math.min(0.1, length / 100)
    const local = floorEdgeIndexes.get(edge.floorId)
    if (local) {
      const nearby = local.find(midpoint, midpoint, offset * 4 + EPS)
      observeGeometryPairs(nearby.length)
      for (const i of nearby) {
        const distance = distanceToSegment(midpoint, ...local.segments[i])
        if (distance > EPS) offset = Math.min(offset, distance / 4)
      }
    }
    let query = supportQueries.get(edge.floorId)
    if (bridgeDecks.size && !bridgeDecks.has(source.id)) {
      query = groundEdgeQueries.get(edge.floorId)
      if (!query) {
        query = createSupportQuery(scene, edge.floorId, bridgeDecks)
        groundEdgeQueries.set(edge.floorId, query)
      }
    }
    const inside = query?.rootAt({ x: midpoint.x - (b.y - a.y) / length * offset, y: midpoint.y + (b.x - a.x) / length * offset }) ?? null
    const outside = query?.rootAt({ x: midpoint.x + (b.y - a.y) / length * offset, y: midpoint.y - (b.x - a.x) / length * offset }) ?? null
    if (inside?.kind !== 'terrainArea' || inside.id !== source.id || !outside || refEqual(inside, outside)) { error('COVERED_EDGE_SOURCE', '源边段必须是暴露的有效支撑面边界，不能保留被覆盖边缘。', edge.id); continue }
    const neighborId = outside.kind === 'terrainArea' ? outside.id : null
    if (edge.neighborAreaId !== neighborId) error('EDGE_NEIGHBOR', '边缘邻接与有效地形覆盖不一致。', edge.id)
    const neighbor = neighborId ? own(scene.terrainAreas, neighborId) : undefined
    if (neighbor && edges(terrainPoints(neighbor)).some(([c, d]) => (same(a, c) && same(b, d)) || (same(a, d) && same(b, c))) && source.id > neighbor.id) error('NONCANONICAL_EDGE_SOURCE', '共边只保存一份，以字典序较小区域的边段为源。', edge.id)
    if (source.groundElevationMm !== elevation(scene, outside) && (edge.kind !== 'cliff' || !edge.blocksMovement)) error('CLIFF_BLOCKING', '高差边界必须为阻挡移动的 cliff；台阶单独连接。', edge.id)
  }
  const wallEdges = new Map<string, Wall[]>(), wallGeometry: { wall: Wall; a: PointMm; b: PointMm; polygon: PointMm[] }[] = []
  for (const vertex of Object.values(scene.vertices)) withinFloor([{ x: vertex.xMm, y: vertex.yMm }], vertex.floorId, vertex.id)
  for (const wall of Object.values(scene.walls)) {
    styleGeometry(wall.topStyle)
    const a = own(scene.vertices, wall.startVertexId), b = own(scene.vertices, wall.endVertexId)
    if (!a || !b) { error('MISSING_VERTEX', '墙引用的顶点不存在。', wall.id); continue }
    if (a.floorId !== wall.floorId || b.floorId !== wall.floorId) error('CROSS_FLOOR_REFERENCE', '墙端点须同 Floor。', wall.id)
    const p = { x: a.xMm, y: a.yMm }, q = { x: b.xMm, y: b.yMm }
    if (same(p, q)) { error('ZERO_LENGTH_WALL', '墙不能为零长。', wall.id); continue }
    const key = edgeKey(a.id, b.id), group = wallEdges.get(key) ?? []; group.push(wall); wallEdges.set(key, group)
    wallGeometry.push({ wall, a: p, b: q, polygon: corridor(p, q, wall.thicknessMm) })
  }
  for (let i = 0; i < wallGeometry.length; i++) for (let j = i + 1; j < wallGeometry.length; j++) {
    const a = wallGeometry[i], b = wallGeometry[j]
    if (a.wall.floorId !== b.wall.floorId || !meet(a.a, a.b, b.a, b.b)) continue
    const collinear = cross(a.a, a.b, b.a) === 0 && cross(a.a, a.b, b.b) === 0
    const axis = Math.abs(a.a.x - a.b.x) > Math.abs(a.a.y - a.b.y) ? 'x' : 'y'
    if (collinear && Math.min(Math.max(a.a[axis], a.b[axis]), Math.max(b.a[axis], b.b[axis])) > Math.max(Math.min(a.a[axis], a.b[axis]), Math.min(b.a[axis], b.b[axis]))) error('OVERLAPPING_WALLS', '共享墙只可保存唯一墙段，部分共享须拆分。', b.wall.id)
    else if (![a.wall.startVertexId, a.wall.endVertexId].some(id => [b.wall.startVertexId, b.wall.endVertexId].includes(id))) error('UNSPLIT_INTERSECTION', '墙相交须拆分并共享稳定顶点。', b.wall.id)
  }
  const wallRooms = new Map<string, Room[]>(), validRooms: { room: Room; points: PointMm[] }[] = []
  for (const room of Object.values(scene.rooms)) {
    styleGeometry(room.floorStyle)
    let referencesValid = true
    for (const id of room.boundaryVertexIds) {
      const vertex = own(scene.vertices, id)
      if (!vertex) { error('MISSING_VERTEX', '房间引用的边界顶点不存在。', room.id); referencesValid = false }
      else if (vertex.floorId !== room.floorId) error('CROSS_FLOOR_REFERENCE', '房间顶点须同 Floor。', room.id)
    }
    if (!referencesValid) continue
    const points = roomPoints(scene, room)
    if (polygon(points, room.id)) {
      validRooms.push({ room, points })
      if (!polygonOnQueriedSurface(scene, points, room.supportRef, room.floorId, supportQueries.get(room.floorId))) error('ROOM_SUPPORT', '房间完整内部须落在声明的有效支撑面内。', room.id)
    }
    if (room.groundElevationMm !== elevation(scene, room.supportRef)) error('ROOM_ELEVATION', '房间高度须等于支撑面高度。', room.id)
    for (let i = 0; i < room.boundaryVertexIds.length; i++) {
      const candidates = wallEdges.get(edgeKey(room.boundaryVertexIds[i], room.boundaryVertexIds[(i + 1) % room.boundaryVertexIds.length])) ?? []
      if (candidates.length !== 1) error('ROOM_WALL_MISMATCH', '房间每条边必须恰好对应一条共享墙。', room.id)
      else { const group = wallRooms.get(candidates[0].id) ?? []; group.push(room); wallRooms.set(candidates[0].id, group) }
    }
    if (room.accessExpectation === 'unspecified') warnings.push({ code: 'DRAFT_ACCESS', message: '草稿房间尚未声明结构连通要求。', entityId: room.id })
  }
  for (let i = 0; i < validRooms.length; i++) for (let j = i + 1; j < validRooms.length; j++) if (validRooms[i].room.floorId === validRooms[j].room.floorId && polygonsOverlap(validRooms[i].points, validRooms[j].points)) error('ROOM_OVERLAP', '同层房间不能正面积重叠。', validRooms[j].room.id)
  for (const [wallId, rooms] of wallRooms) {
    if (rooms.length > 2) error('WALL_ADJACENCY', '墙不能邻接超过两个 Room。', wallId)
    if (new Set(rooms.map(room => room.groundElevationMm)).size > 1) error('SHARED_WALL_ELEVATION', '共墙两室须在相同高度。', wallId)
  }
  for (const item of wallGeometry) {
    const query = supportQueries.get(item.wall.floorId)!
    const expected = wallRooms.get(item.wall.id)?.[0]?.groundElevationMm ?? query.sample(at(item.a, item.b, 0.5))?.zMm
    withinFloor(item.polygon, item.wall.floorId, item.wall.id)
    if (expected !== undefined && !coveredEverywhere(item.polygon, terrainBoundaries(item.wall.floorId), p => { const support = query.sample(p); return !!support && Math.abs(support.zMm - expected) <= EPS && Math.abs(support.normal.x) <= EPS && Math.abs(support.normal.y) <= EPS })) error('WALL_SUPPORT_ELEVATION', '真实厚墙带区不能悬在不同高程或连续斜面上。', item.wall.id)
  }
  const wallJoins: { floorId: string; polygon: PointMm[]; wallId: string }[] = []
  for (let i = 0; i < wallGeometry.length; i++) for (let j = i + 1; j < wallGeometry.length; j++) {
    const a = wallGeometry[i], b = wallGeometry[j]
    if (a.wall.floorId !== b.wall.floorId) continue
    const shared = [a.wall.startVertexId, a.wall.endVertexId].find(id => [b.wall.startVertexId, b.wall.endVertexId].includes(id))
    if (!shared) continue
    const vertex = own(scene.vertices, shared)!, point = { x: vertex.xMm, y: vertex.yMm }
    const endA = a.wall.startVertexId === shared ? a.b : a.a, endB = b.wall.startVertexId === shared ? b.b : b.a
    const lengthA = Math.hypot(endA.x - point.x, endA.y - point.y), lengthB = Math.hypot(endB.x - point.x, endB.y - point.y)
    const u = { x: (endA.x - point.x) / lengthA, y: (endA.y - point.y) / lengthA }, v = { x: (endB.x - point.x) / lengthB, y: (endB.y - point.y) / lengthB }
    const determinant = u.x * v.y - u.y * v.x
    if (Math.abs(determinant) < 1e-12) continue
    const rA = a.wall.thicknessMm / 2, rB = b.wall.thicknessMm / 2
    for (const sign of [-1, 1]) {
      const p = { x: point.x + u.y * rA * sign, y: point.y - u.x * rA * sign }, q = { x: point.x - v.y * rB * sign, y: point.y + v.x * rB * sign }
      const t = ((q.x - p.x) * v.y - (q.y - p.y) * v.x) / determinant, miter = { x: p.x + u.x * t, y: p.y + u.y * t }
      const join = Math.hypot(miter.x - point.x, miter.y - point.y) <= 2 * Math.max(rA, rB) + EPS ? [point, p, miter, q] : [point, p, q]
      if (Math.abs(area(join)) <= EPS) continue
      withinFloor(join, a.wall.floorId, a.wall.id)
      const query = supportQueries.get(a.wall.floorId)!
      const expected = wallRooms.get(a.wall.id)?.[0]?.groundElevationMm ?? query.sample(at(a.a, a.b, 0.5))?.zMm
      if (expected !== undefined && !coveredEverywhere(join, terrainBoundaries(a.wall.floorId), p => { const support = query.sample(p); return !!support && Math.abs(support.zMm - expected) <= EPS && Math.abs(support.normal.x) <= EPS && Math.abs(support.normal.y) <= EPS })) error('WALL_SUPPORT_ELEVATION', '厚墙转角的 miter/bevel 区域不能悬跨不同高程或连续斜面。', a.wall.id)
      wallJoins.push({ floorId: a.wall.floorId, polygon: join, wallId: a.wall.id })
    }
  }
  const openingsByWall = new Map<string, Opening[]>()
  for (const opening of Object.values(scene.openings)) {
    const wall = own(scene.walls, opening.wallId)
    if (!wall) { error('MISSING_WALL', '门窗附着墙不存在。', opening.id); continue }
    if (wall.floorId !== opening.floorId) error('CROSS_FLOOR_REFERENCE', '门窗须与墙同 Floor。', opening.id)
    if (![wall.startVertexId, wall.endVertexId].includes(opening.offsetReferenceVertexId)) { error('OPENING_REFERENCE', '开口稳定基准须为附着墙任一端点。', opening.id); continue }
    const a = own(scene.vertices, wall.startVertexId), b = own(scene.vertices, wall.endVertexId)
    if (!a || !b) continue
    const dx = BigInt(b.xMm) - BigInt(a.xMm), dy = BigInt(b.yMm) - BigInt(a.yMm), length2 = dx * dx + dy * dy
    const clearance = scene.constraints.wallEndClearanceMm, far = BigInt(opening.offsetMm) + BigInt(opening.widthMm) + BigInt(clearance)
    if (opening.offsetMm < clearance || far * far > length2) error('OPENING_CLEARANCE', '开口沿真实墙长超界或不满足端部安全间隙。', opening.id)
    if (opening.kind === 'door' && scene.constraints.minDoorWidthMm !== undefined && opening.widthMm < scene.constraints.minDoorWidthMm) error('DOOR_WIDTH', '门净宽小于场景约束。', opening.id)
    const group = openingsByWall.get(wall.id) ?? []
    for (const other of group) {
      let overlap: boolean
      if (other.offsetReferenceVertexId === opening.offsetReferenceVertexId) overlap = BigInt(other.offsetMm) < BigInt(opening.offsetMm) + BigInt(opening.widthMm) && BigInt(opening.offsetMm) < BigInt(other.offsetMm) + BigInt(other.widthMm)
      else { const nearSum = BigInt(other.offsetMm) + BigInt(opening.offsetMm), farSum = nearSum + BigInt(other.widthMm) + BigInt(opening.widthMm); overlap = length2 > nearSum * nearSum && length2 < farSum * farSum }
      if (overlap) error('OPENING_OVERLAP', '同一墙上的开口实际区间不能重叠。', opening.id)
    }
    group.push(opening); openingsByWall.set(wall.id, group)
  }
  const graph = new Map<string, Set<string>>(), reachable = new Set<string>()
  for (const id of scene.constraints.entranceOpeningIds) {
    const opening = own(scene.openings, id), rooms = opening ? wallRooms.get(opening.wallId) ?? [] : []
    if (!opening || opening.kind !== 'door' || rooms.length !== 1) error('INVALID_ENTRANCE', '入口须为恰好一个房间通向外部的真实门。', id)
    else reachable.add(rooms[0].id)
  }
  for (const [wallId, rooms] of wallRooms) if (rooms.length === 2 && (!scene.walls[wallId].blocksMovement || openingsByWall.get(wallId)?.some(item => item.kind === 'door'))) {
    for (let i = 0; i < 2; i++) { const neighbors = graph.get(rooms[i].id) ?? new Set<string>(); neighbors.add(rooms[1 - i].id); graph.set(rooms[i].id, neighbors) }
  }
  const queue = [...reachable]
  for (let i = 0; i < queue.length; i++) for (const next of graph.get(queue[i]) ?? []) if (!reachable.has(next)) { reachable.add(next); queue.push(next) }
  for (const room of Object.values(scene.rooms)) if (room.accessExpectation === 'required' && !reachable.has(room.id)) error('REQUIRED_UNREACHABLE', 'required 房间须结构连接到显式外部入口；这不证明空间寻路。', room.id)
  errors.push(...validateQueriedPropGeometry(scene, Object.values(scene.props), supportQueries))
  const connectionPolygons = new Map<string, PointMm[]>()
  const connectionRouteIds = Object.values(scene.terrainConnections).some(connection => connection.route || connection.carvedStrip || connection.terrainInlay) || areas.some(area => area.rockBody?.shell) ? connectionRouteReservedIds(scene) : new Set<string>()
  for (const area of areas) if (area.rockBody?.shell) {
    const shell = area.rockBody.shell
    for (const id of [...Object.keys(shell.verticesMm), ...Object.keys(shell.faces), ...shell.sections.map(row => row.id)]) {
      if (connectionRouteIds.has(id)) error('ROCK_SHELL_ID', '岩体侧壳实际顶点、面与剖面ID须在全部场景实体、附着及路线中全局唯一。', id)
      connectionRouteIds.add(id)
    }
  }
  for (const connection of Object.values(scene.terrainConnections)) if (connection.carvedStrip) {
    const strip = connection.carvedStrip
    for (const id of [...Object.keys(strip.verticesMm), ...Object.keys(strip.faces), ...strip.stations.map(row => row.id), ...strip.cutCells.map(row => row.id)]) {
      if (connectionRouteIds.has(id)) error('CARVED_STRIP_ID', '山路实际顶点、面、站点和切削ID须在全部场景实体、附着记录及其他路线中全局唯一。', id)
      connectionRouteIds.add(id)
    }
  }
  for (const connection of Object.values(scene.terrainConnections)) {
    styleGeometry(connection.surfaceStyle)
    const { from, to } = connection
    const carved = !!connection.carvedStrip
    const inlay = !!connection.terrainInlay, actual = carved || inlay
    if (inlay) {
      const issues = inspectTerrainInlay(scene, connection); errors.push(...issues)
      if (issues.length) continue
      for (const id of [...Object.keys(connection.terrainInlay!.geometry.verticesMm), ...Object.keys(connection.terrainInlay!.geometry.faces)]) {
        if (connectionRouteIds.has(id)) error('TERRAIN_INLAY_ID', '跨台山路实际顶点和面须使用全局唯一的活动身份。', id)
        connectionRouteIds.add(id)
      }
      withinFloor(terrainInlayFootprint(connection), connection.floorId, connection.id)
    }
    if (carved) {
      const issues = inspectCarvedStrip(scene, connection); errors.push(...issues)
      if (issues.length) continue
      try { assertRockShellCutClearance(scene.terrainAreas[connection.carvedStrip!.hostAreaId], [connection.carvedStrip!]) }
      catch (cause) { error('ROCK_SHELL_CUT_CLEARANCE', cause instanceof Error ? cause.message : String(cause), connection.id); continue }
      if (connection.openingId !== null || from.surfaceRef.kind === 'room' || to.surfaceRef.kind === 'room') { error('CARVED_CONNECTION_ENDPOINT', '首片连续岩台只支持同Floor的地面/地形端点，不能绕过房间真实门。', connection.id); continue }
    }
    if (connection.route) {
      if (connection.route.renderProfile && connection.kind !== 'stairs') error('CONNECTION_RENDER_PROFILE', '细化自然踏面仅用于楼梯连接。', connection.id)
      const checked = connectionRouteSchema.safeParse(connection.route)
      if (!checked.success) { error('CONNECTION_ROUTE', checked.error.issues.map(issue => issue.message).join('；'), connection.id); continue }
      for (const segment of connection.route.segments) {
        if (connectionRouteIds.has(segment.id)) error('CONNECTION_ROUTE_ID', '连接路线段ID须在全部当前实体、图层、物理/视觉控制源中全局唯一。', segment.id)
        connectionRouteIds.add(segment.id)
      }
      if (!same(connection.route.centerlineMm[0], from.positionMm) || !same(connection.route.centerlineMm.at(-1)!, to.positionMm)) { error('CONNECTION_ROUTE_ENDPOINT', '连接实际中心线首尾须精确等于两端支撑坐标。', connection.id); continue }
    }
    const centerline = carved ? carvedStripCenterline(connection.carvedStrip!) : connectionCenterline(connection), band = connectionFootprint(connection)
    if (connection.staircase) {
      try { planStaircase(centerline, connection.widthMm, connection.staircase) }
      catch (cause) { error('STAIRCASE_GEOMETRY', cause instanceof Error ? cause.message : String(cause), connection.id); continue }
    }
    connectionPolygons.set(connection.id, band)
    withinFloor(band, connection.floorId, connection.id)
    if (connection.route && !polygon(band, connection.id)) { error('CONNECTION_WIDTH', '连接完整净宽转角自交、过窄或折返，请放宽回折间距。', connection.id); continue }
    if (!band.length || refEqual(from.surfaceRef, to.surfaceRef) || elevation(scene, from.surfaceRef) === undefined || elevation(scene, from.surfaceRef) === elevation(scene, to.surfaceRef)) error('CONNECTION_HEIGHT', '连接须具有不同有效支撑面、不同高度与非零长度。', connection.id)
    if (!actual && (!pointOnQueriedSurface(scene, from.positionMm, from.surfaceRef, connection.floorId, supportQueries.get(connection.floorId)) || !pointOnQueriedSurface(scene, to.positionMm, to.surfaceRef, connection.floorId, supportQueries.get(connection.floorId)))) error('CONNECTION_ENDPOINT', '连接两端须落在各自的有效支撑面内。', connection.id)
    const refs = [from.surfaceRef, to.surfaceRef]
    if (actual) {
      const query = supportQueries.get(connection.floorId)!
      if (!coveredEverywhere(band, query.boundaries, p => { const sample = query.sample(p); return !!sample && sample.sourceConnectionId === connection.id && (!carved || sample.actualSurfaceId === connection.carvedStrip!.walkSurfaceId) })) error('CARVED_CONNECTION_SUPPORT', '连续岩台完整净宽必须来自自身实际步行面，不得被其他覆盖面或切口替代。', connection.id)
      for (const [index, end] of [[0, from], [centerline.length - 1, to]] as const) {
        const neighbor = centerline[index === 0 ? 1 : index - 1], p = centerline[index], length = Math.hypot(p.x - neighbor.x, p.y - neighbor.y), depth = Math.max(1, connection.widthMm / 2)
        const outward = { x: (p.x - neighbor.x) / length, y: (p.y - neighbor.y) / length }, outside = { x: p.x + outward.x * depth, y: p.y + outward.y * depth }, approach = corridor(p, outside, connection.widthMm), z = elevation(scene, end.surfaceRef)
        if (!coveredEverywhere(approach, query.boundaries, point => {
          const actual = query.sample(point)
          if (!actual || z === undefined || Math.abs(actual.zMm - z) > EPS) return false
          const cap = Math.abs((point.x - p.x) * outward.x + (point.y - p.y) * outward.y) <= EPS
          return cap && actual.sourceConnectionId === connection.id || refEqual(actual.rootSupportRef, end.surfaceRef) && Math.abs(actual.normal.x) <= EPS && Math.abs(actual.normal.y) <= EPS
        })) error('CARVED_CONNECTION_APPROACH', '连续岩台端面及半净宽深度的真实接入地面必须完整同高、同根基且不悬空。', connection.id)
      }
    } else if (!coveredEverywhere(band, [...terrainBoundaries(connection.floorId), ...validRooms.filter(item=>item.room.floorId===connection.floorId).map(item => item.points)], p => refs.some(ref => pointOnQueriedSurface(scene, p, ref, connection.floorId, supportQueries.get(connection.floorId), true)))) error('CONNECTION_CORRIDOR', '连接完整净宽带只可跨越声明的两地面，不得侵入第三支撑面。', connection.id)
    const transitions: string[] = []
    for (let segment = 1; segment < centerline.length; segment++) {
      const a = centerline[segment - 1], b = centerline[segment], cuts = segmentCuts(a, b, terrainBoundaries(connection.floorId).flatMap(edges))
      for (let i = 1; i < cuts.length; i++) {
        const p = at(a, b, (cuts[i - 1] + cuts[i]) / 2), support = supportQueries.get(connection.floorId)?.rootAt(p) ?? null, key = support ? `${support.kind}\0${support.id}` : 'outside'
        if (transitions.at(-1) !== key) transitions.push(key)
      }
    }
    if (!actual && transitions.length !== 2) error('CONNECTION_TRANSITIONS', '连接必须恰好跨越一条有效地面邻接边。', connection.id)
    const roomEnds = refs.filter(ref => ref.kind === 'room')
    const opening = connection.openingId ? own(scene.openings, connection.openingId) : undefined
    if (roomEnds.length > 1 || (roomEnds.length === 0 && connection.openingId !== null) || (roomEnds.length === 1 && (!opening || opening.kind !== 'door' || !(wallRooms.get(opening.wallId) ?? []).some(room => room.id === roomEnds[0].id) || opening.widthMm < connection.widthMm))) error('CONNECTION_OPENING', '至多一端为 Room，且该端须绑定足够净宽的真实门；无 Room 端时 openingId=null。', connection.id)
    for (const wall of wallGeometry) if (wall.wall.floorId === connection.floorId && polygonsOverlap(band, wall.polygon)) {
      if (opening?.wallId !== wall.wall.id) error('CONNECTION_OBSTACLE', '连接净宽带有未声明墙体侵入。', connection.id)
      else {
        if (![wall.wall.startVertexId, wall.wall.endVertexId].includes(opening.offsetReferenceVertexId)) continue
        const [a, b] = openingEndpoints(scene, opening), portal = corridor(a, b, wall.wall.thicknessMm + 2)
        // Any corridor cross-section in this wall must remain in the actual opening span.
        if (!coveredEverywhere(band, [wall.polygon, portal], p => !pointInPolygon(p, wall.polygon, false) || pointInPolygon(p, portal))) error('CONNECTION_OPENING_CLEARANCE', '台阶/坡道通过墙体的净宽超出真实门区间。', connection.id)
      }
    }
    for (const join of wallJoins) if (join.floorId === connection.floorId && polygonsOverlap(band, join.polygon)) error('CONNECTION_OBSTACLE', '连接净宽带有真实墙转角侵入。', connection.id)
    for (const prop of Object.values(scene.props)) if (prop.floorId === connection.floorId && prop.blocksMovement && polygonsOverlap(band, propFootprint(prop))) error('CONNECTION_OBSTACLE', '连接净宽带被物件占地阻挡。', connection.id)
    for (const region of Object.values(scene.regions)) if (region.floorId === connection.floorId && region.blocksMovement && polygonsOverlap(band, region.boundaryMm)) error('CONNECTION_OBSTACLE', '连接净宽带被 Region 阻挡。', connection.id)
  }
  const pathPolygons = new Map<string, PointMm[]>()
  for (const path of Object.values(scene.paths)) {
    styleGeometry(path.surfaceStyle)
    if (path.automaticRoute) {
      const fixed = path.automaticRoute.fixedPointsMm
      let index = -1
      const inOrder = fixed.every(point => {
        index = path.centerlineMm.findIndex((candidate, i) => i > index && same(candidate, point))
        return index >= 0
      })
      if (!inOrder || !same(fixed[0], path.centerlineMm[0]) || index !== path.centerlineMm.length - 1) {
        error('PATH_FIXED_POINTS', '自动道路的起终点和人工固定点必须按原顺序落在完整中心线上。', path.id)
      }
    }
    const band = pathPolygon(path); pathPolygons.set(path.id, band)
    if (!polygon(band, path.id)) continue
    const crossing = path.centerlineMm.slice(1).some((b, i) => path.centerlineMm.slice(i + 3).some((d, k) => meet(path.centerlineMm[i], b, path.centerlineMm[i + 2 + k], d)))
    if (crossing) error('PATH_SELF_OVERLAP', '路径中心线/带区不能自交或折返。', path.id)
    if (path.roadSurface || path.roadFinish || path.automaticRoute?.algorithm === AUTOMATIC_ROAD_VERSION) {
      try {
        validateAdoptedRoad(scene, path)
        if (path.staircase) planStaircase(path.centerlineMm, path.widthMm, { ...path.staircase, layout: { kind: 'stretch', stepCount: 1 } }, path.widthSections)
      } catch (cause) { error('PATH_GRADED_SURFACE', cause instanceof Error ? cause.message : String(cause), path.id) }
      continue
    }
    if (path.staircase && !crossing) {
      try {
        const stairs = planStaircase(path.centerlineMm, path.widthMm, path.staircase, path.widthSections)
        if (!polygonInside(stairs.footprintMm, band)) error('PATH_STAIRS', '阶梯踏面超出道路的实际宽度。', path.id)
      } catch (cause) { error('PATH_STAIRS', cause instanceof Error ? cause.message : String(cause), path.id) }
    }
    if (path.widthSections?.length && (path.assembly?.bridge || Object.values(scene.pathAttachments ?? {}).some(row => row.pathId === path.id))) {
      error('PATH_WIDTH_DEPENDENCY', '桥面或门口接点当前使用等宽的道路。', path.id)
    }
    let failedSupport: PointMm | undefined
    const supported = coveredEverywhere(band, [...terrainBoundaries(path.floorId), ...validRooms.filter(item => item.room.floorId === path.floorId).map(item => item.points)], p => {
      if (path.supportRefs.some(ref => pointOnQueriedSurface(scene, p, ref, path.floorId, supportQueries.get(path.floorId), true))) return true
      failedSupport = p
      return false
    })
    if (!supported) {
      const location = failedSupport && `，检查点在 (${Math.round(failedSupport.x)},${Math.round(failedSupport.y)}) mm`
      const detail = path.visibility === 'public' ? ` 道路「${path.id}」${location ?? ''}。` : ''
      error('PATH_SUPPORT', `整条方端帽/转角带区须位于声明支撑面并集内。${detail}`, path.id)
    }
    let previousPathSurface: SurfaceRef | null = null
    const localWidths = path.widthSections?.length ? routeWidthFrame(path.centerlineMm, path.widthMm, path.widthSections) : null
    for (let i = 1; i < path.centerlineMm.length; i++) {
      const a = path.centerlineMm[i - 1], b = path.centerlineMm[i], cuts = segmentCuts(a, b, terrainBoundaries(path.floorId).flatMap(edges))
      for (let j = 1; j < cuts.length; j++) {
        const support = supportQueries.get(path.floorId)?.rootAt(at(a, b, (cuts[j - 1] + cuts[j]) / 2)) ?? null
        if (support && previousPathSurface && elevation(scene, support) !== elevation(scene, previousPathSurface)) {
          const p = at(a, b, cuts[j - 1])
          const width = localWidths ? localWidths.widthAt(localWidths.distances[i - 1] + Math.hypot(p.x - a.x, p.y - a.y)) : path.widthMm
          if (!Object.values(scene.terrainConnections).some(connection => connection.floorId === path.floorId && connection.widthMm >= width && pointInPolygon(p, connectionPolygons.get(connection.id) ?? []))) error('PATH_HEIGHT_TRANSITION', '路径跨高差必须位于独立有效连接的足宽走廊中。', path.id)
        }
        previousPathSurface = support
      }
    }
  }
  const partitions = new Map<string, Region[]>()
  for (const region of Object.values(scene.regions)) {
    const valid = polygon(region.boundaryMm, region.id, false)
    withinFloor(region.boundaryMm, region.floorId, region.id)
    if (region.preservePublicRooms !== undefined && region.kind !== 'manualMask') error('MASK_PUBLIC_ROOMS', '只有固定玩家遮罩可以保留公开房间。', region.id)
    if (region.kind === 'manualMask' && (region.blocksMovement || region.movementCostMultiplier !== 1)) error('MASK_MOVEMENT', '人工遮罩不能改变物理阻挡/代价。', region.id)
    if (region.kind !== 'partition') continue
    if (!region.name || region.blocksMovement || region.movementCostMultiplier !== 1) error('PARTITION_FIELDS', '编辑分区需要名称，通行属性保持默认。', region.id)
    if (!valid) continue
    const neighbors = partitions.get(region.floorId) ?? []
    const overlap = neighbors.find(prior => polygonsOverlap(prior.boundaryMm, region.boundaryMm))
    if (overlap) error('PARTITION_OVERLAP', `编辑分区「${region.name}」与「${overlap.name}」内部重叠。允许共享边界。`, region.id)
    neighbors.push(region)
    partitions.set(region.floorId, neighbors)
  }
  for (const group of Object.values(scene.scatterGroups)) {
    if (!isSupportedScatterAlgorithm(group.algorithmVersion)) warnings.push({ code: 'UNSUPPORTED_SCATTER_ALGORITHM', message: '可编辑已采用结果；当前算法版本不可重新生成。', entityId: group.id })
    for (const exclusion of group.exclusions) polygon(exclusion.boundaryMm, exclusion.id, false)
    const domain = group.domain.kind === 'area' ? own(scene.terrainAreas, group.domain.areaId) : undefined
    const edge = group.domain.kind === 'edgeBand' ? own(scene.terrainEdges, group.domain.edgeId) : undefined
    let domainPolygon = domain ? terrainPoints(domain) : group.domain.kind === 'path' ? pathPolygons.get(group.domain.pathId) : undefined
    if (group.domain.kind === 'area' && group.domain.boundaryMm) {
      domainPolygon = group.domain.boundaryMm
      if (polygon(domainPolygon, group.id, false)) withinFloor(domainPolygon, group.floorId, group.id)
    }
    if (edge && group.domain.kind === 'edgeBand') {
      const area = own(scene.terrainAreas, edge.source.areaId), index = area?.boundaryMm.findIndex(p => p.segmentId === edge.source.segmentId) ?? -1
      if (area && index >= 0) domainPolygon = corridor(area.boundaryMm[index].positionMm, area.boundaryMm[(index + 1) % area.boundaryMm.length].positionMm, group.domain.widthMm)
    }
    const live: { prop: Prop; state: string; footprint: PointMm[]; minX: number; maxX: number; minY: number; maxY: number }[] = []
    for (const value of Object.values(group.members)) if (value.propId !== null) {
      const prop = own(scene.props, value.propId)
      if (!prop || !domainPolygon) continue
      const footprint = propFootprint(prop), inside = polygonInside(footprint, domainPolygon)
      live.push({ prop, state: value.state, footprint, minX: Math.min(...footprint.map(p => p.x)), maxX: Math.max(...footprint.map(p => p.x)), minY: Math.min(...footprint.map(p => p.y)), maxY: Math.max(...footprint.map(p => p.y)) })
      if (!inside && value.state === 'managed') error('SCATTER_DOMAIN', 'managed 散布成员完整占地须在散布域内。', prop.id)
      if (!inside && value.state === 'manual') warnings.push({ code: 'MANUAL_SCATTER_OUTSIDE_DOMAIN', message: '人工散布成员已移出域；保留其结果且仍校验真实支撑。', entityId: prop.id })
      if (value.state === 'managed' && group.exclusions.some(exclusion => polygonDistance(footprint, exclusion.boundaryMm) === 0)) error('SCATTER_EXCLUSION', 'managed 散布成员占地不可与持久化排除区相交或接触。', prop.id)
    }
    live.sort((a, b) => a.minX - b.minX)
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length && live[j].minX - live[i].maxX < group.minDistanceMm; j++) {
      const a = live[i], b = live[j]
      if (a.state !== 'managed' && b.state !== 'managed') continue
      if (Math.max(a.minY - b.maxY, b.minY - a.maxY) >= group.minDistanceMm) continue
      if (polygonDistance(a.footprint, b.footprint) + EPS < group.minDistanceMm) error('SCATTER_SPACING', '自动管理成员须与人工/锁定成员保持声明的真实矩形净距。', b.prop.id)
    }
  }
  const anchorCollections = { vertex: scene.vertices, room: scene.rooms, wall: scene.walls, opening: scene.openings, prop: scene.props, region: scene.regions, note: scene.notes, terrainArea: scene.terrainAreas, terrainEdge: scene.terrainEdges, terrainConnection: scene.terrainConnections, path: scene.paths, prefabInstance: scene.prefabInstances, scatterGroup: scene.scatterGroups }
  for (const note of Object.values(scene.notes)) {
    if (note.anchor.type === 'point') withinFloor([note.anchor.positionMm], note.floorId, note.id)
    else {
      const target = own<{ floorId: string }>(anchorCollections[note.anchor.entityKind], note.anchor.entityId)
      if (!target) error('MISSING_ANCHOR', '注记锚点实体不存在。', note.id)
      else if (target.floorId !== note.floorId) error('CROSS_FLOOR_REFERENCE', '注记锚点须同 Floor。', note.id)
      const seen = new Set<string>([note.id]); let current = note
      while (current.anchor.type === 'entity' && current.anchor.entityKind === 'note') {
        if (seen.has(current.anchor.entityId)) { error('CYCLIC_ANCHOR', '注记锚点不能循环引用。', note.id); break }
        seen.add(current.anchor.entityId)
        const next = own(scene.notes, current.anchor.entityId)
        if (!next) break
        current = next
      }
    }
  }
  if(!errors.length&&scene.constraints.pathChecks.length)errors.push(...inspectPathChecks(scene).errors)
  return { errors, warnings }
}
