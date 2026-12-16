import * as THREE from 'three'
import { plainLampShader } from './lamp-shadows.js'
import { builtinMaterialColor, type BuiltinMaterialColor } from './builtin-material-color.js'
import { canInstance } from './instance-transform.js'
import { buildMergedPropMesh, changedMergeMember, matchesMergedPropMaterial, mergeMember, mergePropMeshKey } from './merged-prop-mesh.js'
import type { MergedPropMesh, MergeMember } from './merged-prop-mesh.js'
import { TreeShadowDepth } from './tree-shadow.js'
import type { PropNode3D } from './prop-adapter.js'

type PropMaterial = THREE.Material | THREE.Material[]
type PropMesh = THREE.Mesh<THREE.BufferGeometry, PropMaterial>
type SingleMaterialMesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material>
type Member = { source: PropMesh; matrix: THREE.Matrix4; color?: BuiltinMaterialColor }
type Batch = { mesh: THREE.InstancedMesh; members: Member[] }
type MergedBatch = { mesh: MergedPropMesh; members: MergeMember[] }
type Candidate = { mesh: PropMesh; location: string; color?: BuiltinMaterialColor }
type StaticPlan = {
  omitted: Set<THREE.Object3D>
  partial: PropMesh[]
  instances: Map<PropMesh, { mesh: THREE.InstancedMesh; index: number }>
  baked: Set<PropMesh>
}

// Keep batches local enough for frustum and shadow culling when looking at part of a floor.
const cellSize = 24
const overviewCellSize = 64
const maxOverviewCellSize = 72
const maxBalancedOverviewSpan = overviewCellSize * 3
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
    && plainLampShader(material)
    && material.onBeforeRender === THREE.Material.prototype.onBeforeRender
}

// A pack may opt matching, unlit contact shadows into instancing. General transparent
// surfaces, including glass and fire, still need Three's individual depth ordering.
function isGroundDecal(mesh: PropMesh): boolean {
  const m = mesh.material
  return mesh.userData.groundDecal === true && !mesh.castShadow && m instanceof THREE.MeshBasicMaterial
    && m.visible && m.transparent && m.depthTest && !m.depthWrite && m.vertexColors && !m.map && !m.alphaMap
    && m.blending === THREE.NormalBlending && m.polygonOffset && !m.stencilWrite && !m.clippingPlanes
    && m.onBeforeCompile === THREE.Material.prototype.onBeforeCompile
    && m.onBeforeRender === THREE.Material.prototype.onBeforeRender
}

function hasSingleMaterial(mesh: PropMesh): mesh is SingleMaterialMesh {
  return !Array.isArray(mesh.material)
}

function isBatchAppearance(mesh: PropMesh): boolean {
  const { material, geometry } = mesh
  if (!Array.isArray(material)) return isBatchMaterial(material)
  return material.length > 0 && material.every(isBatchMaterial) && geometry.groups.length > 0
    && geometry.groups.every(group => group.materialIndex !== undefined && Boolean(material[group.materialIndex]))
}

function sameMaterials(a: PropMaterial, b: PropMaterial): boolean {
  return Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((material, i) => material === b[i]) : a === b
}

function batchMaterialColor(material: PropMaterial, checked: Map<THREE.Material, BuiltinMaterialColor | null>): BuiltinMaterialColor | undefined {
  if (Array.isArray(material)) return
  const color = builtinMaterialColor(material, checked)
  if (color && isBatchMaterial(material) && isBatchMaterial(color.base)) return color
}

function isBatchMesh(node: THREE.Object3D): node is PropMesh {
  return node instanceof THREE.Mesh && Object.getPrototypeOf(node) === THREE.Mesh.prototype
    && !(node.geometry instanceof THREE.InstancedBufferGeometry)
    && Boolean(node.geometry.getAttribute('position')) && !node.morphTargetInfluences
    && !Object.keys(node.geometry.morphAttributes).length
    && node.layers.mask === 1 && node.frustumCulled && (!node.customDepthMaterial || node.customDepthMaterial instanceof TreeShadowDepth) && !node.customDistanceMaterial
    && node.onBeforeRender === onBeforeRender && node.onAfterRender === onAfterRender
    && node.onBeforeShadow === onBeforeShadow && node.onAfterShadow === onAfterShadow
}

