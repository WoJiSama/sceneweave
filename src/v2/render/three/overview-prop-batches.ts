import type { RenderCamera } from './render-camera.js'
import * as THREE from 'three'
import { plainLampShader } from './lamp-shadows.js'
import { TreeShadowDepth } from './tree-shadow.js'
import type { PropV2, RenderFeatures } from '@sceneweave/core'
import type { ThreeThemePack } from './architecture.js'
import { canInstance } from './instance-transform.js'
import type { PackResolver } from './pack-context.js'
import type { PropNode3D } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { isInstancedSurfaceDetailMaterial } from './surface-detail.js'

type OverviewModels = ThreeThemePack['overviewModels']
type Source = {
  node: PropNode3D
  key: string
  bucketKey: string
  models: NonNullable<OverviewModels>
  width: number
  height: number
  depth: number
  firstChild?: THREE.Object3D
  childCount?: number
  drawFlags?: number
}
type Layout = {
  sources: Source[]
  poses: Float64Array
  bounds: THREE.Box3
  maxDiameter: number
  rootMatrix: THREE.Matrix4
}
type Plan = { resources: ResourceTracker; omitted: Set<THREE.Object3D> }
type Template = THREE.Mesh<THREE.BufferGeometry, THREE.Material>

const enterPixels = 24
const exitPixels = 30
const poseSize = 10
const { onBeforeRender, onAfterRender, onBeforeShadow, onAfterShadow } = THREE.Object3D.prototype

function isSourceRoot(node: PropNode3D, root: THREE.Group): boolean {
  return node.parent === root && node.visible && node.layers.mask === 1 && node.renderOrder === 0
    && node.matrixAutoUpdate && node.matrixWorldAutoUpdate && node.userData.animators.length === 0
}

function emitsLight(material: THREE.Material): boolean {
  const { emissive, emissiveMap, emissiveIntensity } = material as THREE.MeshStandardMaterial
  return emissiveIntensity > 0 && (Boolean(emissiveMap) || Boolean(emissive && (emissive.r || emissive.g || emissive.b)))
}

function usesCustomMaterial(material: THREE.Material): boolean {
  return material instanceof THREE.ShaderMaterial || !(plainLampShader(material) || isInstancedSurfaceDetailMaterial(material))
    || material.onBeforeRender !== THREE.Material.prototype.onBeforeRender
}

function requiresOriginalDraw(material: THREE.Material): boolean {
  return !material.visible || !material.depthTest || !material.colorWrite || material.stencilWrite || Boolean(material.clippingPlanes?.length)
    || emitsLight(material) || usesCustomMaterial(material)
}

function drawFlags(node: PropNode3D): number | undefined {
  let found = false, valid = true, casts = false, receives = false
  node.traverseVisible(child => {
    if (child.layers.mask !== 1 || child.renderOrder !== 0) valid = false
    if (child instanceof THREE.Mesh) {
      found = true
      casts ||= child.castShadow
      receives ||= child.receiveShadow
      const materials = Array.isArray(child.material) ? child.material : [child.material]
      if (Object.getPrototypeOf(child) !== THREE.Mesh.prototype || child.morphTargetInfluences
        || !child.frustumCulled || (child.customDepthMaterial && !(child.customDepthMaterial instanceof TreeShadowDepth)) || child.customDistanceMaterial || materials.some(requiresOriginalDraw)
        || child.onBeforeRender !== onBeforeRender || child.onAfterRender !== onAfterRender
        || child.onBeforeShadow !== onBeforeShadow || child.onAfterShadow !== onAfterShadow) valid = false
    } else if (!(child instanceof THREE.Group || child.type === 'Object3D')) valid = false
  })
  if (valid && found) return Number(casts) * 2 + Number(receives)
}

function readDrawState(source: Source): number | undefined {
  source.firstChild = source.node.children[0]
  source.childCount = source.node.children.length
  source.drawFlags = drawFlags(source.node)
  return source.drawFlags
}

function isOverviewTemplate(object: THREE.Object3D): object is Template {
  if (Object.getPrototypeOf(object) !== THREE.Mesh.prototype || !(object instanceof THREE.Mesh)
    || object.children.length || object.position.lengthSq() || object.quaternion.x || object.quaternion.y || object.quaternion.z
    || object.scale.x !== 1 || object.scale.y !== 1 || object.scale.z !== 1
    || Array.isArray(object.material) || object.geometry instanceof THREE.InstancedBufferGeometry
    || !object.geometry.hasAttribute('position') || !object.geometry.hasAttribute('color')) return false
  const { material } = object
  return material.vertexColors && !material.transparent && material.opacity === 1
    && !Object.values(material).some(value => value instanceof THREE.Texture) && !requiresOriginalDraw(material)
}

