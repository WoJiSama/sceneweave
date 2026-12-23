import * as THREE from 'three'
import { ROCK_SHAPE_CONTRACTS, type RockMassArchetype } from '@sceneweave/terrain'

export type RockArchetypeLod = 'high' | 'low'

type Ring = THREE.Vector3[]
type Shell = Ring[]

// Sections in centimetres, from toe to crown. The two cuts measure how
// much of the exposed edge has broken away on each side (percent of span).
// The return behind the break stays wide enough to bed into the next block.
type Bed = readonly [
  y: number, left: number, right: number, back: number,
  leftFace: number, rightFace: number, station: number,
  leftCut: number, rightCut: number, cleft?: number,
]

// A single inclined plane to the left of the fault. Only the right tongue
// steps out of it, twice, with a deep recessed course between the two.
const pillar: Bed[] = [
  [  0, -36, 48, -38, 37, 58, 23,  9, 26, 10],
  [ 25, -48, 42, -43, 38, 55, 36, 14, 11, 12],
  [ 29, -50, 45, -43, 38, 29, 38, 15,  8, 11],
  [ 54, -47, 48, -41, 39, 30, 49, 23, 10, 15],
  [ 58, -46, 50, -41, 39, 54, 50, 24, 20, 14],
  [ 76, -43, 46, -40, 40, 51, 59, 15, 10, 10],
  [ 80, -44, 45, -40, 40, 31, 62, 13,  9, 12],
  [100, -49, 37, -36, 41, 29, 73,  8, 15,  9],
]

const ledge: Bed[] = [
  [ 0, -39, 45, -35,  0, 10, 67, 15, 10],
  [10, -46, 48, -40, 18, 28, 62, 12, 15],
  [22, -48, 45, -41, 14, 25, 59, 11, 21],
  [26, -50, 44, -41, 39, 30, 57,  9, 17],
  [40, -44, 41, -39, 37, 25, 49, 16, 13],
  [46, -42, 50, -39, 44, 52, 46, 14,  8],
  [68, -48, 44, -37, 37, 48, 41, 10, 19],
  [77, -43, 44, -34, 37, 34, 38, 13, 17],
]

const brow: Bed[] = [
  [ 0, -49, 36, -42, -26, -18, 31,  9, 30],
  [14, -45, 43, -47, -25, -22, 37, 13, 24],
  [23, -42, 50, -47,  -7,  17, 43, 22,  9],
  [35, -47, 46, -46,  -8,   9, 50, 17, 12],
  [48, -50, 42, -46,  35,  54, 55,  8, 27],
  [71, -43, 49, -44,  42,  45, 63, 23, 10],
  [80, -37, 44, -39,  28,  39, 65, 29,  8],
]

const shoulder: Bed[] = [
  [ 0, -41, 48, -36, 27, 38, 65, 13, 10],
  [14, -46, 44, -41, 30, 31, 60, 16, 15],
  [20, -50, 44, -41, 48, 35, 59,  8, 19],
  [41, -44, 48, -40, 41, 30, 48, 14, 25],
  [46, -43, 50, -40, 40, 50, 43, 16, 21],
  [58, -48, 44, -39, 35, 46, 38,  9,  8],
  [76, -44, 43, -35, 24, 24, 35,  9,  8],
]

// Successive breaks migrate across the hanging root. A tilted knife-edge
// at the toe opens out into a much wider torso above the last shear.
const spine: Bed[] = [
  [  0, -23, -18,   1,  7,  5, 46, 17, 12,  1],
  [ 13, -29,  -5,  -9, 15, 12, 42, 15,  9,  3],
  [ 25, -34,   5, -17, 27, 16, 45, 12, 16,  5],
  [ 33, -42,  16, -28, 36, 17, 48,  8, 19,  6],
  [ 38, -42,  31, -36, 41, 21, 48, 12, 20,  9],
  [ 46, -51,  49, -44, 49, 31, 50, 13, 16, 12],
  [ 67, -47,  47, -41, 43, 39, 60, 25, 10,  8],
  [100, -49,  50, -43, 27, 46, 71, 20,  9, 14],
]

