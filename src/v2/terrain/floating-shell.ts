import earcut, { flatten } from 'earcut'
import { finishTerrain } from './steps.js'
import clipping, { type MultiPolygon, type Pair, type Polygon } from 'polygon-clipping'
import type { BoundsMm, PointMm, WorldPointMm } from '@sceneweave/core'
import type { GeologyFacetV2 } from './excavation-mesh.js'
import { stitchFacets } from './excavation-weld.js'
import { clamp01, cross, difference, mix, mixPoint, pointBounds, spatialIndex, type FluidRing } from './fluid-geometry.js'
import { normalOf } from './escarpment.js'
import { islandMorphology, type IslandRoot } from './island-morphology.js'
import { naturalNoise } from './natural-noise.js'

export interface FloatingShell {
  readonly faces: readonly GeologyFacetV2[]
  level(point: PointMm): number | undefined
  faceAt(point: PointMm): GeologyFacetV2 | undefined
  facetsIn(bounds: BoundsMm): GeologyFacetV2[]
  /** Unchanged triangles and replacement pairs use the same lifted knots. */
  readonly beforeFlips?: readonly GeologyFacetV2[]
  protect?(unsafe: (face: GeologyFacetV2) => boolean): FloatingShell
}

function open(ring: Pair[]): Pair[] {
  const first = ring[0], last = ring.at(-1)
  return last && first[0] === last[0] && first[1] === last[1] ? ring.slice(0, -1) : ring
}

function union(polygons: Polygon[]): MultiPolygon {
  let work: (Polygon | MultiPolygon)[] = polygons
  while (work.length > 32) {
    const merged: MultiPolygon[] = []
    for (let i = 0; i < work.length; i += 32) merged.push(clipping.union(work[i], ...work.slice(i + 1, i + 32)))
    work = merged
  }
  return clipping.union(work[0], ...work.slice(1))
}

const roundOffset = Array.from({ length: 16 }, (_, i) => {
  const angle = Math.PI * (i + .5) / 8
  const scale = 1 / Math.cos(Math.PI / 16)
  return { x: Math.cos(angle) * scale, y: Math.sin(angle) * scale }
})

const insetPoint = (x: number, y: number): Pair => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]

/** Erode by the union of thin boundary capsules. Convex vertices require
 * only the segment strips on their interior side. Re-entrant vertices
 * receive a small polygonal arc, including the corners of internal holes. */
function insetShape(polygon: MultiPolygon, outline: readonly FluidRing[], radius: number): MultiPolygon {
  if (!polygon.length) return []
  const fringe: Polygon[] = []
  for (const [ring, { edges }] of outline.entries()) {
    for (let i = 0; i < edges.length; i++) {
      const { startMm: a, endMm: b, outward: n, flow } = edges[i]
      const dx = n.x * radius, dy = n.y * radius
      fringe.push([[insetPoint(a.x + dx, a.y + dy), insetPoint(b.x + dx, b.y + dy),
        insetPoint(b.x - dx, b.y - dy), insetPoint(a.x - dx, a.y - dy)]])
      if (cross(edges[(i + edges.length - 1) % edges.length].flow, flow) * (ring ? -1 : 1) < -1e-10) {
        fringe.push([roundOffset.map(v => insetPoint(a.x + v.x * radius, a.y + v.y * radius))])
      }
    }
  }
  return fringe.length ? clipping.difference(polygon, union(fringe)) : polygon
}

function faceBounds({ a, b, c }: GeologyFacetV2): BoundsMm {
  const x = Math.min(a.x, b.x, c.x), y = Math.min(a.y, b.y, c.y)
  return { x, y, width: Math.max(a.x, b.x, c.x) - x, height: Math.max(a.y, b.y, c.y) - y }
}

function barycentric({ a, b, c }: GeologyFacetV2, p: PointMm) {
  const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - a.x, vy = c.y - a.y
  const x = p.x - a.x, y = p.y - a.y, area = ux * vy - uy * vx
  return [(x * vy - y * vx) / area, (ux * y - uy * x) / area]
}

type ShellShape = {
  rings: readonly FluidRing[]
  depth: number
  extent: number
  seed: number
  profile?: 'terraced' | 'rugged' | 'weathered'
  cacheScope?: string
  areaId?: string
  base(point: PointMm, thickness: number): number
  suspendedAt(point: PointMm): boolean
}

// A fresh ring map per connected band also distinguishes separate lobes.
// Terminal fans and bands split open at a neck have no flippable diagonals.
type PlanFace = GeologyFacetV2 & { band?: ReadonlyMap<string, number> }
const plans = new Map<string, readonly PlanFace[]>()
const keyOf = (p: PointMm) => p.x + '/' + p.y

