import type { SpatialQueryV2, SpatialSurfaceHitV2, WorldPointMm } from '@sceneweave/core'
import { resolveWalkArrival, type TerrainBoundsM } from '@sceneweave/terrain'
import { defaultPhysics, insetCoordinate, type CharacterMotionState, type CharacterMoveIntent } from './physics.js'

const physics = defaultPhysics
const capsule = { radiusMm: physics.radius * 1000, heightMm: physics.height * 1000 }
const head = { radiusMm: capsule.radiusMm, heightMm: 2 * capsule.radiusMm }
const stepMm = physics.stepHeight * 1000
const minNormal = Math.cos(50 * Math.PI / 180)
const maxDescentMm = 1250
const margin = 1
const lift = (p: WorldPointMm, dy: number): WorldPointMm => ({ ...p, elevationMm: p.elevationMm + dy })
const terrainKinds = new Set(['ground', 'rock', 'bridge', 'stairs', 'ramp', 'floor', 'roof', 'excavation-floor'])

export function walkBounds(query: SpatialQueryV2): TerrainBoundsM {
  const { x, y, width, height } = query.boundsMm
  return { minX: x / 1000, maxX: (x + width) / 1000, minZ: y / 1000, maxZ: (y + height) / 1000 }
}

export function toMillimetres(p: { x: number; y: number; z: number }): WorldPointMm {
  return { x: Math.round(p.x * 1000), y: Math.round(p.z * 1000), elevationMm: Math.round(p.y * 1000) }
}

function inBounds(p: WorldPointMm, query: SpatialQueryV2) {
  const { x, y, width, height } = query.boundsMm
  const r = capsule.radiusMm
  return p.x >= x + r && p.x <= x + width - r && p.y >= y + r && p.y <= y + height - r
}

function walkable(hit: SpatialSurfaceHitV2 | undefined): hit is SpatialSurfaceHitV2 {
  return !!hit && hit.normal.z >= minNormal && terrainKinds.has(hit.kind)
}

export function resolveArrival(query: SpatialQueryV2, feet: WorldPointMm): CharacterMotionState | undefined {
  const support = resolveWalkArrival(query, feet, capsule)
  if (support) return { x: support.x / 1000, y: support.elevationMm / 1000, z: support.y / 1000, vy: 0, grounded: true }
}

/** Locate a safe entry near an orbit target. Prefer the requested elevation
 * to the topmost surface at the same XY, especially under overhangs. */
export function spatialSpawn(query: SpatialQueryV2, target: { x: number; y: number; z: number }, datumMm: number) {
  const { minX, maxX, minZ, maxZ } = walkBounds(query)
  const origin = toMillimetres({ x: insetCoordinate(target.x, minX, maxX, physics.radius), y: target.y,
    z: insetCoordinate(target.z, minZ, maxZ, physics.radius) })
  const seen = new Set<string>()
  function tryAt(x: number, y: number) {
    const feet = { x: Math.round(x), y: Math.round(y), elevationMm: origin.elevationMm }
    if (!inBounds(feet, query)) return
    const key = feet.x + '/' + feet.y
    if (seen.has(key)) return
    seen.add(key)
    const intervals = query.solidIntervalsAt(feet)
    const candidates = intervals.filter(span => terrainKinds.has(span.top)).map(span => span.topElevationMm)
    const priority = (n: number) => Math.min(Math.abs(n - feet.elevationMm), Math.abs(n - datumMm) + 1800)
    candidates.sort((a, b) => priority(a) - priority(b))
    for (const elevationMm of candidates) {
      const result = resolveArrival(query, { ...feet, elevationMm })
      if (result) return result
    }
  }
  const initial = tryAt(origin.x, origin.y)
  if (initial) return initial
  for (let ring = 1; ring <= 12; ring++) {
    const count = Math.min(32, ring * 8)
    for (let j = 0; j < count; j++) {
      const a = j * Math.PI * 2 / count
      const candidate = tryAt(origin.x + Math.cos(a) * ring * 750, origin.y + Math.sin(a) * ring * 750)
      if (candidate) return candidate
    }
  }
  // The camera can be focused on empty sky a long distance from the only patch.
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
    const candidate = tryAt((minX + (i + .5) * (maxX - minX) / 8) * 1000, (minZ + (j + .5) * (maxZ - minZ) / 8) * 1000)
    if (candidate) return candidate
  }
}

