import type {
  BoundsMm, Id, PointMm, SpatialNormalV2, SpatialSurfaceKindV2, WorldPointMm,
} from '@sceneweave/core'
import { epsilonMm, gridCell, type Cavity, type Height, type Host } from './excavation.js'
import { stitchFacets } from './excavation-weld.js'
import { cross, difference, mixPoint, overlaps, padBounds, type FluidRingEdge } from './fluid-geometry.js'
import type { GroundPatch } from './floating.js'

export interface GeologyFacetV2 {
  a: WorldPointMm
  b: WorldPointMm
  c: WorldPointMm
  kind: SpatialSurfaceKindV2
  entityId?: Id
  spaceId?: Id
}

export interface GeologyTileV2 {
  boundsMm: BoundsMm
  facets: readonly GeologyFacetV2[]
  minElevationMm: number
  maxElevationMm: number
  castsShadow: boolean
}

interface Plane {
  value: Height
  kind: GeologyFacetV2['kind']
  cut?: Cavity
  patch?: GroundPatch
}

type Face = PointMm[]
type Line = (p: PointMm) => number

export function facetNormal({ a, b, c }: GeologyFacetV2): SpatialNormalV2 {
  const u = difference(b, a), v = difference(c, a)
  const h = b.elevationMm - a.elevationMm, k = c.elevationMm - a.elevationMm
  const x = u.y * k - h * v.y, y = h * v.x - u.x * k, z = cross(u, v)
  const length = Math.hypot(x, y, z) || 1
  return { x: x / length, y: y / length, z: z / length }
}

function centroid(points: Face): PointMm {
  let x = 0, y = 0
  for (const p of points) { x += p.x; y += p.y }
  return { x: x / points.length, y: y / points.length }
}

/** Affine split in the ground plane. Both children use the exact same
 * intersection object. The original convex face is retained on a miss. */
function split(faces: Face[], distance: Line) {
  for (let i = faces.length - 1; i >= 0; i--) {
    const face = faces[i]
    let min = Infinity, max = -Infinity
    for (const p of face) {
      const d = distance(p)
      min = Math.min(min, d)
      max = Math.max(max, d)
    }
    if (min >= -epsilonMm || max <= epsilonMm) continue
    const positive: Face = [], negative: Face = []
    for (let j = 0; j < face.length; j++) {
      const a = face[j], b = face[(j + 1) % face.length]
      const da = distance(a), db = distance(b)
      if (da >= -epsilonMm) positive.push(a)
      if (da <= epsilonMm) negative.push(a)
      if ((da > epsilonMm && db < -epsilonMm) || (db > epsilonMm && da < -epsilonMm)) {
        const vertex = mixPoint(a, b, da / (da - db))
        positive.push(vertex)
        negative.push(vertex)
      }
    }
    faces[i] = positive
    faces.push(negative)
  }
}

function worldPoint(p: PointMm, elevationMm: number): WorldPointMm {
  // The same vertex can be computed from either adjacent slope. Canonicalise
  // sub-nanometre roundoff before welding or exporting independent tiles.
  return { x: Math.round(p.x * 1e7) / 1e7, y: Math.round(p.y * 1e7) / 1e7,
    elevationMm: Math.round(elevationMm * 1e7) / 1e7 }
}

function emit(facets: GeologyFacetV2[], a: WorldPointMm, b: WorldPointMm, c: WorldPointMm,
  kind: GeologyFacetV2['kind'], entityId?: Id, spaceId?: Id) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.elevationMm - a.elevationMm
  const ex = c.x - a.x, ey = c.y - a.y, ez = c.elevationMm - a.elevationMm
  if (Math.abs(dx * ey - dy * ex) + Math.abs(dy * ez - dz * ey) + Math.abs(dz * ex - dx * ez) <= epsilonMm ** 2) return
  if (spaceId) facets.push({ a, b, c, kind, entityId, spaceId })
  else if (entityId) facets.push({ a, b, c, kind, entityId })
  else facets.push({ a, b, c, kind })
}

function skin(facets: GeologyFacetV2[], face: Face, plane: Plane, upwards: boolean, groundId?: Id) {
  const first = worldPoint(face[0], plane.value(face[0]))
  let previous = worldPoint(face[1], plane.value(face[1]))
  const id = plane.cut?.cavity.id ?? (plane.patch?.areaId ?? groundId)
  for (let i = 2; i < face.length; i++) {
    const next = worldPoint(face[i], plane.value(face[i]))
    emit(facets, first, upwards ? previous : next, upwards ? next : previous, plane.kind, id, plane.cut?.cavity.id)
    previous = next
  }
}

