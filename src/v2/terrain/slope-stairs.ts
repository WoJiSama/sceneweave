import {
  hasNonZeroHeightfield, measureFluidCenterlineMm,
  type Id, type PointMm, type TerrainHeightfieldV2, type WorldViewV2,
} from '@sceneweave/core'
import { decodeHeightfieldRle } from './heightfield.js'

export interface SlopeStairStepMm {
  startDistanceMm: number
  endDistanceMm: number
  topElevationMm: number
  riseMm: number
}

export interface SlopeStairFlightMm {
  pathId: Id
  direction: 1 | -1
  startDistanceMm: number
  endDistanceMm: number
  steps: SlopeStairStepMm[]
  maxRiseMm: number
}

export interface SlopeStairOptions {
  /** Minimum absolute grade |dz/ds| to initiate a stair flight. Default 0.18. */
  slopeThreshold?: number
  /** Sample spacing along path in mm. Default 50. */
  sampleStepMm?: number
  /** Target tread depth in mm. Default 300. */
  idealTreadMm?: number
  /** Target riser height in mm. Default 150. */
  idealRiserMm?: number
  /** Soft max riser in mm before heavy penalty. Default 185. */
  maxRiserMm?: number
  /** Maximum path width in mm eligible for stairs. Default 4500. */
  maxPathWidthMm?: number
}

const DEFAULT_SLOPE_THRESHOLD = 0.18
const DEFAULT_SAMPLE_STEP_MM = 50
const DEFAULT_IDEAL_TREAD_MM = 300
const DEFAULT_IDEAL_RISER_MM = 150
const DEFAULT_MAX_RISER_MM = 185
const DEFAULT_MAX_PATH_WIDTH_MM = 4500

const MIN_TREAD_MM = 140
const MAX_TREAD_MM = 580
const MIN_FLIGHT_RUN_MM = 400
const MIN_FLIGHT_RISE_MM = 150
const EPS = 1e-12

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Evaluates the upper envelope of bilinear and both triangle diagonals at grid coordinate (gx, gy).
 * Guarantees stair treads stay above terrain ridges regardless of mesh diagonal triangulation.
 */
function sampleCellUpperEnvelopeMm(
  samplesMm: Int32Array,
  cols: number,
  rows: number,
  gx: number,
  gy: number,
): number {
  const x = clamp(gx, 0, cols - 1)
  const y = clamp(gy, 0, rows - 1)
  const x0 = Math.min(Math.floor(x), Math.max(0, cols - 2))
  const y0 = Math.min(Math.floor(y), Math.max(0, rows - 2))
  const x1 = Math.min(x0 + 1, cols - 1)
  const y1 = Math.min(y0 + 1, rows - 1)

  const a = samplesMm[y0 * cols + x0]
  const b = samplesMm[y0 * cols + x1]
  const c = samplesMm[y1 * cols + x0]
  const d = samplesMm[y1 * cols + x1]

  const tx = x - x0
  const ty = y - y0

  // Bilinear interpolation
  const top = a + (b - a) * tx
  const bottom = c + (d - c) * tx
  const bilinear = top + (bottom - top) * ty

  // Triangle split along diagonal (0,0)-(1,1): tx = ty
  const diagA = tx >= ty
    ? a + (b - a) * tx + (d - b) * ty
    : a + (d - c) * tx + (c - a) * ty

  // Triangle split along diagonal (1,0)-(0,1): tx + ty = 1
  const diagB = tx + ty <= 1
    ? a + (b - a) * tx + (c - a) * ty
    : d + (c - d) * (1 - tx) + (b - d) * (1 - ty)

  return Math.max(bilinear, diagA, diagB)
}

/**
 * Evaluates the exact terrain triangle surface across a path's cross-section endpoints, center,
 * and all grid line and diagonal crossings so curved stairs on hillsides are never pierced by ridges.
 */
