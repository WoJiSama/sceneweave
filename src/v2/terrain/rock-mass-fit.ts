import { createEscarpmentProfile, type EscarpmentV2, type PointMm, type WorldPointMm } from '@sceneweave/core'
import { advance, difference, dot, unit } from './fluid-geometry.js'
import type { GeologyV2 } from './geology.js'
import type { RockMassProtectionIndex } from './rock-mass-protection.js'
import {
  ROCK_DEG, rockClamp, rockProxyBox, rockShallowDip, type RockAttempt, type RockFitHint, type RockRotationRad,
  type RockSeat, type RockSizeMm,
} from './rock-mass-shared.js'
import type { RockMassArchetype, RockMassInstanceV3 } from './rock-mass-types.js'
import { ROCK_SHAPE_CONTRACTS, rockPhysicalSizeMm } from './rock-shape-contract.js'

type Row = ReturnType<ReturnType<typeof createEscarpmentProfile>['at']>
export const rise = (row: Row) => row.topElevationMm - row.bottomElevationMm
function fraction(row: Row, z: number) {
  return rockClamp((z - row.bottomElevationMm) / rise(row), 0, 1)
}
export function railPoint(row: Row, z: number) {
  const t = fraction(row, z)
  return advance(row.pointMm, row.outward, row.offsetMm + t * row.overhangMm - 4 * t * (1 - t) * row.recessMm)
}

export interface CliffCourse {
  station: number
  elevation: number
  size: RockSizeMm
  archetype: RockMassArchetype
  roll: number
  turn: number
  relief: number
}

// Absolute support of the full YXZ box on an arbitrary horizontal plane.
// Re-use the collision transform in the coordinate frame of the plane.
const zero = { x: 0, y: 0, elevationMm: 0 }
function extent(size: RockSizeMm, [pitch, yaw, roll]: RockRotationRad, axis: PointMm) {
  return rockProxyBox(zero, size, [pitch, yaw + Math.atan2(axis.y, axis.x), roll]).maxX
}

function transform(p: WorldPointMm, [w, d, h]: RockSizeMm, [pitch, yaw, roll]: RockRotationRad,
  [x, y, z]: readonly [number, number, number]) {
  const across = x * w * Math.cos(roll) - y * h * Math.sin(roll)
  const up = x * w * Math.sin(roll) + y * h * Math.cos(roll)
  const out = z * d * Math.cos(pitch) + up * Math.sin(pitch)
  return {
    x: p.x + across * Math.cos(yaw) + out * Math.sin(yaw),
    y: p.y - across * Math.sin(yaw) + out * Math.cos(yaw),
    elevationMm: p.elevationMm + up * Math.cos(pitch) - z * d * Math.sin(pitch),
  }
}

