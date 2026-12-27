import type { Pair, Polygon } from 'polygon-clipping'

interface Edge {
  start: Pair
  face: number
  next: number
  twin?: Edge
  visited?: boolean
}

// The grid emits convex, positively oriented cells. Leave rounding slivers,
// repeated vertices and any other rings to the general polygon union.
function convex(ring: Pair[]) {
  let a = ring[ring.length - 2], b = ring[ring.length - 1]
  for (const c of ring) {
    if ((b[0] - a[0]) * (c[1] - b[1]) <= (b[1] - a[1]) * (c[0] - b[0])) return false
    a = b
    b = c
  }
  return true
}

// Remove only an exact trip out and back, or a straight grid seam.
function append(ring: Pair[], c: Pair) {
  while (ring.length >= 2) {
    const a = ring[ring.length - 2], b = ring[ring.length - 1]
    const sameX = a[0] === c[0], sameY = a[1] === c[1]
    if (!(sameX && sameY || sameX && a[0] === b[0] || sameY && a[1] === b[1])) break
    ring.pop()
  }
  const last = ring[ring.length - 1]
  if (!last || last[0] !== c[0] || last[1] !== c[1]) ring.push(c)
}

/** Splice adjacent cell boundaries on exactly reversed edges. Only splice
 * different components, keeping one walk per component even around holes.
 * Its winding is the sum of the original face windings. The usual nonzero
 * polygon union still handles T junctions, touching rings and overlaps. */
function join(faces: Polygon[], result: Polygon[]) {
  const parent = new Int32Array(faces.length).fill(-1)
  function root(i: number) {
    while (parent[i] >= 0) {
      if (parent[parent[i]] >= 0) parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  const incoming = new Map<number, Map<number, Edge[]>>()
  const edges: Edge[] = []
  for (let i = 0; i < faces.length; i++) {
    const [ring] = faces[i]
    if (faces[i].length !== 1 || ring.length < 3 || !convex(ring)) {
      result.push(faces[i])
      continue
    }
    const first = edges.length
    let start = ring[ring.length - 1]
    for (const end of ring) {
      const edge: Edge = { start, face: i, next: edges.length + 1 }
      edges.push(edge)
      const reverse = incoming.get(start[1])?.get(start[0])
      const match = reverse?.findIndex(e => e.start[0] === end[0] && e.start[1] === end[1]) ?? -1
      if (reverse && match >= 0) {
        const twin = reverse[match]
        reverse.splice(match, 1)
        let a = root(i), b = root(twin.face)
        if (a !== b) {
          if (parent[a] > parent[b]) [a, b] = [b, a]
          parent[a] += parent[b]
          parent[b] = a
          edge.twin = twin
          twin.twin = edge
        }
      } else {
        let row = incoming.get(end[1])
        if (!row) incoming.set(end[1], row = new Map())
        const list = row.get(end[0])
        if (list) list.push(edge)
        else row.set(end[0], [edge])
      }
      start = end
    }
    edges[edges.length - 1].next = first
  }
  for (const first of edges) {
    if (first.twin || first.visited) continue
    const ring: Pair[] = []
    let edge = first
    do {
      edge.visited = true
      append(ring, edge.start)
      edge = edges[edge.next]
      while (edge.twin) edge = edges[edge.twin.next]
    } while (edge !== first)
    if (ring.length >= 3) result.push([ring])
  }
}

export function joinSliceFaces(faces: Polygon[]) {
  if (faces.length < 128) return faces
  // Bound temporary edge storage on finely sculpted or noisy terrain.
  const result: Polygon[] = []
  for (let i = 0; i < faces.length; i += 8192) join(faces.slice(i, i + 8192), result)
  return result
}
