import * as THREE from 'three'
import type { BuildSteps } from './build-steps.js'
import { canInstance } from './instance-transform.js'
import { plainLampShader } from './lamp-shadows.js'
import type { PropNode3D } from './prop-adapter.js'

type Member = { mesh: THREE.Mesh; prop?: PropNode3D }
type Instance = { mesh: THREE.Mesh; proxy: THREE.BatchedMesh; id: number }

function ghostMaterial(material: THREE.Material) {
  return (material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshBasicMaterial) &&
    material.visible && material.transparent && !material.depthWrite && !material.wireframe && plainLampShader(material) &&
    material.onBeforeRender === THREE.Material.prototype.onBeforeRender
}

function keyOf(mesh: THREE.Mesh, wall = false) {
  const { material, geometry } = mesh
  if (Object.getPrototypeOf(mesh) !== THREE.Mesh.prototype || mesh.layers.mask !== 1 || mesh.renderOrder ||
      mesh.morphTargetInfluences || Object.keys(geometry.morphAttributes).length || !mesh.frustumCulled || !canInstance(mesh.matrixWorld) ||
      mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender || mesh.onAfterRender !== THREE.Object3D.prototype.onAfterRender ||
      geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity || !geometry.hasAttribute('position') ||
      geometry instanceof THREE.InstancedBufferGeometry || geometry.getAttribute('position').count > 65_535) return
  let key = [wall, +mesh.receiveShadow, +!!geometry.index].join('/')
  if (Array.isArray(material)) {
    if (!wall || !mesh.userData.wallPart || !geometry.index || !geometry.groups.length) return
    // Group entire solids by their ordered finishes. Either all faces are
    // covered or the original wall stays in the draw list.
    for (const { materialIndex = 0, start, count } of geometry.groups) {
      if (!ghostMaterial(material[materialIndex]) || start < 0 || !count || count % 3 || start + count > geometry.index.count) return
      key += '/' + material[materialIndex].id
    }
  } else {
    if (!ghostMaterial(material)) return
    key += '/single/' + material.id
  }
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    if (!(attribute instanceof THREE.BufferAttribute) || attribute instanceof THREE.InstancedBufferAttribute || attribute.gpuType !== THREE.FloatType) return
    // BatchedMesh allocates each channel using the first member's array type.
    // Keep GLB vertex colours packed and never cast between 8/16-bit and float.
    const { array, normalized } = attribute
    if (!(array instanceof Float32Array || (name === 'color' && normalized && !(attribute instanceof THREE.Float16BufferAttribute)
      && (array instanceof Uint8Array || array instanceof Uint16Array)))) return
    key += '/' + name + attribute.itemSize + +normalized + array.constructor.name
  }
  return key
}

// BatchedMesh copies the attributes and index immediately. A view into the
// original index is sufficient and leaves the source's draw groups intact.
function section(geometry: THREE.BufferGeometry, slot?: number) {
  if (slot === undefined) return geometry
  const { start, count } = geometry.groups[slot]
  const part = new THREE.BufferGeometry()
  part.attributes = geometry.attributes
  return part.setIndex(new THREE.BufferAttribute(geometry.index!.array.subarray(start, start + count), 1))
}

function visibleWallPart(mesh: THREE.Mesh, root: THREE.Group) {
  for (let node: THREE.Object3D | null = mesh; node; node = node.parent) {
    if (!node.visible || node.renderOrder || node.userData.privacyMask) return false
    if (node === root) return true
  }
  return false
}

/** Upper floors are translucent. BatchedMesh keeps per-part culling and
 * back-to-front sorting within each material as the camera moves. Only
 * fixed parts are eligible. Exports and privacy covers use the originals. */
export class TransparentFloorBatches {
  readonly group = new THREE.Group()
  private readonly members = new Map<PropNode3D, Instance[]>()
  private readonly walls = new Map<THREE.Mesh, Instance[]>()
  private architecture?: THREE.Group
  private readonly proxies: THREE.BatchedMesh[] = []

  constructor() {
    this.group.name = 'transparent-floor-batches'
    this.group.visible = false
    this.group.matrixWorldAutoUpdate = false
  }

  private readonly replaced = (event: { target: THREE.Object3D }) => {
    const prop = event.target as PropNode3D
    for (const { proxy, id } of this.members.get(prop) ?? []) proxy.setVisibleAt(id, false)
    this.members.delete(prop)
    prop.removeEventListener('childremoved', this.replaced)
  }