export function cliffRail(cliff: EscarpmentV2, geology: GeologyV2) {
  const profile = createEscarpmentProfile(cliff)
  const { lengthMm: length, vertexDistancesMm } = profile
  const rows = new Map<number, Row>()
  function at(s: number) {
    let row = rows.get(s)
    if (!row) {
      row = profile.at(s)
      rows.set(s, row)
    }
    return row
  }
  const sign = cliff.highSide === 'left' ? 1 : -1
  const guides = vertexDistancesMm.slice(1).map((s, i) => unit(difference(at(s).pointMm, at(vertexDistancesMm[i]).pointMm)))
  const strike = (s: number) => guides[rockClamp(vertexDistancesMm.findLastIndex(v => v <= s), 0, guides.length - 1)]
  const ends = cliff.closed ? [] : [
    { s: 0, axis: guides[0], direction: 1 },
    { s: length, axis: guides.at(-1)!, direction: -1 },
  ]

  function terminalShift(s: number, p: PointMm, size: RockSizeMm, rotation: RockRotationRad, type: RockMassArchetype) {
    const [, depth, height] = rockPhysicalSizeMm(type, size)
    const allowance = Math.min(1000, .45 * Math.min(depth, height))
    for (const end of ends) {
      // A distant arm of a returning guide is independent of this end cap.
      if (Math.abs(s - end.s) > size[0] + size[1] + size[2]) continue
      const room = end.direction * dot(difference(p, at(end.s).pointMm), end.axis)
      const shift = extent(size, rotation, end.axis) - room - allowance + 2
      if (shift > 0) return end.direction * Math.ceil(shift)
    }
    return 0
  }

  function supported(s: number, p: WorldPointMm, size: RockSizeMm, rotation: RockRotationRad, type: RockMassArchetype) {
    const contract = ROCK_SHAPE_CONTRACTS[type]
    const axis = strike(s), half = extent(size, rotation, axis)
    const center = s + dot(difference(p, at(s).pointMm), axis)
    // Reject bridges across sharp corners even if the centre happens to
    // touch a solid. Closed guides sample through their seam as usual.
    for (let i = cliff.closed ? 0 : 1; i < guides.length; i++) {
      const delta = Math.abs(vertexDistancesMm[i] - center)
      if ((cliff.closed ? Math.min(delta, length - delta) : delta) < half
        && dot(guides[i], guides[i - 1] ?? guides.at(-1)!) < .65) return false
    }
    // Check the footprint against the *offset* face at several heights.
    // Account for strike foreshortening when a broad plane turns uphill.
    const normal = { x: Math.sin(rotation[1]), y: Math.cos(rotation[1]) }
    const reach = Math.abs(contract.rearZ) * size[1]
    for (const side of [-1, -.5, .5, 1]) {
      const row = at(center + half * side)
      if (dot(row.outward, at(s).outward) < .65) return false
      for (const t of [-.3, 0, .3]) {
        const z = p.elevationMm + t * size[2]
        const gap = dot(difference(p, railPoint(row, z)), normal) + (z - p.elevationMm) * Math.tan(rotation[0])
        if (gap > reach + Math.min(650, size[1] * .3)) return false
      }
    }
    // An empty box corner can still hit the ground. Require contact inside
    // the sculpted rear core on both flanks of this particular escarpment.
    let left = false, right = false
    for (const root of contract.rootContacts) {
      if (!root[0]) continue
      const q = transform(p, size, rotation, root)
      // A gallery replaces the original cliff top with its own floor.
      // Check ownership on the host, then occupancy after subtraction.
      const inside = (span: { bottomElevationMm: number; topElevationMm: number }) =>
        span.bottomElevationMm < q.elevationMm && q.elevationMm < span.topElevationMm
      if (!geology.terrainIntervalsAt(cliff.floorId, q, 'host').some(span =>
        (span.topCliffId === cliff.id || span.bottomCliffId === cliff.id) && inside(span))
        || !geology.terrainIntervalsAt(cliff.floorId, q, 'excavated').some(inside)) continue
      if (root[0] < 0) left = true
      if (root[0] > 0) right = true
    }
    return left && right
  }

  function seat(course: CliffCourse, size: RockSizeMm, fit: RockFitHint): RockSeat | undefined {
    let s = course.station + (fit.slide ?? 0)
    const [w, depth, h] = size
    const type = fit.archetype ?? course.archetype
    const fitted = fit.part !== undefined || fit.relief !== undefined && depth <= 2600
    for (let retry = 0; retry < 5; retry++) {
      if (cliff.closed) s = (s % length + length) % length
      else s = rockClamp(s, 0, length)
      const row = at(s), local = rise(row)
      if (local < 700 || type === 'fault-ledge' && h > local * .36) return
      const elevationMm = Math.round(Math.min(course.elevation + (fit.lift ?? 0), row.topElevationMm - h * .34))
      if (elevationMm < row.bottomElevationMm) return
      const t = fraction(row, elevationMm)
      const slope = (row.overhangMm + 4 * (2 * t - 1) * row.recessMm) / local
      const pitch = rockClamp(Math.atan(slope), -18 * ROCK_DEG, 18 * ROCK_DEG)
      const reach = Math.min(w * .39, length * .24)
      const a = railPoint(at(s - reach), elevationMm), b = railPoint(at(s + reach), elevationMm)
      const run = difference(b, a)
      const yaw = Math.atan2(-sign * run.y, sign * run.x) + course.turn * (fitted ? .16 : 1)
      const roll = fitted ? rockShallowDip(course.roll) : course.roll
      const rotation: RockRotationRad = [pitch, yaw, roll]
      const offset = (fit.relief ?? course.relief) * depth
      const anchor = advance(railPoint(row, elevationMm), row.outward, offset)
      const point = { x: Math.round(anchor.x), y: Math.round(anchor.y), elevationMm }
      const shift = terminalShift(s, point, size, rotation, type)
      if (shift) { s += shift; continue }
      if (!supported(s, point, size, rotation, type)) return
      return { point, pitch, yaw, roll }
    }
  }
  return { at, strike, seat, terminalShift, length, profile, closed: cliff.closed }
}

