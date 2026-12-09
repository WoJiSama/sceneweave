import { terrainHeightfieldSchema, type BoundsMm, type PointMm, type TerrainHeightfieldV2 } from '@sceneweave/core'

export type TerrainBrushMode = 'raise' | 'lower' | 'smooth' | 'flatten'

export interface TerrainBrushStroke {
  mode: TerrainBrushMode
  centerMm: PointMm
  radiusMm: number
  /** Maximum vertical displacement at the centre of this stroke. */
  strengthMm: number
  targetElevationMm?: number
  minElevationMm?: number
  maxElevationMm?: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** The caller supplies a fraction in [0, 1]. */
export function smoothstep(t: number): number {
  return t * t * (3 - 2 * t)
}

export function normalFromSlopes(dx: number, dz: number) {
  const length = Math.hypot(dx, 1, dz)
  return { x: -dx / length || 0, y: 1 / length, z: -dz / length || 0 }
}

export function encodeHeightfieldRle(samplesMm: ArrayLike<number>): number[] {
  if (!Number.isSafeInteger(samplesMm.length) || samplesMm.length < 0) throw new RangeError('Invalid sample count')
  const runs: number[] = []
  for (let i = 0; i < samplesMm.length; i++) {
    const sample = samplesMm[i]
    const value = Math.round(sample) + 0
    if (!Number.isFinite(sample) || value < -50000 || value > 50000) throw new RangeError('Invalid heightfield elevation')
    if (runs.length && value === runs[runs.length - 1]) runs[runs.length - 2]++
    else runs.push(1, value)
  }
  return runs
}

export function decodeHeightfieldRle(hf: TerrainHeightfieldV2): Int32Array {
  const { cols, rows, rleMm } = terrainHeightfieldSchema.parse(hf)
  const samples = new Int32Array(cols * rows)
  let offset = 0
  for (let i = 0; i < rleMm.length; i += 2) {
    const end = offset + rleMm[i]
    samples.fill(rleMm[i + 1], offset, end)
    offset = end
  }
  return samples
}

export function createEmptyHeightfield(boundsMm: BoundsMm, cellSizeMm = 1000): TerrainHeightfieldV2 {
  const { x, y, width, height } = boundsMm
  if (![width, height].every(value => Number.isSafeInteger(value) && value >= 0)) throw new RangeError('Invalid heightfield bounds')
  const gridSize = (span: number) => clamp(Math.ceil(span / cellSizeMm) + 1, 2, 257)
  const cols = gridSize(width), rows = gridSize(height)
  return terrainHeightfieldSchema.parse({ originMm: { x, y }, cellSizeMm, cols, rows, rleMm: [cols * rows, 0] })
}

export function hasNonZeroHeightfield(hf: TerrainHeightfieldV2 | undefined): boolean {
  return hf?.rleMm.some((value, i) => i % 2 === 1 && value !== 0) ?? false
}

// Integer grid coordinates address vertex centres. A single-pixel image has the same neighbour on both sides.
function gridCell(samples: ArrayLike<number>, cols: number, rows: number, gx: number, gy: number) {
  const x = clamp(gx, 0, cols - 1), y = clamp(gy, 0, rows - 1)
  const x0 = Math.min(Math.floor(x), Math.max(0, cols - 2)), y0 = Math.min(Math.floor(y), Math.max(0, rows - 2))
  const x1 = Math.min(x0 + 1, cols - 1), y1 = Math.min(y0 + 1, rows - 1)
  return { a: samples[y0 * cols + x0], b: samples[y0 * cols + x1], c: samples[y1 * cols + x0], d: samples[y1 * cols + x1],
    tx: x - x0, ty: y - y0 }
}

function interpolate({ a, b, c, d, tx, ty }: ReturnType<typeof gridCell>): number {
  const top = a + (b - a) * tx, bottom = c + (d - c) * tx
  return top + (bottom - top) * ty
}

function heightfieldCell(hf: TerrainHeightfieldV2, xMm: number, yMm: number, decoded: Int32Array) {
  if (decoded.length !== hf.cols * hf.rows) throw new RangeError('Decoded heightfield size mismatch')
  if (!Number.isFinite(xMm) || !Number.isFinite(yMm)) throw new RangeError('Expected finite sampling coordinates')
  return gridCell(decoded, hf.cols, hf.rows, (xMm - hf.originMm.x) / hf.cellSizeMm, (yMm - hf.originMm.y) / hf.cellSizeMm)
}

export function sampleHeightfieldMm(hf: TerrainHeightfieldV2, xMm: number, yMm: number, decoded = decodeHeightfieldRle(hf)): number {
  return interpolate(heightfieldCell(hf, xMm, yMm, decoded))
}

export function sampleHeightfieldNormal(hf: TerrainHeightfieldV2, xMm: number, yMm: number, decoded = decodeHeightfieldRle(hf)) {
  const { a, b, c, d, tx, ty } = heightfieldCell(hf, xMm, yMm, decoded)
  const x = xMm - hf.originMm.x, y = yMm - hf.originMm.y
  const dx = x < 0 || x > (hf.cols - 1) * hf.cellSizeMm ? 0 : ((b - a) * (1 - ty) + (d - c) * ty) / hf.cellSizeMm
  const dz = y < 0 || y > (hf.rows - 1) * hf.cellSizeMm ? 0 : ((c - a) * (1 - tx) + (d - b) * tx) / hf.cellSizeMm
  return normalFromSlopes(dx, dz)
}

function elevationRange(min: number, max: number): void {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max || min < -50000 || max > 50000) {
    throw new RangeError('Expected an ordered integer elevation range within [-50000, 50000] mm')
  }
}