function* contourPlan(rings: readonly FluidRing[], stations: readonly number[], distance: (p: PointMm) => number, scope?: string) {
  const signature = scope && JSON.stringify([scope, stations, rings.map(ring => ring.points)])
  const cached = signature && plans.get(signature)
  if (cached) {
    plans.delete(signature)
    plans.set(signature, cached)
    return cached
  }
  const planar: PlanFace[] = []
  function mesh(poly: Polygon, terminal: boolean) {
    const band = !terminal && poly.length > 1
      ? new Map(poly.flatMap((ring, i) => ring.map(([x, y]) => [keyOf({ x, y }), i] as const))) : undefined
    function emit(a: PointMm, b: PointMm, c: PointMm) {
      const area = cross(difference(b, a), difference(c, a))
      if (Math.abs(area) <= 1e-6) return
      const point = ({ x, y }: PointMm) => ({ x, y, elevationMm: 0 })
      planar.push({ a: point(a), b: point(area < 0 ? b : c), c: point(area < 0 ? c : b), kind: 'floating-rock', band })
    }
    const { vertices: flat, holes } = flatten(poly.map(open))
    const indices = earcut(flat, holes)
    let peak: { i: number; p: PointMm; d: number } | undefined
    if (terminal) {
      // Supply a discrete core vertex for each terminal component. This is
      // also the fallback for an island narrower than its first inset.
      for (let i = 0; i < indices.length; i += 3) {
        const pairs = [indices[i], indices[i + 1], indices[i + 2]]
        const p = { x: pairs.reduce((sum, k) => sum + flat[2 * k], 0) / 3,
          y: pairs.reduce((sum, k) => sum + flat[2 * k + 1], 0) / 3 }
        const d = distance(p)
        if (d > (peak?.d ?? 0)) peak = { i, p, d }
      }
    }
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = indices.slice(i, i + 3).map(k => ({ x: flat[k * 2], y: flat[k * 2 + 1] }))
      if (peak?.i === i) {
        const apex = peak.p
        emit(a, b, apex); emit(b, c, apex); emit(c, a, apex)
      } else emit(a, b, c)
    }
  }
  let inner: MultiPolygon = [rings.map(ring => ring.points.map(({ x, y }) => [x, y]))]
  for (const d of stations) {
    if (!inner.length) break
    yield
    const next = insetShape(inner, rings, d)
    yield
    for (const poly of inner) {
      const intersection = next.length && clipping.intersection(poly, next)
      if (!intersection || !intersection.length) mesh(poly, true)
      else for (const band of clipping.difference(poly, intersection)) mesh(band, false)
    }
    inner = next
  }
  for (const core of inner) mesh(core, true)

  // Earcut can discard collinear boundary vertices on one side of a band.
  // Match the edges in plan before lifting, so both faces share every knot.
  yield* stitchFacets(planar, planar.length)
  if (signature && planar.length <= 4000) {
    if (plans.size >= 32) plans.delete(plans.keys().next().value!)
    plans.set(signature, planar)
  }
  return planar
}

function quality({ a, b, c }: GeologyFacetV2) {
  const ab = Math.hypot(a.x - b.x, a.y - b.y), bc = Math.hypot(c.x - b.x, c.y - b.y)
  const ca = Math.hypot(a.x - c.x, a.y - c.y)
  const longest = Math.max(ab, bc, ca)
  const area2 = -cross(difference(b, a), difference(c, a))
  // The smallest angle lies between the two longest sides.
  return { altitude: area2 / longest, aspect: longest * longest / area2,
    sine: area2 / Math.max(ab * bc, bc * ca, ca * ab) }
}

function bend(a: GeologyFacetV2, b: GeologyFacetV2) {
  const n = normalOf(a), m = normalOf(b)
  return Math.acos(Math.max(-1, Math.min(1, n.x * m.x + n.y * m.y + n.z * m.z)))
}

