import * as THREE from 'three'
import { plainLampShader } from './lamp-shadows.js'
import { finishBuild } from './build-steps.js'
import { builtinMaterialColor, type BuiltinMaterialColor } from './builtin-material-color.js'
import { canInstance } from './instance-transform.js'
import { isInstancedSurfaceDetailMaterial, surfaceDetailInstanceColor } from './surface-detail.js'
import { buildEmissiveBatch, collectEmissivePart } from './emissive-batches.js'
import { buildMergedPropMesh, changedMergeMember, matchesMergedPropMaterial, mergeMember, mergePropMeshKey, moveMergedProp } from './merged-prop-mesh.js'
import type { MergedPropMesh, MergeMember } from './merged-prop-mesh.js'
import { TreeShadowDepth } from './tree-shadow.js'
import type { PropNode3D } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'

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
  pulses: ReturnType<typeof buildEmissiveBatch>[]
  instances: Map<PropMesh, { mesh: THREE.InstancedMesh; index: number }>
  baked: Map<PropMesh, { mesh: MergedPropMesh; member: MergeMember; offset: number }>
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
    && (plainLampShader(material) || isInstancedSurfaceDetailMaterial(material))
    && material.onBeforeRender === THREE.Material.prototype.onBeforeRender
}

// A pack may opt matching, unlit contact shadows into instancing. General transparent
// surfaces, including glass and fire, still need Three's individual depth ordering.
function isGroundDecal(mesh: PropMesh): boolean {
  const m = mesh.material
  return mesh.userData.groundDecal === true && !mesh.castShadow && m instanceof THREE.MeshBasicMaterial
    && m.visible && m.transparent && m.depthTest && !m.depthWrite && m.vertexColors && !m.map && !m.alphaMap
    && m.blending === THREE.NormalBlending && m.polygonOffset && !m.stencilWrite && !m.clippingPlanes
    && plainLampShader(m)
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
  const color = surfaceDetailInstanceColor(material) ?? builtinMaterialColor(material, checked)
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

class PropBlock {
  readonly props = new Set<PropNode3D>()
  private readonly batches: Batch[] = []
  private readonly merged: MergedBatch[] = []
  private readonly pulses: StaticPlan['pulses'] = []
  private readonly moving = new WeakSet<PropMesh>()
  private readonly excluded = new WeakSet<PropNode3D>()
  private plan?: StaticPlan
  private readonly moved = new Set<PropNode3D>()
  private dirty = true

  constructor(private readonly root: THREE.Group, private readonly group: THREE.Group, private readonly interactive: boolean) {}

  add(prop: PropNode3D) {
    this.props.add(prop)
    prop.addEventListener('childadded', this.invalidate)
    prop.addEventListener('childremoved', this.invalidate)
    this.invalidate()
  }

  remove(prop: PropNode3D) {
    this.props.delete(prop)
    this.moved.delete(prop)
    this.excluded.delete(prop)
    prop.removeEventListener('childadded', this.invalidate)
    prop.removeEventListener('childremoved', this.invalidate)
    this.invalidate()
  }

  private readonly invalidate = () => { this.dirty = true }

  exclude(prop: PropNode3D, excluded: boolean) {
    if (excluded === this.excluded.has(prop)) return
    if (excluded) this.excluded.add(prop)
    else this.excluded.delete(prop)
    this.invalidate()
  }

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

  private clear(retiring?: ResourceTracker): void {
    this.plan = undefined
    this.moved.clear()
    for (const batch of this.pulses) {
      batch.proxy.removeFromParent()
      batch.dispose()
    }
    this.pulses.length = 0
    for (const { mesh } of this.batches) {
      mesh.removeFromParent()
      if (retiring) retiring.trackInstance(mesh)
      else mesh.dispose()
    }
    this.batches.length = 0
    for (const { mesh, members } of this.merged) {
      mesh.removeFromParent()
      if (mesh.material !== members[0].material) mesh.material.dispose()
      mesh.geometry.dispose()
    }
    this.merged.length = 0
  }

  dispose(retiring?: ResourceTracker): void {
    this.clear(retiring)
    for (const prop of this.props.values()) {
      prop.removeEventListener('childadded', this.invalidate)
      prop.removeEventListener('childremoved', this.invalidate)
    }
  }

  private *buildPlan(stable = false) {
    this.clear()
    this.dirty = false
    const buckets = new Map<string, Candidate[]>()
    const pulses = new Map<string, THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[]>()
    const mergeBuckets = new Map<string, SingleMaterialMesh[]>()
    const checked = new Map<THREE.Material, BuiltinMaterialColor | null>()
    // During one synchronous slice, many leaves share the same finish. Flush
    // before yielding so asynchronously installed hooks are checked again.
    const finishes = new Map<THREE.Material, THREE.MeshStandardMaterial | null>()
    const considerMerge = ({ mesh, location }: Candidate) => {
      if (this.moving.has(mesh) || !hasSingleMaterial(mesh)) return
      const appearance = mergePropMeshKey(mesh, stable && this.interactive, finishes)
      if (appearance === undefined) return
      const key = `${location}/${appearance}`
      const bucket = mergeBuckets.get(key)
      if (bucket) bucket.push(mesh)
      else mergeBuckets.set(key, [mesh])
    }
    const cellFor = stable ? overviewCells(this.props.values()) : fixedCells(cellSize)
    let processed = 0
    for (const prop of this.props.values()) {
      if (++processed % 16 === 0) { finishes.clear(); yield }
      const animated = prop.userData.animators.length > 0
      if (this.excluded.has(prop) || prop.userData.staticBatchingDisabled || (!stable && animated) || !isVisible(prop, this.root)) continue
      const { x, z } = prop.position
      const cell = cellFor(x, z)
      prop.traverseVisible(node => {
        if (!isBatchMesh(node)) return
        if (stable && this.interactive && animated && hasSingleMaterial(node) && node.material.userData.pulsing === true) {
          if (node.parent && isVisible(node.parent, this.root)) collectEmissivePart(pulses, node)
          return
        }
        if (!isVisible(node, this.root)) return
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
    finishes.clear()
    for (const parts of pulses.values()) {
      if (parts.length < 8) continue
      const batch = buildEmissiveBatch(parts)
      this.pulses.push(batch)
      this.group.add(batch.proxy)
      yield
    }
    for (const sources of buckets.values()) {
      if (++processed % 64 === 0) { finishes.clear(); yield }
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
          yield
          start = i
          vertexCount = 0
        }
        vertexCount += count
      }
      this.addMergedBatch(sources.slice(start))
      yield
    }
    if (stable) this.plan = yield* this.compilePlan()
  }

  private *compilePlan(): Generator<void, StaticPlan> {
    const instances: StaticPlan['instances'] = new Map()
    const baked: StaticPlan['baked'] = new Map()
    for (const { mesh, members } of this.batches) {
      members.forEach(({ source }, index) => instances.set(source, { mesh, index }))
    }
    for (const { mesh, members } of this.merged) {
      let offset = 0
      for (const member of members) {
        baked.set(member.source, { mesh, member, offset })
        offset += member.geometry.getAttribute('position').count
      }
    }
    const omitted = new Set<THREE.Object3D>()
    const partial: PropMesh[] = []
    let processed = 0
    for (const prop of this.props.values()) {
      if (++processed % 32 === 0) yield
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
    for (const batch of this.pulses) partial.push(...batch.parts)
    return { omitted, partial, instances, baked, pulses: this.pulses }
  }

  private applyMoves(plan: StaticPlan): void {
    const changed = new Set<THREE.InstancedMesh>()
    for (const prop of this.moved) {
      prop.updateWorldMatrix(true, true)
      prop.traverse(node => {
        if (!(node instanceof THREE.Mesh)) return
        const part = plan.baked.get(node)
        if (part) {
          if (this.interactive && node.matrixWorld.determinant() > 0) moveMergedProp(part.mesh, part.member, part.offset)
          else {
            this.moving.add(node)
            this.invalidate()
          }
          return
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

  *prepare() {
    if (!this.dirty && this.plan && this.moved.size) this.applyMoves(this.plan)
    if (this.dirty || !this.plan) {
      this.root.updateWorldMatrix(true, false)
      let processed = 0
      for (const prop of this.props) {
        prop.updateWorldMatrix(false, true)
        if (++processed % 32 === 0) yield
      }
      yield* this.buildPlan(true)
    }
    return this.plan!
  }

  stablePlan(): StaticPlan {
    return this.plan && !this.dirty && !this.moved.size ? this.plan : finishBuild(this.prepare())
  }

  visitUnbatched(visit: (node: THREE.Object3D) => void) {
    const plan = this.plan
    if (!plan) return
    for (const prop of this.props) {
      if (plan.omitted.has(prop)) continue
      prop.traverseVisible(node => {
        if (node instanceof THREE.Mesh && !plan.instances.has(node) && !plan.baked.has(node)) visit(node)
      })
    }
  }

  private addMergedBatch(sources: SingleMaterialMesh[]): void {
    if (sources.length < (this.interactive ? 2 : 4)) return
    const members = sources.map(mergeMember)
    const mesh = buildMergedPropMesh(members)
    mesh.raycast = () => {}
    this.group.add(mesh)
    mesh.customDepthMaterial = sources[0].customDepthMaterial
    this.merged.push({ mesh, members })
  }

  /** The caller updates world matrices once before preparing the batches. */
  render(draw: () => void): void {
    if (this.dirty || this.plan) finishBuild(this.buildPlan())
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
    if (this.dirty) finishBuild(this.buildPlan())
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

/** Render-only proxies. A frequently edited tail keeps a new stamp from
 * invalidating the precomputed matrices and buffers of a whole city. */
export class StaticPropBatches {
  readonly group = new THREE.Group()
  private readonly blocks = new Set<PropBlock>()
  private readonly owner = new Map<THREE.Object3D, PropBlock>()
  private tail?: PropBlock
  private readonly plans = new Map<PropBlock, StaticPlan>()
  private snapshot?: THREE.Object3D[]
  private drawList: THREE.Object3D[] = []

  constructor(private readonly root: THREE.Group, props: ReadonlyMap<string, PropNode3D>, private readonly interactive = false) {
    this.group.name = 'static-prop-batches'
    this.group.matrixWorldAutoUpdate = false
    if (interactive && props.size > 256) {
      // Scatter tools append trees in random order. Group neighbours before
      // limiting rebuild size or each block repeats nearly every spatial cell.
      const cellFor = overviewCells(props.values())
      const cells = new Map<string, PropNode3D[]>()
      for (const prop of props.values()) {
        const key = cellFor(prop.position.x, prop.position.z)
        const cell = cells.get(key)
        if (cell) cell.push(prop)
        else cells.set(key, [prop])
      }
      for (const cell of cells.values()) {
        this.tail = undefined
        // Keep repeated models in the same block when a dense cell needs splitting.
        if (cell.length > 256) cell.sort((a, b) => {
          const left = a.userData.entity.category, right = b.userData.entity.category
          return left < right ? -1 : left > right ? 1 : 0
        })
        for (const prop of cell) this.add(prop, 256)
      }
    } else for (const prop of props.values()) this.add(prop, 256)
    if (interactive) this.tail = undefined
  }

  add(prop: PropNode3D, limit = 64) {
    if (!this.tail || (this.interactive && this.tail.props.size >= limit)) {
      this.tail = new PropBlock(this.root, this.group, this.interactive)
      this.blocks.add(this.tail)
    }
    this.tail.add(prop)
    this.owner.set(prop, this.tail)
  }

  remove(prop: PropNode3D) {
    const block = this.owner.get(prop)
    if (!block) return
    block.remove(prop)
    this.owner.delete(prop)
    if (!block.props.size) {
      this.plans.delete(block)
      this.snapshot = undefined
      block.dispose()
      this.blocks.delete(block)
      if (this.tail === block) this.tail = undefined
    }
  }

  invalidateFast() { for (const block of this.blocks) block.invalidateFast() }
  exclude(prop: PropNode3D, excluded: boolean) { this.owner.get(prop)?.exclude(prop, excluded) }
  move(prop: PropNode3D) { this.owner.get(prop)?.move(prop) }
  allowMerge(prop: PropNode3D) { this.owner.get(prop)?.allowMerge(prop) }

  /** The overview hides both the instanced draws and the remaining individual
   * meshes. Sparse cells can require a different shader from their neighbours. */
  visitDetail(visit: (node: THREE.Object3D) => void) {
    this.group.traverse(visit)
    for (const block of this.blocks) block.visitUnbatched(visit)
  }

  *prepare() {
    for (const block of this.blocks) {
      yield* block.prepare()
      yield
    }
  }

  updateEmissiveParts() {
    for (const { pulses } of this.plans.values()) for (const batch of pulses) batch.update()
  }

  /** Scope the compact draw list to rendering. Picking and export always
   * see the original hierarchy and layer masks. */
  renderStable(draw: () => void) {
    const { plans } = this
    for (const block of this.blocks) {
      const plan = block.stablePlan()
      if (plans.get(block) !== plan) {
        plans.set(block, plan)
        this.snapshot = undefined
      }
    }
    const children = this.root.children
    // External layers may also replace or reorder non-prop children. A
    // linear reference comparison is cheaper than three lookups per tree.
    const previous = this.snapshot
    if (!previous || previous.length !== children.length || children.some((node, i) => node !== previous[i])) {
      this.snapshot = children.slice()
      this.drawList = children.filter(child => {
        const owner = this.owner.get(child)
        return !owner || !plans.get(owner)!.omitted.has(child)
      })
    }
    this.root.children = this.drawList
    for (const { partial } of plans.values()) for (const source of partial) source.layers.disableAll()
    try {
      draw()
    } finally {
      this.root.children = children
      for (const { partial } of plans.values()) for (const source of partial) source.layers.set(0)
    }
  }

  render(draw: () => void) {
    let render = draw
    for (const block of this.blocks) {
      const next = render
      render = () => block.render(next)
    }
    render()
  }

  dispose(retiring?: ResourceTracker) {
    this.group.removeFromParent()
    for (const block of this.blocks) block.dispose(retiring)
    this.blocks.clear()
    this.plans.clear()
    this.snapshot = undefined
    this.drawList = []
    this.owner.clear()
    this.tail = undefined
  }
}
