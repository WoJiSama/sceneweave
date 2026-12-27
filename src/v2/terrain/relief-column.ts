import type { BoundsMm, PointMm } from '@sceneweave/core'
import type { GeologyFacetV2 } from './excavation-mesh.js'
import { epsilonMm, type Host, type Cavity, type BedPlane, type BedSpan } from './excavation.js'
import { centroid, emit, split, worldPoint, type Face } from './facet-clipping.js'
import { difference, mixPoint, overlaps, padBounds, pointBounds, segmentBounds } from './fluid-geometry.js'
import type { GroundPatch } from './floating.js'

interface Edge { a: PointMm; b: PointMm; nx: number; ny: number; cut?: Cavity; cliff?: string; patch?: GroundPatch }

export function hasRelief(host: Host, bounds: BoundsMm, patches: GroundPatch[]) {
  return patches.some(p => p.shell) || host.relief.index.search(bounds, () => true)
}

// The grid is only a clipping window. Each panel keeps its own affine
// equation, including where it crosses a void, a cell diagonal or a seam.
export function reliefPieces(host: Host, original: Face, bounds: BoundsMm, patches: GroundPatch[], cuts: Cavity[],
  visit: (face: Face, spans: BedSpan[], edges: Edge[]) => void, occupancyOnly = false) {
  const faces = [original], edges: Edge[] = []
  let complete = true
  function border(a: PointMm, b: PointMm, cut?: Cavity, cliff?: string, patch?: GroundPatch) {
    if (!overlaps(bounds, segmentBounds(a, b))) return
    const d = difference(b, a), l = Math.hypot(d.x, d.y)
    if (l < epsilonMm) return
    const nx = -d.y / l, ny = d.x / l
    split(faces, p => nx * (p.x - a.x) + ny * (p.y - a.y))
    if (cliff || patch || cut) edges.push({ a, b, nx, ny, cut, cliff, patch })
  }
  function tri({ a, b, c, cliffId }: GeologyFacetV2) {
    border(a, b, undefined, cliffId)
    border(b, c, undefined, cliffId)
    border(c, a, undefined, cliffId)
  }
  host.relief.projected.search(bounds, ({ a, b, cliff }) => { border(a, b, undefined, cliff) })
  for (const patch of patches) {
    for (const ring of patch.rings) ring.index.search(bounds, e => { border(e.startMm, e.endMm, undefined, undefined, patch) })
    if (patch.shell) for (const face of patch.shell.facetsIn(bounds)) {
      if (cuts.length || edges.length || !host.broad.has(face)) tri(face)
    }
  }
  for (const cut of cuts) {
    cut.ring.index.search(bounds, e => { border(e.startMm, e.endMm, cut) })
    if (!cut.profile) continue
    const { min, max, nx, ny, segments } = cut.profile
    const step = (max - min) / segments
    let lo = Infinity, hi = -Infinity
    for (const p of original) {
      const projection = p.x * nx + p.y * ny
      lo = Math.min(lo, projection)
      hi = Math.max(hi, projection)
    }
    const first = Math.max(0, Math.ceil((lo - min) / step))
    const last = Math.min(segments, Math.floor((hi - min) / step))
    for (let i = first; i <= last; i++) split(faces, p => p.x * nx + p.y * ny - min - i * step)
  }
  // A cut can follow a vertical station exactly. Its sill and crown must
  // then take precedence over the coincident projected rock edge.
  if (cuts.length && edges.length > 1) edges.sort((a, b) => Number(!!b.cut) - Number(!!a.cut))
  for (const face of faces) {
    const p = centroid(face)
    const rock = host.column(p, 'host', occupancyOnly)
    if (!rock.length) {
      complete = false
      continue
    }
    if (!cuts.length) { visit(face, rock, edges); continue }
    const active = cuts.filter(cut => cut.ring.contains(p))
    if (!active.length) { visit(face, rock, edges); continue }
    // The validated rock intervals cannot change order inside this
    // projection. Only a cavity plane can cross them or another cavity.
    const pieces = [face]
    const planes = []
    for (const span of rock) {
      if (span.bottom) planes.push(span.bottom.value)
      planes.push(span.top.value)
    }
    for (const cut of active) {
      for (const other of planes) split(pieces, q => cut.bottom() - other(q))
      for (const other of planes) split(pieces, q => cut.top(q) - other(q))
      // The crown never crosses its own floor.
      planes.push(cut.bottom, cut.top)
    }
    // No new centroid means the same oriented panel stack, including ties.
    if (pieces.length === 1) visit(face, host.excavate(p, rock), edges)
    else for (const piece of pieces) visit(piece, host.column(centroid(piece)), edges)
  }
  // A horizontal section may collapse a full triangle only when the visitor
  // saw every piece, including any empty gap between overlapping ledges.
  return complete
}

function onEdge({ a, b, nx, ny }: Edge, p: PointMm) {
  if (Math.abs((p.x - a.x) * nx + (p.y - a.y) * ny) > 3e-6) return false
  return p.x >= Math.min(a.x, b.x) - 1e-5 && p.x <= Math.max(a.x, b.x) + 1e-5 &&
    p.y >= Math.min(a.y, b.y) - 1e-5 && p.y <= Math.max(a.y, b.y) + 1e-5
}