interface Boundary {
  edge: FluidRingEdge
  cut?: Cavity
  patch?: GroundPatch
}

function edgeAt(edge: FluidRingEdge, p: PointMm) {
  const { x, y } = edge.flow, dx = p.x - edge.startMm.x, dy = p.y - edge.startMm.y
  const along = x * dx + y * dy
  return Math.abs(x * dy - y * dx) <= 2 * epsilonMm && along >= -epsilonMm && along <= edge.lengthMm + epsilonMm
}

/** The two sides of an outline can carry different stacks of voids.
 * Only the symmetric difference of their material intervals is exposed.
 * Sampling beyond the edge also removes coincident internal walls. */
function sides(host: Host, facets: GeologyFacetV2[], face: Face, low: Plane, high: Plane, borders: Boundary[]) {
  for (let i = 0; i < face.length; i++) {
    const a = face[i], b = face[(i + 1) % face.length]
    const boundary = borders.find(entry => edgeAt(entry.edge, a) && edgeAt(entry.edge, b))
    if (!boundary) continue
    const mid = mixPoint(a, b, .5)
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    const bottom = low.value(mid), top = high.value(mid)
    if (length <= epsilonMm || top - bottom <= epsilonMm) continue
    const beyond = { x: mid.x + .0001 * (b.y - a.y) / length, y: mid.y - .0001 * (b.x - a.x) / length }
    const elevation = (bottom + top) / 2
    if (host.intervals(beyond).some(span => span.bottomElevationMm < elevation && span.topElevationMm > elevation)) continue
    if (!host.patchy && !overlaps(host.boundsMm, { ...beyond, width: 0, height: 0 })) continue
    const a0 = worldPoint(a, low.value(a)), a1 = worldPoint(a, high.value(a))
    const b0 = worldPoint(b, low.value(b)), b1 = worldPoint(b, high.value(b))
    const id = boundary.cut?.cavity.id ?? boundary.patch?.areaId
    const kind = boundary.patch?.suspendedAt(mid, top) ? 'floating-rock' : 'rock'
    emit(facets, a0, b0, b1, kind, id, boundary.cut?.cavity.id)
    emit(facets, a0, b1, a1, kind, id, boundary.cut?.cavity.id)
  }
}

function emitColumn(host: Host, facets: GeologyFacetV2[], face: Face, all: Plane[], borders: Boundary[],
  patch: GroundPatch | undefined, active: Cavity[]) {
  const p = centroid(face)
  const top = all[0].value(p)
  const base = patch ? all.find(plane => plane.patch === patch)!.value(p) : -Infinity
  const sorted = all.map(plane => ({ plane, h: plane.value(p) })).sort((a, b) => a.h - b.h)
  const levels = sorted.filter((entry, i) => !i || entry.h - sorted[i - 1].h > epsilonMm)
  let solid = !patch
  for (const [i, { plane, h }] of levels.entries()) {
    const next = levels[i + 1]
    const middle = next ? (h + next.h) / 2 : Infinity
    const above = middle > base && middle < top && !active.some(cut => cut.bottom() < middle && cut.top(p) > middle)
    if (solid !== above) {
      const actual = Math.abs(h - top) < epsilonMm ? all[0]
        : Math.abs(h - base) < epsilonMm ? all.find(item => item.patch === patch)!
        : all.find(item => item.cut && active.includes(item.cut) && Math.abs(item.value(p) - h) < epsilonMm) ?? plane
      skin(facets, face, actual, solid, actual === all[0] ? host.sample.areaAt(p)?.id : undefined)
    }
    if (above && borders.length) sides(host, facets, face, plane, next.plane, borders)
    solid = above
  }
}

/** Away from an outline the same cavities cover a whole cell. Check
 * each full arch against the floor above, and all four rock heights.
 * A disjoint cut is either buried or clear of the rock in both triangles.
 * Keep the original arch station splits for welding, but skip solving
 * equalities between planes that provably cannot intersect. */
function buriedStack(cuts: Cavity[], center: PointMm, low: number, high: number) {
  const active = cuts.filter(cut => cut.ring.contains(center)).sort((a, b) => a.bottom() - b.bottom())
  let last = -Infinity, buried = 0
  for (const { cavity, bottom } of active) {
    if (bottom() <= last + epsilonMm) return
    const rise = cavity.ceiling?.kind === 'arch' ? cavity.ceiling.riseMm : 0
    last = bottom() + cavity.clearHeightMm + rise
    if (last < low - epsilonMm) buried++
    else if (bottom() <= high + epsilonMm) return
  }
  active.length = buried
  return active
}