export function samplePathCrossSectionSupportMm(
  grid: TerrainHeightfieldV2,
  samplesMm: Int32Array,
  floorElevationMm: number,
  centerMm: PointMm,
  across: { x: number; y: number },
  widthMm: number,
): number {
  const { cols, rows, originMm, cellSizeMm } = grid
  const len = Math.hypot(across.x, across.y)
  const half = Math.max(0, widthMm) / 2
  const ux = len > EPS ? across.x / len : 0
  const uy = len > EPS ? across.y / len : 0

  const g0x = (centerMm.x - ux * half - originMm.x) / cellSizeMm
  const g0y = (centerMm.y - uy * half - originMm.y) / cellSizeMm
  const g1x = (centerMm.x + ux * half - originMm.x) / cellSizeMm
  const g1y = (centerMm.y + uy * half - originMm.y) / cellSizeMm

  let maxHeightMm = -Infinity

  const evalAt = (t: number) => {
    const gx = g0x + (g1x - g0x) * t
    const gy = g0y + (g1y - g0y) * t
    const h = sampleCellUpperEnvelopeMm(samplesMm, cols, rows, gx, gy)
    if (h > maxHeightMm) maxHeightMm = h
  }

  evalAt(0)
  evalAt(0.5)
  evalAt(1)

  if (half > 0 && len > EPS) {
    const dgx = g1x - g0x
    const dgy = g1y - g0y

    const scanFamily = (u0: number, u1: number, minK: number, maxK: number) => {
      const du = u1 - u0
      if (Math.abs(du) <= EPS) return
      const lo = Math.max(minK, Math.ceil(Math.min(u0, u1)))
      const hi = Math.min(maxK, Math.floor(Math.max(u0, u1)))
      for (let k = lo; k <= hi; k++) {
        const t = (k - u0) / du
        if (t > 0 && t < 1) evalAt(t)
      }
    }

    const maxCol = cols - 1
    const maxRow = rows - 1
    // Vertical grid lines: gx = k
    scanFamily(g0x, g1x, 0, maxCol)
    // Horizontal grid lines: gy = k
    scanFamily(g0y, g1y, 0, maxRow)
    // Diagonal family (0,0)-(1,1): gx - gy = k
    scanFamily(g0x - g0y, g1x - g1y, -maxRow, maxCol)
    // Diagonal family (1,0)-(0,1): gx + gy = k
    scanFamily(g0x + g0y, g1x + g1y, 0, maxCol + maxRow)
  }

  return floorElevationMm + maxHeightMm
}

/**
 * Solves a monotonic stair flight using dynamic programming over tread run bounds [140, 580] mm,
 * minimizing quadratic deviation from ideal tread/riser plus heavy penalties for steep risers.
 * Operates in the climb frame so reversing a polyline produces identical step geometry.
 */