function projectedDiameter(layout: Layout, camera: RenderCamera, viewportHeight: number): number {
  const { bounds: { min, max }, maxDiameter } = layout
  const view = camera.matrixWorldInverse.elements
  const nearest = -(view[2] * (view[2] < 0 ? min.x : max.x)
    + view[6] * (view[6] < 0 ? min.y : max.y) + view[10] * (view[10] < 0 ? min.z : max.z) + view[14])
  if (!(nearest > camera.near)) return Infinity
  const projection = camera.projectionMatrix.elements
  if (camera instanceof THREE.OrthographicCamera) return maxDiameter * Math.abs(projection[5]) * viewportHeight / 2
  // The near edge of the entire layout controls the swap. Account for perspective at the screen edge.
  const screenEdge = Math.hypot(1, (1 + Math.abs(projection[8])) / projection[0], (1 + Math.abs(projection[9])) / projection[5])
  return maxDiameter * Math.abs(projection[5]) * viewportHeight * screenEdge / (2 * nearest)
}

/** Interactive render proxies for a floor whose props all fit the overview. */
export class OverviewPropBatches {
  readonly group = new THREE.Group()
  private layout?: Layout | null
  private plan?: Plan | null
  private distant = false
  private invalid = false

  constructor(
    private readonly root: THREE.Group,
    private definitions: readonly PropV2[],
    private readonly props: ReadonlyMap<string, PropNode3D>,
    private readonly models?: OverviewModels,
    private readonly excluded?: ReadonlySet<THREE.Object3D>,
    private readonly resolvePack?: PackResolver,
  ) {
    this.group.name = 'overview-prop-batches'
    this.group.matrixWorldAutoUpdate = false
    this.group.visible = false
  }

  /** Refit after a validated translation. A preview can use the old plan again
   * on cancel because matchesLayout checks the live transforms before drawing. */
  refit(definitions: readonly PropV2[]): void {
    this.definitions = definitions
    this.layout = undefined
    this.releasePlan()
  }

  /** A hand-placed prop without a generation seed always uses its own mesh.
   * Keep the existing woodland instances when only these exceptions change. */
  keepAfterStamp(definitions: readonly PropV2[]): boolean {
    if (this.invalid || !this.layout || this.props.size !== definitions.length) return false
    const previous = this.definitions
    const count = Math.min(previous.length, definitions.length)
    for (let i = 0; i < count; i++) if (previous[i] !== definitions[i]) return false
    const longer = definitions.length > previous.length ? definitions : previous
    for (let i = count; i < longer.length; i++) if (longer[i].modelSeed !== undefined) return false
    const included = this.plan?.omitted.size ?? this.layout.sources.length
    if (!this.hasEnoughSources(included, definitions.length)) return false
    this.definitions = definitions
    return true
  }

  /** Unknown changes to the original models require a fresh mount. */
  invalidate(): void {
    this.invalid = true
    this.refit(this.definitions)
  }

  dispose(): void {
    this.invalidate()
    this.group.removeFromParent()
  }

  /** Run the interactive draw with simplified props when every source is small enough on screen. */
  renderIfDistant(camera: RenderCamera, viewportHeight: number, draw: () => void,
    treeOverview: RenderFeatures['detail']['treeOverview'] = 'standard'): boolean {
    if (treeOverview === 'off') {
      if (this.plan !== undefined) this.releasePlan()
      this.distant = false
      return false
    }
    if (this.invalid || (!this.models && !this.resolvePack) || !(viewportHeight > 0) || !Number.isFinite(viewportHeight)
      || !this.group.parent || !this.root.visible || this.root.renderOrder !== 0) return false
    if (this.layout === undefined) this.layout = this.collectLayout()
    if (!this.layout) return false
    camera.updateWorldMatrix(true, false)
    const scale = treeOverview === 'aggressive' ? 1.6 : 1
    const limit = (this.distant ? exitPixels : enterPixels) * scale
    this.distant = projectedDiameter(this.layout, camera, viewportHeight) <= limit
    if (!this.distant) return false

    this.root.updateWorldMatrix(true, false)
    if (!this.layout.rootMatrix.equals(this.root.matrixWorld) || !this.matchesLayout(this.layout)) return false
    if (this.plan === undefined) this.plan = this.buildPlan(this.layout)
    if (!this.plan) return false
    const { omitted } = this.plan
    const children = this.root.children
    this.root.children = children.filter(child => !omitted.has(child))
    this.group.visible = true
    try {
      draw()
    } finally {
      this.group.visible = false
      this.root.children = children
    }
    return true
  }

  private releasePlan(): void {
    this.plan?.resources.disposeAll()
    this.plan = undefined
    this.group.clear()
  }

  private hasEnoughSources(count: number, props = this.definitions.length): boolean {
    return count > 0 && props - count <= Math.min(32, Math.floor(props * 0.1))
  }