function isVisible(node: THREE.Object3D, root: THREE.Group): boolean {
  for (let parent: THREE.Object3D | null = node; parent; parent = parent.parent) {
    if (!parent.visible || parent.renderOrder !== 0 || parent instanceof THREE.LOD) return false
    if (parent === root) return true
  }
  return false
}

function fixedCells(size: number): (x: number, z: number) => string {
  return (x, z) => `${Math.floor(x / size)}/${Math.floor(z / size)}`
}

function overviewCells(props: Iterable<PropNode3D>): (x: number, z: number) => string {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
  for (const { position: { x, z } } of props) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue
    minX = Math.min(minX, x)
    minZ = Math.min(minZ, z)
    maxX = Math.max(maxX, x)
    maxZ = Math.max(maxZ, z)
  }
  const width = maxX - minX, depth = maxZ - minZ
  // Preserve established local culling on broad floors.
  if (Math.max(width, depth) > maxBalancedOverviewSpan) return fixedCells(overviewCellSize)
  const columns = Math.max(1, Math.ceil(width / maxOverviewCellSize))
  const rows = Math.max(1, Math.ceil(depth / maxOverviewCellSize))
  const stepX = Math.max(overviewCellSize, width / columns), stepZ = Math.max(overviewCellSize, depth / rows)
  // Align to this layout and absorb a thin remainder cell within the culling budget.
  return (x, z) => `${Math.min(columns - 1, Math.floor((x - minX) / stepX))}/${Math.min(rows - 1, Math.floor((z - minZ) / stepZ))}`
}

/** A render-only sibling of the authoritative floor hierarchy. */
export class StaticPropBatches {
  readonly group = new THREE.Group()
  private readonly batches: Batch[] = []
  private readonly merged: MergedBatch[] = []
  private readonly moving = new WeakSet<PropMesh>()
  private plan?: StaticPlan
  private readonly moved = new Set<PropNode3D>()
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

  invalidateFast(): void {
    if (this.plan) this.invalidate()
  }

  move(prop: PropNode3D): void {
    if (this.plan) this.moved.add(prop)
  }

  /** Permit temporary moving parts to rejoin their original static batches at rest. */
  allowMerge(prop: PropNode3D): void {
    prop.traverse(node => {
      if (node instanceof THREE.Mesh && this.moving.delete(node)) this.invalidate()
    })
  }

