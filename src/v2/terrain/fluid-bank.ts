import {
  MAX_BRUSH_STROKE_POINTS, projectFluidCenterlineSegmentMm, type FluidBankAnchorV2, type FluidBankOverrideV2,
  type FluidBankPatchV2, type FluidContactBankV2, type PointMm,
} from '@sceneweave/core'
import type { FluidProfile } from './fluid.js'
import { advance, difference, dot, mixPoint, modulo, type FluidRing, type FluidRingEdge } from './fluid-geometry.js'

export const bankResponses = {
  soil: { bankWidthMm: 700, wetWidthMm: 260, hard: false, decoration: 1, edgeDepth: 0 },
  sand: { bankWidthMm: 1040, wetWidthMm: 350, hard: false, decoration: 0.12, edgeDepth: 0 },
  rock: { bankWidthMm: 170, wetWidthMm: 100, hard: true, decoration: 0.62, edgeDepth: 0.66 },
  wood: { bankWidthMm: 110, wetWidthMm: 70, hard: true, decoration: 0, edgeDepth: 0.68 },
  masonry: { bankWidthMm: 80, wetWidthMm: 70, hard: true, decoration: 0.1, edgeDepth: 0.78 },
  metal: { bankWidthMm: 45, wetWidthMm: 42, hard: true, decoration: 0, edgeDepth: 0.84 },
  open: { bankWidthMm: 0, wetWidthMm: 0, hard: false, decoration: 0, edgeDepth: 1 },
} satisfies Record<FluidContactBankV2 | 'open', {
  bankWidthMm: number; wetWidthMm: number; hard: boolean; decoration: number; edgeDepth: number
}>

type GuideAt = (point: PointMm) => { distanceMm: number; offsetMm: number; flow: PointMm } | undefined
interface BankEditingContext { ring: FluidRing; guideAt: GuideAt; isMasked: (point: PointMm) => boolean }
export const bankEditingContexts = new WeakMap<FluidProfile, BankEditingContext>()

interface BoundaryLocation { edge: FluidRingEdge; pointMm: PointMm; distanceMm: number; separationMm: number }
interface MatchedOverride { startMm: number; endMm: number }

function project(edge: FluidRingEdge, point: PointMm): BoundaryLocation {
  return { edge, ...projectFluidCenterlineSegmentMm(edge, point) }
}

function guideSide(projection: ReturnType<GuideAt>, edge: FluidRingEdge): number {
  if (!projection || Math.abs(projection.offsetMm) < 8) return 0
  const side = edge.outward.y * projection.flow.x - edge.outward.x * projection.flow.y
  return Math.abs(side) > 0.3 ? Math.sign(projection.offsetMm) : 0
}

function projectAnchor(context: BankEditingContext, anchor: FluidBankAnchorV2, reachMm: number): BoundaryLocation | undefined {
  const { ring, guideAt, isMasked } = context
  if (isMasked(anchor.pointMm)) return undefined
  const anchorGuide = guideAt(anchor.pointMm)
  return ring.index.nearest(anchor.pointMm, edge => {
    if (dot(edge.outward, anchor.outwardMm) < 540) return
    const location = project(edge, anchor.pointMm)
    if (isMasked(location.pointMm)) return
    const candidateGuide = guideAt(location.pointMm)
    const side = guideSide(candidateGuide, edge)
    if (anchor.guideSide && anchor.guideSide !== side) return
    if (anchor.guideDistanceMm !== undefined && candidateGuide
      && Math.abs(anchor.guideDistanceMm - candidateGuide.distanceMm) > Math.max(600, reachMm * 0.45)) return
    if (anchorGuide && candidateGuide && (Math.abs(anchorGuide.distanceMm - candidateGuide.distanceMm) > 240 + location.separationMm * 0.8
      || (side && Math.sign(anchorGuide.offsetMm) !== side))) return
    return location
  }, reachMm)
}

export function matchFluidBankOverride(context: BankEditingContext, override: FluidBankOverrideV2): MatchedOverride | undefined {
  const { ring, guideAt } = context
  const reachMm = guideAt(override.start.pointMm) ? 3200 : Math.max(220, Math.min(1400, 180 + override.lengthMm * 0.65))
  const start = projectAnchor(context, override.start, reachMm)
  const end = projectAnchor(context, override.end, reachMm)
  if (!start || !end) return
  const length = modulo(end.distanceMm - start.distanceMm, ring.lengthMm)
  if (length < 0.5 || Math.abs(length - override.lengthMm) > Math.max(140, override.lengthMm * 0.55)) return
  return { startMm: start.distanceMm, endMm: start.distanceMm + length }
}

export function intervalContains(startMm: number, endMm: number, atMm: number, perimeterMm: number): boolean {
  return modulo(atMm - startMm, perimeterMm) < endMm - startMm
}

function locationAt(ring: FluidRing, stationMm: number, useEndingEdge = false): BoundaryLocation {
  const distanceMm = modulo(stationMm, ring.lengthMm)
  const epsilon = 1e-6
  const edge = useEndingEdge && distanceMm < epsilon ? ring.edges.at(-1)!
    : ring.edges.find(edge => edge.distanceMm + edge.lengthMm > distanceMm - (useEndingEdge ? epsilon : 0)) ?? ring.edges.at(-1)!
  const offset = distanceMm < edge.distanceMm ? edge.lengthMm : distanceMm - edge.distanceMm
  return { edge, distanceMm, separationMm: 0, pointMm: advance(edge.startMm, edge.flow, offset) }
}

