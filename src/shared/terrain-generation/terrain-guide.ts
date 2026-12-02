import { z } from 'zod'
import { point } from '../validation/primitives.js'
import type { PointMm, SizeMm } from '../model/scene.js'
import { polygonValid } from '../geometry/geometry.js'
import { assertSimpleVisualPolyline } from '../visual/geometry.js'

export const TERRAIN_RIVER_GUIDE = Object.freeze({ minWidthMm: 400, maxWidthMm: 12000, maxPoints: 24 })

function followsAxis(points: readonly PointMm[], axis: 'x' | 'y'): boolean {
  if (points.length < 2) return false
  const direction = Math.sign(points.at(-1)![axis] - points[0][axis])
  return direction !== 0 && points.slice(1).every((point, index) => {
    const previous = points[index]
    return (point.x !== previous.x || point.y !== previous.y) && (point[axis] - previous[axis]) * direction >= 0
  })
}

function simpleRiverGuide(points: PointMm[]): boolean {
  if (!followsAxis(points, 'x') && !followsAxis(points, 'y')) return false
  try { assertSimpleVisualPolyline(points, false); return true } catch { return false }
}

export const terrainGuideSchema = z.object({
  river: z.object({
    centerlineMm: z.array(point).min(2).max(TERRAIN_RIVER_GUIDE.maxPoints),
    widthMm: z.number().int().min(TERRAIN_RIVER_GUIDE.minWidthMm).max(TERRAIN_RIVER_GUIDE.maxWidthMm).optional(),
  }).strict().refine(({ centerlineMm }) => simpleRiverGuide(centerlineMm), '河道草图需沿主要流向依次放点，且不能重叠或交叉。').optional(),
  woodland: z.object({
    boundaryMm: z.array(point).min(3).max(64).refine(ring => polygonValid(ring, false), '林地草图须为简单闭合区域。'),
  }).strict().optional(),
}).strict().refine(guide => !!(guide.river || guide.woodland), '请至少绘制一个河道或林地草图。')

export type TerrainGuide = z.infer<typeof terrainGuideSchema>

export function riverGuideFromCorners(a: PointMm, b: PointMm): NonNullable<TerrainGuide['river']> {
  const width = Math.abs(a.x - b.x), height = Math.abs(a.y - b.y)
  const widthMm = Math.min(width, height)
  if (widthMm < TERRAIN_RIVER_GUIDE.minWidthMm || widthMm > TERRAIN_RIVER_GUIDE.maxWidthMm) {
    throw new Error('河道长方形的短边须为 0.4–12 米，请重新点选第二个角。')
  }
  const middle = { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) }
  return { widthMm, centerlineMm: width >= height
    ? [{ x: a.x, y: middle.y }, { x: b.x, y: middle.y }]
    : [{ x: middle.x, y: a.y }, { x: middle.x, y: b.y }] }
}

/** Reference sketches and saved editor outlines can be relocated without deriving anything from pixels. */
export function offsetTerrainGuide(guide: TerrainGuide, { x, y }: PointMm): TerrainGuide {
  const offset = (point: PointMm) => ({ x: point.x + x, y: point.y + y })
  return {
    ...(guide.river ? { river: { ...guide.river, centerlineMm: guide.river.centerlineMm.map(offset) } } : {}),
    ...(guide.woodland ? { woodland: { boundaryMm: guide.woodland.boundaryMm.map(offset) } } : {}),
  }
}

export function terrainGuideFits({ river, woodland }: TerrainGuide, { width, height }: SizeMm): boolean {
  const fits = ({ x, y }: PointMm) => x >= 0 && y >= 0 && x <= width && y <= height
  return (river?.centerlineMm.every(fits) ?? true) && (woodland?.boundaryMm.every(fits) ?? true)
}

/** Check the same dominant-axis ordering the valley generator uses. */
export function terrainRiverGuideFollowsFlow(points: readonly PointMm[], { width, height }: SizeMm): boolean {
  if (points.length < 2 || width <= 0 || height <= 0) return false
  const first = points[0], last = points.at(-1)!
  const horizontal = Math.abs((last.x - first.x) / width) > Math.abs((last.y - first.y) / height)
  const axis = horizontal ? 'x' : 'y', span = last[axis] - first[axis]
  return Math.abs(span) >= (horizontal ? width : height) * .15 && followsAxis(points, axis)
}