  private clear(): void {
    this.plan = undefined
    this.moved.clear()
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

  private rebuild(stable = false): void {
    this.clear()
    this.dirty = false
    const buckets = new Map<string, Candidate[]>()
    const mergeBuckets = new Map<string, SingleMaterialMesh[]>()
    const checked = new Map<THREE.Material, BuiltinMaterialColor | null>()
    const considerMerge = ({ mesh, location }: Candidate) => {
      if (this.moving.has(mesh) || !hasSingleMaterial(mesh)) return
      const appearance = mergePropMeshKey(mesh)
      if (appearance === undefined) return
      const key = `${location}/${appearance}`
      const bucket = mergeBuckets.get(key)
      if (bucket) bucket.push(mesh)
      else mergeBuckets.set(key, [mesh])
    }
    const cellFor = stable ? overviewCells(this.props.values()) : fixedCells(cellSize)
    for (const prop of this.props.values()) {
      const animated = prop.userData.animators.length > 0
      if (prop.userData.staticBatchingDisabled || (!stable && animated) || !isVisible(prop, this.root)) continue
      const { x, z } = prop.position
      const cell = cellFor(x, z)
      prop.traverseVisible(node => {
        if (!isBatchMesh(node) || !isVisible(node, this.root)) return
        const decal = stable && isGroundDecal(node)
        if (animated && !decal && node.userData.staticPart !== true) return
        if (!decal && !isBatchAppearance(node)) return
        const color = decal ? undefined : batchMaterialColor(node.material, checked)
        const candidate = { mesh: node, location: `${cell}/${+node.castShadow}/${+node.receiveShadow}/${node.customDepthMaterial?.id ?? 0}`, color }
        if (!canInstance(node.matrixWorld)) {
          considerMerge(candidate)
          return
        }
        const material = Array.isArray(node.material) ? `[${node.material.map(material => material.id).join(',')}]` : (color?.base ?? node.material).id
        const key = `${candidate.location}/${node.geometry.id}/${material}`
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
      const material = Array.isArray(first.material) ? [...first.material] : sources[0].color?.base ?? first.material
      const mesh = new THREE.InstancedMesh(first.geometry, material, sources.length)
      mesh.raycast = () => {}
      mesh.castShadow = first.castShadow
      mesh.customDepthMaterial = first.customDepthMaterial
      mesh.receiveShadow = first.receiveShadow
      const members = sources.map(({ mesh: source, color }, index) => {
        mesh.setMatrixAt(index, source.matrixWorld)
        if (color) mesh.setColorAt(index, color.multiplier)
        return { source, matrix: source.matrixWorld.clone(), color }
      })
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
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
    if (stable) this.plan = this.compilePlan()
  }

  private compilePlan(): StaticPlan {
    const instances: StaticPlan['instances'] = new Map()
    const baked = new Set<PropMesh>()
    for (const { mesh, members } of this.batches) {
      members.forEach(({ source }, index) => instances.set(source, { mesh, index }))
    }
    for (const { members } of this.merged) for (const { source } of members) baked.add(source)
    const omitted = new Set<THREE.Object3D>()
    const partial: PropMesh[] = []
    for (const prop of this.props.values()) {
      const start = partial.length
      let complete = !prop.userData.animators.length
      prop.traverseVisible(node => {
        if (node instanceof THREE.Mesh && (instances.has(node) || baked.has(node))) partial.push(node)
        else if (!(node instanceof THREE.Group || node.type === 'Object3D')) complete = false
      })
      if (complete && partial.length > start) {
        omitted.add(prop)
        partial.length = start
      }
    }
    return { omitted, partial, instances, baked }
  }

  private applyMoves(plan: StaticPlan): void {
    const changed = new Set<THREE.InstancedMesh>()
    for (const prop of this.moved) {
      prop.updateWorldMatrix(true, true)
      prop.traverse(node => {
        if (!(node instanceof THREE.Mesh)) return
        if (plan.baked.has(node)) {
          // Bake only once more, leaving this moving piece out of the next merge.
          this.moving.add(node)
          this.invalidate()
        }
        const slot = plan.instances.get(node)
        if (!slot) return
        if (!canInstance(node.matrixWorld)) { this.invalidate(); return }
        slot.mesh.setMatrixAt(slot.index, node.matrixWorld)
        changed.add(slot.mesh)
      })
    }
    for (const mesh of changed) {
      mesh.instanceMatrix.needsUpdate = true
      mesh.computeBoundingSphere()
    }
    this.moved.clear()
  }

  /** Scope the compact draw list to matrix updates and rendering. No reparenting,
   * no persistent visibility edits, and no extra objects in the export hierarchy. */
  renderStable(draw: () => void): void {
    if (!this.dirty && this.plan && this.moved.size) this.applyMoves(this.plan)
    if (this.dirty || !this.plan) {
      this.root.updateWorldMatrix(true, true)
      this.rebuild(true)
    }
    const { omitted, partial } = this.plan!
    const children = this.root.children
    this.root.children = children.filter(child => !omitted.has(child))
    for (const source of partial) source.layers.disableAll()
    try {
      draw()
    } finally {
      this.root.children = children
      for (const source of partial) source.layers.set(0)
    }
  }

  private addMergedBatch(sources: SingleMaterialMesh[]): void {
    if (sources.length < 4) return
    const members = sources.map(mergeMember)
    const mesh = buildMergedPropMesh(members)
    if (!mesh) return
    mesh.raycast = () => {}
    this.group.add(mesh)
    mesh.customDepthMaterial = sources[0].customDepthMaterial
    this.merged.push({ mesh, members })
  }

  /** The caller updates world matrices once before preparing the batches. */
  render(draw: () => void): void {
    if (this.dirty || this.plan) this.rebuild()
    const checked = new Map<THREE.Material, BuiltinMaterialColor | null>()
    for (const { mesh, members } of this.batches) {
      if (!isBatchAppearance(mesh)) {
        this.invalidate()
        break
      }
      let changed = false
      for (let i = 0; i < members.length; i++) {
        const { source, matrix, color } = members[i]
        const current = batchMaterialColor(source.material, checked)
        const moved = !matrix.equals(source.matrixWorld)
        if (source.geometry !== mesh.geometry || current !== color || !sameMaterials(current?.base ?? source.material, mesh.material)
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