  private collectLayout(): Layout | null {
    if (!this.definitions.length || this.definitions.length !== this.props.size) return null
    this.root.updateWorldMatrix(true, false)
    const rootMatrix = this.root.matrixWorld.clone()
    const bounds = new THREE.Box3()
    const memberBounds = new THREE.Box3()
    const sources: Source[] = []
    const poses = new Float64Array(this.definitions.length * poseSize)
    let maxDiameter = 0
    for (const prop of this.definitions) {
      if (prop.modelSeed === undefined || prop.modelAssetId || prop.packAssetId || prop.textureAssetId || prop.sideTextureAssetId
        || prop.token || prop.tint || prop.glow) continue
      const node = this.props.get(prop.id)
      if (!node || this.excluded?.has(node) || !isSourceRoot(node, this.root)) continue
      const effectivePack = this.resolvePack?.(prop.packId)
      const models = effectivePack ? effectivePack.overviewModels : this.models
      if (!models) continue
      const key = models.key(prop)
      if (key === undefined) continue
      const width = prop.sizeMm.width / 1000, height = prop.sizeMm.height / 1000, depth = prop.sizeMm.depth / 1000
      if (!(width > 0 && height > 0 && depth > 0) || !Number.isFinite(width + height + depth)) continue
      node.updateWorldMatrix(false, false)
      if (!canInstance(node.matrixWorld)) continue
      memberBounds.min.set(-width / 2, 0, -depth / 2)
      memberBounds.max.set(width / 2, height, depth / 2)
      bounds.union(memberBounds.applyMatrix4(node.matrixWorld))
      maxDiameter = Math.max(maxDiameter, Math.hypot(width, height, depth) * node.matrixWorld.getMaxScaleOnAxis())
      const offset = sources.length * poseSize
      node.position.toArray(poses, offset)
      node.quaternion.toArray(poses, offset + 3)
      node.scale.toArray(poses, offset + 7)
      const bucketKey = effectivePack ? `${effectivePack.id}::${key}` : key
      sources.push({ node, key, bucketKey, models, width, height, depth })
    }
    return this.hasEnoughSources(sources.length) ? { sources, poses, bounds, maxDiameter, rootMatrix } : null
  }

  private matchesLayout({ sources, poses }: Layout): boolean {
    for (let i = 0; i < sources.length; i++) {
      const source = sources[i]
      const { node } = source
      const { position, quaternion, scale } = node
      const offset = i * poseSize
      if (!isSourceRoot(node, this.root)
        || position.x !== poses[offset] || position.y !== poses[offset + 1] || position.z !== poses[offset + 2]
        || quaternion.x !== poses[offset + 3] || quaternion.y !== poses[offset + 4]
        || quaternion.z !== poses[offset + 5] || quaternion.w !== poses[offset + 6]
        || scale.x !== poses[offset + 7] || scale.y !== poses[offset + 8] || scale.z !== poses[offset + 9]) return false
      if (source.childCount !== undefined && (source.childCount !== node.children.length || source.firstChild !== node.children[0])) {
        const previous = source.drawFlags
        if (readDrawState(source) !== previous && this.plan !== undefined) this.releasePlan()
      }
    }
    return true
  }

  private buildPlan({ sources, bounds }: Layout): Plan | null {
    const buckets = new Map<string, Map<number, Source[]>>()
    const omitted = new Set<THREE.Object3D>()
    for (const source of sources) {
      const flags = readDrawState(source)
      if (flags === undefined) continue
      omitted.add(source.node)
      let styles = buckets.get(source.bucketKey)
      if (!styles) { styles = new Map(); buckets.set(source.bucketKey, styles) }
      const members = styles.get(flags)
      if (members) members.push(source)
      else styles.set(flags, [source])
    }
    if (!this.hasEnoughSources(omitted.size)) return null

    const resources = new ResourceTracker()
    const origin = bounds.getCenter(new THREE.Vector3())
    const size = new THREE.Vector3(), position = new THREE.Vector3(), matrix = new THREE.Matrix4()
    let complete = false
    try {
      for (const styles of buckets.values()) {
        const first = styles.values().next().value?.[0]
        if (!first) return null
        const template = first.models.build(THREE, first.key)
        if (!template) return null
        resources.trackObject(template)
        if (!isOverviewTemplate(template)) return null
        for (const [flags, members] of styles) {
          const mesh = resources.trackObject(new THREE.InstancedMesh(template.geometry, template.material, members.length))
          mesh.name = 'overview-prop-instances'
          mesh.castShadow = Boolean(flags & 2)
          members[0].node.traverse(part => {
            if (part.customDepthMaterial instanceof TreeShadowDepth) mesh.customDepthMaterial = part.customDepthMaterial.overview
          })
          mesh.receiveShadow = Boolean(flags & 1)
          mesh.matrixWorldAutoUpdate = false
          mesh.matrixWorld.makeTranslation(origin)
          mesh.raycast = () => {}
          members.forEach(({ node, width, height, depth }, index) => {
            matrix.copy(node.matrixWorld).scale(size.set(width, height, depth))
            matrix.setPosition(position.setFromMatrixPosition(matrix).sub(origin))
            mesh.setMatrixAt(index, matrix)
          })
          mesh.computeBoundingSphere()
          this.group.add(mesh)
        }
      }
      complete = true
      return { resources, omitted }
    } catch {
      return null
    } finally {
      if (!complete) {
        resources.disposeAll()
        this.group.clear()
      }
    }
  }
}
