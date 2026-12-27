import type { RenderFeatures } from '@sceneweave/core'
import * as THREE from 'three'
import { resolveVisuals, type EnvironmentV2, type SpatialQueryV2, type WorldViewV2 } from '@sceneweave/core'
import { createTerrainProvider, groundRain, hasNonZeroHeightfield, hasSpatialGround, isWindTree,
  rainFieldSteps, sameRainField, type TerrainProviderV2 } from '@sceneweave/terrain'
import { buildArchitectureSteps, type ArchitectureScene, type ThreeThemePack } from './architecture.js'
import { onArchitectureDetail } from './architecture-details.js'
import { cancelBuild, type BuildSteps } from './build-steps.js'
import { buildThreeDecalLayer } from './decal-layer.js'
import type { SurfaceTextureMode } from './engine.js'
import { collectFloorLights, createProp, type LightSource } from './floor-lights.js'
import { requiresResolvedAlpha } from './indirect-capture.js'
import { plainLampShader, type LampShadows } from './lamp-shadows.js'
import { OverviewPropBatches } from './overview-prop-batches.js'
import { makePackResolver, type PackResolver } from './pack-context.js'
import { waitingForPackLayers } from './pack-layers.js'
import type { PropNode3D, ThreeQuality } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { StaticPropBatches } from './static-prop-batches.js'
import { isInstancedSurfaceDetailMaterial, setSurfaceDetailFeatures } from './surface-detail.js'
import { surfaceVisualSteps, type surfaceVisuals } from './surface-visuals.js'
import { buildTerrainSteps, setFluidShelterSteps, type TerrainMeshCache, type TerrainScene } from './terrain.js'
import { TreeShadowDepth } from './tree-shadow.js'
import { TreeWind } from './tree-wind.js'
import { WallRenderBatches } from './wall-render-batches.js'

export const largeViewPropCount = 128
export const largeShadowMapSpanMm = 96_000

export interface MountedArchitecture {
  architecture: ArchitectureScene
  wallBatches: WallRenderBatches
  structureTracker: ResourceTracker
  applyArchitecture: ReturnType<typeof surfaceVisuals>
}
export interface MountedSurfaces extends MountedArchitecture {
  applySurface: ReturnType<typeof surfaceVisuals>
  tracker: ResourceTracker
  terrain: TerrainScene
  stageMode: NonNullable<EnvironmentV2['stageMode']>
  terrainProvider?: TerrainProviderV2
}

/** Complete editable resources for one storey. Only the role changes when a
 * camera moves to another storey. The resource owners travel with the layer. */
export interface ResidentFloor {
  group: THREE.Group
  tracker: ResourceTracker
  view: WorldViewV2
  surfaces: MountedSurfaces
  decalLayer?: ReturnType<typeof buildThreeDecalLayer>
  props: Map<string, PropNode3D>
  trees: TreeWind
  treeShadow: TreeShadowDepth
  grassPositions?: Map<string, THREE.Vector3>
  batches: StaticPropBatches
  overview?: OverviewPropBatches
  resourceScope?: object
  replacedProps: THREE.Object3D[]
  staticBounds?: StaticBounds
  propShadowBounds?: THREE.Box3
}

/** Roots can be siblings in the scene because the draw batches are scoped. */
export function floorRenderRoots({ group, surfaces, batches, overview }: ResidentFloor): THREE.Object3D[] {
  const nodes = [group, batches.group, surfaces.wallBatches.group]
  if (overview) nodes.push(overview.group)
  const grass = surfaces.terrain.grass?.group
  if (grass && grass.parent !== surfaces.terrain.group) nodes.push(grass)
  return nodes
}

export function* mountArchitecture(view: WorldViewV2, pack: ThreeThemePack, mode: SurfaceTextureMode, terrainProvider?: TerrainProviderV2,
  resolvePack?: PackResolver, structureTracker = new ResourceTracker(), features?: RenderFeatures): BuildSteps<MountedArchitecture> {
  let complete = false
  try {
    if (features) setSurfaceDetailFeatures(structureTracker, features)
    const architecture = yield* buildArchitectureSteps(view, pack, structureTracker, mode, terrainProvider, resolvePack)
    yield
    const applyArchitecture = yield* surfaceVisualSteps(undefined, architecture.group, view, structureTracker, undefined, { pack, resolvePack })
    yield
    const wallBatches = yield* WallRenderBatches.prepare(architecture.group, structureTracker)
    complete = true
    return { structureTracker, architecture, wallBatches, applyArchitecture }
  } finally {
    if (!complete) structureTracker.disposeAll()
  }
}

