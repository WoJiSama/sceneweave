import * as THREE from 'three'
import { finishBuild } from './build-steps.js'

const angles = {
  ground: 45, slope: 28, rock: 24, 'floating-rock': 27,
  'excavation-ceiling': 48, 'excavation-wall': 32, 'excavation-floor': 45,
}
export type RockFaceKind = keyof typeof angles
interface Surface {
  geometry: THREE.BufferGeometry
  rock: boolean
  turf?: boolean
  kind?: RockFaceKind
  /** In index order, after removal of collapsed triangles. */
  faceKinds?: readonly RockFaceKind[]
  folded?: Uint8Array
  curvedGuide?: (x: number, z: number) => boolean
  /** Unclassified heightfields have no geology facets. */
  heightfield?: boolean
}
const bendAngle = 36
const cosine = Float32Array.from({ length: 49 }, (_, angle) => Math.cos(angle * Math.PI / 180))
const next = (i: number) => i % 3 === 2 ? i - 2 : i + 1
const clamp = (x: number) => Math.min(1, Math.max(0, x))

// Same rounding and full coordinate comparisons as rockVertexIndex. Both
// the per-tile mm pass and the GPU seam pass have a known upper bound.
export function weldTable(count: number, step: number) {
  const mask = 2 ** Math.ceil(Math.log2(Math.max(1, count))) - 1
  const heads = new Int32Array(mask + 1).fill(-1)
  const links = new Int32Array(count)
  const positions = new Float64Array(count * 3)
  let size = 0
  return (px: number, py: number, pz: number) => {
    const x = Math.round(px / step), y = Math.round(py / step), z = Math.round(pz / step)
    const hash = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)
    const bucket = (hash ^ (hash >>> 16)) & mask
    for (let i = heads[bucket]; i !== -1; i = links[i]) {
      if (positions[3 * i] === x && positions[3 * i + 1] === y && positions[3 * i + 2] === z) return i
    }
    positions[3 * size] = x
    positions[3 * size + 1] = y
    positions[3 * size + 2] = z
    links[size] = heads[bucket]
    heads[bucket] = size
    return size++
  }
}

/** The authored mesh is never displaced. Resolve edge-connected fans by
 * position across materials and tiles, then copy a UV vertex only if it
 * belongs to more than one fan. Two solids touching at a point stay separate. */