function strata(beds: Bed[], dip: number, slip = 0, toeCut = 0): Shell {
  return beds.map(([height, left, right, back, a, b, station, l, r, cleft], row) => {
    const width = right - left, t = station / 100, lc = l / 100, rc = r / 100
    const al = a - back, bl = b - back
    // Displace the right lip at internal beds only so each cap stays planar.
    const crown = row === beds.length - 1
    const offset = row > 0 && !crown ? slip : 0
    const front = cleft
      ? [[t - .045, a], [t, Math.min(a, b) - cleft, offset / 2], [t + .036, b, offset]]
      : [[t - .09, a], [t + .065, b, offset]]
    // Clockwise in XZ, cylindrical seam on the buried rear.
    const outline = [
      [.26, back], [.10, back + .025 * al], [.018, back + .15 * al],
      [0, back + .49 * al], [lc * .13, a - .22 * al], [lc, a - .032 * al],
      ...front,
      [1 - rc, b - .038 * bl, offset], [1 - rc * .15, b - .22 * bl, offset],
      [1, b - .34 * bl, offset], [.95, back + .43 * bl, offset],
      [.99, back + .34 * bl, offset / 2], [.97, back + .12 * bl], [.77, back + .027 * bl],
    ]
    return outline.map(([s, z, displacement = 0]) => {
      const x = left + s * width
      const y = height + dip * x + (crown ? .035 : -.045) * z + displacement
      return new THREE.Vector3(x, row === 0 ? y + toeCut * (x - left) : y, z)
    })
  })
}

type FaultSection = [
  height: number, gap: number, outside: number, back: number,
  nose: number, cornerCut: number, retreat: number,
]

// The fracture changes strike inside the block, and reverses dip near the
// crown. Both lips follow the same broken plane all the way to the back.
function faultX(y: number, z: number) {
  return .43 * (y - 57) - .68 * Math.max(0, y - 62) - .14 * z + .28 * Math.max(0, z + 8)
}

function faultBlock(side: -1 | 1, sections: FaultSection[]): Shell {
  return sections.map(([height, gap, outside, back, nose, cut, retreat]) => {
    const point = (x: number, z: number, inner = false) => {
      const u = (inner ? faultX(height, z) : 0) + side * x
      return new THREE.Vector3(u, height - .1 * u + .046 * z, z)
    }
    const ring = [
      point(outside - 8, back), point(gap + 6, back + 2, true),
      point(gap, back + 9, true), point(gap, -8, true),
      point(gap, nose - 8, true), point(gap + 4, nose, true),
      point(outside - cut, nose - retreat), point(outside - cut * .24, nose - retreat - 14),
      point(outside, 9), point(outside - 2, back + 16), point(outside - 6, back + 4),
    ]
    return side < 0 ? ring.reverse() : ring
  })
}

function fissure(): Shell[] {
  return [
    faultBlock(-1, [
      [  0, 2, 39, -32, 29,  6,  2], [ 19, 2, 47, -41, 36,  9,  4],
      [ 26, 2, 50, -40, 49, 11,  5], [ 62, 2, 42, -38, 42, 17,  4],
      [ 77, 2, 48, -37, 39, 12,  4], [ 82, 3, 47, -37, 28,  9,  2],
      [100, 6, 30, -32, 36,  7,  0],
    ]),
    faultBlock(1, [
      [  3, 3, 48, -38, 43, 19, 10], [ 17, 2, 41, -40, 41, 15,  6],
      [ 22, 2, 42, -39, 29,  8,  0], [ 49, 2, 50, -38, 34, 12,  3],
      [ 57, 2, 49, -37, 50, 12,  7], [ 62, 2, 48, -37, 48, 10,  6],
      [ 92, 4, 40, -31, 36,  8,  4],
    ]),
  ]
}

// The boulder lies on a level fracture. Its opposite break cuts obliquely
// through the whole slab. One missing flake only affects the exposed corner.
function boulder(): Shell {
  const outline = [
    [-29, -40], [-48, -21], [-41,  -2], [-50, 12], [-32,  34],
    [  0,  45], [  5,  28], [ 17,  36], [ 49, -5], [ 42, -23],
    [ 28, -40], [ 11, -35], [ -3, -43],
  ]
  // Height, extent, lateral shear, slope of the break, flake displacement.
  return [
    [ 0, .84, -3,    0,   0],
    [12,   1, -5, -.08,   0],
    [25, .98, -1, -.17,   0],
    [31, .97,  0, -.15, -11],
    [39, .96,  1, -.13, -11],
    [43, .95,  2, -.11,  -3],
    [58, .88,  8,  .09,   1],
    [79, .68, 15,  .38,   0],
  ].map(([height, scale, shift, slope, flake]) => outline.map(([u, v]) => {
    const x = scale * u + shift
    const z = scale * v + flake * Math.max(0, (v - u - 21) / 50)
    return new THREE.Vector3(x, height - slope * (x - .35 * z), z)
  }))
}

