import { BoxGeometry, BufferAttribute, BufferGeometry } from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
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

/** Preserve the original bevel, face normals and UV seams. RoundedBoxGeometry
 * expands a grid to triangle soup, with many bit-identical repeated vertices.
 * Only fold duplicates within a template. Never snap different dimensions. */
function roundedShape(geometry: RoundedBoxGeometry): Shape {
  const source = architecturalShape(geometry)
  const seen = new Map<string, number>()
  const vertices: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = []
  for (let i = 0, u = 0; i < source.vertices.length; i += 3, u += 2) {
    const p = source.vertices, n = source.normals, t = source.uvs
    const key = [p[i], p[i + 1], p[i + 2], n[i], n[i + 1], n[i + 2], t[u], t[u + 1]].join('/')
    let id = seen.get(key)
    if (id === undefined) {
      id = seen.size
      seen.set(key, id)
      vertices.push(p[i], p[i + 1], p[i + 2])
      normals.push(n[i], n[i + 1], n[i + 2])
      uvs.push(t[u], t[u + 1])
    }
    indices.push(id)
  }
  return { vertices: new Float32Array(vertices), normals: new Float32Array(normals),
    uvs: new Float32Array(uvs), indices: new Uint16Array(indices) }
}

export function architecturalBox(tracker: ResourceTracker, size: Point, at: Point, angle: number,
  axis: 'x' | 'y', radius = 0): ArchitecturalPart {
  let cache = caches.get(tracker)
  if (!cache) caches.set(tracker, cache = new Map())
  const key = [axis, angle, radius, ...size].join('/')
  let shape = cache.get(key)
  if (!shape) {
    const box = radius ? new RoundedBoxGeometry(...size, 1, radius) : new BoxGeometry(...size)
    if (axis === 'x') box.rotateX(angle)
    else box.rotateY(angle)
    // Match the final normal normalization performed by .translate().
    box.translate(0, 0, 0)
    shape = box instanceof RoundedBoxGeometry ? roundedShape(box) : architecturalShape(box)
    if (cache.size >= 384) cache.delete(cache.keys().next().value!)
    cache.set(key, shape)
  }
  return { shape, at }
}

/** Allocate exactly one independent, indexed geometry for a detail batch,
 * in source triangle order. Each LOD and each floor owns its own output. */
export function assembleArchitecture(parts: ArchitecturalPart[]) {
  if (!parts.length) return
  let vertices = 0, count = 0
  for (const { shape } of parts) {
    vertices += shape.vertices.length / 3
    count += shape.indices?.length ?? shape.vertices.length / 3
  }
  const p = new Float32Array(vertices * 3), n = new Float32Array(vertices * 3), uv = new Float32Array(vertices * 2)
  const indices = vertices > 65535 ? new Uint32Array(count) : new Uint16Array(count)
  let vertex = 0, cursor = 0
  for (const { shape, at: [x, y, z] } of parts) {
    const positions = shape.vertices, ids = shape.indices
    for (let i = 0, j = vertex * 3; i < positions.length; i += 3, j += 3) {
      p[j] = positions[i] + x
      p[j + 1] = positions[i + 1] + y
      p[j + 2] = positions[i + 2] + z
    }
    n.set(shape.normals, vertex * 3)
    uv.set(shape.uvs, vertex * 2)
    if (ids) for (let i = 0; i < ids.length; i++) indices[cursor++] = vertex + ids[i]
    else for (let i = 0; i < positions.length / 3; i++) indices[cursor++] = vertex + i
    vertex += positions.length / 3
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(p, 3))
  geometry.setAttribute('normal', new BufferAttribute(n, 3))
  geometry.setAttribute('uv', new BufferAttribute(uv, 2))
  geometry.setIndex(new BufferAttribute(indices, 1))
  return geometry
}