function cutTriangle(host: Host, facets: GeologyFacetV2[], original: Face, index: number, lower: boolean,
  patches: GroundPatch[], cuts: Cavity[], borders: Boundary[], buried?: Cavity[]) {
  const surface: Plane = { value: host.grid.plane(index, lower), kind: 'ground' }
  const faces = [original]
  for (const { edge } of borders) split(faces, p =>
    edge.flow.x * (p.y - edge.startMm.y) - edge.flow.y * (p.x - edge.startMm.x))
  for (const cut of cuts) {
    if (!cut.profile) continue
    const { min, max, nx, ny, segments } = cut.profile
    const projected = original.map(p => p.x * nx + p.y * ny)
    const step = (max - min) / segments
    // Include both end stations. The crown is clamped outside the void and
    // its continuation is used when ordering planes on the opposite jamb.
    const start = Math.max(0, Math.ceil((Math.min(...projected) - min) / step))
    const stop = Math.min(segments, Math.floor((Math.max(...projected) - min) / step))
    for (let k = start; k <= stop; k++) split(faces, p => nx * p.x + ny * p.y - (min + k * step))
  }
  for (const face of faces) {
    const p = centroid(face)
    if (buried) {
      for (const cut of buried) {
        skin(facets, face, { value: cut.bottom, kind: 'excavation-floor', cut }, true)
        skin(facets, face, { value: cut.top, kind: 'excavation-ceiling', cut }, false)
      }
      skin(facets, face, surface, true, host.sample.areaAt(p)?.id)
      continue
    }
    const patch = patches.find(patch => patch.contains(p))
    if (host.patchy && !patch) continue
    const active = cuts.filter(cut => cut.ring.contains(p))
    const planes: Plane[] = [surface]
    // Neighbouring planes split the exposed side even when that particular
    // void is absent on our side, e.g. two portals sharing one jamb.
    for (const body of patches) {
      if (body === patch || borders.some(b => b.patch === body)) {
        planes.push({ patch: body, value: host.grid.plane(index, lower, body),
          kind: body.suspendedAt(p, surface.value(p)) ? 'floating-rock' : 'rock' })
      }
    }
    for (const cut of cuts) {
      if (active.includes(cut) || borders.some(b => b.cut === cut)) {
        planes.push({ value: cut.bottom, kind: 'excavation-floor', cut }, { value: cut.top, kind: 'excavation-ceiling', cut })
      }
    }
    const pieces = [face]
    // Within one strip all heights are affine. Their equality lines are the
    // only places where a floor, crown or finite rock base changes order.
    for (let i = 0; i < planes.length; i++) for (let j = 0; j < i; j++) {
      const a = planes[i].value, b = planes[j].value
      split(pieces, q => a(q) - b(q))
    }
    for (const piece of pieces) emitColumn(host, facets, piece, planes, borders, patch, active)
  }
}

export function appendCell(host: Host, facets: GeologyFacetV2[], col: number, row: number) {
  const { point, heightAt, xs } = host.grid
  const i = row * xs.length + col
  const a = point(i), b = point(i + 1), c = point(i + xs.length), d = point(i + xs.length + 1)
  const bounds = { ...a, width: d.x - a.x, height: d.y - a.y }
  const { patches, cuts } = host.candidates(bounds)
  if (host.patchy && !patches.length) return
  const borders: Boundary[] = []
  for (const patch of patches) for (const ring of patch.rings) {
    ring.index.search(bounds, edge => { borders.push({ patch, edge }) })
  }
  for (const cut of cuts) cut.ring.index.search(bounds, edge => { borders.push({ cut, edge }) })
  if (!borders.length && !cuts.length) {
    // A cell entirely inside one patch cannot change its interval order.
    // Emit the known grid split directly, retaining the true finite base.
    const center = mixPoint(a, d, .5)
    const patch = patches.find(p => p.contains(center))
    if (host.patchy && !patch) return
    const A = worldPoint(a, heightAt(i)), B = worldPoint(b, heightAt(i + 1))
    const C = worldPoint(c, heightAt(i + xs.length)), D = worldPoint(d, heightAt(i + xs.length + 1))
    const id = host.sample.areaAt(center)?.id
    emit(facets, A, B, D, 'ground', id)
    emit(facets, A, D, C, 'ground', id)
    if (patch) {
      const kind = patch.suspendedAt(center, (A.elevationMm + D.elevationMm) / 2) ? 'floating-rock' : 'rock'
      const a0 = worldPoint(a, heightAt(i, patch)), b0 = worldPoint(b, heightAt(i + 1, patch))
      const c0 = worldPoint(c, heightAt(i + xs.length, patch)), d0 = worldPoint(d, heightAt(i + xs.length + 1, patch))
      emit(facets, a0, d0, b0, kind, patch.areaId)
      emit(facets, a0, c0, d0, kind, patch.areaId)
    }
    return
  }
  let buried: Cavity[] | undefined
  if (!host.patchy && !borders.length) {
    const A = heightAt(i), B = heightAt(i + 1), C = heightAt(i + xs.length), D = heightAt(i + xs.length + 1)
    buried = buriedStack(cuts, mixPoint(a, d, .5), Math.min(A, B, C, D), Math.max(A, B, C, D))
  }
  cutTriangle(host, facets, [a, b, d], i, false, patches, cuts, borders, buried)
  cutTriangle(host, facets, [a, d, c], i, true, patches, cuts, borders, buried)
}

