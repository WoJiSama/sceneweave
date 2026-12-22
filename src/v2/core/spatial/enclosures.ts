import type {
  CapsuleMmV2, EnclosureV2, MediumIntervalV2, SpatialNormalV2, SpatialQueryOptionsV2, WorldPointMm,
} from './types.js'

type Medium = MediumIntervalV2['medium']
export interface EnclosureHitV2 {
  t: number
  entityId: string
  normal: SpatialNormalV2
}

export interface EnclosureFieldV2 {
  contains(point: WorldPointMm): boolean
  isSheltered(point: WorldPointMm): boolean
  mediumAt(point: WorldPointMm): Medium
  mediumIntervals(a: WorldPointMm, b: WorldPointMm): MediumIntervalV2[]
  traceSegment(a: WorldPointMm, b: WorldPointMm, options?: SpatialQueryOptionsV2): EnclosureHitV2 | undefined
  sweepCapsule(from: WorldPointMm, to: WorldPointMm, capsule: CapsuleMmV2, options?: SpatialQueryOptionsV2): EnclosureHitV2 | undefined
  intersectsCapsule(feet: WorldPointMm, capsule: CapsuleMmV2, options?: SpatialQueryOptionsV2): boolean
}

// All transforms operate on absolute millimetres. The local +y axis runs
// lengthwise through a vault, and +z is up. The rendering boundary swaps y/z.
function prepare(item: EnclosureV2) {
  const { shape, centerMm: { x, y }, baseElevationMm: z } = item
  const angle = item.rotationDeg * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle)
  const u = shape.kind === 'dome' ? shape.radiusMm : shape.widthMm / 2
  const v = shape.kind === 'dome' ? u : (shape.kind === 'vault' ? shape.lengthMm : shape.depthMm) / 2
  const w = shape.heightMm
  const dx = shape.kind === 'dome' ? u : Math.abs(c) * u + Math.abs(s) * v
  const dy = shape.kind === 'dome' ? v : Math.abs(s) * u + Math.abs(c) * v
  return { item, x, y, z, u, v, w, c, s, dx, dy }
}
type Solid = ReturnType<typeof prepare>
interface Crossing {
  lo: number
  hi: number
  enter: Solid
  exit: Solid
}

function inside(f: Solid, p: WorldPointMm, eps: number): boolean {
  const z = p.elevationMm - f.z, dx = p.x - f.x, dy = p.y - f.y
  if (z < -eps || z > f.w + eps || f.u + eps <= 0 || f.v + eps <= 0 || f.w + eps <= 0) return false
  const x = (f.c * dx + f.s * dy) / (f.u + eps)
  const y = (f.c * dy - f.s * dx) / (f.v + eps)
  if (Math.abs(x) > 1 + 1e-12 || Math.abs(y) > 1 + 1e-12) return false
  if (f.item.shape.kind === 'glass-pavilion') return true
  return x * x + (f.item.shape.kind === 'dome' ? y * y : 0) + (z / (f.w + eps)) ** 2 <= 1 + 1e-12
}

/** Positive tolerance expands the solid, negative tolerance erodes it. */
export function enclosureContains(item: EnclosureV2, p: WorldPointMm, epsMm = 0): boolean {
  return inside(prepare(item), p, epsMm)
}

function overlaps(f: Solid, a: WorldPointMm, b: WorldPointMm, r = 0, h = 0) {
  return Math.max(a.elevationMm, b.elevationMm) + h >= f.z && Math.min(a.elevationMm, b.elevationMm) <= f.z + f.w
    && Math.abs((a.x + b.x) * .5 - f.x) <= f.dx + r + Math.abs(a.x - b.x) * .5
    && Math.abs((a.y + b.y) * .5 - f.y) <= f.dy + r + Math.abs(a.y - b.y) * .5
}

// Keep the unclipped endpoints until after the union. An endpoint clamped
// to the eye or to the opaque hit is not a real glass boundary.
function crossing(f: Solid, a: WorldPointMm, b: WorldPointMm): Crossing | undefined {
  if (!overlaps(f, a, b)) return
  const { c, s, u, v, w, item: { shape: { kind } } } = f
  const x = (c * (a.x - f.x) + s * (a.y - f.y)) / u
  const y = (c * (a.y - f.y) - s * (a.x - f.x)) / v
  const z = (a.elevationMm - f.z) / w
  const dx = (c * (b.x - a.x) + s * (b.y - a.y)) / u
  const dy = (c * (b.y - a.y) - s * (b.x - a.x)) / v
  const dz = (b.elevationMm - a.elevationMm) / w
  let lo = -Infinity, hi = Infinity
  function slab(start: number, delta: number, min: number) {
    if (Math.abs(delta) < 1e-14) return start >= min && start <= 1
    const t0 = (min - start) / delta, t1 = (1 - start) / delta
    lo = Math.max(lo, Math.min(t0, t1))
    hi = Math.min(hi, Math.max(t0, t1))
    return lo < hi && lo <= 1 && hi >= 0
  }
  if (!slab(z, dz, 0) || (kind !== 'dome' && !slab(y, dy, -1))) return
  if (kind === 'glass-pavilion') {
    if (!slab(x, dx, -1)) return
  } else {
    // A unit sphere, or its infinite cylindrical projection in the xz plane.
    const aa = dx * dx + dz * dz + (kind === 'dome' ? dy * dy : 0)
    const ac = x * x + z * z + (kind === 'dome' ? y * y : 0) - 1
    if (aa < 1e-28) {
      if (ac > 1e-12) return
    } else {
      const ab = x * dx + z * dz + (kind === 'dome' ? y * dy : 0)
      const discriminant = ab * ab - aa * ac
      if (discriminant <= 0) return
      const r = Math.sqrt(discriminant)
      lo = Math.max(lo, (-ab - r) / aa)
      hi = Math.min(hi, (-ab + r) / aa)
    }
  }
  if (hi < 0 || lo > 1 || lo >= hi) return
  return { lo, hi, enter: f, exit: f }
}

