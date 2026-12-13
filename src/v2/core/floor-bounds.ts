import type { BoundsMm, PointMm } from './world.js'

export type FloorExpansionMm = Partial<Record<'left' | 'right' | 'top' | 'bottom', number>>

/** The minimum coordinates move only for left/top expansion; geometry stays in world coordinates. */
export function previewFloorExpansion(boundsMm: BoundsMm, expansionMm: FloorExpansionMm): BoundsMm | null {
  if (!expansionMm || typeof expansionMm !== 'object') return null
  const { left = 0, right = 0, top = 0, bottom = 0 } = expansionMm
  if (![left, right, top, bottom].every(value => Number.isSafeInteger(value) && value >= 0)) return null
  if (!left && !right && !top && !bottom) return boundsMm

  const x = boundsMm.x - left
  const y = boundsMm.y - top
  const width = boundsMm.width + left + right
  const height = boundsMm.height + top + bottom
  return [x, y, width, height, x + width, y + height].every(Number.isSafeInteger) ? { x, y, width, height } : null
}

/** Enclose the supplied world points without moving the floor's existing edges inward. */
export function expandedBoundsMm(bounds: BoundsMm, points: readonly PointMm[]): BoundsMm {
  const right = bounds.x + bounds.width
  const bottom = bounds.y + bounds.height
  let minX = bounds.x, minY = bounds.y, maxX = right, maxY = bottom
  for (const point of points) {
    minX = Math.min(minX, point.x)
    minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }
  if (minX === bounds.x && minY === bounds.y && maxX === right && maxY === bottom) return bounds
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}
