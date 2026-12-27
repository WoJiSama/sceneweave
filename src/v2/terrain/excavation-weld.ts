import type { WorldPointMm } from '@sceneweave/core'
import type { GeologyFacetV2 } from './excavation-mesh.js'
import { padBounds, pointBounds, segmentBounds, spatialIndex } from './fluid-geometry.js'

interface Edge {
  index: number
  side: number
  a: WorldPointMm
  b: WorldPointMm
  u: number
  v: number
}

const tolerance = 1e-5
function interior(a: WorldPointMm, b: WorldPointMm, p: WorldPointMm): number | undefined {
  const x = b.x - a.x, y = b.y - a.y, z = b.elevationMm - a.elevationMm
  const u = p.x - a.x, v = p.y - a.y, w = p.elevationMm - a.elevationMm
  const t = (u * x + v * y + w * z) / (x * x + y * y + z * z)
  if (!(t > 1e-9 && t < 1 - 1e-9)) return
  if (Math.abs(x * t - u) + Math.abs(y * t - v) + Math.abs(z * t - w) < tolerance) return t
}

// Dense IDs are insertion ordered. The hash only selects a probe sequence,
// including when distant mm coordinates share their low 32 bits.
function bucket(hash: number, mask: number) {
  hash = Math.imul(hash ^ hash >>> 16, 0x7feb352d)
  return (hash ^ hash >>> 15) & mask
}

function vertexTable(step: number, estimate: number) {
  let size = 16
  while (size < estimate * 2) size *= 2
  let slots = new Uint32Array(size)
  let positions = new Float64Array(size * 3 / 2)
  let count = 0
  function hash(x: number, y: number, z: number) {
    return bucket(Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791), slots.length - 1)
  }
  function grow() {
    const coords = new Float64Array(positions.length * 2)
    coords.set(positions)
    positions = coords
    slots = new Uint32Array(slots.length * 2)
    for (let id = 0, i = 0; id < count; id++, i += 3) {
      let h = hash(coords[i], coords[i + 1], coords[i + 2])
      while (slots[h]) h = (h + 1) & (slots.length - 1)
      slots[h] = id + 1
    }
  }
  return (p: WorldPointMm) => {
    const x = Math.round(p.x / step), y = Math.round(p.y / step), z = Math.round(p.elevationMm / step)
    let h = hash(x, y, z)
    while (slots[h]) {
      const id = slots[h] - 1, i = id * 3
      if (positions[i] === x && positions[i + 1] === y && positions[i + 2] === z) return id
      h = (h + 1) & (slots.length - 1)
    }
    const i = count * 3
    positions[i] = x
    positions[i + 1] = y
    positions[i + 2] = z
    slots[h] = ++count
    if (2 * count === slots.length) grow()
    return count - 1
  }
}

/** Dense local vertex indices with full coordinate checks on collisions.
 * Shared by CPU seam welding and mesh/portal construction. */
export function rockVertexIndex(step = tolerance) {
  return vertexTable(step, 256)
}

function edgeKey(u: number, v: number) {
  const hi = Math.max(u, v)
  return hi * (hi + 1) / 2 + Math.min(u, v)
}

// Chain only the open sides in each bucket. Unlink both sides of a match
// immediately, so most probes never leave the head of the chain. The last
// odd occurrence keeps its original side index, even at nonmanifold joins.
function pairedSides(count: number) {
  const keys = new Float64Array(3 * count)
  let size = 16
  while (size < keys.length / 4) size *= 2
  const head = new Uint32Array(size), next = new Uint32Array(keys.length)
  const mask = size - 1
  function pair(u: number, v: number, code: number) {
    // A collapsed UV side from position zero to itself must survive too.
    const key = edgeKey(u, v) + 1
    const h = bucket(key, mask)
    let prev = 0
    for (let k = head[h]; k; k = next[k - 1]) {
      if (keys[k - 1] === key) {
        if (prev) next[prev - 1] = next[k - 1]
        else head[h] = next[k - 1]
        keys[k - 1] = 0
        return
      }
      prev = k
    }
    next[code] = head[h]
    keys[code] = key
    head[h] = code + 1
  }
  return { keys, pair }
}

function openSides(keys: Float64Array) {
  const unmatched = new Map<number, number>()
  for (let i = 0; i < keys.length; i++) if (keys[i]) unmatched.set(keys[i] - 1, i)
  return unmatched
}

/** Pair by position before splitting coincident vertices for material UVs.
 * An append-only draw batch has a known upper bound and stable side order. */
