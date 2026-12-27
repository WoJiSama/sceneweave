import clipping, { type MultiPolygon, type Pair, type Polygon } from 'polygon-clipping'
import type { BoundsMm, PointMm } from '@sceneweave/core'
import { epsilonMm, gridCell, type Cavity, type Host } from './excavation.js'
import type { GroundPatch } from './floating.js'
import { heightOn } from './escarpment.js'
import { reliefPieces } from './relief-column.js'
import { mixPoint } from './fluid-geometry.js'
import { joinSliceFaces } from './slice-faces.js'

// Two neighbouring triangles reach an iso-height along opposite directions.
// Canonicalizing the crossing removes roundoff-sized open contour fragments.
const snap = (n: number) => Math.round(n * 100000) / 100000
const pairs = (points: PointMm[]): Pair[] => points.map(p => [snap(p.x), snap(p.y)])

function halfSpace(vertices: PointMm[], level: (p: PointMm) => number) {
  if (!vertices.length) return vertices
  let ring: PointMm[] | undefined
  const first = level(vertices[0])
  let da = first
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i], b = vertices[(i + 1) % vertices.length]
    const db = i + 1 === vertices.length ? first : level(b)
    if (!ring && (da < 0 || db < 0)) ring = vertices.slice(0, i)
    if (ring) {
      if (da >= 0) ring.push(a)
      if (da * db < 0) ring.push(mixPoint(a, b, da / (da - db)))
    }
    da = db
  }
  return ring ?? vertices
}

/** At height h an arched tunnel is its footprint intersected with one
 * transverse strip. Find the two strip ends on the linear crown segments. */
function voidAt(cut: Cavity, h: number): MultiPolygon {
  const { cavity, ring, profile } = cut
  if (h < cut.bottom()) return []
  const shape = [pairs(ring.points)]
  if (h <= cut.bottom() + cavity.clearHeightMm) return [shape]
  if (!profile) return []
  const { nx, ny, min, max, segments } = profile
  const toPoint = (t: number, along = 0) => ({ x: t * nx - along * ny, y: t * ny + along * nx })
  const station = (k: number) => min + k * (max - min) / segments
  let a = min
  for (let i = 1; i <= segments / 2; i++) {
    const b = station(i), upper = cut.top(toPoint(b))
    if (upper >= h) {
      const lower = cut.top(toPoint(a))
      a += (b - a) * (h - lower) / (upper - lower)
      break
    }
    if (i === segments / 2) return []
    a = b
  }
  const b = min + max - a
  if (a >= b) return []
  const along = ring.points.map(p => -ny * p.x + nx * p.y)
  const lo = Math.min(...along) - 1, hi = Math.max(...along) + 1
  return clipping.intersection(shape, [pairs([toPoint(a, lo), toPoint(a, hi), toPoint(b, hi), toPoint(b, lo)])])
}

// Inside an unbroken cliff projection, rock can change to air at a given
// height only where a panel crosses that height. A panel's affine plane
// reaches its extrema at the corners of the cell. Keep vertical faces,
// tangent contacts and outer seams on the exact subdivision path.
function interiorCover(host: Host, bounds: BoundsMm, h: number, i: number, k: number) {
  if (!host.relief.interior(bounds)) return
  const { point } = host.grid
  const crosses = host.relief.index.search(bounds, ({ face: { a, b, c }, level }) => {
    if (Math.min(a.elevationMm, b.elevationMm, c.elevationMm) > h + epsilonMm ||
        Math.max(a.elevationMm, b.elevationMm, c.elevationMm) < h - epsilonMm) return false
    if (!level) return true
    const u = level(point(i)), v = level(point(i + 1)), w = level(point(k)), z = level(point(k + 1))
    return Math.min(u, v, w, z) <= h + epsilonMm && Math.max(u, v, w, z) >= h - epsilonMm
  })
  if (crosses) return
  const p = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
  const rock = host.column(p, 'host', true)
  if (rock.length) return rock.some(({ top, bottom }) => top.value(p) >= h && (!bottom || bottom.value(p) <= h))
}

const above = 1, below = 2

