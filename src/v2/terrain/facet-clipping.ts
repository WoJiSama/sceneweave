import type { Id, PointMm, WorldPointMm } from '@sceneweave/core'
import { epsilonMm } from './excavation.js'
import type { GeologyFacetV2 } from './excavation-mesh.js'
import { mixPoint } from './fluid-geometry.js'

export type Face = PointMm[]
type Line = (p: PointMm) => number

export function centroid(points: Face): PointMm {
  let x = 0, y = 0
  for (const p of points) { x += p.x; y += p.y }
  return { x: x / points.length, y: y / points.length }
}

/** Affine split in the ground plane. Both children use the exact same
 * intersection object. The original convex face is retained on a miss. */
export function split(faces: Face[], distance: Line) {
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
    const first = distance(face[0])
    let da = first
    for (let j = 0; j < face.length; j++) {
      const a = face[j], b = face[(j + 1) % face.length]
      const db = j + 1 === face.length ? first : distance(b)
      if (da >= -epsilonMm) positive.push(a)
      if (da <= epsilonMm) negative.push(a)
      if ((da > epsilonMm && db < -epsilonMm) || (db > epsilonMm && da < -epsilonMm)) {
        const vertex = mixPoint(a, b, da / (da - db))
        positive.push(vertex)
        negative.push(vertex)
      }
      da = db
    }
    faces[i] = positive
    faces.push(negative)
  }
}

export function worldPoint(p: PointMm, elevationMm: number): WorldPointMm {
  // The same vertex can be computed from either adjacent slope. Canonicalise
  // sub-nanometre roundoff before welding or exporting independent tiles.
  return { x: Math.round(p.x * 1e7) / 1e7, y: Math.round(p.y * 1e7) / 1e7,
    elevationMm: Math.round(elevationMm * 1e7) / 1e7 }
}

export function emit(facets: GeologyFacetV2[], a: WorldPointMm, b: WorldPointMm, c: WorldPointMm,
  kind: GeologyFacetV2['kind'], entityId?: Id, spaceId?: Id) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.elevationMm - a.elevationMm
  const ex = c.x - a.x, ey = c.y - a.y, ez = c.elevationMm - a.elevationMm
  if (Math.abs(dx * ey - dy * ex) + Math.abs(dy * ez - dz * ey) + Math.abs(dz * ex - dx * ez) <= epsilonMm ** 2) return
  if (spaceId) facets.push({ a, b, c, kind, entityId, spaceId })
  else if (entityId) facets.push({ a, b, c, kind, entityId })
  else facets.push({ a, b, c, kind })
}
