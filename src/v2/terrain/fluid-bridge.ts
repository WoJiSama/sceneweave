import { measureFluidCenterlineMm, type PathV2, type PointMm } from '@sceneweave/core'
import { advance, difference, mix, mixPoint, unit } from './fluid-geometry.js'

export type FluidBridgeGroundSampler = (point: PointMm) => number | undefined

interface CurvePiece {
  lengthMm: number
  at(distanceMm: number): PointMm
}

function line(start: PointMm, end: PointMm): CurvePiece {
  const lengthMm = Math.hypot(end.x - start.x, end.y - start.y)
  return { lengthMm, at: distanceMm => lengthMm ? mixPoint(start, end, distanceMm / lengthMm) : start }
}

function quadratic(start: PointMm, corner: PointMm, end: PointMm): CurvePiece {
  const subdivisions = 16
  const sample = (t: number) => {
    const a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t
    return { x: a * start.x + b * corner.x + c * end.x, y: a * start.y + b * corner.y + c * end.y }
  }
  const arc = [0]
  let previous = start, lengthMm = 0
  for (let i = 1; i <= subdivisions; i++) {
    const point = sample(i / subdivisions)
    lengthMm += Math.hypot(point.x - previous.x, point.y - previous.y)
    arc.push(lengthMm)
    previous = point
  }
  return { lengthMm, at(distanceMm) {
    if (distanceMm <= 0) return start
    if (distanceMm >= lengthMm) return end
    let low = 0, high = subdivisions
    while (high - low > 1) {
      const middle = (low + high) >> 1
      if (arc[middle] <= distanceMm) low = middle
      else high = middle
    }
    const fraction = (distanceMm - arc[low]) / (arc[high] - arc[low])
    return sample((low + fraction) / subdivisions)
  } }
}

function roundedBridgeCurve(path: Pick<PathV2, 'centerlineMm' | 'widthMm'>) {
  const spans = measureFluidCenterlineMm(path.centerlineMm)
  if (!spans.length || path.widthMm <= 0) return
  const pieces: { piece: CurvePiece; endMm: number }[] = []
  let lengthMm = 0
  const add = (piece: CurvePiece) => {
    lengthMm += piece.lengthMm
    pieces.push({ piece, endMm: lengthMm })
  }
  let start = spans[0].startMm
  for (let i = 1; i < spans.length; i++) {
    const before = spans[i - 1], after = spans[i], corner = before.endMm
    const trim = Math.min(before.lengthMm * 0.28, after.lengthMm * 0.28, path.widthMm / 1.75)
    const entry = advance(corner, before.flow, -trim), exit = advance(corner, after.flow, trim)
    add(line(start, entry))
    add(quadratic(entry, corner, exit))
    start = exit
  }
  add(line(start, spans[spans.length - 1].endMm))
  function at(distanceMm: number): PointMm {
    const distance = Math.min(lengthMm, Math.max(0, distanceMm))
    let lower = 0, upper = pieces.length - 1
    while (lower < upper) {
      const center = (lower + upper) >> 1
      if (pieces[center].endMm < distance) lower = center + 1
      else upper = center
    }
    const { piece, endMm } = pieces[lower]
    return piece.at(piece.lengthMm - (endMm - distance))
  }
  function acrossAt(distanceMm: number): PointMm {
    const sampleStepMm = Math.min(35, lengthMm * 0.15)
    const ahead = at(distanceMm + sampleStepMm)
    let delta = difference(ahead, at(distanceMm - sampleStepMm))
    if (delta.x ** 2 + delta.y ** 2 < 1e-10) delta = difference(ahead, at(distanceMm))
    return unit({ x: -delta.y, y: delta.x })
  }
  return { lengthMm, at, acrossAt }
}

export interface FluidBridgePier {
  centerMm: PointMm
  topMm: number
  widthMm: number
}

interface BridgeDeckPoint extends PointMm { elevationMm: number }

