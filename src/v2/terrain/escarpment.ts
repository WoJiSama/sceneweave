import earcut from 'earcut'
import { finishTerrain } from './steps.js'
import {
  createEscarpmentProfile, escarpmentCourses, escarpmentMeshStations, escarpmentReachMm, escarpmentSeed,
  type BoundsMm, type EscarpmentV2, type PointMm, type SpatialNormalV2, type WorldPointMm,
} from '@sceneweave/core'
import { advance, cross, difference, dot, mix, pointBounds, segmentBounds, spatialIndex } from './fluid-geometry.js'
import type { GeologyFacetV2 } from './excavation-mesh.js'

export function triangleBounds({ a, b, c }: GeologyFacetV2): BoundsMm {
  const x = Math.min(a.x, b.x, c.x), y = Math.min(a.y, b.y, c.y)
  return { x, y, width: Math.max(a.x, b.x, c.x) - x, height: Math.max(a.y, b.y, c.y) - y }
}

export function normalOf(face: GeologyFacetV2): SpatialNormalV2 {
  const { a, b, c } = face
  const u = difference(b, a), v = difference(c, a)
  const h = b.elevationMm - a.elevationMm, k = c.elevationMm - a.elevationMm
  const x = u.y * k - h * v.y, y = h * v.x - u.x * k, z = cross(u, v)
  const length = Math.hypot(x, y, z) || 1
  return { x: x / length, y: y / length, z: z / length }
}

export function heightOn({ a, b, c }: GeologyFacetV2) {
  const ab = difference(b, a), ac = difference(c, a)
  const det = cross(ab, ac)
  const dh = b.elevationMm - a.elevationMm, dk = c.elevationMm - a.elevationMm
  const dx = (dh * ac.y - dk * ab.y) / det, dy = (dk * ab.x - dh * ac.x) / det
  return (p: PointMm) => a.elevationMm + dx * (p.x - a.x) + dy * (p.y - a.y)
}

export type Panel = ReturnType<typeof panel>
function panel(face: GeologyFacetV2) {
  const normal = normalOf(face)
  const { a, b, c } = face
  const bounds = triangleBounds(face)
  const sign = Math.sign(normal.z)
  function edge(u: PointMm, v: PointMm) {
    const dx = sign * (v.x - u.x), dy = sign * (v.y - u.y)
    return (p: PointMm) => dx * (p.y - u.y) - dy * (p.x - u.x)
  }
  const ab = edge(a, b), bc = edge(b, c), ca = edge(c, a)
  return { face, normal, bounds, level: sign ? heightOn(face) : undefined,
    covers: (p: PointMm) => sign !== 0 && ab(p) >= -1e-6 && bc(p) >= -1e-6 && ca(p) >= -1e-6 }
}

type Profile = ReturnType<typeof createEscarpmentProfile>
interface Joint { t: number; order: number; offset: number }
const exactProfile: Joint[] = [0, .12, .36, .5, .74, .91, 1].map(t => ({ t, order: t, offset: 0 }))

