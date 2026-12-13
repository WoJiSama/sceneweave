import polygonClipping, { type Polygon } from 'polygon-clipping'
import type { PointMm } from './world.js'

export const MIN_POLYGON_AREA_MM2 = 10_000

function assertFinitePoint(point: PointMm): void {
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) throw new RangeError('Expected finite millimetre coordinates')
}

export function roundPointMm(point: PointMm): PointMm {
  assertFinitePoint(point)
  const x = Math.round(point.x) + 0
  const y = Math.round(point.y) + 0
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) throw new RangeError('Rounded millimetre coordinates exceed the safe integer range')
  return { x, y }
}

export function translatePointMm(point: PointMm, offset: PointMm): PointMm {
  return roundPointMm({ x: point.x + offset.x, y: point.y + offset.y })
}

function samePoint(a: PointMm, b: PointMm): boolean {
  return a.x === b.x && a.y === b.y
}

export function cleanPointsMm(points: readonly PointMm[], closed: boolean): PointMm[] {
  const result: PointMm[] = []
  for (const point of points) {
    const rounded = roundPointMm(point)
    if (!result.length || !samePoint(rounded, result[result.length - 1])) result.push(rounded)
  }
  if (closed && result.length > 1 && samePoint(result[0], result[result.length - 1])) result.pop()
  return result
}

// Integer determinants keep small features exact even near the limits of world coordinates.
function turn(a: PointMm, b: PointMm, c: PointMm): bigint {
  return (BigInt(b.x) - BigInt(a.x)) * (BigInt(c.y) - BigInt(a.y))
    - (BigInt(b.y) - BigInt(a.y)) * (BigInt(c.x) - BigInt(a.x))
}

function unsignedDoubleArea(ring: readonly PointMm[]): bigint {
  let area = 0n
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length]
    area += BigInt(a.x) * BigInt(b.y) - BigInt(a.y) * BigInt(b.x)
  }
  return area < 0n ? -area : area
}

export function polygonAreaMm2(polygon: readonly PointMm[]): number {
  return Number(unsignedDoubleArea(cleanPointsMm(polygon, true))) / 2
}

function segmentsMeet(a: PointMm, b: PointMm, c: PointMm, d: PointMm): boolean {
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x)
    || Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) return false
  return turn(a, b, c) * turn(a, b, d) <= 0n && turn(c, d, a) * turn(c, d, b) <= 0n
}

export function isSimplePolylineMm(points: readonly PointMm[]): boolean {
  if (points.length < 2) return false
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    if (samePoint(a, b)) return false
    const prev = points[i - 2]
    if (prev && turn(prev, a, b) === 0n && ((a.x - prev.x) * (b.x - a.x) + (a.y - prev.y) * (b.y - a.y)) < 0) return false
    for (let j = i + 1; j < points.length - 1; j++) if (segmentsMeet(a, b, points[j], points[j + 1])) return false
  }
  return true
}

/** Accepts an already cleaned open ring. Collinear subdivisions of an edge are valid. */
export function isSimpleRingMm(ring: readonly PointMm[], minAreaMm2: number): boolean {
  if (ring.length < 3) return false
  const twiceArea = unsignedDoubleArea(ring)
  if (twiceArea === 0n || !(twiceArea >= 2 * minAreaMm2)) return false
  for (let i = 0; i < ring.length; i++) {
    const prev = ring[(i + ring.length - 1) % ring.length], a = ring[i], b = ring[(i + 1) % ring.length]
    if (samePoint(a, b)) return false
    if (turn(prev, a, b) === 0n && (a.x < Math.min(prev.x, b.x) || a.x > Math.max(prev.x, b.x)
      || a.y < Math.min(prev.y, b.y) || a.y > Math.max(prev.y, b.y))) return false
    for (let j = i + 2; j < ring.length; j++) {
      if (i === 0 && j === ring.length - 1) continue
      if (segmentsMeet(a, b, ring[j], ring[(j + 1) % ring.length])) return false
    }
  }
  return true
}

export function isSimplePolygonMm(polygon: readonly PointMm[]): boolean {
  try {
    return isSimpleRingMm(cleanPointsMm(polygon, true), MIN_POLYGON_AREA_MM2)
  } catch (error) {
    if (error instanceof RangeError) return false
    throw error
  }
}

function distance(a: PointMm, b: PointMm): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

