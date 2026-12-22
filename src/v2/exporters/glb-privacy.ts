import earcut, { deviation, flatten } from 'earcut'
import {
  Box3, BufferGeometry, Color, DoubleSide, Float32BufferAttribute, InstancedBufferAttribute,
  InstancedMesh, Line, Matrix4, Mesh, MeshBasicMaterial, Points, SkinnedMesh, Vector3,
} from 'three'
import type { Material, Object3D } from 'three'
import type { ResolvedMaskVolumeV2 } from '@sceneweave/core'

interface Prism {
  bounds: Box3
  planes: ((v: Vector3) => number)[]
  intersects(box: Box3): boolean
}

/** A single cover may be concave and include any number of protected public rooms.
 * Earcut partitions it into convex prisms. All ordinary mesh data stays local to its
 * node, and only the five signed half-space tests operate in world metres. */
function prisms(mask: ResolvedMaskVolumeV2, shell: number[]): Prism[] {
  const { vertices, holes } = flatten([mask.outerMm, ...mask.holesMm].map(ring =>
    ring.map(p => [p.x / 1000, p.y / 1000])))
  const index = earcut(vertices, holes)
  const low = mask.bottomElevationMm / 1000, high = mask.topElevationMm / 1000
  if (!(high > low) || !index.length || !(deviation(vertices, holes, 2, index) < 1e-7)) {
    throw new Error('遮罩截面无效，已停止导出玩家模型。')
  }
  const result: Prism[] = []
  for (let i = 0; i < index.length; i += 3) {
    const tri = index.slice(i, i + 3).map(n => ({ x: vertices[2 * n], z: vertices[2 * n + 1] }))
    const [a, b, c] = tri
    const sign = Math.sign((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x))
    if (!sign) continue
    const [u, v] = sign > 0 ? [b, c] : [c, b]
    shell.push(a.x, high, a.z, v.x, high, v.z, u.x, high, u.z,
      a.x, low, a.z, u.x, low, u.z, v.x, low, v.z)
    const separates: ((box: Box3) => boolean)[] = []
    const planes = tri.map((start, j) => {
      const end = tri[(j + 1) % 3]
      const dx = end.x - start.x, dz = end.z - start.z
      const scale = sign / Math.hypot(dx, dz)
      const nx = dz * scale, nz = -dx * scale
      const distance = (x: number, z: number) => (x - start.x) * nx + (z - start.z) * nz
      // AABB overlap alone falsely rejects instances in concave bays and public
      // courtyards. The other three separating axes are the triangle edge normals.
      separates.push(box => distance(nx > 0 ? box.min.x : box.max.x, nz > 0 ? box.min.z : box.max.z) > 1e-9)
      return (p: Vector3) => distance(p.x, p.z)
    })
    planes.push(p => low - p.y, p => p.y - high)
    const bounds = new Box3(new Vector3(Math.min(a.x, b.x, c.x), low, Math.min(a.z, b.z, c.z)),
      new Vector3(Math.max(a.x, b.x, c.x), high, Math.max(a.z, b.z, c.z)))
    result.push({ bounds, planes, intersects: box => bounds.intersectsBox(box) && !separates.some(test => test(box)) })
  }
  if (!result.length) throw new Error('无法安全裁切遮罩。')
  for (const [index, ring] of [mask.outerMm, ...mask.holesMm].entries()) {
    const ccw = ring.reduce((sum, a, i) => {
      const b = ring[(i + 1) % ring.length]
      return sum + a.x * b.y - a.y * b.x
    }, 0) > 0
    const forward = ccw === (index === 0)
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + (forward ? 1 : -1) + ring.length) % ring.length]
      const x = a.x / 1000, z = a.y / 1000, u = b.x / 1000, v = b.y / 1000
      shell.push(x, low, z, x, high, z, u, high, v, x, low, z, u, high, v, u, low, v)
    }
  }
  return result
}

type Vertex = { position: Vector3; values: number[] }
type Face = Vertex[]

