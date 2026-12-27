import * as THREE from 'three'
import { setGeometryBounds } from './geometry-bounds.js'
import { packedAttribute } from './packed-vertices.js'
import { finishBuild } from './build-steps.js'
import { isWorldSurfaceDetailMaterial } from './surface-detail.js'
import { plainLampShader } from './lamp-shadows.js'
import { canInstance } from './instance-transform.js'
import { BuildingDrawBatches } from './building-draw.js'
import { pendingArchitectureDetail } from './arch-assets.js'
import type { ResourceTracker } from './resource-tracker.js'
import { buildWallRegions, copyWallVertices, updateWallRegion, wallVertexLimit, type WallDrawMesh, type WallRegion } from './wall-region-batches.js'

type WallMesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>
type Section = Pick<THREE.GeometryGroup, 'start' | 'count' | 'materialIndex'>
type Part = {
  source: WallMesh
  geometry: THREE.BufferGeometry
  detail: boolean
  materials: THREE.Material[]
  materialArray: boolean
  sections: Section[]
  index: THREE.BufferAttribute
  indexVersion: number
  position: THREE.BufferAttribute
  normal: THREE.BufferAttribute
  uv: THREE.BufferAttribute
  positionVersion: number
  normalVersion: number
  uvVersion: number
}
type Detail = { part: Part; bounds: THREE.Sphere; height: number; hidden: boolean }
type RenderBatch = { proxy: THREE.Mesh; sources: WallMesh[] }
type WallParts = { wall: THREE.Object3D; parts: Part[] }
type Batch = RenderBatch & WallParts & {
  detail: boolean
  roofCenter?: THREE.Vector3
  localTransforms: { node: THREE.Object3D; parent: THREE.Object3D | null; matrix: THREE.Matrix4 }[]
  proxy: WallDrawMesh
}
type InstanceBatch = RenderBatch & {
  proxy: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material[]>
  members: { wall: THREE.Object3D; matrix: THREE.Matrix4 }[]
  origin: THREE.Vector3
}
type RegionBatch = WallRegion<Batch> & RenderBatch & { fallback: Batch[] }
type FastBatches = { instances: InstanceBatch[]; regions: RegionBatch[]; ordinary: Batch[]; geometries: THREE.BufferGeometry[] }

export interface WallRenderViewport {
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera
  viewportHeight: number
}

const { onBeforeRender, onAfterRender, onBeforeShadow, onAfterShadow } = THREE.Object3D.prototype
const attributes = ['position', 'normal', 'uv'] as const
const minimumWallCount = 8
const hideDetailPixels = 1.2
const showDetailPixels = 1.8
// Bound the upload's float32 translation magnitudes and the proxy's culling footprint.
const instanceRange = 256

function opaqueWallMaterial(material: THREE.Material): boolean {
  if (!(material instanceof THREE.MeshStandardMaterial) || Object.getPrototypeOf(material) !== THREE.MeshStandardMaterial.prototype) return false
  return material.visible && !material.transparent && material.opacity === 1 && material.alphaTest === 0 && !material.alphaHash && !material.wireframe
    && material.depthTest && material.depthWrite && material.colorWrite && material.depthFunc === THREE.LessEqualDepth
    && material.blending === THREE.NormalBlending && !material.stencilWrite && !material.clippingPlanes
    && !material.displacementMap && (!material.normalMap || material.normalMapType !== THREE.ObjectSpaceNormalMap)
    && Object.keys(material.defines ?? {}).length === 1 && material.defines?.STANDARD === ''
    && (plainLampShader(material) || isWorldSurfaceDetailMaterial(material))
    && material.onBeforeRender === THREE.Material.prototype.onBeforeRender
}

function opaqueFinishes(materials: THREE.Material[], approved?: Set<THREE.Material>) {
  for (const material of materials) {
    if (approved?.has(material)) continue
    if (!opaqueWallMaterial(material)) return false
    approved?.add(material)
  }
  return true
}

