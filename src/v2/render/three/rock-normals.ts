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

// Only the terrain builder supplies these private, immutable mesh pieces.
// A crease can cross a material or tile, so validate the entire ordered
// layout and guide input before replaying any of the splits.
interface NormalInputs { pieces: readonly object[][]; guides: string }
interface Split { copies: Uint32Array; indices: Uint16Array | Uint32Array }
interface NormalResult { normal: Float32Array; split?: Split }
interface NormalPlan { pieces: WeakRef<object>[][]; guides: string; result: NormalResult[] }
const plans = new WeakMap<object, NormalPlan>()
const recent: { key: WeakRef<object>; bytes: number }[] = []
const normalBudget = 8 * 1024 * 1024

function publishNormals(key: object, inputs: NormalInputs, result: NormalResult[]) {
  const bytes = result.reduce((sum, { normal, split }) => sum + normal.byteLength +
    (split ? split.copies.byteLength + split.indices.byteLength : 0), 0)
  if (bytes > normalBudget) return
  let available = normalBudget - bytes
  for (let i = recent.length - 1; i >= 0; i--) {
    const owner = recent[i].key.deref()
    if (owner === key || !owner) recent.splice(i, 1)
    else if (available >= recent[i].bytes) available -= recent[i].bytes
    else {
      plans.delete(owner)
      recent.splice(i, 1)
    }
  }
  recent.push({ key: new WeakRef(key), bytes })
  plans.set(key, { pieces: inputs.pieces.map(group => group.map(piece => new WeakRef(piece))), guides: inputs.guides, result })
}

function* splitAttributes(geometry: THREE.BufferGeometry, count: number, copies: ArrayLike<number>) {
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    if (name === 'normal') continue
    const size = attribute.itemSize
    const data = new (attribute.array.constructor as THREE.TypedArrayConstructor)((count + copies.length) * size)
    data.set(attribute.array)
    for (let i = 0; i < copies.length; i++) {
      if ((i & 8191) === 8191) yield
      const vertex = copies[i]
      for (let k = 0; k < size; k++) data[(count + i) * size + k] = data[vertex * size + k]
    }
    geometry.setAttribute(name, new THREE.BufferAttribute(data, size, attribute.normalized))
  }
}