export function rockEdgeIndex(count?: number) {
  const dense = count === undefined ? undefined : pairedSides(count)
  const unmatched = new Map<number, number>()
  const pair = dense?.pair ?? ((u: number, v: number, side: number) => {
    const key = edgeKey(u, v)
    if (!unmatched.delete(key)) unmatched.set(key, side)
  })
  function triangle(index: number, a: number, b: number, c: number) {
    pair(a, b, index * 3)
    pair(b, c, index * 3 + 1)
    pair(c, a, index * 3 + 2)
  }
  return { get unmatched() { return dense ? openSides(dense.keys) : unmatched }, triangle }
}

function coincident(a: WorldPointMm, b: WorldPointMm) {
  return a === b || a.x === b.x && a.y === b.y && a.elevationMm === b.elevationMm
}

function* pairFacets(facets: readonly GeologyFacetV2[], step: number, collapsed?: Uint8Array) {
  const id = vertexTable(step, facets.length)
  const { keys, pair } = pairedSides(facets.length)
  let a = 0, b = 0, c = 0
  for (let index = 0; index < facets.length; index++) {
    const facet = facets[index], last = facets[index - 1]
    // Fans share an anchor and one of the previous triangle's endpoints.
    const prevB = b
    a = last && coincident(facet.a, last.a) ? a : id(facet.a)
    b = last && coincident(facet.b, last.c) ? c : id(facet.b)
    c = last && coincident(facet.c, last.b) ? prevB : id(facet.c)
    if (a !== b && a !== c && b !== c) {
      pair(a, b, index * 3)
      pair(b, c, index * 3 + 1)
      pair(c, a, index * 3 + 2)
    } else if (collapsed && index < collapsed.length) collapsed[index] = 1
    if ((index & 2047) === 2047) yield
  }
  return { keys, id }
}

export function* unpairedRockEdges(facets: readonly GeologyFacetV2[], step = tolerance) {
  const { keys, id } = yield* pairFacets(facets, step)
  return { unmatched: openSides(keys), id }
}

// Unmatched vertices lie mostly along narrow seams. Bucket their XY
// positions once and still apply the original 3D tolerance test. A rare tie
// along the same ray uses the original stable spatial traversal order.
function seamVertices(points: WorldPointMm[], slots: Uint32Array, id: (p: WorldPointMm) => number) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  for (const p of points) {
    left = Math.min(left, p.x)
    top = Math.min(top, p.y)
    right = Math.max(right, p.x)
    bottom = Math.max(bottom, p.y)
  }
  const side = Math.min(128, Math.max(1, Math.ceil(Math.sqrt(points.length))))
  const sx = side / Math.max(1, right - left), sy = side / Math.max(1, bottom - top)
  const col = (x: number) => Math.min(side - 1, Math.max(0, Math.floor((x - left) * sx)))
  const row = (y: number) => Math.min(side - 1, Math.max(0, Math.floor((y - top) * sy)))
  const head = new Int32Array(side * side).fill(-1), next = new Int32Array(points.length)
  for (let i = 0; i < points.length; i++) {
    const p = points[i], k = row(p.y) * side + col(p.x)
    next[i] = head[k]
    head[k] = i
  }
  let ordered: ReturnType<typeof spatialIndex<WorldPointMm>> | undefined
  const extra: { p: WorldPointMm; t: number }[] = []
  const byPosition = (a: typeof extra[number], b: typeof extra[number]) => a.t - b.t
  return ({ a, b, u, v }: Edge) => {
    const x0 = Math.min(a.x, b.x) - tolerance, y0 = Math.min(a.y, b.y) - tolerance
    const x1 = x0 + (Math.abs(a.x - b.x) + tolerance * 2), y1 = y0 + (Math.abs(a.y - b.y) + tolerance * 2)
    const from = col(x0), to = col(x1), last = row(y1)
    const first = slots[u] - 1, second = slots[v] - 1
    extra.length = 0
    for (let y = row(y0); y <= last; y++) for (let x = from; x <= to; x++) {
      for (let i = head[y * side + x]; i >= 0; i = next[i]) {
        if (i === first || i === second) continue
        const p = points[i]
        if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) continue
        const t = interior(a, b, p)
        if (t !== undefined) extra.push({ p, t })
      }
    }
    if (!extra.length) return
    extra.sort(byPosition)
    for (let i = 1; i < extra.length; i++) if (extra[i].t === extra[i - 1].t) {
      ordered ??= spatialIndex(points, p => pointBounds(p))
      extra.length = 0
      ordered.search(padBounds(segmentBounds(a, b), tolerance), p => {
        const t = interior(a, b, p)
        if (t !== undefined && id(p) !== u && id(p) !== v) extra.push({ p, t })
      })
      extra.sort(byPosition)
      break
    }
    return extra.map(item => item.p)
  }
}