export function polylineLengthMm(points: readonly PointMm[]): number {
  const line = cleanPointsMm(points, false)
  let length = 0
  for (let i = 1; i < line.length; i++) length += distance(line[i - 1], line[i])
  return length
}

export function constrainAnglePointMm(anchor: PointMm, raw: PointMm, stepDeg = 45): PointMm {
  assertFinitePoint(anchor)
  assertFinitePoint(raw)
  if (!(stepDeg > 0 && Number.isFinite(stepDeg))) throw new RangeError('Expected a positive, finite angle step')
  const dx = raw.x - anchor.x, dy = raw.y - anchor.y
  const bearing = Math.atan2(dy, dx) * 180 / Math.PI
  const snapped = Math.round(bearing / stepDeg) * stepDeg
  const radians = snapped * Math.PI / 180
  let ux = Math.cos(radians), uy = Math.sin(radians)
  const octilinear = snapped % 45 === 0
  if (octilinear) {
    ux = Math.round(ux)
    uy = Math.round(uy)
  }
  const projection = (dx * ux + dy * uy) / (ux * ux + uy * uy)
  // Round the diagonal distance once so opposite signs land on the same millimetre step.
  const steps = octilinear && ux && uy && Number.isSafeInteger(anchor.x) && Number.isSafeInteger(anchor.y)
    ? Math.round(projection) : projection
  return roundPointMm({
    x: uy === 0 ? raw.x : anchor.x + steps * ux,
    y: ux === 0 ? raw.y : anchor.y + steps * uy,
  })
}

function segmentDistanceSquared(point: PointMm, a: PointMm, b: PointMm): number {
  const dx = b.x - a.x, dy = b.y - a.y
  const px = point.x - a.x, py = point.y - a.y
  const along = px * dx + py * dy, lengthSquared = dx * dx + dy * dy
  if (along <= 0) return px * px + py * py
  if (along >= lengthSquared) return (point.x - b.x) ** 2 + (point.y - b.y) ** 2
  const left = dx * py, right = dy * px
  const cross = Number.isSafeInteger(left) && Number.isSafeInteger(right) ? left - right : Number(turn(a, b, point))
  return cross ** 2 / lengthSquared
}

function nonnegative(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`Expected finite, nonnegative ${name}`)
  return value
}

function count(value: number, name: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || value < minimum) throw new RangeError(`Expected integer ${name} >= ${minimum}`)
  return value
}

function simplifyRdp(points: PointMm[], toleranceMm: number): PointMm[] {
  const toleranceSquared = nonnegative(toleranceMm, 'tolerance') ** 2
  if (points.length <= 2) return points
  const keep = new Set([0, points.length - 1])
  const spans = [[0, points.length - 1]]
  while (spans.length) {
    const [first, last] = spans.pop()!
    let farthest = first, largest = toleranceSquared
    for (let i = first + 1; i < last; i++) {
      const squared = segmentDistanceSquared(points[i], points[first], points[last])
      if (squared > largest) {
        farthest = i
        largest = squared
      }
    }
    if (farthest === first) continue
    keep.add(farthest)
    spans.push([first, farthest], [farthest, last])
  }
  return points.filter((_, index) => keep.has(index))
}

export function simplifyPolylineMm(points: readonly PointMm[], toleranceMm = 120): PointMm[] {
  const simplified = simplifyRdp(cleanPointsMm(points, false), toleranceMm)
  if (simplified.length === 2 && samePoint(simplified[0], simplified[1])) simplified.pop()
  return simplified
}

function quarterPoint(a: PointMm, b: PointMm): PointMm {
  return { x: a.x + (b.x - a.x) / 4, y: a.y + (b.y - a.y) / 4 }
}

function smoothChaikin(points: PointMm[], iterations: number, closed: boolean, minAreaMm2 = 0): PointMm[] {
  count(iterations, 'iteration count')
  if (closed && !isSimpleRingMm(points, minAreaMm2)) return []
  if (points.length < 2) return points
  let current = points
  for (let pass = 0; pass < iterations; pass++) {
    const cuts: PointMm[] = closed ? [] : [current[0]]
    const edgeCount = closed ? current.length : current.length - 1
    for (let i = 0; i < edgeCount; i++) {
      const a = current[i], b = current[(i + 1) % current.length]
      cuts.push(quarterPoint(a, b), quarterPoint(b, a))
    }
    if (!closed) cuts.push(current[current.length - 1])
    const next = cleanPointsMm(cuts, closed)
    if (next.length === current.length && next.every((p, i) => samePoint(p, current[i]))) break
    if (closed && !isSimpleRingMm(next, minAreaMm2)) return points
    current = next
  }
  return current
}

