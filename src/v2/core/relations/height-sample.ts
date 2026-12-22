import type { FloorV2, TerrainHeightfieldV2 } from '../world.js'

const MIN_CELL_SIZE_MM = 250
const MAX_CELL_SIZE_MM = 10000
const MIN_GRID_DIM = 2
const MAX_GRID_DIM = 257
const MIN_ELEVATION_MM = -50000
const MAX_ELEVATION_MM = 50000
const DEFAULT_CELL_SIZE_MM = 1000

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Decode an RLE-encoded TerrainHeightfieldV2 into a row-major Int32Array of
 * vertex elevations (mm relative to the floor datum).
 */
export function decodeHeightfieldSamplesMm(hf: TerrainHeightfieldV2): Int32Array {
  return decodeGrid(hf, false)
}

// The store shares frozen runs between projections. Hold the decoded grid
// only while a sampler needs it, never as part of the undo history. A caller
// of the public decoder still gets its own mutable typed array.
const samplerGrids = new WeakMap<number[], WeakRef<Int32Array>>()

function decodeGrid(hf: TerrainHeightfieldV2, forSampler: boolean): Int32Array {
  const { cellSizeMm, cols, rows, rleMm } = hf
  if (!Number.isSafeInteger(cellSizeMm) || cellSizeMm < MIN_CELL_SIZE_MM || cellSizeMm > MAX_CELL_SIZE_MM) {
    throw new RangeError('Invalid heightfield cellSizeMm')
  }
  if (
    !Number.isSafeInteger(cols) || cols < MIN_GRID_DIM || cols > MAX_GRID_DIM ||
    !Number.isSafeInteger(rows) || rows < MIN_GRID_DIM || rows > MAX_GRID_DIM
  ) {
    throw new RangeError('Invalid heightfield dimensions')
  }
  const size = cols * rows
  if (!Array.isArray(rleMm) || rleMm.length < 2 || rleMm.length % 2 !== 0 || rleMm.length > 2 * size) {
    throw new RangeError('Invalid heightfield rleMm length')
  }
  const reusable = forSampler && Object.isFrozen(rleMm)
  const previous = reusable && samplerGrids.get(rleMm)?.deref()
  if (previous && previous.length === size) return previous
  const samples = new Int32Array(size)
  let offset = 0
  for (let i = 0; i < rleMm.length; i += 2) {
    const count = rleMm[i]
    const elevation = rleMm[i + 1]
    if (
      !Number.isSafeInteger(count) || count <= 0 ||
      !Number.isSafeInteger(elevation) || elevation < MIN_ELEVATION_MM || elevation > MAX_ELEVATION_MM
    ) {
      throw new RangeError('Invalid heightfield run entry')
    }
    const end = offset + count
    if (end > size) throw new RangeError('Heightfield run exceeds grid size')
    samples.fill(elevation, offset, end)
    offset = end
  }
  if (offset !== size) throw new RangeError('Heightfield runs do not cover every grid vertex')
  if (reusable) samplerGrids.set(rleMm, new WeakRef(samples))
  return samples
}

export interface HeightSamplerMm {
  readonly hasHeightfield: boolean
  readonly cellSizeMm: number
  sampleMm(xMm: number, yMm: number): number
  sampleCrossSectionMaxMm(xMm: number, yMm: number, acrossX: number, acrossY: number, widthMm: number): number
}

/**
 * Create a pure L1 heightfield sampler for a floor matching `src/v2/terrain/heightfield.ts`
 * bilinear interpolation (`top + (bottom - top) * ty`).
 */