/** A crown station can end at a cell edge where the adjacent face is
 * entirely uncut. Only unmatched half-edges can contain such T vertices.
 * Include a one-cell halo to make the result independent of tile order. */
export function* stitchFacets(facets: GeologyFacetV2[], count: number, complete = false) {
  const collapsed = new Uint8Array(count)
  const { keys, id } = yield* pairFacets(facets, tolerance, collapsed)
  const open: Edge[] = []
  // Dense IDs map to the first insertion slot but retain the last point
  // in each tolerance bucket, just as the ordered seam traversal requires.
  const slots = new Uint32Array(keys.length), vertices: WorldPointMm[] = []
  function record(i: number, p: WorldPointMm) {
    if (!slots[i]) slots[i] = vertices.length + 1
    vertices[slots[i] - 1] = p
  }
  for (let code = 0; code < keys.length; code++) {
    if (!keys[code]) continue
    const index = Math.floor(code / 3), side = code % 3
    const face = facets[index]
    const a = side === 0 ? face.a : side === 1 ? face.b : face.c
    const b = side === 0 ? face.b : side === 1 ? face.c : face.a
    const u = id(a), v = id(b)
    open.push({ index, side, a, b, u, v })
    record(u, a)
    record(v, b)
  }
  facets.length = count
  // Fragments smaller than the weld tolerance can collapse to one edge.
  // Cull after splitting, preserving stable halo indices during stitching.
  const along = seamVertices(vertices, slots, id)
  const split = new Map<number, WorldPointMm[][]>()
  for (const edge of open) {
    if (edge.index >= count) continue
    const extra = along(edge)
    if (!extra) continue
    const sides = split.get(edge.index) ?? [[], [], []]
    sides[edge.side] = extra
    split.set(edge.index, sides)
  }
  // At a three-way contact (a cut, a shoulder and a panel) the two
  // independently clipped lips may end less than one document unit apart.
  // Complete only an isolated triangular circuit with a sub-mm short edge.
  // Never bridge an open rim or move a vertex on an authored surface.
  completeCircuits(open, split, id, facets, count, complete)
  for (const [i, sides] of split) {
    collapsed[i] = 2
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
  for (let i = 0; i < facets.length; i++) {
    if (collapsed[i] === 1) continue
    const face = facets[i]
    if (i >= count || collapsed[i] === 2) {
      const a = id(face.a), b = id(face.b), c = id(face.c)
      if (a === b || a === c || b === c) continue
    }
    facets[write++] = face
  }
  facets.length = write
}

function completeCircuits(open: Edge[], split: Map<number, WorldPointMm[][]>, id: (p: WorldPointMm) => number,
  facets: GeologyFacetV2[], count: number, complete: boolean) {
  const tiny = (e: Edge) => Math.abs(e.a.x - e.b.x) + Math.abs(e.a.y - e.b.y) +
    Math.abs(e.a.elevationMm - e.b.elevationMm) < 1
  if (!split.size && !open.some(tiny)) return
  const residual = new Map<number, Edge>()
  function add(edge: Edge) {
    if (edge.u === edge.v) return
    const key = edgeKey(edge.u, edge.v)
    if (!residual.delete(key)) residual.set(key, edge)
  }
  for (const edge of open) {
    const extra = split.get(edge.index)?.[edge.side]
    if (!extra?.length) { add(edge); continue }
    let { a, u } = edge
    for (const b of extra) {
      const v = id(b)
      add({ ...edge, a, b, u, v })
      a = b
      u = v
    }
    add({ ...edge, a, u })
  }
  const short: Edge[] = []
  for (const e of residual.values()) if (tiny(e)) short.push(e)
  if (!short.length) return
  const onward = new Map<number, Edge | null>()
  for (const edge of residual.values()) onward.set(edge.u, onward.has(edge.u) ? null : edge)
  for (const e of short) {
    const second = onward.get(e.v), third = second && onward.get(second.v)
    if (!second || !third || onward.get(third.v) !== e) continue
    if (complete ? [e, second, third].every(s => s.index >= count)
      : [e, second, third].some(s => s.index >= count)) continue
    const local = [e, second, third].find(s => s.index < count)!
    facets.push({ ...facets[local.index], a: e.b, b: e.a, c: second.b })
    onward.delete(e.u)
  }
}
