import type {
  BoundsMm, Id, PointMm, SpatialSurfaceKindV2, WorldPointMm,
} from '@sceneweave/core'
import { epsilonMm, gridCell, type Cavity, type Height, type Host } from './excavation.js'
import { stitchFacets } from './excavation-weld.js'
import { mixPoint, overlaps, type FluidRingEdge } from './fluid-geometry.js'
import type { GroundPatch } from './floating.js'

export { normalOf as facetNormal } from './escarpment.js'
import { centroid, emit, split, worldPoint, type Face } from './facet-clipping.js'
import { appendRelief, hasRelief } from './relief-column.js'

export interface GeologyFacetV2 {
  cliffId?: Id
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
    const a = original[0].x * nx + original[0].y * ny
    const b = original[1].x * nx + original[1].y * ny
    const c = original[2].x * nx + original[2].y * ny
    const step = (max - min) / segments
    // Include both end stations. The crown is clamped outside the void and
    // its continuation is used when ordering planes on the opposite jamb.
    const start = Math.max(0, Math.ceil((Math.min(a, b, c) - min) / step))
    const stop = Math.min(segments, Math.floor((Math.max(a, b, c) - min) / step))
    for (let k = start; k <= stop; k++) split(faces, p => nx * p.x + ny * p.y - (min + k * step))
  }
  for (const face of faces) {
    if (buried) {
      for (const cut of buried) {
        skin(facets, face, { value: cut.bottom, kind: 'excavation-floor', cut }, true)
        skin(facets, face, { value: cut.top, kind: 'excavation-ceiling', cut }, false)
      }
      skin(facets, face, surface, true, host.sample.areaAt(centroid(face))?.id)
      continue
    }
    const p = centroid(face)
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

function groundPair(host: Host, facets: GeologyFacetV2[], a: WorldPointMm, b: WorldPointMm, c: WorldPointMm,
  d: WorldPointMm, center: PointMm, id?: Id) {
  // A triangle that rises above the waterline takes the bank material.
  // Otherwise the bed's finish extends outside the water in grid wedges.
  const ab = host.shore ? host.shore.groundFinish(center, id, Math.max(a.elevationMm, b.elevationMm, d.elevationMm)) : id
  const ac = host.shore ? host.shore.groundFinish(center, id, Math.max(a.elevationMm, d.elevationMm, c.elevationMm)) : id
  emit(facets, a, b, d, 'ground', ab)
  emit(facets, a, d, c, 'ground', ac)
}

export function appendCell(host: Host, facets: GeologyFacetV2[], col: number, row: number,
  vertex?: (index: number) => WorldPointMm) {
  const { point, heightAt, xs } = host.grid
  const i = row * xs.length + col
  const a = point(i), b = point(i + 1), c = point(i + xs.length), d = point(i + xs.length + 1)
  const bounds = { ...a, width: d.x - a.x, height: d.y - a.y }
  const { patches, cuts } = host.candidates(bounds)
  const panel = host.relief.panels.length && host.relief.index.search(bounds, () => true)
  if (host.patchy && !patches.length && !panel) return
  const borders: Boundary[] = []
  for (const patch of patches) for (const ring of patch.rings) {
    ring.index.search(bounds, edge => { borders.push({ patch, edge }) })
  }
  for (const cut of cuts) cut.ring.index.search(bounds, edge => { borders.push({ cut, edge }) })
  if (panel || patches.some(p => p.shell && (borders.length || cuts.length ||
      !host.intact.has(p) && p.shell.facetsIn(bounds).some(f => !host.broad.has(f))))) {
    appendRelief(host, facets, [a, b, d], bounds, patches, cuts)
    appendRelief(host, facets, [a, d, c], bounds, patches, cuts)
    return
  }
  if (!borders.length && !cuts.length) {
    // A cell entirely inside one patch cannot change its interval order.
    // Emit the known grid split directly, retaining the true finite base.
    const center = mixPoint(a, d, .5)
    const patch = patches.find(p => p.contains(center))
    if (host.patchy && !patch) return
    const A = vertex ? vertex(i) : worldPoint(a, heightAt(i))
    const B = vertex ? vertex(i + 1) : worldPoint(b, heightAt(i + 1))
    const C = vertex ? vertex(i + xs.length) : worldPoint(c, heightAt(i + xs.length))
    const D = vertex ? vertex(i + xs.length + 1) : worldPoint(d, heightAt(i + xs.length + 1))
    groundPair(host, facets, A, B, C, D, center, host.sample.areaAt(center)?.id)
    if (patch && !patch.shell) {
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
    if (!host.patchy || host.candidates(boundsMm).patches.length || host.relief.index.search(boundsMm, () => true)) yield { x, y, endX, endY, boundsMm }
  }
}

// Both neighbours clip the same one-cell halo. Cache the original triangles
// only, before either tile splits its seams. Merged interiors never enter it.
const bordersByHost = new WeakMap<Host, Map<number, GeologyFacetV2[]>>()

// A whole tile clear of panels, patches and cuts needs only two rows of
// grid vertices. Keep the same diagonal, order and shoreline treatment as
// appendCell, including partial cells along the boundary of the heightfield.
function regularTile(host: Host, extent: TileExtent, uniformFinish: boolean): GeologyTileV2 {
  const { x, y, endX, endY, boundsMm } = extent
  const { grid } = host
  const stride = grid.xs.length
  const facets: GeologyFacetV2[] = []
  const owner = uniformFinish ? host.sample.areaAt(boundsMm)?.id : undefined
  const row: WorldPointMm[] = []
  let minElevationMm = Infinity, maxElevationMm = -Infinity, castsShadow = false
  function vertex(i: number) {
    const p = worldPoint(grid.point(i), grid.heightAt(i))
    minElevationMm = Math.min(minElevationMm, p.elevationMm)
    maxElevationMm = Math.max(maxElevationMm, p.elevationMm)
    return p
  }
  for (let i = x; i <= endX; i++) row.push(vertex(y * stride + i))
  for (let j = y; j < endY; j++) {
    let a = row[0]
    row[0] = vertex((j + 1) * stride + x)
    for (let i = x; i < endX; i++) {
      const b = row[i - x + 1], c = row[i - x]
      const d = vertex((j + 1) * stride + i + 1)
      row[i - x + 1] = d
      const center = uniformFinish && !host.shore ? boundsMm :
        mixPoint(grid.point(j * stride + i), grid.point((j + 1) * stride + i + 1), .5)
      groundPair(host, facets, a, b, c, d, center, uniformFinish ? owner : host.sample.areaAt(center)?.id)
      if (!castsShadow && (a.elevationMm !== d.elevationMm || a.elevationMm !== b.elevationMm || a.elevationMm !== c.elevationMm)) {
        castsShadow = steep(a, b, d) || steep(a, d, c)
      }
      a = b
    }
  }
  return { boundsMm, facets, castsShadow, minElevationMm, maxElevationMm }
}

function steep(a: WorldPointMm, b: WorldPointMm, c: WorldPointMm) {
  const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - a.x, vy = c.y - a.y
  const h = b.elevationMm - a.elevationMm, k = c.elevationMm - a.elevationMm
  const dx = uy * k - h * vy, dy = h * vx - ux * k, dz = ux * vy - uy * vx
  // A 35° slope can visibly shadow its neighbour.
  return dx * dx + dy * dy > .4902905966 * dz * dz
}

export function* bakeTile(host: Host, extent: TileExtent, margin: BoundsMm, nearCuts: ReturnType<Host['candidates']>,
  uniformFinish: boolean): Generator<void, GeologyTileV2> {
  const { x, y, endX, endY, boundsMm } = extent
  const facets: GeologyFacetV2[] = []
  const complex = hasRelief(host, margin, nearCuts.patches)
  const split = complex || nearCuts.cuts.length > 0 || nearCuts.patches.some(patch =>
    patch.rings.some(ring => ring.index.search(margin, () => true)))
  if (!split && !host.patchy) return regularTile(host, extent, uniformFinish)
  // Inside the loft no part of the 2.5D grid contributes to a column.
  // Group clipping windows there, keeping a single-cell tile halo so a
  // neighbour can still be baked (or queried) entirely independently.
  const coarse = !host.patchy && complex
  const span = 4, width = endX - x
  const merged = coarse ? new Uint8Array(width * (endY - y)) : undefined
  const { grid } = host
  const stride = grid.xs.length
  const offset = (y - 1) * stride + x - 1
  const vertices: WorldPointMm[] = new Array((endY - y + 3) * (width + 3))
  function vertex(index: number) {
    const i = index - offset
    const slot = Math.floor(i / stride) * (width + 3) + i % stride
    return vertices[slot] ??= worldPoint(grid.point(index), grid.heightAt(index))
  }
  const borders = bordersByHost.get(host) ?? new Map<number, GeologyFacetV2[]>()
  if (split) bordersByHost.set(host, borders)
  function border(col: number, row: number) {
    const key = row * stride + col
    const existing = borders.get(key)
    if (existing) {
      borders.delete(key)
      for (const face of existing) facets.push(face)
      return
    }
    const start = facets.length
    appendCell(host, facets, col, row, vertex)
    if (borders.size >= 4096) borders.delete(borders.keys().next().value!)
    borders.set(key, facets.slice(start))
  }
  for (let row = y; row < endY; row++) {
    for (let col = x; col < endX; col++) {
      if (merged && row > y && col > x) {
        const i = (row - y) * width + col - x
        if (merged[i]) continue
        if (row + span < endY && col + span < endX &&
            !(merged[i + 1] || merged[i + 2] || merged[i + 3])) {
          const { xs, ys } = host.grid
          const a = { x: xs[col], y: ys[row] }, d = { x: xs[col + span], y: ys[row + span] }
          const b = { ...a, width: d.x - a.x, height: d.y - a.y }
          if (host.relief.interior(b)) {
            for (let j = i; j < i + width * span; j += width) merged.fill(1, j, j + span)
            appendRelief(host, facets, [a, { x: d.x, y: a.y }, d, { x: a.x, y: d.y }], b, [], host.candidates(b).cuts)
            continue
          }
        }
      }
      if (split && (row === y || col === x || row === endY - 1 || col === endX - 1)) border(col, row)
      else appendCell(host, facets, col, row, vertex)
    }
    if (split && (row - y) % 8 === 7) yield
  }
  if (split && facets.length) {
    const count = facets.length
    for (let j = Math.max(0, y - 1); j <= Math.min(host.grid.ys.length - 2, endY); j++) {
      for (let i = Math.max(0, x - 1); i <= Math.min(host.grid.xs.length - 2, endX); i++) {
        if (i < x || i >= endX || j < y || j >= endY) border(i, j)
      }
    }
    if (complex) host.broadIndex.search(margin, face => { facets.push(face) })
    yield* stitchFacets(facets, count)
  }
  let castsShadow = complex || nearCuts.cuts.length > 0
  let minElevationMm = Infinity, maxElevationMm = -Infinity
  for (const { kind, a, b, c } of facets) {
    minElevationMm = Math.min(minElevationMm, a.elevationMm, b.elevationMm, c.elevationMm)
    maxElevationMm = Math.max(maxElevationMm, a.elevationMm, b.elevationMm, c.elevationMm)
    if (castsShadow) continue
    if (kind === 'floating-rock') castsShadow = true
    if (kind !== 'ground') continue
    castsShadow = steep(a, b, c)
  }
  return { boundsMm, facets, castsShadow, minElevationMm, maxElevationMm }
}
