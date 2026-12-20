import type { BoundsMm, PointMm, TerrainHeightfieldV2, TerrainLandformStampV2 } from '@sceneweave/core'
import { brushWeight, decodeHeightfieldRle, encodeHeightfieldRle, heightfieldDraft, paintTerrainDab, sampleHeightfieldMm, validateBrushProfile,
  type BrushProfile, type TerrainBrushMode } from './heightfield.js'
import { reliefGrid } from './natural-relief.js'
import { terrainContribution } from './landform-delta.js'

export type Landform = 'ridge' | 'canyon' | 'cliff' | 'plateau' | 'basin' | 'riverbed'
export interface TerrainSculptConfig extends BrushProfile {
  mode: TerrainBrushMode | Landform | 'slope'
  radiusMm: number
  strengthMm: number
  targetElevationMm?: number
  /** Keep an implicit plateau brush's soft centre when replaying its saved absolute elevation. */
  softPlateau?: boolean
}

export type TerrainAnalysis = 'contours' | 'elevation' | 'slope' | 'off'
export type SculptSurface = { boundsMm: BoundsMm; heightfield?: TerrainHeightfieldV2 }
/** A live stroke can move without producing a new field, e.g. on an already level slope. */
export interface TerrainStrokePreview {
  draft: TerrainHeightfieldV2
  pointMm: PointMm
  startMm: PointMm
}

// Keep clipped, subdivided segments on the same side of a hard edge, even when
// floating-point projection nudges an exact millimetre tie by a fraction of a nanometre.
const epsilonMm = 1e-7

export function terrainGrid({ boundsMm, heightfield: old }: SculptSurface): TerrainHeightfieldV2 {
  const grid = reliefGrid(boundsMm, old)
  if (!old) return grid
  if (grid.cols === old.cols && grid.rows === old.rows && grid.cellSizeMm === old.cellSizeMm &&
    grid.originMm.x === old.originMm.x && grid.originMm.y === old.originMm.y) return old
  // After enlarging a map cover the new margins while retaining the old world coordinates.
  const source = decodeHeightfieldRle(old)
  const samples = new Int32Array(grid.cols * grid.rows)
  for (let i = 0; i < samples.length; i++) {
    const x = grid.originMm.x + (i % grid.cols) * grid.cellSizeMm
    const y = grid.originMm.y + Math.floor(i / grid.cols) * grid.cellSizeMm
    samples[i] = Math.round(sampleHeightfieldMm(old, x, y, source))
  }
  return { ...grid, rleMm: encodeHeightfieldRle(samples) }
}

function segmentFraction(a: PointMm, dx: number, dy: number, x: number, y: number): number {
  const length2 = dx * dx + dy * dy
  return length2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length2)) : 0
}

// Clip the centre line, including fast drags whose queued events are both off the map.
// A segment outside the map must not snap to its edge or edit a larger, older field.
function clipSegment(a: PointMm, b: PointMm, bounds: BoundsMm) {
  let enter = 0, exit = 1
  const dx = b.x - a.x, dy = b.y - a.y
  function clip(start: number, delta: number, lo: number, hi: number) {
    if (!delta) return start >= lo && start <= hi
    const u = (lo - start) / delta, v = (hi - start) / delta
    enter = Math.max(enter, Math.min(u, v))
    exit = Math.min(exit, Math.max(u, v))
    return enter <= exit
  }
  if (!clip(a.x, dx, bounds.x, bounds.x + bounds.width) || !clip(a.y, dy, bounds.y, bounds.y + bounds.height)) return
  const at = (t: number) => t === 0 ? a : t === 1 ? b : {
    x: Math.max(bounds.x, Math.min(bounds.x + bounds.width, a.x + dx * t)),
    y: Math.max(bounds.y, Math.min(bounds.y + bounds.height, a.y + dy * t)),
  }
  return { enter, exit, from: at(enter), to: at(exit) }
}

// In a diamond the minimum L1 distance occurs when one component changes sign.
// For a square use the same identity after rotating the coordinates by 45 degrees.
function diamondDistance(x: number, y: number, dx: number, dy: number) {
  const t = Math.max(0, Math.min(1, Math.abs(dx) > Math.abs(dy) ? x / dx : dy ? y / dy : 0))
  return Math.abs(x - dx * t) + Math.abs(y - dy * t)
}