function* replayNormals(surfaces: Surface[], plan: NormalPlan) {
  for (let i = 0; i < surfaces.length; i++) {
    const { geometry } = surfaces[i]
    const { normal, split } = plan.result[i]
    if (split) {
      yield* splitAttributes(geometry, geometry.getAttribute('position').count, split.copies)
      geometry.setIndex(new THREE.BufferAttribute(split.indices.slice(), 1))
    }
    geometry.setAttribute('normal', new THREE.BufferAttribute(normal.slice(), 3))
    // Colours and UVs are supplied by this mount's material and lighting.
    const colors = geometry.getAttribute('color')
    if (colors) for (let j = 0; j < colors.count; j++) {
      colors.setXYZ(j, clamp(colors.getX(j)), clamp(colors.getY(j)), clamp(colors.getZ(j)))
      if (colors.itemSize === 4) colors.setW(j, clamp(colors.getW(j)))
    }
    yield
  }
}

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
export function* rockNormalSteps(surfaces: Surface[], exportStatic = false, inputs?: NormalInputs) {
  const key = !exportStatic && inputs?.pieces.length === surfaces.length && surfaces.every(s => s.geometry.index)
    ? inputs.pieces[0]?.[0] : undefined
  const plan = key && plans.get(key)
  if (plan && inputs && plan.guides === inputs.guides && plan.result.length === surfaces.length &&
    inputs.pieces.every((parts, i) => parts.length === plan.pieces[i].length &&
      parts.every((part, j) => part === plan.pieces[i][j].deref()))) {
    return yield* replayNormals(surfaces, plan)
  }
  const capacity = surfaces.reduce((n, { geometry }) => n + (geometry.index ? geometry.getAttribute('position').count : 0), 0)
  const capture = key && capacity * 12 <= normalBudget ? [] as NormalResult[] : undefined
  const id = weldTable(capacity, 1e-6)
  let vertices = 0
  const entries = []
  for (const surface of surfaces) {
    const { geometry } = surface
    if (!geometry.index) continue
    const p = geometry.getAttribute('position')
    // The geology builder produces packed XYZ buffers. Preserve accessors
    // for legacy interleaved, normalized and half-float attributes.
    const xyz = p instanceof THREE.BufferAttribute && !p.normalized && p.itemSize === 3 && p.array instanceof Float32Array
      ? p.array : undefined
    const ids = new Int32Array(p.count)
    for (let i = 0; i < p.count; i++) {
      if ((i & 4095) === 4095) yield
      ids[i] = xyz ? id(xyz[3 * i], xyz[3 * i + 2], xyz[3 * i + 1]) : id(p.getX(i), p.getZ(i), p.getY(i))
      vertices = Math.max(vertices, ids[i] + 1)
    }
    const index = geometry.index
    const packed = index.itemSize === 1 && !index.normalized &&
      (index.array instanceof Uint16Array || index.array instanceof Uint32Array) ? index.array : undefined
    entries.push({ ...surface, p, xyz, ids, index, packed, offset: 0 })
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
  const n = new THREE.Vector3()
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
  for (const { offset, p, xyz, index, packed, ids, heightfield, curvedGuide } of entries) {
    for (let i = 0; i < index.count; i += 3) {
      if ((i & 1023) === 0) yield
      const ia = packed ? packed[i] : index.getX(i)
      const ib = packed ? packed[i + 1] : index.getX(i + 1), ic = packed ? packed[i + 2] : index.getX(i + 2)
      const f = i + offset
      const a = ids[ia], b = ids[ib], c = ids[ic]
      const useA = active[a] === 2, useB = active[b] === 2, useC = active[c] === 2
      if (!useA && !useB && !useC) continue
      const ax = xyz ? xyz[ia * 3] : p.getX(ia), ay = xyz ? xyz[ia * 3 + 1] : p.getY(ia), az = xyz ? xyz[ia * 3 + 2] : p.getZ(ia)
      const bx = xyz ? xyz[ib * 3] : p.getX(ib), by = xyz ? xyz[ib * 3 + 1] : p.getY(ib), bz = xyz ? xyz[ib * 3 + 2] : p.getZ(ib)
      const cx = xyz ? xyz[ic * 3] : p.getX(ic), cy = xyz ? xyz[ic * 3 + 1] : p.getY(ic), cz = xyz ? xyz[ic * 3 + 2] : p.getZ(ic)
      const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
      const area = Math.sqrt(nx * nx + ny * ny + nz * nz)
      const scale = 1 / (area || 1), vertical = ny * scale
      unit[f] = nx * scale
      unit[f + 1] = vertical
      unit[f + 2] = nz * scale
      if (heightfield && vertical < 1 / Math.sqrt(3.04)) limits[f / 3] = angles.slope
      if (curvedGuide && limits[f / 3] === angles.rock && Math.abs(vertical) <= .32 &&
          (curvedGuide(ax, az) || curvedGuide(bx, bz) || curvedGuide(cx, cz))) limits[f / 3] = bendAngle
      const dot = ux * vx + uy * vy + uz * vz
      unitAngles[f] = Math.atan2(area, dot)
      unitAngles[f + 1] = Math.atan2(area, ux * ux + uy * uy + uz * uz - dot)
      unitAngles[f + 2] = Math.max(0, Math.PI - unitAngles[f] - unitAngles[f + 1])
      parent[f] = f; parent[f + 1] = f + 1; parent[f + 2] = f + 2
      if (useA || useB) edge(f, a, b, f)
      if (useB || useC) edge(f + 1, b, c, f)
      if (useC || useA) edge(f + 2, c, a, f)
    }
  }
  // All crease unions are complete. Accumulate each fan in index order
  // during the split pass, using its root only once. Neighbouring materials
  // can still add to that sum, so publish normals in a separate pass.
  const resolved = []
  for (const { geometry, p, index, packed, offset, rock, ids } of entries) {
    const first = new Int32Array(p.count).fill(-1)
    const copies: number[] = [], fans: number[] = []
    const extra = new Map<number, number>()
    let indices: Uint32Array | undefined
    for (let i = 0; i < index.count; i++) {
      if ((i & 8191) === 0) yield
      const vertex = packed ? packed[i] : index.getX(i)
      if (active[ids[vertex]] !== 2) continue
      const fan = find(offset + i)
      const weight = unitAngles[offset + i]
      if (weight) {
        const j = 3 * fan, f = offset + i - i % 3
        sums[j] += weight * unit[f]
        sums[j + 1] += weight * unit[f + 1]
        sums[j + 2] += weight * unit[f + 2]
      }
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
    let split: Split | undefined
    if (indices) {
      yield* splitAttributes(geometry, p.count, copies)
      const output = p.count + copies.length <= 65535 ? new Uint16Array(indices) : indices
      geometry.setIndex(new THREE.BufferAttribute(output, 1))
      if (capture) split = { copies: Uint32Array.from(copies), indices: output.slice() }
    }
    resolved.push({ geometry, rock, first, fans, split })
  }
  for (const { geometry, rock, first, fans, split } of resolved) {
    const normals = new Float32Array((first.length + fans.length) * 3)
    const original = geometry.getAttribute('normal')
    const colors = geometry.getAttribute('color')
    for (let i = 0; i < normals.length / 3; i++) {
      if ((i & 4095) === 0) yield
      const fan = i < first.length ? first[i] : fans[i - first.length]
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
    capture?.push({ normal: normals.slice(), split })
  }
  if (key && inputs && capture) publishNormals(key, inputs, capture)
}

export function rockNormals(surfaces: Surface[], exportStatic = false) {
  return finishBuild(rockNormalSteps(surfaces, exportStatic))
}