export function disposeArchitecture(surfaces: MountedArchitecture) {
  surfaces.wallBatches.dispose()
  surfaces.structureTracker.disposeAll()
}

export function* mountSurfaces(view: WorldViewV2, pack: ThreeThemePack, mode: SurfaceTextureMode, quality: ThreeQuality, meshes: TerrainMeshCache | undefined,
  previous?: TerrainScene['naturalPixels'], reuse?: MountedArchitecture, packs?: ReadonlyMap<string, ThreeThemePack>,
  staticExport = false, sharedMasks = false, features?: RenderFeatures): BuildSteps<MountedSurfaces> {
  const resolvePack = makePackResolver(pack, packs)
  const tracker = new ResourceTracker()
  let structure = reuse
  let installed = false
  try {
    if (features && !staticExport) setSurfaceDetailFeatures(tracker, features)
    const terrainProvider = hasSpatialGround(view) || hasNonZeroHeightfield(view.floor.heightfield) ? createTerrainProvider(view) : undefined
    const ground = buildTerrainSteps(view, pack, tracker, mode, !!meshes, terrainProvider, quality, meshes, previous, resolvePack, true, { staticExport, features })
    const architecture = !structure && mountArchitecture(sharedMasks ? { ...view, privacyVolumes: [] } : view, pack, mode, terrainProvider, resolvePack, undefined, staticExport ? undefined : features)
    let terrain: TerrainScene
    try {
      // Spend time waiting for numeric work on independent architecture.
      // Keep the same assembly order and always join before shelter or bounds.
      let step = ground.next()
      while (!step.done) {
        if (step.value === 'frame' && architecture && !structure) {
          const part = architecture.next()
          if (part.done) structure = part.value
          step = ground.next(yield)
        } else step = ground.next(yield step.value)
      }
      terrain = step.value
      yield
      if (!structure && architecture) structure = yield* architecture
    } finally {
      cancelBuild(ground)
      if (architecture && !structure) cancelBuild(architecture)
    }
    if (!structure) throw new Error('Missing architecture')
    yield
    // Roof clipping for rain remains in force when the GM peels back a roof.
    yield* setFluidShelterSteps(terrain, structure.architecture.roofShelter)
    const wet = groundRain(view.environment.weather) > 0 || resolveVisuals(view.environment).surface.drying < 100
    if (wet && meshes && (!meshes.rain || !sameRainField(meshes.rain.view, view))) {
      meshes.rain = { view, field: yield* rainFieldSteps(view) }
    }
    const applySurface = yield* surfaceVisualSteps(terrain, undefined, view, tracker, wet ? meshes?.rain?.field : undefined, { pack, resolvePack, quality })
    installed = true
    return {
      tracker, terrain, terrainProvider, stageMode: view.environment.stageMode ?? 'plinth', applySurface,
      architecture: structure.architecture, wallBatches: structure.wallBatches, structureTracker: structure.structureTracker,
      applyArchitecture: structure.applyArchitecture,
    }
  } finally {
    if (!installed) {
      if (structure && !reuse) disposeArchitecture(structure)
      tracker.disposeAll()
    }
  }
}

type StaticBounds = WeakMap<THREE.Object3D, { matrix: THREE.Matrix4; box: THREE.Box3; model?: THREE.Object3D; count: number }>

/** Keep the exact per-model box. A single stamp should not traverse the
 * meshes of thousands of unmodified neighbours when refitting the sun. */
function propBox(cache: StaticBounds, node: THREE.Object3D) {
  node.updateWorldMatrix(false, false)
  const entry = cache.get(node)
  const model = node.children[0], count = node.children.length
  if (entry && entry.model === model && entry.count === count && entry.matrix.equals(node.matrixWorld)) return entry.box
  const box = new THREE.Box3().setFromObject(node)
  cache.set(node, { box, matrix: node.matrixWorld.clone(), model, count })
  return box
}