type Rail = ReturnType<typeof cliffRail>
export interface CliffWindow { left: number; right: number; low: number; high: number }

/** A selected mouth accent owns the window even if it is too thin to expose. */
export function visibleMouthAccent({ archetype, scaleM: [w, d, h] }: RockMassInstanceV3) {
  if (archetype !== 'overhang-brow') return true
  const [width, , height] = rockPhysicalSizeMm(archetype, [1000 * w, 1000 * d, 1000 * h])
  return height >= 700 && height >= width * .27
}

type Rect = CliffWindow
export interface CliffBay {
  left: number
  right: number
  filled: RockMassInstanceV3[]
}
const width = (r: Rect) => r.right - r.left
const height = (r: Rect) => r.high - r.low
const area = (r: Rect) => width(r) * height(r)

// Maximal empty rectangles. A cut can leave two full-height jambs and
// two full-width beds. Keep all four until containment or ranking removes
// them, so the result doesn't depend on choosing a horizontal split first.
function subtract(free: Rect[], cut: Rect) {
  const next: Rect[] = []
  function keep(r: Rect) {
    if (width(r) < 850 || height(r) < 540) return
    const encloses = (a: Rect, b: Rect) => a.left <= b.left && a.right >= b.right && a.low <= b.low && a.high >= b.high
    if (next.some(p => encloses(p, r))) return
    for (let i = next.length - 1; i >= 0; i--) if (encloses(r, next[i])) next.splice(i, 1)
    next.push(r)
  }
  for (const r of free) {
    if (cut.left >= r.right || cut.right <= r.left || cut.low >= r.high || cut.high <= r.low) {
      keep(r)
      continue
    }
    keep({ ...r, right: cut.left })
    keep({ ...r, left: cut.right })
    keep({ ...r, high: cut.low })
    keep({ ...r, low: cut.high })
  }
  return next
}