// Only opposite half-edges from the same pair of rings are eligible. A
// single worst-first pass uses each triangle at most once, so replacements
// are independent and can be rolled back locally after the grid is known.
function improveBands(plan: readonly PlanFace[], faces: GeologyFacetV2[], depth: number, base: ShellShape['base']) {
  const pending = new Map<string, { i: number; tip: WorldPointMm }>()
  const candidates: { i: number; j: number; left: GeologyFacetV2; right: GeologyFacetV2; gain: number; key: string }[] = []
  const shape = faces.map(quality)
  for (const [i, f] of faces.entries()) {
    const band = plan[i].band
    if (!band || f.kind !== 'floating-rock') continue
    for (const [a, b, c] of [[f.a, f.b, f.c], [f.b, f.c, f.a], [f.c, f.a, f.b]]) {
      const u = keyOf(a), v = keyOf(b)
      const outer = band.get(u), inner = band.get(v)
      if (outer === undefined || inner === undefined || (outer === 0) === (inner === 0)) continue
      const other = pending.get(v + '|' + u)
      if (!other) { pending.set(u + '|' + v, { i, tip: c }); continue }
      const { i: j, tip: d } = other
      const g = faces[j]
      const from = band.get(keyOf(c)), to = band.get(keyOf(d))
      if (plan[j].band !== band || !((from === inner && to === outer) || (from === outer && to === inner))) continue
      const aspect = Math.max(shape[i].aspect, shape[j].aspect)
      if (aspect < 16) continue
      const left = { ...f, a: c, b: d, c: b }, right = { ...g, a: d, b: c, c: a }
      const l = quality(left), r = quality(right)
      // Both signed areas must stay negative (strictly convex quad).
      if (Math.min(l.altitude, r.altitude) <= Math.max(.01, 1.25 * Math.min(shape[i].altitude, shape[j].altitude))
        || Math.min(l.sine, r.sine) <= Math.min(shape[i].sine, shape[j].sine)
        || Math.max(l.aspect, r.aspect) >= .75 * aspect) continue
      const before = bend(f, g), after = bend(left, right)
      if (before < Math.PI / 7 || after > before * .75) continue
      // The maximum change between the two affine interpolants occurs
      // where the diagonals intersect. Recheck the actual support there.
      const ab = difference(b, a), cd = difference(d, c), ac = difference(c, a)
      const det = cross(ab, cd)
      const t = cross(ac, cd) / det, s = cross(ac, ab) / det
      const p = mixPoint(a, b, t), z = mix(c.elevationMm, d.elevationMm, s)
      const delta = Math.abs(z - mix(a.elevationMm, b.elevationMm, t))
      if (delta > Math.min(1100, depth * .06) || z < base(p, depth) - 1e-6 || z > base(p, 20) + 1e-6) continue
      const gain = aspect / Math.max(l.aspect, r.aspect) * (before - after) / (1 + delta / depth)
      candidates.push({ i, j, left, right, gain, key: outer === 0 ? u + '|' + v : v + '|' + u })
    }
  }
  if (!candidates.length) return indexedShell(faces)
  const beforeFlips = faces.slice()
  const swaps: [number, number][] = []
  candidates.sort((a, b) => b.gain - a.gain || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  for (const { i, j, left, right } of candidates) {
    if (faces[i] !== beforeFlips[i] || faces[j] !== beforeFlips[j]) continue
    swaps.push([i, j])
    faces[i] = left
    faces[j] = right
  }
  const result: FloatingShell = { ...indexedShell(faces), beforeFlips }
  result.protect = unsafe => {
    let safe: GeologyFacetV2[] | undefined
    for (const [i, j] of swaps) {
      if (!unsafe(faces[i]) && !unsafe(faces[j]) && !unsafe(beforeFlips[i]) && !unsafe(beforeFlips[j])) continue
      safe ??= faces.slice()
      safe[i] = beforeFlips[i]
      safe[j] = beforeFlips[j]
    }
    return safe ? indexedShell(safe) : result
  }
  return result
}

interface Knot { id: number; distance: number; vertex?: WorldPointMm }
interface Bisection { mid: WorldPointMm; length: number; selected: boolean }
interface Cut { u: WorldPointMm; v: WorldPointMm; edge: Bisection }

// Bisect long interior edges on both incident faces in the same order.
// No boundary, hole, collar or narrow-neck edge is split. This gives a
// terminal fan enough shared knots for more than one rock spine, even on
// a rectangular island whose inset bands have just four corners.
function refineInterior(plan: readonly PlanFace[], extent: number, knot: (p: PointMm) => Knot) {
  let faces = plan
  const budget = Math.min(2900, plan.length + 600)
  const minLength = Math.max(240, extent * .24), minOffset = extent * .29
  for (let pass = 0; pass < 3 && faces.length + 2 <= budget; pass++) {
    const candidates = new Map<number, Bisection>()
    const incident: Cut[][] = []
    function consider(i: number, u: WorldPointMm, v: WorldPointMm) {
      const length = Math.hypot(u.x - v.x, u.y - v.y)
      if (length < minLength) return
      const a = knot(u), b = knot(v)
      if (Math.min(a.distance, b.distance) < minOffset) return
      const hi = Math.max(a.id, b.id), key = hi * (hi + 1) / 2 + Math.min(a.id, b.id)
      let edge = candidates.get(key)
      if (!edge) {
        const mid = { x: (u.x + v.x) / 2, y: (u.y + v.y) / 2, elevationMm: 0 }
        candidates.set(key, edge = { length, mid, selected: true })
      }
      const cuts = incident[i] ??= []
      cuts.push({ u, v, edge })
    }
    for (let i = 0; i < faces.length; i++) {
      const { a, b, c } = faces[i]
      consider(i, a, b)
      consider(i, b, c)
      consider(i, c, a)
    }
    if (!candidates.size) break
    // Both incident faces refer to the same decision. Only a truncated
    // pass needs a global stable sort, with encounter order breaking ties.
    const limit = Math.floor((budget - faces.length) / 2)
    if (candidates.size > limit) {
      const ordered = [...candidates.values()].sort((a, b) => b.length - a.length)
      for (let i = limit; i < ordered.length; i++) ordered[i].selected = false
    }
    const result: PlanFace[] = []
    for (let i = 0; i < faces.length; i++) {
      const face = faces[i], cuts = incident[i]
      if (!cuts || !cuts.some(c => c.edge.selected)) { result.push(face); continue }
      if (cuts.length > 1) cuts.sort((p, q) => q.edge.length - p.edge.length)
      const parts = [[face.a, face.b, face.c]]
      for (const { u, v, edge: { selected, mid } } of cuts) {
        if (!selected) continue
        const index = parts.findIndex(t => t.includes(u) && t.includes(v))
        const [tri] = parts.splice(index, 1)
        const other = tri[(tri.indexOf(v) + 1) % 3]
        parts.push([u, mid, other], [mid, v, other])
      }
      for (const [a, b, c] of parts) result.push({ a, b, c, kind: 'floating-rock' })
    }
    faces = result
  }
  return faces
}

// Insert each root strictly inside a face. In the near-collinear case move
// it a few percent into that triangle instead of splitting a shared edge
// on only one side. Never mutate the cached, seed-independent plan.
function pinRoots(plan: readonly PlanFace[], roots: readonly IslandRoot[]) {
  const faces = plan.slice()
  for (const { point } of roots) {
    for (const [i, face] of faces.entries()) {
      const [u, v] = barycentric(face, point)
      if (Math.min(u, v, 1 - u - v) < -1e-9) continue
      const { a, b, c } = face
      const centre = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 }
      const tip = { ...mixPoint(point, centre, Math.min(u, v, 1 - u - v) < .015 ? .045 : 0), elevationMm: 0 }
      faces[i] = { a, b, c: tip, kind: face.kind }
      faces.push({ a: b, b: c, c: tip, kind: face.kind }, { a: c, b: a, c: tip, kind: face.kind })
      break
    }
  }
  return faces
}