// Share the large-scale dip and course boundaries over a whole ridge.
// Only the block tilt changes at every station. Interior points on the
// resulting triangles are affine, including along a vertical guide.
function rockCourses(profile: Profile, ridges: number, s: number, h: number, span: number, reach: number, scale: number, betweenControls: boolean): Joint[] {
  const { lengthMm, seed } = profile
  if (seed === undefined || !scale) return exactProfile
  const count = escarpmentCourses(h), step = h / count
  const amplitude = Math.floor(Math.min(650, h * .022, span * (betweenControls ? .24 : .14), reach * .45))
  const u = s * ridges / lengthMm, index = Math.min(ridges - 1, Math.floor(u))
  const key = (distance: number) => escarpmentSeed([profile.at(distance).pointMm], seed)
  const left = key(lengthMm * index / ridges), right = key(lengthMm * (index + 1) / ridges)
  const ridge = mix(.64 + .36 * left / 0xffffffff, -.64 - .36 * right / 0xffffffff, u - index)
    * ((index + (seed & 1)) % 2 ? -1 : 1)
  const block = key(s), tilt = block / 0xffffffff * 2 - 1
  const group = u - index < .5 ? left : right
  // Shared slip across each group, with a small differential dip. No
  // independent displacement field at the triangle corners.
  const slip = (j: number) => ((group >>> (j % 8 * 4)) & 15) / 7.5 - 1
  const drift = Math.max(step * .04, Math.min(step * .13, (step - 2500) / 2, (6000 - step) / 2))
  const courses = [{ t: 0, order: 0, offset: 0 }]
  for (let j = 1; j < count; j++) {
    const order = j / count
    const z = step < 2 ? j * step : Math.round(j * step + drift * (.8 * slip(j) + .2 * tilt))
    const t = z / h
    const offset = Math.round(amplitude * (.48 * ridge + .22 * tilt + .3 * slip(j + 1)))
    // One of five eligible boundaries, clustered at the ridge. Split a
    // short riser around the same plane and keep both lips in the envelope.
    if (amplitude >= 90 && step >= 2000 && (group + j) % 5 === 0) {
      const rise = 450 + (group >>> 9) % 651
      const limit = Math.min(550, 2 * amplitude, Math.floor(.95 * rise))
      let run = 180 + (group >>> 16) % (limit - 179)
      let low = Math.max(-amplitude, Math.min(amplitude - run, offset - Math.round(run / 2)))
      // Cut a shallow cleft into the sheltered side of a tall course.
      // Keep the outer lip at or behind its old position. The shared
      // loft carries the fracture through covered faces and is clipped
      // by the same excavation planes for rendering and collision.
      if (count >= 5) {
        const lip = low + run
        const bite = Math.round(Math.min(240, amplitude * (.32 + .16 * tilt)))
        low = Math.max(-amplitude, lip - limit, Math.min(low - bite, -Math.round(.55 * amplitude)))
        run = Math.min(limit, lip - low, run + bite)
      }
      const outward = (group & 1) === 0
      courses.push({ t, order, offset: outward ? low : low + run },
        { t: (z + rise) / h, order: (j + .25) / count, offset: outward ? low + run : low })
    } else courses.push({ t, order, offset })
  }
  courses.push({ t: 1, order: 1, offset: 0 })
  if (scale !== 1) for (const joint of courses) joint.offset = Math.round(joint.offset * scale)
  return courses
}

// Cut the edges of one triangle by the other's plane, then test in the
// dominant projection. This also handles vertical and coplanar panels.
function cutsFace(edge: GeologyFacetV2, { face, normal: n }: Panel) {
  const eps = 1e-6
  const { a, b, c } = face
  const distance = (p: WorldPointMm) =>
    (p.x - a.x) * n.x + (p.y - a.y) * n.y + (p.elevationMm - a.elevationMm) * n.z
  const project = (p: WorldPointMm) => Math.abs(n.z) >= Math.max(Math.abs(n.x), Math.abs(n.y)) ? p
    : { x: Math.abs(n.x) > Math.abs(n.y) ? p.y : p.x, y: p.elevationMm }
  // Most pairs share an endpoint or lie on the same side of the plane.
  // Project a triangle only when an eligible segment reaches its plane.
  let tri: PointMm[] | undefined, side = 0
  for (let i = 0; i < 3; i++) {
    const u = i === 0 ? edge.a : i === 1 ? edge.b : edge.c
    const v = i === 0 ? edge.b : i === 1 ? edge.c : edge.a
    if (u === a || u === b || u === c || v === a || v === b || v === c) continue
    const du = distance(u), dv = distance(v)
    if (Math.min(du, dv) > eps || Math.max(du, dv) < -eps) continue
    if (!tri) {
      tri = [project(a), project(b), project(c)]
      side = Math.sign(cross(difference(tri[1], tri[0]), difference(tri[2], tri[0])))
    }
    let lo = 0, hi = 1
    if (Math.max(Math.abs(du), Math.abs(dv)) > eps) lo = hi = Math.max(0, Math.min(1, du / (du - dv)))
    const p = project(u), q = project(v)
    for (let k = 0; k < 3; k++) {
      const start = tri[k], d = difference(tri[(k + 1) % 3], start)
      const x = side * cross(d, difference(p, start)), y = side * cross(d, difference(q, start))
      if (x < 0 && y < 0) { hi = -1; break }
      if (x < 0) lo = Math.max(lo, x / (x - y))
      if (y < 0) hi = Math.min(hi, x / (x - y))
    }
    if (lo <= hi + 1e-10) return true
  }
  return false
}

