import * as THREE from 'three'
import { canInstance } from './instance-transform.js'

export type WallDrawMesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material[]>
export const wallVertexLimit = 65_535

type RegionWall = { wall: THREE.Object3D; proxy: WallDrawMesh; detail: boolean; roofCenter?: THREE.Vector3 }
type RegionMember<T extends RegionWall> = {
  batch: T
  matrix: THREE.Matrix4
  firstVertex: number
  bounds: THREE.Box3
}

export type WallRegion<T extends RegionWall> = {
  proxy: WallDrawMesh
  members: RegionMember<T>[]
}

// A neighbourhood wider than a single street avoids drawing both sides of
// an intersection once per finish. Retain local origins and the uint16 cap.
const regionSize = 80
const relativeMatrix = new THREE.Matrix4()
const normalMatrix = new THREE.Matrix3()
const anchor = new THREE.Vector3()

function worldAnchor({ wall, roofCenter }: RegionWall, target: THREE.Vector3): THREE.Vector3 {
  return roofCenter ? target.copy(roofCenter).applyMatrix4(wall.matrixWorld) : target.setFromMatrixPosition(wall.matrixWorld)
}

/** Write directly into the final wall or region, preserving the source for picking. */
export function copyWallVertices(source: THREE.BufferGeometry, matrix: THREE.Matrix4, target: THREE.BufferGeometry, firstVertex: number) {
  // wallPart accepts only packed, unnormalized float3 attributes. Both the
  // local and regional proxies have that same layout, including on a refit.
  const m = matrix.elements, n = normalMatrix.getNormalMatrix(matrix).elements
  const positions = source.getAttribute('position').array
  const normals = source.getAttribute('normal').array
  const toPosition = target.getAttribute('position').array
  const toNormal = target.getAttribute('normal').array
  for (let i = 0, at = firstVertex * 3; i < positions.length; i += 3, at += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2]
    const w = 1 / (m[3] * x + m[7] * y + m[11] * z + m[15])
    toPosition[at] = (m[0] * x + m[4] * y + m[8] * z + m[12]) * w
    toPosition[at + 1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) * w
    toPosition[at + 2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) * w
    const a = normals[i], b = normals[i + 1], c = normals[i + 2]
    const nx = n[0] * a + n[3] * b + n[6] * c
    const ny = n[1] * a + n[4] * b + n[7] * c
    const nz = n[2] * a + n[5] * b + n[8] * c
    const scale = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1)
    toNormal[at] = nx * scale
    toNormal[at + 1] = ny * scale
    toNormal[at + 2] = nz * scale
  }
  return firstVertex + positions.length / 3
}

function transformMember<T extends RegionWall>(
  { batch, matrix, firstVertex, bounds }: RegionMember<T>,
  proxy: WallDrawMesh,
): number {
  const source = batch.proxy.geometry
  const { elements: origin } = proxy.matrixWorld
  matrix.copy(batch.wall.matrixWorld)
  const { elements } = matrix
  relativeMatrix.copy(matrix).setPosition(elements[12] - origin[12], elements[13] - origin[13], elements[14] - origin[14])
  if (!source.boundingBox) source.computeBoundingBox()
  bounds.copy(source.boundingBox!).applyMatrix4(relativeMatrix)
  return copyWallVertices(source, relativeMatrix, proxy.geometry, firstVertex)
}

function updateBounds<T extends RegionWall>({ proxy, members }: WallRegion<T>): void {
  const bounds = proxy.geometry.boundingBox ??= new THREE.Box3()
  bounds.makeEmpty()
  for (const member of members) bounds.union(member.bounds)
  bounds.getBoundingSphere(proxy.geometry.boundingSphere ??= new THREE.Sphere())
}