function ordinaryWallMesh(mesh: WallMesh): boolean {
  return Object.getPrototypeOf(mesh) === THREE.Mesh.prototype && mesh.visible && mesh.layers.mask === 1 && mesh.frustumCulled
    && mesh.userData.buildingPartLod !== true && !mesh.morphTargetInfluences && !mesh.customDepthMaterial && !mesh.customDistanceMaterial
    && mesh.onBeforeRender === onBeforeRender && mesh.onAfterRender === onAfterRender
    && mesh.onBeforeShadow === onBeforeShadow && mesh.onAfterShadow === onAfterShadow
}

function wallPart(node: THREE.Object3D): Part | undefined {
  if (!(node instanceof THREE.Mesh)) return
  const source: WallMesh = node
  if (!ordinaryWallMesh(source)) return
  const geometry = source.geometry
  const index = geometry.index, count = index?.count
  if (!count || index?.itemSize !== 1 || index.normalized || count % 3 || geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity
    || Object.keys(geometry.attributes).length !== attributes.length || Object.keys(geometry.morphAttributes).length) return
  const { position, normal, uv } = geometry.attributes
  if (!packedAttribute(position, 3) || !position.count || !packedAttribute(normal, 3, position.count) ||
    !packedAttribute(uv, 2, position.count)) return
  const material = source.material
  const materialArray = Array.isArray(material)
  const materials = materialArray ? [...material] : [material]
  if (!materials.every(opaqueWallMaterial)) return
  const sections = materialArray ? geometry.groups.map(group => ({ ...group })) : [{ start: 0, count, materialIndex: 0 }]
  let next = 0
  for (const { start, count: length, materialIndex } of sections) {
    if (start !== next || !length || length % 3 || !materials[materialIndex ?? 0]) return
    next += length
  }
  if (index && next === count) {
    const detail = source.userData.wallDetailLod === true && !source.castShadow
    return { source, geometry, detail, materials, materialArray, sections, index, indexVersion: index.version, position, normal, uv,
      positionVersion: position.version, normalVersion: normal.version, uvVersion: uv.version }
  }
}

function matchesPart(part: Part): boolean {
  const { source, geometry, materials, materialArray, sections, index, position, normal, uv } = part
  const attrs = geometry.attributes
  if (source.geometry !== geometry || !ordinaryWallMesh(source) || geometry.index !== index || index.version !== part.indexVersion ||
    geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity ||
    attrs.position !== position || position.version !== part.positionVersion || attrs.normal !== normal || normal.version !== part.normalVersion ||
    attrs.uv !== uv || uv.version !== part.uvVersion) return false
  const assigned = source.material
  if (!Array.isArray(assigned)) return !materialArray && assigned === materials[0]
  if (!materialArray || assigned.length !== materials.length || geometry.groups.length !== sections.length) return false
  for (let i = 0; i < assigned.length; i++) if (assigned[i] !== materials[i]) return false
  for (let i = 0; i < sections.length; i++) {
    const group = geometry.groups[i], section = sections[i]
    if (group.start !== section.start || group.count !== section.count || group.materialIndex !== section.materialIndex) return false
  }
  return true
}