function crossingPanels(panels: Panel[], movable: Map<WorldPointMm, number>, failed: Set<number>) {
  const index = spatialIndex(panels, p => p.bounds)
  for (const p of panels) {
    const { a, b, c } = p.face
    if (!movable.has(a) && !movable.has(b) && !movable.has(c)) continue
    const lo = Math.min(a.elevationMm, b.elevationMm, c.elevationMm)
    const hi = Math.max(a.elevationMm, b.elevationMm, c.elevationMm)
    index.search(p.bounds, q => {
      const { a: u, b: v, c: w } = q.face
      if (p === q || Math.min(u.elevationMm, v.elevationMm, w.elevationMm) > hi
        || Math.max(u.elevationMm, v.elevationMm, w.elevationMm) < lo) return
      if (!cutsFace(p.face, q) && !cutsFace(q.face, p)) return
      for (const vertex of [a, b, c, u, v, w]) {
        const i = movable.get(vertex)
        if (i !== undefined) failed.add(i)
      }
    })
  }
}

interface RockColumn {
  pointMm: PointMm
  rock: WorldPointMm[]
  joints: Joint[]
}

// Station order is piecewise linear in normalized height. Test the union
// of the breakpoints, even where the opposite column has no matching step.
function advances(a: RockColumn, b: RockColumn) {
  const travel = difference(b.pointMm, a.pointMm)
  const limit = .26 * Math.hypot(travel.x, travel.y)
  function at(row: RockColumn, i: number, t: number) {
    const p = row.rock[i], q = row.rock[i + 1]
    const u = row.joints[i], v = row.joints[i + 1]
    const f = (t - u.t) / (v.t - u.t)
    return { x: mix(p.x, q.x, f), y: mix(p.y, q.y, f), offset: mix(u.offset, v.offset, f) }
  }
  let l = 0, r = 0, t = 0
  for (;;) {
    const p = at(a, l, t), q = at(b, r, t)
    if (dot(difference(q, p), travel) <= 0 || Math.abs(q.offset - p.offset) > limit) return false
    if (t === 1) return true
    t = Math.min(a.joints[l + 1].t, b.joints[r + 1].t)
    if (t === 1) continue
    if (a.joints[l + 1].t === t) l++
    if (b.joints[r + 1].t === t) r++
  }
}