export function smoothPolygonChaikinMm(points: readonly PointMm[], iterations = 1): PointMm[] {
  return smoothChaikin(cleanPointsMm(points, true), iterations, true)
}

export function smoothPolylineChaikinMm(points: readonly PointMm[], iterations = 1): PointMm[] {
  return smoothChaikin(cleanPointsMm(points, false), iterations, false)
}

interface FreehandOptions {
  toleranceMm?: number
  smoothIterations?: number
  maxPoints?: number
}

function capPoints(points: PointMm[], limit: number, closed: boolean): PointMm[] {
  if (points.length <= limit) return points
  // A ring has one sample per interval. An open stroke needs both endpoints.
  return Array.from({ length: limit }, (_, i) => points[closed
    ? Math.floor(i * points.length / limit)
    : Math.round(i * (points.length - 1) / (limit - 1))])
}

export function simplifyAndSmoothPolygonMm(raw: readonly PointMm[], opts: FreehandOptions = {}): PointMm[] {
  const limit = count(opts.maxPoints ?? 64, 'point limit')
  const ring = cleanPointsMm(raw, true)
  if (limit < 3 || ring.length < 3) return []
  // RDP splits the closed stroke at its farthest point from the start and simplifies both arcs.
  const simplified = simplifyRdp([...ring, ring[0]], opts.toleranceMm ?? 120).slice(0, -1)
  const smoothed = smoothChaikin(simplified, opts.smoothIterations ?? 1, true, MIN_POLYGON_AREA_MM2)
  if (smoothed.length <= limit) return smoothed
  const capped = capPoints(smoothed, limit, true)
  if (isSimpleRingMm(capped, MIN_POLYGON_AREA_MM2)) return capped
  const fallback = capPoints(simplified, limit, true)
  return isSimpleRingMm(fallback, MIN_POLYGON_AREA_MM2) ? fallback : []
}

export function simplifyAndSmoothPolylineMm(raw: readonly PointMm[], opts: FreehandOptions = {}): PointMm[] {
  const limit = count(opts.maxPoints ?? 64, 'point limit')
  const line = simplifyPolylineMm(raw, opts.toleranceMm ?? 120)
  if (limit < 2 || line.length < 2) return []
  const smoothed = smoothChaikin(line, opts.smoothIterations ?? 1, false)
  if (smoothed.length <= limit) return smoothed
  const capped = cleanPointsMm(capPoints(smoothed, limit, false), false)
  return capped.length >= 2 ? capped : []
}

export const MAX_BRUSH_STROKE_POINTS = 1024
export const MAX_BRUSH_TURNS = 96
export const MIN_BRUSH_WIDTH_MM = 250
export const MAX_BRUSH_WIDTH_MM = 6000
const MAX_BRUSH_BOUNDARY_POINTS = 384
const BRUSH_CIRCLE_POINTS = 20

export type StrokeFootprintMm = { polygonMm: PointMm[] } | { reason: 'hole' | 'complex' | 'invalid' }
export type FluidStrokeFootprintMm = { polygonMm: PointMm[]; centerlineMm: PointMm[] } | Extract<StrokeFootprintMm, { reason: string }>

function brushCircle(widthMm: number): PointMm[] {
  if (!Number.isSafeInteger(widthMm) || widthMm < MIN_BRUSH_WIDTH_MM || widthMm > MAX_BRUSH_WIDTH_MM) throw new RangeError('Invalid brush width')
  const radius = widthMm / 2
  return Array.from({ length: BRUSH_CIRCLE_POINTS }, (_, i) => {
    const angle = i * 2 * Math.PI / BRUSH_CIRCLE_POINTS
    return roundPointMm({ x: Math.cos(angle) * radius, y: Math.sin(angle) * radius })
  })
}

