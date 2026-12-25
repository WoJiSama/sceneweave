import * as THREE from 'three'
import { architectureDetailVersion } from './arch-assets.js'
import { finishBuild } from './build-steps.js'
import { BeveledWindowTrim } from './building-detail-meshes.js'
import { canInstance } from './instance-transform.js'
import { plainLampShader } from './lamp-shadows.js'
import { mergeMember, changedMergeMember, type MergeMember } from './merged-prop-mesh.js'
import { mergedSurfaceDetail } from './surface-detail.js'
import { copyWallVertices, wallVertexLimit } from './wall-region-batches.js'

type Mesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
type DetailBatch = { mesh: Mesh; members: MergeMember[]; sort?: (camera: THREE.Camera) => boolean; active: boolean }
const origin = new THREE.Vector3()
const transform = new THREE.Matrix4()
const meshHooks = THREE.Mesh.prototype

// Open leaves and arbitrary embedded models require independent sorting.
function fixedGlazing(node: Mesh): boolean {
  if (node.material.depthWrite || node.material.blending !== THREE.NormalBlending) return false
  let pane = node.name === 'window-pane'
  for (let p = node.parent; p; p = p.parent) {
    if (p.name === 'window-frame') return pane
    if (p.userData.open !== undefined || p.name.startsWith('embedded-')) return false
    if (p.name.startsWith('arch-window')) pane = true
  }
  return false
}

function eligible(node: THREE.Mesh): node is Mesh {
  const m = node.material
  return node.layers.mask === 1 && node.frustumCulled && !node.renderOrder && !node.userData.sceneweaveDynamic &&
    (Object.getPrototypeOf(node) === meshHooks || Object.getPrototypeOf(node) === BeveledWindowTrim.prototype) &&
    !!node.geometry.attributes.position &&
    !(node.geometry instanceof THREE.InstancedBufferGeometry) && !node.geometry.hasAttribute('tangent') &&
    node.geometry.drawRange.start === 0 && node.geometry.drawRange.count === Infinity &&
    !node.morphTargetInfluences && !node.customDepthMaterial &&
    !node.customDistanceMaterial && node.onBeforeRender === meshHooks.onBeforeRender && node.onAfterRender === meshHooks.onAfterRender &&
    node.onBeforeShadow === meshHooks.onBeforeShadow && node.onAfterShadow === meshHooks.onAfterShadow &&
    m instanceof THREE.MeshStandardMaterial && Object.getPrototypeOf(m) === THREE.MeshStandardMaterial.prototype &&
    m.visible && m.colorWrite && m.depthTest && !m.stencilWrite && !m.clippingPlanes && !m.wireframe &&
    !m.displacementMap && (!m.normalMap || m.normalMapType !== THREE.ObjectSpaceNormalMap) &&
    m.onBeforeRender === THREE.Material.prototype.onBeforeRender && canInstance(node.matrixWorld)
}

function canJoin(mesh: Mesh) {
  const { geometry, material } = mesh
  const names = geometry.hasAttribute('uv1') ? ['position', 'normal', 'uv', 'uv1'] : ['position', 'normal', 'uv']
  if (material.vertexColors || !geometry.index || Object.keys(geometry.attributes).length !== names.length ||
    (material.transparent ? !fixedGlazing(mesh) :
      !material.depthWrite || (!plainLampShader(material) && !mergedSurfaceDetail(material)))) return false
  return names.every(name => {
    const a = geometry.getAttribute(name)
    return a instanceof THREE.BufferAttribute && a.array instanceof Float32Array && !a.normalized &&
      a.itemSize === (name.startsWith('uv') ? 2 : 3) && a.count === geometry.attributes.position.count
  })
}

function relative(member: MergeMember) {
  const m = member.matrix.elements
  return transform.copy(member.matrix).setPosition(m[12] - origin.x, m[13] - origin.y, m[14] - origin.z)
}

/** Merge only fixed, same-material masonry and trim. Keep the original
 * coordinates when the grain shader works in a piece's own local space. */
function joinedGeometry(members: MergeMember[]) {
  const n = members.reduce((count, m) => count + m.geometry.attributes.position.count, 0)
  const indices = new Uint16Array(members.reduce((count, m) => count + m.index!.count, 0))
  const uv = new Float32Array(n * 2)
  const uv1 = members[0].geometry.hasAttribute('uv1') ? new Float32Array(n * 2) : undefined
  const geometry = new THREE.BufferGeometry()
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  if (uv1) geometry.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2))
  const source = members[0].material
  const grain = mergedSurfaceDetail(source)?.worldGrain === false ? new Float32Array(n * 3) : undefined
  let offset = 0, cursor = 0
  for (const member of members) {
    const { geometry: part, index } = member
    uv.set(part.attributes.uv.array, offset * 2)
    uv1?.set(part.attributes.uv1.array, offset * 2)
    grain?.set(part.attributes.position.array, offset * 3)
    for (let i = 0; i < index!.count; i++) indices[cursor++] = index!.array[i] + offset
    offset = copyWallVertices(part, relative(member), geometry, offset)
  }
  if (grain) geometry.setAttribute('swOriginalPosition', new THREE.BufferAttribute(grain, 3))
  return geometry
}