function mergeRegion<T extends RegionWall>(batches: T[]): WallRegion<T> | undefined {
  if (batches.length < 2) return
  const counts = new Map<THREE.Material, number>()
  let vertices = 0, indices = 0, draws = 0
  for (const { proxy: { geometry, material } } of batches) {
    vertices += geometry.getAttribute('position').count
    indices += geometry.index!.count
    draws += geometry.groups.length
    for (const { materialIndex = 0, count } of geometry.groups) {
      const key = material[materialIndex]
      counts.set(key, (counts.get(key) ?? 0) + count)
    }
  }
  if (counts.size >= draws) return

  const geometry = new THREE.BufferGeometry()
  const index = new Uint16Array(indices)
  const uv = new Float32Array(vertices * 2)
  geometry.setIndex(new THREE.BufferAttribute(index, 1))
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(THREE.DynamicDrawUsage))
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(THREE.DynamicDrawUsage))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))

  const materials: THREE.Material[] = []
  const offsets = new Map<THREE.Material, number>()
  let start = 0
  for (const [material, count] of counts) {
    geometry.addGroup(start, count, materials.length)
    materials.push(material)
    offsets.set(material, start)
    start += count
  }

  const proxy = new THREE.Mesh(geometry, materials)
  const origin = worldAnchor(batches[0], anchor)
  proxy.matrixWorld.makeTranslation(origin)
  const members: RegionMember<T>[] = []
  let firstVertex = 0
  for (const batch of batches) {
    const member = { batch, firstVertex, matrix: new THREE.Matrix4(), bounds: new THREE.Box3() }
    const source = batch.proxy.geometry
    uv.set(source.getAttribute('uv').array, firstVertex * 2)
    for (const { start, count, materialIndex = 0 } of source.groups) {
      const material = batch.proxy.material[materialIndex]
      const offset = offsets.get(material)!
      const sourceIndex = source.index!.array
      for (let i = 0; i < count; i++) index[offset + i] = sourceIndex[start + i] + firstVertex
      offsets.set(material, offset + count)
    }
    members.push(member)
    firstVertex = transformMember(member, proxy)
  }
  const region = { proxy, members }
  updateBounds(region)
  return region
}

/** Combine differing wall layouts without requiring a multi-draw extension. */
export function* buildWallRegions<T extends RegionWall>(batches: readonly T[]): Generator<void, WallRegion<T>[]> {
  const cells = new Map<string, T[]>()
  for (const batch of batches) {
    const { x, y, z } = worldAnchor(batch, anchor)
    const { castShadow, receiveShadow } = batch.proxy
    // Keep roof visibility independent of wall cutaway. Roof vertices already carry plan coordinates.
    const key = `${Math.floor(x / regionSize)}/${Math.floor(y / regionSize)}/${Math.floor(z / regionSize)}`
      + `/${+castShadow}/${+receiveShadow}/${+batch.detail}/${+Boolean(batch.roofCenter)}`
    const cell = cells.get(key)
    if (cell) cell.push(batch)
    else cells.set(key, [batch])
  }
  const regions: WallRegion<T>[] = []
  for (const cell of cells.values()) {
    let start = 0, vertices = 0
    for (let i = 0; i < cell.length; i++) {
      const count = cell[i].proxy.geometry.getAttribute('position').count
      if (vertices + count > wallVertexLimit) {
        yield
        const region = mergeRegion(cell.slice(start, i))
        if (region) regions.push(region)
        start = i
        vertices = 0
      }
      vertices += count
    }
    yield
    const region = mergeRegion(cell.slice(start))
    if (region) regions.push(region)
  }
  return regions
}

function markChanged(geometry: THREE.BufferGeometry, first: number, end: number, name: string): void {
  const attribute = geometry.getAttribute(name) as THREE.BufferAttribute
  // A culled proxy can retain a pending upload. Coalesce it with this frame's changes.
  for (const range of attribute.updateRanges) {
    first = Math.min(first, range.start)
    end = Math.max(end, range.start + range.count)
  }
  attribute.clearUpdateRanges()
  attribute.addUpdateRange(first, end - first)
  attribute.needsUpdate = true
}

/** Rewrite only transformed members, retaining local UVs and the material index ranges. */
export function updateWallRegion<T extends RegionWall>(region: WallRegion<T>): boolean {
  const { proxy, members } = region
  const { elements: origin } = proxy.matrixWorld
  let changed: RegionMember<T>[] | undefined
  for (const member of members) {
    const world = member.batch.wall.matrixWorld
    if (member.matrix.equals(world)) continue
    const { x, y, z } = worldAnchor(member.batch, anchor)
    if (Math.max(Math.abs(x - origin[12]), Math.abs(y - origin[13]), Math.abs(z - origin[14])) > regionSize
      || !canInstance(world)) return false
    changed ??= []
    changed.push(member)
  }
  if (!changed) return true

  let first = Infinity, end = 0
  for (const member of changed) {
    first = Math.min(first, member.firstVertex)
    end = Math.max(end, transformMember(member, proxy))
  }
  markChanged(proxy.geometry, first * 3, end * 3, 'position')
  markChanged(proxy.geometry, first * 3, end * 3, 'normal')
  updateBounds(region)
  return true
}