export function playableBounds(view: WorldViewV2, group: THREE.Group, terrain: TerrainScene, cache?: StaticBounds,
  unbatched?: ReadonlySet<THREE.Object3D>, exclude?: (object: THREE.Object3D) => boolean): THREE.Box3 {
  const { x, y, width, height } = view.boundsMm
  const datum = view.floor.elevationMm / 1000
  const bounds = new THREE.Box3(new THREE.Vector3(x / 1000, datum, y / 1000), new THREE.Vector3((x + width) / 1000, datum, (y + height) / 1000))
  for (const child of group.children) {
    if (exclude?.(child)) continue
    if (cache && child.userData.entity?.kind === 'prop' && !child.userData.animators?.length && !unbatched?.has(child)) bounds.union(propBox(cache, child))
    else if (child !== terrain.group) bounds.expandByObject(child)
    else for (const surface of child.children) {
      if (surface.name !== 'distant-landscape' && !surface.userData.hideInStaticExport && !exclude?.(surface)) bounds.expandByObject(surface)
    }
  }
  return bounds
}

export function attachTree(prop: WorldViewV2['props'][number], node: PropNode3D, trees: TreeWind, treeShadow: TreeShadowDepth) {
  if (isWindTree(prop)) {
    trees.add(node, prop.sizeMm.height)
    treeShadow.attach(node)
    // A loaded model is attached before its fallback is removed. Only the
    // new model's own leaf markers determine which parts cast canopy shade.
    node.addEventListener('childadded', ({ child }) => treeShadow.attach(child))
  }
}

export function attachLampShadows(node: PropNode3D, shadows: LampShadows) {
  shadows.attach(node)
  node.addEventListener('childadded', ({ child }) => shadows.attach(child))
}

interface FloorBuild {
  tracker?: ResourceTracker
  meshes?: TerrainMeshCache
  previous?: TerrainScene['naturalPixels']
  packs?: ReadonlyMap<string, ThreeThemePack>
  interactive?: boolean
  staticExport?: boolean
  sharedMasks?: boolean
  query?: SpatialQueryV2
  lampShadows?: LampShadows
  queuePrograms?: (samples: THREE.Group) => void
  features?: RenderFeatures
  queueRockMaps?: (tracker: ResourceTracker, terrain?: THREE.Group) => void
  modelsPending?: () => boolean
}