// Both the taper and the vertical seam must use the same coastal knot.
// Rounding a clipped copy (especially on a steep bevel) can put it on
// the other side of a weld bucket.
function lift(host: Host, p: PointMm, plane: BedPlane) {
  const f = plane.face
  if (f && (f.cliffId || f.kind === 'floating-rock')) {
    for (let i = 0; i < 3; i++) {
      const knot = i === 0 ? f.a : i === 1 ? f.b : f.c
      if (Math.abs(p.x - knot.x) <= epsilonMm && Math.abs(p.y - knot.y) <= epsilonMm &&
        (f.kind === 'floating-rock' || host.relief.rockKnots.has(knot))) return knot
    }
  }
  return worldPoint(p, plane.value(p))
}

// An exactly vertical wall has zero horizontal area. Construct it once
// from the exposed side of the symmetric difference, including T-junctions
// at the ends, adjacent shafts and vertical sections of a changing profile.
function seam(host: Host, out: GeologyFacetV2[], a: PointMm, b: PointMm, spans: BedSpan[], edge: Edge, cuts: Cavity[]) {
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  if (length < epsilonMm) return
  const m = mixPoint(a, b, .5)
  // Two folds can approach within a fraction of a micron near a pinned
  // station. Probe just outside the clipping tolerance, past one edge only.
  const step = 2 * epsilonMm / length
  const across = { x: m.x + (b.y - a.y) * step, y: m.y - (b.x - a.x) * step }
  if (!host.patchy && !overlaps(host.boundsMm, pointBounds(across))) return
  // The opposite column can lose a complete interval at the midpoint
  // when an arch or sill crosses a fold farther along this very seam.
  // Recover its uncut planes so that both sides split at that crossing.
  const other = host.column(across, 'host')
  const levels = [...spans, ...other].flatMap(s => s.bottom ? [s.bottom, s.top] : [s.top])
  const active = cuts.filter(cut => cut.ring.contains(across))
  const borders = edge.cut && !active.includes(edge.cut) ? [...active, edge.cut] : active
  for (const cut of borders) {
    levels.push({ value: cut.top, kind: 'excavation-ceiling', normal: { x: 0, y: 0, z: -1 } },
      { value: cut.bottom, kind: 'excavation-floor', normal: { x: 0, y: 0, z: 1 } })
  }
  const stations = [0, 1]
  for (let i = 0; i < levels.length; i++) for (let j = 0; j < i; j++) {
    const u = levels[i].value(a) - levels[j].value(a)
    const v = levels[i].value(b) - levels[j].value(b)
    if (u * v < 0 && Math.min(Math.abs(u), Math.abs(v)) > epsilonMm) stations.push(u / (u - v))
  }
  stations.sort((x, y) => x - y)
  for (let i = 1; i < stations.length; i++) {
    if ((stations[i] - stations[i - 1]) * length < epsilonMm) continue
    const start = mixPoint(a, b, stations[i - 1]), end = mixPoint(a, b, stations[i])
    const p = mixPoint(start, end, .5)
    const contains = (list: BedSpan[], h: number) => list.some(s =>
      h > (s.bottom?.value(p) ?? -Infinity) && h < s.top.value(p))
    levels.sort((u, v) => u.value(p) - v.value(p))
    for (let j = 1; j < levels.length; j++) {
      const low = levels[j - 1], high = levels[j]
      if (high.value(p) - low.value(p) <= epsilonMm) continue
      const h = (low.value(p) + high.value(p)) / 2
      if (!contains(spans, h) || (contains(other, h) && !active.some(cut => h > cut.bottom() && h < cut.top(p)))) continue
      const a0 = lift(host, start, low), a1 = lift(host, start, high)
      const b0 = lift(host, end, low), b1 = lift(host, end, high)
      const id = edge.cut?.cavity.id ?? edge.cliff ?? edge.patch?.areaId
      const kind = edge.patch?.suspendedAt(p, high.value(p)) ? 'floating-rock' : 'rock'
      const first = out.length
      emit(out, a0, b0, b1, kind, id, edge.cut?.cavity.id)
      emit(out, a0, b1, a1, kind, id, edge.cut?.cavity.id)
      if (edge.cliff) for (let n = first; n < out.length; n++) out[n].cliffId = edge.cliff
    }
  }
}

export function appendRelief(host: Host, facets: GeologyFacetV2[], triangle: Face, bounds: BoundsMm,
  patches: GroundPatch[], cuts: Cavity[]) {
  reliefPieces(host, triangle, padBounds(bounds, 1e-6), patches, cuts, (face, spans, edges) => {
    function draw(plane: BedPlane, up: boolean) {
      if (plane.face && host.broad.has(plane.face)) return
      const first = lift(host, face[0], plane)
      let previous = lift(host, face[1], plane)
      for (let j = 2; j < face.length; j++) {
        const before = facets.length
        const next = lift(host, face[j], plane)
        emit(facets, first, up ? previous : next, up ? next : previous, plane.kind, plane.entityId, plane.spaceId)
        if (before !== facets.length && plane.cliffId) facets[before].cliffId = plane.cliffId
        previous = next
      }
    }
    for (const span of spans) {
      draw(span.top, true)
      if (span.bottom) draw(span.bottom, false)
    }
    if (!edges.length || !spans.length) return
    for (let i = 0; i < face.length; i++) {
      const a = face[i], b = face[(i + 1) % face.length]
      for (const edge of edges) {
        if (!onEdge(edge, a) || !onEdge(edge, b)) continue
        seam(host, facets, a, b, spans, edge, cuts)
        break
      }
    }
  })
}
