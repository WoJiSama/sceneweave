import * as THREE from 'three'
import { buildMergedPropMesh, changedMergeMember, matchesMergedPropMaterial, mergeMember, mergePropMeshKey } from './merged-prop-mesh.js'
import type { MergedPropMesh, MergeMember } from './merged-prop-mesh.js'
import type { PropNode3D } from './prop-adapter.js'

type PropMesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material>
type Member = { source: PropMesh; matrix: THREE.Matrix4 }
type Batch = { mesh: THREE.InstancedMesh; members: Member[] }
type MergedBatch = { mesh: MergedPropMesh; members: MergeMember[] }
type Candidate = { mesh: PropMesh; location: string }

// Keep batches local enough for frustum and shadow culling when looking at part of a floor.
const cellSize = 24
const mergedVertexLimit = 65_535
const { onBeforeRender, onAfterRender, onBeforeShadow, onAfterShadow } = THREE.Object3D.prototype

function isBatchMaterial(material: THREE.Material): boolean {
  const prototype = Object.getPrototypeOf(material)
  const standard = prototype === THREE.MeshStandardMaterial.prototype
  if (!standard && prototype !== THREE.MeshBasicMaterial.prototype
    && prototype !== THREE.MeshPhongMaterial.prototype && prototype !== THREE.MeshLambertMaterial.prototype) return false

  // The object-space shader uses the batch's normal matrix without the individual instance transform.
  const { normalMap, normalMapType } = material as THREE.MeshStandardMaterial | THREE.MeshPhongMaterial
  if (normalMap && normalMapType === THREE.ObjectSpaceNormalMap) return false
  const defines = material.defines
  if (defines && Object.keys(defines).some(name => !standard || name !== 'STANDARD' || defines[name] !== '')) return false

  return !material.transparent && material.visible && material.depthTest && material.depthWrite && material.colorWrite
    && material.depthFunc === THREE.LessEqualDepth && material.blending === THREE.NormalBlending
    && !material.stencilWrite && !material.clippingPlanes
    && material.onBeforeCompile === THREE.Material.prototype.onBeforeCompile
    && material.customProgramCacheKey === THREE.Material.prototype.customProgramCacheKey
    && material.onBeforeRender === THREE.Material.prototype.onBeforeRender
}

function isBatchMesh(node: THREE.Object3D): node is PropMesh {
  return node instanceof THREE.Mesh && Object.getPrototypeOf(node) === THREE.Mesh.prototype
    && !Array.isArray(node.material) && !(node.geometry instanceof THREE.InstancedBufferGeometry)
    && Boolean(node.geometry.getAttribute('position')) && !node.morphTargetInfluences
    && node.layers.mask === 1 && node.frustumCulled && !node.customDepthMaterial && !node.customDistanceMaterial
    && node.onBeforeRender === onBeforeRender && node.onAfterRender === onAfterRender
    && node.onBeforeShadow === onBeforeShadow && node.onAfterShadow === onAfterShadow
}

function canInstance(matrix: THREE.Matrix4): boolean {
  // Three's instanced normal calculation supports orthogonal axes and positive determinant.
  const e = matrix.elements
  const [a, b, c, , d, f, g, , h, i, j] = e
  const aa = a * a + b * b + c * c
  const bb = d * d + f * f + g * g
  const cc = h * h + i * i + j * j
  return Number.isFinite(e[12] + e[13] + e[14]) && matrix.determinant() > 0
    && Math.abs(a * d + b * f + c * g) <= 1e-7 * Math.sqrt(aa * bb)
    && Math.abs(a * h + b * i + c * j) <= 1e-7 * Math.sqrt(aa * cc)
    && Math.abs(d * h + f * i + g * j) <= 1e-7 * Math.sqrt(bb * cc)
}

function isVisible(node: THREE.Object3D, root: THREE.Group): boolean {
  for (let parent: THREE.Object3D | null = node; parent; parent = parent.parent) {
    if (!parent.visible || parent.renderOrder !== 0 || parent instanceof THREE.LOD) return false
    if (parent === root) return true
  }
  return false
}

/** A render-only sibling of the authoritative floor hierarchy. */
export class StaticPropBatches {
  readonly group = new THREE.Group()
  private readonly batches: Batch[] = []
  private readonly merged: MergedBatch[] = []
  private readonly moving = new WeakSet<PropMesh>()
  private dirty = true

  constructor(private readonly root: THREE.Group, private readonly props: ReadonlyMap<string, PropNode3D>) {
    this.group.name = 'static-prop-batches'
    // Instance matrices use world space, even if a layer transforms the scene itself.
    this.group.matrixWorldAutoUpdate = false
    for (const prop of props.values()) {
      prop.addEventListener('childadded', this.invalidate)
      prop.addEventListener('childremoved', this.invalidate)
    }
  }

  private readonly invalidate = () => { this.dirty = true }

  private clear(): void {
    for (const { mesh } of this.batches) mesh.dispose()
    this.batches.length = 0
    for (const { mesh } of this.merged) mesh.geometry.dispose()
    this.merged.length = 0
    this.group.clear()
  }