function scree(): Shell[] {
  // Distinct planforms for a split slab, a pointed wedge and a long shard.
  const outlines = [
    [[-.65,-1], [-1,-.7], [-.89,.65], [-.4,1], [-.08,.33], [.28,.82], [1,.32], [.71,-.87]],
    [[-.55,-1], [-1,-.26], [-.82,.87], [-.26,1], [1,.12], [.84,-.58], [.37,-.88]],
    [[-.8,-1], [-1,.31], [-.6,.96], [.59,.86], [.97,.35], [.77,-.72], [.3,-.94]],
  ]
  // Plan, centre XZ, half extents, height, yaw, tilt of the cleavage plane.
  const scatter = [
    [0, -24,  12, 30, 20, 41, 1.01,  .48],
    [2, -14, -38, 17, 12, 25, 1.53, -.31],
    [1,  18, -30, 15, 15, 19, 2.25,  .51],
    [2,  18,  11, 19, 13, 16, 1.49,  .37],
    [1,   3,  41, 11, 12, 12, 3.56, -.37],
    [0,  40,  -9, 12,  7,  9,  .94, -.18],
  ]
  return scatter.map(([plan, x, z, width, depth, height, yaw, tilt]) => {
    const rotation = new THREE.Euler(0, yaw, 0)
    const centre = new THREE.Vector3(x, 0, z)
    return [[0, .81], [.2, 1], [.69, .9], [1, .73]].map(([t, scale]) =>
      outlines[plan].map(([u, v]) => {
        const y = height * t * (1 - tilt * u)
        return new THREE.Vector3(width * (scale * u + tilt * t * .32), y, depth * scale * v)
          .applyEuler(rotation).add(centre)
      }))
  })
}

interface Sculpture {
  blocks: () => Shell[]
  bevel: number
  occlusion?: (point: THREE.Vector3) => number
}

const sculptures: Record<RockMassArchetype, Sculpture> = {
  'sedimentary-pillar': { blocks: () => [strata(pillar, .115, -4)], bevel: .85 },
  'fault-ledge': { blocks: () => [strata(ledge, -.10, 5)], bevel: .72 },
  'overhang-brow': { blocks: () => [strata(brow, .15, -7)], bevel: .95 },
  'fissured-block': {
    blocks: fissure, bevel: .75,
    // The two walls face each other across a gap without a shared concave
    // edge. Fade the occlusion with clearance from the fault.
    occlusion: ({ x, y, z }) => Math.max(0, 1 - Math.abs(x - faultX(y + .1 * x - .046 * z, z)) / 10),
  },
  'weathered-shoulder': { blocks: () => [strata(shoulder, -.085, 3)], bevel: .9 },
  'island-spine': { blocks: () => [strata(spine, .12, 0, 1.18)], bevel: .9 },
  'talus-boulder': { blocks: () => [boulder()], bevel: 1 },
  'talus-scree': { blocks: scree, bevel: .38 },
}

export const ROCK_ARCHETYPES = Object.keys(sculptures) as readonly RockMassArchetype[]

