import * as THREE from 'three'
import type { RenderFeatures, WorldViewV2 } from '@sceneweave/core'
import { createTerrainProvider, hasNonZeroHeightfield } from '@sceneweave/terrain'
import { buildArchitectureSteps, type ThreeThemePack } from './architecture.js'
import { isArchitectureDetail, onArchitectureDetail } from './architecture-details.js'
import { applyBridgeRailPose } from './bridge-railings.js'
import type { BuildSteps } from './build-steps.js'
import type { StackedFloorView3D, SurfaceTextureMode } from './engine.js'
import type { LampShadows } from './lamp-shadows.js'
import { mergePropMeshKey } from './merged-prop-mesh.js'
import { makePackResolver } from './pack-context.js'
import { applyPropRenderFeatures, buildPropNode, type PropNode3D, type ThreeQuality } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { StaticPropBatches } from './static-prop-batches.js'
import { setSurfaceDetailFeatures } from './surface-detail.js'
import { surfaceVisuals } from './surface-visuals.js'
import { buildTerrainSteps, type TerrainScene } from './terrain.js'
import { TransparentFloorBatches } from './transparent-floor-batches.js'
import { WallRenderBatches } from './wall-render-batches.js'

function* mountStackedFloor({ view, relative }: StackedFloorView3D, active: WorldViewV2, pack: ThreeThemePack, tracker: ResourceTracker,
  quality: ThreeQuality, mode: SurfaceTextureMode, lamps?: LampShadows, scope?: object, packs?: ReadonlyMap<string, ThreeThemePack>, features?: RenderFeatures) {
  const resolvePack = makePackResolver(pack, packs)
  const ghost = relative === 'above'
  const floor = new THREE.Group()
  floor.name = 'stacked-floor-' + relative
  floor.userData.floorId = view.floor.id
  const datum = view.floor.elevationMm / 1000
  floor.position.y = (view.floor.elevationMm - active.floor.elevationMm) / 1000
    || (view.floor.index - active.floor.index) * 3 || (ghost ? 3 : -3)
  // The builders emit absolute elevations. Rebase once before placing this floor relative to the active datum.
  const content = new THREE.Group()
  content.position.y = -datum
  floor.add(content)
  const terrainProvider = hasNonZeroHeightfield(view.floor.heightfield) ? createTerrainProvider(view) : undefined
  const terrain = yield* buildTerrainSteps(view, pack, tracker, mode, false, terrainProvider, 'balanced', undefined, undefined, resolvePack, false, { features })
  yield
  const architecture = yield* buildArchitectureSteps({ ...view, buildings: [] }, pack, tracker, mode, terrainProvider, resolvePack)
  content.add(terrain.group, architecture.group)

  const styled = new WeakSet<THREE.Material>()
  const propVariants = new WeakMap<THREE.Material, THREE.Material>()
  const ghostColors = new Map<string, THREE.Material>()
  function floorMaterial(source: THREE.Material, prop: boolean): THREE.Material {
    if (styled.has(source)) return source
    const cached = propVariants.get(source)
    if (cached) return cached
    // Hero instances can share a source material across upper and lower floors in this tracker.
    const material = prop ? tracker.trackMaterial(source.clone()) : source
    if (prop) propVariants.set(source, material)
    // Dimming the colour of an opaque surface is sufficient. Its opacity
    // must stay at one for the viewport's wall and prop batches.
    if (ghost || !lamps || material.transparent) material.opacity = ghost ? 0.28 : 0.92
    if (ghost) {
      material.transparent = true
      material.depthWrite = false
    } else if ('color' in material && material.color instanceof THREE.Color) {
      material.color.multiplyScalar(0.83)
    }
    styled.add(material)
    return material
  }
  function styleObject(node: THREE.Object3D, prop: boolean): void {
    if (!prop && node.userData.privacyMask) return
    if (!prop && isArchitectureDetail(node)) prop = true
    if (node instanceof THREE.Light) node.layers.disableAll()
    if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points || node instanceof THREE.Sprite) {
      if (ghost) node.castShadow = false
      // Untextured vertex-coloured meshes can share a ghost material without
      // losing their individual colours or the depth of each part.
      const key = ghost && prop && node instanceof THREE.Mesh && node.material.vertexColors && mergePropMeshKey(node)
      if (key) {
        node.material = ghostColors.get(key) ?? floorMaterial(node.material, prop)
        ghostColors.set(key, node.material)
      } else node.material = Array.isArray(node.material) ? node.material.map(m => floorMaterial(m, prop)) : floorMaterial(node.material, prop)
    }
    for (const child of node.children) styleObject(child, prop)
  }
  yield
  styleObject(content, false)
  lamps?.attach(content)
  onArchitectureDetail(architecture.group, child => {
    styleObject(child, true)
    lamps?.attach(child)
  })
  const props = new Map<string, PropNode3D>()
  for (const prop of view.props) {
    yield
    // Context floors are unlit by their own props.
    const node = buildPropNode(prop, view, pack, tracker, quality, () => {}, terrainProvider, undefined, scope, packs, features)
    applyBridgeRailPose(node, terrain.bridgeRailPoses.get(prop.id))
    styleObject(node, true)
    lamps?.attach(node)
    // Embedded GLBs and pack models replace their initial representation asynchronously.
    node.addEventListener('childadded', ({ child }) => {
      if (tracker.isDisposed()) return
      styleObject(child, true)
      lamps?.attach(child)
    })
    props.set(prop.id, node)
    content.add(node)
  }
  return { floor, content, architecture, props, terrain,
    applySurface: surfaceVisuals(terrain, architecture.group, view, tracker, undefined, { pack, resolvePack, quality }) }
}