export function* mountFloor(view: WorldViewV2, pack: ThreeThemePack, quality: ThreeQuality, mode: SurfaceTextureMode,
  lights: LightSource[], args: FloorBuild): BuildSteps<ResidentFloor> {
  const { tracker = new ResourceTracker(), interactive = false, meshes, lampShadows, query, queuePrograms, modelsPending, packs } = args
  const resolvePack = makePackResolver(pack, packs)
  if (args.features) setSurfaceDetailFeatures(tracker, args.features)
  let surfaces: MountedSurfaces | undefined
  let decalLayer: ReturnType<typeof buildThreeDecalLayer> | undefined
  let batches: StaticPropBatches | undefined
  let overview: OverviewPropBatches | undefined
  let installed = false
  try {
    surfaces = yield* mountSurfaces(view, pack, mode, quality, meshes, args.previous, undefined, packs, args.staticExport, args.sharedMasks, args.features)
    args.queueRockMaps?.(surfaces.tracker, surfaces.terrain.group)
    if (queuePrograms) {
      const { terrain } = surfaces
      lampShadows?.attach(terrain.group)
      // Queue the actual ground, shoulder, water and grass variants once
      // the rain and lamp hooks are installed, while models are still being
      // built. Do not upload textures until the sampling worker has finished.
      let programs = new THREE.Group()
      if (terrain.grass) {
        lampShadows?.attachMaterial(terrain.grass.material)
        programs.add(terrain.grass.compileSample())
      }
      const queued = new Set<string>()
      const surfaceTracker = surfaces.tracker
      const stack: THREE.Object3D[] = [terrain.group]
      while (stack.length) {
        const node = stack.pop()!
        if (!node.visible) continue
        for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i])
        if (!(node instanceof THREE.Mesh) || !(node.material instanceof THREE.MeshStandardMaterial)) continue
        const material = node.material
        const key = [material.customProgramCacheKey(), material.vertexColors, !!material.map, material.side,
          node.type, node instanceof THREE.InstancedMesh && !!node.instanceColor, ...Object.keys(node.geometry.attributes)].join('/')
        if (queued.has(key)) continue
        queued.add(key)
        // Borrow the actual sample without reparenting it. A plain Mesh loses
        // the instance colour and per-instance sky inputs of a rock batch.
        programs.children.push(node)
        if (view.audience === 'gm' && !terrain.sampled && view.props.length >= largeViewPropCount && node.name === 'plinth-body') {
          // The first stroke introduces a double-sided soil skirt.
          const sample = surfaceTracker.trackMaterial(material.clone(), true)
          sample.onBeforeCompile = material.onBeforeCompile
          sample.customProgramCacheKey = material.customProgramCacheKey
          sample.side = THREE.DoubleSide
          programs.children.push(new THREE.Mesh(node.geometry, sample))
        }
        if (programs.children.length >= 3) {
          queuePrograms(programs)
          programs = new THREE.Group()
          yield
        }
      }
      if (programs.children.length) {
        queuePrograms(programs)
        yield
      }
    }
    const group = new THREE.Group().add(surfaces.terrain.group, surfaces.architecture.group)
    if (view.decals?.length) {
      const provider = surfaces.terrainProvider
      decalLayer = buildThreeDecalLayer(view, {
        sampleElevationMm: provider
          ? (xMm, yMm) => provider.getGroundHeightAt(xMm / 1000, yMm / 1000) * 1000
          : undefined,
      })
      group.add(decalLayer.group)
    }
    const props = new Map<string, PropNode3D>()
    const staticBounds: StaticBounds | undefined = interactive && view.props.length >= largeViewPropCount ? new WeakMap() : undefined
    const trees = new TreeWind()
    trees.spatial = query
    const treeShadow = tracker.trackMaterial(new TreeShadowDepth())
    const resourceScope = view.props.length >= largeViewPropCount || view.props.some(p => p.modelSeed !== undefined) ? {} : undefined
    const propShadowBounds = new THREE.Box3()
    const propCorner = new THREE.Vector3()
    let knowsPropBounds = Math.max(view.boundsMm.width, view.boundsMm.height) >= largeShadowMapSpanMm
    let treeCount = 0
    let queueTree = view.props.length >= largeViewPropCount
    const replacedProps: THREE.Object3D[] = []
    const onReplaced = (object: THREE.Object3D) => { replacedProps.push(object) }
    // A single decoded model can replace thousands of procedural trees at
    // once. Give an in-flight local asset a few frames before creating all
    // those fallbacks. A stalled download must still allow the first draw.
    if (modelsPending && view.props.length >= 1000) {
      const deadline = performance.now() + 180
      while (modelsPending() && performance.now() < deadline) if (yield 'frame') break
    }
    for (const prop of view.props) {
      yield
      const node = createProp(prop, view, pack, tracker, quality, surfaces, lights, onReplaced, resourceScope, packs, args.features)
      if (knowsPropBounds && (prop.modelAssetId || node.userData.animators.length)) knowsPropBounds = false
      if (knowsPropBounds) {
        // Built-in GLBs can arrive after mount. Fitting keeps them inside the authored size.
        const { x, y, z } = node.position
        const scale = prop.scale ?? 1
        const radius = Math.hypot(prop.sizeMm.width, prop.sizeMm.depth) * scale / 2000
        propShadowBounds.expandByPoint(propCorner.set(x - radius, y, z - radius))
        propShadowBounds.expandByPoint(propCorner.set(x + radius, y + prop.sizeMm.height * scale / 1000, z + radius))
      }
      props.set(prop.id, node)
      attachTree(prop, node, trees, treeShadow)
      group.add(node)
      if (queueTree && queuePrograms && isWindTree(prop) && treeCount++ % 64 === 0) {
        for (const batch of treeShadow.compileSamples(node)) {
          if (!batch.children.length) break
          lampShadows?.attach(batch)
          queuePrograms(batch)
          queueTree = false
          yield 'frame'
        }
      }
      if (staticBounds && !node.userData.animators.length) propBox(staticBounds, node)
    }
    collectFloorLights(view, group, lights, meshes ? tracker : undefined)
    if (lampShadows) yield* attachFloorLamps(lampShadows, surfaces, props)
    overview = props.size >= largeViewPropCount && view.props.some(prop => resolvePack(prop.packId).overviewModels)
      ? new OverviewPropBatches(group, view.props, props, pack.overviewModels, new Set(lights.map(light => light.parent)), resolvePack) : undefined
    batches = new StaticPropBatches(group, props, interactive)
    if (interactive && props.size && (!meshes || props.size >= largeViewPropCount || query)) {
      yield
      yield* batches.prepare()
    }
    if (interactive && queuePrograms && lampShadows) {
      // Wall proxies stay hidden until the camera-dependent draw scope.
      yield* primeFloorPrograms([batches.group, surfaces.architecture.group], queuePrograms)
    }
    installed = true
    return { group, tracker, view, surfaces, decalLayer, props, trees, treeShadow, batches, overview, resourceScope, replacedProps,
      staticBounds, grassPositions: undefined, propShadowBounds: knowsPropBounds ? propShadowBounds : undefined }
  } finally {
    if (!installed) {
      decalLayer?.dispose()
      batches?.dispose()
      overview?.dispose()
      if (surfaces) {
        disposeArchitecture(surfaces)
        surfaces.tracker.disposeAll()
      }
      tracker.disposeAll()
    }
  }
}