// The guide follows canvas coordinates. Travel from low ground over the
// face to high ground. Its signed projection may reverse several times.
// Each turn creates an independent bottom/top pair in the same column.
function loft(cliff: EscarpmentV2, sample: (p: PointMm) => number, infill = true): { panels: Panel[]; boundary: BoundsMm[] } {
  const profile = createEscarpmentProfile(cliff)
  const end = profile.lengthMm
  const stations = escarpmentMeshStations(profile, cliff.stations)
  const control = (s: number) => cliff.stations.some(st => Math.abs(st.distanceMm - s) <= .5)
  const pinned = (s: number) => control(s === end && cliff.closed ? 0 : s) || !cliff.closed && (s === 0 || s === end)
  const distances = [stations[0]]
  // Fill even short spans between pinned sections. Keep existing sampled
  // joints on long runs and avoid tiny slivers either side of a control.
  for (let i = 1; i < stations.length; i++) {
    const a = stations[i - 1], b = stations[i], width = b - a
    if (infill && cliff.seed !== undefined && cliff.stations.length > 1 &&
        width >= Math.max(900, end / 1024) && (width > 3600 || pinned(a) && pinned(b))) {
      const key = escarpmentSeed([profile.at(a).pointMm, profile.at(b).pointMm], cliff.seed)
      distances.push(Math.round(a + width * (.43 + (key % 15) / 100)))
    }
    distances.push(b)
  }
  const highLeft = cliff.highSide === 'left'
  const closed = cliff.closed && distances.length >= 4
  const highInside = closed && (cliff.guideMm.reduce((v, a, i, pts) => v + cross(a, pts[(i + 1) % pts.length]), 0) < 0) === highLeft
  // An even number of alternating ridge slopes closes with the same sign.
  let ridges = Math.max(1, Math.round(end / 11500), Math.ceil(end / 16000))
  if (closed && ridges % 2) ridges++
  const columns = distances.map((s, i) => {
    const { pointMm, outward, offsetMm, overhangMm, recessMm, bottomElevationMm: foot, topElevationMm: top } = profile.at(s)
    const h = top - foot
    const reach = escarpmentReachMm(h, end)
    const place = (d: number, level?: number) => {
      const p = advance(pointMm, outward, d + offsetMm)
      return { ...p, elevationMm: level ?? sample(p) }
    }
    const low = place(Math.max(0, overhangMm) + Math.min(reach, 2100))
    const back = Math.min(0, overhangMm) - Math.max(0, recessMm)
    const bench = place(back - .55 * reach, top), high = place(back - reach)
    const prev = distances[i - 1] ?? distances.at(-2)! - end
    const next = distances[i + 1] ?? end + distances[1]
    const span = Math.min(s - prev, next - s)
    // The foot and crest always follow the authored profile. An isolated
    // interior joint can use nearly the full .26 advance budget because
    // both neighbouring offsets are exactly zero.
    const fixed = pinned(s)
    const betweenControls = i > 0 && i + 1 < distances.length && pinned(prev) && pinned(next)
    function row(scale: number) {
      const joints = fixed && recessMm ? exactProfile : rockCourses(profile, ridges, s, h, fixed ? 0 : span, reach, scale, betweenControls)
      const rock = joints.map(({ t, offset }) => place(t * overhangMm - 4 * t * (1 - t) * recessMm + offset, mix(foot, top, t)))
      return { pointMm, low, high, bench, rock, joints, foot: rock[0], crest: rock.at(-1)! }
    }
    return { row, fixed }
  })
  const scales = columns.map(() => 1)
  for (;;) {
    const failed = new Set<number>()
    const movable = new Map<WorldPointMm, number>()
    const rows = columns.map(({ row, fixed }, i) => {
      const r = row(scales[i])
      for (let j = 1; j < r.rock.length; j++) {
        if (r.rock[j].elevationMm <= r.rock[j - 1].elevationMm) failed.add(i)
        if (cliff.seed !== undefined && !fixed && scales[i] && j + 1 < r.rock.length) movable.set(r.rock[j], i)
      }
      return r
    })
    if (closed) rows[rows.length - 1] = rows[0]
    const panels: Panel[] = [], boundary: BoundsMm[] = []
    let folded = false
    function append(a: WorldPointMm, b: WorldPointMm, c: WorldPointMm, ground = false) {
      const face: GeologyFacetV2 = { a, b: highLeft ? c : b, c: highLeft ? b : c,
        kind: ground ? 'ground' : 'rock', entityId: ground ? undefined : cliff.id, cliffId: cliff.id }
      const candidate = panel(face)
      if (ground && candidate.normal.z <= 0) folded = true
      panels.push(candidate)
    }
    function shoulder(a: WorldPointMm, b: WorldPointMm, c: WorldPointMm, d: WorldPointMm) {
      append(a, b, c, true)
      append(a, c, d, true)
    }
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1], b = rows[i]
      if (!closed || highInside) {
        shoulder(a.low, b.low, b.foot, a.foot)
        boundary.push(segmentBounds(a.low, b.low))
      }
      // Merge the two ordered profiles. A shoulder or extra course can
      // terminate at its neighbour without an unwelded T junction.
      if (cliff.seed !== undefined && !advances(a, b)) {
        failed.add(i - 1)
        failed.add(closed && i === rows.length - 1 ? 0 : i)
      }
      let l = 0, r = 0
      while (l + 1 < a.rock.length || r + 1 < b.rock.length) {
        const u = a.rock[l], v = b.rock[r]
        if ((a.joints[l + 1]?.order ?? Infinity) < (b.joints[r + 1]?.order ?? Infinity)) append(u, v, a.rock[++l])
        else append(u, v, b.rock[++r])
      }
      if (!highInside) {
        shoulder(a.crest, b.crest, b.bench, a.bench)
        shoulder(a.bench, b.bench, b.high, a.high)
        boundary.push(segmentBounds(a.high, b.high))
      }
    }
    if (folded) {
      if (distances.length > stations.length) return loft(cliff, sample, false)
      throw new Error('崖线肩部交叉，请拉开转角或减小偏移。')
    }
    if (closed) {
      const rim = rows.slice(0, -1).map(r => highInside ? r.crest : r.foot)
      const ix = earcut(rim.flatMap(p => [p.x, p.y]))
      for (let i = 0; i < ix.length; i += 3) panels.push(panel({
        a: rim[ix[i]], b: rim[ix[i + 1]], c: rim[ix[i + 2]], kind: 'ground', cliffId: cliff.id,
      }))
    } else for (const end of [rows[0], rows.at(-1)!]) {
      const cap = [end.low, ...end.rock, end.bench, end.high]
      for (let i = 1; i < cap.length; i++) boundary.push(segmentBounds(cap[i - 1], cap[i]))
    }
    if (movable.size) crossingPanels(panels, movable, failed)
    // Each retry strictly reduces a finite set of column amplitudes. The
    // last attempt uses the original authored section at just those knots.
    let retry = false
    for (const i of failed) if (scales[i] > 0) {
      scales[i] = scales[i] > .25 ? scales[i] / 2 : 0
      retry = true
    }
    if (!retry) return { panels, boundary }
  }
}

