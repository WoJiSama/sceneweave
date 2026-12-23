import type { WorldPointMm } from '@sceneweave/core'
import type { GeologyFacetV2 } from './excavation-mesh.js'
import { padBounds, pointBounds, segmentBounds, spatialIndex } from './fluid-geometry.js'

interface Edge {
  index: number
  side: number
  a: WorldPointMm
  b: WorldPointMm
}

const tolerance = 1e-5
function interior(a: WorldPointMm, b: WorldPointMm, p: WorldPointMm): number | undefined {
  const x = b.x - a.x, y = b.y - a.y, z = b.elevationMm - a.elevationMm
  const u = p.x - a.x, v = p.y - a.y, w = p.elevationMm - a.elevationMm
  const t = (u * x + v * y + w * z) / (x * x + y * y + z * z)
  if (!(t > 1e-9 && t < 1 - 1e-9)) return
  if (Math.abs(x * t - u) + Math.abs(y * t - v) + Math.abs(z * t - w) < tolerance) return t
}

/** Dense local vertex indices with full coordinate checks on collisions.
 * Shared by CPU seam welding and mesh/portal construction. */
export function rockVertexIndex(step = tolerance) {
  const identifiers = new Map<number, number>()
  const positions: number[] = []
  return (p: WorldPointMm) => {
    const x = Math.round(p.x / step), y = Math.round(p.y / step), z = Math.round(p.elevationMm / step)
    let key = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)
    let index = identifiers.get(key)
    // A numeric bucket avoids temporary strings for every corner. Compare
    // all three integer coordinates, even if their hash collides.
    while (index !== undefined) {
      if (positions[index * 3] === x && positions[index * 3 + 1] === y && positions[index * 3 + 2] === z) return index
      index = identifiers.get(++key)
    }
    identifiers.set(key, index = identifiers.size)
    positions.push(x, y, z)
    return index
  }
}

/** Pair by position before splitting coincident vertices for material UVs. */
export function rockEdgeIndex() {
  const unmatched = new Map<number, number>()
  function pair(u: number, v: number, side: number) {
    // Number the lower triangle of the symmetric edge matrix. Dense
    // per-tile indices stay small integers, even on a many-storey cliff.
    const hi = Math.max(u, v)
    const key = hi * (hi + 1) / 2 + Math.min(u, v)
    if (!unmatched.delete(key)) unmatched.set(key, side)
  }
  function triangle(index: number, a: number, b: number, c: number) {
    pair(a, b, index * 3)
    pair(b, c, index * 3 + 1)
    pair(c, a, index * 3 + 2)
  }
  return { unmatched, triangle }
}

export function* unpairedRockEdges(facets: readonly GeologyFacetV2[], step = tolerance) {
  const id = rockVertexIndex(step)
  const { unmatched, triangle } = rockEdgeIndex()
  for (let index = 0; index < facets.length; index++) {
    const facet = facets[index]
    const a = id(facet.a), b = id(facet.b), c = id(facet.c)
    if (a !== b && a !== c && b !== c) triangle(index, a, b, c)
    if ((index & 2047) === 2047) yield
  }
  return { unmatched, id }
}

/** A crown station can end at a cell edge where the adjacent face is
 * entirely uncut. Only unmatched half-edges can contain such T vertices.
 * Include a one-cell halo to make the result independent of tile order. */
export function* stitchFacets(facets: GeologyFacetV2[], count: number, complete = false) {
  const { unmatched, id } = yield* unpairedRockEdges(facets)
  const open: Edge[] = []
  const vertices = new Map<number, WorldPointMm>()
  for (const code of unmatched.values()) {
    const index = Math.floor(code / 3), side = code % 3
    const face = facets[index]
    const a = side === 0 ? face.a : side === 1 ? face.b : face.c
    const b = side === 0 ? face.b : side === 1 ? face.c : face.a
    open.push({ index, side, a, b })
    vertices.set(id(a), a)
    vertices.set(id(b), b)
  }
  facets.length = count
  // Fragments smaller than the weld tolerance can collapse to one edge.
  // Cull after splitting, preserving stable halo indices during stitching.
  const index = spatialIndex([...vertices.values()], p => pointBounds(p))
  const split = new Map<number, WorldPointMm[][]>()
  for (const edge of open) {
    if (edge.index >= count) continue
    const extra: { p: WorldPointMm; t: number }[] = []
    index.search(padBounds(segmentBounds(edge.a, edge.b), tolerance), p => {
      const t = interior(edge.a, edge.b, p)
      if (t !== undefined && id(p) !== id(edge.a) && id(p) !== id(edge.b)) extra.push({ p, t })
    })
    if (!extra.length) continue
    const sides = split.get(edge.index) ?? [[], [], []]
    sides[edge.side] = extra.sort((a, b) => a.t - b.t).map(item => item.p)
    split.set(edge.index, sides)
  }
  // At a three-way contact (a cut, a shoulder and a panel) the two
  // independently clipped lips may end less than one document unit apart.
  // Complete only an isolated triangular circuit with a sub-mm short edge.
  // Never bridge an open rim or move a vertex on an authored surface.
  const residual = new Map<number, Edge>()
  for (const e of open) {
    let a = e.a
    const step = (b: WorldPointMm) => {
      const u = id(a), v = id(b)
      const hi = Math.max(u, v)
      const key = hi * (hi + 1) / 2 + Math.min(u, v)
      if (u !== v && !residual.delete(key)) residual.set(key, { ...e, a, b })
      a = b
    }
    split.get(e.index)?.[e.side].forEach(step)
    step(e.b)
  }
  const onward = new Map<number, Edge | null>()
  for (const edge of residual.values()) {
    const u = id(edge.a)
    onward.set(u, onward.has(u) ? null : edge)
  }
  for (const e of residual.values()) {
    if (Math.abs(e.a.x - e.b.x) + Math.abs(e.a.y - e.b.y) + Math.abs(e.a.elevationMm - e.b.elevationMm) >= 1) continue
    const second = onward.get(id(e.b)), third = second && onward.get(id(second.b))
    if (!second || !third || onward.get(id(third.b)) !== e) continue
    if (complete ? [e, second, third].every(s => s.index >= count)
      : [e, second, third].some(s => s.index >= count)) continue
    const local = [e, second, third].find(s => s.index < count)!
    facets.push({ ...facets[local.index], a: e.b, b: e.a, c: second.b })
    onward.delete(id(e.a))
  }
  for (const [i, sides] of split) {
    const facet = facets[i]
    const points = [facet.a, facet.b, facet.c]
    const first = sides.findIndex(s => s.length)
    const single = sides.every((s, j) => j === first || !s.length)
    const center = single ? points[(first + 2) % 3] : {
      x: (facet.a.x + facet.b.x + facet.c.x) / 3,
      y: (facet.a.y + facet.b.y + facet.c.y) / 3,
      elevationMm: (facet.a.elevationMm + facet.b.elevationMm + facet.c.elevationMm) / 3,
    }
    const ring = single ? [points[first], ...sides[first], points[(first + 1) % 3]] :
      [...points.flatMap((p, j) => [p, ...sides[j]]), points[0]]
    for (let k = 1; k < ring.length; k++) {
      const triangle = { ...facet, a: center, b: ring[k - 1], c: ring[k] }
      if (k === 1) facets[i] = triangle
      else facets.push(triangle)
    }
  }
  let write = 0
  for (const face of facets) {
    const a = id(face.a), b = id(face.b), c = id(face.c)
    if (a !== b && a !== c && b !== c) facets[write++] = face
  }
  facets.length = write
}
