import { pointInPolygonMm, pointInResolvedMask } from '../audience.js'
import { distancePointToSegmentMm } from '../topology.js'
import type { PointMm, WorldViewV2 } from '../world.js'

export const difference = (a: PointMm, b: PointMm): PointMm => ({ x: a.x - b.x, y: a.y - b.y })
export const along = (a: PointMm, dir: PointMm, offset: number): PointMm => ({ x: a.x + dir.x * offset, y: a.y + dir.y * offset })
export const dot = (a: PointMm, b: PointMm): number => a.x * b.x + a.y * b.y
export const cross = (a: PointMm, b: PointMm): number => a.x * b.y - a.y * b.x
export const leftNormal = (direction: PointMm): PointMm => ({ x: -direction.y, y: direction.x })
export const round = ({ x, y }: PointMm): PointMm => ({ x: Math.round(x) || 0, y: Math.round(y) || 0 })
export const compareId = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0

export function lineFrame(a: PointMm, b: PointMm) {
  const d = difference(b, a), length = Math.hypot(d.x, d.y)
  if (!length) return
  const direction = { x: d.x / length, y: d.y / length }
  return { length, direction, normal: leftNormal(direction) }
}

function ringEdges(polygon: readonly PointMm[]) {
  return polygon.map((point, i) => [point, polygon[(i + 1) % polygon.length]] as const)
}

export function segmentsTouch(a: PointMm, b: PointMm, c: PointMm, d: PointMm) {
  const ab = difference(b, a), cd = difference(d, c)
  const sideAB = cross(ab, difference(c, a)) * cross(ab, difference(d, a))
  const sideCD = cross(cd, difference(a, c)) * cross(cd, difference(b, c))
  return sideAB <= 0 && sideCD <= 0 && Math.max(a.x, b.x) >= Math.min(c.x, d.x) && Math.max(c.x, d.x) >= Math.min(a.x, b.x)
    && Math.max(a.y, b.y) >= Math.min(c.y, d.y) && Math.max(c.y, d.y) >= Math.min(a.y, b.y)
}

export function isCovered(view: WorldViewV2, polygon: PointMm[]): boolean {
  if (view.audience !== 'player' || !polygon.length) return false
  return view.privacyMasks.some(mask => {
    if (polygon.some(point => pointInResolvedMask(mask, point))) return true
    if (polygon.length >= 3 && mask.outerMm.some(point => pointInPolygonMm(point, polygon))) return true
    return [mask.outerMm, ...mask.holesMm].some(ring => ringEdges(ring).some(([a, b]) =>
      ringEdges(polygon).some(([c, d]) => segmentsTouch(a, b, c, d))))
  })
}

export function touchesLine(polygon: PointMm[], a: PointMm, b: PointMm, margin: number) {
  if (polygon.length > 2 && (pointInPolygonMm(a, polygon) || pointInPolygonMm(b, polygon))) return true
  return ringEdges(polygon).some(([c, d]) => segmentsTouch(a, b, c, d) || Math.min(
    distancePointToSegmentMm(c, a, b).distMm, distancePointToSegmentMm(d, a, b).distMm,
    distancePointToSegmentMm(a, c, d).distMm, distancePointToSegmentMm(b, c, d).distMm,
  ) <= margin)
}

/** A small deterministic hull of rounded points, allocated only after broad-phase matching. */
export function hull(points: readonly PointMm[]): PointMm[] {
  const sorted = points.map(round).sort((a, b) => a.x - b.x || a.y - b.y)
    .filter((point, i, all) => !i || point.x !== all[i - 1].x || point.y !== all[i - 1].y)
  if (sorted.length < 3) return sorted
  const chain = (items: PointMm[]) => {
    const result: PointMm[] = []
    for (const point of items) {
      while (result.length >= 2 && cross(difference(result.at(-1)!, result.at(-2)!), difference(point, result.at(-1)!)) <= 0) result.pop()
      result.push(point)
    }
    result.pop()
    return result
  }
  return [...chain(sorted), ...chain(sorted.toReversed())]
}