function makeBatch({ wall, parts }: WallParts, allowSameDrawCount = false): Batch | undefined {
  const ranges = new Map<THREE.Material, number>()
  let offset = 0, draws = 0, vertices = 0
  for (const { index, position, materials, sections } of parts) {
    vertices += position.count
    if (vertices > wallVertexLimit) return
    for (const { count, materialIndex } of sections) {
      const material = materials[materialIndex ?? 0]
      ranges.set(material, count + (ranges.get(material) ?? 0))
      draws++
    }
    offset += index.count
  }
  if (!allowSameDrawCount && draws <= ranges.size) return

  const localTransforms: Batch['localTransforms'] = []
  const visited = new Set<THREE.Object3D>()
  const matrices: THREE.Matrix4[] = []
  for (const { source } of parts) {
    const local = new THREE.Matrix4()
    let node: THREE.Object3D | null = source
    for (; node && node !== wall; node = node.parent) {
      local.premultiply(node.matrix)
      if (!visited.has(node)) {
        visited.add(node)
        localTransforms.push({ node, parent: node.parent, matrix: node.matrix.clone() })
      }
    }
    if (node !== wall || !(local.determinant() > 0)) return
    matrices.push(local)
  }
  // The accepted vertex layout and index limit are known. Write each part
  // once, directly into its final material range, without temporary clones.
  const reordered = new Uint16Array(offset)
  const uv = new Float32Array(vertices * 2)
  const geometry = new THREE.BufferGeometry()
  const positions = new Float32Array(vertices * 3)
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(vertices * 3), 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  let first = 0, slot = 0
  for (const [material, count] of ranges) {
    geometry.addGroup(first, count, slot++)
    ranges.set(material, first)
    first += count
  }
  let firstVertex = 0
  for (const [i, part] of parts.entries()) {
    uv.set(part.geometry.getAttribute('uv').array, firstVertex * 2)
    for (const { start, count, materialIndex = 0 } of part.sections) {
      const material = part.materials[materialIndex]
      const at = ranges.get(material)!
      for (let j = 0; j < count; j++) reordered[at + j] = part.index.array[start + j] + firstVertex
      ranges.set(material, at + count)
    }
    firstVertex = copyWallVertices(part.geometry, matrices[i], geometry, firstVertex)
  }
  geometry.setIndex(new THREE.BufferAttribute(reordered, 1))
  setGeometryBounds(geometry, positions)
  const proxy = new THREE.Mesh(geometry, [...ranges.keys()])
  configureProxy(proxy, parts[0].source, 'render-wall-batch')
  return { wall, parts, localTransforms, proxy, detail: parts[0].detail, sources: parts.map(({ source }) => source) }
}

function configureProxy(proxy: THREE.Mesh, source: THREE.Mesh, name: string): void {
  proxy.name = name
  proxy.userData.renderProxy = true
  proxy.raycast = () => {}
  proxy.visible = false
  proxy.matrixWorldAutoUpdate = false
  proxy.castShadow = source.castShadow
  proxy.receiveShadow = source.receiveShadow
}

function visibleWall(wall: THREE.Object3D, includeHiddenRoof = false): boolean {
  if (!wall.parent) return false
  for (let node: THREE.Object3D | null = wall; node; node = node.parent) {
    if ((!node.visible && !(includeHiddenRoof && node === wall)) || node.renderOrder !== 0) return false
  }
  return true
}

function shapeBuffers(geometry: THREE.BufferGeometry) {
  return [geometry.index!.array, ...attributes.map(name => geometry.getAttribute(name).array)]
}

function wallShapeKey({ geometry, material, castShadow, receiveShadow }: Batch['proxy']): string {
  let hash = 2_166_136_261
  // This just selects candidates. Compare every component in sameShape
  // before instancing instead of hashing every byte of every wall twice.
  for (const array of shapeBuffers(geometry)) {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
    const step = Math.max(1, Math.floor(bytes.length / 64))
    for (let i = 0; i < bytes.length; i += step) hash = Math.imul(hash ^ bytes[i], 16_777_619)
    hash = Math.imul(hash ^ array.length, 16_777_619)
  }
  const groups = geometry.groups.map(({ start, count, materialIndex }) => `${start},${count},${materialIndex}`)
  return `${+castShadow}/${+receiveShadow}/${material.map(m => m.id).join(',')}/${groups.join('/')}/${hash}`
}

function sameShape(a: THREE.BufferGeometry, b: THREE.BufferGeometry): boolean {
  const aBuffers = shapeBuffers(a), bBuffers = shapeBuffers(b)
  return aBuffers.every((array, i) => {
    const other = bBuffers[i]
    if (array.constructor !== other.constructor || array.length !== other.length) return false
    for (let j = 0; j < array.length; j++) if (array[j] !== other[j]) return false
    return true
  })
}