export interface TileExtent {
  x: number
  y: number
  endX: number
  endY: number
  boundsMm: BoundsMm
}

export function* tileExtents(host: Host, bounds: BoundsMm) {
  const { xs, ys, step } = host.grid
  if (!overlaps(host.boundsMm, bounds)) return
  const span = Math.max(16, Math.min(32, Math.floor(16000 / step)))
  const firstX = Math.floor(gridCell(xs, bounds.x - epsilonMm) / span) * span
  const firstY = Math.floor(gridCell(ys, bounds.y - epsilonMm) / span) * span
  const lastX = gridCell(xs, bounds.x + bounds.width + epsilonMm), lastY = gridCell(ys, bounds.y + bounds.height + epsilonMm)
  for (let y = firstY; y <= lastY; y += span) for (let x = firstX; x <= lastX; x += span) {
    const endX = Math.min(x + span, xs.length - 1), endY = Math.min(y + span, ys.length - 1)
    const boundsMm = { x: xs[x], y: ys[y], width: xs[endX] - xs[x], height: ys[endY] - ys[y] }
    if (!host.patchy || host.candidates(boundsMm).patches.length) yield { x, y, endX, endY, boundsMm }
  }
}

export function* bakeTile(host: Host, extent: TileExtent): Generator<void, GeologyTileV2> {
  const { x, y, endX, endY, boundsMm } = extent
  const facets: GeologyFacetV2[] = []
  const margin = padBounds(boundsMm, host.grid.step)
  const nearCuts = host.candidates(margin)
  const split = nearCuts.cuts.length > 0 || nearCuts.patches.some(patch =>
    patch.rings.some(ring => ring.index.search(margin, () => true)))
  for (let row = y; row < endY; row++) {
    for (let col = x; col < endX; col++) appendCell(host, facets, col, row)
    if (split && (row - y) % 8 === 7) yield
  }
  if (split && facets.length) {
    const count = facets.length
    for (let j = Math.max(0, y - 1); j <= Math.min(host.grid.ys.length - 2, endY); j++) {
      for (let i = Math.max(0, x - 1); i <= Math.min(host.grid.xs.length - 2, endX); i++) {
        if (i < x || i >= endX || j < y || j >= endY) appendCell(host, facets, i, j)
      }
    }
    yield* stitchFacets(facets, count)
  }
  let castsShadow = nearCuts.cuts.length > 0
  let minElevationMm = Infinity, maxElevationMm = -Infinity
  for (const { kind, a, b, c } of facets) {
    minElevationMm = Math.min(minElevationMm, a.elevationMm, b.elevationMm, c.elevationMm)
    maxElevationMm = Math.max(maxElevationMm, a.elevationMm, b.elevationMm, c.elevationMm)
    if (castsShadow) continue
    if (kind === 'floating-rock') castsShadow = true
    if (kind !== 'ground') continue
    const u = difference(b, a), v = difference(c, a)
    const h = b.elevationMm - a.elevationMm, k = c.elevationMm - a.elevationMm
    const dx = u.y * k - h * v.y, dy = h * v.x - u.x * k, dz = cross(u, v)
    // A 35° slope can visibly shadow its neighbour.
    castsShadow = dx * dx + dy * dy > .4902905966 * dz * dz
  }
  return { boundsMm, facets, castsShadow, minElevationMm, maxElevationMm }
}