// At an unsnapped end, part of the bilinear sample lies past the ramp's flat cap.
// Distribute the height error according to each vertex's contribution. This leaves
// the middle linear and makes a near-vertex click affect mostly that one vertex.
function fitRampEnd(grid: TerrainHeightfieldV2, samples: Int32Array, point: PointMm, height: number, radiusMm: number) {
  const { cols, cellSizeMm: cell, originMm: origin } = grid
  const gx = (point.x - origin.x) / cell, gy = (point.y - origin.y) / cell
  const vertices: { index: number; weight: number }[] = []
  for (let row = Math.floor(gy); row <= Math.ceil(gy); row++) {
    for (let col = Math.floor(gx); col <= Math.ceil(gx); col++) {
      const dx = Math.abs(col - gx), dy = Math.abs(row - gy)
      if (Math.hypot(dx, dy) * cell >= radiusMm) return
      vertices.push({ index: row * cols + col, weight: (1 - dx) * (1 - dy) })
    }
  }
  // Re-distribute any residual when a contributing vertex hits the height limit.
  for (let pass = 0; pass < vertices.length; pass++) {
    const error = height - sampleHeightfieldMm(grid, point.x, point.y, samples)
    if (Math.abs(error) <= 0.5) break
    const stop = error < 0 ? -50000 : 50000
    let total = 0
    for (const { index, weight } of vertices) if (samples[index] !== stop) total += weight ** 2
    if (!total) break
    for (const { index, weight } of vertices) {
      if (samples[index] !== stop) samples[index] = terrainElevation(samples[index] + error * weight / total)
    }
  }
}

/** Only correct ends whose interpolation cells do not share any supporting vertices. */
export function fitGradeEnds(grid: TerrainHeightfieldV2, samples: Int32Array, radiusMm: number,
  a: PointMm, b: PointMm, fromHeight: number, endHeight: number) {
  if (Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)) < 2 * grid.cellSizeMm) return
  fitRampEnd(grid, samples, a, fromHeight, radiusMm)
  fitRampEnd(grid, samples, b, endHeight, radiusMm)
}

export function terrainElevation(value: number) {
  return Math.min(50000, Math.max(-50000, Math.round(value)))
}

export function isLandform(mode: TerrainSculptConfig['mode']): mode is Landform {
  return mode === 'ridge' || mode === 'canyon' || mode === 'cliff' || mode === 'plateau' || mode === 'basin' || mode === 'riverbed'
}