export function solveDpStairFlightMm(
  profileMm: ArrayLike<number>,
  fromIdx: number,
  toIdx: number,
  dsMm: number,
  direction: 1 | -1,
  options?: SlopeStairOptions,
): SlopeStairStepMm[] {
  const len = profileMm.length
  if (len < 2 || !Number.isFinite(dsMm) || dsMm <= 0) return []

  const lo = clamp(Math.min(Math.round(fromIdx), Math.round(toIdx)), 0, len - 1)
  const hi = clamp(Math.max(Math.round(fromIdx), Math.round(toIdx)), 0, len - 1)
  const n = hi - lo
  if (n <= 0) return []

  const idealTreadMm = Math.max(MIN_TREAD_MM, options?.idealTreadMm ?? DEFAULT_IDEAL_TREAD_MM)
  const idealRiserMm = Math.max(50, options?.idealRiserMm ?? DEFAULT_IDEAL_RISER_MM)
  const maxRiserMm = Math.max(idealRiserMm, options?.maxRiserMm ?? DEFAULT_MAX_RISER_MM)

  const minDk = Math.max(1, Math.ceil(MIN_TREAD_MM / dsMm))
  const maxDk = Math.max(minDk, Math.floor(MAX_TREAD_MM / dsMm))

  // Build monotonic envelope in the climb direction (k = 0 bottom -> k = n top),
  // then clamp backward by max feasible riser slope so sharp corner jumps lift preceding treads
  // smoothly instead of forcing an oversized riser while keeping every step above the terrain.
  const mono = new Float64Array(n + 1)
  for (let k = 0; k <= n; k++) {
    const raw = profileMm[direction === 1 ? lo + k : hi - k]
    mono[k] = k === 0 ? raw : Math.max(mono[k - 1], raw)
  }
  const maxAllowedSlope = (maxRiserMm - 2) / (minDk * dsMm)
  for (let k = n - 1; k >= 0; k--) {
    const lifted = mono[k + 1] - maxAllowedSlope * dsMm
    if (lifted > mono[k]) mono[k] = lifted
  }

  const stepCost = (prev: number, cur: number): number => {
    const treadMm = (cur - prev) * dsMm
    const riseMm = Math.ceil(mono[cur]) - Math.ceil(mono[prev])
    const treadErr = (treadMm - idealTreadMm) / idealTreadMm
    const riserErr = (riseMm - idealRiserMm) / idealRiserMm
    let cost = treadErr * treadErr + 1.5 * riserErr * riserErr + 0.15
    if (riseMm > maxRiserMm) {
      const over = (riseMm - maxRiserMm) / 20
      cost += 8 * over * over
    }
    if (riseMm < 45) {
      const under = (45 - riseMm) / 45
      cost += 4 * under * under
    }
    return cost
  }

  const dp = new Float64Array(n + 1)
  dp.fill(Infinity)
  const parent = new Int32Array(n + 1)
  parent.fill(-1)
  dp[0] = 0

  for (let cur = 1; cur <= n; cur++) {
    const pStart = Math.max(0, cur - maxDk)
    const pEnd = cur - minDk
    if (pEnd >= pStart) {
      for (let prev = pStart; prev <= pEnd; prev++) {
        if (!Number.isFinite(dp[prev])) continue
        const candidate = dp[prev] + stepCost(prev, cur)
        if (candidate < dp[cur] - 1e-12) {
          dp[cur] = candidate
          parent[cur] = prev
        }
      }
    }
    // Safe fallback for very short flights or sparse sample spacing where minDk is unreachable
    if (!Number.isFinite(dp[cur]) && cur >= 1) {
      const fallbackStart = cur <= maxDk ? 0 : Math.max(0, cur - maxDk)
      for (let prev = fallbackStart; prev < cur; prev++) {
        if (!Number.isFinite(dp[prev])) continue
        const candidate = dp[prev] + stepCost(prev, cur) + 25
        if (candidate < dp[cur] - 1e-12) {
          dp[cur] = candidate
          parent[cur] = prev
        }
      }
    }
  }

  // Reconstruct step intervals in climb order (bottom -> top)
  const intervals: Array<{ a: number; b: number }> = []
  let node = n
  while (node > 0) {
    const prev = parent[node]
    if (prev < 0) break
    intervals.push({ a: prev, b: node })
    node = prev
  }
  intervals.reverse()

  const baseTop = Math.ceil(mono[0])
  let prevTop = baseTop
  const steps: SlopeStairStepMm[] = []
  for (const { a, b } of intervals) {
    const topElevationMm = Math.ceil(mono[b])
    const riseMm = Math.max(0, topElevationMm - prevTop)
    prevTop = topElevationMm
    const startDistanceMm = direction === 1 ? (lo + a) * dsMm : (hi - b) * dsMm
    const endDistanceMm = direction === 1 ? (lo + b) * dsMm : (hi - a) * dsMm
    steps.push({ startDistanceMm, endDistanceMm, topElevationMm, riseMm })
  }

  return steps
}

/**
 * Detects sloped road segments on a sculpted heightfield and solves curved DP stair flights.
 * Returns deterministic flights regardless of polyline vertex order reversal.
 */