// Trim straight strips along the arrises. An asymmetric bevel keeps a
// definite crease on the longer plane, even on shallow cleavage angles.
function chamfer(shell: Shell, { bevel }: Sculpture): Shell {
  const cut = (p: THREE.Vector3, q: THREE.Vector3, width: number) =>
    p.clone().lerp(q, Math.min(.22, width / p.distanceTo(q)))
  const rows = shell.flatMap((ring, j) => {
    if (j === 0 || j === shell.length - 1) return [ring]
    return [
      ring.map((p, i) => cut(p, shell[j - 1][i], bevel)),
      ring.map((p, i) => cut(p, shell[j + 1][i], bevel * .4)),
    ]
  })
  // Keep acute V-shaped joints sharp from root to crown. Their sheltered
  // inner edges have no exposed arris to wear down.
  const joint = shell[0].map((_, i) => shell.every(ring => {
    const n = ring.length, p = ring[i], a = ring[(i + n - 1) % n], b = ring[(i + 1) % n]
    const ux = p.x - a.x, uz = p.z - a.z, vx = b.x - p.x, vz = b.z - p.z
    return ux * vz > uz * vx && ux * vx + uz * vz < 0
  }))
  return rows.map(ring => ring.flatMap((p, i) => {
    if (joint[i]) return [p]
    const n = ring.length
    return [cut(p, ring[(i + n - 1) % n], bevel * .4), cut(p, ring[(i + 1) % n], bevel)]
  }))
}

function fitToSpan(points: THREE.Vector3[], archetype: RockMassArchetype) {
  const { span } = ROCK_SHAPE_CONTRACTS[archetype]
  const bounds = new THREE.Box3().setFromPoints(points)
  const centre = bounds.getCenter(new THREE.Vector3())
  const scale = new THREE.Vector3(...span).divide(bounds.getSize(new THREE.Vector3()))
  for (const point of points) point.sub(centre).multiply(scale)
}

interface Surface {
  points: THREE.Vector3[]
  uv: THREE.Vector2[]
  indices: number[]
  charts: number[]
}

// A cylindrical chart follows the full surface distance across ledges and
// undercuts. All rows share the same U stops, so a joint stays continuous.
function stops(lengths: number[]) {
  const total = lengths.reduce((a, b) => a + b, 0)
  let distance = 0
  return [0, ...lengths.map(length => (distance += length) / total)]
}

function loft(surface: Surface, rows: Shell) {
  const { points, indices, charts } = surface
  const start = surface.uv.length, n = rows[0].length
  const u = stops(rows[0].map((_, i) => rows.reduce((s, r) => s + r[i].distanceTo(r[(i + 1) % n]), 0)))
  const v = stops(rows.slice(1).map((r, j) => r.reduce((s, p, i) => s + p.distanceTo(rows[j][i]), 0)))
  rows.forEach((ring, j) => ring.forEach((_, i) => surface.uv.push(new THREE.Vector2(u[i], v[j]))))
  const left = new THREE.Vector3(), right = new THREE.Vector3()
  const fold = (a: number, b: number, c: number, d: number) => {
    THREE.Triangle.getNormal(points[a], points[b], points[c], left)
    THREE.Triangle.getNormal(points[a], points[c], points[d], right)
    return left.dot(right)
  }
  for (let j = 0; j < rows.length - 1; j++) {
    for (let i = 0; i < n; i++) {
      const a = start + j * n + i, b = start + j * n + (i + 1) % n
      const c = b + n, d = a + n
      // Prefer the diagonal that leaves the two facets closest to coplanar.
      const ac = fold(a, b, c, d), bd = fold(b, c, d, a)
      const shorter = points[a].distanceToSquared(points[c]) < points[b].distanceToSquared(points[d])
      if (ac > bd + .001 || (ac >= bd - .001 && shorter)) {
        indices.push(a, b, c, a, c, d)
      } else indices.push(a, b, d, b, c, d)
      for (let k = indices.length - 6; k < indices.length; k++) {
        charts.push(i === n - 1 && (indices[k] - start) % n === 0 ? 1 : 0)
      }
    }
  }
  // The crowns can be concave. A fan from the centre would bridge the cuts.
  for (const j of [0, rows.length - 1]) {
    const contour = rows[j].map(p => new THREE.Vector2(p.x, p.z))
    const offset = start + j * n
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(contour, [])) {
      indices.push(offset + a, offset + (j ? c : b), offset + (j ? b : c))
      charts.push(2, 2, 2)
    }
  }
}

const crease = Math.cos(27 * Math.PI / 180)
const next = (corner: number) => corner % 3 === 2 ? corner - 2 : corner + 1

