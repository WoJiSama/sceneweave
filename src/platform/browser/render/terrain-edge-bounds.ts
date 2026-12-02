import { segmentCuts } from '../../../shared/geometry/geometry.js'
import type { BoundsMm, PointMm } from '../../../shared/model/scene.js'
import type { ProjectedTerrainEdge } from '../../../shared/projection/types.js'

type Segment = [PointMm, PointMm]

function inside(p: PointMm, b: BoundsMm) {
  return p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height
}

/** A crop can cut an existing wall but cannot supply a missing carrier. */
export function visibleTerrainSpan(edge: ProjectedTerrainEdge, bounds: BoundsMm, border: Segment[]): Segment[] {
  const { start, end } = edge
  if (start.x === end.x && start.y === end.y) return []
  if (inside(start, bounds) && inside(end, bounds)) return [[start, end]]
  const at = (t: number) => ({ x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t })
  const cuts = segmentCuts(start, end, border)
  for (let i = 1; i < cuts.length; i++) {
    if (inside(at((cuts[i - 1] + cuts[i]) / 2), bounds)) return [[at(cuts[i - 1]), at(cuts[i])]]
  }
  return []
}

function onBorder(a: number, b: number, min: number, size: number) {
  return a === b && (a === min || a === min + size)
}

export function isTerrainCutFace(edge: ProjectedTerrainEdge, bounds: BoundsMm) {
  return edge.neighborAreaId === null && (onBorder(edge.start.x, edge.end.x, bounds.x, bounds.width)
    || onBorder(edge.start.y, edge.end.y, bounds.y, bounds.height))
}

function toSide(at: number, direction: number, min: number, size: number) {
  if (!direction) return Infinity
  return ((direction > 0 ? min + size : min) - at) / direction
}

/** The toe may extend from its true crest only as far as the output frame. */
export function terrainReachToBounds(p: PointMm, normal: PointMm, bounds: BoundsMm) {
  return Math.max(0, Math.min(toSide(p.x, normal.x, bounds.x, bounds.width), toSide(p.y, normal.y, bounds.y, bounds.height)))
}