export function* rockNormalSteps(surfaces: Surface[], exportStatic = false) {
  const capacity = surfaces.reduce((n, { geometry }) => n + (geometry.index ? geometry.getAttribute('position').count : 0), 0)
  const id = weldTable(capacity, 1e-6)
  let vertices = 0
  const entries = []
  for (const surface of surfaces) {
    const { geometry } = surface
    if (!geometry.index) continue
    const p = geometry.getAttribute('position')
    const ids = new Int32Array(p.count)
    for (let i = 0; i < p.count; i++) {
      if ((i & 4095) === 4095) yield
      ids[i] = id(p.getX(i), p.getZ(i), p.getY(i))
      vertices = Math.max(vertices, ids[i] + 1)
    }
    entries.push({ ...surface, p, ids, index: geometry.index, offset: 0 })
  }
  yield
  // The heightfield's existing normals already cover the interior of a
  // gentle meadow. Include its complete fans only at tile and material
  // seams. A slope or folded surface still gets the full crease pass.
  const active = new Uint8Array(vertices)
  for (const { geometry, ids, turf, folded } of entries) {
    const normal = geometry.getAttribute('normal')
    for (let i = 0; i < ids.length; i++) {
      if ((i & 16383) === 16383) yield
      active[ids[i]] = !turf || active[ids[i]] || folded?.[i] || !normal || normal.getY(i) < .93 ? 2 : 1
    }
  }
  let length = 0
  for (const entry of entries) {
    entry.offset = length
    length += entry.index.count
  }
  if (!length) return
  const limits = new Uint8Array(length / 3)
  const cave = new Uint8Array(length / 3)
  for (const { offset, index, kind, faceKinds } of entries) {
    const start = offset / 3, end = start + index.count / 3
    if (faceKinds) {
      for (let i = start; i < end; i++) {
        if ((i & 8191) === 8191) yield
        const part = faceKinds[i - start] ?? kind ?? 'ground'
        limits[i] = angles[part]
        cave[i] = +part.startsWith('excavation-')
      }
    } else {
      limits.fill(angles[kind ?? 'ground'], start, end)
      if (kind?.startsWith('excavation-')) cave.fill(1, start, end)
    }
  }
  const parent = new Int32Array(length)
  const unit = new Float32Array(length)
  const unitAngles = new Float32Array(length)
  const sums = new Float32Array(length * 3)
  yield
  // Sparse adjacency at the origin of each oriented edge. A grid vertex
  // has a handful of neighbours. Avoid allocating a Map entry per edge.
  const edges = new Int32Array(vertices).fill(-1)
  const previous = new Int32Array(length)
  const ends = new Int32Array(length)
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), n = new THREE.Vector3()
  function find(i: number): number {
    while (i !== parent[i]) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  function connect(i: number, j: number) {
    const a = find(i), b = find(j)
    if (a !== b) parent[a] = b
  }
  function edge(i: number, u: number, v: number, f: number) {
    if (u === v) return
    let other = edges[v]
    while (other >= 0 && ends[other] !== u) other = previous[other]
    if (other < 0) {
      previous[i] = edges[u]
      edges[u] = i
      ends[i] = v
      return
    }
    ends[other] = -1
    const g = other - other % 3
    // The mouth of a cut is a deliberate boundary. Else use the stricter
    // incident face, in either traversal order. Relax only horizontal turns
    // between upright walls on a continuous guide, never a ledge or diagonal.
    if (cave[f / 3] !== cave[g / 3]) return
    const left = limits[f / 3], right = limits[g / 3]
    let angle = Math.min(left, right)
    if (left === bendAngle || right === bendAngle) {
      const y1 = unit[f + 1], y2 = unit[g + 1]
      if (left !== right || Math.max(Math.abs(y1), Math.abs(y2)) > .32 || Math.abs(y1 - y2) > .09) angle = angles.rock
    }
    if (unit[f] * unit[g] + unit[f + 1] * unit[g + 1] + unit[f + 2] * unit[g + 2] < cosine[angle] - 1e-7) return
    connect(i, next(other))
    connect(next(i), other)
  }
  // Weight by corner angle. An extra weld station, or a skew triangle
  // split by an arch, cannot bias the average towards the denser side.
  for (const { offset, p, index, ids, heightfield, curvedGuide } of entries) {
    for (let i = 0; i < index.count; i += 3) {
      if ((i & 1023) === 0) yield
      const ia = index.getX(i), ib = index.getX(i + 1), ic = index.getX(i + 2)
      const f = i + offset
      if (active[ids[ia]] !== 2 && active[ids[ib]] !== 2 && active[ids[ic]] !== 2) continue
      a.fromBufferAttribute(p, ia); b.fromBufferAttribute(p, ib); c.fromBufferAttribute(p, ic)
      ab.subVectors(b, a); ac.subVectors(c, a)
      n.crossVectors(ab, ac)
      const area = n.length()
      n.multiplyScalar(1 / (area || 1))
      unit[f] = n.x
      unit[f + 1] = n.y
      unit[f + 2] = n.z
      if (heightfield && n.y < 1 / Math.sqrt(3.04)) limits[f / 3] = angles.slope
      if (curvedGuide && limits[f / 3] === angles.rock && Math.abs(n.y) <= .32 &&
          (curvedGuide(a.x, a.z) || curvedGuide(b.x, b.z) || curvedGuide(c.x, c.z))) limits[f / 3] = bendAngle
      const dot = ab.dot(ac)
      unitAngles[f] = Math.atan2(area, dot)
      unitAngles[f + 1] = Math.atan2(area, ab.lengthSq() - dot)
      unitAngles[f + 2] = Math.max(0, Math.PI - unitAngles[f] - unitAngles[f + 1])
      parent[f] = f; parent[f + 1] = f + 1; parent[f + 2] = f + 2
      if (active[ids[ia]] === 2 || active[ids[ib]] === 2) edge(f, ids[ia], ids[ib], f)
      if (active[ids[ib]] === 2 || active[ids[ic]] === 2) edge(f + 1, ids[ib], ids[ic], f)
      if (active[ids[ic]] === 2 || active[ids[ia]] === 2) edge(f + 2, ids[ic], ids[ia], f)
    }
  }
  for (let i = 0; i < length; i++) {
    if ((i & 8191) === 0) yield
    if (unitAngles[i] === 0) continue
    const j = 3 * find(i), f = i - i % 3
    for (let k = 0; k < 3; k++) sums[j + k] += unitAngles[i] * unit[f + k]
  }
  for (const { geometry, p, index, offset, rock, ids } of entries) {
    const first = new Int32Array(p.count).fill(-1)
    const copies: number[] = [], fans: number[] = []
    const extra = new Map<number, number>()
    let indices: Uint32Array | undefined
    for (let i = 0; i < index.count; i++) {
      if ((i & 8191) === 0) yield
      const vertex = index.getX(i)
      if (active[ids[vertex]] !== 2) continue
      const fan = find(offset + i)
      if (first[vertex] < 0) first[vertex] = fan
      if (first[vertex] !== fan) {
        indices ??= new Uint32Array(index.array)
        const key = fan * p.count + vertex
        const copy = extra.get(key) ?? copies.length
        if (copy === copies.length) {
          extra.set(key, copy)
          copies.push(vertex)
          fans.push(fan)
        }
        indices[i] = p.count + copy
      }
    }
    if (indices) {
      for (const [name, attribute] of Object.entries(geometry.attributes)) {
        if (name === 'normal') continue
        const size = attribute.itemSize
        const data = new (attribute.array.constructor as THREE.TypedArrayConstructor)((p.count + copies.length) * size)
        data.set(attribute.array)
        for (let i = 0; i < copies.length; i++) {
          if ((i & 8191) === 8191) yield
          const vertex = copies[i]
          for (let k = 0; k < size; k++) data[(p.count + i) * size + k] = data[vertex * size + k]
        }
        geometry.setAttribute(name, new THREE.BufferAttribute(data, size, attribute.normalized))
      }
      geometry.setIndex(new THREE.BufferAttribute(p.count + copies.length <= 65535 ? new Uint16Array(indices) : indices, 1))
    }
    const normals = new Float32Array((p.count + copies.length) * 3)
    const original = geometry.getAttribute('normal')
    const colors = geometry.getAttribute('color')
    for (let i = 0; i < normals.length / 3; i++) {
      if ((i & 4095) === 0) yield
      const fan = i < p.count ? first[i] : fans[i - p.count]
      if (fan >= 0) n.fromArray(sums, fan * 3).normalize()
      else if (original) n.fromBufferAttribute(original, i)
      else n.set(0, 1, 0)
      if (!n.lengthSq()) n.set(0, 1, 0)
      normals[i * 3] = n.x
      normals[i * 3 + 1] = n.y
      normals[i * 3 + 2] = n.z
      if (colors) {
        // Only the isolated glTF build lacks the runtime indirect light hook.
        const occlusion = exportStatic && rock ? 1 - .29 * Math.max(0, -n.y) : 1
        colors.setXYZ(i, clamp(colors.getX(i) * occlusion), clamp(colors.getY(i) * occlusion),
          clamp(colors.getZ(i) * (.22 + .78 * occlusion)))
        if (colors.itemSize === 4) colors.setW(i, clamp(colors.getW(i)))
      }
    }
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  }
}

export function rockNormals(surfaces: Surface[], exportStatic = false) {
  return finishBuild(rockNormalSteps(surfaces, exportStatic))
}