// Work on the welded shell before splitting UV seams. Only edge-connected
// corners can share a normal, even at the very tip of a V-shaped cut.
function finish({ points, uv, indices, charts }: Surface, cavity: Float32Array): THREE.BufferGeometry {
  const parent = indices.map((_, i) => i)
  const group = (i: number) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  const faces: THREE.Vector3[] = []
  const edges = new Map<number, number>()
  const ridge = new Float32Array(points.length)
  const across = new THREE.Vector3(), along = new THREE.Vector3()
  for (let i = 0; i < indices.length; i++) {
    const a = indices[i], b = indices[next(i)]
    if (i % 3 === 0) faces.push(THREE.Triangle.getNormal(points[a], points[b], points[indices[i + 2]], new THREE.Vector3()))
    const reverse = b * points.length + a
    const other = edges.get(reverse)
    if (other === undefined) {
      edges.set(a * points.length + b, i)
      continue
    }
    edges.delete(reverse)
    const normal = faces[Math.floor(i / 3)]
    const dot = normal.dot(faces[Math.floor(other / 3)])
    if (dot >= crease) {
      parent[group(i)] = group(next(other))
      parent[group(next(i))] = group(other)
    }
    // Signed dihedral curvature. The opposite vertex lies in front of the
    // face at a concavity. Use the strongest incident fold, independent of
    // triangulation density and of the normal split on the ridge itself.
    across.subVectors(points[indices[next(next(other))]], points[a])
    const weights = across.dot(normal) > 0 ? cavity : ridge
    const strength = Math.sqrt(Math.max(0, (1 - dot) / 2))
    weights[a] = Math.max(weights[a], strength)
    weights[b] = Math.max(weights[b], strength)
  }
  // Weight by corner angle and area. Narrow bevel strips
  // should have less influence on a broad cleavage plane.
  const normals: THREE.Vector3[] = []
  for (let i = 0; i < indices.length; i++) {
    const p = points[indices[i]], root = group(i)
    along.subVectors(points[indices[next(i)]], p)
    across.subVectors(points[indices[next(next(i))]], p)
    const dot = along.dot(across), twiceArea = along.cross(across).length()
    const n = normals[root] ??= new THREE.Vector3()
    n.addScaledVector(faces[Math.floor(i / 3)], Math.atan2(twiceArea, dot) * twiceArea)
  }

  const positions: number[] = [], directions: number[] = [], colors: number[] = [], coords: number[] = []
  const vertices = new Map<number, number>()
  const result = indices.map((id, i) => {
    const root = group(i), chart = charts[i], key = 3 * root + chart
    const existing = vertices.get(key)
    if (existing !== undefined) return existing
    const index = vertices.size
    vertices.set(key, index)
    const p = points[id], n = normals[root].normalize()
    positions.push(p.x, p.y, p.z)
    directions.push(n.x, n.y, n.z)
    if (chart === 2) coords.push(.5 + p.x, .5 + p.z)
    else coords.push(chart === 1 ? 1 : uv[id].x, uv[id].y)
    const light = .92 + .09 * ridge[id] - .3 * cavity[id] + .115 * Math.min(0, n.y)
    // 148 is the first normalised byte at or above .58.
    const shade = THREE.MathUtils.clamp(Math.round(255 * light), 148, 255) / 255
    colors.push(shade, shade, shade)
    return index
  })
  const geometry = new THREE.BufferGeometry()
  geometry.setIndex(result)
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(directions, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(coords, 2))
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

const prototypes = new Map<string, THREE.BufferGeometry>()

/**
 * Metres, AABB centre at the origin, +Y up, +X along the cliff, +Z out.
 * Share one returned geometry across an owner's InstancedMeshes and dispose
 * it with that owner. The module's CPU-only prototypes never reach the GPU.
 */
export function buildRockArchetypeGeometry(archetype: RockMassArchetype, lod: RockArchetypeLod = 'high'): THREE.BufferGeometry {
  const key = archetype + '/' + lod
  let prototype = prototypes.get(key)
  if (!prototype) {
    const sculpture = sculptures[archetype]
    const blocks = sculpture.blocks().map(shell => lod === 'high' ? chamfer(shell, sculpture) : shell)
    const points = blocks.flat(2)
    const cavity = sculpture.occlusion ? Float32Array.from(points, sculpture.occlusion) : new Float32Array(points.length)
    fitToSpan(points, archetype)
    const surface: Surface = { points, indices: [], uv: [], charts: [] }
    for (const block of blocks) loft(surface, block)
    prototype = finish(surface, cavity)
    prototypes.set(key, prototype)
  }
  return prototype.clone()
}
