import type { RenderFeatures } from '@sceneweave/core'
import type { RenderCamera } from './render-camera.js'
import * as THREE from 'three'
import { resolveVisuals, type SpatialQueryV2, type WorldViewV2 } from '@sceneweave/core'
import { mapLight } from '@sceneweave/terrain'
import type { ArchitectureScene, ThreeThemePack } from './architecture.js'
import type { BuildSteps } from './build-steps.js'
import { setEdgeEcologyFrame, type EdgeEcologyFrameV3 } from './edge-ecology-frame.js'
import type { EffectFrame } from './effect-frame.js'
import type { SurfaceTextureMode } from './engine.js'
import type { EnvironmentAtlas } from './environment-atlas.js'
import type { LightSource } from './floor-lights.js'
import { disposeFloor, floorRenderRoots, mountFloor, playableBounds, type MountedSurfaces, type ResidentFloor } from './floor-mount.js'
import type { LampShadows } from './lamp-shadows.js'
import type { PropNode3D, ThreeQuality } from './prop-adapter.js'
import type { StaticPropBatches } from './static-prop-batches.js'
import { ResourceTracker } from './resource-tracker.js'
import { setSurfaceDetailFrame } from './surface-detail.js'
import type { TerrainScene } from './terrain.js'

type Visuals = ReturnType<typeof resolveVisuals>

/** Drop engine-wide state before parking the active floor, including references
 * to sibling lists and the light pool. Optional fields also need to be cleared. */
function floorResources(layer: ResidentFloor): ResidentFloor {
  const { view, group, tracker, surfaces, props, trees, treeShadow, grassPositions,
    batches, overview, resourceScope, replacedProps, staticBounds, propShadowBounds } = layer
  return { view, group, tracker, surfaces, props, trees, treeShadow, grassPositions,
    batches, overview, resourceScope, replacedProps, staticBounds, propShadowBounds }
}

/** The active storey owns the atmosphere, light pool, privacy volumes and
 * enclosure union. Siblings retain absolute coordinates and authored PBR
 * materials. Proxies are visible only inside render(), never in a GLB. */
export class WorldComposition {
  readonly group = new THREE.Group()
  readonly tracker = new ResourceTracker()
  private readonly siblingBounds = new THREE.Box3()
  private boundsDirty = false
  readonly architectures: ArchitectureScene[] = []
  readonly terrains: TerrainScene[] = []
  readonly surfaces: MountedSurfaces[] = []
  readonly lights: LightSource[] = []
  propCount = 0
  revision = 0

  private readonly layers: ResidentFloor[] = []
  get residentFloors(): readonly ResidentFloor[] { return this.layers }
  labelFloors: {view: WorldViewV2; architecture: ArchitectureScene; terrainProvider: MountedSurfaces['terrainProvider']}[] = []
  canopyFloors: { view: WorldViewV2; props: ReadonlyMap<string, PropNode3D>; batches: StaticPropBatches }[] = []
  private readonly breeze = new THREE.Vector2()
  private readonly sun = new THREE.Vector3()
  private camera?: RenderCamera
  private frame?: EffectFrame
  private sway = 0
  private started = false
  private retired = false
  private defaults?: Visuals

  constructor() {
    this.group.name = 'world-floors'
    this.group.visible = false
  }

  // A floor activation only changes which layer owns the editor. The full
  // world's extent is unchanged. Resolve the new sibling-only extent lazily
  // if an edit actually needs to refit the active layer against it.
  get bounds(): THREE.Box3 {
    if (this.boundsDirty) {
      this.siblingBounds.makeEmpty()
      for (const { view, group, surfaces, staticBounds } of this.layers) {
        this.siblingBounds.union(playableBounds(view, group, surfaces.terrain, staticBounds))
      }
      this.boundsDirty = false
    }
    return this.siblingBounds
  }