export function fitPanels(rail: Rail, course: CliffCourse, protection: RockMassProtectionIndex, attempt: RockAttempt,
  window: Rect, part: string, { bay, allowChip }: { bay?: CliffBay; allowChip?: boolean } = {}) {
  if (height(window) < 540 || width(window) < 850) return []
  const { station, elevation, size, archetype } = course
  const row = rail.at(station), axis = rail.strike(station)
  const origin = railPoint(row, (window.low + window.high) / 2)
  const half = Math.max(Math.abs(window.left), Math.abs(window.right))
  const cuts = protection.projectedCuts(origin, axis, half, Math.min(850, size[1] * .4), window.low, window.high)
  let free = [window]
  for (const cut of cuts) free = subtract(free, cut)
  // Adjacent courses overlap deliberately, but a repair should not repeat
  // the same pier. Leave the outside edges of each panel free for bonding.
  for (const rock of bay?.filled ?? []) {
    const [w, d, h] = rock.scaleM
    const [widthMm, , heightMm] = rockPhysicalSizeMm(rock.archetype, [1000 * w, 1000 * d, 1000 * h])
    const s = dot(difference(rock.positionMm, origin), axis)
    const z = rock.positionMm.elevationMm
    free = subtract(free, { left: s - widthMm * .41, right: s + widthMm * .41, low: z - heightMm * .41, high: z + heightMm * .41 })
  }
  const panels: RockMassInstanceV3[] = []
  const roll = Math.abs(Math.sin(rockShallowDip(course.roll)))
  const brow = archetype === 'overhang-brow'
  function fit(r: Rect) {
    const available = height(r) - 30
    // Only a single mouth-specific accent may use a sliver at a crown.
    const chip = available < 960
    if (chip && !allowChip) return
    const slide = (r.left + r.right) / 2
    // Narrow gaps belong to the bay containing their centre. This keeps
    // two overlapping windows from independently filling the same slot.
    if (bay && width(r) < size[0] * .4 && (station + slide < bay.left || station + slide >= bay.right)) return
    const lift = (r.low + r.high) / 2 - elevation
    const target = rail.at(station + slide)
    const t = fraction(target, elevation + lift)
    const slope = Math.abs(target.overhangMm + 4 * (2 * t - 1) * target.recessMm) / rise(target)
    const w = Math.min(size[0], width(r) - 35, available * (chip ? 1.85 : brow ? 2.5 : 3.1))
    const d = Math.min(size[1], 2400, w * .46, available * .68)
    const reach = w * .34, s = station + slide, z = elevation + lift
    const direction = unit(difference(railPoint(rail.at(s + reach), z), railPoint(rail.at(s - reach), z)))
    const skew = Math.abs(direction.x * axis.y - direction.y * axis.x) + .02
    for (const factor of [1, .84, .66]) {
      const depth = d * factor
      const h = Math.min(size[2], available - w * roll - depth * slope) * factor
      const span = (w - h * roll - depth * skew) * factor
      if (span < 820 || h < 450 || span > h * 3.3) continue
      for (const relief of chip ? [-.10, -.22] : [.05, -.12, -.24, .16]) {
        const rock = attempt([span, Math.min(depth, span * .53), Math.min(h, span * 5.5)],
          { slide, lift, relief, archetype, part: part + ':' + panels.length })
        if (rock) return rock
      }
    }
  }
  // Re-rank by connected, still uncovered area after each accepted panel.
  // Only the local course participates, so a distant edit can't move it.
  // A tall intact pier can carry the full bedding height. Prefer it to
  // a comparably sized strip across the foot of the same opening.
  const score = (r: Rect) => area(r) * (size[2] > size[0] && height(r) > width(r) ? 1.24 : 1)
  while (panels.length < (bay ? 2 : 1) && free.length) {
    free.sort((a, b) => score(b) - score(a) || a.left - b.left || a.low - b.low)
    const r = free.shift()!
    const rock = fit(r)
    if (!rock) continue
    panels.push(rock)
    const [w, d, h] = rock.scaleM
    const halfSpan = extent([w * 1000, d * 1000, h * 1000], rock.rotationRad, axis)
    const s = dot(difference(rock.positionMm, origin), axis)
    free = subtract(free, { left: s - halfSpan, right: s + halfSpan,
      low: rock.proxyMm.minElevationMm, high: rock.proxyMm.maxElevationMm })
  }
  return panels
}

export function fitCourse(rail: Rail, course: CliffCourse, protection: RockMassProtectionIndex, attempt: RockAttempt, bay: CliffBay) {
  const { size, station, elevation, archetype } = course
  const [w, d, h] = size
  const full = attempt(size) ?? attempt(size, { relief: -.10 }) ?? attempt(size, { relief: -.22 })
  if (full) return [full]
  if (archetype === 'fault-ledge' || archetype === 'overhang-brow') {
    for (const factor of [.79, .56, .38]) {
      for (const slide of [0, -.22 * w, .22 * w]) {
        const rock = attempt([w * factor, d * factor, h * Math.sqrt(factor)], { slide, relief: -.08 })
        if (rock) return [rock]
      }
    }
    return []
  }
  // If the depth alone is obstructed, retain the joint and the whole
  // course. A rear cavity and a front walkway need opposite offsets.
  for (const depth of [2400, 1800, 1200]) {
    if (depth >= d) continue
    for (const relief of [.08, -.11, -.24]) {
      const rock = attempt([w, depth, h], { relief })
      if (rock) return [rock]
    }
  }
  const row = rail.at(station)
  return fitPanels(rail, course, protection, attempt, {
    left: rail.closed ? -w * .56 : Math.max(-station, -w * .56),
    right: rail.closed ? w * .56 : Math.min(rail.length - station, w * .56),
    low: Math.max(row.bottomElevationMm, elevation - h * .61),
    high: Math.min(row.topElevationMm, elevation + h * .61),
  }, ':panel', { bay })
}