// A slice visits every grid cell. Mark both sides of the cutting plane
// once per panel footprint, including cells just touching a grid line.
// Fall back to local tree queries if large overlapping panels dominate.
function panelSides(host: Host, h: number) {
  const { xs, ys } = host.grid
  const size = xs.length * ys.length
  if (!host.relief.panels.length || size < 1024) return
  const sides = new Uint8Array(size)
  let remaining = 8 * size
  for (const { bounds, face: { a, b, c } } of host.relief.panels) {
    const { x, y, width, height } = bounds
    if (x > xs[xs.length - 1] || y > ys[ys.length - 1] || x + width < xs[0] || y + height < ys[0]) continue
    let left = gridCell(xs, x), first = gridCell(ys, y)
    if (left && xs[left] === x) left--
    if (first && ys[first] === y) first--
    const right = gridCell(xs, x + width), last = gridCell(ys, y + height)
    remaining -= (right - left + 1) * (last - first + 1)
    if (remaining < 0) return
    const side = Math.min(a.elevationMm, b.elevationMm, c.elevationMm) >= h ? above
      : Math.max(a.elevationMm, b.elevationMm, c.elevationMm) < h ? below : above | below
    for (let row = first; row <= last; row++) {
      const offset = row * xs.length
      for (let i = offset + left; i <= offset + right; i++) sides[i] |= side
    }
  }
  return sides
}

function hostAt(host: Host, h: number, sides: Uint8Array | undefined, patch?: GroundPatch, ignoreBase = false) {
  const { grid: { xs, ys, heightAt, point, plane } } = host
  const bounds = patch?.rings[0].bounds ?? host.boundsMm
  const underside = ignoreBase || patch?.shell ? undefined : patch
  const polygons: Polygon[] = []
  const elevated: Polygon[] = []
  const apron = patch && host.relief.panels.length ? host.boundsMm : bounds
  const left = gridCell(xs, apron.x), right = gridCell(xs, apron.x + apron.width)
  const first = gridCell(ys, apron.y), last = gridCell(ys, apron.y + apron.height)
  // Run-length compression keeps flat highlands to at most one rectangle per
  // row, with exact triangle intersections reserved for mixed shoreline cells.
  for (let y = first; y <= last; y++) {
    let start = -1
    const flush = (x: number) => {
      if (start < 0) return
      polygons.push([[[xs[start], ys[y]], [xs[x], ys[y]], [xs[x], ys[y + 1]], [xs[start], ys[y + 1]]]])
      start = -1
    }
    for (let x = left; x <= right; x++) {
      const i = y * xs.length + x
      const k = i + xs.length
      const a0 = heightAt(i), b0 = heightAt(i + 1), c0 = heightAt(k), d0 = heightAt(k + 1)
      if (sides ? sides[i] : host.relief.panels.length) {
        const bounds = { x: xs[x], y: ys[y], width: xs[x + 1] - xs[x], height: ys[y + 1] - ys[y] }
        // In a continuous bed the lowest rock span has no underside. If
        // the grid and every overlapping panel lie on the same side of the
        // slice, subdivision by cliff edges cannot change this cell.
        const side = patch ? 0 : Math.min(a0, b0, c0, d0) >= h ? above : Math.max(a0, b0, c0, d0) < h ? below : 0
        const split = sides ? sides[i] !== side
          : host.relief.index.search(bounds, ({ face: { a, b, c } }) =>
            side === above ? Math.min(a.elevationMm, b.elevationMm, c.elevationMm) < h
              : side === below ? Math.max(a.elevationMm, b.elevationMm, c.elevationMm) >= h : true)
        if (split) {
          const covered = patch ? undefined : interiorCover(host, bounds, h, i, k)
          if (covered !== undefined) {
            if (!covered) flush(x)
            else if (start < 0) start = x
            continue
          }
          const offset = polygons.length
          let full = !patch
          const a = point(i), b = point(i + 1), c = point(k), d = point(k + 1)
          for (const triangle of [[a, b, d], [a, d, c]]) {
            const complete = reliefPieces(host, triangle, bounds, patch ? [patch] : [], [], (face, spans) => {
              for (const { top, bottom } of spans) {
                let piece = halfSpace(face, p => top.value(p) - h)
                if (!ignoreBase && bottom) piece = halfSpace(piece, p => h - bottom.value(p))
                if (piece.length >= 3) {
                  if (patch && bottom?.cliffId) elevated.push([pairs(piece)])
                  else polygons.push([pairs(piece)])
                  if (!patch && piece === face) return
                }
              }
              full = false
            }, true)
            if (!complete) full = false
          }
          // A fully covered cell only extends the current dry run. Partial
          // cells and suspended undersides retain their exact boundaries.
          if (full) {
            polygons.length = offset
            if (start < 0) start = x
          } else flush(x)
          continue
        }
      }
      const a1 = underside ? heightAt(i, underside) : -Infinity, b1 = underside ? heightAt(i + 1, underside) : -Infinity
      const c1 = underside ? heightAt(k, underside) : -Infinity, d1 = underside ? heightAt(k + 1, underside) : -Infinity
      if (Math.min(a0, b0, c0, d0) >= h && Math.max(a1, b1, c1, d1) <= h) {
        if (start < 0) start = x
        continue
      }
      flush(x)
      if (Math.max(a0, b0, c0, d0) < h || Math.min(a1, b1, c1, d1) > h) continue
      const a = point(i), b = point(i + 1), c = point(k), d = point(k + 1)
      for (const lower of [true, false]) {
        const surface = plane(i, lower)
        let face = halfSpace(lower ? [a, d, c] : [a, b, d], p => surface(p) - h)
        if (underside) {
          const base = plane(i, lower, underside)
          face = halfSpace(face, p => h - base(p))
        }
        if (face.length >= 3) polygons.push([pairs(face)])
      }
    }
    flush(right + 1)
  }
  const merged = merge(joinSliceFaces(polygons))
  const combine = (surface: MultiPolygon) => elevated.length ? clipping.union(surface, merge(elevated)) : surface
  if (patch?.shell && !ignoreBase) {
    const bottom: Polygon[] = []
    for (const face of patch.shell.faces) {
      const sample = heightOn(face)
      const fragment = halfSpace([face.a, face.c, face.b], p => h - sample(p))
      if (fragment.length >= 3) bottom.push([pairs(fragment)])
    }
    return combine(clipping.intersection(merged, merge(bottom)))
  }
  return patch ? combine(clipping.intersection(merged, patch.rings.map(ring => pairs(ring.points)))) : merged
}