function soften(axis: number, delta: number, lo: number, hi: number) {
  if (!delta) return axis
  const remaining = (delta < 0 ? axis - lo : hi - axis) - capsule.radiusMm
  const fraction = Math.max(0, Math.min(1, remaining / Math.min(1400, (hi - lo) * .25)))
  // Dampen only outward velocity. A player can still slide along an edge
  // or turn back instantly, and the hard inset survives a long frame.
  const speed = .08 + .92 * fraction * fraction * (3 - 2 * fraction)
  return insetCoordinate(axis + delta * speed, lo, hi, capsule.radiusMm)
}

function travel(query: SpatialQueryV2, from: WorldPointMm, dx: number, dy: number, grounded: boolean) {
  const bounds = query.boundsMm
  const dest = {
    x: soften(from.x, dx, bounds.x, bounds.x + bounds.width),
    y: soften(from.y, dy, bounds.y, bounds.y + bounds.height),
    elevationMm: from.elevationMm,
  }
  if (dest.x === from.x && dest.y === from.y) return from
  const support = query.supportBelow(dest, { maxRiseMm: grounded ? stepMm : 0,
    maxDropMm: grounded ? maxDescentMm : Math.max(maxDescentMm, physics.jumpSpeed ** 2 * 500 / physics.gravity + maxDescentMm) })
  // No accidental drop through a patch edge into the void or the world below.
  if (!walkable(support)) return from
  const floor = support.pointMm.elevationMm
  if (grounded && floor >= from.elevationMm - stepMm) dest.elevationMm = floor
  const delta = dest.elevationMm - from.elevationMm
  const hit = query.sweepCapsule(lift(from, margin), lift(dest, margin), { ...capsule, heightMm: capsule.heightMm - margin })
  if (!hit) return dest
  if (grounded && terrainKinds.has(hit.kind)) {
    // Only the top sphere enters new space on a vertical rise. Sweeping
    // the feet again can hit the next short tread at t=0. Keep the full
    // elevated traverse so other flights, walls and masks still block.
    const high = Math.max(from.elevationMm, dest.elevationMm)
    const foot = high + stepMm + margin, top = high + capsule.heightMm
    const cap = lift(from, capsule.heightMm - head.heightMm)
    if ((delta <= 1e-6 || !query.sweepCapsule(cap, lift(cap, delta), head))
      && !query.sweepCapsule({ ...from, elevationMm: foot }, { ...dest, elevationMm: foot },
        { ...capsule, heightMm: top - foot })) return dest
  }
  const fraction = Math.max(0, hit.t - margin / Math.max(1, Math.hypot(dx, dy)))
  if (!fraction) return from
  const point = { x: from.x + (dest.x - from.x) * fraction, y: from.y + (dest.y - from.y) * fraction,
    elevationMm: from.elevationMm }
  if (grounded) {
    const landing = query.supportBelow(point, { maxRiseMm: stepMm, maxDropMm: stepMm })
    if (walkable(landing)) point.elevationMm = landing.pointMm.elevationMm
  }
  return point
}

/** Retain continuous motion inside a frame. Quantize only at the document
 * boundary so low-speed diagonal movement never sticks on an integer grid. */
