import type { BoundsMm, PointMm, TacticalGridV2 } from './world.js'

/** Apply one scale to both axes around a fixed world point. */
export function scaleUnderlayBoundsMm(boundsMm: BoundsMm, anchorMm: PointMm, factor: number): BoundsMm | null {
  if (!Number.isFinite(factor) || factor <= 0) return null
  const x = Math.round(anchorMm.x + (boundsMm.x - anchorMm.x) * factor) + 0
  const y = Math.round(anchorMm.y + (boundsMm.y - anchorMm.y) * factor) + 0
  const width = Math.round(boundsMm.width * factor)
  const height = Math.round(boundsMm.height * factor)
  const safe = [x, y, width, height, x + width, y + height].every(Number.isSafeInteger)
  return safe && width > 0 && height > 0 ? { x, y, width, height } : null
}

/** Scale an image so two marked points have the requested separation, fixing the first point. */
export function calibrateUnderlayFromDistance(boundsMm: BoundsMm, fromMm: PointMm, toMm: PointMm, distanceMm: number): BoundsMm | null {
  const measured = Math.hypot(toMm.x - fromMm.x, toMm.y - fromMm.y)
  return Number.isFinite(measured) && measured > 0 ? scaleUnderlayBoundsMm(boundsMm, fromMm, distanceMm / measured) : null
}

/** Fit the selected grid dimensions uniformly and suggest a grid origin at the selection's top-left. */
export function calibrateUnderlayFromGrid(
  boundsMm: BoundsMm, selectionMm: BoundsMm, columns: number, rows: number, grid: Pick<TacticalGridV2, 'kind' | 'sizeMm'>,
) {
  if (![columns, rows, grid.sizeMm].every(value => Number.isSafeInteger(value) && value > 0)) return null
  const { x, y, width, height } = selectionMm
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  const targetWidth = columns * grid.sizeMm
  const rowPitch = grid.kind === 'hex' ? grid.sizeMm * Math.sqrt(3) / 2 : grid.sizeMm
  const targetHeight = rows * rowPitch
  // Least squares in world millimetres over the two measured lengths.
  const scale = (width * targetWidth + height * targetHeight) / (width ** 2 + height ** 2)
  const scaled = scaleUnderlayBoundsMm(boundsMm, { x, y }, scale)
  const originMm = { x: Math.round(x) + 0, y: Math.round(y) + 0 }
  if (!scaled || !Number.isSafeInteger(originMm.x) || !Number.isSafeInteger(originMm.y)) return null
  const xScale = targetWidth / width
  const yScale = targetHeight / height
  const scaleMismatch = 1 - Math.min(xScale, yScale) / Math.max(xScale, yScale)
  return { boundsMm: scaled, originMm, scaleMismatch }
}
