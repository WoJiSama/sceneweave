import { previewFloorExpansion } from './floor-bounds.js'
import type { BoundsMm, MapLengthUnit, PointMm, TacticalGridV2 } from './world.js'

const MILLIMETERS_PER_METER = 1000
const MILLIMETERS_PER_FOOT = 304.8
const DEFAULT_GRID_SIZE_MM = MILLIMETERS_PER_METER

export function getTacticalGrid({ grid }: { grid?: TacticalGridV2 }): TacticalGridV2 {
  if (!grid) return { kind: 'square', sizeMm: DEFAULT_GRID_SIZE_MM, originMm: { x: 0, y: 0 }, unit: 'm' }
  const { kind, sizeMm, originMm: { x, y }, unit } = grid
  return { kind, sizeMm, originMm: { x, y }, unit }
}

function millimetersPerUnit(unit: MapLengthUnit, gridSizeMm: number): number {
  if (unit === 'm') return MILLIMETERS_PER_METER
  if (unit === 'ft') return MILLIMETERS_PER_FOOT
  if (unit === 'cell' && Number.isSafeInteger(gridSizeMm) && gridSizeMm > 0) return gridSizeMm
  throw new RangeError('Expected metres, feet or cells with a positive grid size in millimetres')
}

/** Round once at the boundary where an entered distance becomes a world coordinate. */
export function mapLengthToMm(value: number, unit: MapLengthUnit, gridSizeMm = DEFAULT_GRID_SIZE_MM): number {
  const mm = Math.round(value * millimetersPerUnit(unit, gridSizeMm)) + 0
  if (!Number.isSafeInteger(mm)) throw new RangeError('Distance exceeds the supported millimetre range')
  return mm
}

export function mapLengthFromMm(lengthMm: number, unit: MapLengthUnit, gridSizeMm = DEFAULT_GRID_SIZE_MM): number {
  if (!Number.isFinite(lengthMm)) throw new RangeError('Expected a finite distance in millimetres')
  return lengthMm / millimetersPerUnit(unit, gridSizeMm)
}

function positiveRemainder(value: number, step: number): number {
  const remainder = value % step
  return remainder < 0 ? remainder + step : remainder + 0
}

function measureGridAxis(start: number, length: number, origin: number, size: number) {
  const leading = positiveRemainder(positiveRemainder(start, size) - positiveRemainder(origin, size), size)
  const toFirstLine = leading ? size - leading : 0
  const fromFirstLine = length - toFirstLine
  const cells = Math.max(0, Math.floor(fromFirstLine / size))
  const endPhase = fromFirstLine < 0 ? leading + length : fromFirstLine % size
  return { cells, remainder: length - cells * size, leading, trailing: endPhase ? size - endPhase : 0 }
}

/** Count complete cells in the orthogonal grid and pad outward to its intersection lines. */
export function measureGridBounds(boundsMm: BoundsMm, grid: Pick<TacticalGridV2, 'sizeMm' | 'originMm'>) {
  const { sizeMm, originMm } = grid
  const horizontal = measureGridAxis(boundsMm.x, boundsMm.width, originMm.x, sizeMm)
  const vertical = measureGridAxis(boundsMm.y, boundsMm.height, originMm.y, sizeMm)
  const paddingMm = { left: horizontal.leading, right: horizontal.trailing, top: vertical.leading, bottom: vertical.trailing }
  return {
    columns: horizontal.cells, rows: vertical.cells,
    remainderWidthMm: horizontal.remainder, remainderHeightMm: vertical.remainder,
    paddingMm, paddedBoundsMm: previewFloorExpansion(boundsMm, paddingMm),
  }
}

/** Unrounded center of a pointy-top hex given its axial coordinates. */
export function hexCellCenterMm(grid: Pick<TacticalGridV2, 'sizeMm' | 'originMm'>, q: number, r: number): PointMm {
  const { sizeMm, originMm } = grid
  return { x: originMm.x + sizeMm * (q + r / 2), y: originMm.y + r * (sizeMm * Math.sqrt(3) / 2) }
}

/** Unrounded corners, clockwise from the top vertex. */
export function hexCellCornersMm({ x, y }: PointMm, sizeMm: number): PointMm[] {
  const halfWidth = sizeMm / 2
  const radius = sizeMm / Math.sqrt(3)
  return [
    { x, y: y - radius }, { x: x + halfWidth, y: y - radius / 2 }, { x: x + halfWidth, y: y + radius / 2 },
    { x, y: y + radius }, { x: x - halfWidth, y: y + radius / 2 }, { x: x - halfWidth, y: y - radius / 2 },
  ]
}