  *build(views: readonly WorldViewV2[], pack: ThreeThemePack, quality: ThreeQuality, mode: SurfaceTextureMode,
    lamps?: LampShadows, packs?: ReadonlyMap<string, ThreeThemePack>, staticExport = false,
    rasters?: ReadonlyMap<string, MountedSurfaces['terrain']['naturalPixels']>,
    queuePrograms?: (samples: THREE.Group) => void, queueRockMaps?: (tracker: ResourceTracker) => void, features?: RenderFeatures): BuildSteps<void> {
    if (this.started || this.retired) throw new Error('整景楼层需要新的装载容器。')
    this.started = true
    let complete = false
    try {
      const ids = new Set<string>()
      for (const view of views) {
        if (view.sourceId !== views[0].sourceId || view.audience !== views[0].audience || ids.has(view.floor.id)) {
          throw new Error('整景只能合成同一工程、同一受众的不同楼层。')
        }
        ids.add(view.floor.id)
      }
      for (const view of views) {
        this.defaults ??= resolveVisuals(view.environment)
        const floor = yield* mountFloor(view, pack, quality, mode, this.lights, {
          lampShadows: lamps, packs, staticExport, interactive: !staticExport, sharedMasks: true, previous: rasters?.get(view.floor.id),
          queuePrograms, queueRockMaps, features,
        })
        this.layers.push(floor)
        this.park(floor)
        yield
      }
      this.reindex()
      this.group.updateMatrixWorld(true)
      this.group.visible = true
      complete = true
    } finally {
      if (!complete) this.dispose()
    }
  }

  private park(floor: ResidentFloor) {
    const { group, surfaces, batches, overview, view } = floor
    group.name = 'world-floor'
    group.userData.floorId = view.floor.id
    surfaces.architecture.applyRoofMode('exterior', this.sun, 1)
    surfaces.terrain.setFluidDebug('surface')
    surfaces.terrain.setFluidDecorations(true)
    const bulbs = group.userData.lightProxyGroup as THREE.Group | undefined
    if (bulbs) bulbs.visible = false
    for (const proxy of [batches.group, surfaces.wallBatches.group, overview?.group]) {
      if (!proxy) continue
      proxy.visible = false
      proxy.userData.exportExclude = proxy.userData.ignorePlacement = true
    }
    this.group.add(...floorRenderRoots(floor))
  }

  private reindex() {
    this.boundsDirty = true
    this.architectures.length = this.terrains.length = this.surfaces.length = this.propCount = 0
    this.labelFloors = this.layers.map(layer => {
      const { view, surfaces, props } = layer
      this.propCount += props.size
      this.architectures.push(surfaces.architecture)
      this.terrains.push(surfaces.terrain)
      this.surfaces.push(surfaces)
      return { view, architecture: surfaces.architecture, terrainProvider: surfaces.terrainProvider }
    })
    this.canopyFloors = this.layers.map(({ view, props, batches }) => ({ view, props, batches }))
  }

  /** Exchange editable roots without cloning meshes, disposing resources or
   * changing the order of the remaining authored floors. */
  activate(active: ResidentFloor, view: WorldViewV2, siblings: WorldViewV2[], scene: THREE.Scene) {
    const next = this.layers.find(l => l.view.floor.id === view.floor.id)
    if (!next || next.view.audience !== view.audience || next.view.sourceId !== view.sourceId
      || active.view.sourceId !== view.sourceId || active.view.audience !== view.audience) return false
    const prior = floorResources(active)
    const order = new Map(this.layers.map(layer => [layer.view.floor.id, layer]))
    order.set(prior.view.floor.id, prior)
    if (siblings.length !== this.layers.length || siblings.some(v => !order.has(v.floor.id)
      || v.floor.id === view.floor.id || v.audience !== view.audience || v.sourceId !== view.sourceId)) return false
    for (const child of [...prior.group.children]) {
      if (child.name === 'enclosures' || child.name === 'world-medium' || child.userData.privacyMask) next.group.add(child)
    }
    this.park(prior)
    scene.add(...floorRenderRoots(next))
    next.batches.group.visible = next.surfaces.wallBatches.group.visible = true
    Object.assign(active, next, { view })
    this.layers.splice(0, this.layers.length, ...siblings.map(v => order.get(v.floor.id)!))
    this.syncProjection(siblings)
    this.reindex()
    this.revision++
    return true
  }

  *resourceTrackers(): Iterable<ResourceTracker> {
    yield this.tracker
    for (const { tracker, surfaces } of this.layers) yield* [tracker, surfaces.tracker, surfaces.structureTracker]
  }

  get hasReplacements() {
    return this.layers.some(layer => layer.replacedProps.length > 0)
  }

  stats() {
    const total = { geometries: 0, materials: 0, textures: 0 }
    for (const tracker of this.resourceTrackers()) {
      const { geometries, materials, textures } = tracker.getStats()
      total.geometries += geometries
      total.materials += materials
      total.textures += textures
    }
    return total
  }

  collectTreeSources(target: THREE.Mesh[]) {
    for (const layer of this.layers) layer.trees.collectSources(target)
  }