export function enclosureInterval(item: EnclosureV2, a: WorldPointMm, b: WorldPointMm) {
  const hit = crossing(prepare(item), a, b)
  if (hit && hit.hi > 0 && hit.lo < 1) return { tEnter: Math.max(0, hit.lo), tExit: Math.min(1, hit.hi) }
}

function normalAt(f: Solid, a: WorldPointMm, b: WorldPointMm, t: number): SpatialNormalV2 {
  const dx = a.x - f.x + (b.x - a.x) * t, dy = a.y - f.y + (b.y - a.y) * t
  const u = (dx * f.c + dy * f.s) / f.u, v = (dy * f.c - dx * f.s) / f.v
  const w = (a.elevationMm - f.z + (b.elevationMm - a.elevationMm) * t) / f.w
  const kind = f.item.shape.kind
  if (kind !== 'dome' && Math.abs(v) >= 1 - 1e-9) return { x: -f.s * Math.sign(v), y: f.c * Math.sign(v), z: 0 }
  if (kind === 'glass-pavilion' && Math.abs(u) >= 1 - 1e-9) return { x: f.c * Math.sign(u), y: f.s * Math.sign(u), z: 0 }
  if (w <= 1e-9 && (kind === 'glass-pavilion' || u * u + (kind === 'dome' ? v * v : 0) < 1 - 1e-9))
    return { x: 0, y: 0, z: -1 }
  if (kind === 'glass-pavilion') return { x: 0, y: 0, z: 1 }
  const x = u / f.u, y = kind === 'dome' ? v / f.v : 0, z = w / f.w
  const length = Math.hypot(x, y, z)
  return { x: (x * f.c - y * f.s) / length, y: (x * f.s + y * f.c) / length, z: z / length }
}

function union(solids: Solid[], a: WorldPointMm, b: WorldPointMm): Crossing[] {
  const hits: Crossing[] = []
  for (const solid of solids) {
    const hit = crossing(solid, a, b)
    if (hit) hits.push(hit)
  }
  if (hits.length < 2) return hits
  hits.sort((a, b) => a.lo - b.lo || b.hi - a.hi)
  let last = hits[0], count = 1
  for (let i = 1; i < hits.length; i++) {
    const next = hits[i]
    if (next.lo > last.hi + 1e-10) hits[count++] = last = next
    else if (next.hi > last.hi) {
      last.hi = next.hi
      last.exit = next.exit
    }
  }
  hits.length = count
  return hits
}

function shellHit(sealed: Solid[], plain: Solid[], a: WorldPointMm, b: WorldPointMm, skipOrigin = false): EnclosureHitV2 | undefined {
  let first = Infinity, solid: Solid | undefined
  function consider(hit: Crossing) {
    // A vertical ray often starts exactly on a coplanar floor. Report
    // the next boundary for rays, but keep immediate contact for sweeps.
    if (hit.lo >= 0 && (!skipOrigin || hit.lo > 1e-12) && hit.lo < first) {
      first = hit.lo
      solid = hit.enter
    } else if (hit.hi >= 0 && (!skipOrigin || hit.hi > 1e-12) && hit.hi < first) {
      first = hit.hi
      solid = hit.exit
    }
  }
  for (const hit of union(sealed, a, b)) consider(hit)
  for (const f of plain) {
    const hit = crossing(f, a, b)
    if (hit) consider(hit)
  }
  if (solid && first <= 1) return { t: first, entityId: (solid as Solid).item.id, normal: normalAt(solid, a, b, first) }
}

function select(solids: Solid[], options?: SpatialQueryOptionsV2) {
  if (!options) return solids
  return solids.filter(({ item }) => item.id !== options.excludeEntityId
    && (!options.floorId || options.floorId === item.floorId)
    && (!options.spaceId || options.spaceId === item.spaceId || options.spaceId === item.id))
}