  dispose(): void {
    this.group.removeFromParent()
    this.clear()
    for (const prop of this.props.values()) {
      prop.removeEventListener('childadded', this.invalidate)
      prop.removeEventListener('childremoved', this.invalidate)
    }
  }

  private rebuild(): void {
    this.clear()
    this.dirty = false
    const buckets = new Map<string, Candidate[]>()
    const mergeBuckets = new Map<string, PropMesh[]>()
    const considerMerge = ({ mesh, location }: Candidate) => {
      if (this.moving.has(mesh)) return
      const appearance = mergePropMeshKey(mesh)
      if (appearance === undefined) return
      const key = `${location}/${appearance}`
      const bucket = mergeBuckets.get(key)
      if (bucket) bucket.push(mesh)
      else mergeBuckets.set(key, [mesh])
    }
    for (const prop of this.props.values()) {
      if (prop.userData.animators.length || !isVisible(prop, this.root)) continue
      const { x, z } = prop.position
      const cell = `${Math.floor(x / cellSize)}/${Math.floor(z / cellSize)}`
      prop.traverseVisible(node => {
        if (!isBatchMesh(node) || !isBatchMaterial(node.material) || !isVisible(node, this.root)) return
        const candidate = { mesh: node, location: `${cell}/${+node.castShadow}/${+node.receiveShadow}` }
        if (!canInstance(node.matrixWorld)) {
          considerMerge(candidate)
          return
        }
        const key = `${candidate.location}/${node.geometry.id}/${node.material.id}`
        const bucket = buckets.get(key)
        if (bucket) bucket.push(candidate)
        else buckets.set(key, [candidate])
      })
    }
    for (const sources of buckets.values()) {
      if (sources.length < 2) {
        considerMerge(sources[0])
        continue
      }
      const first = sources[0].mesh
      const mesh = new THREE.InstancedMesh(first.geometry, first.material, sources.length)
      mesh.castShadow = first.castShadow
      mesh.receiveShadow = first.receiveShadow
      const members = sources.map(({ mesh: source }, index) => {
        mesh.setMatrixAt(index, source.matrixWorld)
        return { source, matrix: source.matrixWorld.clone() }
      })
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      mesh.computeBoundingSphere()
      this.group.add(mesh)
      this.batches.push({ mesh, members })
    }
    for (const sources of mergeBuckets.values()) {
      let start = 0
      let vertexCount = 0
      for (let i = 0; i < sources.length; i++) {
        const count = sources[i].geometry.getAttribute('position').count
        if (vertexCount + count > mergedVertexLimit) {
          this.addMergedBatch(sources.slice(start, i))
          start = i
          vertexCount = 0
        }
        vertexCount += count
      }
      this.addMergedBatch(sources.slice(start))
    }
  }

  private addMergedBatch(sources: PropMesh[]): void {
    if (sources.length < 4) return
    const members = sources.map(mergeMember)
    const mesh = buildMergedPropMesh(members)
    if (!mesh) return
    this.group.add(mesh)
    this.merged.push({ mesh, members })
  }

  /** The caller updates world matrices once before preparing the batches. */
  render(draw: () => void): void {
    if (this.dirty) this.rebuild()
    for (const { mesh, members } of this.batches) {
      if (Array.isArray(mesh.material) || !isBatchMaterial(mesh.material)) {
        this.invalidate()
        break
      }
      let changed = false
      for (let i = 0; i < members.length; i++) {
        const { source, matrix } = members[i]
        const moved = !matrix.equals(source.matrixWorld)
        if (source.geometry !== mesh.geometry || source.material !== mesh.material
          || source.castShadow !== mesh.castShadow || source.receiveShadow !== mesh.receiveShadow
          || !isBatchMesh(source) || !isVisible(source, this.root)
          || (moved && !canInstance(source.matrixWorld))) {
          this.invalidate()
          break
        }
        if (!moved) continue
        matrix.copy(source.matrixWorld)
        mesh.setMatrixAt(i, matrix)
        changed = true
      }
      if (this.dirty) break
      if (changed) {
        mesh.instanceMatrix.needsUpdate = true
        mesh.computeBoundingSphere()
      }
    }
    for (const { mesh, members } of this.merged) {
      for (const member of members) {
        const { source, matrix } = member
        if (!matrix.equals(source.matrixWorld)) this.moving.add(source)
        if (changedMergeMember(member) || !isBatchMesh(source) || !isVisible(source, this.root)
          || source.castShadow !== mesh.castShadow || source.receiveShadow !== mesh.receiveShadow
          || !matchesMergedPropMaterial(source.material, mesh.material)) this.invalidate()
      }
    }
    if (this.dirty) this.rebuild()
    // Keep picking and individual exports on the original meshes and suppress them only during rendering.
    const active = [...this.batches, ...this.merged]
    for (const { members } of active) for (const { source } of members) source.layers.disableAll()
    try {
      draw()
    } finally {
      for (const { members } of active) for (const { source } of members) source.layers.set(0)
    }
  }
}