function nearby(a: THREE.Matrix4, b: THREE.Matrix4): boolean {
  return Math.abs(a.elements[12] - b.elements[12]) <= instanceRange
    && Math.abs(a.elements[13] - b.elements[13]) <= instanceRange
    && Math.abs(a.elements[14] - b.elements[14]) <= instanceRange
}

function setInstanceMatrix({ proxy, origin }: InstanceBatch, index: number, matrix: THREE.Matrix4, scratch: THREE.Matrix4): void {
  const { elements } = matrix
  scratch.copy(matrix).setPosition(elements[12] - origin.x, elements[13] - origin.y, elements[14] - origin.z)
  proxy.setMatrixAt(index, scratch)
}

function instanceWalls(batches: Batch[], scratch: THREE.Matrix4): InstanceBatch {
  const first = batches[0].proxy
  const members = batches.map(({ wall }) => ({ wall, matrix: wall.matrixWorld.clone() }))
  const proxy = new THREE.InstancedMesh(first.geometry, first.material, members.length)
  configureProxy(proxy, first, 'render-wall-instances')
  proxy.userData.pickInstances = members.map(({ wall }) => ({
    kind: 'wall' as const,
    id: typeof wall.userData.wallId === 'string' ? wall.userData.wallId : '',
  }))
  proxy.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  // Keep instance translations relative to a nearby origin, so large world offsets retain precision.
  const origin = new THREE.Vector3().setFromMatrixPosition(members[0].matrix)
  proxy.matrixWorld.makeTranslation(origin)
  const batch = { proxy, members, origin, sources: batches.flatMap(({ sources }) => sources) }
  members.forEach(({ matrix }, index) => setInstanceMatrix(batch, index, matrix, scratch))
  proxy.computeBoundingSphere()
  return batch
}

/** Render opaque walls and roofs together and leave the original meshes available to picking and export. */
export class WallRenderBatches {
  readonly group = new THREE.Group()
  private fastCandidates = false
  get hasFastCandidates() { return this.fastCandidates }
  private readonly batches: Batch[] = []
  private readonly unmatched: WallParts[] = []
  private readonly roofs: WallParts[] = []
  private readonly details: Detail[] = []
  private extras?: BuildingDrawBatches
  private readonly scratchMatrix = new THREE.Matrix4()
  private readonly scratchPosition = new THREE.Vector3()
  private fast: FastBatches | undefined
  private fastDirty = false
  private revision = 0

  constructor(architecture: THREE.Group, private readonly tracker: ResourceTracker, defer = false) {
    this.group.name = 'wall-render-batches'
    if (!defer) finishBuild(this.build(architecture))
  }

  static *prepare(architecture: THREE.Group, tracker: ResourceTracker) {
    const batches = new WallRenderBatches(architecture, tracker, true)
    yield* batches.build(architecture)
    return batches
  }

