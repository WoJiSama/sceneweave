import type { EnvironmentStrokeV2, NaturalSurfaceStrokeV2, PointMm } from '@sceneweave/core'
import { mix, padBounds, pointBounds, segmentBounds, smoothstep01, spatialIndex } from './fluid-geometry.js'

export function strokeBounds(points: readonly PointMm[]) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const { x, y } of points) {
    minX = Math.min(x, minX)
    maxX = Math.max(x, maxX)
    minY = Math.min(y, minY)
    maxY = Math.max(y, maxY)
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

export function prepareStroke<T extends NaturalSurfaceStrokeV2 | EnvironmentStrokeV2>(stroke: T, order: number, paddingMm: number) {
  const { pointsMm, radiusMm, strength } = stroke
  const outerMm = radiusMm + paddingMm
  const innerMm = radiusMm * ('softness' in stroke ? 1 - Math.max(0.001, stroke.softness) : 0.30) + paddingMm
  const segments = pointsMm.slice(1).map((end, i) => {
    const start = pointsMm[i]
    const dx = end.x - start.x, dy = end.y - start.y
    const lengthSquared = dx * dx + dy * dy
    return { start, dx, dy, inverseLengthSquared: lengthSquared ? 1 / lengthSquared : 0, bounds: segmentBounds(start, end) }
  })
  const segmentIndex = spatialIndex(segments, segment => segment.bounds)
  return {
    stroke, order, bounds: padBounds(strokeBounds(pointsMm), outerMm),
    weight(point: PointMm) {
      let nearestSquared = outerMm * outerMm
      if (!segments.length) {
        const dx = point.x - pointsMm[0].x, dy = point.y - pointsMm[0].y
        nearestSquared = Math.min(nearestSquared, dx * dx + dy * dy)
      } else {
        segmentIndex.search(pointBounds(point, outerMm), ({ start, dx, dy, inverseLengthSquared }) => {
          const x = point.x - start.x, y = point.y - start.y
          const t = Math.max(0, Math.min(1, (x * dx + y * dy) * inverseLengthSquared))
          nearestSquared = Math.min(nearestSquared, (x - t * dx) ** 2 + (y - t * dy) ** 2)
          return nearestSquared <= innerMm * innerMm
        })
      }
      return strength * smoothstep01((outerMm - Math.sqrt(nearestSquared)) / (outerMm - innerMm))
    },
  }
}

export function createNaturalStrokeField(strokes: readonly NaturalSurfaceStrokeV2[], paddingMm = 0) {
  const prepared = strokes.filter(stroke => stroke.strength > 0).map((stroke, order) => prepareStroke(stroke, order, paddingMm))
  const index = spatialIndex(prepared, item => item.bounds)
  const hits: typeof prepared = []
  return (point: PointMm, visit: (stroke: NaturalSurfaceStrokeV2, weight: number) => void) => {
    hits.length = 0
    index.search(pointBounds(point), item => { hits.push(item) })
    hits.sort((a, b) => a.order - b.order)
    for (const hit of hits) {
      const weight = hit.weight(point)
      if (weight > 0) visit(hit.stroke, weight)
    }
  }
}

export function applyNaturalLock(locked: number, stroke: NaturalSurfaceStrokeV2, weight: number): number {
  if (stroke.kind === 'lock') return mix(locked, 1, weight)
  if (stroke.kind === 'unlock') return mix(locked, 0, weight)
  return locked
}