/** The swept footprint is the convex hull of the circles at the ends of a segment. */
function brushCapsule(a: PointMm, b: PointMm, firstCircle: PointMm[], secondCircle: PointMm[]): Polygon {
  const points = [...firstCircle.map(offset => translatePointMm(a, offset)), ...secondCircle.map(offset => translatePointMm(b, offset))]
    .sort((p, q) => p.x - q.x || p.y - q.y)
  function halfHull(vertices: PointMm[]): PointMm[] {
    const hull: PointMm[] = []
    for (const p of vertices) {
      while (hull.length >= 2 && turn(hull[hull.length - 2], hull[hull.length - 1], p) <= 0n) hull.pop()
      hull.push(p)
    }
    hull.pop()
    return hull
  }
  return [[...halfHull(points), ...halfHull(points.reverse())].map(({ x, y }) => [x, y])]
}

/** Sweep a sequence of measured radii without resimplifying the centreline. */
export function bufferStrokeMm(points: readonly PointMm[], widthsMm: readonly number[]): StrokeFootprintMm {
  if (!points.length || points.length !== widthsMm.length) return { reason: 'invalid' }
  try {
    const origin = points[0]
    const line = points.map(point => roundPointMm({ x: point.x - origin.x, y: point.y - origin.y }))
    const circles = widthsMm.map(brushCircle)
    if (line.length === 1) return { polygonMm: circles[0].map(point => translatePointMm(origin, point)) }
    const [first, ...capsules] = line.slice(1).map((end, index) => brushCapsule(line[index], end, circles[index], circles[index + 1]))
    const polygons = polygonClipping.union(first, ...capsules)
    if (polygons.length !== 1) return { reason: 'complex' }
    const [outer, ...holes] = polygons[0]
    if (holes.length) return { reason: 'hole' }
    const polygonMm = cleanPointsMm(outer.map(([x, y]) => ({ x: origin.x + x, y: origin.y + y })), true)
    if (polygonMm.length > MAX_BRUSH_BOUNDARY_POINTS) return { reason: 'complex' }
    return isSimpleRingMm(polygonMm, MIN_POLYGON_AREA_MM2) ? { polygonMm } : { reason: 'invalid' }
  } catch {
    return { reason: 'invalid' }
  }
}

/** Buffer one stroke and keep the same simplification for river flow and future width edits. */
export function strokeFluidFootprintMm(raw: readonly PointMm[], widthMm: number): FluidStrokeFootprintMm {
  if (!Number.isSafeInteger(widthMm) || widthMm < MIN_BRUSH_WIDTH_MM || widthMm > MAX_BRUSH_WIDTH_MM || !raw.length) return { reason: 'invalid' }
  if (raw.length > MAX_BRUSH_STROKE_POINTS) return { reason: 'complex' }
  try {
    const samples = cleanPointsMm(raw, false)
    const origin = samples[0]
    const local = samples.map(point => roundPointMm({ x: point.x - origin.x, y: point.y - origin.y }))
    const tolerance = Math.min(120, widthMm * 0.06)
    const line = local.every(point => distance(point, local[0]) < tolerance) ? [local[0]] : simplifyPolylineMm(local, tolerance)
    if (line.length > MAX_BRUSH_TURNS) return { reason: 'complex' }
    const centerlineMm = line.map(point => translatePointMm(origin, point))
    const footprint = bufferStrokeMm(centerlineMm, centerlineMm.map(() => widthMm))
    return 'polygonMm' in footprint ? { ...footprint, centerlineMm: isSimplePolylineMm(centerlineMm) ? centerlineMm : [] } : footprint
  } catch {
    return { reason: 'invalid' }
  }
}

/** Buffer one stroke into a simple terrain polygon with millimetre vertices. */
export function strokeFootprintMm(raw: readonly PointMm[], widthMm: number): StrokeFootprintMm {
  const result = strokeFluidFootprintMm(raw, widthMm)
  return 'polygonMm' in result ? { polygonMm: result.polygonMm } : result
}

export interface ScatterPlacementMm {
  positionMm: PointMm
  rotationDeg: number
  scale: number
  variantIndex: number
}

interface ScatterOptions {
  radiusMm: number
  spacingMm: number
  seed: number
  variantCount?: number
  maxCount?: number
  existingPointsMm?: readonly PointMm[]
  minClearanceMm?: number
  scaleMin?: number
  scaleMax?: number
  randomRotation?: boolean
}