/** Emit the exterior exactly once, forwarding only the interior to the next plane.
 * Splits interpolate UVs, colours and normals at the same edge parameter. */
function subtract(face: Face, prism: Prism): Face[] {
  const result: Face[] = []
  let rest = face
  for (const plane of prism.planes) {
    const distances = rest.map(v => plane(v.position))
    if (distances.every(d => d > 1e-9)) return [face]
    if (distances.every(d => d <= 1e-9)) continue
    const inside: Face = [], outside: Face = []
    for (let i = 0; i < rest.length; i++) {
      const j = (i + 1) % rest.length
      const a = rest[i], b = rest[j], da = distances[i], db = distances[j]
      if (da <= 1e-9) inside.push(a)
      if (da >= -1e-9) outside.push(a)
      if ((da > 1e-9 && db < -1e-9) || (da < -1e-9 && db > 1e-9)) {
        const t = da / (da - db)
        const split = { position: a.position.clone().lerp(b.position, t),
          values: a.values.map((v, k) => v + (b.values[k] - v) * t) }
        inside.push(split)
        outside.push(split)
      }
    }
    if (outside.length >= 3) result.push(outside)
    if (inside.length < 3) return [face]
    rest = inside
  }
  return result
}

function geometryBounds(geometry: BufferGeometry, matrix: Matrix4) {
  // Computing a bounding box on the shared BufferGeometry would mutate the viewport.
  const bounds = new Box3()
  if (geometry.boundingBox) bounds.copy(geometry.boundingBox)
  else {
    const position = geometry.getAttribute('position')
    if (position) {
      const point = new Vector3()
      for (let i = 0; i < position.count; i++) bounds.expandByPoint(point.fromBufferAttribute(position, i))
    }
  }
  return bounds.applyMatrix4(matrix)
}

/** Construct compact, non-indexed buffers. Updating only drawRange or the index
 * would leave all masked positions present in the binary buffer. */
function clippedGeometry(node: Mesh, world: Matrix4, covers: Prism[]) {
  const source = node.geometry
  const position = source.getAttribute('position')
  if (!position) return
  const attrs = Object.entries(source.attributes).filter(([name, attr]) => attr.count === position.count
    && !(attr instanceof InstancedBufferAttribute) && !name.startsWith('skin'))
  const values = attrs.map(() => [] as number[])
  const material = node.material
  const retained: Material[] = []
  const geometry = new BufferGeometry()
  const count = source.index?.count ?? position.count
  const groups = Array.isArray(material) ? source.groups : [{ start: 0, count, materialIndex: 0 }]
  let next = 0
  function vertex(index: number): Vertex {
    const n = source.index?.getX(index) ?? index
    const values: number[] = []
    for (const [, attr] of attrs) for (let i = 0; i < attr.itemSize; i++) values.push(attr.getComponent(n, i))
    return { position: new Vector3().fromBufferAttribute(position, n).applyMatrix4(world), values }
  }
  function write(v: Vertex) {
    let offset = 0
    for (let i = 0; i < attrs.length; i++) {
      const size = attrs[i][1].itemSize
      for (let k = 0; k < size; k++) values[i].push(v.values[offset++])
    }
    next++
  }
  const faceBounds = new Box3()
  for (const group of groups) {
    const start = next
    const first = Math.max(group.start, source.drawRange.start)
    const last = Math.min(group.start + group.count, source.drawRange.start + source.drawRange.count, count)
    for (let i = first; i + 2 < last; i += 3) {
      const face = [vertex(i), vertex(i + 1), vertex(i + 2)]
      faceBounds.makeEmpty()
      for (const v of face) faceBounds.expandByPoint(v.position)
      let fragments = [face]
      for (const cover of covers) {
        if (!fragments.length) break
        if (cover.bounds.intersectsBox(faceBounds)) fragments = fragments.flatMap(part => subtract(part, cover))
      }
      for (const part of fragments) for (let k = 2; k < part.length; k++) {
        write(part[0])
        write(part[k - 1])
        write(part[k])
      }
    }
    if (Array.isArray(material) && next > start) {
      geometry.addGroup(start, next - start, retained.length)
      retained.push(material[group.materialIndex ?? 0])
    }
  }
  if (!next) return
  attrs.forEach(([name, attr], i) => geometry.setAttribute(name, new Float32BufferAttribute(values[i], attr.itemSize)))
  if (geometry.getAttribute('normal')) geometry.normalizeNormals()
  return { geometry, material: Array.isArray(material) ? retained : material }
}

