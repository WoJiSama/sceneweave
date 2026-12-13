/** Indexed roof deck vertices in world metres, with consecutive X, Y, Z components. */
export interface RoofDeck {
  positions: ArrayLike<number>
  indices: ArrayLike<number>
}

export interface RoofShelter {
  readonly maxHeight: number
  contains(x: number, y: number, z: number): boolean
  /** Fraction of the segment before it first touches the roof or the space below it. */
  exposedFraction(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number
}

interface Bounds {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  maxY: number
}

interface RoofTriangle extends Bounds {
  x: number
  y: number
  z: number
  bx: number
  bz: number
  cx: number
  cz: number
  by: number
  cy: number
}

type RoofIndex = Bounds & ({ triangles: RoofTriangle[] } | { left: RoofIndex; right: RoofIndex })

interface Segment {
  x: number
  y: number
  z: number
  dx: number
  dy: number
  dz: number
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  minY: number
}

// Keep clipped line endpoints clear of the rendered surface after float32 conversion.
const clearance = 0.001

function roofTriangle(p: ArrayLike<number>, a: number, b: number, c: number): RoofTriangle | undefined {
  const x = p[a], y = p[a + 1], z = p[a + 2]
  const abX = p[b] - x, abZ = p[b + 2] - z
  const acX = p[c] - x, acZ = p[c + 2] - z
  const det = abX * acZ - abZ * acX
  if (!det) return undefined
  // Coefficients of the two barycentric coordinates in the horizontal projection.
  return {
    x, y, z, bx: acZ / det, bz: -acX / det, cx: -abZ / det, cz: abX / det,
    by: p[b + 1] - y, cy: p[c + 1] - y,
    minX: Math.min(x, p[b], p[c]), maxX: Math.max(x, p[b], p[c]),
    minZ: Math.min(z, p[b + 2], p[c + 2]), maxZ: Math.max(z, p[b + 2], p[c + 2]),
    maxY: Math.max(y, p[b + 1], p[c + 1]) + clearance,
  }
}

function indexTriangles(triangles: RoofTriangle[]): RoofIndex {
  const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, maxY: -Infinity }
  for (const triangle of triangles) {
    bounds.minX = Math.min(bounds.minX, triangle.minX)
    bounds.maxX = Math.max(bounds.maxX, triangle.maxX)
    bounds.minZ = Math.min(bounds.minZ, triangle.minZ)
    bounds.maxZ = Math.max(bounds.maxZ, triangle.maxZ)
    bounds.maxY = Math.max(bounds.maxY, triangle.maxY)
  }
  if (triangles.length <= 8) return { ...bounds, triangles }
  const alongX = bounds.maxX - bounds.minX >= bounds.maxZ - bounds.minZ
  triangles.sort(alongX ? (a, b) => (a.minX + a.maxX) - (b.minX + b.maxX) : (a, b) => (a.minZ + a.maxZ) - (b.minZ + b.maxZ))
  const mid = Math.floor(triangles.length / 2)
  return { ...bounds, left: indexTriangles(triangles.slice(0, mid)), right: indexTriangles(triangles.slice(mid)) }
}

function overlaps(s: Segment, b: Bounds): boolean {
  return s.minY <= b.maxY && s.minX <= b.maxX && s.maxX >= b.minX && s.minZ <= b.maxZ && s.maxZ >= b.minZ
}

function enters(start: number, delta: number): number {
  if (start >= 0) return 0
  return delta > 0 ? -start / delta : Infinity
}

function leaves(start: number, delta: number): number {
  return delta < 0 ? -start / delta : 1
}

function contact(roof: RoofTriangle, s: Segment, limit: number): number {
  const x = s.x - roof.x, z = s.z - roof.z
  const b = roof.bx * x + roof.bz * z, c = roof.cx * x + roof.cz * z
  const db = roof.bx * s.dx + roof.bz * s.dz, dc = roof.cx * s.dx + roof.cz * s.dz
  const a = 1 - b - c, da = -db - dc
  const height = roof.y + roof.by * b + roof.cy * c + clearance - s.y
  const dh = roof.by * db + roof.cy * dc - s.dy
  // A sheltered point is inside all three projected edges and at or below the deck plane.
  const from = Math.max(enters(a, da), enters(b, db), enters(c, dc), enters(height, dh))
  if (from >= limit) return limit
  const to = Math.min(leaves(a, da), leaves(b, db), leaves(c, dc), leaves(height, dh))
  return from <= to ? from : limit
}

function firstContact(index: RoofIndex, segment: Segment, limit: number): number {
  if (limit === 0 || !overlaps(segment, index)) return limit
  if ('left' in index) return firstContact(index.right, segment, firstContact(index.left, segment, limit))
  for (const triangle of index.triangles) {
    if (overlaps(segment, triangle)) limit = contact(triangle, segment, limit)
    if (limit === 0) break
  }
  return limit
}

/** Build once for a mounted view. Queries only visit nearby roof deck triangles. */
export function createRoofShelter(decks: readonly RoofDeck[]): RoofShelter | undefined {
  const triangles: RoofTriangle[] = []
  for (const { positions, indices } of decks) {
    for (let i = 0; i < indices.length; i += 3) {
      const triangle = roofTriangle(positions, indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3)
      if (triangle) triangles.push(triangle)
    }
  }
  if (!triangles.length) return undefined
  const index = indexTriangles(triangles)
  function exposedFraction(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number {
    return firstContact(index, {
      x: x0, y: y0, z: z0, dx: x1 - x0, dy: y1 - y0, dz: z1 - z0,
      minX: Math.min(x0, x1), maxX: Math.max(x0, x1), minY: Math.min(y0, y1),
      minZ: Math.min(z0, z1), maxZ: Math.max(z0, z1),
    }, 1)
  }
  return { maxHeight: index.maxY - clearance, exposedFraction, contains: (x, y, z) => exposedFraction(x, y, z, x, y, z) < 1 }
}