  syncProjection(views: readonly WorldViewV2[]) {
    this.layers.forEach((layer, i) => {
      const view = views[i]
      layer.view = view
      if (this.labelFloors[i]) this.labelFloors[i].view = view
      if (this.canopyFloors[i]) this.canopyFloors[i].view = view
      layer.surfaces.terrain.grass?.setSpatialShelter(view)
    })
  }

  updateEdgeEcology(frame: EdgeEcologyFrameV3): number {
    if (this.retired || !this.group.visible) return 0
    let maxSwayMm = 0
    for (const { group, surfaces: { terrain, tracker } } of this.layers) {
      const ecology = terrain.edgeEcology
      if (!group.visible || !terrain.group.visible || !ecology?.group?.visible || !ecology.hasWindMotion) continue
      setEdgeEcologyFrame(tracker, frame)
      maxSwayMm = Math.max(maxSwayMm, ecology.maxSwayMm)
    }
    return maxSwayMm
  }

  update(camera: RenderCamera, effect: EffectFrame, wind: THREE.Vector2, sway: number,
    atlas: EnvironmentAtlas, query: SpatialQueryV2, dt: number, visuals = this.defaults, sunDirection?: THREE.Vector3) {
    const view = this.layers[0]?.view
    if (!view || !visuals || this.retired) return
    this.camera = camera
    this.frame = effect
    this.breeze.copy(wind)
    this.sway = sway
    if (sunDirection) this.sun.copy(sunDirection)
    else {
      const sun = mapLight(view.environment, visuals.light)
      this.sun.set(sun.x, sun.y, sun.z)
    }
    const rate = visuals.motion.props / 100
    for (const layer of this.layers) {
      if (!layer.group.visible) continue
      const { trees, props, surfaces: { terrain, architecture, tracker, structureTracker } } = layer
      if (layer.replacedProps.length) {
        this.boundsDirty = true
        this.revision++
      }
      layer.treeShadow.update(visuals.light.canopy, this.sun, wind, sway, effect.elapsed, atlas, view.enclosures,
        view.environment.globalWaterLevelMm)
      setSurfaceDetailFrame(layer.tracker, effect, visuals.surface)
      setSurfaceDetailFrame(tracker, effect, visuals.surface)
      setSurfaceDetailFrame(structureTracker, effect, visuals.surface)
      trees.spatial = query
      trees.local = atlas.field
      terrain.grass?.update(camera, effect.elapsed, wind, atlas, effect)
      if (dt || effect.features?.motion !== 'off') architecture.updateWind(effect.elapsed, wind, sway, query)
      if (dt || !effect.features) for (const node of props.values()) for (const animate of node.userData.animators) animate(effect.elapsed * rate, dt * rate)
    }
  }

  render(draw: () => void): void {
    const { camera, frame } = this
    if (this.retired || !this.group.visible || frame?.purpose === 'export') return draw()
    const viewport = camera && frame && frame.purpose === 'viewport' ? { camera, viewportHeight: frame.heightPx } : undefined
    const visit = (i: number): void => {
      const layer = this.layers[i]
      if (!layer) return draw()
      if (!layer.group.visible) return visit(i + 1)
      const { batches: props, surfaces: { wallBatches: walls }, trees, overview } = layer
      const next = () => visit(i + 1)
      const drawWalls = () => walls.render(next, true, true, viewport)
      walls.group.visible = true
      try {
        if (viewport && overview?.renderIfDistant(viewport.camera, viewport.viewportHeight, drawWalls, frame?.features?.detail.treeOverview)) return
        props.group.visible = true
        const renderProps = () => props.renderStable(() => {
          props.updateEmissiveParts()
          drawWalls()
        })
        if (camera && frame) trees.render(props, camera, this.breeze, this.sway, frame.elapsed, renderProps)
        else renderProps()
      } finally {
        props.group.visible = walls.group.visible = false
      }
    }
    visit(0)
    for (const { replacedProps, tracker, group } of this.layers) {
      if (replacedProps.length) tracker.disposeDetached(replacedProps.splice(0), group)
    }
  }

  dispose(retire?: (tracker: ResourceTracker) => void) {
    if (this.retired) return
    this.retired = true
    this.group.visible = false
    this.group.removeFromParent()
    for (const layer of this.layers) disposeFloor(layer, retire)
    this.labelFloors = []
    this.canopyFloors = []
    this.layers.length = this.architectures.length = this.terrains.length = this.surfaces.length = 0
    this.siblingBounds.makeEmpty()
    this.lights.length = this.propCount = 0
    this.group.clear()
    if (retire) retire(this.tracker)
    else this.tracker.disposeAll()
  }
}