/** Submit a few actual floor variants while the other storeys and the
 * camera-dependent batches are built. The final pass still checks them all.
 * Avoid unknown hooks and materials waiting on a viewport-wide texture array. */
export function* primeFloorPrograms(roots: THREE.Group[], queue: (samples: THREE.Group) => void): BuildSteps<void> {
  const seen = new Set<THREE.Material>()
  let samples = new THREE.Group()
  const stack: THREE.Object3D[] = roots.slice().reverse()
  for (let count = 0; stack.length && count < 512 && seen.size < 24; count++) {
    const node = stack.pop()!
    if (!node.visible) continue
    if (node.children.length) {
      for (let i = Math.min(node.children.length, 512) - 1; i >= 0; i--) stack.push(node.children[i])
      continue
    }
    if (!(node instanceof THREE.Mesh) || node instanceof THREE.SkinnedMesh || node instanceof THREE.BatchedMesh) continue
    const m = node.material
    if (!(m instanceof THREE.MeshStandardMaterial) || !m.visible || requiresResolvedAlpha(m) || seen.has(m) ||
      waitingForPackLayers(m) || !plainLampShader(m) && !isInstancedSurfaceDetailMaterial(m)) continue
    seen.add(m)
    samples.children.push(node)
    if (samples.children.length === 4) {
      queue(samples)
      samples = new THREE.Group()
      yield
    }
  }
  if (samples.children.length) {
    queue(samples)
    yield
  }
}

export function* attachFloorLamps(lampShadows: LampShadows, surfaces: MountedSurfaces, props: ResidentFloor['props']): BuildSteps<void> {
  lampShadows.attach(surfaces.terrain.group)
  if (surfaces.terrain.grass) lampShadows.attachMaterial(surfaces.terrain.grass.material)
  lampShadows.attach(surfaces.architecture.group)
  onArchitectureDetail(surfaces.architecture.group, child => lampShadows.attach(child))
  for (const node of props.values()) {
    attachLampShadows(node, lampShadows)
    yield
  }
}

export function disposeFloor(layer: ResidentFloor, retire?: (tracker: ResourceTracker) => void) {
  const { tracker, batches, overview, surfaces, decalLayer } = layer
  decalLayer?.dispose()
  batches.dispose(retire && tracker)
  overview?.dispose()
  surfaces.wallBatches.dispose(retire && surfaces.structureTracker)
  for (const owner of [tracker, surfaces.structureTracker, surfaces.tracker]) {
    if (retire) retire(owner)
    else owner.disposeAll()
  }
}