// Continuous casts along the capsule axis and its hemispherical supports.
// Cast against the UNION at each support. Shrinking every shell independently
// would close narrow intersections between two fully connected spaces.
const ring = Array.from({ length: 24 }, (_, i) => ({ x: Math.cos(i * Math.PI / 12), y: Math.sin(i * Math.PI / 12) }))

function capsuleContact(sealed: Solid[], plain: Solid[], a: WorldPointMm, b: WorldPointMm, capsule: CapsuleMmV2,
  stationary: boolean) {
  const h = capsule.heightMm, r = Math.min(h / 2, capsule.radiusMm)
  sealed = sealed.filter(f => overlaps(f, a, b, r, h))
  plain = plain.filter(f => overlaps(f, a, b, r, h))
  if (!sealed.length && !plain.length) return
  let first: EnclosureHitV2 | undefined
  const p = { ...a }, q = { ...b }
  const axis = a.elevationMm + h / 2
  function cast(x: number, y: number, z: number) {
    // A standing capsule touches the base. Horizontal motion on it is legal.
    z = Math.min(h - 0.001, Math.max(0.001, z))
    p.x = stationary ? a.x : a.x + x
    p.y = stationary ? a.y : a.y + y
    p.elevationMm = stationary ? axis : a.elevationMm + z
    q.x = b.x + x
    q.y = b.y + y
    q.elevationMm = b.elevationMm + z
    const hit = shellHit(sealed, plain, p, q)
    if (hit && (!first || hit.t < first.t)) first = hit
  }
  cast(0, 0, 0)
  cast(0, 0, h)
  cast(0, 0, h / 2)
  for (let i = 0; i < ring.length; i++) {
    const x = ring[i].x * r, y = ring[i].y * r
    cast(x, y, r)
    cast(x, y, h - r)
    cast(x, y, h / 2)
    if (!(i % 2)) {
      cast(x * Math.SQRT1_2, y * Math.SQRT1_2, r * (1 - Math.SQRT1_2))
      cast(x * Math.SQRT1_2, y * Math.SQRT1_2, h - r * (1 - Math.SQRT1_2))
    }
    if (first && stationary) break
  }
  if (!stationary && first) {
    // Refine the earliest contact in the normal direction. For flat panels
    // this converges in one step, including arbitrarily rotated pavilions.
    for (let step = 0; step < 4; step++) {
      const { normal, t } = first
      const sign = (b.x - a.x) * normal.x + (b.y - a.y) * normal.y
        + (b.elevationMm - a.elevationMm) * normal.z >= 0 ? 1 : -1
      cast(r * sign * normal.x, r * sign * normal.y, (normal.z * sign > 0 ? h - r : r) + r * sign * normal.z)
      if (first.t >= t - 1e-9) break
    }
  }
  return first
}

/** Compile only the audience-projected set. Non-sealed glass is a solid
 * surface, but never participates in containment, fog, wind or water. */
export function compileEnclosures(items: readonly EnclosureV2[], levelMm?: number): EnclosureFieldV2 {
  const sealed = items.filter(i => i.sealMedium).map(prepare)
  const plain = items.filter(i => !i.sealMedium).map(prepare)
  const contains = (p: WorldPointMm) => sealed.some(f => inside(f, p, 0))
  const outside = (elevationMm: number): Medium => levelMm !== undefined && elevationMm < levelMm ? 'water' : 'air'
  return {
    contains,
    isSheltered: contains,
    mediumAt: p => contains(p) ? 'sealed-air' : outside(p.elevationMm),
    mediumIntervals(a, b) {
      const dz = b.elevationMm - a.elevationMm
      const length = Math.hypot(b.x - a.x, b.y - a.y, dz)
      const result: MediumIntervalV2[] = []
      if (!length) return result
      const waterline = levelMm === undefined || dz === 0 ? -1 : (levelMm - a.elevationMm) / dz
      let start = 0
      function append(end: number, medium: Medium) {
        if (end <= start) return
        result.push({ medium, tEnter: start, tExit: end, lengthMm: (end - start) * length })
        start = end
      }
      function appendExterior(end: number) {
        if (waterline > start && waterline < end) append(waterline, dz > 0 ? 'water' : 'air')
        append(end, outside(a.elevationMm + dz * (start + end) / 2))
      }
      for (const { lo, hi } of union(sealed, a, b)) {
        appendExterior(Math.max(0, lo))
        append(Math.min(1, hi), 'sealed-air')
      }
      appendExterior(1)
      return result
    },
    traceSegment: (a, b, options) => shellHit(select(sealed, options), select(plain, options), a, b, true),
    sweepCapsule: (a, b, capsule, options) =>
      capsuleContact(select(sealed, options), select(plain, options), a, b, capsule, false),
    intersectsCapsule: (a, capsule, options) =>
      !!capsuleContact(select(sealed, options), select(plain, options), a, a, capsule, true),
  }
}
