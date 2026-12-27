import { terrainHeightfieldSchema, type BoundsMm, type PointMm, type TerrainHeightfieldV2 } from '@sceneweave/core'

export type TerrainBrushMode = 'raise' | 'lower' | 'smooth' | 'flatten' | 'erode'

export interface BrushProfile {
  shape?: 'circle' | 'square' | 'diamond'
  hardness?: number
  falloff?: 'smooth' | 'linear' | 'sharp'
}

export function validateBrushProfile({ hardness = 0, shape = 'circle', falloff = 'smooth' }: BrushProfile): void {
  if (!Number.isFinite(hardness) || hardness < 0 || hardness > 1 ||
    !['circle', 'square', 'diamond'].includes(shape) || !['smooth', 'linear', 'sharp'].includes(falloff)) {
    throw new RangeError('请检查笔刷形状、硬度和边缘衰减。')
  }
}

export interface TerrainBrushStroke extends BrushProfile {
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

export function brushWeight(distance: number, options: BrushProfile): number {
  if (distance >= 1) return 0
  const hardness = options.hardness ?? 0
  if (distance <= hardness) return 1
  const t = (1 - distance) / (1 - hardness)
  return options.falloff === 'linear' ? t : options.falloff === 'sharp' ? t * t : smoothstep(t)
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

// A drag feeds the same draft to several draw passes. Only trust immutable snapshots
// made here. Imported fields, spread copies and the editable source take the schema path.
const previewSamples = new WeakMap<TerrainHeightfieldV2, Int32Array>()

// Admission is restricted to an editor projection from a validated immutable
// store snapshot. A caller freezing a draft cannot bypass schema validation.
const editorSamples = new WeakMap<TerrainHeightfieldV2, WeakRef<Int32Array> | null>()
export function registerEditorHeightfield(hf: TerrainHeightfieldV2) {
  if (!editorSamples.has(hf)) editorSamples.set(hf, null)
}

export function heightfieldDraft(grid: TerrainHeightfieldV2, samples: Int32Array): TerrainHeightfieldV2 {
  const { cols, rows, originMm, cellSizeMm } = grid
  // Validate the dimensions with a constant-sized run. The encoder validates each elevation.
  const draft = terrainHeightfieldSchema.parse({ cols, rows, cellSizeMm, originMm, rleMm: [samples.length, 0] })
  draft.rleMm = encodeHeightfieldRle(samples)
  Object.freeze(draft.originMm)
  Object.freeze(draft.rleMm)
  Object.freeze(draft)
  previewSamples.set(draft, samples.slice())
  return draft
}

export function decodeHeightfieldRle(hf: TerrainHeightfieldV2): Int32Array {
  const preview = previewSamples.get(hf)
  if (preview) return preview.slice()
  const cache = editorSamples.get(hf)
  const previous = cache?.deref()
  if (previous) return previous.slice()
  const { cols, rows, rleMm } = terrainHeightfieldSchema.parse(hf)
  const samples = new Int32Array(cols * rows)
  let offset = 0
  for (let i = 0; i < rleMm.length; i += 2) {
    const end = offset + rleMm[i]
    if (rleMm[i] === 1) samples[offset] = rleMm[i + 1]
    else samples.fill(rleMm[i + 1], offset, end)
    offset = end
  }
  if (cache !== undefined) {
    editorSamples.set(hf, new WeakRef(samples))
    return samples.slice()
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

export { hasNonZeroHeightfield } from '@sceneweave/core'

// Integer grid coordinates address vertex centres. A single-pixel image has the same neighbour on both sides.
function gridCell(samples: ArrayLike<number> | ((i: number) => number), cols: number, rows: number, gx: number, gy: number) {
  const x = clamp(gx, 0, cols - 1), y = clamp(gy, 0, rows - 1)
  const x0 = Math.min(Math.floor(x), Math.max(0, cols - 2)), y0 = Math.min(Math.floor(y), Math.max(0, rows - 2))
  const x1 = Math.min(x0 + 1, cols - 1), y1 = Math.min(y0 + 1, rows - 1)
  if (typeof samples === 'function') {
    return { a: samples(y0 * cols + x0), b: samples(y0 * cols + x1), c: samples(y1 * cols + x0), d: samples(y1 * cols + x1),
      tx: x - x0, ty: y - y0 }
  }
  return { a: samples[y0 * cols + x0], b: samples[y0 * cols + x1], c: samples[y1 * cols + x0], d: samples[y1 * cols + x1],
    tx: x - x0, ty: y - y0 }
}

function interpolate({ a, b, c, d, tx, ty }: ReturnType<typeof gridCell>): number {
  const top = a + (b - a) * tx, bottom = c + (d - c) * tx
  return top + (bottom - top) * ty
}

// A single cursor query needs four ordered vertices in an already validated floor.
// Avoid unpacking the whole grid on every pointer move. Bulk queries supply a decoded buffer.
function readRuns(runs: readonly number[]) {
  let run = 0, end = 0
  return (index: number) => {
    while (end <= index) {
      if (run + 1 >= runs.length || !(runs[run] > 0)) throw new RangeError('Missing heightfield sample')
      end += runs[run]
      run += 2
    }
    return runs[run - 1]
  }
}

function heightfieldCell(hf: TerrainHeightfieldV2, xMm: number, yMm: number, decoded?: Int32Array) {
  if (decoded && decoded.length !== hf.cols * hf.rows) throw new RangeError('Decoded heightfield size mismatch')
  if (!Number.isFinite(xMm) || !Number.isFinite(yMm)) throw new RangeError('Expected finite sampling coordinates')
  return gridCell(decoded ?? previewSamples.get(hf) ?? readRuns(hf.rleMm), hf.cols, hf.rows, (xMm - hf.originMm.x) / hf.cellSizeMm, (yMm - hf.originMm.y) / hf.cellSizeMm)
}

export function sampleHeightfieldMm(hf: TerrainHeightfieldV2, xMm: number, yMm: number, decoded = decodeHeightfieldRle(hf)): number {
  return interpolate(heightfieldCell(hf, xMm, yMm, decoded))
}

export function sampleHeightfieldNormal(hf: TerrainHeightfieldV2, xMm: number, yMm: number, decoded = decodeHeightfieldRle(hf)) {
  return normalAt(hf, xMm, yMm, heightfieldCell(hf, xMm, yMm, decoded))
}

export function inspectHeightfield(hf: TerrainHeightfieldV2, point: PointMm, decoded?: Int32Array) {
  const cell = heightfieldCell(hf, point.x, point.y, decoded)
  const normal = normalAt(hf, point.x, point.y, cell)
  return { heightMm: Math.round(interpolate(cell)) + 0, slope: Math.acos(normal.y) * 180 / Math.PI }
}

function normalAt(hf: TerrainHeightfieldV2, xMm: number, yMm: number, { a, b, c, d, tx, ty }: ReturnType<typeof gridCell>) {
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
  validateBrushProfile(stroke)
  const samples = decodeHeightfieldRle(hf)
  return paintTerrainDab(hf, samples, stroke) ? { ...hf, rleMm: encodeHeightfieldRle(samples) } : hf
}

export type TerrainWindow = { left: number; top: number; right: number; bottom: number }

/** Only the gesture's private buffer is mutable. Read neighbours before writing any changes. */
export function paintTerrainDab(hf: TerrainHeightfieldV2, samples: Int32Array, stroke: TerrainBrushStroke, scratch?: Int32Array,
  bounds?: TerrainWindow): boolean {
  const { mode, centerMm, radiusMm, strengthMm, minElevationMm = -12000, maxElevationMm = 24000 } = stroke
  elevationRange(minElevationMm, maxElevationMm)
  if (![centerMm.x, centerMm.y, radiusMm, strengthMm].every(Number.isFinite) || radiusMm < 0 || strengthMm < 0 ||
      !['raise', 'lower', 'smooth', 'flatten', 'erode'].includes(mode) ||
      (stroke.targetElevationMm !== undefined && !Number.isFinite(stroke.targetElevationMm))) throw new RangeError('Invalid terrain brush stroke')
  if (!radiusMm || !strengthMm) return false
  const { cols, rows, cellSizeMm, originMm } = hf
  const target = stroke.targetElevationMm ?? sampleHeightfieldMm(hf, centerMm.x, centerMm.y, samples)
  const cx = centerMm.x - originMm.x, cy = centerMm.y - originMm.y
  const reach = bounds ? Math.max(radiusMm, cellSizeMm) : radiusMm
  const subcell = bounds ? clamp(2 - radiusMm / cellSizeMm, 0, 1) : 0
  const lastX = Math.min(bounds?.right ?? cols - 1, Math.floor((cx + reach) / cellSizeMm))
  const lastY = Math.min(bounds?.bottom ?? rows - 1, Math.floor((cy + reach) / cellSizeMm))
  const firstX = Math.max(bounds?.left ?? 0, Math.ceil((cx - reach) / cellSizeMm))
  const firstY = Math.max(bounds?.top ?? 0, Math.ceil((cy - reach) / cellSizeMm))
  if (firstX > lastX || firstY > lastY) return false
  const weightAt = (x: number, y: number) => {
    const dx = Math.abs(x * cellSizeMm - cx), dy = Math.abs(y * cellSizeMm - cy)
    const distance = stroke.shape === 'square' ? Math.max(dx, dy) : stroke.shape === 'diamond' ? dx + dy : Math.hypot(dx, dy)
    let weight = brushWeight(distance / radiusMm, stroke)
    if (!subcell) return weight
    // Erosion transfers material between two vertices. A tap exactly on a peak
    // still needs an incident edge, even when the selected radius is subcell.
    if (mode === 'erode' && dx + dy <= cellSizeMm) weight = Math.max(weight, 0.25 * subcell)
    // Below the grid resolution a tap between vertices could miss every sample.
    // Distribute a minimum dab to the four supporting vertices and no farther.
    if (dx >= cellSizeMm || dy >= cellSizeMm) return weight
    const coverage = (1 - dx / cellSizeMm) * (1 - dy / cellSizeMm)
    return Math.max(weight, coverage * subcell)
  }
  let changed = false
  let source = samples
  if (mode === 'smooth' || mode === 'erode') {
    // Copy only the dab and its immediate neighbours, reusing one buffer across a drag.
    source = scratch ?? new Int32Array(samples.length)
    const left = Math.max(0, firstX - 1), right = Math.min(cols, lastX + 2)
    const bottom = Math.min(rows - 1, lastY + 1)
    for (let row = Math.max(0, firstY - 1); row <= bottom; row++) {
      const start = row * cols + left
      source.set(samples.subarray(start, row * cols + right), start)
    }
  }
  const reposeMm = cellSizeMm / Math.sqrt(3)
  function transport(i: number, j: number, weight: number) {
    const diff = source[i] - source[j]
    const excess = Math.abs(diff) - reposeMm
    if (excess <= 0 || !weight) return
    const high = diff > 0 ? i : j, low = diff > 0 ? j : i
    // Four possible neighbours. Moving at most 1/8 of the excess on each edge keeps
    // the result stable even on an alternating grid of peaks and pits.
    const amount = Math.min(Math.floor(strengthMm / 4), Math.round(Math.min(strengthMm / 4, excess / 8) * weight),
      samples[high] - minElevationMm, maxElevationMm - samples[low])
    if (amount <= 0) return
    samples[high] -= amount
    samples[low] += amount
    changed = true
  }
  for (let y = firstY; y <= lastY; y++) {
    for (let x = firstX; x <= lastX; x++) {
      const weight = weightAt(x, y)
      if (!weight) continue
      const i = y * cols + x, current = source[i]
      if (mode === 'erode') {
        // Thermal erosion. Transfer soil along each edge once, above a 30° angle of repose.
        if (x < lastX) transport(i, i + 1, Math.min(weight, weightAt(x + 1, y)))
        if (y < lastY) transport(i, i + cols, Math.min(weight, weightAt(x, y + 1)))
        continue
      }
      let delta: number
      switch (mode) {
        case 'raise': delta = strengthMm; break
        case 'lower': delta = -strengthMm; break
        case 'smooth': delta = clamp(neighborhoodMean(source, cols, rows, x, y) - current, -strengthMm, strengthMm); break
        case 'flatten': delta = clamp(target - current, -strengthMm, strengthMm); break
      }
      const value = clamp(Math.round(current + weight * delta), minElevationMm, maxElevationMm)
      if (value !== current) {
        changed = true
        samples[i] = value
      }
    }
  }
  return changed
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