function joined(members: MergeMember[]): Mesh {
  const geometry = joinedGeometry(members)
  const source = members[0].material
  if (!geometry.hasAttribute('swOriginalPosition')) return new THREE.Mesh(geometry, source)
  const material = source.clone()
  material.defines = { ...source.defines, SW_BATCH_LOCAL_GRAIN: '' }
  material.onBeforeCompile = source.onBeforeCompile
  material.customProgramCacheKey = source.customProgramCacheKey
  return new THREE.Mesh(geometry, material)
}

function instances(members: MergeMember[]) {
  const mesh = new THREE.InstancedMesh(members[0].geometry, members[0].material, members.length)
  members.forEach((member, i) => mesh.setMatrixAt(i, relative(member)))
  mesh.computeBoundingSphere()
  return mesh
}

/** Reorder just the glass indices as the camera turns. Return to individual
 * draws around the observer so nearby translucent surfaces can interleave. */
function sortPanes(mesh: Mesh, members: MergeMember[]) {
  const index = mesh.geometry.index!.setUsage(THREE.DynamicDrawUsage)
  const original = index.array.slice()
  let offset = 0
  const panes = members.map(({ geometry, matrix, index: part }) => {
    const center = geometry.boundingSphere!.center.clone().applyMatrix4(matrix)
    const start = offset
    offset += part!.count
    return { center, offset: start, start, end: offset, depth: 0 }
  })
  const eye = new THREE.Vector3()
  return (camera: THREE.Camera) => {
    eye.setFromMatrixPosition(camera.matrixWorld)
    const v = camera.matrixWorldInverse.elements
    for (const pane of panes) {
      const { x, y, z } = pane.center
      if (pane.center.distanceToSquared(eye) < 64) return false
      pane.depth = v[2] * x + v[6] * y + v[10] * z
    }
    panes.sort((a, b) => a.depth - b.depth || a.start - b.start)
    let cursor = 0, changed = false
    for (const pane of panes) {
      if (pane.offset !== cursor) {
        pane.offset = cursor
        changed = true
        index.array.set(original.subarray(pane.start, pane.end), cursor)
      }
      cursor += pane.end - pane.start
    }
    if (changed) index.needsUpdate = true
    return true
  }
}

function current(member: MergeMember, root: THREE.Group, mesh: Mesh) {
  const node = member.source
  if (changedMergeMember(member) || node.layers.mask !== 1 || !node.material.visible ||
    node.castShadow !== mesh.castShadow || node.receiveShadow !== mesh.receiveShadow) return false
  for (let p: THREE.Object3D | null = node; p; p = p.parent) {
    if (!p.visible || p.renderOrder) return false
    if (p === root) return true
  }
  return false
}

// A bevel tier switch should never trigger a rebuild of the street's
// roofs, glazing and pack models. Refit only compatible LOD ranges.
function refitLod(batch: DetailBatch) {
  const { mesh, members } = batch
  if (batch.sort || mesh instanceof THREE.InstancedMesh || !members[0].source.userData.buildingPartLod) return
  let count = 0, changed = false
  for (const { source, geometry, material, matrix } of members) {
    if (source.material !== material || source.castShadow !== mesh.castShadow || !source.visible ||
      source.receiveShadow !== mesh.receiveShadow || !source.matrixWorld.equals(matrix) || !source.layers.mask) return
    if (source.geometry !== geometry) {
      if (!eligible(source) || !canJoin(source) || source.geometry.hasAttribute('uv1') !== geometry.hasAttribute('uv1')) return
      changed = true
    }
    count += source.geometry.attributes.position.count
  }
  if (!changed || count > wallVertexLimit) return
  batch.members = members.map(member => mergeMember(member.source))
  origin.setFromMatrixPosition(mesh.matrixWorld)
  mesh.geometry.dispose()
  mesh.geometry = joinedGeometry(batch.members)
}

/** Remaining draws after the wall proxies: bevel LOD, async pack windows,
 * roof trim and foundations. Exports, pick rays and edits use the originals. */
export class BuildingDrawBatches {
  private readonly batches: DetailBatch[] = []
  private readonly hits = new Map<THREE.Mesh, number>()
  private version = -1
  private generation = 0

  constructor(private readonly root: THREE.Group, private readonly group: THREE.Group) {}