/** A stroke owns one decoded working copy. A moving slope always starts from the original surface. */
export function beginTerrainStroke(surface: SculptSurface, startMm: PointMm, config: TerrainSculptConfig) {
  const { mode, strengthMm, radiusMm, targetElevationMm, shape } = config
  validateBrushProfile(config)
  if (![strengthMm, radiusMm, startMm.x, startMm.y].every(Number.isSafeInteger) || radiusMm < 0 || strengthMm < 0 ||
    (targetElevationMm !== undefined && (!Number.isSafeInteger(targetElevationMm) || Math.abs(targetElevationMm) > 50000))) {
    throw new RangeError('无效的地形笔刷参数。')
  }
  const grid = terrainGrid(surface)
  const { cols, rows, cellSizeMm: cell, originMm: origin } = grid
  const bounds = !surface.boundsMm.width || !surface.boundsMm.height
    ? { ...origin, width: (cols - 1) * cell, height: (rows - 1) * cell } : surface.boundsMm
  // A partial cell at the map edge is still interpolated from both its vertices.
  const editable = {
    left: Math.floor((bounds.x - origin.x) / cell), top: Math.floor((bounds.y - origin.y) / cell),
    right: Math.ceil((bounds.x + bounds.width - origin.x) / cell), bottom: Math.ceil((bounds.y + bounds.height - origin.y) / cell),
  }
  const source = decodeHeightfieldRle(grid)
  const samples = source.slice()
  // A stroke may start outside the canvas, where an old heightfield can extend
  // past today's map. Anchor its level to the first point actually inside the map.
  let startHeight: number | undefined
  const exact = mode === 'flatten' && targetElevationMm !== undefined
  // Fit the interpolation cell inside the chosen footprint even at its corners.
  const coreMm = Math.min(cell, radiusMm / (exact && shape === 'square' ? 1 : exact && shape === 'diamond' ? 2 : Math.SQRT2))
  const levelCore = exact || mode === 'slope' || (mode === 'plateau' && targetElevationMm !== undefined && !config.softPlateau)
  const weights = isLandform(mode) || exact ? new Float64Array(source.length) : undefined
  const spacing = Math.ceil(Math.max(cell / 4, radiusMm * 0.2))
  let carry = 0
  let last = startMm
  let draft = grid
  let changed = false
  let finished = false

  function profile(from: PointMm, to: PointMm, type: Landform | 'slope' | 'flatten') {
    if (type === 'slope') {
      samples.set(source)
      draft = grid
    }
    const clipped = clipSegment(from, to, bounds)
    if (!clipped) return
    const { from: a, to: b } = clipped
    const dx = b.x - a.x, dy = b.y - a.y
    const crossTolerance = epsilonMm * Math.hypot(dx, dy)
    if ((type === 'slope' || type === 'cliff') && !dx && !dy) return
    startHeight ??= sampleHeightfieldMm(grid, a.x, a.y, source)
    const fromHeight = type === 'slope' ? sampleHeightfieldMm(grid, a.x, a.y, source) : startHeight
    const endHeight = targetElevationMm ?? sampleHeightfieldMm(grid, b.x, b.y, source)
    const reach = Math.max(radiusMm, cell)
    const left = Math.max(editable.left, Math.ceil((Math.min(a.x, b.x) - origin.x - reach) / cell))
    const right = Math.min(editable.right, Math.floor((Math.max(a.x, b.x) - origin.x + reach) / cell))
    const top = Math.max(editable.top, Math.ceil((Math.min(a.y, b.y) - origin.y - reach) / cell))
    const bottom = Math.min(editable.bottom, Math.floor((Math.max(a.y, b.y) - origin.y + reach) / cell))
    for (let row = top; row <= bottom; row++) {
      for (let col = left; col <= right; col++) {
        const x = origin.x + col * cell, y = origin.y + row * cell
        const t = segmentFraction(a, dx, dy, x, y)
        const px = x - a.x, py = y - a.y
        // Canvas y increases downwards. Raising the left bank gives the stroke a reversible facing.
        if (type === 'cliff' && dx * py - dy * px > crossTolerance) continue
        const square = levelCore ? diamondDistance(px + py, px - py, dx + dy, dx - dy) / 2 : 0
        const distance = type === 'flatten' && shape === 'square' ? square
          : type === 'flatten' && shape === 'diamond' ? diamondDistance(px, py, dx, dy)
          : Math.hypot(px - dx * t, py - dy * t)
        // Level the supporting vertices of each crossed cell. The inner square is a
        // subset of the footprint, so splitting a segment cannot change the result.
        const inCore = levelCore && (square < coreMm - epsilonMm || distance < Math.min(cell, radiusMm) - epsilonMm)
        let weight = inCore ? 1 : distance >= radiusMm - epsilonMm ? 0 : brushWeight(distance / radiusMm, config)
        if (radiusMm < 2 * cell) {
          const coverage = 1 - (type === 'flatten' ? square : distance) / cell
          weight = Math.max(weight, coverage * Math.min(1, 2 - radiusMm / cell))
        }
        const i = row * cols + col
        if (!weight || (weights && weight <= weights[i])) continue
        if (weights) weights[i] = weight
        const h = source[i]
        let target: number
        switch (type) {
          case 'slope': target = fromHeight + t * (endHeight - fromHeight); break
          case 'flatten': target = targetElevationMm ?? startHeight; break
          case 'ridge': target = h + strengthMm; weight = 1 - Math.sqrt(1 - weight); break
          case 'cliff': target = h + strengthMm; break
          case 'canyon': target = h - strengthMm; weight = 1 - (1 - weight) ** 3; break
          case 'plateau': target = targetElevationMm ?? startHeight + strengthMm; break
          case 'basin': target = Math.min(h, targetElevationMm ?? startHeight - strengthMm); break
          case 'riverbed': target = Math.min(h, targetElevationMm ?? startHeight - strengthMm); weight = 1 - (1 - weight) ** 2; break
        }
        // A subdivision can move a half-millimetre tie by a floating-point ulp.
        const value = terrainElevation(h + weight * (target - h) + epsilonMm)
        if (samples[i] !== value) {
          samples[i] = value
          changed = true
        }
      }
    }
    if (type === 'slope' && changed) fitGradeEnds(grid, samples, radiusMm, a, b, fromHeight, endHeight)
  }

  function dab(centerMm: PointMm) {
    if (isLandform(mode) || mode === 'slope') return
    if (centerMm.x < bounds.x || centerMm.x > bounds.x + bounds.width ||
        centerMm.y < bounds.y || centerMm.y > bounds.y + bounds.height) return
    startHeight ??= sampleHeightfieldMm(grid, centerMm.x, centerMm.y, samples)
    // Smooth/erode use the spare source buffer as scratch. Profiles never take this path.
    if (paintTerrainDab(grid, samples, { ...config, mode, centerMm,
      targetElevationMm: startHeight, minElevationMm: -50000, maxElevationMm: 50000 }, source, editable)) changed = true
  }

  function spacedDabs(point: PointMm) {
    // Sample by cumulative path length, independently of event frequency. Do not stamp
    // an extra dab at pointer-up, which would turn tiny hand movements into a second tap.
    const dx = point.x - last.x, dy = point.y - last.y
    const length = Math.hypot(dx, dy), offset = carry
    const count = Math.floor((offset + length + epsilonMm) / spacing)
    carry = Math.max(0, offset + length - count * spacing)
    if (!count) return
    // Skip unbounded captured-pointer travel outside the map. With
    // spacing >= cell/4, even a diagonal through a maximum grid has < 1500 live dabs.
    const clipped = clipSegment(last, point, bounds)
    if (!clipped) return
    const first = Math.max(1, Math.ceil((offset + clipped.enter * length - epsilonMm) / spacing))
    const end = Math.min(count, Math.floor((offset + clipped.exit * length + epsilonMm) / spacing))
    for (let i = first; i <= end; i++) {
      const t = (i * spacing - offset) / length
      dab({ x: Math.round(last.x + dx * t), y: Math.round(last.y + dy * t) })
    }
  }

  function advance(point: PointMm, final = false) {
    if (finished || !radiusMm || !Number.isSafeInteger(point.x) || !Number.isSafeInteger(point.y)) return draft
    finished = final
    if (point.x === last.x && point.y === last.y) return draft
    if (mode === 'slope') profile(startMm, point, mode)
    else if (isLandform(mode) || exact) profile(last, point, mode)
    else spacedDabs(point)
    last = point
    return snapshot()
  }

  function snapshot() {
    if (changed) draft = heightfieldDraft(grid, samples)
    changed = false
    return draft
  }

  if (radiusMm) {
    if (isLandform(mode) || exact) profile(startMm, startMm, mode)
    else dab(startMm)
    snapshot()
  }
  const firstDab = draft
  let landform: TerrainLandformStampV2 | undefined
  return {
    base: grid, startMm, advance, get draft() { return draft },
    /** Click-only round hill/plateau dabs have a centre and radius that can be edited. */
    get landform() {
      if (firstDab === grid || draft !== firstDab || radiusMm < 25 || radiusMm > 100_000
        || shape === 'square' || shape === 'diamond' || (mode !== 'raise' && mode !== 'plateau')) return
      if (landform) return landform
      const geometry = { centerMm: startMm, radiusMm, hardness: config.hardness ?? 0, falloff: config.falloff ?? 'smooth',
        contribution: terrainContribution(grid, firstDab) }
      if (mode === 'raise') landform = { ...geometry, kind: 'hill', heightMm: Math.min(100_000, strengthMm) }
      else landform = { ...geometry, kind: 'plateau',
        targetElevationMm: terrainElevation(targetElevationMm ?? (startHeight ?? 0) + strengthMm),
        ...(targetElevationMm === undefined || config.softPlateau ? { softCore: true } : {}) }
      return landform
    },
  }
}

export type TerrainStroke = ReturnType<typeof beginTerrainStroke>