  private *build(architecture: THREE.Group) {
    const { tracker } = this
    let wallCount = 0, roofCount = 0
    const members = architecture.children.flatMap(child => child.name === 'building-facades' ? child.children : [child])
    for (const wall of members) {
      const roof = wall.userData.roofGroup === true
      if (!(wall instanceof THREE.Group) || (!roof && wall.name !== 'wall' && wall.userData.buildingFacade !== true)) continue
      yield
      const partsByDrawState = new Map<number, Part[]>()
      wall.updateWorldMatrix(false, true)
      const collect = (node: THREE.Object3D) => {
        if (node.renderOrder !== 0) return
        const part = wallPart(node)
        if (!part) return
        // A door or window may hide its procedural leaves after loading.
        // Keep those in the refittable detail batches, so one replacement
        // cannot invalidate the whole street. Wall/roof attachments only add.
        for (let p = node.parent; p && p !== wall; p = p.parent) if (pendingArchitectureDetail(p)) return
        if (part.detail) {
          if (!part.geometry.boundingBox) part.geometry.computeBoundingBox()
          if (!part.geometry.boundingSphere) part.geometry.computeBoundingSphere()
          const bounds = part.geometry.boundingBox!
          this.details.push({ part, bounds: part.geometry.boundingSphere!, height: bounds.max.y - bounds.min.y, hidden: false })
        }
        const key = Number(part.source.castShadow) * 4 + Number(part.source.receiveShadow) * 2 + Number(part.detail)
        const members = partsByDrawState.get(key)
        if (members) members.push(part)
        else partsByDrawState.set(key, [part])
      }
      if (roof) {
        for (const child of wall.children) child.traverseVisible(collect)
        if (partsByDrawState.size) roofCount++
        for (const parts of partsByDrawState.values()) this.roofs.push({ wall, parts })
        continue
      }
      wall.traverseVisible(collect)
      if (partsByDrawState.size) wallCount++
      for (const parts of partsByDrawState.values()) {
        const batch = makeBatch({ wall, parts })
        if (!batch) {
          this.unmatched.push({ wall, parts })
          continue
        }
        this.batches.push(batch)
        tracker.trackGeometry(batch.proxy.geometry)
        this.group.add(batch.proxy)
      }
    }
    this.fastCandidates = wallCount >= minimumWallCount || roofCount >= 2
    // A short street has too few repeated components to amortise the
    // additional detail buffers and transparent depth sorting.
    if (wallCount >= 16 || roofCount >= 2) this.extras = new BuildingDrawBatches(architecture, this.group)
  }

  dispose(retiring?: ResourceTracker): void {
    this.revision++
    this.group.removeFromParent()
    this.releaseFast(retiring)
    for (const { proxy } of this.batches) this.tracker.disposeGeometry(proxy.geometry)
    this.group.clear()
    this.batches.length = 0
    this.unmatched.length = 0
    this.roofs.length = 0
    this.details.length = 0
  }

  invalidateFast(): void {
    this.revision++
    this.fastDirty = true
  }

  private releaseFast(retiring?: ResourceTracker): void {
    if (!this.fast) return
    this.extras?.clear()
    for (const { proxy } of this.fast.instances) {
      proxy.removeFromParent()
      if (retiring) retiring.trackInstance(proxy)
      else proxy.dispose()
    }
    for (const { proxy } of this.fast.regions) proxy.removeFromParent()
    for (const geometry of this.fast.geometries) this.tracker.disposeGeometry(geometry)
    this.fast = undefined
  }

