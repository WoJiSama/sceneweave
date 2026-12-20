import { measureFluidCenterlineMm } from './fluid.js'
import type { PathV2, PointMm, WorldViewV2 } from './world.js'

const difference = (a: PointMm, b: PointMm): PointMm => ({ x: a.x - b.x, y: a.y - b.y })
const advance = (p: PointMm, direction: PointMm, distance: number): PointMm => ({ x: p.x + direction.x * distance, y: p.y + direction.y * distance })
const mix = (a: number, b: number, t: number) => a + (b - a) * t

function mixPoint(a: PointMm, b: PointMm, t: number): PointMm {
  return { x: mix(a.x, b.x, t), y: mix(a.y, b.y, t) }
}

function unit(value: PointMm): PointMm {
  const length = Math.hypot(value.x, value.y)
  return length ? { x: value.x / length, y: value.y / length } : value
}

export type FluidBridgeGroundSampler = (point: PointMm) => number | undefined

/** Select the shared deck for live and fixed bridges, and for manual bridges while relations are enabled. */
export function effectiveFluidBridgeProfile(view: Pick<WorldViewV2, 'relations' | 'derivedRelations'>, path: PathV2): PathV2['bridgeProfile'] {
  if (path.kind !== 'bridge') return
  if (path.bridgeProfile) return path.bridgeProfile
  const kind = view.derivedRelations?.byEntityId[path.id]?.kind
  if (kind === 'path-water-jetty') return 'jetty'
  if (kind === 'path-water-bridge' || view.relations?.enabled) return 'arch'
}

/** Detect changes to the deck geometry when the authored paths are unchanged. */
export function fluidBridgeProfilesChanged(before: WorldViewV2, after: WorldViewV2): boolean {
  return after.paths.some(path => effectiveFluidBridgeProfile(before, path) !== effectiveFluidBridgeProfile(after, path))
}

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
export function measureFluidBridgeDeckMm(path: Pick<PathV2, 'centerlineMm' | 'widthMm' | 'elevationMm'>, groundHeightMm: FluidBridgeGroundSampler, isJetty = false) {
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
  const jettyElevationMm = Math.max(start.elevationMm, end.elevationMm, elevationMm + 16)
  const riseMm = Math.max(Math.min(lengthMm * 0.072, 640), 170, elevationMm - Math.min(start.elevationMm, end.elevationMm) + 120)

  function pointAt(distanceMm: number, offsetMm = 0, dropMm = 0): BridgeDeckPoint {
    const point = advance(at(distanceMm), acrossAt(distanceMm), offsetMm)
    if (isJetty) return { ...point, elevationMm: jettyElevationMm - dropMm }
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
