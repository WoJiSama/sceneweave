import * as THREE from 'three'
import type { BuildSteps } from './build-steps.js'
import { canInstance } from './instance-transform.js'
import { plainLampShader } from './lamp-shadows.js'
import type { PropNode3D } from './prop-adapter.js'

type Member = { mesh: THREE.Mesh; prop: PropNode3D }

function keyOf(mesh: THREE.Mesh) {
  const { material, geometry } = mesh
  if (Object.getPrototypeOf(mesh) !== THREE.Mesh.prototype || mesh.layers.mask !== 1 || mesh.renderOrder ||
      mesh.morphTargetInfluences || !mesh.frustumCulled || !canInstance(mesh.matrixWorld) ||
      mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender || mesh.onAfterRender !== THREE.Object3D.prototype.onAfterRender ||
      !(material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshBasicMaterial) ||
      !material.visible || !material.transparent || material.depthWrite || material.wireframe || !plainLampShader(material) ||
      geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity || !geometry.hasAttribute('position') ||
      geometry instanceof THREE.InstancedBufferGeometry || geometry.getAttribute('position').count > 4096) return
  let key = [material.id, +mesh.receiveShadow, +!!geometry.index].join('/')
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    if (!(attribute instanceof THREE.BufferAttribute) || !(attribute.array instanceof Float32Array)) return
    key += '/' + name + attribute.itemSize + +attribute.normalized
  }
  return key
}

/** Upper floors are translucent. BatchedMesh keeps per-part culling and
 * back-to-front sorting within each material as the camera moves. Only
 * fixed props are eligible. Exports and privacy covers use the originals. */
export class TransparentFloorBatches {
  readonly group = new THREE.Group()
  private readonly members = new Map<PropNode3D, { mesh: THREE.Mesh; proxy: THREE.BatchedMesh; id: number }[]>()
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

  *prepare(props: ReadonlyMap<string, PropNode3D>): BuildSteps<void> {
    const buckets = new Map<string, Member[]>()
    for (const prop of props.values()) {
      if (prop.userData.staticBatchingDisabled || prop.userData.animators.length || prop.renderOrder) continue
      prop.updateWorldMatrix(true, true)
      prop.traverseVisible(mesh => {
        if (!(mesh instanceof THREE.Mesh)) return
        const key = keyOf(mesh)
        if (!key) return
        const bucket = buckets.get(key)
        if (bucket) bucket.push({ mesh, prop })
        else buckets.set(key, [{ mesh, prop }])
      })
      yield
    }
    for (const members of buckets.values()) {
      if (members.length < 8) continue
      const geometries = new Map<THREE.BufferGeometry, number>()
      let vertices = 0, indices = 0
      for (const { mesh: { geometry } } of members) {
        if (geometries.has(geometry)) continue
        vertices += geometry.getAttribute('position').count
        indices += geometry.index?.count ?? 0
        geometries.set(geometry, -1)
      }
      yield
      const first = members[0].mesh
      const proxy = new THREE.BatchedMesh(members.length, vertices, indices, first.material as THREE.Material)
      this.proxies.push(proxy)
      proxy.receiveShadow = first.receiveShadow
      proxy.raycast = () => {}
      this.group.add(proxy)
      for (const geometry of geometries.keys()) {
        geometries.set(geometry, proxy.addGeometry(geometry))
        yield
      }
      for (const { prop, mesh } of members) {
        // A GLB can replace a procedural fallback between two build steps.
        let ancestor: THREE.Object3D | null = mesh
        while (ancestor && ancestor !== prop) ancestor = ancestor.parent
        if (!ancestor) continue
        const id = proxy.addInstance(geometries.get(mesh.geometry)!)
        proxy.setMatrixAt(id, mesh.matrixWorld)
        let entries = this.members.get(prop)
        if (!entries) {
          this.members.set(prop, entries = [])
          prop.addEventListener('childremoved', this.replaced)
        }
        entries.push({ mesh, proxy, id })
        if (id % 64 === 0) yield
      }
      proxy.computeBoundingSphere()
    }
  }

  render(draw: () => void) {
    this.group.visible = true
    for (const entries of this.members.values()) for (const { mesh } of entries) mesh.layers.disableAll()
    try { draw() } finally {
      for (const entries of this.members.values()) for (const { mesh } of entries) mesh.layers.set(0)
      this.group.visible = false
    }
  }

  dispose() {
    for (const prop of this.members.keys()) prop.removeEventListener('childremoved', this.replaced)
    for (const proxy of this.proxies) proxy.dispose()
    this.group.removeFromParent()
    this.members.clear()
    this.proxies.length = 0
  }
}