/** Context floors stay outside the editable scene tree. A partially built
 * context is never visible and its resources have a single cancellation path. */
export class StackedFloors {
  readonly group = new THREE.Group()
  readonly tracker = new ResourceTracker()
  readonly bounds = new THREE.Box3()
  readonly terrains: TerrainScene[] = []
  private readonly props: PropNode3D[] = []

  applyFeatures(features: RenderFeatures) {
    applyPropRenderFeatures(this.props, features)
    for (const terrain of this.terrains) {
      terrain.applyRenderFeatures?.(features)
      terrain.setFluidFeatures?.(features, false)
    }
  }

  readonly surfaces: ReturnType<typeof surfaceVisuals>[] = []
  private readonly batches: ({ props: StaticPropBatches; walls: WallRenderBatches } | TransparentFloorBatches)[] = [];

  *build(siblings: readonly StackedFloorView3D[], active: WorldViewV2, pack: ThreeThemePack, quality: ThreeQuality,
    mode: SurfaceTextureMode, lamps?: LampShadows, packs?: ReadonlyMap<string, ThreeThemePack>, features?: RenderFeatures): BuildSteps<void> {
    if (features) setSurfaceDetailFeatures(this.tracker, features)
    this.group.name = 'multi-floor-context'
    this.group.position.y = active.floor.elevationMm / 1000
    this.group.updateMatrixWorld()
    const scope = lamps ? {} : undefined
    for (const sibling of siblings) {
      const { floor, content, architecture, props, terrain, applySurface } = yield* mountStackedFloor(sibling, active, pack, this.tracker,
        quality, mode, lamps, scope, packs, features)
      this.terrains.push(terrain)
      this.props.push(...props.values())
      this.group.add(floor)
      this.surfaces.push(applySurface)
      yield
      this.bounds.expandByObject(floor)
      // Instance matrices already include the floor offsets.
      if (lamps && sibling.relative === 'below' && (props.size || sibling.view.walls.length)) {
        const batches = new StaticPropBatches(content, props, true)
        const walls = new WallRenderBatches(architecture.group, this.tracker)
        this.batches.push({ props: batches, walls })
        batches.group.visible = false
        this.group.add(batches.group, walls.group)
        yield
        yield* batches.prepare()
      } else if (lamps && sibling.relative === 'above' && (props.size >= 256 || sibling.view.walls.length >= 32)) {
        const batches = new TransparentFloorBatches()
        this.batches.push(batches)
        this.group.add(batches.group)
        yield* batches.prepare(props, architecture.group)
      }
    }
  }

  render(draw: () => void) {
    const visit = (index: number): void => {
      const batch = this.batches[index]
      if (!batch) return draw()
      if (batch instanceof TransparentFloorBatches) return batch.render(() => visit(index + 1))
      const { props, walls } = batch
      props.group.visible = true
      try {
        props.renderStable(() => walls.render(() => visit(index + 1), true, true))
      } finally { props.group.visible = false }
    }
    visit(0)
  }

  dispose(retire?: (tracker: ResourceTracker) => void) {
    this.group.removeFromParent()
    for (const batch of this.batches) {
      if (batch instanceof TransparentFloorBatches) batch.dispose()
      else {
        batch.props.dispose(this.tracker)
        batch.walls.dispose(this.tracker)
      }
    }
    if (retire) retire(this.tracker)
    else this.tracker.disposeAll()
  }
}