/** Mutate the detached GLB clone only. Generate a fresh, closed cover in world
 * coordinates. Imported GLB extras cannot exempt a mesh from player clipping. */
export function redactMaskedGeometry(root: Object3D, masks: readonly ResolvedMaskVolumeV2[], owned: Set<BufferGeometry>) {
  const shell: number[] = []
  const cuts = masks.flatMap(mask => prisms(mask, shell))
  let affected = false
  root.updateMatrixWorld(true)
  const remove = (node: Object3D) => {
    if (node === root) {
      node.visible = false
      delete node.userData.fluidDecoration
    }
    else node.removeFromParent()
  }
  function visit(node: Object3D) {
    if (node.userData.privacyMask === true) {
      affected = true
      return remove(node)
    }
    if (node.userData.exportExclude === true || node.userData.viewportOnly === true || node.userData.hideInStaticExport === true) return
    if (!node.visible && !node.userData.fluidDecoration) return
    const hadChildren = node.children.length > 0
    for (const child of [...node.children]) visit(child)
    if (!(node instanceof Mesh || node instanceof Points || node instanceof Line)) {
      if (hadChildren && !node.children.length) remove(node)
      return
    }
    if (node instanceof InstancedMesh) {
      const local = new Matrix4(), world = new Matrix4(), color = new Color()
      const kept: number[] = []
      // Remove intersecting instances conservatively, preserving the original draw
      // batching of the rest. Rebuild instance colours as GLTFExporter writes the
      // whole colour accessor, even if the instance count has been reduced.
      const base = geometryBounds(node.geometry, local)
      for (let i = 0; i < node.count; i++) {
        node.getMatrixAt(i, local)
        const bounds = base.clone().applyMatrix4(world.multiplyMatrices(node.matrixWorld, local))
        if (!cuts.some(cut => cut.intersects(bounds))) kept.push(i)
      }
      if (kept.length === node.count) return
      affected = true
      if (!kept.length) return remove(node)
      const matrices = new Float32Array(kept.length * 16)
      const colors = node.instanceColor && new Float32Array(kept.length * 3)
      for (const [i, source] of kept.entries()) {
        node.getMatrixAt(source, local)
        local.toArray(matrices, i * 16)
        if (colors) {
          node.getColorAt(source, color)
          color.toArray(colors, i * 3)
        }
      }
      node.instanceMatrix = new InstancedBufferAttribute(matrices, 16)
      if (colors) node.instanceColor = new InstancedBufferAttribute(colors, 3)
      node.count = kept.length
      return
    }
    const bounds = geometryBounds(node.geometry, node.matrixWorld)
    const covers = cuts.filter(cut => cut.intersects(bounds))
    if (!covers.length) return
    affected = true
    if (!(node instanceof Mesh) || node instanceof SkinnedMesh || node.morphTargetInfluences?.length) return remove(node)
    const clipped = clippedGeometry(node, node.matrixWorld, covers)
    if (!clipped) return remove(node)
    node.geometry = clipped.geometry
    node.material = clipped.material
    owned.add(clipped.geometry)
  }
  visit(root)
  // A plugin may export a small isolated subtree wholly outside every volume.
  // Keep its bounds intact when it has neither covered geometry nor a cover.
  if (!affected) return
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(shell, 3))
  geometry.computeVertexNormals()
  owned.add(geometry)
  const mask = new Mesh(geometry, new MeshBasicMaterial({ color: '#15181c', side: DoubleSide }))
  mask.name = 'player-privacy-mask'
  return mask
}
