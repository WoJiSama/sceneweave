import clipping, { type Polygon } from 'polygon-clipping'
import type { BoundsMm, PointMm, ResolvedMaskPolygonV2, ResolvedPlanViewSlice } from '@sceneweave/core'
import { isPlanPointOccluded, planUpperFootprints } from '@sceneweave/terrain'
import { boundsOfPlanPoints, overlapBounds } from './spatial-index2d.js'

const coverage = new WeakMap<ResolvedPlanViewSlice, {
  mask: ResolvedMaskPolygonV2
  bounds: BoundsMm
  polygon: Polygon
}[]>()

function upperCoverage(slice: ResolvedPlanViewSlice | undefined) {
  if (!slice?.hasUpperSolids) return []
  let shapes = coverage.get(slice)
  if (!shapes) {
    shapes = planUpperFootprints(slice).flatMap(([outerMm, ...holesMm], i) => {
      const bounds = boundsOfPlanPoints(outerMm)
      return bounds ? [{ mask: { id: `plan-upper/${i}`, floorId: slice.activeFloorId, outerMm, holesMm }, bounds,
        polygon: [outerMm, ...holesMm].map(ring => ring.map(({ x, y }) => [x, y])) } as const] : []
    })
    coverage.set(slice, shapes)
  }
  return shapes
}

export function planOcclusionMasks(slice?: ResolvedPlanViewSlice) {
  return upperCoverage(slice).map(shape => shape.mask)
}

export function blocksPlanPoint(slice: ResolvedPlanViewSlice | undefined, point: PointMm) {
  return !!slice?.readOnly || isPlanPointOccluded(slice, point)
}

const cross = (a: PointMm, b: PointMm, c: PointMm) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)

function segmentsCross(a: PointMm, b: PointMm, c: PointMm, d: PointMm) {
  const bounds = boundsOfPlanPoints([a, b])!
  if (!overlapBounds(bounds, boundsOfPlanPoints([c, d])!)) return false
  const left = cross(a, b, c), right = cross(a, b, d)
  const from = cross(c, d, a), to = cross(c, d, b)
  return left * right <= 0 && from * to <= 0
}

export function blocksPlanLine(slice: ResolvedPlanViewSlice | undefined, points: readonly PointMm[]) {
  if (!slice?.readOnly && !slice?.hasUpperSolids) return false
  if (slice.readOnly || points.some(point => blocksPlanPoint(slice, point))) return true
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    const bounds = boundsOfPlanPoints([a, b])!
    for (const { bounds: cover, mask } of upperCoverage(slice)) {
      if (!overlapBounds(bounds, cover)) continue
      if ([mask.outerMm, ...mask.holesMm].some(ring => ring.some((p, j) => segmentsCross(a, b, p, ring[(j + 1) % ring.length])))) return true
    }
  }
  return false
}

export function blocksPlanArea(slice: ResolvedPlanViewSlice | undefined, points: readonly PointMm[]) {
  if (!slice?.hasUpperSolids) return !!slice?.readOnly
  if (slice.readOnly) return true
  const bounds = boundsOfPlanPoints(points)
  if (!bounds?.width || !bounds.height) return blocksPlanLine(slice, points)
  const polygon: Polygon = [points.map(({ x, y }) => [x, y])]
  return upperCoverage(slice).some(cover => overlapBounds(bounds, cover.bounds) && clipping.intersection(polygon, cover.polygon).length > 0)
}