export function resolveSpatialMove(state: CharacterMotionState, intent: CharacterMoveIntent, dt: number, query: SpatialQueryV2) {
  if (!Number.isFinite(dt) || dt <= 0 || (state.grounded && !intent.jump && !intent.moveX && !intent.moveZ)) return state
  dt = Math.min(dt, .25)
  const distance = physics.moveSpeed * dt * 1000 / Math.max(1, Math.hypot(intent.moveX, intent.moveZ))
  const steps = Math.max(1, Math.ceil(Math.max(dt * 45, distance * Math.hypot(intent.moveX, intent.moveZ) / (capsule.radiusMm * .5))))
  const h = dt / steps, dx = intent.moveX * distance / steps, dy = intent.moveZ * distance / steps
  let p = { x: state.x * 1000, y: state.z * 1000, elevationMm: state.y * 1000 }
  let { grounded, vy } = state
  if (intent.jump && grounded) { grounded = false; vy = physics.jumpSpeed }
  for (let i = 0; i < steps; i++) {
    // Sweep each component separately so a wall only stops the normal component.
    if (dx) p = travel(query, p, dx, 0, grounded)
    if (dy) p = travel(query, p, 0, dy, grounded)
    const support = query.supportBelow(p, { maxRiseMm: grounded ? stepMm : margin })
    const floor = support?.pointMm.elevationMm
    if (grounded && floor !== undefined && floor >= p.elevationMm - stepMm) {
      p = { ...p, elevationMm: floor }
      vy = 0
      continue
    }
    grounded = false
    const next = Math.max(-physics.maxFallSpeed, vy - physics.gravity * h)
    const delta = (vy + next) * 500 * h
    vy = next
    if (delta > 0) {
      const ceiling = query.ceilingAbove(lift(p, margin))
      const headroom = (ceiling?.pointMm.elevationMm ?? Infinity) - p.elevationMm - capsule.heightMm
      const hit = query.sweepCapsule(p, lift(p, delta), capsule)
      const allowed = Math.min(headroom, hit ? delta * hit.t - margin : delta)
      p = lift(p, Math.max(0, allowed))
      if (allowed < delta) vy = 0
    } else if (floor !== undefined && p.elevationMm + delta <= floor + margin) {
      p = { ...p, elevationMm: floor }
      vy = 0
      grounded = true
    } else {
      const hit = query.sweepCapsule(p, lift(p, delta), capsule)
      if (hit) {
        p = lift(p, Math.min(0, delta * hit.t + margin))
        vy = 0
        grounded = true
      } else if (floor !== undefined) p = lift(p, delta)
      else return state
    }
  }
  return { x: p.x / 1000, y: p.elevationMm / 1000, z: p.y / 1000, vy, grounded }
}

/** Third-person boom, shortened against the map edge and actual 3D geometry.
 * The swept sphere covers the camera's near corners at wide aspect ratios. */
export function cameraReach(query: SpatialQueryV2, aim: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number }, near: number, aspect: number, fov: number) {
  const radius = Math.max(90, Math.min(325, Math.ceil(near * 1000 * Math.hypot(1,
    Math.tan(fov * Math.PI / 360) * Math.hypot(1, aspect)) + 20)))
  const bounds = query.boundsMm
  const a = toMillimetres(aim)
  const limit = (d: number, p: number, lo: number, hi: number) => d > 0 ? (hi - radius - p) / d
    : d < 0 ? (lo + radius - p) / d : Infinity
  const reach = Math.max(0, Math.min(3800, limit(direction.x, a.x, bounds.x, bounds.x + bounds.width),
    limit(direction.z, a.y, bounds.y, bounds.y + bounds.height)))
  const b = { x: a.x + direction.x * reach, y: a.y + direction.z * reach, elevationMm: a.elevationMm + direction.y * reach }
  const ray = query.traceSegment(a, b, 'camera')
  const sweep = query.sweepCapsule(lift(a, -radius), lift(b, -radius), { radiusMm: radius, heightMm: 2 * radius })
  return Math.max(.001, Math.min(reach, ray ? ray.distanceMm - radius : Infinity,
    sweep ? sweep.distanceMm - 5 : Infinity) / 1000)
}
