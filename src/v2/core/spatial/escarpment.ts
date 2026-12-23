import { cleanPointsMm, isSimplePolylineMm, isSimpleRingMm } from '../drawing.js'
import type { PointMm } from '../world.js'
import type { EscarpmentStationV2, EscarpmentV2 } from './types.js'

export const MAX_ESCARPMENTS = 128
export const MAX_ESCARPMENT_STATIONS = 64
export const MAX_ESCARPMENT_GUIDE_POINTS = 64

type ProfileField = 'bottomElevationMm' | 'heightMm' | 'offsetMm' | 'overhangMm' | 'recessMm'
const valueAt = (station: EscarpmentStationV2, field: ProfileField) => field === 'heightMm'
  ? station.topElevationMm - station.bottomElevationMm : station[field] ?? 0

export function createEscarpmentProfile(cliff: EscarpmentV2) {
  const guide = cliff.closed ? [...cliff.guideMm, cliff.guideMm[0]] : cliff.guideMm
  const vertexDistancesMm = [0]
  const direction = cliff.highSide === 'left' ? 1 : -1
  const normals = guide.slice(1).map((b, i) => {
    const a = guide[i]
    const dx = b.x - a.x, dy = b.y - a.y
    const length = Math.hypot(dx, dy)
    vertexDistancesMm.push(vertexDistancesMm[i] + length)
    return { x: -direction * dy / length, y: direction * dx / length }
  })
  const lengthMm = vertexDistancesMm.at(-1)!
  const vertexNormals = guide.map((_, i) => {
    const first = normals[i - 1] ?? (cliff.closed ? normals.at(-1)! : normals[0])
    const last = normals[i] ?? (cliff.closed ? normals[0] : normals.at(-1)!)
    const x = first.x + last.x, y = first.y + last.y
    const length = Math.hypot(x, y)
    return length ? { x: x / length, y: y / length } : last
  })
  const stations = [...cliff.stations]
  if (cliff.closed) {
    const [a, second = a] = stations
    const b = stations.at(-1)!, beforeLast = stations.at(-2) ?? b
    const secondWrap = (stations.length > 1 ? 1 : 2) * lengthMm
    stations.unshift({ ...beforeLast, distanceMm: beforeLast.distanceMm - secondWrap },
      { ...b, distanceMm: b.distanceMm - lengthMm })
    stations.push({ ...a, distanceMm: a.distanceMm + lengthMm },
      { ...second, distanceMm: second.distanceMm + secondWrap })
  }

  function derivative(station: EscarpmentStationV2, prev: EscarpmentStationV2 | undefined,
    next: EscarpmentStationV2 | undefined, field: ProfileField) {
    const v = valueAt(station, field)
    const h0 = prev ? station.distanceMm - prev.distanceMm : 0
    const h1 = next ? next.distanceMm - station.distanceMm : 0
    const a = prev ? (v - valueAt(prev, field)) / h0 : 0
    const b = next ? (valueAt(next, field) - v) / h1 : 0
    if (!prev || !next) return prev ? a : b
    if (a * b <= 0) return 0
    const w0 = 2 * h1 + h0, w1 = h1 + 2 * h0
    return (w0 + w1) / (w0 / a + w1 / b)
  }

  function at(distanceMm: number) {
    const s = cliff.closed ? (distanceMm % lengthMm + lengthMm) % lengthMm
      : Math.max(0, Math.min(lengthMm, distanceMm))
    const i = Math.min(normals.length - 1, Math.max(0, vertexDistancesMm.findLastIndex(d => d <= s)))
    const t = (s - vertexDistancesMm[i]) / (vertexDistancesMm[i + 1] - vertexDistancesMm[i])
    const p = guide[i], q = guide[i + 1]
    const pointMm = { x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) }
    const u = vertexNormals[i], v = vertexNormals[i + 1]
    const nx = u.x + t * (v.x - u.x), ny = u.y + t * (v.y - u.y)
    const magnitude = Math.hypot(nx, ny)
    const outward = magnitude ? { x: nx / magnitude, y: ny / magnitude } : normals[i]
    // A control snapped to a guide vertex is persisted at the nearest mm.
    // Preserve exactly vertical columns instead of a sub-micron bevel.
    const atStation = stations.find(station => Math.abs(station.distanceMm - s) <= .5)
    const j = Math.max(0, stations.findLastIndex(station => station.distanceMm <= s))
    const a = stations[j], b = stations[j + 1]
    function sample(field: ProfileField) {
      if (atStation) return valueAt(atStation, field)
      const left = valueAt(a, field)
      if (!b || s <= a.distanceMm) return left
      const span = b.distanceMm - a.distanceMm
      const f = (s - a.distanceMm) / span
      const right = valueAt(b, field)
      const da = derivative(a, stations[j - 1], b, field)
      const db = derivative(b, a, stations[j + 2], field)
      const value = left * (1 + 2 * f) * (1 - f) ** 2 + right * f ** 2 * (3 - 2 * f)
        + span * f * (1 - f) * ((1 - f) * da - f * db)
      return Math.max(Math.min(left, right), Math.min(Math.max(left, right), value))
    }
    const bottomElevationMm = sample('bottomElevationMm')
    return {
      pointMm, outward, bottomElevationMm,
      topElevationMm: bottomElevationMm + sample('heightMm'),
      offsetMm: sample('offsetMm'), overhangMm: sample('overhangMm'), recessMm: sample('recessMm'),
    }
  }
  return { lengthMm, vertexDistancesMm, at, seed: cliff.seed }
}