/** Measure the rounded bridge in the same plan coordinates as a terrain region. */
export function measureFluidBridgeDeckMm(path: Pick<PathV2, 'centerlineMm' | 'widthMm' | 'elevationMm'>, groundHeightMm: FluidBridgeGroundSampler) {
  const curve = roundedBridgeCurve(path)
  if (!curve) return undefined
  const { lengthMm, at, acrossAt } = curve
  const { widthMm, elevationMm } = path
  const approachMm = Math.min(900, lengthMm * 0.20)
  function widthAt(distanceMm: number): number {
    return widthMm * (0.77 + 0.23 * Math.min(distanceMm, lengthMm - distanceMm, approachMm) / approachMm)
  }
  function landingAt(distanceMm: number) {
    const center = at(distanceMm), across = acrossAt(distanceMm), halfWidthMm = widthAt(distanceMm) / 2
    const groundMm = groundHeightMm(center) ?? elevationMm
    const left = groundHeightMm(advance(center, across, halfWidthMm)) ?? groundMm
    const right = groundHeightMm(advance(center, across, -halfWidthMm)) ?? groundMm
    return { elevationMm: groundMm + 16, leftMm: left - groundMm, rightMm: right - groundMm }
  }
  const start = landingAt(0), end = landingAt(lengthMm)
  const riseMm = Math.max(Math.min(lengthMm * 0.072, 640), 170, elevationMm - Math.min(start.elevationMm, end.elevationMm) + 120)

  function pointAt(distanceMm: number, offsetMm = 0, dropMm = 0): BridgeDeckPoint {
    const point = advance(at(distanceMm), acrossAt(distanceMm), offsetMm)
    const fromEndMm = Math.min(distanceMm, lengthMm - distanceMm)
    const landing = distanceMm < lengthMm / 2 ? start : end
    const crossPitchMm = Math.max(0, 1 - fromEndMm / approachMm) * mix(landing.rightMm, landing.leftMm, offsetMm / widthAt(distanceMm) + 0.5)
    const t = distanceMm / lengthMm
    return { ...point, elevationMm: mix(start.elevationMm, end.elevationMm, t) + Math.sin(Math.PI * t) * riseMm + crossPitchMm - dropMm }
  }

  const piers: FluidBridgePier[] = []
  for (const side of [-1, 1]) {
    for (const fraction of [0.29, 0.71]) {
      const { x, y, elevationMm: topMm } = pointAt(fraction * lengthMm, side * widthMm * 0.39, 190)
      piers.push({ centerMm: { x, y }, topMm, widthMm: Math.min(270, widthMm * 0.22) })
    }
  }
  return { lengthMm, approachMm, widthMm, widthAt, pointAt, acrossAt, piers }
}

export type FluidBridgeDeck = NonNullable<ReturnType<typeof measureFluidBridgeDeckMm>>

interface Vector3Mm { x: number; y: number; z: number }

function unit3({ x, y, z }: Vector3Mm): Vector3Mm {
  const length = Math.hypot(x, y, z) || 1
  return { x: x / length, y: y / length, z: z / length }
}

function cross3(a: Vector3Mm, b: Vector3Mm): Vector3Mm {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }
}

export function* bridgePlankCornersMm(deck: FluidBridgeDeck): Generator<Vector3Mm[]> {
  const spanMm = deck.lengthMm - 2 * deck.approachMm
  const count = Math.max(2, Math.min(384, Math.round(spanMm / 250)))
  const spacingMm = spanMm / count
  for (let i = 0; i < count; i++) {
    const stationMm = deck.approachMm + (i + 0.5) * spacingMm
    const front = deck.pointAt(stationMm + spacingMm / 2), rear = deck.pointAt(stationMm - spacingMm / 2)
    const long = unit3({ x: front.x - rear.x, y: front.elevationMm - rear.elevationMm, z: front.y - rear.y })
    const across = deck.acrossAt(stationMm)
    const up = unit3(cross3(long, { x: -across.x, y: 0, z: -across.y }))
    const side = unit3(cross3(up, long))
    const center = deck.pointAt(stationMm)
    const corners: Vector3Mm[] = []
    for (let i = 0; i < 8; i++) {
      const offsetMm = (i & 1 ? 0.5 : -0.5) * deck.widthMm
      const heightMm = i & 2 ? -85 : 0
      const forwardMm = (i & 4 ? 0.455 : -0.455) * spacingMm
      corners.push({ x: center.x + side.x * offsetMm + up.x * heightMm + long.x * forwardMm,
        y: center.elevationMm + side.y * offsetMm + up.y * heightMm + long.y * forwardMm,
        z: center.y + side.z * offsetMm + up.z * heightMm + long.z * forwardMm })
    }
    yield corners
  }
}

/** Intersect the oriented deck plank with the horizontal liquid surface. */
export function sliceBridgePlankMm(corners: Vector3Mm[], levelMm: number): PointMm[] {
  const points: PointMm[] = []
  const include = (point: PointMm) => {
    if (!points.some(test => Math.abs(test.x - point.x) < 1e-6 && Math.abs(test.y - point.y) < 1e-6)) points.push(point)
  }
  for (const [i, a] of corners.entries()) {
    if (a.y === levelMm) include({ x: a.x, y: a.z })
    for (const axis of [1, 2, 4]) {
      if ((i & axis) !== 0) continue
      const b = corners[i | axis]
      if ((a.y < levelMm && b.y > levelMm) || (a.y > levelMm && b.y < levelMm)) {
        const t = (levelMm - a.y) / (b.y - a.y)
        include({ x: mix(a.x, b.x, t), y: mix(a.z, b.z, t) })
      }
    }
  }
  if (points.length < 3) return []
  const center = points.reduce((sum, p) => ({ x: sum.x + p.x / points.length, y: sum.y + p.y / points.length }), { x: 0, y: 0 })
  return points.sort((a, b) => Math.atan2(a.y - center.y, a.x - center.x) - Math.atan2(b.y - center.y, b.x - center.x))
}