  /** Build detached CPU buffers between frames. Never hide a source or
   * attach a partial proxy while the viewport can still be cancelled. */
  *prepareFast(viewport?: WallRenderViewport): Generator<void> {
    if (this.fast) return
    const revision = this.revision
    const buckets = new Map<string, Batch[][]>()
    const candidates: Batch[] = []
    const consider = (batch: Batch) => {
      if (!canInstance(batch.wall.matrixWorld) || !this.matches(batch)) return
      candidates.push(batch)
      const key = `${+batch.detail}/${wallShapeKey(batch.proxy)}`
      const layouts = buckets.get(key) ?? []
      const layout = layouts.find(([first]) => nearby(first.wall.matrixWorld, batch.wall.matrixWorld)
        && sameShape(first.proxy.geometry, batch.proxy.geometry))
      if (layout) layout.push(batch)
      else if (layouts.length) layouts.push([batch])
      else buckets.set(key, [[batch]])
    }
    for (const batch of this.batches) {
      if (candidates.length % 16 === 0) yield
      consider(batch)
    }
    const extra: THREE.BufferGeometry[] = []
    for (const parts of this.unmatched) {
      yield
      const batch = makeBatch(parts, true)
      if (!batch) continue
      extra.push(batch.proxy.geometry)
      consider(batch)
    }
    for (const parts of this.roofs) {
      yield
      if (!canInstance(parts.wall.matrixWorld)) continue
      const batch = makeBatch(parts, true)
      if (!batch) continue
      const { geometry } = batch.proxy
      extra.push(geometry)
      // Roof geometry is already in plan coordinates. Its centre sets the cell without moving its source meshes.
      if (!this.matches(batch, true, true)) continue
      if (!geometry.boundingBox) geometry.computeBoundingBox()
      batch.roofCenter = geometry.boundingBox!.getCenter(new THREE.Vector3())
      candidates.push(batch)
    }

    const instances: InstanceBatch[] = []
    const grouped = new Set<Batch>()
    const shared = new Set<THREE.BufferGeometry>()
    for (const layouts of buckets.values()) for (const layout of layouts) {
      // Many small groups of identical multi-material walls duplicate all
      // their material draws. A dense street benefits more from one regional
      // draw per material, while long repeated rows still share a buffer.
      if (layout.length < (candidates.length > 32 ? 16 : 2)) continue
      yield
      const batch = instanceWalls(layout, this.scratchMatrix)
      instances.push(batch)
      shared.add(batch.proxy.geometry)
      for (const member of layout) grouped.add(member)
    }
    const originalBatches = new Set(this.batches)
    const merged = yield* buildWallRegions(candidates.filter(batch => !grouped.has(batch)))
    if (revision !== this.revision || this.fast) return
    for (const { proxy } of instances) this.group.add(proxy)
    const regions = merged.map((region): RegionBatch => {
      const members = region.members.map(({ batch }) => batch)
      configureProxy(region.proxy, members[0].proxy, members[0].roofCenter ? 'render-roof-region' : 'render-wall-region')
      for (const member of members) {
        grouped.add(member)
        shared.add(member.proxy.geometry)
      }
      this.group.add(region.proxy)
      return { ...region, sources: members.flatMap(({ sources }) => sources), fallback: members.filter(member => originalBatches.has(member)) }
    })
    const geometries = extra.filter(geometry => {
      if (!shared.has(geometry)) { geometry.dispose(); return false }
      this.tracker.trackGeometry(geometry)
      return true
    })
    for (const { proxy } of regions) geometries.push(this.tracker.trackGeometry(proxy.geometry))
    this.fast = { instances, regions, ordinary: this.batches.filter(batch => !grouped.has(batch)), geometries }
    this.fastDirty = false
    if (viewport && this.extras) {
      yield
      if (revision !== this.revision || !this.fast) return
      let details: Generator<void> | undefined
      this.draw(() => { details = this.extras?.prepare() }, true, true, viewport, true)
      if (details) yield* details
    }
  }

  /** Fast rendering requires stable wall descendants. The caller updates world matrices before rendering. */
  render(draw: () => void, enabled = true, fast = false, viewport?: WallRenderViewport): void {
    this.draw(draw, enabled, fast, viewport, false)
  }

  private draw(draw: () => void, enabled: boolean, fast: boolean, viewport: WallRenderViewport | undefined, preparing: boolean) {
    if (!enabled) { draw(); return }
    if (!fast || this.fastDirty) this.releaseFast()
    if (fast && !this.fast) finishBuild(this.prepareFast())
    this.fastDirty = false
    const active: RenderBatch[] = []
    // Hundreds of parts share finishes. Recheck them once during this
    // synchronous draw, even if a layer changed them without needsUpdate.
    const approved = new Set<THREE.Material>()
    const distant = this.distantDetails(viewport, approved)
    const unbatchedDetails: WallMesh[] = []
    const show = (batch: RenderBatch) => {
      active.push(batch)
      // A proxy spanning the threshold stays visible until all of its details are distant.
      batch.proxy.visible = !distant || !batch.sources.every(source => distant.has(source))
      for (const source of batch.sources) source.layers.mask = 0
    }
    const showOrdinary = (batch: Batch) => {
      if (!this.matches(batch, true, false, approved)) return
      batch.proxy.matrixWorld.copy(batch.wall.matrixWorld)
      show(batch)
    }
    try {
      if (this.fast) {
        for (const batch of this.fast.instances) if (this.prepareInstances(batch, approved)) show(batch)
        for (const region of this.fast.regions) {
          if (opaqueFinishes(region.proxy.material, approved) && region.members.every(({ batch }) => this.matches(batch, false))
            && updateWallRegion(region)) show(region)
          else for (const batch of region.fallback) showOrdinary(batch)
        }
      }
      for (const batch of this.fast?.ordinary ?? this.batches) showOrdinary(batch)
      if (distant) for (const source of distant) {
        if (source.layers.mask !== 1) continue
        source.layers.mask = 0
        unbatchedDetails.push(source)
      }
      if (!preparing && fast && viewport && this.extras) this.extras.render(draw, viewport.camera)
      else draw()
    } finally {
      for (const { proxy, sources } of active) {
        proxy.visible = false
        for (const source of sources) source.layers.mask = 1
      }
      for (const source of unbatchedDetails) source.layers.mask = 1
    }
  }