function neighborhoodMean(samples: Int32Array, cols: number, rows: number, x: number, y: number): number {
  let sum = 0, count = 0
  for (let row = Math.max(0, y - 1); row <= Math.min(rows - 1, y + 1); row++) {
    for (let col = Math.max(0, x - 1); col <= Math.min(cols - 1, x + 1); col++) {
      sum += samples[row * cols + col]
      count++
    }
  }
  return sum / count
}

export function applyTerrainBrush(hf: TerrainHeightfieldV2, stroke: TerrainBrushStroke): TerrainHeightfieldV2 {
  const { mode, centerMm, radiusMm, strengthMm, minElevationMm = -12000, maxElevationMm = 24000 } = stroke
  elevationRange(minElevationMm, maxElevationMm)
  if (![centerMm.x, centerMm.y, radiusMm, strengthMm].every(Number.isFinite) || radiusMm < 0 || strengthMm < 0 ||
      (stroke.targetElevationMm !== undefined && !Number.isFinite(stroke.targetElevationMm))) throw new RangeError('Invalid terrain brush stroke')
  if (!radiusMm || !strengthMm) return hf
  const { cols, rows, cellSizeMm, originMm } = hf
  const source = decodeHeightfieldRle(hf)
  const target = stroke.targetElevationMm ?? sampleHeightfieldMm(hf, centerMm.x, centerMm.y, source)
  const cx = centerMm.x - originMm.x, cy = centerMm.y - originMm.y
  const lastX = Math.min(cols - 1, Math.floor((cx + radiusMm) / cellSizeMm))
  const lastY = Math.min(rows - 1, Math.floor((cy + radiusMm) / cellSizeMm))
  let edited: Int32Array | undefined
  for (let y = Math.max(0, Math.ceil((cy - radiusMm) / cellSizeMm)); y <= lastY; y++) {
    for (let x = Math.max(0, Math.ceil((cx - radiusMm) / cellSizeMm)); x <= lastX; x++) {
      const distance = Math.hypot(x * cellSizeMm - cx, y * cellSizeMm - cy)
      if (distance >= radiusMm) continue
      const i = y * cols + x, current = source[i]
      let delta: number
      switch (mode) {
        case 'raise': delta = strengthMm; break
        case 'lower': delta = -strengthMm; break
        case 'smooth': delta = clamp(neighborhoodMean(source, cols, rows, x, y) - current, -strengthMm, strengthMm); break
        case 'flatten': delta = clamp(target - current, -strengthMm, strengthMm); break
      }
      const value = clamp(Math.round(current + smoothstep(1 - distance / radiusMm) * delta), minElevationMm, maxElevationMm)
      if (value !== current) {
        edited ??= source.slice()
        edited[i] = value
      }
    }
  }
  return edited ? { ...hf, rleMm: encodeHeightfieldRle(edited) } : hf
}

export function heightfieldFromGrayscale(input: {
  width: number; height: number; grayscale: Uint8Array; originMm: PointMm; spanWidthMm: number; spanDepthMm: number
  cellSizeMm?: number; minElevationMm: number; maxElevationMm: number
}): TerrainHeightfieldV2 {
  const { width, height, grayscale, originMm, spanWidthMm, spanDepthMm, minElevationMm, maxElevationMm } = input
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || grayscale.length !== width * height ||
      spanWidthMm <= 0 || spanDepthMm <= 0) throw new RangeError('Invalid grayscale image dimensions or span')
  elevationRange(minElevationMm, maxElevationMm)
  const hf = createEmptyHeightfield({ ...originMm, width: spanWidthMm, height: spanDepthMm }, input.cellSizeMm)
  const samples = new Int32Array(hf.cols * hf.rows)
  for (let y = 0; y < hf.rows; y++) {
    const gy = y * hf.cellSizeMm / spanDepthMm * (height - 1)
    for (let x = 0; x < hf.cols; x++) {
      const gx = x * hf.cellSizeMm / spanWidthMm * (width - 1)
      const gray = interpolate(gridCell(grayscale, width, height, gx, gy))
      samples[y * hf.cols + x] = Math.round(minElevationMm + (maxElevationMm - minElevationMm) * gray / 255)
    }
  }
  return { ...hf, rleMm: encodeHeightfieldRle(samples) }
}