export function solvePathSlopeStairsMm(view: WorldViewV2, options?: SlopeStairOptions): SlopeStairFlightMm[] {
  const hf = view.floor.heightfield
  if (!hf || !hasNonZeroHeightfield(hf)) return []

  const slopeThreshold = options?.slopeThreshold ?? DEFAULT_SLOPE_THRESHOLD
  const sampleStepMm = Math.max(10, options?.sampleStepMm ?? DEFAULT_SAMPLE_STEP_MM)
  const maxPathWidthMm = options?.maxPathWidthMm ?? DEFAULT_MAX_PATH_WIDTH_MM

  const decoded = decodeHeightfieldRle(hf)
  const floorElevationMm = view.floor.elevationMm
  const flights: SlopeStairFlightMm[] = []

  const paths = view.paths
    .filter(p => p.floorId === view.floor.id && p.kind === 'road' && p.widthMm > 0 && p.widthMm <= maxPathWidthMm && p.centerlineMm.length >= 2)
    .toSorted((a, b) => a.id.localeCompare(b.id))

  for (const path of paths) {
    const segments = measureFluidCenterlineMm(path.centerlineMm)
    const last = segments.at(-1)
    if (!last) continue
    const totalLengthMm = last.distanceMm + last.lengthMm
    if (totalLengthMm < MIN_FLIGHT_RUN_MM) continue

    const sampleCount = Math.max(2, Math.round(totalLengthMm / sampleStepMm))
    const ds = totalLengthMm / sampleCount
    const profile = new Float64Array(sampleCount + 1)

    let segIdx = 0
    for (let i = 0; i <= sampleCount; i++) {
      const s = i === sampleCount ? totalLengthMm : i * ds
      while (segIdx < segments.length - 1 && s > segments[segIdx].distanceMm + segments[segIdx].lengthMm + 1e-9) {
        segIdx++
      }
      const seg = segments[segIdx]
      const local = clamp(s - seg.distanceMm, 0, seg.lengthMm)
      const centerMm: PointMm = {
        x: seg.startMm.x + seg.flow.x * local,
        y: seg.startMm.y + seg.flow.y * local,
      }
      const across = { x: -seg.flow.y, y: seg.flow.x }
      let support = samplePathCrossSectionSupportMm(hf, decoded, floorElevationMm, centerMm, across, path.widthMm)

      // At exact internal corners, also check the next segment normal for reversal symmetry
      if (segIdx < segments.length - 1 && Math.abs(local - seg.lengthMm) <= 1e-6) {
        const nextSeg = segments[segIdx + 1]
        const nextAcross = { x: -nextSeg.flow.y, y: nextSeg.flow.x }
        const nextSupport = samplePathCrossSectionSupportMm(hf, decoded, floorElevationMm, centerMm, nextAcross, path.widthMm)
        if (nextSupport > support) support = nextSupport
      } else if (segIdx > 0 && local <= 1e-6) {
        const prevSeg = segments[segIdx - 1]
        const prevAcross = { x: -prevSeg.flow.y, y: prevSeg.flow.x }
        const prevSupport = samplePathCrossSectionSupportMm(hf, decoded, floorElevationMm, centerMm, prevAcross, path.widthMm)
        if (prevSupport > support) support = prevSupport
      }

      profile[i] = support
    }

    // Symmetric finite-difference slope window so forward and reversed paths classify identically
    const halfWin = Math.max(0, Math.floor(Math.max(1, Math.round(150 / ds)) / 2))
    const dirs = new Int8Array(sampleCount)
    for (let i = 0; i < sampleCount; i++) {
      const wLeft = Math.max(0, i - halfWin)
      const wRight = Math.min(sampleCount, i + 1 + halfWin)
      const grade = (profile[wRight] - profile[wLeft]) / ((wRight - wLeft) * ds)
      dirs[i] = grade >= slopeThreshold ? 1 : grade <= -slopeThreshold ? -1 : 0
    }

    let i = 0
    while (i < sampleCount) {
      const dir = dirs[i] as -1 | 0 | 1
      if (dir === 0) {
        i++
        continue
      }
      let j = i + 1
      while (j < sampleCount && dirs[j] === dir) j++

      let runStart = i
      let runEnd = j

      // Trim zero-climb flat tails symmetrically so flights start/end strictly on the slope
      if (dir === 1) {
        while (runStart < runEnd && profile[runStart + 1] <= profile[runStart] + 1e-9) runStart++
        while (runEnd > runStart && profile[runEnd] <= profile[runEnd - 1] + 1e-9) runEnd--
      } else {
        while (runStart < runEnd && profile[runStart + 1] >= profile[runStart] - 1e-9) runStart++
        while (runEnd > runStart && profile[runEnd] >= profile[runEnd - 1] - 1e-9) runEnd--
      }

      const runMm = (runEnd - runStart) * ds
      const riseTotalMm = Math.abs(profile[runEnd] - profile[runStart])
      if (runMm >= MIN_FLIGHT_RUN_MM && riseTotalMm >= MIN_FLIGHT_RISE_MM) {
        const steps = solveDpStairFlightMm(profile, runStart, runEnd, ds, dir, options)
        if (steps.length > 0) {
          let maxRiseMm = 0
          for (const step of steps) {
            if (step.riseMm > maxRiseMm) maxRiseMm = step.riseMm
          }
          flights.push({
            pathId: path.id,
            direction: dir,
            startDistanceMm: runStart * ds,
            endDistanceMm: runEnd * ds,
            steps,
            maxRiseMm,
          })
        }
      }

      i = j
    }
  }

  return flights
}