  private distantDetails(viewport: WallRenderViewport | undefined, approved: Set<THREE.Material>): Set<WallMesh> | undefined {
    if (!viewport || !this.details.length || !(viewport.viewportHeight > 0) || !Number.isFinite(viewport.viewportHeight)) return
    const { camera, viewportHeight } = viewport
    camera.updateWorldMatrix(true, false)
    const pixelsPerMeter = Math.abs(camera.projectionMatrix.elements[5]) * viewportHeight / 2
    const perspective = camera instanceof THREE.PerspectiveCamera
    let distant: Set<WallMesh> | undefined
    for (const detail of this.details) {
      const { part, bounds, height } = detail
      const { source } = part
      const { elements } = source.matrixWorld
      const worldHeight = height * Math.hypot(elements[4], elements[5], elements[6])
      let distance = 1
      if (perspective) {
        const center = this.scratchPosition.copy(bounds.center).applyMatrix4(source.matrixWorld).applyMatrix4(camera.matrixWorldInverse)
        distance = Math.max(camera.near, -center.z - bounds.radius * source.matrixWorld.getMaxScaleOnAxis())
      }
      const projected = worldHeight * pixelsPerMeter / distance
      const threshold = detail.hidden ? showDetailPixels : hideDetailPixels
      detail.hidden = projected < threshold && source.userData.wallDetailLod === true && !source.castShadow
        && matchesPart(part) && opaqueFinishes(part.materials, approved)
      if (detail.hidden) {
        distant ??= new Set()
        distant.add(source)
      }
    }
    return distant
  }

  private prepareInstances(batch: InstanceBatch, approved: Set<THREE.Material>): boolean {
    const { proxy, members } = batch
    if (!opaqueFinishes(proxy.material, approved)) return false
    let changed = false
    let valid = true
    for (let index = 0; index < members.length; index++) {
      const { wall, matrix } = members[index]
      if (!visibleWall(wall)) { valid = false; break }
      if (matrix.equals(wall.matrixWorld)) continue
      if (!nearby(proxy.matrixWorld, wall.matrixWorld) || !canInstance(wall.matrixWorld)) { valid = false; break }
      matrix.copy(wall.matrixWorld)
      setInstanceMatrix(batch, index, matrix, this.scratchMatrix)
      changed = true
    }
    if (changed) {
      proxy.instanceMatrix.needsUpdate = true
      proxy.computeBoundingSphere()
    }
    return valid
  }

  private matches({ wall, proxy, parts, localTransforms }: Batch, checkMaterials = true, includeHiddenRoof = false, approved?: Set<THREE.Material>): boolean {
    if (!visibleWall(wall, includeHiddenRoof) || (checkMaterials && !opaqueFinishes(proxy.material, approved))) return false
    for (const { node, parent, matrix } of localTransforms) {
      if (node.parent !== parent || !node.visible || node.renderOrder !== 0 || !node.matrix.equals(matrix)) return false
    }
    for (const part of parts) {
      const { source } = part
      if (source.castShadow !== proxy.castShadow || source.receiveShadow !== proxy.receiveShadow || !matchesPart(part)) return false
    }
    return true
  }
}