  /** Snapshot the remaining layers inside the wall draw. All source layer
   * masks are restored before the first asynchronous merge. */
  prepare() {
    this.clear()
    const version = architectureDetailVersion(this.root)
    // Async replacements can arrive between the frame's transform sweep
    // and shader warmup. Never freeze their pre-attachment world matrices.
    this.root.updateWorldMatrix(true, true)
    const nodes: THREE.Mesh[] = []
    this.root.traverseVisible(node => {
      if (node instanceof THREE.Mesh && node.layers.mask === 1) nodes.push(node)
    })
    return this.build(nodes, version, this.generation)
  }

  private *build(nodes: THREE.Mesh[], version: number, generation: number) {
    const buckets = new Map<string, { instances: boolean; count: number; sources: Mesh[] }>()
    for (const [i, node] of nodes.entries()) {
      if (i % 64 === 0) {
        yield
        if (this.generation !== generation) return
      }
      if (node.userData.archwayHitbox && !Array.isArray(node.material) && !node.material.opacity && !node.material.depthWrite) {
        this.hits.set(node, 1)
        continue
      }
      if (!eligible(node)) continue
      const instance = !node.material.transparent && !!node.userData.ignorePlacement && node.parent?.name !== 'roof'
      if (!instance && !canJoin(node)) continue
      const { geometry: g, material: m } = node
      if (!g.boundingSphere) g.computeBoundingSphere()
      origin.copy(g.boundingSphere!.center).applyMatrix4(node.matrixWorld)
      const span = m.transparent ? 24 : 80
      const key = [Math.floor(origin.x / span), Math.floor(origin.z / span), m.id, +node.castShadow, +node.receiveShadow,
        +g.hasAttribute('uv1'), +!!node.userData.buildingPartLod, instance ? g.id : ''].join('/')
      let bucket = buckets.get(key)
      const count = instance ? 0 : g.attributes.position.count
      if (count > wallVertexLimit) continue
      if (!bucket || bucket.count + count > wallVertexLimit) {
        if (bucket) this.add(bucket.sources, bucket.instances)
        buckets.set(key, bucket = { instances: instance, count: 0, sources: [] })
      }
      bucket.sources.push(node)
      bucket.count += count
    }
    for (const bucket of buckets.values()) {
      yield
      if (this.generation !== generation) return
      this.add(bucket.sources, bucket.instances)
    }
    this.version = version
  }

  private add(sources: Mesh[], shared: boolean) {
    if (sources.length < 2) return
    const members = sources.map(mergeMember)
    origin.setFromMatrixPosition(members[0].matrix)
    const mesh = shared ? instances(members) : joined(members)
    mesh.matrixWorldAutoUpdate = false
    mesh.matrixWorld.makeTranslation(origin)
    mesh.name = 'render-building-detail'
    mesh.raycast = () => {}
    mesh.castShadow = sources[0].castShadow
    mesh.receiveShadow = sources[0].receiveShadow
    mesh.visible = false
    mesh.userData.renderProxy = true
    this.group.add(mesh)
    this.batches.push({ mesh, members, sort: mesh.material.transparent ? sortPanes(mesh, members) : undefined, active: false })
  }

  render(draw: () => void, camera: THREE.Camera) {
    if (this.version !== architectureDetailVersion(this.root)) finishBuild(this.prepare())
    try {
      for (const hit of this.hits.keys()) {
        this.hits.set(hit, hit.layers.mask)
        hit.layers.mask = 0
      }
      for (const batch of this.batches) {
        const { members, mesh } = batch
        if (!members.every(member => current(member, this.root, mesh))) {
          refitLod(batch)
          continue
        }
        if (batch.sort && !batch.sort(camera)) continue
        const original = members[0].material
        if (mesh.material !== original) {
          mesh.material.color.copy(original.color)
          mesh.material.roughness = original.roughness
          mesh.material.bumpScale = original.bumpScale
          mesh.material.normalScale.copy(original.normalScale)
        }
        batch.active = mesh.visible = true
        for (const { source } of members) source.layers.mask = 0
      }
      draw()
    } finally {
      for (const [hit, mask] of this.hits) hit.layers.mask = mask
      for (const batch of this.batches) if (batch.active) {
        batch.active = batch.mesh.visible = false
        for (const { source } of batch.members) source.layers.mask = 1
      }
    }
  }

  clear() {
    this.generation++
    for (const { mesh, members } of this.batches) {
      mesh.removeFromParent()
      if (mesh instanceof THREE.InstancedMesh) mesh.dispose()
      else mesh.geometry.dispose()
      if (mesh.material !== members[0].material) mesh.material.dispose()
    }
    this.hits.clear()
    this.batches.length = 0
    this.version = -1
  }
}
