import { measureFluidCenterlineMm, projectFluidCenterlineSegmentMm, type FluidCenterlineSegmentMm, type PointMm } from '@sceneweave/core'
import { advance, clamp01, cross, difference, dot, mix, mixPoint, segmentBounds, smoothstep01, spatialIndex, unit } from './fluid-geometry.js'

interface FlowCoordinates {
  alongMm: number
  acrossMm: number
  flow: PointMm
  bend: number
  confidence: number
}

interface FlowGuide { lengthMm: number; sample(point: PointMm): FlowCoordinates | undefined }

interface Station { axisMm: number; acrossMm: number; tangent: number; bend: number }
interface StationSpan {
  from: Station
  to: Station
  lengthMm: number
  alongMm: number
  linear: number
  quadratic: number
  cubic: number
}

function indexAt<T>(values: T[], x: number, at: (value: T) => number): number {
  let first = 0, last = values.length - 1
  while (last - first > 1) {
    const middle = (first + last) >> 1
    if (x >= at(values[middle])) first = middle
    else last = middle
  }
  return first
}

function slopeAt(span: StationSpan, t: number): number {
  return (span.linear + t * (2 * span.quadratic + 3 * span.cubic * t)) / span.lengthMm
}

function arcLengthAt(span: StationSpan, t: number): number {
  // Two-point Gaussian quadrature integrates the arc from the start of a Hermite interval.
  const a = slopeAt(span, t * 0.2113248654), b = slopeAt(span, t * 0.7886751346)
  return t * span.lengthMm * (Math.sqrt(1 + a * a) + Math.sqrt(1 + b * b)) / 2
}

function monotoneGuide(spans: FluidCenterlineSegmentMm[], widthMm: number): FlowGuide | undefined {
  const start = spans[0].startMm, end = spans[spans.length - 1].endMm
  const axis = unit(difference(end, start)), across = { x: -axis.y, y: axis.x }
  if (spans.some(span => dot(span.flow, axis) <= 0.22)) return
  const nodes = [start, ...spans.map(span => span.endMm)].map(point => {
    const local = difference(point, start)
    return { axisMm: dot(local, axis), acrossMm: dot(local, across) }
  })

  const reachMm = Math.min(1900, 0.45 * widthMm)
  const projectedLengthMm = nodes[nodes.length - 1].axisMm
  function offsetAt(axisMm: number): number {
    const index = indexAt(nodes, axisMm, node => node.axisMm)
    const a = nodes[index], b = nodes[index + 1]
    return mix(a.acrossMm, b.acrossMm, (axisMm - a.axisMm) / (b.axisMm - a.axisMm))
  }

  const stations: Station[] = nodes.map((station, index) => {
    const { axisMm, acrossMm } = station
    const half = Math.min(reachMm, axisMm, projectedLengthMm - axisMm)
    const midpoint = half > 0 ? acrossMm * 0.48 + 0.18 * (offsetAt(axisMm - half * 0.5) + offsetAt(axisMm + half * 0.5))
      + 0.08 * (offsetAt(axisMm - half) + offsetAt(axisMm + half)) : acrossMm
    const from = nodes[Math.max(0, index - 1)].axisMm, to = nodes[Math.min(nodes.length - 1, index + 1)].axisMm
    const a = Math.max(0, axisMm - Math.max(axisMm - from, reachMm)), b = Math.min(projectedLengthMm, axisMm + Math.max(to - axisMm, reachMm))
    const tangent = (offsetAt(b) - offsetAt(a)) / (b - a)
    return { axisMm, acrossMm: midpoint, tangent, bend: 0 }
  })
  for (const [i, station] of stations.entries()) {
    const a = stations[Math.max(0, i - 1)], b = stations[Math.min(stations.length - 1, i + 1)]
    const dx = (b.tangent - a.tangent) / (b.axisMm - a.axisMm)
    station.bend = Math.max(-1, Math.min(1, dx * reachMm / (1 + station.tangent * station.tangent) ** 1.5))
  }

  const pieces: StationSpan[] = []
  let lengthMm = 0, sharpestBend = 0
  for (let i = 1; i < stations.length; i++) {
    const from = stations[i - 1], to = stations[i]
    const length = to.axisMm - from.axisMm, dy = to.acrossMm - from.acrossMm
    const linear = from.tangent * length, endSlope = to.tangent * length
    const span = { from, to, lengthMm: length, alongMm: lengthMm, linear, quadratic: 3 * dy - 2 * linear - endSlope,
      cubic: -2 * dy + linear + endSlope }
    sharpestBend = Math.max(sharpestBend, Math.abs(2 * span.quadratic / (length * length)),
      Math.abs((2 * span.quadratic + 6 * span.cubic) / (length * length)))
    pieces.push(span)
    lengthMm += arcLengthAt(span, 1)
  }
  // A corner must not reverse the order of two stations at the edge of a broad river.
  // Bound the tangent correction while leaving the center of the channel close to an orthogonal frame.
  const correctionRadiusMm = Math.min(widthMm * 3, 0.64 / sharpestBend)

  return { lengthMm, sample(point) {
    const local = difference(point, start), axisMm = dot(local, axis)
    const span = pieces[indexAt(stations, axisMm, station => station.axisMm)]
    const t = clamp01((axisMm - span.from.axisMm) / span.lengthMm)
    const slope = slopeAt(span, t)
    const center = span.from.acrossMm + t * (span.linear + t * (span.quadratic + t * span.cubic))
    const offset = dot(local, across) - center, overshoot = axisMm - (span.from.axisMm + t * span.lengthMm)
    const denominator = Math.sqrt(1 + slope * slope)
    const correction = offset / Math.sqrt(1 + (offset / correctionRadiusMm) ** 2)
    return { alongMm: span.alongMm + arcLengthAt(span, t) + (overshoot + slope * correction) / denominator,
      acrossMm: (offset - slope * overshoot) / denominator,
      flow: { x: (axis.x + across.x * slope) / denominator, y: (axis.y + across.y * slope) / denominator },
      bend: mix(span.from.bend, span.to.bend, smoothstep01(t)), confidence: 1 }
  } }
}