function merge(polygons: Polygon[]): MultiPolygon {
  if (!polygons.length) return []
  let work: (Polygon | MultiPolygon)[] = polygons
  while (work.length > 64) {
    const next: MultiPolygon[] = []
    for (let i = 0; i < work.length; i += 64) next.push(clipping.union(work[i], ...work.slice(i + 1, i + 64)))
    work = next
  }
  return clipping.union(work[0], ...work.slice(1))
}

export function solidSlice(host: Host, elevationMm: number, kind: 'solid' | 'surface' = 'solid',
  excavationIds?: readonly string[]): MultiPolygon {
  // A submerged floor has no shoreline. Its conservative bound already
  // includes the heightfield, foundations, raised areas and cliff panels.
  if (elevationMm > host.high) return []
  const sides = panelSides(host, elevationMm)
  const solid = host.patchy ? merge(host.patches.flatMap(patch => hostAt(host, elevationMm, sides, patch, kind === 'surface')))
    : hostAt(host, elevationMm, sides)
  if (!solid.length || kind === 'surface') return solid
  const voids = host.cuts.flatMap(cut => !excavationIds || excavationIds.includes(cut.cavity.id) ? voidAt(cut, elevationMm) : [])
  return voids.length ? clipping.difference(solid, ...voids) : solid
}

export function sectionEdges(host: Host, slice: MultiPolygon): [PointMm, PointMm][] {
  const segments: [PointMm, PointMm][] = []
  const { x, y, width, height } = host.boundsMm
  for (const polygon of slice) for (const ring of polygon) for (let i = 1; i < ring.length; i++) {
    const [x0, y0] = ring[i - 1], [x1, y1] = ring[i]
    const a = { x: Math.round(x0), y: Math.round(y0) }, b = { x: Math.round(x1), y: Math.round(y1) }
    if (a.x === b.x && (a.y === b.y || a.x === x || a.x === x + width)) continue
    if (a.y === b.y && (a.y === y || a.y === y + height)) continue
    segments.push([a, b])
  }
  return segments
}