export function buildFloatingShell(shape: ShellShape) {
  return finishTerrain(buildFloatingShellSteps(shape))
}

export function* buildFloatingShellSteps({ rings, depth, extent, seed, profile, areaId, cacheScope, base, suspendedAt }: ShellShape): Generator<void, FloatingShell> {
  const morphology = islandMorphology(rings, seed)
  const shallow = morphology.shallowness(depth)
  // Adjacent bands have separate point objects. Intern the exact XY pair
  // locally, sharing the coast distance, edge ID and final lifted vertex.
  const columns = new Map<number, Map<number, Knot>>()
  let nextId = 0
  function knot(p: PointMm) {
    let column = columns.get(p.x)
    if (!column) columns.set(p.x, column = new Map())
    let entry = column.get(p.y)
    if (!entry) column.set(p.y, entry = { id: nextId++, distance: morphology.distance(p) })
    return entry
  }
  const lip = Math.max(20, Math.min(380, depth * .022))
  const collar = Math.min(600, Math.max(80, extent * .045), lip * 2)
  const bands = profile === 'terraced'
    ? [[.16, .16], [.29, .17], [.42, .39], [.54, .41], [.71, .68], [1, 1]]
    : [[.19, .1], [.39, .24], [.62, .41], [.82, .68], [1, 1]]
  const leanStrength = profile === 'rugged' ? .22 : .12
  function relief(t: number) {
    let from = 0, base = 0
    for (const [station, elevation] of bands) {
      if (t <= station) return base + (elevation - base) * (t - from) / (station - from)
      from = station
      base = elevation
    }
    return 1
  }
  const stations = [collar, ...bands.slice(0, -1).map(([t]) => extent * t)].filter((d, i) => !i || d > collar)
  const original = yield* contourPlan(rings, stations, p => knot(p).distance, cacheScope)
  yield
  const bevel = (d: number) => Math.min(1, d / collar) * Math.min(depth * .045, 420)
  function originalSlope({ x, y }: PointMm, t: number) {
    const lean = naturalNoise((x + y * .31) / 11300, (y - x * .18) / 7900, seed)
    return relief(t) * (.97 - leanStrength / 2 + leanStrength * lean)
  }
  const thickness = (d: number, slope: number) => Math.min(depth, lip + bevel(d) + (depth - lip) * slope)
  // Preserve the old shell's deepest fitted station as a hard lower bound.
  // New vertices can redistribute volume laterally without spending more
  // vertical clearance. 'base' still clips each vertex to local support.
  let lowest = Infinity
  const knots = new Set<Knot>()
  for (const face of original) for (const p of [face.a, face.b, face.c]) {
    const entry = knot(p)
    if (knots.has(entry)) continue
    knots.add(entry)
    const d = entry.distance
    lowest = Math.min(lowest, base(p, thickness(d, originalSlope(p, Math.min(1, d / extent)))))
  }
  const plan = pinRoots(refineInterior(original, extent, knot), morphology.roots)
  function vertex(p: PointMm) {
    const { x, y } = p
    const entry = knot(p)
    if (entry.vertex) return entry.vertex
    const d = entry.distance, t = Math.min(1, d / extent)
    // Transfer excess lip thickness into the bevel without moving any
    // coastline or inset knot in plan. The short exposed seam follows the
    // local fracture instead of becoming a straight 380 mm fascia.
    const skin = 85 + 65 * naturalNoise(x / 3300, y / 3300, seed ^ 0x61c3)
    const recess = clamp01((lip - 180) / 170) * (lip - skin) * clamp01(1 - d / collar)
    // Scale the whole cone into the available clearance. Clipping the
    // individual peaks at a common floor would turn them into a plateau.
    const { inward, fraction } = morphology.sample(p, d)
    const blend = Math.max(0, Math.min(1, (Math.max(t, inward) - .22) / .25))
    const top = base(p, 20) + 20
    const available = Math.min(depth, top - base(p, depth))
    // A shallow plate needs extra recess beneath the primary peak. Its
    // sculpted toe is off-axis and its supporting torso is much wider.
    const shoulder = clamp01((fraction - .68) / .08)
    const apex = clamp01((fraction - .81) / .175)
    const support = .735 + .115 * shoulder - shallow * (.09 - .05 * shoulder + .09 * apex)
    const limit = Math.min(support * available, .98 * (top - lowest))
    const fitted = mix(thickness(d, originalSlope(p, t)) - recess, Math.max(20, limit * fraction), blend)
    // Broad faces meet the excavator's rounded fragments at these knots.
    // Snap the shared elevation once so both land in the same weld bucket.
    const elevationMm = Math.ceil(base(p, Math.min(depth, fitted)) * 1e5) / 1e5
    entry.vertex = { x, y, elevationMm }
    return entry.vertex
  }
  const faces: GeologyFacetV2[] = []
  for (const { a, b, c } of plan) {
    if (faces.length % 128 === 0) yield
    const p = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 }
    faces.push({ a: vertex(a), b: vertex(b), c: vertex(c), kind: suspendedAt(p) ? 'floating-rock' : 'rock', entityId: areaId })
  }
  yield
  return improveBands(plan, faces, depth, base)
}

function indexedShell(faces: GeologyFacetV2[]): FloatingShell {
  const index = spatialIndex(faces, faceBounds)
  function faceAt(p: PointMm) {
    let hit: GeologyFacetV2 | undefined
    index.search(pointBounds(p, 1e-6), face => {
      const [u, v] = barycentric(face, p)
      if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) return
      hit = face
      return true
    })
    return hit
  }
  return { faces, faceAt,
    level(p) {
      const face = faceAt(p)
      if (!face) return
      const [u, v] = barycentric(face, p)
      return face.a.elevationMm + u * (face.b.elevationMm - face.a.elevationMm) + v * (face.c.elevationMm - face.a.elevationMm)
    },
    facetsIn(bounds) {
      const local: GeologyFacetV2[] = []
      index.search(bounds, face => { local.push(face) })
      return local
    },
  }
}
