import { Box3, BoxGeometry, BufferAttribute, BufferGeometry, Matrix3, Matrix4, Vector3 } from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { setGeometryBounds } from './geometry-bounds.js'
import type { ResourceTracker } from './resource-tracker.js'

type Point = [number, number, number]
type Shape = {
  vertices: ArrayLike<number>
  normals: ArrayLike<number>
  uvs: ArrayLike<number>
  indices?: ArrayLike<number>
}
export type ArchitecturalPart = { shape: Shape; at: Point }

// Only CPU data of local primitives. Never cache a wall, its transform,
// a material, or an assembled GPU buffer. Bound growth during live edits.
const caches = new WeakMap<ResourceTracker, Map<string, Shape>>()

export function architecturalShape(geometry: BufferGeometry): Shape {
  const { position, normal, uv } = geometry.attributes
  const shape = { vertices: position.array, normals: normal.array, uvs: uv.array, indices: geometry.index?.array }
  geometry.dispose()
  return shape
}

// One sharp box always has the same six faces and UV seams. Build only
// its local coordinates and face directions, without a temporary Three
// geometry, index, groups and UV buffer for every beam and tower segment.
const cube = architecturalShape(new BoxGeometry(2, 2, 2))
// Opposite faces supply all eight corners. Resolve the remaining seams
// once so a tilted beam transforms each position exactly once.
const cornerOffsets = new Uint8Array(cube.vertices.length / 3)
for (let i = 0; i < cube.vertices.length; i += 3) {
  let j = 0
  while (cube.vertices[i] !== cube.vertices[j] || cube.vertices[i + 1] !== cube.vertices[j + 1] ||
    cube.vertices[i + 2] !== cube.vertices[j + 2]) j += 3
  cornerOffsets[i / 3] = j
}
const identity = new Matrix3()
export function boxShape([width, height, depth]: Point, rotation?: Matrix4) {
  const vertices = new Float32Array(cube.vertices.length)
  const x = Math.fround(width / 2), y = Math.fround(height / 2), z = Math.fround(depth / 2)
  const point = rotation && new Vector3()
  for (let i = 0; i < vertices.length; i += 3) {
    if (rotation && point) {
      const j = cornerOffsets[i / 3]
      if (i === j) {
        point.set(x * cube.vertices[i], y * cube.vertices[i + 1], z * cube.vertices[i + 2]).applyMatrix4(rotation)
        vertices[i] = point.x
        vertices[i + 1] = point.y
        vertices[i + 2] = point.z
      } else {
        vertices[i] = vertices[j]
        vertices[i + 1] = vertices[j + 1]
        vertices[i + 2] = vertices[j + 2]
      }
    } else {
      vertices[i] = x * cube.vertices[i]
      vertices[i + 1] = y * cube.vertices[i + 1]
      vertices[i + 2] = z * cube.vertices[i + 2]
    }
  }
  if (!rotation || !point) return { ...cube, vertices }
  const normal = new Matrix3().getNormalMatrix(rotation)
  const normals = new Float32Array(cube.normals.length)
  for (let i = 0; i < normals.length; i += 12) {
    point.fromArray(cube.normals, i).applyNormalMatrix(normal)
    // Match the second normalization after Float32 rounding in translate().
    point.set(Math.fround(point.x), Math.fround(point.y), Math.fround(point.z)).applyNormalMatrix(identity)
    for (let j = i; j < i + 12; j += 3) {
      normals[j] = point.x
      normals[j + 1] = point.y
      normals[j + 2] = point.z
    }
  }
  return { vertices, normals, uvs: cube.uvs, indices: cube.indices }
}

/** Preserve the original bevel, face normals and UV seams. RoundedBoxGeometry
 * expands a grid to triangle soup, with many bit-identical repeated vertices.
 * Only fold duplicates within a template. Never snap different dimensions. */
function roundedShape(geometry: RoundedBoxGeometry): Shape {
  const { position, normal, uv } = geometry.attributes
  const p = position.array, n = normal.array, t = uv.array
  geometry.dispose()
  // Compact the temporary triangle soup in place. The hash only selects a
  // short chain. All eight float components must still match exactly.
  const heads = new Uint16Array(512), links = new Uint16Array(position.count)
  const indices = new Uint16Array(position.count)
  let count = 0
  for (let v = 0, i = 0, u = 0; v < position.count; v++, i += 3, u += 2) {
    const key = (Math.imul(p[i] * 1e6, 31) ^ Math.imul(p[i + 1] * 1e6, 197) ^ Math.imul(p[i + 2] * 1e6, 383)) & 511
    let id = heads[key] - 1
    for (; id >= 0; id = links[id] - 1) {
      const j = id * 3
      if (p[i] === p[j] && p[i + 1] === p[j + 1] && p[i + 2] === p[j + 2] &&
        n[i] === n[j] && n[i + 1] === n[j + 1] && n[i + 2] === n[j + 2] &&
        t[u] === t[id * 2] && t[u + 1] === t[id * 2 + 1]) break
    }
    if (id < 0) {
      id = count++
      links[id] = heads[key]
      heads[key] = id + 1
      const j = id * 3
      p[j] = p[i]; p[j + 1] = p[i + 1]; p[j + 2] = p[i + 2]
      n[j] = n[i]; n[j + 1] = n[i + 1]; n[j + 2] = n[i + 2]
      t[id * 2] = t[u]; t[id * 2 + 1] = t[u + 1]
    }
    indices[v] = id
  }
  return { vertices: p.slice(0, count * 3), normals: n.slice(0, count * 3), uvs: t.slice(0, count * 2), indices }
}