function mulberry32(seed: number): () => number {
  if (!Number.isFinite(seed)) throw new RangeError('Expected a finite scatter seed')
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let bits = Math.imul(state ^ (state >>> 15), state | 1)
    bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61)
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296
  }
}

/** The cumulative lengths include a leading zero. A tap uses one zero-length segment. */
function segmentEndAt(lengths: number[], offset: number): number {
  let low = 1, high = lengths.length - 1
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (offset < lengths[mid]) high = mid
    else low = mid + 1
  }
  return low
}

function latticeSteps(a: PointMm, b: PointMm): number {
  let dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y)
  while (dy) [dx, dy] = [dy, dx % dy]
  return dx
}

function insideGap(point: PointMm, other: PointMm, gapMm: number): boolean {
  const dx = point.x - other.x, dy = point.y - other.y
  return Math.abs(dx) < gapMm && Math.abs(dy) < gapMm && Math.hypot(dx, dy) < gapMm
}

export function generateScatterPointsMm(stroke: readonly PointMm[], opts: ScatterOptions): ScatterPlacementMm[] {
  const radius = nonnegative(opts.radiusMm, 'brush radius'), spacing = nonnegative(opts.spacingMm, 'brush spacing')
  const clearance = nonnegative(opts.minClearanceMm ?? spacing * 0.75, 'existing-point clearance')
  const limit = count(opts.maxCount ?? 80, 'scatter limit'), variants = count(opts.variantCount ?? 1, 'variant count', 1)
  const minScale = opts.scaleMin ?? Math.min(0.85, Math.floor((opts.scaleMax ?? 1.15) * 100) / 100)
  const maxScale = opts.scaleMax ?? Math.max(1.15, Math.ceil(minScale * 100) / 100)
  // Draw an integer number of hundredths inside both bounds, including decimal endpoints like 1.15.
  let low = Math.round(minScale * 100), high = Math.round(maxScale * 100)
  if (low / 100 < minScale) low++
  if (high / 100 > maxScale) high--
  if (!(minScale > 0) || !Number.isSafeInteger(low) || !Number.isSafeInteger(high) || high < low) {
    throw new RangeError('Expected a positive scatter scale range containing a whole hundredth')
  }

  const random = mulberry32(opts.seed)
  const line = cleanPointsMm(stroke, false)
  if (!line.length || !limit) return []
  if (line.length === 1) line.push(line[0])
  const lengths = [0]
  for (let i = 1; i < line.length; i++) lengths.push(lengths[i - 1] + distance(line[i - 1], line[i]))
  const existing = cleanPointsMm(opts.existingPointsMm ?? [], false)
  const placements: ScatterPlacementMm[] = []
  const newPointGap = Math.max(1, spacing)
  let misses = 0
  // Bound rejection sampling even when every candidate is blocked by an existing prop.
  while (placements.length < limit && misses < 96) {
    misses++
    const offset = random() * lengths[lengths.length - 1]
    const end = segmentEndAt(lengths, offset), a = line[end - 1], b = line[end]
    const span = lengths[end] - lengths[end - 1]
    let fraction = span ? (offset - lengths[end - 1]) / span : 0
    if (radius === 0 && span) {
      // An oblique segment can contain just its two endpoints on the millimetre lattice.
      const steps = latticeSteps(a, b)
      fraction = Math.round(fraction * steps) / steps
    }
    const angle = random() * Math.PI * 2, jitter = Math.sqrt(random()) * radius
    const x = a.x + (b.x - a.x) * fraction + jitter * Math.cos(angle)
    const y = a.y + (b.y - a.y) * fraction + jitter * Math.sin(angle)
    if (Math.abs(x) > Number.MAX_SAFE_INTEGER || Math.abs(y) > Number.MAX_SAFE_INTEGER) continue
    const positionMm = roundPointMm({ x, y })
    if (segmentDistanceSquared(positionMm, a, b) > radius ** 2) continue
    if (placements.some(p => insideGap(positionMm, p.positionMm, newPointGap))
      || existing.some(p => insideGap(positionMm, p, clearance))) continue
    const rotation = Math.floor(random() * 360)
    placements.push({
      positionMm, rotationDeg: opts.randomRotation === false ? 0 : rotation,
      scale: (low + Math.floor(random() * (high - low + 1))) / 100,
      variantIndex: Math.floor(random() * variants),
    })
    misses = 0
  }
  return placements
}