function roundedGuide(authored: FluidCenterlineSegmentMm[], widthMm: number): FlowGuide {
  const points = [authored[0].startMm]
  for (let i = 1; i < authored.length; i++) {
    const a = authored[i - 1], b = authored[i], knot = a.endMm
    const cut = Math.min(widthMm * 0.6, a.lengthMm * 0.43, b.lengthMm * 0.43)
    const from = advance(knot, a.flow, -cut), to = advance(knot, b.flow, cut)
    const steps = Math.max(2, Math.ceil(7 * Math.acos(Math.max(-1, Math.min(1, dot(a.flow, b.flow)))) / Math.PI))
    for (let j = 0; j <= steps; j++) {
      const t = j / steps
      points.push(mixPoint(mixPoint(from, knot, t), mixPoint(knot, to, t), t))
    }
  }
  points.push(authored[authored.length - 1].endMm)
  const spans = measureFluidCenterlineMm(points).map((span, index) => ({ ...span, index }))
  const last = spans[spans.length - 1]
  const lengthMm = last.distanceMm + last.lengthMm
  const index = spatialIndex(spans, span => segmentBounds(span.startMm, span.endMm))
  const smoothingMm = Math.min(210, widthMm * 0.2)
  const branchDistanceMm = Math.max(550, widthMm * 0.85)
  const tangents = [spans[0].flow, ...spans.slice(1).map((span, i) => unit(mixPoint(spans[i].flow, span.flow, 0.5))), last.flow]

  return { lengthMm, sample(point) {
    const best = index.nearest(point, span => ({ ...projectFluidCenterlineSegmentMm(span, point), span }))
    if (!best) return
    const { span } = best
    let alongMm = 0, sideMm = 0, weightSum = 0, dx = 0, dy = 0, bendSum = 0
    for (let i = Math.max(0, span.index - 3); i <= Math.min(spans.length - 1, span.index + 3); i++) {
      const segment = spans[i], projected = projectFluidCenterlineSegmentMm(segment, point)
      if (Math.abs(projected.distanceMm - best.distanceMm) > branchDistanceMm) continue
      const t = (projected.distanceMm - segment.distanceMm) / segment.lengthMm
      const tangent = unit(mixPoint(tangents[i], tangents[i + 1], t))
      const weight = (1 - smoothstep01((projected.separationMm - best.separationMm) / smoothingMm)) ** 2
      alongMm += projected.distanceMm * weight
      sideMm += cross(tangent, difference(point, projected.pointMm)) * weight
      dx += tangent.x * weight
      dy += tangent.y * weight
      const curve = cross(tangents[i], tangents[i + 1]) / Math.max(80, segment.lengthMm)
      bendSum += Math.max(-1, Math.min(1, curve * widthMm * 0.5)) * weight
      weightSum += weight
    }
    const limitMm = best.separationMm + smoothingMm
    const alternative = index.nearest(point, segment => {
      if (Math.abs(segment.index - span.index) < 3) return
      const other = projectFluidCenterlineSegmentMm(segment, point)
      if (Math.abs(other.distanceMm - best.distanceMm) > branchDistanceMm) return other
    }, limitMm)
    const confidence = alternative ? mix(0.15, 1, smoothstep01((alternative.separationMm - best.separationMm) / smoothingMm)) : 1
    return { alongMm: alongMm / weightSum, acrossMm: sideMm / weightSum, flow: unit({ x: dx, y: dy }), bend: bendSum / weightSum, confidence }
  } }
}

export function createFluidFlowGuide(spans: FluidCenterlineSegmentMm[], widthMm: number): FlowGuide | undefined {
  return spans.length ? monotoneGuide(spans, widthMm) ?? roundedGuide(spans, widthMm) : undefined
}
