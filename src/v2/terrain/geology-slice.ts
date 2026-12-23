import clipping, { type MultiPolygon, type Pair, type Polygon } from 'polygon-clipping'
import type { PointMm } from '@sceneweave/core'
import { gridCell, type Cavity, type Host } from './excavation.js'
import type { GroundPatch } from './floating.js'
import { heightOn } from './escarpment.js'
import { reliefPieces } from './relief-column.js'
import { mixPoint } from './fluid-geometry.js'

// Two neighbouring triangles reach an iso-height along opposite directions.
// Canonicalizing the crossing removes roundoff-sized open contour fragments.
const snap = (n: number) => Math.round(n * 100000) / 100000
const pairs = (points: PointMm[]): Pair[] => points.map(p => [snap(p.x), snap(p.y)])

function halfSpace(vertices: PointMm[], level: (p: PointMm) => number) {
  const ring: PointMm[] = []
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i], b = vertices[(i + 1) % vertices.length]
    const da = level(a), db = level(b)
    if (da >= 0) ring.push(a)
    if (da * db < 0) ring.push(mixPoint(a, b, da / (da - db)))
  }
  return ring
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

function hostAt(host: Host, h: number, patch?: GroundPatch, ignoreBase = false) {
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
      if (host.relief.panels.length) {
        const bounds = { x: xs[x], y: ys[y], width: xs[x + 1] - xs[x], height: ys[y + 1] - ys[y] }
        if (host.relief.index.search(bounds, () => true)) {
          flush(x)
          const a = point(i), b = point(i + 1), c = point(k), d = point(k + 1)
          for (const triangle of [[a, b, d], [a, d, c]]) {
            reliefPieces(host, triangle, bounds, patch ? [patch] : [], [], (face, spans) => {
              for (const { top, bottom } of spans) {
                let piece = halfSpace(face, p => top.value(p) - h)
                if (!ignoreBase && bottom) piece = halfSpace(piece, p => h - bottom.value(p))
                if (piece.length >= 3) {
                  if (patch && bottom?.cliffId) elevated.push([pairs(piece)])
                  else polygons.push([pairs(piece)])
                }
              }
            })
          }
          continue
        }
      }
      const a0 = heightAt(i), b0 = heightAt(i + 1), c0 = heightAt(k), d0 = heightAt(k + 1)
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
  const merged = merge(polygons)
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

export function solidSlice(host: Host, elevationMm: number, kind: 'solid' | 'surface' = 'solid'): MultiPolygon {
  const solid = host.patchy ? merge(host.patches.flatMap(patch => hostAt(host, elevationMm, patch, kind === 'surface'))) : hostAt(host, elevationMm)
  if (!solid.length || kind === 'surface') return solid
  const voids = host.cuts.flatMap(cut => voidAt(cut, elevationMm))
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