export function architecturalBox(tracker: ResourceTracker, size: Point, at: Point, angle: number,
  axis: 'x' | 'y' | 'z', radius = 0): ArchitecturalPart {
  let cache = caches.get(tracker)
  if (!cache) caches.set(tracker, cache = new Map())
  const key = axis + '/' + angle + '/' + radius + '/' + size[0] + '/' + size[1] + '/' + size[2]
  let shape = cache.get(key)
  if (!shape) {
    const rotation = new Matrix4()
    if (axis === 'x') rotation.makeRotationX(angle)
    else if (axis === 'y') rotation.makeRotationY(angle)
    else rotation.makeRotationZ(angle)
    if (radius) {
      const box = new RoundedBoxGeometry(...size, 1, radius)
      box.applyMatrix4(rotation).translate(0, 0, 0)
      shape = roundedShape(box)
    } else shape = boxShape(size, angle ? rotation : undefined)
    if (cache.size >= 384) cache.delete(cache.keys().next().value!)
    cache.set(key, shape)
  }
  return { shape, at }
}

// Preserve the same Float32 rounding and normal renormalization as a final
// geometry.scale(-1,1,1), once per immutable template rather than every part.
const reflection = new Matrix3().getNormalMatrix(new Matrix4().makeScale(-1, 1, 1))
const reflected = new WeakMap<Shape, Float32Array>()
function reflectedNormals(shape: Shape) {
  let normals = reflected.get(shape)
  if (!normals) {
    normals = new Float32Array(shape.normals)
    const direction = new Vector3()
    for (let i = 0; i < normals.length; i += 3) {
      direction.fromArray(normals, i).applyNormalMatrix(reflection)
      normals[i] = direction.x
      normals[i + 1] = direction.y
      normals[i + 2] = direction.z
    }
    reflected.set(shape, normals)
  }
  return normals
}

/** Allocate exactly one independent, indexed geometry for a detail batch,
 * in source triangle order. Each LOD and each floor owns its own output. */
export function assembleArchitecture(parts: ArchitecturalPart[], mirrorX = false) {
  if (!parts.length) return
  let vertices = 0, count = 0
  for (const { shape } of parts) {
    vertices += shape.vertices.length / 3
    count += shape.indices?.length ?? shape.vertices.length / 3
  }
  const p = new Float32Array(vertices * 3), n = new Float32Array(vertices * 3), uv = new Float32Array(vertices * 2)
  const indices = vertices > 65535 ? new Uint32Array(count) : new Uint16Array(count)
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  let vertex = 0, cursor = 0
  for (const { shape, at: [x, y, z] } of parts) {
    const positions = shape.vertices, ids = shape.indices
    for (let i = 0, j = vertex * 3; i < positions.length; i += 3, j += 3) {
      p[j] = mirrorX ? -Math.fround(positions[i] + x) + 0 : positions[i] + x
      p[j + 1] = positions[i + 1] + y
      p[j + 2] = positions[i + 2] + z
      minX = Math.min(minX, p[j]); maxX = Math.max(maxX, p[j])
      minY = Math.min(minY, p[j + 1]); maxY = Math.max(maxY, p[j + 1])
      minZ = Math.min(minZ, p[j + 2]); maxZ = Math.max(maxZ, p[j + 2])
    }
    n.set(mirrorX ? reflectedNormals(shape) : shape.normals, vertex * 3)
    uv.set(shape.uvs, vertex * 2)
    if (mirrorX) {
      const length = ids?.length ?? positions.length / 3
      for (let i = 0; i < length; i += 3) {
        indices[cursor++] = vertex + (ids ? ids[i] : i)
        indices[cursor++] = vertex + (ids ? ids[i + 2] : i + 2)
        indices[cursor++] = vertex + (ids ? ids[i + 1] : i + 1)
      }
    } else if (ids) for (let i = 0; i < ids.length; i++) indices[cursor++] = vertex + ids[i]
    else for (let i = 0; i < positions.length / 3; i++) indices[cursor++] = vertex + i
    vertex += positions.length / 3
  }
  const geometry = new BufferGeometry()
  setGeometryBounds(geometry, p, new Box3(new Vector3(minX, minY, minZ), new Vector3(maxX, maxY, maxZ)))
  geometry.setAttribute('position', new BufferAttribute(p, 3))
  geometry.setAttribute('normal', new BufferAttribute(n, 3))
  geometry.setAttribute('uv', new BufferAttribute(uv, 2))
  geometry.setIndex(new BufferAttribute(indices, 1))
  return geometry
}