export function createHeightSamplerMm(floor: Pick<FloorV2, 'elevationMm' | 'heightfield'>): HeightSamplerMm {
  const baseElevationMm = floor.elevationMm
  const hf = floor.heightfield
  if (!hf) {
    return {
      hasHeightfield: false,
      cellSizeMm: DEFAULT_CELL_SIZE_MM,
      sampleMm(xMm: number, yMm: number): number {
        if (!Number.isFinite(xMm) || !Number.isFinite(yMm)) {
          throw new RangeError('Expected finite sampling coordinates')
        }
        return baseElevationMm
      },
      sampleCrossSectionMaxMm(xMm: number, yMm: number): number {
        if (!Number.isFinite(xMm) || !Number.isFinite(yMm)) {
          throw new RangeError('Expected finite sampling coordinates')
        }
        return baseElevationMm
      },
    }
  }

  const samples = decodeGrid(hf, true)
  const { cols, rows, cellSizeMm, originMm } = hf
  const originX = originMm.x
  const originY = originMm.y
  const maxCol = cols - 1
  const maxRow = rows - 1
  const maxX0 = Math.max(0, cols - 2)
  const maxY0 = Math.max(0, rows - 2)

  function sampleMm(xMm: number, yMm: number): number {
    if (!Number.isFinite(xMm) || !Number.isFinite(yMm)) {
      throw new RangeError('Expected finite sampling coordinates')
    }
    const gx = clamp((xMm - originX) / cellSizeMm, 0, maxCol)
    const gy = clamp((yMm - originY) / cellSizeMm, 0, maxRow)
    const x0 = Math.min(Math.floor(gx), maxX0)
    const y0 = Math.min(Math.floor(gy), maxY0)
    const x1 = Math.min(x0 + 1, maxCol)
    const y1 = Math.min(y0 + 1, maxRow)
    const tx = gx - x0
    const ty = gy - y0
    const a = samples[y0 * cols + x0]
    const b = samples[y0 * cols + x1]
    const c = samples[y1 * cols + x0]
    const d = samples[y1 * cols + x1]
    const top = a + (b - a) * tx
    const bottom = c + (d - c) * tx
    return baseElevationMm + top + (bottom - top) * ty
  }

  function sampleCrossSectionMaxMm(
    xMm: number,
    yMm: number,
    acrossX: number,
    acrossY: number,
    widthMm: number,
  ): number {
    if (!Number.isFinite(xMm) || !Number.isFinite(yMm)) {
      throw new RangeError('Expected finite sampling coordinates')
    }
    const len = Math.hypot(acrossX, acrossY)
    if (!Number.isFinite(widthMm) || widthMm <= 0 || !Number.isFinite(len) || len === 0) {
      return sampleMm(xMm, yMm)
    }
    const half = widthMm / 2
    const ux = acrossX / len
    const uy = acrossY / len
    const x0 = xMm - ux * half
    const y0 = yMm - uy * half
    const x1 = xMm + ux * half
    const y1 = yMm + uy * half
    const dx = x1 - x0
    const dy = y1 - y0

    let maxElev = Math.max(sampleMm(x0, y0), sampleMm(xMm, yMm), sampleMm(x1, y1))

    const gx0 = (x0 - originX) / cellSizeMm
    const gy0 = (y0 - originY) / cellSizeMm
    const gx1 = (x1 - originX) / cellSizeMm
    const gy1 = (y1 - originY) / cellSizeMm

    const checkCrossings = (v0: number, v1: number, minK: number, maxK: number) => {
      const dv = v1 - v0
      if (Math.abs(dv) < 1e-12) return
      const lo = Math.max(minK, Math.floor(Math.min(v0, v1)) + 1)
      const hi = Math.min(maxK, Math.ceil(Math.max(v0, v1)) - 1)
      for (let k = lo; k <= hi; k++) {
        const t = (k - v0) / dv
        if (t > 0 && t < 1) {
          const elev = sampleMm(x0 + dx * t, y0 + dy * t)
          if (elev > maxElev) maxElev = elev
        }
      }
    }

    // Vertical and horizontal grid lines.
    checkCrossings(gx0, gx1, 0, maxCol)
    checkCrossings(gy0, gy1, 0, maxRow)
    // Cell diagonals: gx - gy = k matches render/three/terrain-grid.ts (a-d split);
    // gx + gy = k covers the opposite diagonal ridge direction as well.
    checkCrossings(gx0 - gy0, gx1 - gy1, -maxRow, maxCol)
    checkCrossings(gx0 + gy0, gx1 + gy1, 0, maxCol + maxRow)

    return maxElev
  }

  return {
    hasHeightfield: true,
    cellSizeMm,
    sampleMm,
    sampleCrossSectionMaxMm,
  }
}
