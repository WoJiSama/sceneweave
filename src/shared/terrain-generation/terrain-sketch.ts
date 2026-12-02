import { polygonBoundariesMeet } from '../geometry/geometry.js'
import type { PointMm } from '../model/scene.js'
import { naturalTerrainOutline } from './natural-outline.js'

/** Fit an exposed sketch inside its intended extent and keep existing contacts exact. */
export function fitTerrainSketch(points: PointMm[], neighbors: Iterable<PointMm[]>, seed: string): PointMm[] {
  if (points.length > 96) return points
  for (const ring of neighbors) if (polygonBoundariesMeet(points, ring)) return points
  const last = points.at(-1)
  const ring = last?.x === points[0]?.x && last?.y === points[0]?.y ? points.slice(0, -1) : points
  return naturalTerrainOutline(ring, seed)
}