/** A coordinate key, independent of object ids, render order and tile bounds. */
export function escarpmentSeed(guide: readonly PointMm[], seed = 0) {
  let bits = seed ^ 0x9e3779b9
  for (const p of guide) {
    bits = Math.imul(bits ^ Math.round(p.x), 0x1f123bb5)
    bits = Math.imul(bits ^ Math.round(p.y), 0x5f356495)
  }
  bits = Math.imul(bits ^ (bits >>> 16), 0x7feb352d)
  bits = Math.imul(bits ^ (bits >>> 15), 0x846ca68b)
  return (bits ^ (bits >>> 16)) >>> 0
}

/** Main courses only. A short cleavage step may terminate within a course. */
export function escarpmentCourses(heightMm: number) {
  if (heightMm < 7500) return 2
  if (heightMm < 10000) return 3
  if (heightMm <= 20000) return 4 + Math.floor((heightMm - 10000) / 5000)
  return Math.max(6, Math.min(24, Math.round(heightMm / 4500)))
}

export function validEscarpmentGuide(cliff: EscarpmentV2): boolean {
  if (!cliff.stations.length || cliff.guideMm.some(p => !Number.isSafeInteger(p.x) || !Number.isSafeInteger(p.y))) return false
  if (cliff.closed ? !isSimpleRingMm(cliff.guideMm, 1) : !isSimplePolylineMm(cliff.guideMm)) return false
  const profile = createEscarpmentProfile(cliff)
  const end = Math.round(profile.lengthMm)
  return cliff.stations.every((station, i) => station.topElevationMm > station.bottomElevationMm
    && station.distanceMm >= 0 && (cliff.closed ? station.distanceMm < end : station.distanceMm <= end)
    && (i === 0 || station.distanceMm > cliff.stations[i - 1].distanceMm))
}

export function escarpmentMeshStations(profile: ReturnType<typeof createEscarpmentProfile>, stations: readonly EscarpmentStationV2[]) {
  const { lengthMm, vertexDistancesMm } = profile
  const knots = [...vertexDistancesMm, ...stations.map(s => Math.min(s.distanceMm, lengthMm))]
    .sort((a, b) => a - b).filter((s, i, sorted) => !i || s - sorted[i - 1] > .5)
  knots[knots.length - 1] = lengthMm
  const distances = [0]
  const span = Math.max(5000, lengthMm / 256)
  for (let i = 1; i < knots.length; i++) {
    const a = knots[i - 1], b = knots[i]
    // Retain the exact old subdivisions on engineering profiles. Preserve
    // control stations even when two of them bound a very short block.
    const width = b - a
    // A single short stroke still needs an interior knot to carry relief.
    const minimum = width >= 5600 || (knots.length === 2 && width >= 2) ? 2 : 1
    const count = profile.seed === undefined ? Math.max(1, Math.ceil(width / span))
      : Math.max(minimum, Math.ceil(width / Math.max(6500, lengthMm / 256)), Math.round(width / Math.max(4400, lengthMm / 256)))
    const step = width / count
    const slack = Math.floor(Math.max(0, Math.min(step - 2800, 6500 - step, 1300)) / 2)
    for (let k = 1; k <= count; k++) {
      if (k === count) distances.push(b)
      else if (profile.seed === undefined) distances.push(a + width * k / count)
      else {
        const s = a + step * k
        const shift = escarpmentSeed([profile.at(s).pointMm], profile.seed) / 0xffffffff * 2 - 1
        distances.push(Math.round(s + slack * shift))
      }
    }
  }
  return distances
}

function profileSamples(cliff: EscarpmentV2) {
  const profile = createEscarpmentProfile(cliff)
  const distances = escarpmentMeshStations(profile, cliff.stations)
  return { lengthMm: profile.lengthMm, samples: distances.map(profile.at) }
}

function profilePoint(s: ReturnType<ReturnType<typeof createEscarpmentProfile>['at']>, distance: number) {
  return { x: s.pointMm.x + s.outward.x * distance, y: s.pointMm.y + s.outward.y * distance }
}

export function escarpmentTrace(cliff: EscarpmentV2) {
  const { samples } = profileSamples(cliff)
  return { foot: samples.map(s => profilePoint(s, s.offsetMm)), crest: samples.map(s => profilePoint(s, s.offsetMm + s.overhangMm)) }
}

export function escarpmentReachMm(heightMm: number, guideLengthMm: number) {
  return Math.max(200, Math.min(6800, .55 * heightMm, guideLengthMm * .19))
}

/** A simple strip is needed before meshing. Opposing rails can touch neither
 * themselves nor each other, and each span must preserve station ordering. */
export function escarpmentCorridor(cliff: EscarpmentV2): PointMm[][] | undefined {
  const { lengthMm, samples } = profileSamples(cliff)
  const rails = [true, false].map(isLow => samples.map(s => {
    const reach = escarpmentReachMm(s.topElevationMm - s.bottomElevationMm, lengthMm)
    const delta = isLow ? Math.max(0, s.overhangMm) + Math.min(reach, 2100)
      : Math.min(0, s.overhangMm) - s.recessMm - reach
    return profilePoint(s, s.offsetMm + delta)
  }))
  for (const rail of rails) for (let i = 1; i < rail.length; i++) {
    const a = samples[i - 1].pointMm, b = samples[i].pointMm
    const p = rail[i - 1], q = rail[i]
    if ((q.x - p.x) * (b.x - a.x) + (q.y - p.y) * (b.y - a.y) <= 0) return
  }
  if (cliff.closed) {
    const rings = rails.map(rail => cleanPointsMm(rail, true))
    if (rings.every(ring => isSimpleRingMm(ring, 1))) return rings
  } else {
    const ring = cleanPointsMm([...rails[0], ...rails[1].toReversed()], true)
    if (isSimpleRingMm(ring, 1)) return [ring]
  }
}