export function escarpmentPanels(...args: Parameters<typeof escarpmentPanelSteps>) {
  return finishTerrain(escarpmentPanelSteps(...args))
}

export function* escarpmentPanelSteps(cliffs: EscarpmentV2[], sample: (p: PointMm) => number) {
  const lofts = []
  for (const cliff of cliffs) {
    lofts.push(loft(cliff, sample))
    yield
  }
  const panels = lofts.flatMap(l => l.panels)
  const rockKnots = new Set<WorldPointMm>()
  // Cut each common edge once. Only the rim and a truly vertical panel
  // can expose a wall between columns. Fold lines already meet in 3D.
  const ids = new Map<WorldPointMm, number>()
  const edges = new Map<number, { a: PointMm; b: PointMm; cliff?: string; vertical: boolean }>()
  for (const { face, level } of panels) {
    const { a, b, c, cliffId } = face
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      if (face.kind === 'rock') rockKnots.add(u)
      if (u.x === v.x && u.y === v.y) continue
      if (!ids.has(u)) ids.set(u, ids.size)
      if (!ids.has(v)) ids.set(v, ids.size)
      const x = ids.get(u)!, y = ids.get(v)!, hi = Math.max(x, y)
      const key = hi * (hi + 1) / 2 + Math.min(x, y)
      const shared = edges.get(key)
      if (!shared) edges.set(key, { a: u, b: v, cliff: cliffId, vertical: !level })
      else if (!shared.vertical && level) shared.cliff = undefined
    }
  }
  if (panels.length) yield
  const projected = spatialIndex([...edges.values()], e => segmentBounds(e.a, e.b))
  const outer = spatialIndex(lofts.flatMap(l => l.boundary), b => b)
  const index = spatialIndex(panels, p => p.bounds)
  function at(p: PointMm) {
    const stack: Panel[] = []
    index.search(pointBounds(p, 1e-6), panel => {
      if (panel.covers(p)) stack.push(panel)
    })
    if (stack.length > 1) stack.sort((a, b) => a.level!(p) - b.level!(p))
    return stack
  }
  function interior(b: BoundsMm) {
    if (outer.search(b, () => true)) return false
    const p = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    return index.search(pointBounds(p), panel => panel.covers(p))
  }
  return { panels, index, at, interior, rockKnots, projected }
}