function anchorAt({ ring, guideAt }: BankEditingContext, stationMm: number, end: boolean): FluidBankAnchorV2 {
  const { pointMm, edge } = locationAt(ring, stationMm, end)
  const guide = guideAt(pointMm), side = guideSide(guide, edge)
  return { pointMm: { x: Math.round(pointMm.x), y: Math.round(pointMm.y) },
    outwardMm: { x: Math.round(edge.outward.x * 1000), y: Math.round(edge.outward.y * 1000) },
    ...(guide && side !== 0 && { guideDistanceMm: Math.round(guide.distanceMm), guideSide: side > 0 ? 1 : -1 }),
  }
}

/** Use the first detected side and follow its contiguous arc, even when the pointer crosses a narrow channel. */
export function paintFluidBankOverride(
  profile: FluidProfile, pointsMm: readonly PointMm[], patch: FluidBankPatchV2, radiusMm = 300,
): FluidBankOverrideV2 | undefined {
  const context = bankEditingContexts.get(profile)
  if (!context || !pointsMm.length || pointsMm.length > MAX_BRUSH_STROKE_POINTS || !Number.isFinite(radiusMm) || radiusMm <= 0
    || pointsMm.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return
  const { ring, guideAt } = context
  const start = ring.index.nearest(pointsMm[0], edge => project(edge, pointsMm[0]), Math.max(250, radiusMm * 1.5))
  if (!start || !profile.boundaries.some(segment => segment.visible && segment.kind !== 'seam'
    && intervalContains(segment.distanceStartMm - 1e-5, segment.distanceStartMm + segment.lengthMm + 1e-5, start.distanceMm, ring.lengthMm))) return
  const initialSide = guideSide(guideAt(start.pointMm), start.edge)
  const radius = Math.min(radiusMm, ring.lengthMm / 8)
  let previous = start, offset = 0, first = 0, last = 0
  const delta = (station: number, from: number) => modulo(station - from + ring.lengthMm / 2, ring.lengthMm) - ring.lengthMm / 2
  for (let i = 1; i < pointsMm.length; i++) {
    const point = pointsMm[i]
    const step = difference(point, pointsMm[i - 1])
    const reach = Math.min(ring.lengthMm * 0.24, Math.max(radius * 1.65, Math.hypot(step.x, step.y) * 1.7 + 60))
    const next = ring.index.nearest(point, edge => {
      const location = project(edge, point)
      if (Math.abs(delta(location.distanceMm, previous.distanceMm)) > reach || dot(previous.edge.outward, edge.outward) < -0.15) return
      if (initialSide && guideSide(guideAt(location.pointMm), edge) !== initialSide) return
      return location
    }, Math.max(250, radiusMm * 1.5))
    if (!next) continue
    offset += delta(next.distanceMm, previous.distanceMm)
    first = Math.min(first, offset)
    last = Math.max(last, offset)
    previous = next
  }

  function extend(stationMm: number, signedRadius: number) {
    const original = locationAt(ring, stationMm, signedRadius < 0)
    const at = (distance: number) => locationAt(ring, stationMm + signedRadius * distance)
    // The padded ends stop at a sharp corner or at the opposite side of a cap.
    const matches = (candidate: BoundaryLocation) => dot(original.edge.outward, candidate.edge.outward) >= 0.08
      && (!initialSide || guideSide(guideAt(candidate.pointMm), candidate.edge) === initialSide)
    let fraction = 1
    for (let i = 1; i <= 8; i++) {
      if (matches(at(i / 8))) continue
      fraction = (i - 1) / 8
      break
    }
    return stationMm + signedRadius * fraction
  }
  const from = extend(start.distanceMm + first, -radius), to = extend(start.distanceMm + last, radius)
  const lengthMm = Math.round(to - from)
  if (lengthMm < 1 || lengthMm >= ring.lengthMm) return
  const override = { start: anchorAt(context, from, false), end: anchorAt(context, to, true), lengthMm, patch: { ...patch } }
  return fluidBankOverrideSegments(profile, override).length ? override : undefined
}

export function fluidBankOverrideSegments(profile: FluidProfile, override: FluidBankOverrideV2): { startMm: PointMm; endMm: PointMm }[] {
  const context = bankEditingContexts.get(profile)
  const match = context && matchFluidBankOverride(context, override)
  if (!context || !match) return []
  const { lengthMm } = context.ring
  return profile.boundaries.flatMap(segment => {
    if (!segment.visible || segment.kind === 'seam') return []
    const distance = modulo(segment.distanceStartMm - match.startMm, lengthMm)
    const shifts = [distance, distance - lengthMm]
    return shifts.flatMap(offset => {
      const from = Math.max(0, -offset), to = Math.min(segment.lengthMm, match.endMm - match.startMm - offset)
      return from < to ? [{ startMm: mixPoint(segment.startMm, segment.endMm, from / segment.lengthMm),
        endMm: mixPoint(segment.startMm, segment.endMm, to / segment.lengthMm) }] : []
    })
  })
}