  *prepare(props: ReadonlyMap<string, PropNode3D>, architecture?: THREE.Group): BuildSteps<void> {
    const buckets = new Map<string, Member[]>()
    const add = (mesh: THREE.Mesh, prop?: PropNode3D) => {
      const key = keyOf(mesh, !prop)
      if (!key) return
      const bucket = buckets.get(key)
      if (bucket) bucket.push({ mesh, prop })
      else buckets.set(key, [{ mesh, prop }])
    }
    this.architecture = architecture
    if (architecture) for (const wall of architecture.children) {
      if (!wall.userData.wallId || !wall.visible) continue
      wall.updateWorldMatrix(true, true)
      wall.traverseVisible(mesh => {
        if (mesh instanceof THREE.Mesh && mesh.userData.wallId && visibleWallPart(mesh, architecture)) add(mesh)
      })
      yield
    }
    for (const prop of props.values()) {
      if (prop.userData.staticBatchingDisabled || prop.renderOrder) continue
      const animated = prop.userData.animators.length > 0
      prop.updateWorldMatrix(true, true)
      prop.traverseVisible(mesh => {
        if (!(mesh instanceof THREE.Mesh)) return
        if (animated && mesh.userData.staticPart !== true && mesh.userData.groundDecal !== true) return
        add(mesh, prop)
      })
      yield
    }
    for (const members of buckets.values()) {
      if (members.length < 8) continue
      const first = members[0].mesh
      if (Array.isArray(first.material)) {
        for (const [slot, group] of first.geometry.groups.entries()) {
          yield* this.buildBatch(members, first.material[group.materialIndex ?? 0], slot)
        }
      } else yield* this.buildBatch(members, first.material)
    }
  }

  private *buildBatch(members: Member[], material: THREE.Material, slot?: number): BuildSteps<void> {
    const geometries = new Map<THREE.BufferGeometry, number>()
    let vertices = 0, indices = 0
    for (const { mesh: { geometry } } of members) {
      if (geometries.has(geometry)) continue
      vertices += geometry.getAttribute('position').count
      indices += slot === undefined ? geometry.index?.count ?? 0 : geometry.groups[slot].count
      geometries.set(geometry, -1)
    }
    // Larger models are economical only when the same buffers repeat.
    if (vertices > 4096 * members.length) return
    yield
    const proxy = new THREE.BatchedMesh(members.length, vertices, indices, material)
    this.proxies.push(proxy)
    proxy.receiveShadow = members[0].mesh.receiveShadow
    proxy.raycast = () => {}
    this.group.add(proxy)
    for (const geometry of geometries.keys()) {
      geometries.set(geometry, proxy.addGeometry(section(geometry, slot)))
      yield
    }
    for (const { prop, mesh } of members) {
      // A GLB can replace a procedural fallback between two build steps.
      let ancestor: THREE.Object3D | null = mesh
      while (ancestor && ancestor !== (prop ?? this.architecture)) ancestor = ancestor.parent
      if (!ancestor) continue
      const id = proxy.addInstance(geometries.get(mesh.geometry)!)
      proxy.setMatrixAt(id, mesh.matrixWorld)
      if (prop) {
        let entries = this.members.get(prop)
        if (!entries) {
          this.members.set(prop, entries = [])
          prop.addEventListener('childremoved', this.replaced)
        }
        entries.push({ mesh, proxy, id })
      } else {
        let entries = this.walls.get(mesh)
        if (!entries) this.walls.set(mesh, entries = [])
        entries.push({ mesh, proxy, id })
      }
      if (id % 64 === 0) yield
    }
    proxy.computeBoundingSphere()
  }

  render(draw: () => void) {
    this.group.visible = true
    // Asynchronous door and window models hide their procedural frames.
    for (const [mesh, entries] of this.walls) {
      const visible = visibleWallPart(mesh, this.architecture!)
      for (const { proxy, id } of entries) proxy.setVisibleAt(id, visible)
      mesh.layers.disableAll()
    }
    for (const entries of this.members.values()) for (const { mesh } of entries) mesh.layers.disableAll()
    try { draw() } finally {
      for (const entries of this.members.values()) for (const { mesh } of entries) mesh.layers.set(0)
      for (const mesh of this.walls.keys()) mesh.layers.set(0)
      this.group.visible = false
    }
  }

  dispose() {
    for (const prop of this.members.keys()) prop.removeEventListener('childremoved', this.replaced)
    for (const proxy of this.proxies) proxy.dispose()
    this.group.removeFromParent()
    this.members.clear()
    this.walls.clear()
    this.architecture = undefined
    this.proxies.length = 0
  }
}
