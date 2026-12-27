import { OrbitDrag, type ControlPreset } from './orbit-drag.js'
import { configureTopDownCamera, type OrthoViewport, type ProjectionMode } from './render-camera.js'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { EnvironmentAtlas } from './environment-atlas.js'
import { effectiveFluidBridgeProfile, fluidBridgeProfilesChanged, isSolidPlanLayer, resolveVisuals, resolveWeathering, sameJsonValue } from '@sceneweave/core'
import type { ArtStyle2D, LightingLook, BoundsMm, BuildingStamp, EnvironmentV2, MaterialCategory, MaterialTriple, PointMm, ResolvedPlanViewSlice, RoofMode, WallStyleKind, WeatheringLevel, WeatherPreset, WorldViewV2 } from '@sceneweave/core'
import { bindGeologyToView, geologyForView, createTerrainProvider, getFluidSurfaceElevationMm, groundRain, groundWind, hasNonZeroHeightfield, isWindTree, mapLight,
  offerPublicTerrain, reliefChanges, reliefTouchesWater, type RoofShelter, type TerrainProviderV2 } from '@sceneweave/terrain'
import { WorldSceneAssembler, usesLocalLights } from './world-scene-assembler.js'
import { buildingGuides } from './architecture.js'
import { isolatedRoom, joinRoom, sameFlatGround } from './room-edit.js'
import { queueRoomMaps, roomProgramSamples } from './room-warmup.js'
import { visibleBuildingAnchors } from './building-anchors.js'
import { MapLabelLayer3D } from './map-labels.js'
import { tintLandscape } from './geology-landscape.js'
import { bindRockMassScene, hasEdgeEcologyHost, prepareRockBakes, residentRockPlan, rockContactsForView, rockPlanForView,
  sameRockEcology, startRockBakes } from './rock-mass-render.js'
import { canReplaceRockContacts, participatesInRockContacts, replaceRockContacts } from './rock-contact-atlas.js'
import { plannedLithologies } from './rock-finish.js'
import type { MapLabelMode } from '@sceneweave/core'
import { effectPermissions, InteractiveQuality, type EffectFrame, type RenderEffectMetrics, type StartupTiming } from './effect-frame.js'
import { setEdgeEcologyFrame, type EdgeEcologyFrameV3 } from './edge-ecology-frame.js'
import { linkingArchitectureDetails, onArchitectureDetail, prepareDetailPrograms } from './architecture-details.js'
import { preloadBuildingDetails, preloadFrontageDoors } from './arch-assets.js'
import type { ArchitectureScene, ThreeThemePack } from './architecture.js'
import { applyBridgeRailPose } from './bridge-railings.js'
import { collectFloorLights, coveredLight, createProp, syncLightProxies, type LightSource } from './floor-lights.js'
import { WorldComposition } from './world-composition.js'
import { planSliceForView, PlanSliceResources, type PlanSliceFrame } from './plan-view-slice.js'
import { WorldMedium, applyWorldMediumPresentation } from './world-medium.js'
import { withGroundReturn } from './indirect-capture.js'
import { withTransmissionPolicy } from './transmission-policy.js'
import { buildEnclosureGroup } from './enclosure-mesh.js'
import { changedExcavationBounds, changedSealBounds, OrbitBoundary, sameFloorPrivacy, sameSingleFloorPrivacy, sameSpatialPrivacy, spatialEdit,
  spaceVector, spatialShelter, spatialViews, worldPointMm } from './spatial-view.js'
import { compileSpatialQuery, hasRockMassHosts, hasSpatialGround, resolveWalkArrival, spatialSceneWithEnvironment,
  usesNaturalSurfaceColor, type RockLithology } from '@sceneweave/terrain'
import { QualityGovernor, lightingBudget } from './quality-governor.js'
import { RenderPipeline, planRenderFrame } from './render-pipeline.js'
import { createExportRenderFeatures, parseRenderProfile, resolveRenderFeatures, type RenderFeatures, type RenderProfilePreference } from '@sceneweave/core'
import { applySunShadowBudget } from './adaptive-quality.js'
import type {
  CameraViewpointV2, FloorCompositionV2, SpatialQueryV2, SpatialTraceHitV2, WorldPointMm,
} from '@sceneweave/core'
import { createPlacementPreview, type PlacementPreview3D } from './placement-preview.js'
import { createTerrainPreview, previewFootprints, type TerrainPreview3D } from './terrain-preview.js'
import { pickPropPlacement3D } from './placement.js'
import type { PropPlacement3D, PropPlacementOptions3D } from './placement.js'
import { applyPropRenderFeatures, clonePackAssetScene, preloadBuiltinHeroModels, previewPropTopDown, propGroundY, retirePropNode } from './prop-adapter.js'
import type { PropEntity3D, PropNode3D, ThreeQuality } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { awaitRockPbrReady, collectRockCustomTextures, preloadRockPbrLithologies, rockPbrGpuBytesForTrackers } from './rock-pbr.js'
import { hasPendingRockResources, resetRockTextureUploads, uploadRockCustomTexture, waitWithAbort } from './rock-pbr-resources.js'
import { FluidMeshCache } from './fluid-mesh-cache.js'
import { StaticPropBatches } from './static-prop-batches.js'
import { OverviewPropBatches } from './overview-prop-batches.js'
import { frameStreetOverview } from './overview-framing.js'
import { openingOverview } from './opening-overview.js'
import { hasShadowReceiver, SunShadowCadence, SunShadowFocus } from './sun-shadow-focus.js'
import { StackedFloors } from './stacked-floors.js'
import { prepareSculptGrid, refitGround, setFluidShelter } from './terrain.js'
import { cancelBuild, finishBuild, prepareBuild, yieldToBrowser, type BuildSteps } from './build-steps.js'
import type { FluidDebugView, TerrainMeshCache, TerrainScene } from './terrain.js'
import { requiresMediumPass, SceneVisualPass } from './volumetric-fog.js'
import { A4_LOOK_CALIBRATIONS, parsePreviewLookOverride, skyVisibilityUniforms } from './a4-contract.js'
import { portalFloorEligible, PortalScattering } from './portal-scattering.js'
import { groundReturn, indoorView, onlyLookChanged, resolveLighting, type Atmosphere } from './lighting-look.js'
import { groundReturnColor } from './indirect-capture.js'
import { SunMotes } from './sun-motes.js'
import { LampShadows } from './lamp-shadows.js'
import { LocalLights, type LocalLightSource } from './local-lights.js'
import { attachLampShadows, attachTree, disposeArchitecture, disposeFloor, largeShadowMapSpanMm,
  largeViewPropCount, mountArchitecture, mountSurfaces, playableBounds, type MountedArchitecture,
  type MountedSurfaces, type ResidentFloor } from './floor-mount.js'
import { buildThreeDecalLayer } from './decal-layer.js'
import { mountSurfaceDetails, surfaceVisuals } from './surface-visuals.js'
import { attachSurfaceDetail, setSurfaceDetailFrame, setSurfaceDetailWater } from './surface-detail.js'
import { SceneAirEffects } from './air-effects.js'
import { CanopyDetails } from './canopy-details.js'
import { prepareRoofTilePrograms, primeRoofTileSteps } from './roof-tiles.js'
import type { StaticFramePlan } from './static-frame.js'
import { earlyTerrainBuffers, warmViewport } from './viewport-warmup.js'
import { compileMaterials, earlyProgramQueue, releaseMaterial } from './material-link.js'
import { packProgramSample, waitingForPackLayers } from './pack-layers.js'
import { drawPlacementMotion, type PlacementMotion3D } from './placement-motion.js'
import { startGroundRasters } from './natural-textures.js'
import { frameWaterside } from './waterside-framing.js'
import { collectLoadedPacksKey, makePackResolver, type PackResolver, type ThemePackLoadOptions } from './pack-context.js'

export type { ThreeQuality } from './prop-adapter.js'
const emptyPlanProps = new Map<string, PropNode3D>()
export interface RenderMetrics3D {
  worldFloors?: number
  effects?: RenderEffectMetrics
  /** Camera azimuth in radians, for distinguishing orbit benchmarks from pans. */
  azimuth?: number
  orbitPitch?: number
  orbitTargetX?: number
  orbitTargetZ?: number
  frame: number
  propCount: number
  drawCalls: number
  triangles: number
  geometries: number
  textures: number
  rockPbrGpuBytes: number
  quality: ThreeQuality
  fluid?: { surfaces: number; elapsed: number }
  volumetricFog?: boolean
  grass?: { chunks: number; tufts: number; cachedChunks: number }
  refining?: boolean
  stackedFloors?: number
  unbatchedProps?: number
}

export interface ThreeLayerContextV2 {
  /** Available when the engine mounts, so a plugin can share its Three.js runtime. */
  readonly three: typeof THREE
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  readonly renderer: THREE.WebGLRenderer
  readonly controls: OrbitControls
  /** Filtered view at registration. Subsequent views arrive through the handle. */
  readonly view: WorldViewV2 | null
  /** Query the current floor's roof decks in world metres, including in cutaway mode. */
  readonly getRoofShelter?: () => RoofShelter | undefined
  readonly getSpatialQuery?: () => SpatialQueryV2 | undefined
  readonly getArrivalFeetMm?: () => WorldPointMm | undefined
  readonly getArrivalRevision?: () => number
  readonly getComposition?: () => FloorCompositionV2
  readonly getEnvironmentAuthority?: () => { sky: boolean; ocean: boolean }
  /** Apply the viewport's pooled lamp program to new layer meshes. The
   * binding belongs to one mounted floor and may change on a quality swap. */
  readonly getLighting?: () => { attach(root: THREE.Object3D): void } | undefined
  /** Press grass with a grounded actor, using metres on the current filtered floor. */
  readonly stampGrass?: (xM: number, yM: number, zM: number, radiusM?: number, fromX?: number, fromZ?: number) => void
}

export interface ThreeLayerHandleV2 {
  /** Opt in only while the layer leaves the floor's static mesh tree and materials untouched. */
  readonly preservesStaticMeshes?: boolean
  /** A layer that can resync in place must identify the props it controls.
   * Other props are eligible for render-only batching between edits. */
  readonly incrementalEdits?: {
    readonly unbatchedProps?: Iterable<THREE.Object3D>
    readonly changesSurfaces?: boolean
    beforePoseEdit?(): void
  }
  sync(view: WorldViewV2): void
  /** Seconds since the previous animation frame and total simulated seconds. */
  update?(dt: number, elapsed: number): void
  /** Detach the layer's objects and release its resources. */
  dispose(): void
}

export type ThreeLayerFactoryV2 = (context: ThreeLayerContextV2) => ThreeLayerHandleV2

export type PickKind3D = 'opening' | 'prop' | 'light' | 'path' | 'wall' | 'room' | 'terrainArea' | 'enclosure' | 'excavation' | 'escarpment'
export interface PickResult3D {
  kind: PickKind3D
  id: string
  wallId?: string
  attachmentId?: string
  edgeIndex?: number
  grabPositionMm?: PointMm
  elevationMm?: number
}

const PICK_PRIORITY: Record<PickKind3D, number> = {
  opening: 0,
  prop: 1,
  light: 2,
  path: 3,
  wall: 4,
  room: 5,
  terrainArea: 6,
  enclosure: 7,
  excavation: 8,
  escarpment: 8,
}

function readPickTarget(value: unknown, gm: boolean): PickResult3D | undefined {
  if (!value || typeof value !== 'object') return
  const candidate = value as Record<string, unknown>
  if (typeof candidate.id !== 'string' || !candidate.id.length) return
  if (candidate.kind === 'buildingFace' || candidate.kind === 'buildingAttachment') {
    if (!gm || typeof candidate.roomId !== 'string' || !Number.isInteger(candidate.edgeIndex)) return
    return {
      kind: 'room', id: candidate.roomId, edgeIndex: candidate.edgeIndex as number,
      ...(candidate.kind === 'buildingAttachment' && {
        attachmentId: candidate.id, grabPositionMm: candidate.grabPositionMm as PointMm | undefined,
        elevationMm: candidate.elevationMm as number | undefined,
      }),
    }
  }
  if (candidate.kind === 'terrain-area') return { kind: 'terrainArea', id: candidate.id }
  if (typeof candidate.kind === 'string' && Object.hasOwn(PICK_PRIORITY, candidate.kind)) return value as PickResult3D
}

/**
 * Resolve raycast intersections into a single `PickResult3D` using strict priority:
 * `opening > prop > light > path > wall > room > terrainArea` (tie-breaking by nearest ray distance).
 * Supports both individual meshes (`userData.pickTarget`) and batched `InstancedMesh` (`userData.pickInstances`).
 */
export function resolvePickHits3D(
  hits: readonly THREE.Intersection[],
  options: { audience: 'gm' | 'player'; root?: THREE.Object3D },
): PickResult3D | null {
  const candidates: { target: PickResult3D; distance: number; priority: number }[] = []
  for (const hit of hits) {
    const { object, distance, instanceId } = hit
    if (object.name === 'shallow-water-rim') continue
    let visible = true
    let isLightProxy = false
    let isArchwayHitbox = false
    let isRockMass = false
    let target: PickResult3D | undefined

    if (object instanceof THREE.InstancedMesh && instanceId !== undefined) {
      const hosts = object.userData.rockMassHosts
      if (Array.isArray(hosts)) {
        target = readPickTarget(hosts[instanceId], options.audience === 'gm')
        isRockMass = !!target
      }
      const list = object.userData.pickInstances
      if (!target && Array.isArray(list)) target = readPickTarget(list[instanceId], options.audience === 'gm')
    }

    for (let node: THREE.Object3D | null = object; node; node = node.parent) {
      if (!node.visible || node.name === 'gm-privacy-overlay') {
        visible = false
        break
      }
      if (node.userData.lightProxy) isLightProxy = true
      if (node.userData.archwayHitbox) isArchwayHitbox = true
      target ??= readPickTarget(node.userData.pickTarget, options.audience === 'gm')
      const isOpeningGlb = target?.kind === 'opening'
      if (node.userData.ignorePlacement && !isLightProxy && !isArchwayHitbox && !isOpeningGlb && target?.edgeIndex == null) {
        visible = false
        break
      }
      if (!target && options.root && node.parent === options.root && node.userData.entity?.kind === 'prop') {
        target = { kind: 'prop', id: String(node.userData.entity.id) }
      } else if (!target && !options.root && node.userData.entity?.kind === 'prop') {
        target = { kind: 'prop', id: String(node.userData.entity.id) }
      }
    }
    if (!visible) continue
    if (options.audience === 'player' && isLightProxy) continue

    if (!target && object.userData.fluidAreaId && options.audience === 'gm') {
      target = { kind: 'terrainArea', id: String(object.userData.fluidAreaId) }
    }
    if (!target) continue
    if (target.kind === 'light' && options.audience !== 'gm') continue
    if (target.kind === 'terrainArea' && object.name === 'water-surface' && options.audience !== 'gm') continue
    if (object.name === 'window-pane' && target.kind !== 'opening') continue

    const editsBuildingFace = options.audience === 'gm' && target.edgeIndex != null
    candidates.push({
      target,
      distance: Number.isFinite(distance) ? distance : Infinity,
      priority: editsBuildingFace && target.attachmentId ? -2 : isRockMass || editsBuildingFace ? -1 : PICK_PRIORITY[target.kind],
    })
  }
  if (!candidates.length) return null
  // The old priority order can see through walls. Detail editing must hit the visible surface.
  const nearest = candidates.reduce((d, hit) => Math.min(d, hit.distance), Infinity)
  const eligible = candidates.filter(hit => hit.priority >= 0 || hit.distance <= nearest + .015)
  eligible.sort((a, b) => a.priority - b.priority || a.distance - b.distance)
  const winner = eligible[0].target
  if (options.audience === 'gm' && winner.kind === 'room' && winner.edgeIndex != null) return { ...winner }
  return winner.wallId !== undefined ? { kind: winner.kind, id: winner.id, wallId: winner.wallId } : { kind: winner.kind, id: winner.id }
}

export type SelectedEntity3D = PropEntity3D | { kind: 'terrainArea'; id: string }
/** Each sibling is a floor view already filtered for the active audience. */
export interface StackedFloorView3D {
  view: WorldViewV2
  relative: 'below' | 'above'
}

export type SurfaceTextureMode = 'blend-2d' | 'pure-3d'
export interface FluidPreview3D {
  paused: boolean
  channel: FluidDebugView
  hideDecorations?: boolean
}

function samePlacementScope(left: WorldViewV2 | null, right: WorldViewV2): boolean {
  return left !== null && left.sourceId === right.sourceId && left.floor.id === right.floor.id && left.audience === right.audience
}

function sculptChange(view: WorldViewV2, next: WorldViewV2) {
  if (view.audience !== 'gm' || !samePlacementScope(view, next) || view.floor.terrainDomain === 'none' ||
    sameJsonValue(view.floor.heightfield, next.floor.heightfield)) return false
  // The support policy can settle props and lights and introduce a spatial
  // version on the first legacy stroke. Ground picking ignores both.
  const { heightfield, implicitWaterLevel, terrainLandforms } = next.floor
  const floor = { ...view.floor, heightfield, implicitWaterLevel, terrainLandforms }
  return sameJsonValue({ ...view, floor, props: next.props, lights: next.lights, relations: next.relations }, next)
}

// The document already owns embedded data. A mutable external URL, on the
// other hand, is not evidence that the next view has the same pixels.
function stableAssets(view: WorldViewV2) {
  return Object.values(view.assets).every(asset => !asset.dataUrl || asset.dataUrl.startsWith('data:'))
}

function sameRelationSettings(before: WorldViewV2, view: WorldViewV2) {
  // Introducing spatial support writes an explicit disabled default.
  return sameJsonValue({ ...before.relations, enabled: before.relations?.enabled ?? false, spatialVersion: view.relations?.spatialVersion },
    { ...view.relations, enabled: view.relations?.enabled ?? false })
}

/** Adding an independent storey can upgrade a flat document to spatial v2.
 * Its original ground, walls and props stay valid. Query and shelter must be
 * regenerated from the new audience projection before any frame is shown. */
function independentStorey(old: WorldViewV2, view: WorldViewV2, context?: MountedView['spatial']) {
  return old.audience === 'gm' && context && context.composition !== 'world' && !context.staticExport &&
    !context.scene.enclosures.length && !context.scene.privacyVolumes.length && !context.scene.excavations.length &&
    !view.privacyMasks.length && !view.privacyVolumes?.length && !hasSpatialGround(view) && !hasEdgeEcologyHost(view) &&
    !context.scene.floors.some(v => v.floor.surfaceHostFloorId === view.floor.id) &&
    sameRelationSettings(old, view) && sameJsonValue({ ...old, relations: view.relations }, view)
}

function keepGrassTrails(previous: WorldViewV2, next: WorldViewV2): boolean {
  if (!samePlacementScope(previous, next)) return false
  if (previous === next || next.audience === 'gm') return true
  if (previous.props.length > next.props.length || !sameJsonValue(previous.privacyMasks, next.privacyMasks)) return false
  const visible = new Set(next.props.map(prop => prop.id))
  return previous.props.every(prop => visible.has(prop.id))
}

const artStyleFilters: Record<ArtStyle2D, string> = {
  original: '',
  handDrawn: 'contrast(1.06) saturate(1.05) sepia(0.08)',
  tea: 'sepia(0.36) saturate(0.84) contrast(1.04) brightness(0.97)',
  lineArt: 'grayscale(0.86) contrast(1.26) brightness(1.08)',
}

type CameraPreset = 'overview' | 'tactical' | 'street' | 'waterside'
interface PlanFocus { centerMm: PointMm; zoomPxPerM: number }
interface ViewportPreparation extends ThemePackLoadOptions {
  /** Only the outline may use unresolved authored heights. */
  resolveOpening?: (signal: AbortSignal) => Promise<{
    view: WorldViewV2
    scene: NonNullable<ThemePackLoadOptions['spatial']>['scene']
    publicScene?: ThemePackLoadOptions['publicScene']
  }>
}

interface EngineOptions {
  renderProfile?: RenderProfilePreference
  /** Fixed simulation clock and full-quality resources for offscreen capture. */
  capture?: boolean
  automaticQuality?: boolean
  interactive?: boolean
  staticExport?: boolean
  onError?: (error: unknown) => void
  quality?: ThreeQuality
  surfaceTextureMode?: SurfaceTextureMode
  onSelect?: (hit: SelectedEntity3D | null) => void
  onPick?: (hit: PickResult3D | null, additive?: boolean) => void
}

const largeWallCount = 128
const propChunkSize = 128
function fitDirectionalShadow(sun: THREE.DirectionalLight, bounds: THREE.Box3, center: THREE.Vector3, direction: THREE.Vector3) {
  const span = bounds.getSize(new THREE.Vector3()).length()
  sun.target.position.copy(center)
  sun.position.copy(center).addScaledVector(direction, Math.max(12, span * 1.25))
  const camera = sun.shadow.camera
  camera.position.copy(sun.position)
  camera.lookAt(center)
  camera.updateMatrixWorld(true)
  const lightBounds = bounds.clone().applyMatrix4(camera.matrixWorldInverse)
  const padding = Math.max(0.32, span * 0.025)
  camera.left = lightBounds.min.x - padding
  camera.right = lightBounds.max.x + padding
  camera.bottom = lightBounds.min.y - padding
  camera.top = lightBounds.max.y + padding
  camera.near = Math.max(0.1, -lightBounds.max.z - padding)
  camera.far = Math.max(camera.near + 1, -lightBounds.min.z + padding)
  camera.updateProjectionMatrix()
}

const clayHidden = new Set([
  'sky-dome', 'edge-ecology', 'hanging-roots', 'hanging-root-leaves', 'ocean', 'water-surface', 'shallow-water-rim',
  'natural-grass', 'nearby-canopy-leaves', 'scene-air-effects', 'transparent-floor-batches',
  'selection-ring', 'water-selection', 'placement-preview', 'terrain-preview', 'pending-footprints', 'gm-light-proxies',
  'gm-privacy-overlay',
])
const clayVegetation = new Set<PropEntity3D['category']>([
  'grass-tuft', 'flower-patch', 'fern', 'shrub', 'pine-tree', 'broadleaf-tree', 'willow-tree', 'dead-tree',
])
const clayFacadePlants = new Set([
  'facade-ivy-stem', 'facade-ivy-leaf', 'facade-flowerbox-stems', 'facade-flowerbox-leaves',
  'facade-flowerbox-blossoms', 'facade-flowerbox-centres',
])

function clayPlant(node: THREE.Object3D): boolean {
  return clayVegetation.has(node.userData.entity?.category)
}

function clayOpaque(material: THREE.Material): boolean {
  return material.visible && !material.transparent && material.opacity === 1 && !material.alphaTest &&
    !material.alphaToCoverage && !material.alphaHash && material.colorWrite && !('wireframe' in material && material.wireframe) &&
    !material.clippingPlanes?.length && !(material instanceof THREE.MeshPhysicalMaterial && material.transmission > 0)
}

function coversGeometry(geometry: THREE.BufferGeometry, materials: THREE.Material[]): boolean {
  let end = 0
  for (const { start, count, materialIndex = 0 } of geometry.groups) {
    if (start !== end || !materials[materialIndex]) return false
    end += count
  }
  return end === (geometry.index?.count ?? geometry.getAttribute('position')?.count)
}

type ClayMesh = THREE.Mesh<THREE.BufferGeometry, THREE.Material>
type ClayBuffer = { attribute: THREE.BufferAttribute; version: number }

function clayBatchKey(node: THREE.Mesh): string | undefined {
  const { geometry, material } = node
  if (Object.getPrototypeOf(node) !== THREE.Mesh.prototype || node.children.length || node.renderOrder || !node.frustumCulled ||
    node.customDepthMaterial || node.morphTargetInfluences || node.matrixWorld.determinant() <= 0 ||
    geometry instanceof THREE.InstancedBufferGeometry || geometry.drawRange.start !== 0 || geometry.drawRange.count !== Infinity) return
  if (node.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender || node.onAfterRender !== THREE.Object3D.prototype.onAfterRender ||
    node.onBeforeShadow !== THREE.Object3D.prototype.onBeforeShadow || node.onAfterShadow !== THREE.Object3D.prototype.onAfterShadow) return
  if (Array.isArray(material) || !material.allowOverride || !clayOpaque(material) || !material.depthWrite || !material.depthTest ||
    material.stencilWrite || material.polygonOffset || (material as THREE.MeshStandardMaterial).displacementMap) return
  const position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal')
  if (!position?.count || position.count > 16_384 || ![position, normal].every(attribute =>
    attribute instanceof THREE.BufferAttribute && attribute.array instanceof Float32Array &&
    attribute.itemSize === 3 && !attribute.normalized && attribute.count === position.count)) return
  return JSON.stringify([!!geometry.index, node.layers.mask, node.castShadow, node.receiveShadow, material.side, material.shadowSide])
}

function clayBuffers({ index, attributes }: THREE.BufferGeometry) {
  const channels = [attributes.position, attributes.normal] as THREE.BufferAttribute[]
  if (index) channels.push(index)
  return channels
}

class ClayDrawBatch {
  readonly mesh: THREE.BatchedMesh
  private readonly depth: THREE.MeshStandardMaterial
  private readonly members: { source: ClayMesh; buffers: ClayBuffer[]; matrix: THREE.Matrix4 }[]

  constructor(sources: ClayMesh[]) {
    const shapes = new Map<THREE.BufferGeometry, number>()
    let vertices = 0, indices = 0
    for (const { geometry } of sources) {
      if (shapes.has(geometry)) continue
      shapes.set(geometry, -1)
      vertices += geometry.getAttribute('position').count
      indices += geometry.index?.count ?? 0
    }
    const { material, castShadow, receiveShadow, layers } = sources[0]
    const depth = this.depth = new THREE.MeshStandardMaterial({ side: material.side })
    depth.shadowSide = material.shadowSide
    const batch = this.mesh = new THREE.BatchedMesh(sources.length, vertices, indices, depth)
    batch.name = 'clay-opaque-batch'
    batch.castShadow = castShadow
    batch.receiveShadow = receiveShadow
    batch.layers.mask = layers.mask
    batch.frustumCulled = false // Three culls each member in both the camera and shadow views.
    for (const geometry of shapes.keys()) {
      const [position, normal, index] = clayBuffers(geometry)
      const shape = new THREE.BufferGeometry().setAttribute('position', position).setAttribute('normal', normal).setIndex(index ?? null)
      shapes.set(geometry, batch.addGeometry(shape))
    }
    this.members = sources.map(source => {
      const id = batch.addInstance(shapes.get(source.geometry)!)
      const matrix = source.matrixWorld.clone()
      batch.setMatrixAt(id, matrix)
      return { source, matrix, buffers: clayBuffers(source.geometry).map(attribute => ({ attribute, version: attribute.version })) }
    })
  }

  matches(sources: ClayMesh[]): boolean {
    return sources.length === this.members.length && sources.every((source, i) => {
      const member = this.members[i]
      return source === member.source && clayBuffers(source.geometry).every((attribute, j) =>
        attribute === member.buffers[j].attribute && attribute.version === member.buffers[j].version)
    })
  }

  mount(scene: THREE.Scene, hidden: THREE.Object3D[]): void {
    for (const [i, { source, matrix }] of this.members.entries()) {
      if (!matrix.equals(source.matrixWorld)) this.mesh.setMatrixAt(i, matrix.copy(source.matrixWorld))
      source.visible = false
      hidden.push(source)
    }
    scene.add(this.mesh)
  }

  dispose(): void {
    this.mesh.dispose()
    this.depth.dispose()
  }
}

class ClayInspection {
  private readonly material = new THREE.MeshStandardMaterial({
    color: '#b8b4ae', roughness: .9, metalness: 0, vertexColors: false, side: THREE.DoubleSide,
  })
  private readonly background = new THREE.Color('#d8dde4')
  private readonly direction = new THREE.Vector3(-.72, .48, .85).normalize()
  readonly sun = new THREE.DirectionalLight('#ffffff', 3.2)
  private readonly hemisphere = new THREE.HemisphereLight('#e8ebef', '#c5c0b9', .9)
  private readonly ambient = new THREE.AmbientLight('#ffffff', .03)
  private readonly propPlans = new Map<THREE.Group, { props: readonly PropNode3D[]; batches: StaticPropBatches }>()

  private readonly drawBatches = new Map<string, ClayDrawBatch>()

  constructor(public canvasFilter: string) {
    this.sun.castShadow = true
    this.sun.position.copy(this.direction)
    this.sun.shadow.mapSize.set(1024, 1024)
    this.sun.shadow.bias = -.0004
    this.sun.shadow.normalBias = .025
    this.sun.shadow.radius = 2
    // Three uses instance colors even with material.vertexColors disabled.
    this.material.onBeforeCompile = shader => {
      shader.vertexShader = shader.vertexShader.replace('#include <color_vertex>', /* glsl */ `#include <color_vertex>
#if defined(USE_INSTANCING_COLOR) || defined(USE_BATCHING_COLOR)
  vColor = vec4(1.0);
#endif`)
    }
  }

  retainPropPlans(roots: readonly THREE.Group[]): void {
    for (const [root, { batches }] of this.propPlans) {
      if (roots.includes(root)) continue
      batches.dispose()
      this.propPlans.delete(root)
    }
  }

  invalidateProps(): void {
    for (const { batches } of this.propPlans.values()) batches.invalidateFast()
  }

  moveProp(root: THREE.Group, prop: PropNode3D): void {
    this.propPlans.get(root)?.batches.move(prop)
  }

  excludeProp(root: THREE.Group, prop: PropNode3D, excluded: boolean): void {
    this.propPlans.get(root)?.batches.exclude(prop, excluded)
  }

  renderProps(root: THREE.Group, props: readonly PropNode3D[], scene: THREE.Scene, stable: boolean,
    excluded: ReadonlySet<PropNode3D> | undefined, draw: () => void): void {
    let plan = this.propPlans.get(root)
    const previous = plan?.props
    if (!plan || previous?.length !== props.length || props.some((prop, i) => prop !== previous[i])) {
      plan?.batches.dispose()
      const batches = new StaticPropBatches(root, new Map(props.filter(prop => !clayPlant(prop)).map(prop => [prop.userData.entity.id, prop])), true)
      for (const prop of excluded ?? []) batches.exclude(prop, true)
      plan = { props, batches }
      this.propPlans.set(root, plan)
    }
    const { batches } = plan
    scene.add(batches.group)
    try {
      if (stable) batches.renderStable(draw)
      else batches.render(draw)
    } finally { batches.group.removeFromParent() }
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, bounds?: THREE.Box3): void {
    if (bounds) fitDirectionalShadow(this.sun, bounds, bounds.getCenter(new THREE.Vector3()), this.direction)
    const { background, fog, environment, overrideMaterial } = scene
    const { shadowMap, toneMappingExposure } = renderer
    const { enabled, type, autoUpdate, needsUpdate } = shadowMap
    const hidden: THREE.Object3D[] = []
    const hiddenMaterials = new Set<THREE.Material>()
    const maskMaterials = new Map<THREE.Material, boolean>()
    const grouped = new Map<THREE.Mesh, THREE.Material[]>()
    const compact = renderer.extensions.has('WEBGL_multi_draw')
    const candidates: THREE.Mesh[] = []
    const hideMaterial = (material: THREE.Material) => {
      if (!material.visible || maskMaterials.has(material)) return
      hiddenMaterials.add(material)
      material.visible = false
    }
    const visit = (node: THREE.Object3D, ordered = false) => {
      if (!node.visible) return
      ordered ||= node.renderOrder !== 0
      if (node.userData.viewportOnly || node.userData.fluidDecoration || node.userData.fluidAreaId ||
        node.userData.groundDecal || node.userData.windCrown || node.userData.edgeEcology === true || clayPlant(node) ||
        clayHidden.has(node.name) || node.name.startsWith('waterfall-') || node.name.startsWith('contact-foliage-') ||
        node instanceof THREE.Light || node instanceof THREE.Points || node instanceof THREE.Line || node instanceof THREE.Sprite) {
        hidden.push(node)
        node.visible = false
        return
      }
      if (node.userData.privacyMask) {
        node.traverseVisible(part => {
          if (!(part instanceof THREE.Mesh)) return
          for (const material of Array.isArray(part.material) ? part.material : [part.material]) {
            if (hiddenMaterials.delete(material)) material.visible = true
            if (!maskMaterials.has(material)) maskMaterials.set(material, material.allowOverride)
            material.allowOverride = false
          }
        })
        return
      }
      if (node instanceof THREE.Mesh) {
        const appearance = node.material
        if (clayFacadePlants.has(node.name)) {
          // Wall proxies retain the individual foliage finishes in their material slots.
          for (const material of Array.isArray(appearance) ? appearance : [appearance]) hideMaterial(material)
        } else if (node.layers.test(camera.layers)) {
          if (Array.isArray(appearance) && node.geometry.groups.length > 1 && !node.customDepthMaterial) {
            grouped.set(node, appearance)
          }
          for (const material of Array.isArray(appearance) ? appearance : [appearance]) if (!clayOpaque(material)) hideMaterial(material)
          if (compact && !ordered) candidates.push(node)
        }
      }
      for (const child of node.children) visit(child, ordered)
    }

    const lights = [this.sun, this.sun.target, this.hemisphere, this.ambient]
    try {
      visit(scene)
      for (const [mesh, materials] of grouped) {
        if (!materials.every(finish => finish.allowOverride && clayOpaque(finish)) || !coversGeometry(mesh.geometry, materials)) continue
        // The clay shader covers every section. Submit the existing buffer once in both passes.
        mesh.material = this.material
      }
      if (compact) {
        // Bound the extra position, normal and index buffers on large maps.
        // Charge repeated geometry at full size, even when the batch shares it.
        let remainingBytes = 48 * 1024 * 1024
        const batches = new Map<string, ClayMesh[]>()
        for (const node of candidates) {
          const key = clayBatchKey(node)
          if (!key) continue
          const bytes = 24 * node.geometry.getAttribute('position').count + 4 * (node.geometry.index?.count ?? 0)
          if (bytes > remainingBytes) continue
          remainingBytes -= bytes
          let batch = batches.get(key)
          if (!batch) batches.set(key, batch = [])
          batch.push(node as ClayMesh)
        }
        for (const [key, batch] of this.drawBatches) {
          const sources = batches.get(key)
          if (sources && batch.matches(sources)) continue
          batch.dispose()
          this.drawBatches.delete(key)
        }
        for (const [key, sources] of batches) {
          if (sources.length < 12) continue
          let batch = this.drawBatches.get(key)
          if (!batch) this.drawBatches.set(key, batch = new ClayDrawBatch(sources))
          batch.mount(scene, hidden)
        }
      }
      scene.add(...lights)
      for (const light of lights) {
        light.layers.mask = camera.layers.mask
        // The batch scope has already updated and frozen the scene matrices.
        light.updateMatrixWorld()
      }
      scene.background = this.background
      scene.fog = scene.environment = null
      scene.overrideMaterial = this.material
      renderer.toneMappingExposure = 1
      shadowMap.enabled = shadowMap.autoUpdate = this.sun.castShadow
      shadowMap.type = THREE.PCFShadowMap
      renderer.render(scene, camera)
    } finally {
      scene.remove(...lights)
      for (const { mesh } of this.drawBatches.values()) mesh.removeFromParent()
      scene.background = background
      scene.fog = fog
      scene.environment = environment
      scene.overrideMaterial = overrideMaterial
      renderer.toneMappingExposure = toneMappingExposure
      Object.assign(shadowMap, { enabled, type, autoUpdate, needsUpdate })
      for (const node of hidden) node.visible = true
      for (const [mesh, materials] of grouped) mesh.material = materials
      for (const material of hiddenMaterials) material.visible = true
      for (const [material, allowOverride] of maskMaterials) material.allowOverride = allowOverride
    }
  }

  resetView(): void {
    this.retainPropPlans([])
    for (const batch of this.drawBatches.values()) batch.dispose()
    this.drawBatches.clear()
  }

  dispose(): void {
    this.resetView()
    this.sun.shadow.dispose()
    this.material.dispose()
  }
}

interface ProjectionIntent {
  view: WorldViewV2
  pendingSurface?: boolean
  pack: ThreeThemePack
  options?: ThemePackLoadOptions
  selection: string | null
  pose?: { viewpoint: CameraViewpointV2; arrive: boolean }
  portals?: PortalScattering
  layer?: WorldViewV2
  environment?: EnvironmentV2
}

const roomAdditions = new WeakMap<MountedArchitecture['architecture'], {
  before: WorldViewV2; after: WorldViewV2; base: MountedArchitecture; extra: MountedArchitecture; unsubscribe(): void
}>()

export interface MountedView extends ResidentFloor {
  medium?: WorldMedium
  mediumSteps?: BuildSteps<void>
  presentation?: { view: WorldViewV2; environment: EnvironmentV2; terrain: TerrainScene; features: RenderFeatures; stack?: StackedFloors; slice?: ResolvedPlanViewSlice }
  returnState?: { layer: WorldViewV2; inputs: ReturnType<typeof returnInputs> }
  suspendedStack?: { context: StackedFloors; siblings: readonly StackedFloorView3D[]
    view: WorldViewV2; mode: SurfaceTextureMode; expires: number }
  publicScene?: ThemePackLoadOptions['publicScene']
  spatial?: ThemePackLoadOptions['spatial']
  world?: WorldComposition
  query?: SpatialQueryV2
  shelter?: RoofShelter
  siblingViews: WorldViewV2[]
  pack: ThreeThemePack
  packs?: ReadonlyMap<string, ThreeThemePack>
  packsSignature: string
  weatheringLevel: WeatheringLevel
  visualRevision?: number
  pendingProps: Map<string, WorldViewV2['props'][number]>
  unbatchedProps?: Set<PropNode3D>
  lights: LightSource[]
  lampShadows?: LampShadows
  localLights?: LocalLights
  editorSamples?: THREE.Group
  detailPrograms?: { key: string; prepare: ReturnType<typeof prepareDetailPrograms> }
  fillMaterials?: WeakSet<THREE.Material>
  roomPrograms?: ResourceTracker
  buildingPreview?: ResourceTracker
  sculptGrid?: BuildSteps<void> | 'ready'
  bounds: THREE.Box3
  center: THREE.Vector3
  datum: number
}

function visibleEntityPacksChanged(previous: WorldViewV2, next: WorldViewV2): boolean {
  for (const kind of ['props', 'rooms', 'walls', 'buildings', 'terrainAreas', 'paths'] as const) {
    if (previous[kind] === next[kind]) continue
    const a = previous[kind], b = next[kind]
    const shorter = a.length <= b.length ? a : b
    if (shorter.every((_, i) => a[i] === b[i])) continue
    const packs = new Map(previous[kind].map(entity => [entity.id, entity.packId]))
    if (next[kind].some(entity => packs.has(entity.id) && packs.get(entity.id) !== entity.packId)) return true
  }
  return false
}

/** Only shape changes have a useful outline while the street is rebuilt.
 * Keep placement, attachments and material previews immediately visible. */
function editedHouseShape(before: WorldViewV2, after: WorldViewV2): boolean {
  if (before.rooms.length !== after.rooms.length || after.rooms.some((room, i) => room.id !== before.rooms[i].id)) return false
  return after.rooms.some((room, i) => {
    const old = before.rooms[i]
    return room !== old && (room.elevationMm !== old.elevationMm || room.frontage?.storeys !== old.frontage?.storeys ||
      room.frontage?.roof.pitchDeg !== old.frontage?.roof.pitchDeg || !sameJsonValue(room.polygonMm, old.polygonMm) ||
      !sameJsonValue(room.storeySection, old.storeySection))
  }) || after.buildings.some((building, i) => {
    const old = before.buildings[i]
    return old?.id === building.id && (building.profile?.storeys !== old.profile?.storeys ||
      building.profile?.storeyHeightMm !== old.profile?.storeyHeightMm || building.roof.pitchDeg !== old.roof.pitchDeg)
  })
}

/** A foundation samples the outside face, a 500 mm blend band and the
 * mitered corners (at most one thickness away). Paths never change the
 * ground sampler. Keep the complete architecture when a brush misses it. */
function foundationsChanged(before: WorldViewV2, after: WorldViewV2, changes: BoundsMm[] | undefined): boolean {
  if (!changes) return true
  const a = before.floor.heightfield, b = after.floor.heightfield
  const wasRaised = hasNonZeroHeightfield(a), raised = hasNonZeroHeightfield(b)
  if (raised && wasRaised && !changes.some(bounds => touchesWall(after, bounds))) return false
  if (!raised && !wasRaised) return false
  // On the first or last dab foundations can become necessary anywhere.
  // A surface entirely above the wall bases never needs a skirt.
  let maxBase = -Infinity
  for (const wall of after.walls) maxBase = Math.max(maxBase, wall.elevationMm)
  if (after.floor.elevationMm < maxBase || after.rooms.some(r => r.elevationMm < maxBase) ||
    [a, b].some(field => field?.rleMm.some((value, i) => i % 2 && value + after.floor.elevationMm < maxBase))) return true
  return after.terrainAreas.some(area => {
    if (area.elevationMm >= maxBase) return false
    let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
    for (const p of area.polygonMm) {
      x = Math.min(x, p.x)
      y = Math.min(y, p.y)
      right = Math.max(right, p.x)
      bottom = Math.max(bottom, p.y)
    }
    return touchesWall(after, { x, y, width: right - x, height: bottom - y })
  })
}

/** The mesh, perimeter and water stay valid for an interior dab on an
 * existing grid. Keep full builds for changes in topology or contacts. */
function interiorRelief(before: WorldViewV2, after: WorldViewV2, change: BoundsMm) {
  if (hasSpatialGround(before) || hasSpatialGround(after)) return false
  if (!before.floor.heightfield || !after.floor.heightfield || after.paths.length || after.environment.stageMode === 'landscape' || after.privacyMasks.length ||
      after.floor.nature?.enabled || after.floor.implicitWaterLevel !== before.floor.implicitWaterLevel ||
      !sameJsonValue(before.layers, after.layers)) return false
  const { x, y, width, height } = after.boundsMm
  if (change.x <= x || change.y <= y || change.x + change.width >= x + width || change.y + change.height >= y + height) return false
  const low = (values: readonly number[]) => values.reduce((min, h, i) => i % 2 ? Math.min(min, h) : min, 0)
  return low(before.floor.heightfield.rleMm) === low(after.floor.heightfield.rleMm) && !reliefTouchesWater(after, change)
}

function touchesWall(view: WorldViewV2, bounds: BoundsMm) {
  return view.walls.some(({ startMm: a, endMm: b, thicknessMm }) => {
    const margin = Math.max(thicknessMm, thicknessMm / 2 + 500) + 1
    return Math.max(a.x, b.x) + margin >= bounds.x && Math.min(a.x, b.x) - margin <= bounds.x + bounds.width &&
      Math.max(a.y, b.y) + margin >= bounds.y && Math.min(a.y, b.y) - margin <= bounds.y + bounds.height
  })
}

function sameVisualState(mounted: MountedView, view: WorldViewV2, pack: ThreeThemePack, options?: ThemePackLoadOptions): boolean {
  if (mounted.pack !== pack || mounted.view.packId !== view.packId ||
    mounted.packsSignature !== collectLoadedPacksKey(pack, options?.packs) ||
    mounted.weatheringLevel !== resolveWeathering(view.environment, view.packId) ||
    mounted.visualRevision !== options?.visualRevision) return false
  // Both floors were built together with the same complete set of packs.
  // Comparing every prop on two different floors cannot reveal a pack edit.
  const context = options?.spatial
  if (context?.composition === 'world' && mounted.spatial?.composition === 'world' &&
      context.scene === mounted.spatial.scene && mounted.view.floor.id !== view.floor.id && context.scene.floors.includes(view)) return true
  return !!mounted.localLights === usesLocalLights(view, pack, options) && !visibleEntityPacksChanged(mounted.view, view)
}

// Explicit surface references are authoritative in either mode. Only a
// legacy embedded floor/ground map is switched by the blend preference.
function blendsPlanTexture(view: WorldViewV2): boolean {
  return view.rooms.some(room => room.floorTextureAssetId && !room.surfaceAssetRef) ||
    view.terrainAreas.some(area => area.textureAssetId && !area.surfaceAssetRef)
}

function buildSky(tracker: ResourceTracker) {
  const uniformColors = {
    skyTop: { value: new THREE.Color('#7393b7') },
    skyHorizon: { value: new THREE.Color('#d0d6d9') },
    skyBottom: { value: new THREE.Color('#47413f') },
  }
  const material = new THREE.ShaderMaterial({
    uniforms: uniformColors,
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
    vertexShader: `
      varying vec3 vDirection;
      void main() {
        vDirection = position;
        vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position = clip.xyww;
      }
    `,
    fragmentShader: `
      uniform vec3 skyTop;
      uniform vec3 skyHorizon;
      uniform vec3 skyBottom;
      varying vec3 vDirection;
      void main() {
        float y = normalize(vDirection).y;
        vec3 below = mix(skyHorizon, skyBottom, smoothstep(0.0, 0.65, -y));
        vec3 above = mix(skyHorizon, skyTop, smoothstep(0.0, 0.82, y));
        gl_FragColor = vec4(y < 0.0 ? below : above, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  })
  const dome = tracker.trackObject(new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), material))
  dome.name = 'sky-dome'
  dome.frustumCulled = false
  dome.renderOrder = -100
  return { dome, uniformColors }
}

function selectionRing(tracker: ResourceTracker) {
  const ring = new THREE.Group()
  ring.name = 'selection-ring'
  for (const [inner, outer, opacity] of [[0.83, 1, 0.20], [0.89, 0.96, 0.87]]) {
    const material = new THREE.MeshBasicMaterial({ color: '#ffd179', transparent: true, opacity,
      depthWrite: false, toneMapped: false, side: THREE.DoubleSide })
    const band = new THREE.Mesh(new THREE.RingGeometry(inner, outer, 64), material)
    band.renderOrder = 3
    ring.add(band)
  }
  ring.visible = false
  ring.rotation.x = -Math.PI / 2
  return tracker.trackObject(ring)
}

function snowTexture(): THREE.DataTexture {
  const size = 16
  const pixels = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const alpha = 1 - THREE.MathUtils.smoothstep(Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2), 0.22, 1)
      pixels.set([255, 255, 255, Math.round(alpha * 255)], (y * size + x) * 4)
    }
  }
  const texture = new THREE.DataTexture(pixels, size, size)
  texture.magFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}

const snowParticleSize = 0.095

class WeatherLayer {
  readonly object: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> | THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
  private positions = new Float32Array(0)
  private seeds = new Float32Array(0)
  private count = 0
  private targetOpacity = 0
  private readonly color = new THREE.Color()

  constructor(private readonly kind: 'rain' | 'snow', tracker: ResourceTracker) {
    const geometry = new THREE.BufferGeometry()
    const settings = { transparent: true, opacity: 0, depthWrite: false, toneMapped: false }
    this.object = kind === 'rain' ? new THREE.LineSegments(geometry, new THREE.LineBasicMaterial(settings))
      : new THREE.Points(geometry, new THREE.PointsMaterial({ ...settings, size: snowParticleSize, map: snowTexture() }))
    this.object.name = `weather-${kind}`
    this.object.frustumCulled = false
    this.object.renderOrder = 4
    this.object.visible = false
    tracker.trackObject(this.object)
  }

  configure(preset: WeatherPreset, quality: ThreeQuality): void {
    this.targetOpacity = 0
    if (preset.particleKind !== this.kind || preset.particleCount <= 0) return
    const count = Math.max(1, Math.round(preset.particleCount * (quality === 'high' ? 1 : 0.5)))
    const stride = this.kind === 'rain' ? 6 : 3
    if (this.positions.length < count * stride) {
      this.positions = new Float32Array(count * stride)
      this.seeds = new Float32Array(count * 3)
      // A denser preset must keep the same placement for previously visible drops.
      let seed = this.kind === 'rain' ? 40343 : 21491
      for (let i = 0; i < this.seeds.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        this.seeds[i] = seed / 4294967296
      }
      const geometry = this.object.geometry
      geometry.dispose() // Release any GPU allocation for the old attribute before growing it.
      geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage))
    }
    this.count = count
    this.object.geometry.setDrawRange(0, count * stride / 3)
    this.color.set(preset.particleColor)
    this.targetOpacity = this.kind === 'rain' ? 0.38 : 0.76
  }

  update(elapsed: number, blend: number, bounds: THREE.Box3, shelter: RoofShelter | undefined, wind?: THREE.Vector2, detail = 1): void {
    const { object } = this
    const material = object.material
    material.opacity = THREE.MathUtils.lerp(material.opacity, this.targetOpacity, blend)
    material.color.lerp(this.color, blend)
    object.visible = this.count > 0 && material.opacity > 0.005
    if (!object.visible || object.layers.mask === 0) return

    const rain = this.kind === 'rain'
    const width = Math.max(12, (bounds.max.x - bounds.min.x) * 1.22)
    const depth = Math.max(12, (bounds.max.z - bounds.min.z) * 1.22)
    const height = Math.max(7, bounds.max.y - bounds.min.y + 4)
    const left = (bounds.max.x + bounds.min.x - width) / 2
    const back = (bounds.max.z + bounds.min.z - depth) / 2
    const fract = (value: number) => value - Math.floor(value)
    let at = 0
    const count = Math.ceil(this.count * Math.sqrt(detail))
    for (let i = 0; i < count; i++) {
      const px = this.seeds[i * 3], py = this.seeds[i * 3 + 1], pz = this.seeds[i * 3 + 2]
      const speed = rain ? 5.5 + px * 2.6 : 0.55 + pz * 0.8
      const drift = rain ? elapsed * 0.96 : elapsed * 0.48 + Math.sin(elapsed * 0.9 + py * 45) * 0.48
      const x = left + fract(px + drift * (wind?.x ?? 1) / width) * width
      const z = back + fract(pz + (wind ? drift * wind.y : elapsed * 0.22) / depth) * depth
      const y = bounds.min.y + fract(py - elapsed * speed / height) * height
      if (rain) {
        const tailX = x - 0.047 * (wind?.x ?? 1), tailY = y + 0.28 + px * 0.13, tailZ = z - (wind ? wind.y * 0.047 : 0.012)
        const fraction = shelter?.exposedFraction(tailX, tailY, tailZ, x, y, z) ?? 1
        if (fraction <= 0) continue
        this.positions[at++] = THREE.MathUtils.lerp(tailX, x, fraction)
        this.positions[at++] = THREE.MathUtils.lerp(tailY, y, fraction)
        this.positions[at++] = THREE.MathUtils.lerp(tailZ, z, fraction)
        this.positions[at++] = tailX
        this.positions[at++] = tailY
        this.positions[at++] = tailZ
      } else if (!shelter?.contains(x, y - snowParticleSize / 2, z)) {
        this.positions[at++] = x
        this.positions[at++] = y
        this.positions[at++] = z
      }
    }
    object.geometry.setDrawRange(0, at / 3)
    object.geometry.getAttribute('position').needsUpdate = true
  }
}

function replaceGroup(parent: THREE.Group, previous: THREE.Group, next: THREE.Group) {
  // Preserve the display and export order of terrain, buildings and props.
  const index = parent.children.indexOf(previous)
  parent.remove(previous)
  parent.add(next)
  if (index >= 0) {
    parent.children.pop()
    parent.children.splice(index, 0, next)
  }
}

function residentRasters(view: MountedView | undefined) {
  if (!view) return
  const rasters = new Map<string, NonNullable<TerrainScene['naturalPixels']>>()
  for (const terrain of [view.surfaces.terrain, ...view.world?.terrains ?? []]) {
    const pixels = terrain.naturalPixels
    if (pixels) rasters.set(pixels.view.floor.id, pixels)
  }
  return rasters
}

function residentDetailRoots(view: MountedView) {
  // The active floor lives outside world.group. Its hidden facade instances
  // need the same close-up shader preparation as the other resident floors.
  const active = view.surfaces.architecture.group
  return view.world ? [active, view.world.group] : [active]
}

function mountedRockTrackers(view: MountedView): ResourceTracker[] {
  return [view.tracker, view.surfaces.tracker, view.surfaces.structureTracker, ...view.world?.resourceTrackers() ?? []]
}

function pendingTerrainWork(terrain: TerrainScene) {
  return !!(terrain.pendingDetails || terrain.pendingFluidDetails || terrain.grass?.refining)
}

/** The detached return view gets one buffer allowance regardless of the
 * number of floors. Loading models or pending replacements still need the
 * active viewport, so they cannot enter this cache. */
function canRetainView(view: MountedView) {
  if (view.mediumSteps || view.surfaces.terrain.hasActiveDetailWorker || view.world?.terrains.some(t => t.hasActiveDetailWorker) ||
    view.replacedProps.length || view.unbatchedProps?.size || roomAdditions.has(view.surfaces.architecture) ||
    !stableAssets(view.view) || !view.siblingViews.every(stableAssets) || view.world?.hasReplacements) return false
  const trackers = mountedRockTrackers(view)
  let remaining = 128 * 1024 * 1024
  const sources = view.world ? new Map<THREE.Texture['source'], Set<string>>() : undefined
  for (const tracker of trackers) {
    if (tracker.installingModels || hasPendingRockResources(tracker)) return false
    const allowance = view.world ? remaining : (tracker === view.tracker ? 64 : 32) * 1024 * 1024
    remaining = tracker.remainingBufferBudget(allowance, true, sources)
    if (!(remaining >= 0)) return false
  }
  return true
}

/** A host may change a mutable draft even before it detaches a viewport.
 * Snapshot the projection when it is installed. A shallow freeze does not
 * protect nested coordinates, height samples or privacy masks. */
const immutableInputs = new WeakSet<object>()
function returnInputs(layer: WorldViewV2, floor: MountedView) {
  const seen = new Map<object, unknown>()
  function copy(value: unknown): unknown {
    if (!value || typeof value !== 'object' || immutableInputs.has(value)) return value
    if (seen.has(value)) return seen.get(value)
    let frozen = Object.isFrozen(value)
    if (Array.isArray(value)) {
      let output: unknown[] | undefined
      for (let i = 0; i < value.length; i++) {
        const child = copy(value[i])
        if (child !== value[i]) {
          output ??= value.slice()
          output[i] = child
          frozen = false
        }
      }
      if (!frozen) {
        output ??= value.slice()
        seen.set(value, output)
        return output
      }
    } else {
      const input = value as Record<string, unknown>
      let output: Record<string, unknown> | undefined
      for (const key of Object.keys(value)) {
        const child = copy(input[key])
        if (child !== input[key]) {
          output ??= { ...input }
          output[key] = child
          frozen = false
        }
      }
      if (!frozen) {
        output ??= { ...input }
        seen.set(value, output)
        return output
      }
    }
    immutableInputs.add(value)
    return value
  }
  return { layer: copy(layer) as WorldViewV2, scene: copy(floor.spatial?.scene), publicScene: copy(floor.publicScene),
    active: copy(floor.view), siblings: copy(floor.siblingViews), composition: floor.spatial?.composition }
}

function matchesReturnState(floor: MountedView, layer: WorldViewV2, inputs: ReturnType<typeof returnInputs>) {
  return inputs.composition === floor.spatial?.composition && sameJsonValue(inputs.layer, layer) &&
    sameJsonValue(inputs.publicScene, floor.publicScene) && sameJsonValue(inputs.scene, floor.spatial?.scene) &&
    sameJsonValue(inputs.active, floor.view) && sameJsonValue(inputs.siblings, floor.siblingViews)
}

function openingPose(view: WorldViewV2, spatial?: ThemePackLoadOptions['spatial'], focus?: PlanFocus) {
  const pose = spatial?.openingPose
  return pose && !focus && pose.floorId === view.floor.id &&
    (view.audience === 'gm' || pose.visibility === 'public') &&
    spatial.scene.cameraViewpoints.includes(pose) ? pose : undefined
}

function needsMirrorPrograms(mounted: MountedView) {
  if (mounted.view.privacyMasks.length || mounted.view.privacyVolumes?.length) return false
  const terrains = [mounted.surfaces.terrain, ...mounted.world?.terrains ?? []]
  return terrains.every(t => t.allowFluidReflection) && terrains.some(t => t.fluidSurfaces.length)
}

function* stageRockResources(trackers: readonly ResourceTracker[]): BuildSteps<boolean> {
  while (trackers.some(hasPendingRockResources)) if (yield 'frame') return false
  return true
}

function automaticRockDemand(views: readonly WorldViewV2[]): Set<RockLithology> {
  const demand = new Set<RockLithology>()
  if (typeof createImageBitmap !== 'function') return demand
  for (const view of views) {
    if (!hasRockMassHosts(view)) continue
    // Painted hosts may select a different family once their colour is decoded.
    // Their builders acquire the resolved lease when that finish is known.
    if (view.escarpments?.some(cliff => cliff.surfaceAssetRef) || view.terrainAreas.some(area => area.kind === 'ground' &&
      (area.surfaceAssetRef || area.textureAssetId || area.material === 'basalt-floor' || !usesNaturalSurfaceColor(area)))) continue
    for (const lithology of plannedLithologies(rockPlanForView(view)).values()) demand.add(lithology)
  }
  return demand
}

function disposeView(view: MountedView) {
  view.world?.dispose()
  disposeFloor(view)
}

function stampPropGrass(terrain: TerrainScene, node: PropNode3D, elapsed: number, previous?: THREE.Vector3): void {
  if (!node.visible) return
  const [width, depth] = node.userData.footprintM
  const { x, y, z } = node.position
  terrain.grass?.stamp(x, y, z, elapsed, Math.max(width, depth) * 0.35, previous?.x, previous?.z)
}

function viewportRenderer(canvas?: HTMLCanvasElement) {
  return new THREE.WebGLRenderer({ canvas, alpha: true, premultipliedAlpha: false,
    antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' })
}

let reserved: { renderer: THREE.WebGLRenderer; timer: ReturnType<typeof setTimeout> } | undefined

/** Only an explicit 3D open may overlap driver initialization with a file
 * read. The renderer has never seen project data. Expire a failed open. */
export function prewarmViewportRenderer() {
  if (reserved || typeof document === 'undefined') return
  const renderer = viewportRenderer()
  const timer = setTimeout(() => {
    if (reserved?.renderer !== renderer) return
    reserved = undefined
    renderer.dispose()
    renderer.forceContextLoss()
  }, 5000)
  reserved = { renderer, timer }
}

function takeViewportRenderer(owner: Document) {
  if (!reserved || reserved.renderer.domElement.ownerDocument !== owner) return
  const { renderer, timer } = reserved
  reserved = undefined
  clearTimeout(timer)
  if (!renderer.getContext().isContextLost()) return renderer
  renderer.dispose()
}

export class SceneweaveThreeEngine {
  private readonly scene = new THREE.Scene()
  private readonly environmentAtlas = new EnvironmentAtlas()
  private readonly tracker = new ResourceTracker()
  private renderer: THREE.WebGLRenderer
  private readonly camera = new THREE.PerspectiveCamera(40, 1, 0.05, 600)
  private readonly orthoCamera = new THREE.OrthographicCamera()
  private projectionMode: ProjectionMode = 'perspective'
  private planViewSlice?: ResolvedPlanViewSlice
  private readonly planResources = new PlanSliceResources()
  private planVisualPass?: SceneVisualPass
  private planShadowBounds?: THREE.Box3
  private orthoViewport?: OrthoViewport
  private get renderCamera() { return this.projectionMode === 'ortho-topdown' ? this.orthoCamera : this.camera }
  private readonly orbitDrag: OrbitDrag
  private orbitDamping = false
  private supportWarningIds = new Set<string>()
  private readonly supportWarnings = new THREE.Group()
  private supportWarningGeometry?: THREE.EdgesGeometry
  private supportWarningMaterial?: THREE.LineBasicMaterial
  private readonly controls: OrbitControls
  private readonly interaction = new InteractiveQuality()
  private fast = false
  private orbiting = false
  private detailsPending = false
  private readonly effectMetrics: RenderEffectMetrics = {
    fast: false, activeLocalLights: 0, reflectionDraws: 0, aoSamples: 0, tileInstances: 0, clippedTiles: 0,
    nearBuildings: 0, treesWithLeaves: 0, particles: 0, staticCaptureCount: 0, staticReuseCount: 0, targetBytes: 0,
  }
  private readonly browser: Window
  private readonly observer?: ResizeObserver
  private quality: ThreeQuality
  private readonly governor = new QualityGovernor()
  private profile: RenderProfilePreference
  private beforeClay?: RenderProfilePreference
  private requested: RenderFeatures
  private readonly capturing: boolean
  private interactionTime = 0
  private profileStart?: number
  private readonly pipeline = new RenderPipeline()
  private setupMs = 0
  private startup?: StartupTiming
  private installations = 0
  private activations = 0
  private viewpointChanges = 0
  private arrivals?: BuildSteps<void>
  private lastPose?: { pose: CameraViewpointV2; time: number; revision: number; frame: number; matrix: THREE.Matrix4;
    projection: THREE.Matrix4; selection: string | null }
  private readonly frameShadow = { calls: 0, triangles: 0, updates: 0 }
  private editorGuides = true
  private readonly onSelect?: (hit: SelectedEntity3D | null) => void
  private readonly onPick?: (hit: PickResult3D | null, additive?: boolean) => void
  private readonly sky = buildSky(this.tracker)
  private readonly fog = new THREE.Fog('#d0d6d9', 35, 110)
  private readonly sun = new THREE.DirectionalLight('#fff1d7', 2)
  private readonly hemisphere = new THREE.HemisphereLight('#bddaff', '#6e5647', 1.1)
  private readonly ambient = new THREE.AmbientLight('#fff2e6', 0.25)
  private readonly pointPool: THREE.PointLight[] = []
  private readonly lightPosition = new THREE.Vector3()
  private readonly rankedCameraPosition = new THREE.Vector3()
  private fogNear = 35
  private fogFar = 110
  private fogClarity = 1
  private readonly sunDirection = new THREE.Vector3(-0.5, 1, 0.46).normalize()
  private readonly sunShadowFocus = new SunShadowFocus()
  private readonly sunShadowCadence = new SunShadowCadence()
  private readonly sunShadowReceivers = new THREE.Box3()
  private readonly sunTarget = new THREE.Quaternion()
  private readonly sunOrientation = new THREE.Quaternion()
  private readonly windowColor = new THREE.Color('#ffd294')
  private readonly weather = [new WeatherLayer('rain', this.tracker), new WeatherLayer('snow', this.tracker)]
  private readonly ring = selectionRing(this.tracker)
  private readonly waterOutline = this.tracker.trackObject(new THREE.LineLoop(new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: '#ffd179', transparent: true, opacity: 0.9, depthWrite: false, depthTest: false, toneMapped: false })))
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointer = new THREE.Vector2()
  private placementPreview?: ReturnType<typeof createPlacementPreview>
  private placementMotion?: PlacementMotion3D
  private terrainPreview?: ReturnType<typeof createTerrainPreview>
  private selectionEnabled = true
  private press?: { id: number; x: number; y: number }
  private mounted?: MountedView
  private arrivalFeet?: WorldPointMm
  private arrivalRevision = 0
  private frameDelta = 0
  private refinement?: {
    steps: BuildSteps<MountedSurfaces>
    propsOnly?: boolean
    keepFlat?: boolean
    keepRoom?: { view: WorldViewV2; provider?: TerrainProviderV2 }
    keepTerrain?: boolean
    updateFoundations: boolean
    pendingArchitecture?: { revision: number; camera: THREE.Matrix4; firstNewRoom?: number }
    presentFirst: boolean
    source: WorldViewV2
    preview?: ReturnType<typeof previewFootprints>
  }
  /** One reversible edit. The current projection owns the shared structure
   * for a sculpt, or the shared ground for a flat room. */
  private previousSurfaces?: { view: WorldViewV2; surfaces: MountedSurfaces; expires: number } &
    ({ kind: 'sculpt' } | { kind: 'room'; after: WorldViewV2; terrainShared: boolean })
  private readonly recentFloors: { inputs: ReturnType<typeof returnInputs>; floor: MountedView
    portals?: PortalScattering
    mode: SurfaceTextureMode; expires: number }[] = []
  private retiredStructure?: ResourceTracker
  private retiredResources: ResourceTracker[] = []
  private readonly cleanup: Generator<void>[] = []
  private preparingSettings?: AbortController
  private settingsPreparation?: Promise<void>
  private preparingViewport?: AbortController
  private viewportPreparation?: Promise<void>
  private viewportWarming?: MountedView
  private opening?: { scene: THREE.Scene; moved: boolean; raf?: number; time?: number }
  private contextLife = new AbortController()
  private contextRestoration?: { ready: Promise<void>; finish: () => void }
  private rockUploadsPending = true
  private viewGeneration = 0
  private viewportRevision = 0
  private readonly viewportListeners = new Set<() => void>()
  /** Can be newer than the geometry after a lightweight host edit. */
  private layerView: WorldViewV2 | null = null
  private readonly layers = new Map<() => void, ThreeLayerHandleV2>()
  private siblingViews: readonly StackedFloorView3D[] = []
  private multiFloorGroup?: StackedFloors
  private stackedEcology = false
  private pendingFloors?: BuildSteps<StackedFloors>
  private pendingProjection?: ProjectionIntent & { steps: BuildSteps<MountedView> }
  private scheduledSlice?: () => void
  private sliceQueued = false
  private scopeBlocked = false
  private targetAtmosphere?: Atmosphere
  private look?: LightingLook
  private portals = new PortalScattering()
  private portalView?: MountedView
  private readonly previewLook = typeof window === 'undefined' ? undefined : parsePreviewLookOverride(window.location.search)
  private selectedId: string | null = null
  private roofMode: RoofMode = 'exterior'
  private mapLabels?: MapLabelLayer3D
  private surfaceTextureMode: SurfaceTextureMode
  private preset: CameraPreset = 'overview'
  private windowIntensity = 0
  private pointMultiplier = 1
  private activeLights = 0
  private elapsed = 0
  private fluidElapsed = 0
  private fluidPreview: FluidPreview3D = { paused: false, channel: 'surface' }
  private get refraction() { return this.pipeline.refraction }
  private get reflection() { return this.pipeline.reflection }
  private airEffects = new SceneAirEffects()
  private readonly canopy = new CanopyDetails()
  private clayInspection?: ClayInspection
  private get visualPass() { return this.pipeline.pass }
  private set visualPass(value: SceneVisualPass | undefined) { this.pipeline.pass = value }
  private programTarget?: THREE.WebGLRenderTarget
  private readonly visualPrograms = new WeakMap<SceneVisualPass, { key: string; job: Promise<unknown> }>()
  private visuals = resolveVisuals({ weather: 'clear' })
  private readonly wind = new THREE.Vector2()
  private rain = 0
  private motes?: SunMotes
  private readonly terrainMeshes: TerrainMeshCache
  private lastFrame?: number
  private readonly interactive: boolean
  private readonly staticExport: boolean
  private viewportFrame = 0
  private readonly onError?: EngineOptions['onError']
  private paused = false
  private frameId = 0
  private viewportWidth = 0
  private viewportHeight = 0
  private bufferWidth = 0
  private bufferHeight = 0
  private readonly presetTarget = new THREE.Vector3()
  private readonly presetPosition = new THREE.Vector3()
  private readonly orbitBoundary = new OrbitBoundary()
  private presetDistance = 0
  private disposed = false

  constructor(private readonly container: HTMLElement, options: EngineOptions = {}) {
    this.interactive = Boolean(options.interactive)
    this.staticExport = Boolean(options.staticExport)
    this.terrainMeshes = { fluid: new FluidMeshCache(), editable: this.interactive }
    this.onError = options.onError
    this.capturing = this.staticExport || !!options.capture
    this.profile = this.capturing ? { preset: 'high', adaptiveFallback: false }
      : parseRenderProfile(options.renderProfile) ?? { preset: options.quality ?? 'balanced', adaptiveFallback: options.automaticQuality ?? false }
    this.quality = this.profile.preset === 'high' ? 'high' : 'balanced'
    this.requested = this.capturing ? createExportRenderFeatures() : resolveRenderFeatures(this.profile)
    this.governor.setAutomatic(!!this.profile.adaptiveFallback && !this.requested.clay)
    this.surfaceTextureMode = options.surfaceTextureMode ?? 'blend-2d'
    this.onSelect = options.onSelect
    this.onPick = options.onPick
    this.browser = container.ownerDocument.defaultView ?? window
    this.renderer = this.createRenderer()
    const canvas = this.renderer.domElement
    canvas.style.display = 'block'
    canvas.style.touchAction = 'none'
    if (this.interactive) {
      canvas.style.width = canvas.style.height = '100%'
      canvas.style.objectFit = 'cover'
    }
    container.appendChild(canvas)

    this.controls = new OrbitControls(this.camera, canvas)
    if (THREE.TOUCH) this.controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN }
    if (THREE.MOUSE) {
      this.controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.PAN, RIGHT: null }
      this.controls.screenSpacePanning = false
    }
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.085
    this.controls.maxPolarAngle = Math.PI * 0.47
    this.controls.minDistance = 0.55
    this.controls.addEventListener('change', this.clearPlacementPreview)
    this.controls.addEventListener('start', this.beginOrbit)
    this.controls.addEventListener('change', this.orbitMotion)
    this.controls.addEventListener('end', this.endOrbit)
    this.orbitDrag = new OrbitDrag(canvas,
      () => this.controls.enabled && (!this.paused || !!this.opening) && this.projectionMode === 'perspective',
      (x, y) => this.rotateOrbit(x, y), this.beginOrbit, this.endOrbit)
    canvas.addEventListener('pointerdown', this.configurePanButton, true)
    canvas.addEventListener('webglcontextlost', this.onContextLost)
    canvas.addEventListener('webglcontextrestored', this.onContextRestored)
    this.sun.castShadow = true
    this.sun.shadow.bias = -0.0004
    this.sun.shadow.normalBias = 0.025
    this.sun.shadow.radius = 2.6
    this.scene.fog = this.fog
    this.waterOutline.name = 'water-selection'
    this.waterOutline.visible = false
    this.waterOutline.renderOrder = 4
    this.supportWarnings.name = 'gm-support-warnings'
    this.supportWarnings.visible = false
    this.scene.add(this.sky.dome, this.sun, this.sun.target, this.hemisphere, this.ambient, this.ring, this.supportWarnings,
      this.waterOutline, this.canopy.group, this.airEffects.group, ...this.weather.map(layer => layer.object))

    canvas.addEventListener('pointerdown', this.onPointerDown)
    canvas.addEventListener('pointermove', this.onPointerMove)
    canvas.addEventListener('pointerup', this.onPointerUp)
    canvas.addEventListener('pointercancel', this.onPointerCancel)
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.resize())
      this.observer.observe(container)
    }
    this.applyQualityBudget()
    this.setCameraPreset('overview')
    if (this.requested.clay) {
      this.applyClayMode(true)
      this.applyQualityBudget()
    }
    if (this.interactive && !this.capturing && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('clay') === '1') {
      this.setClayInspectionMode(true)
    }
    this.frameId = this.browser.requestAnimationFrame(this.animate)
  }

  private createRenderer(canvas?: HTMLCanvasElement): THREE.WebGLRenderer {
    const renderer = (this.interactive && !this.staticExport && !canvas && takeViewportRenderer(this.container.ownerDocument))
      || viewportRenderer(canvas)
    renderer.toneMapping = THREE.NeutralToneMapping
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.setClearAlpha?.(1)
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    // Three resets info at the start of each render, including the mirror.
    const shadow = renderer.shadowMap
    if (shadow.render && this.interactive) {
      const render = shadow.render.bind(shadow)
      shadow.render = (lights, scene, camera) => {
        const stats = renderer.info.render
        const { calls, triangles } = stats
        if (shadow.enabled && (shadow.autoUpdate || shadow.needsUpdate) && shadow.type === THREE.PCFShadowMap && scene === this.scene) {
          this.sunShadowCadence.drawShadowMap(lights, scene, camera, render)
        } else render(lights, scene, camera)
        this.frameShadow.calls += stats.calls - calls
        this.frameShadow.triangles += stats.triangles - triangles
        if (stats.calls > calls) this.frameShadow.updates++
      }
    }
    return renderer
  }

  /** A slow asset server must not hold the editor behind the loading overlay. */
  async prepareViewModels(view: WorldViewV2, pack: ThreeThemePack, options?: ThemePackLoadOptions): Promise<void> {
    const resolvePack = makePackResolver(pack, options?.packs)
    if (this.disposed || (options?.spatial?.composition !== 'world' && view.props.length < largeViewPropCount)
      || !view.props.some(prop => resolvePack(prop.packId).canUseCachedModel)) return
    let timer: number | undefined
    const deadline = new Promise<void>(resolve => { timer = this.browser.setTimeout(resolve, 800) })
    try {
      await Promise.race([preloadBuiltinHeroModels(view, pack, options?.packs, undefined, this.buildFeatures), deadline])
    } finally {
      this.browser.clearTimeout(timer)
    }
  }

  /** Prepare the hidden viewport without blocking the plan's input or animation. */
  async prepareViewport(view: WorldViewV2, pack: ThreeThemePack, preset: CameraPreset, signal?: AbortSignal, focus?: PlanFocus,
    options?: ViewportPreparation) {
    if (this.disposed || signal?.aborted) return
    if (this.staticExport || options?.spatial?.staticExport) {
      if (options?.resolveOpening) throw new Error('导出需要完整的空间投影')
      this.loadView(view, pack, options)
      this.setCameraPreset(preset, focus)
      return
    }
    // Clearing a view must also stop generators already uploading shaders
    // and meshes, even for callers that never supplied an abort signal.
    const previous = this.mounted?.view
    if (previous && (this.scopeBlocked || view.audience !== 'gm' || !this.layerView || !sameFloorPrivacy(this.layerView, view)
      || !sameSpatialPrivacy(this.mounted?.spatial, options?.spatial))) this.clearViewport()
    this.preparingViewport?.abort()
    this.preparingSettings?.abort()
    this.cancelProjection()
    if (this.restoreFloor(view, pack, preset, focus, options)) return
    const controller = this.preparingViewport = new AbortController()
    const started = performance.now()
    const abort = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    const job = this.viewportPreparation = this.buildViewport(view, pack, preset, controller.signal, focus, options)
    try {
      await job
      if (!controller.signal.aborted) {
        this.setupMs = performance.now() - started
        this.governor.resetSample()
      }
    } catch (error) {
      if (!controller.signal.aborted || signal?.aborted || error !== controller.signal.reason) throw error
    } finally {
      signal?.removeEventListener('abort', abort)
      if (this.preparingViewport === controller) this.preparingViewport = undefined
      if (this.viewportPreparation === job) this.viewportPreparation = undefined
    }
  }

  private showOverview(overview: NonNullable<ReturnType<typeof openingOverview>>, spatial: boolean, pose?: CameraViewpointV2, focus?: PlanFocus) {
    const { bounds, scene } = overview
    const span = Math.max(1, bounds.getSize(new THREE.Vector3()).length())
    const { camera, controls } = this
    camera.fov = pose?.verticalFovDeg ?? 40
    controls.maxPolarAngle = Math.PI * (spatial ? .985 : .47)
    controls.minDistance = pose ? .1 : .55
    if (pose) {
      controls.target.copy(spaceVector(pose.targetMm))
      camera.position.copy(spaceVector(pose.positionMm))
    } else {
      bounds.getCenter(controls.target)
      const tangent = Math.tan(THREE.MathUtils.degToRad(camera.fov * .5))
      let distance = .52 * span / Math.sin(Math.atan(tangent * Math.min(1, camera.aspect)))
      if (focus && focus.zoomPxPerM > 0) {
        controls.target.x = focus.centerMm.x / 1000
        controls.target.z = focus.centerMm.y / 1000
        distance = Math.min(distance, this.viewportHeight / (2 * focus.zoomPxPerM * tangent))
      }
      const direction = this.preset === 'tactical' ? new THREE.Vector3(.16, 1.55, .25) : new THREE.Vector3(.86, .84, 1)
      camera.position.copy(controls.target).addScaledVector(direction.normalize(), distance)
    }
    controls.maxDistance = Math.max(35, span * 4, camera.position.distanceTo(controls.target))
    camera.far = Math.max(300, controls.maxDistance * 2)
    camera.updateProjectionMatrix()
    controls.update()
    this.renderer.render(scene, camera)
    // Any movement before the first exact frame starts at this eye, not
    // the constructor's default camera on an empty board.
    this.orbitBoundary.remember(camera.position, controls.target)
    return this.opening = { scene, moved: false }
  }

  private checkOpeningCamera(mounted: MountedView) {
    if (!this.opening?.moved || !mounted.query) return
    // A coarse orbit has no collision mesh. Sweep to its last eye with the
    // finished projection before selecting LODs and presenting the first draw.
    this.orbitBoundary.constrain(this.camera.position, this.controls.target, mounted.query, mounted.bounds.max.y, this.orbitDamping)
    this.camera.lookAt(this.controls.target)
    this.camera.updateMatrixWorld()
  }

  private closeOverview(clear = false) {
    if (!this.opening) return
    if (this.opening.raf !== undefined) this.browser.cancelAnimationFrame(this.opening.raf)
    this.opening = undefined
    if (clear) {
      this.orbitDrag.stop()
      if (!this.contextRestoration) this.renderer.clear()
    }
  }

  private refreshOverview() {
    const opening = this.opening
    if (!opening || opening.raf !== undefined || this.disposed || this.contextRestoration) return
    opening.raf = this.browser.requestAnimationFrame(now => {
      if (this.opening !== opening || this.disposed) return
      opening.raf = undefined
      if (this.contextRestoration) return
      const dt = opening.time === undefined ? 1 / 60 : Math.min(.1, (now - opening.time) / 1000)
      opening.time = now
      this.updateOrbit(dt)
      this.renderer.render(opening.scene, this.camera)
    })
  }

  private async buildViewport(view: WorldViewV2, pack: ThreeThemePack, preset: CameraPreset, signal: AbortSignal,
    focus?: PlanFocus, options?: ViewportPreparation) {
    this.clearPortals()
    const generation = ++this.viewGeneration
    options = options && { ...options, packs: options.packs && new Map(options.packs) }
    const preserveCamera = this.mounted && samePlacementScope(this.mounted.view, view) && this.preset === preset && !focus &&
      !sameVisualState(this.mounted, view, pack, options)
    this.setPaused(true)
    this.preset = preset
    if (this.viewportFrame) {
      // A floor or audience change clears the old view and schedules a full
      // render of the filtered plan. Let that frame reach the compositor
      // before spending another build slice in its animation callback.
      await yieldToBrowser()
      await yieldToBrowser()
      if (this.disposed || signal.aborted || generation !== this.viewGeneration) return
    }
    // Network fetches overlap terrain generation. Missing models already have
    // a procedural fallback and replace it when their own request completes.
    let modelsPending = true
    const start = performance.now()
    const initial = spatialViews(view, options?.spatial, !!options?.resolveOpening)
    const pose = openingPose(view, options?.spatial, focus)
    let modelsMs = 0
    const done = () => { modelsMs = performance.now() - start; modelsPending = false }
    const visible = options?.spatial?.composition === 'world' ? options.spatial.scene.floors : [view]
    const models = Promise.all(visible.map(v => this.prepareViewModels(v, pack, options))).then(done, done)
    if (this.interactive && visible.length > 1) {
      void preloadFrontageDoors(visible, makePackResolver(pack, options?.packs), signal).catch(() => {})
    }
    let raster: ReturnType<typeof startGroundRasters>
    let releaseBake: ReturnType<typeof startRockBakes>
    const preload = new ResourceTracker()
    let next: MountedView | undefined
    let overview: ReturnType<typeof openingOverview>
    const cancelPreload = () => {
      if (overview && this.opening?.scene === overview.scene) this.closeOverview(true)
      preload.disposeAll()
    }
    signal.addEventListener('abort', cancelPreload, { once: true })
    let programs: ReturnType<typeof earlyProgramQueue> | undefined
    const layerSamples = new ResourceTracker()
    let interactiveMs: number | undefined
    let installed = false, published = false
    try {
      if (this.interactive && options?.onOverview && !this.contextRestoration && !this.mounted &&
        this.projectionMode === 'perspective') {
        overview = openingOverview([initial.view, ...initial.siblings])
        if (overview) {
          const navigation = this.showOverview(overview, !!options.spatial, pose, focus)
          interactiveMs = performance.now() - start
          options.onOverview(navigation)
        }
      }
      let layout = initial
      if (options?.resolveOpening) {
        const spatial = options.spatial
        if (!spatial || view.audience !== 'gm') throw new Error('仅主持人初始沙盘可延后计算支撑')
        const ready = await waitWithAbort(options.resolveOpening(signal), signal)
        if (this.disposed || signal.aborted || generation !== this.viewGeneration) return
        if (ready.view.sourceId !== view.sourceId || ready.view.audience !== view.audience || ready.view.floor.id !== view.floor.id ||
          ready.publicScene && (ready.publicScene.sourceId !== view.sourceId || ready.publicScene.audience !== 'player')) {
          throw new Error('不能跨受众、工程或楼层接续沙盘')
        }
        view = ready.view
        options = { ...options, resolveOpening: undefined, publicScene: ready.publicScene, spatial: { ...spatial, scene: ready.scene } }
        layout = spatialViews(view, options.spatial)
      }
      const scene = options?.spatial?.scene
      raster = startGroundRasters(options?.spatial?.composition === 'world' ? options.spatial.scene.floors : [view], this.buildFeatures)
      releaseBake = scene && this.interactive && !this.buildFeatures ? startRockBakes(scene, this.quality, signal, true) : undefined
      if (!this.viewportFrame && this.interactive) await yieldToBrowser()
      if (this.disposed || signal.aborted || generation !== this.viewGeneration) return
      const quality = this.quality
      const features = this.buildFeatures
      function* terrain(): BuildSteps<void> {
        if (scene && releaseBake) yield* prepareRockBakes(scene, quality, false)
        if (!features) void preloadRockPbrLithologies(automaticRockDemand([layout.view, ...layout.siblings]), preload)
        queueRockMaps?.(preload)
      }
      const shells = options?.spatial?.composition === 'world' ? options.spatial.scene.enclosures : view.enclosures
      const medium = this.requested.worldMedium === 'full' && requiresMediumPass(view.environment, shells) ? view.environment : undefined
      // Uploading the first anisotropic texture otherwise queries the driver
      // and can drain the pending shader links on ANGLE.
      this.renderer.capabilities?.getMaxAnisotropy()
      if (!this.mounted && this.interactive) programs = earlyProgramQueue(this.renderer, AbortSignal.any([signal, this.contextLife.signal]))
      const staged = new Set<THREE.Texture>()
      const queueBuffers = programs && medium && earlyTerrainBuffers(this.renderer, this.camera, programs.enqueueUpload)
      const queueRockMaps = programs && ((tracker: ResourceTracker, terrain?: THREE.Group) => {
        if (terrain) queueBuffers?.(tracker, terrain)
        // These maps have their own versioned upload cache. Ground rasters
        // still being written by the sampling worker must wait for the join.
        void awaitRockPbrReady(tracker).then(() => {
          for (const map of collectRockCustomTextures(tracker)) {
            if (!map.image || !map.version || map.isRenderTargetTexture || staged.has(map)) continue
            const image = map.image as { width?: number; height?: number }
            if (image.width === 1 && image.height === 1) continue
            staged.add(map)
            programs?.enqueueUpload(() => {
              if (!tracker.isDisposed()) uploadRockCustomTexture(this.renderer, map)
            })
          }
        })
      })
      const queue = programs ? (samples: THREE.Group, localLights: boolean) => {
        if (!this.contextRestoration) this.queueEditorPrograms(samples, localLights, medium, shells, undefined, programs?.prime, layerSamples)
      } : undefined
      next = await prepareBuild(WorldSceneAssembler.mount(view, pack, quality, this.surfaceTextureMode, this.terrainMeshes, raster?.pixels,
        this.interactive, queue, options, { modelsPending: () => modelsPending, layout, terrain: terrain(), queueRockMaps }, features),
        signal, this.interactive ? 5 : 14, this.interactive)
      releaseBake?.()
      const trackers = mountedRockTrackers(next)
      const decoding = new Set<HTMLImageElement>()
      for (const tracker of trackers) tracker.decodeImages(decoding)
      await waitWithAbort(Promise.all([
        ...trackers.map(awaitRockPbrReady),
        raster && prepareBuild(raster.complete(), signal),
        options?.spatial?.composition === 'world' && models,
      ]), signal)
      programs?.dispose()
      preload.disposeAll()
      await yieldToBrowser()
      if (this.contextRestoration) await waitWithAbort(this.contextRestoration.ready, signal)
      if (this.disposed || signal.aborted || generation !== this.viewGeneration) return
      const built = performance.now()
      this.layerView = view
      const first = !this.mounted
      installed = true
      this.viewportWarming = next
      this.installView(next, false)
      if (pose) {
        if (!this.opening?.moved) this.positionViewpoint(pose, next)
        this.setRoofMode(pose.roofMode)
      } else if (!this.opening?.moved && ((!first && !preserveCamera) || focus)) this.setCameraPreset(preset, focus)
      this.checkOpeningCamera(next)
      const installedAt = performance.now()
      const mounted = next
      await this.prepareWithContext(signal, warm => this.warmMountedViewport(mounted, trackers, warm))
      if (this.disposed || signal.aborted || generation !== this.viewGeneration || this.mounted !== next) return
      const ready = performance.now()
      this.viewportWarming = undefined
      const before = this.viewportFrame
      const navigated = this.opening?.moved
      this.checkOpeningCamera(next)
      this.closeOverview()
      this.renderFrame()
      // The workspace confirms its saved camera after mounting the host.
      // Reuse this complete frame only under the usual pose and revision checks.
      if (pose && !navigated && this.viewportFrame > before) this.rememberPose(pose)
      published = true
      next.detailPrograms = undefined
      this.programTarget?.dispose()
      this.programTarget = undefined
      await yieldToBrowser()
      if (!signal.aborted && this.mounted === next) this.startup = {
        modelsMs, mountMs: built - start, installMs: installedAt - built,
        warmupMs: ready - installedAt, firstFrameMs: performance.now() - ready,
        interactiveMs: interactiveMs ?? performance.now() - start, completeMs: performance.now() - start,
      }
    } finally {
      programs?.dispose()
      layerSamples.disposeAll()
      raster?.dispose()
      releaseBake?.()
      signal.removeEventListener('abort', cancelPreload)
      cancelPreload()
      overview?.dispose()
      if (this.viewportWarming === next) this.viewportWarming = undefined
      if (next && !published) {
        if (!installed) disposeView(next)
        else if (this.mounted === next && generation === this.viewGeneration) this.clearViewport()
      }
    }
  }

  private async prepareWithContext(signal: AbortSignal, prepare: (signal: AbortSignal) => Promise<void>) {
    for (;;) {
      signal.throwIfAborted()
      if (this.contextRestoration) await waitWithAbort(this.contextRestoration.ready, signal)
      const context = this.contextLife.signal
      try {
        await prepare(AbortSignal.any([signal, context]))
        if (!context.aborted) return
      } catch (error) {
        if (!context.aborted || signal.aborted) throw error
      }
    }
  }

  private async warmMountedViewport(next: MountedView, rockTrackers: ResourceTracker[], signal: AbortSignal) {
    signal.throwIfAborted()
    if (this.interactive && this.scene.matrixWorldAutoUpdate && this.layersPreserveSurfaces()) {
      this.scene.updateMatrixWorld()
      const floors = [next.surfaces, ...(next.world?.surfaces ?? [])]
      const viewport = { camera: this.camera, viewportHeight: this.renderer.domElement.height }
      const frame = this.effectFrame('viewport')
      await prepareBuild((function* () {
        // The first wind and lighting queries share the collision index.
        // Build it outside the synchronous draw-list snapshot.
        if (next.world && next.query) {
          next.query.mediumAt(worldPointMm(viewport.camera.position))
          yield
        }
        for (const { architecture, wallBatches, terrain } of floors) {
          if (next.world && terrain.grass) yield* terrain.grass.primeSteps(viewport.camera)
          yield* primeRoofTileSteps(architecture.group, viewport.camera, frame)
          if (!wallBatches.hasFastCandidates) continue
          // Apply the opening camera's detail level before merging. A last-
          // moment change of trim geometry otherwise refits the new batches.
          architecture.updateDetails?.(viewport.camera, frame)
          yield
          yield* wallBatches.prepareFast(viewport)
        }
      })(), signal, 5, true)
    }
    const pass = this.visualPass
    const spatial = !!pass && this.requested.worldMedium === 'full' && requiresMediumPass(next.view.environment, next.view.enclosures)
    const samples = this.viewportSamples(next)
    try {
      let warm: BuildSteps<void> | undefined
      const nearby: THREE.Mesh[] = []
      if (spatial) {
        next.trees.collectSources(nearby)
        next.world?.collectTreeSources(nearby)
      }
      const projection = pass && this.lightVolumesEnabled && this.look && !this.clayInspection && next === this.mounted && this.portalView !== next
        ? this.portals.projectSteps(next.view, next, this.scene) : undefined
      // Snapshot the compact draw list and actual weather choice together.
      this.renderFrame(true, spatial ? 1 : 0, () => {
        warm = warmViewport(this.renderer, this.scene, this.camera, !!pass, {
          spatial, reflection: this.requested.waterOptics === 'full' && needsMirrorPrograms(next), nearby, rockTrackers, owner: next.tracker, tools: next.editorSamples,
          detail: next.batches, priority: samples.roots,
          duringLink: projection,
          residentSources: spatial ? residentDetailRoots(next) : undefined,
          stageOptics: pass && (root => pass.stageMaterials(root, spatial ? next.view.environment : undefined, next.view.enclosures)),
          target: pass && this.warmupTarget(),
        })
      })
      const programs = pass && this.prepareVisualPrograms(pass, spatial ? next.view.environment : undefined, next.view.enclosures)
      const linking = warm && prepareBuild(warm, signal, 7, this.interactive)
      await Promise.all([linking, programs && waitWithAbort(programs, signal)])
      if (warm && projection && this.mounted === next && !signal.aborted) {
        this.portalView = next
        if (this.look) await prepareBuild(this.portals.primeSteps(worldPointMm(this.camera.position), this.quality,
          A4_LOOK_CALIBRATIONS[this.look], this.pointMultiplier), signal, 5, true)
      }
    } finally {
      samples.dispose()
    }
  }

  private warmupTarget() {
    return this.programTarget ??= new THREE.WebGLRenderTarget(1, 1, {
      type: this.supportsVisualPass() ? THREE.HalfFloatType : THREE.UnsignedByteType,
    })
  }

  private prepareVisualPrograms(pass: SceneVisualPass, medium?: EnvironmentV2, shells?: Readonly<WorldViewV2['enclosures']>, world = this.scene) {
    const ocean = medium?.globalWaterLevelMm !== undefined
    const stage = new THREE.Scene()
    stage.fog = world.fog
    if (ocean) world.traverseVisible(node => {
      if (node instanceof THREE.Light && node.layers.test(this.camera.layers)) stage.children.push(node)
    })
    const key = medium ? [!!shells?.some(shell => shell.sealMedium), ocean, this.renderer.shadowMap.enabled,
      ...stage.children.map(node => `${node.type}/${Number(node.castShadow)}`).sort()].join('/') : 'plain'
    const previous = this.visualPrograms.get(pass)
    if (previous?.key === key) return previous.job
    const job = medium ? pass.prepareMedium(this.renderer, world) : pass.prepare(this.renderer)
    if (job) {
      const preparation = { key, job }
      this.visualPrograms.set(pass, preparation)
      void job.catch(() => { if (this.visualPrograms.get(pass) === preparation) this.visualPrograms.delete(pass) })
    }
    return job
  }

  private viewportSamples(mounted: MountedView, air = this.airEffects) {
    const roots: THREE.Object3D[] = []
    const release: (() => void)[] = []
    const dispose = () => { for (const cleanup of release) cleanup() }
    const add = (sample?: { group: THREE.Group; dispose: () => void }) => {
      if (!sample) return
      roots.push(sample.group)
      release.push(sample.dispose)
    }
    try {
      const resolve = makePackResolver(mounted.pack, mounted.packs)
      const packs = [mounted.pack, ...mounted.packs?.values() ?? []]
      if (this.requested.motion !== 'off' && packs.some(pack => pack.renderRecipe?.air)) add(air.prepareWarmup(this.camera))
      if (this.requested.detail.treeOverview === 'standard' && !this.requested.clay && [mounted.view, ...mounted.siblingViews].some(view => view.props.some(prop => isWindTree(prop) &&
        (resolve(prop.packId).renderRecipe?.canopy?.density ?? 0) > 0))) roots.push(this.canopy.prepareWarmup())
      const roof = (structure: MountedArchitecture, view: WorldViewV2) => {
        const sample = prepareRoofTilePrograms(structure.architecture.group, this.requested)
        if (!sample) return
        add(sample)
        this.prepareArchitectureMaterials(mounted, structure, view, sample.group)
      }
      roof(mounted.surfaces, mounted.view)
      mounted.world?.surfaces.forEach((structure, i) => roof(structure, mounted.siblingViews[i]))
      return { roots, dispose }
    } catch (error) {
      dispose()
      throw error
    }
  }

  /** Submit the common lit and editor materials before terrain and model
   * generation. The normal warm-up checks completion and uploads buffers. */
  private queueEditorPrograms(samples: THREE.Group, localLights: boolean, medium?: EnvironmentV2,
    shells?: Readonly<WorldViewV2['enclosures']>, replacement?: { scene: THREE.Scene; pass?: SceneVisualPass },
    prime?: (materials: Set<THREE.Material>) => void, layerSamples?: ResourceTracker) {
    const renderer = this.renderer
    const scene = replacement?.scene ?? this.scene
    if (!replacement) this.resizeLightPool(localLights ? 0 : lightingBudget(this.requested).pointLights)
    const linear = planRenderFrame(this.getEffectiveRenderFeatures(), !!medium).composed
    const firstOptics = !replacement && medium && linear && !this.visualPass
    if (!replacement && linear && !this.visualPass) {
      this.visualPass = new SceneVisualPass(renderer, this.pipeline.captureScope)
      this.visualPass.applyFeatures(this.getEffectiveRenderFeatures(), !!medium)
      if (medium) this.visualPass.stageMedium(this.scene, medium, shells ?? [])
      void this.prepareVisualPrograms(this.visualPass, medium, shells)?.catch(() => {})
    }
    const previous = renderer.getRenderTarget()
    const target = linear ? this.warmupTarget() : null
    const pass = replacement ? replacement.pass : this.visualPass
    const fog = scene.fog
    try {
      // Three renders shadow maps without the colour scene's fog.
      const first = samples.children[0]
      if (medium || first instanceof THREE.Mesh && first.material instanceof THREE.MeshDepthMaterial) scene.fog = null
      // Reserve real array bindings for the complete set of floors. When
      // two channels already match, submit only the detached shader now.
      const ready = new THREE.Group()
      for (const node of samples.children) {
        if (node instanceof THREE.Mesh && (Array.isArray(node.material) ? node.material : [node.material]).some(waitingForPackLayers)) {
          const sample = layerSamples && packProgramSample(renderer, node, layerSamples)
          if (sample) ready.children.push(sample)
        } else ready.children.push(node)
      }
      // Match the final optical and indirect-light hooks even when this
      // batch has no water. Three caches onBeforeCompile per material key.
      pass?.stageMaterials(ready, medium, shells)
      if (target) renderer.setRenderTarget(target)
      if (firstOptics) {
        // Let the driver link while the floors are built. The representatives
        // in the final warm-up also submit the first actual point draws.
        const air = this.airEffects.prepareWarmup(this.camera)
        try {
          this.visualPass?.stageMedium(air.group, medium, shells ?? [])
          void compileMaterials(renderer, air.group, this.camera, this.scene).catch(() => {})
        } finally { air.dispose() }
      }
      if (ready.children.length) {
        const materials = renderer.compile(ready, this.camera, scene)
        prime?.(materials)
      }
      renderer.getContext().flush()
    } finally {
      pass?.finishStaging()
      scene.fog = fog
      if (target) renderer.setRenderTarget(previous)
    }
  }

  loadView(view: WorldViewV2, pack: ThreeThemePack, options?: ThemePackLoadOptions, mode: 'immediate' | 'edit' = 'immediate'): void {
    if (this.disposed) throw new Error('The Three.js engine has been disposed')
    // Studio confirms the exact projection once the host becomes visible.
    // Keep the warmed camera, pending arrival jobs and their generation intact.
    const ready = this.mounted
    if (ready && this.layerView === view && !this.scopeBlocked && !this.preparingViewport &&
      !this.pendingProjection && !this.preparingSettings && ready.publicScene === options?.publicScene &&
      ready.spatial?.scene === options?.spatial?.scene && ready.spatial?.composition === options?.spatial?.composition &&
      ready.spatial?.staticExport === options?.spatial?.staticExport && sameVisualState(ready, view, pack, options)) return
    const previous = this.mounted?.view
    const floorChange = previous && previous.floor.id !== view.floor.id
    const masked = previous && (this.scopeBlocked || previous.audience !== view.audience || previous.sourceId !== view.sourceId ||
      !this.layerView || !floorChange && !sameFloorPrivacy(this.layerView, view) ||
      !sameSpatialPrivacy(this.mounted?.spatial, options?.spatial) &&
        !(mode === 'edit' && this.interactive && !this.siblingViews.length &&
          sameSingleFloorPrivacy(this.layerView, view, this.mounted?.spatial, options?.spatial)))
    if (masked) {
      const wasPaused = this.paused
      this.clearViewport()
      if (!wasPaused) this.setPaused(false, 'next-frame')
    } else if (floorChange || previous && previous.audience === 'player' && this.layerView !== view) {
      this.mapLabels?.clear()
      this.renderer.clear()
      this.visualPass?.resetHistory()
    }
    this.cancelProjection()
    this.preparingViewport?.abort()
    this.preparingSettings?.abort()
    this.viewGeneration++
    const interactive = this.interactive
    const mounted = this.mounted
    const compatible = mounted && sameVisualState(mounted, view, pack, options)
    const spatial = options?.spatial
    const samePortals = mounted && this.samePortalInput(mounted, view, options)
    const publishPublicScene = () => {
      if (!mounted) return
      if (!samePortals) this.clearPortals()
      mounted.publicScene = options?.publicScene
    }
    if (compatible && this.layerView && onlyLookChanged(this.layerView.environment, view.environment)
      && sameJsonValue({ ...this.layerView, environment: view.environment }, view)
      && (!spatial && !mounted.spatial || spatial && mounted.spatial &&
        spatial.composition === mounted.spatial.composition && spatialEdit(mounted.spatial, spatial, view.floor.id) === 'atmosphere')) {
      publishPublicScene()
      return this.switchLook(mounted, view.environment, view, spatial)
    }
    // Moving the editing floor inside one resident world keeps the same
    // public geometry and source probes. Only the camera leg needs updating.
    if (interactive && compatible && spatial?.composition === 'world' && !spatial.staticExport
      && mounted.spatial?.composition === 'world'
      && !mounted.spatial.staticExport && mounted.view.floor.id !== view.floor.id
      && (mounted.spatial.scene === spatial.scene || onlyLookChanged(mounted.spatial.scene.environment, spatial.scene.environment)
        && sameJsonValue(mounted.view.environment, view.environment) && spatialEdit(mounted.spatial, spatial, view.floor.id) === 'atmosphere')
      && spatial.scene.floors.includes(view) && this.activateWorldFloor(mounted, view, spatial)) {
      publishPublicScene()
      return
    }
    const editable = compatible && (spatial || mounted.spatial) && samePlacementScope(mounted.view, view)
    if (editable && this.layerView === view && spatial && mounted.spatial?.scene === spatial.scene
      && mounted.spatial.composition === spatial.composition && mounted.spatial.staticExport === spatial.staticExport) {
      publishPublicScene()
      this.arrivals = this.primeArrivals(mounted)
      return
    }
    // A warm return from the plan applies the new view just before unpausing.
    // Reuse the complete same-scope GM scene until the animation loop publishes
    // its replacement. A floor, audience or document change cannot use it.
    const stage = editable && mode === 'edit' && interactive && view.audience === 'gm' && !this.staticExport
      && !spatial?.staticExport && !mounted.spatial?.staticExport && spatial?.composition !== 'xray'
      && (mounted.spatial?.composition ?? 'single') === (spatial?.composition ?? 'single')
    if (!stage) publishPublicScene()
    if (!stage && editable && spatial && mounted.spatial && this.updateProjection(mounted, view, spatial)) return
    const sameVisuals = compatible && !mounted.spatial && !options?.spatial
    if (this.previousSurfaces && ((!sameVisuals && !stage) || !sameJsonValue(this.previousSurfaces.view, view))) this.releasePreviousSurfaces()
    // A paused viewport can receive several edits at once. Apply lighting
    // independently so it doesn't turn a local edit into a full remount.
    if (interactive && sameVisuals && this.layerView && samePlacementScope(this.layerView, view) &&
      !sameJsonValue(this.layerView.environment, view.environment)) this.setEnvironment(view.environment)
    const old = this.layerView
    if (!interactive && this.refinement) this.refineTerrain(true)
    if (sameVisuals && old === view && (this.mounted?.view === view || options?.spatial)) return
    if (sameVisuals && old && this.mounted && samePlacementScope(this.mounted.view, view) &&
        sameJsonValue({ ...old, notes: view.notes, decals: view.decals, floor: { ...old.floor,
          underlay: view.floor.underlay, environmentPaint: view.floor.environmentPaint } }, view)) {
      this.mounted.view = this.layerView = view
      if (!sameJsonValue(old.decals, view.decals)) {
        if (this.mounted.decalLayer) {
          this.mounted.group.remove(this.mounted.decalLayer.group)
          this.mounted.decalLayer.dispose()
          this.mounted.decalLayer = undefined
        }
        if (view.decals?.length) {
          const provider = this.mounted.surfaces.terrainProvider
          const nextDecals = buildThreeDecalLayer(view, {
            sampleElevationMm: provider
              ? (xMm, yMm) => provider.getGroundHeightAt(xMm / 1000, yMm / 1000) * 1000
              : undefined,
          })
          this.mounted.decalLayer = nextDecals
          this.mounted.group.add(nextDecals.group)
        }
      }
      if (!sameJsonValue(old.floor.environmentPaint, view.floor.environmentPaint)) this.configurePaint(this.mounted, view.environment)
      this.syncLayers()
      this.renderFrame()
      return
    }
    if (sameVisuals && this.mounted && this.updateGround(this.mounted, view, interactive, mode === 'edit')) return
    const pendingSurface = !!this.refinement
    this.cancelRefinement()
    // Keep the last complete GM frame while welding a tunnel, editing an
    // island or changing the ocean. Never hold an earlier player projection
    // or a different floor over a privacy change. Exports stay synchronous.
    if (stage) {
      const job = { view, pack, selection: this.selectedId, options, pendingSurface }
      this.pendingProjection = Object.assign(job, { steps: this.prepareProjection(mounted, job) })
      return
    }
    const steps = WorldSceneAssembler.mount(view, pack, this.quality, this.surfaceTextureMode, this.terrainMeshes,
      residentRasters(this.mounted), this.interactive, undefined, options, undefined, this.buildFeatures)
    const staticExport = this.staticExport || !!spatial?.staticExport
    const next = staticExport ? ResourceTracker.buildStatic(() => finishBuild(steps)) : finishBuild(steps)
    this.layerView = view
    this.installView(next, !staticExport)
  }

  /** A story shot can change the editing floor while preserving the complete
   * audience projection. Never reuse geometry from a different projection. */
  private activateWorldFloor(m: MountedView, view: WorldViewV2, spatial: NonNullable<MountedView['spatial']>) {
    const { world, query } = m
    if (!world || !query || m.pendingProps.size || this.refinement) return false
    const layout = spatialViews(view, spatial)
    this.releasePreviousSurfaces()
    this.clearPlacementPreview()
    this.terrainPreview?.clear()
    this.placementMotion = undefined
    this.arrivalFeet = undefined
    this.press = undefined
    for (const prop of m.unbatchedProps ?? []) {
      m.batches.exclude(prop, false)
      this.clayInspection?.excludeProp(m.group, prop, false)
    }
    m.unbatchedProps = undefined
    if (!world.activate(m, layout.view, layout.siblings, this.scene)) return false
    this.activations++
    m.spatial = spatial
    m.siblingViews = layout.siblings
    m.datum = view.floor.elevationMm / 1000
    m.fillMaterials = undefined
    m.buildingPreview?.disposeAll()
    m.buildingPreview = undefined
    m.sculptGrid = undefined
    m.trees.spatial = query
    const { terrain, architecture } = m.surfaces
    if (terrain.grass && !m.grassPositions) {
      m.grassPositions = new Map([...m.props].map(([id, node]) => [id, node.position.clone()]))
    }
    const bulbs = m.group.userData.lightProxyGroup as THREE.Group | undefined
    if (bulbs) bulbs.visible = true
    else if (view.audience === 'gm') syncLightProxies(view, m.group, m.tracker)
    this.layerView = view
    this.terrainMeshes.fluid.clear()
    this.terrainMeshes.ground = this.terrainMeshes.rain = this.terrainMeshes.roads = undefined
    this.selectedId = null
    this.airEffects.reset()
    this.canopy.reset()
    this.visualPass?.cache.invalidate()
    this.setFluidPreview({ paused: false, channel: 'surface' })
    m.lampShadows?.setWalls(view)
    architecture.applyRoofMode(this.roofMode, this.camera.position, 1)
    this.watchArchitecture(m, m.surfaces)
    this.configurePaint(m, view.environment)
    this.rankLights(m)
    this.updateCameraRange(m)
    this.fitSunShadow()
    this.updateSelectionRing()
    this.syncLayers()
    this.arrivals = this.primeArrivals(m)
    return true
  }

  private cancelProjection() {
    this.cancelArrivals()
    const job = this.pendingProjection
    this.pendingProjection = undefined
    if (job) cancelBuild(job.steps)
  }

  private cancelArrivals() {
    if (this.arrivals) cancelBuild(this.arrivals)
    this.arrivals = undefined
    this.lastPose = undefined
  }

  private *primeArrivals(m: MountedView): BuildSteps<void> {
    const context = m.spatial
    if (!context || context.staticExport || !this.interactive || this.clayInspection) return
    const camera = this.camera.clone()
    const frame = { ...this.effectFrame('viewport'), fast: false }
    const roots = [m.surfaces, ...m.world?.surfaces ?? []]
    for (const pose of context.scene.cameraViewpoints) {
      if (this.mounted !== m || m.spatial !== context) return
      if (m.view.audience === 'player' && pose.visibility !== 'public' ||
        pose.floorId !== m.view.floor.id && !m.siblingViews.some(v => v.floor.id === pose.floorId)) continue
      camera.position.copy(spaceVector(pose.positionMm))
      if (camera.position.distanceToSquared(this.camera.position) < 1e-10 && this.camera.fov === pose.verticalFovDeg) continue
      camera.lookAt(spaceVector(pose.targetMm))
      camera.fov = pose.verticalFovDeg
      camera.updateProjectionMatrix()
      camera.updateMatrixWorld()
      if (this.lightVolumesEnabled && this.portalView === m && this.look) {
        yield* this.portals.primeSteps(pose.positionMm, this.quality, A4_LOOK_CALIBRATIONS[this.look], this.pointMultiplier)
      }
      for (const { architecture, terrain } of roots) {
        yield* primeRoofTileSteps(architecture.group, camera, frame)
        if (terrain.grass) yield* terrain.grass.primeSteps(camera)
        yield
      }
    }
  }

  /** Only continue CPU work between paints. A 'frame' yield is an explicit
   * wait for presentation, a worker or a GPU fence, never a reason to poll.
   * A new animation frame or edit may take ownership before the task runs. */
  private advanceEdit(kind: 'projection' | 'floors' | 'terrain', background = false): boolean {
    const slice = background ? 3 : undefined
    let more
    try {
      if (kind === 'projection') {
        more = this.advanceProjection(false, slice)
        if (background && !this.pendingProjection) this.renderFrame()
      } else if (kind === 'floors') {
        more = this.advanceFloors(false, slice)
        if (background && !this.pendingFloors) this.renderFrame()
      } else more = this.refineTerrain(false, slice)
    } catch (error) {
      if (kind === 'projection') this.cancelProjection()
      else if (kind === 'floors') this.pendingFloors = undefined
      else this.cancelRefinement()
      if (!this.onError) throw error
      this.onError(error)
      return false
    }
    if (more) this.queueEditSlice(kind, more)
    return true
  }

  private queueEditSlice(kind: 'projection' | 'floors' | 'terrain',
    steps: BuildSteps<MountedView> | BuildSteps<StackedFloors> | BuildSteps<MountedSurfaces>) {
    if (!this.interactive || this.paused || this.orbiting) return
    const scheduler = (this.browser as { scheduler?: { postTask(f: () => void, options: { priority: 'background' }): Promise<void> } }).scheduler
    if (!scheduler?.postTask) return
    this.scheduledSlice = () => {
      if (this.disposed || this.paused || this.scopeBlocked || this.contextRestoration || this.orbiting ||
        this.preparingViewport || this.preparingSettings || !this.mounted) return
      const active = this.pendingProjection?.steps ?? (!this.mounted.pendingProps.size &&
        (this.refinement?.steps ?? this.pendingFloors))
      if (steps === active) this.advanceEdit(kind, true)
    }
    // A background callback may be held back across several animation
    // frames. Replace its continuation instead of posting a queue of stale
    // captures of old geometry. A frame yield leaves no continuation.
    if (!this.sliceQueued) {
      this.sliceQueued = true
      void scheduler.postTask(() => {
        this.sliceQueued = false
        const run = this.scheduledSlice
        this.scheduledSlice = undefined
        run?.()
      }, { priority: 'background' })
    }
  }

  private advanceProjection(flush = false, budget = 4) {
    const job = this.pendingProjection
    if (!job || this.disposed || this.scopeBlocked || this.contextRestoration) return
    const deadline = performance.now() + budget
    let step = job.steps.next(flush)
    while (!step.done && (flush || step.value !== 'frame' && performance.now() < deadline)) step = job.steps.next(flush)
    if (job !== this.pendingProjection) return
    if (!step.done) return step.value === 'frame' ? undefined : job.steps
    this.pendingProjection = undefined
    this.layerView = job.view
    this.selectedId = job.selection
    const next = step.value
    if (next !== this.mounted) this.installView(next, false)
    else if (job.portals !== this.portals) this.clearPortals()
    next.publicScene = job.options?.publicScene
    if (job.portals && !this.clayInspection) {
      this.portals = job.portals
      this.portalView = next
    }
    this.viewportRevision++
    this.arrivals = this.primeArrivals(next)
    if (job.environment) this.setEnvironment(job.environment)
    if (job.layer) this.syncLayerView(job.layer)
    if (job.pose) this.applyViewpoint(job.pose.viewpoint, job.pose.arrive)
  }

  private *stagePortals(job: ProjectionIntent, next: MountedView, active = job.view,
    terrain?: THREE.Group): BuildSteps<void> {
    if (!this.lightVolumesEnabled || this.clayInspection || !this.look || !this.visualPass) return
    if (!terrain && next === this.mounted && this.samePortalInput(next, active, job.options)) {
      job.portals = this.portals
      return
    }
    const draft = new PortalScattering()
    const root = terrain ?? next.group
    // A whole-world public rock solve is indivisible. Start it with a fresh
    // frame budget, then stage the current eye's rays before the GPU swap.
    if (next.world && next !== this.mounted) yield 'frame'
    yield* draft.projectSteps(active, job.options ?? {}, next.world ? [next.world.group, root] : [root])
    if (next !== this.mounted && this.look) {
      yield* draft.primeSteps(worldPointMm(this.camera.position), this.quality, A4_LOOK_CALIBRATIONS[this.look], this.pointMultiplier)
    }
    job.portals = draft
  }

  /** A rigid object can move within a protected radius without displacing
   * any rocks. Prove the same structural, sky and ecology inputs on every
   * mounted floor, then publish all changed shelter bytes with the poses. */
  private *preparePoses(m: MountedView, job: ProjectionIntent, context: NonNullable<MountedView['spatial']>,
    lightsOnly: boolean): BuildSteps<boolean> {
    const { view } = job
    if (!this.layersAllowEdits() || this.refinement || m.pendingProps.size || this.siblingViews.length ||
      !m.spatial || !this.layerView || !sameJsonValue(context.scene.floors.find(v => v.floor.id === view.floor.id), view) ||
      !sameJsonValue(m.spatial.scene.floors.find(v => v.floor.id === view.floor.id), this.layerView)) return false
    const layout = spatialViews(view, context)
    const moved = new Set<string>()
    const commit: (() => void)[] = []
    let query = m.query
    if (!lightsOnly) {
      for (const [i, prop] of view.props.entries()) {
        if (sameJsonValue(prop, m.view.props[i])) continue
        const node = m.props.get(prop.id)
        if (!node || m.surfaces.terrain.bridgeRailPoses.has(prop.id) ||
          m.lights.some(light => light.parent === node || light.id.startsWith('prop/' + prop.id + '/'))) return false
        moved.add(prop.id)
      }
      const views = [layout.view, ...layout.siblings]
      // Managed terrain retains the filtered footprints for future bakes. A
      // genuine pose edit must replace that input even if contacts are off now.
      if (this.buildFeatures && views.some(v => participatesInRockContacts(v) || hasEdgeEcologyHost(v))) return false
      yield* prepareRockBakes(context.scene, this.quality)
      const old = [m.view, ...m.siblingViews]
      const surfaces = [m.surfaces, ...m.world?.surfaces ?? []]
      for (const [i, v] of views.entries()) {
        if (v.floor.id !== old[i].floor.id || geologyForView(v) !== geologyForView(old[i])) return false
        if (!participatesInRockContacts(v) && !hasEdgeEcologyHost(v)) continue
        const { tracker } = surfaces[i]
        const before = residentRockPlan(tracker)
        const plan = rockPlanForView(v, context.scene)
        if (before?.rejectedCount !== plan?.rejectedCount || !sameJsonValue(before?.instances, plan?.instances)) return false
        yield
        if (hasEdgeEcologyHost(v) && !(yield* sameRockEcology(tracker, v, context.scene, this.quality))) return false
        const contacts = rockContactsForView(v, context.scene, this.quality)
        if (!canReplaceRockContacts(old[i], tracker, contacts)) return false
        commit.push(() => { replaceRockContacts(old[i], tracker, contacts) })
        yield
      }
      query = compileSpatialQuery(context.scene, { activeFloorId: view.floor.id, composition: context.composition })
      // Exposure explicitly ignores prop solids. The per-floor checks above
      // establish identical geology, structures, seals and rock proxies. Keep
      // this one indexed function for moving foliage, but switch every hit,
      // medium and collision query to the new prop footprints.
      if (m.query && context.composition === 'world') query = { ...query, exposureAt: m.query.exposureAt }
      yield
    }
    yield* this.stagePortals(job, m)
    if (!this.layersAllowEdits() || m !== this.mounted) return false
    for (const update of commit) update()
    m.trees.spatial = m.query = query
    m.spatial = context
    m.siblingViews = layout.siblings
    m.world?.syncProjection(layout.siblings)
    this.clearPlacementPreview()
    if (lightsOnly) this.reconcileProps(m, view, new Set(), [], true)
    this.finishGroundEdit(m, layout.view, moved, false, false, false, undefined, view)
    this.visualPass?.resetHistory()
    return true
  }

  /** Only the newest intent reaches a frame. Spatial hits and visible meshes
   * switch together, even when welding takes several cooperative slices. */
  private *prepareProjection(m: MountedView, job: ProjectionIntent): BuildSteps<MountedView> {
    const { view, options } = job
    const context = options?.spatial
    const shells = context?.composition === 'world' ? context.scene.enclosures : view.enclosures
    const medium = this.requested.worldMedium === 'full' && requiresMediumPass(view.environment, shells)
    const switchPass = this.requested.worldMedium === 'full' && !this.clayInspection && SceneVisualPass.supportsMedium(this.renderer) &&
      (medium !== requiresMediumPass(m.view.environment, m.view.enclosures) ||
        (view.environment.globalWaterLevelMm !== undefined) !== (m.view.environment.globalWaterLevelMm !== undefined) ||
        !!shells?.some(e => e.sealMedium) !== !!m.view.enclosures?.some(e => e.sealMedium))
    if (!switchPass && (yield* this.prepareSculpt(m, job))) return m
    const change = !switchPass && m.spatial && context ? spatialEdit(m.spatial, context, view.floor.id) : undefined
    let bake = context && !this.buildFeatures && (!change || change === 'pose') ? startRockBakes(context.scene, this.quality) : undefined
    try {
      if (context && change) {
        if (change === 'pose' || change === 'lights') {
          if (yield* this.preparePoses(m, job, context, change === 'lights')) return m
        } else if (yield* this.prepareLocalProjection(m, job, context, change)) return m
      }
      yield
      if (context && !this.buildFeatures && change && change !== 'pose') bake = startRockBakes(context.scene, this.quality)
      if (context && bake) yield* prepareRockBakes(context.scene, this.quality, false)
      return yield* this.prepareReplacement(m, job, medium, switchPass, shells)
    } finally { bake?.() }
  }

  /** A brush may add the first spatial support to a legacy prop. Keep the
   * original batches and stage the new ground and query as a single edit.
   * Nothing mutates the displayed mesh while the next stroke can cancel it. */
  private *prepareSculpt(m: MountedView, job: ProjectionIntent): BuildSteps<boolean> {
    const before = this.layerView, { view, options } = job, spatial = options?.spatial
    if (!before || job.pendingSurface || m.world || this.siblingViews.length || m.pendingProps.size ||
      !this.layersPreserveSurfaces() || before.privacyMasks.length || before.privacyVolumes?.length ||
      !sculptChange(before, view) ||
      hasSpatialGround(before) || hasSpatialGround(view) || hasEdgeEcologyHost(before) || hasEdgeEcologyHost(view) ||
      [m.spatial, spatial].some(s => s && (s.composition !== 'single' || s.scene.floors.length !== 1 ||
        s.scene.enclosures.length || s.scene.privacyVolumes.length || s.scene.excavations.length)) ||
      !sameJsonValue(before.lights, view.lights) || before.props.length !== view.props.length ||
      !sameRelationSettings(before, view)) return false
    const moved = new Set<string>()
    for (const [i, p] of view.props.entries()) {
      const old = before.props[i]
      if (sameJsonValue(old, p)) continue
      const { elevationMm, supportElevationMm, spaceId } = p
      if (!sameJsonValue({ ...old, elevationMm, supportElevationMm, spaceId }, p)) return false
      moved.add(p.id)
    }
    const changes = reliefChanges(before, view)
    if (changes?.length !== 1) return false
    const layout = spatialViews(view, spatial)
    const query = spatial && compileSpatialQuery(spatial.scene, { activeFloorId: view.floor.id, composition: spatial.composition })
    // There are no rock hosts or cut openings here. The existing architecture
    // still describes all apertures. The light inputs use the new projection.
    yield* this.stagePortals(job, m, layout.view)
    const updateFoundations = !!view.walls.length && foundationsChanged(before, view, changes)
    const reusable = !updateFoundations && !this.layers.size && !this.rain && this.visuals.surface.drying >= 100 &&
      stableAssets(view)
    const cached = reusable && this.previousSurfaces?.kind === 'sculpt' && this.previousSurfaces.surfaces
    const restore = cached && cached.architecture === m.surfaces.architecture && sameJsonValue(this.previousSurfaces?.view, view)
    const refit = !restore && !updateFoundations && !this.rain && this.visuals.surface.drying >= 100 &&
      !m.surfaces.terrain.naturalPixels && m.surfaces.terrain.sampled && m.surfaces.terrainProvider &&
      hasNonZeroHeightfield(view.floor.heightfield) && interiorRelief(before, view, changes[0])
    let next: MountedSurfaces | undefined
    if (refit) {
      m.surfaces.terrainProvider = createTerrainProvider(layout.view)
      refitGround(m.surfaces.terrain, layout.view, m.surfaces.terrainProvider, changes)
    } else if (restore) {
      next = cached
      this.previousSurfaces = undefined
    } else next = yield* this.prepareSurfaces(m, layout.view, updateFoundations)
    const previous = m.surfaces
    for (const id of previous.terrain.bridgeRailPoses.keys()) if (!next?.terrain.bridgeRailPoses.has(id)) moved.add(id)
    m.spatial = spatial
    m.trees.spatial = m.query = query
    m.view = layout.view
    this.layerView = view
    this.controls.maxPolarAngle = spatial ? Math.PI * .985 : Math.PI * .47
    this.clearPlacementPreview()
    const finish = () => this.finishGroundEdit(m, layout.view, moved, true, false, false, undefined, view)
    if (next) this.installSurfaces(m, layout.view, next, finish, { retain: reusable ? before : undefined })
    else {
      this.refreshShelter(m)
      this.terrainPreview?.rebind(view, previous.terrain.group)
      finish()
    }
    this.visualPass?.resetHistory()
    return true
  }

  private *prepareLocalProjection(m: MountedView, job: ProjectionIntent, context: NonNullable<MountedView['spatial']>,
    change: NonNullable<ReturnType<typeof spatialEdit>>): BuildSteps<boolean> {
    const { view } = job
    if (change === 'shells') yield 'frame'
    if (change !== 'terrain') {
      yield* this.stagePortals(job, m)
      return this.updateProjection(m, view, context, change)
    }
    if (!this.layersAllowEdits() || m.siblingViews.some(hasEdgeEcologyHost)) return false
    const layout = spatialViews(view, context)
    const query = compileSpatialQuery(context.scene, { activeFloorId: view.floor.id, composition: context.composition })
    yield
    const next = yield* this.prepareSurfaces(m, layout.view, false)
    let prepared = false
    try {
      yield* this.stagePortals(job, m, layout.view, next.terrain.group)
      prepared = true
    } finally { if (!prepared) next.tracker.disposeAll() }
    const siblingCover = m.world && changedExcavationBounds(m.view, layout.view)
    m.spatial = context
    m.trees.spatial = m.query = query
    m.view = layout.view
    m.siblingViews = layout.siblings
    m.world?.syncProjection(m.siblingViews)
    this.layerView = view
    this.installSurfaces(m, m.view, next, undefined, { siblingCover })
    this.updateCameraRange(m)
    this.fitSunShadow()
    this.visualPass?.resetHistory()
    this.syncLayers()
    return true
  }

  /** Stage the exact variants against detached lighting. Only a change of
   * compositor defines needs a second pass and its own particle hooks. */
  private *prepareReplacement(m: MountedView, job: ProjectionIntent, medium: boolean, switchPass: boolean,
    shells: Readonly<WorldViewV2['enclosures']>): BuildSteps<MountedView> {
    const { view, pack, options } = job
    let next: MountedView | undefined
    let ready = false
    let pass: SceneVisualPass | undefined
    let air: SceneAirEffects | undefined
    try {
      if (switchPass && (medium || this.supportsVisualPass())) pass = new SceneVisualPass(this.renderer, this.pipeline.captureScope)
      const stage = new THREE.Scene()
      stage.fog = this.scene.fog
      stage.children = [this.sun, this.ambient, this.hemisphere, ...this.pointPool]
      const optics = switchPass ? pass : this.visualPass
      const queue = (samples: THREE.Group, localLights: boolean) => {
        if (!this.contextRestoration) this.queueEditorPrograms(samples, localLights, medium ? view.environment : undefined,
          shells, { scene: stage, pass: optics })
      }
      next = yield* WorldSceneAssembler.mount(view, pack, this.quality, this.surfaceTextureMode, this.terrainMeshes,
        residentRasters(m), this.interactive, queue, options, undefined, this.buildFeatures)
      const loaded = yield* stageRockResources(mountedRockTrackers(next))
      yield* this.stagePortals(job, next, next.view)
      if (loaded && !(yield)) {
        if (switchPass) air = new SceneAirEffects()
        yield* this.warmReplacement(next, this.quality, optics, air)
        // Do not add the first full shadow/optics pass to the final upload slice.
        yield 'frame'
      }
      if (switchPass) {
        this.visualPass = pass
        if (air) {
          this.airEffects.dispose()
          this.airEffects = air
          this.scene.add(air.group)
        }
      }
      ready = true
      return next
    } finally {
      if (!ready) {
        pass?.dispose()
        air?.dispose()
        if (next) disposeView(next)
      }
    }
  }

  private *warmReplacement(next: MountedView, quality: ThreeQuality, pass?: SceneVisualPass, air = this.airEffects,
    settings = false): BuildSteps<void> {
    // compileAsync changes the material's active program. Do not link the
    // live sky or resize the live shadow map for an off-screen replacement.
    const sun = this.sun.clone()
    const sky = this.sky.dome.clone()
    sky.material = this.sky.dome.material.clone()
    let samples: ReturnType<SceneweaveThreeEngine['viewportSamples']> | undefined
    try {
      const scene = new THREE.Scene()
      scene.fog = this.scene.fog
      const pool = Array.from({ length: next.localLights ? 0 : lightingBudget(this.requested).pointLights }, () => new THREE.PointLight(0xffffff, 0))
      scene.children = [sun, this.ambient, this.hemisphere, sky, ...pool,
        next.group, next.batches.group, next.surfaces.wallBatches.group]
      if (next.overview) scene.children.push(next.overview.group)
      if (next.world) scene.children.push(next.world.group)
      const grass = next.surfaces.terrain.grass
      if (grass) {
        grass.update(this.camera, this.elapsed, this.wind, this.environmentAtlas)
        scene.children.push(grass.group)
        yield
      }
      const spatial = !!pass && this.requested.worldMedium === 'full' && requiresMediumPass(next.view.environment, next.view.enclosures)
      const detailFrame = { ...this.effectFrame('viewport'), quality }
      this.updateEcologyFrame(next, detailFrame)
      if (next.world && next.query) next.world.update(this.camera, detailFrame, this.wind, this.visuals.wind.sway,
        this.environmentAtlas, next.query, 0, this.visuals, this.sunDirection)
      yield
      const prepared = samples = this.viewportSamples(next, air)
      const nearby: THREE.Mesh[] = []
      if (spatial) {
        next.trees.collectSources(nearby)
        next.world?.collectTreeSources(nearby)
      }
      let warm: BuildSteps<void> | undefined
      const batch = () => this.drawBatches(next, scene, () => {
        warm = warmViewport(this.renderer, scene, this.camera, !!pass,
          { background: true, spatial, reflection: this.requested.waterOptics === 'full' && needsMirrorPrograms(next), nearby, programsOnly: true, priority: prepared.roots,
            replacement: this.scene, owner: next.tracker, upload: true, rockTrackers: mountedRockTrackers(next),
            residentSources: residentDetailRoots(next),
            tools: next.editorSamples, detail: next.batches, target: pass && this.warmupTarget(),
            stageOptics: pass && (root => pass.stageMaterials(root, spatial ? next.view.environment : undefined, next.view.enclosures)) })
      })
      if (next.world) next.world.render(batch)
      else batch()
      // A projection may request a synchronous flush. A settings job keeps
      // its own time budget and can submit links in this same slice.
      if (yield settings ? undefined : 'frame') return
      const compile = pass && pass !== this.visualPass
        ? this.prepareVisualPrograms(pass, spatial ? next.view.environment : undefined, next.view.enclosures, scene) : undefined
      let waiting = !!compile, failure: unknown
      void compile?.then(() => { waiting = false }, error => { failure = error; waiting = false })
      if (warm) yield* warm
      while (waiting) if (yield 'frame') return
      if (failure) throw failure
    } finally {
      samples?.dispose()
      releaseMaterial(sky.material)
      sun.shadow.dispose()
    }
  }

  /** Changing a seal or the sky must not re-upload the rock, buildings or
   * hundreds of animated props. The optical, weather, picking and movement
   * consumers switch to one new audience projection on the same frame. */
  private updateProjection(m: MountedView, view: WorldViewV2, context: NonNullable<ThemePackLoadOptions['spatial']>,
    change = spatialEdit(m.spatial!, context, view.floor.id)) {
    const previous = m.spatial!
    const oldView = m.view
    if (!change || change === 'terrain' || change === 'lights' || change === 'pose') return false
    if ((change === 'props' || change === 'shells') && this.siblingViews.some(({ view: sibling }) => hasEdgeEcologyHost(sibling))) return false
    if (previous.scene === context.scene && this.layerView !== view && !sameJsonValue(this.layerView, view)) return false
    if (change === 'same' && this.layerView === view && previous.scene === context.scene) {
      if (previous.composition !== context.composition) {
        m.spatial = context
        // Single and x-ray share the active view and query. Preserve the
        // original content snapshot, including any mutable input copies.
        if (m.returnState?.layer === view) m.returnState.inputs.composition = context.composition
        this.syncLayers()
      }
      return true
    }
    const layout = spatialViews(view, context)
    if (change === 'props') {
      if (!this.interactive || !this.layersAllowEdits() || this.refinement) return false
      // Ground contact and geometry dependencies need the staged rebuild.
      if (m.surfaces.terrain.naturalPixels || m.surfaces.terrain.fluidSurfaces.length || view.paths.some(p => p.kind === 'bridge')) return false
    }
    if (change === 'shells') {
      const old = m.group.children.find((child): child is THREE.Group => child instanceof THREE.Group && child.name === 'enclosures')
      const tracker = m.world?.tracker ?? m.tracker
      const next = layout.view.enclosures?.length ? buildEnclosureGroup(layout.view.enclosures, tracker, false, old) : undefined
      if (old && next) replaceGroup(m.group, old, next)
      else if (next) m.group.add(next)
      else if (old) old.removeFromParent()
      if (old) tracker.disposeDetached([old], m.group)
    }
    if (change === 'props' || change === 'shells') {
      const query = compileSpatialQuery(context.scene, { activeFloorId: view.floor.id, composition: context.composition })
      if (change === 'props' && !this.updateGround(m, view, true)) return false
      m.trees.spatial = m.query = query
    }
    m.spatial = context
    m.siblingViews = layout.siblings
    m.view = layout.view
    this.layerView = view
    if (change === 'shells' || change === 'atmosphere') {
      m.world?.syncProjection(layout.siblings)
      if (change === 'shells') {
        m.surfaces.terrain.grass?.setSpatialShelter(m.view)
        this.refreshShelter(m, changedSealBounds(oldView, m.view))
        m.bounds = playableBounds(m.view, m.group, m.surfaces.terrain, m.staticBounds, m.unbatchedProps)
        if (m.world) m.bounds.union(m.world.bounds)
        m.center.y = (m.bounds.min.y + m.bounds.max.y) / 2
        this.updateCameraRange(m)
        this.fitSunShadow()
        this.visualPass?.resetHistory()
      }
      this.setEnvironment(view.environment)
    }
    this.syncLayers()
    if (!this.pendingProjection && (!this.interactive || this.paused)) this.renderFrame()
    return true
  }

  /** Reconcile changes by entity id when mounted layers support in-place edits. */
  private updateGround(m: MountedView, view: WorldViewV2, interactive: boolean, stageRoom = false): boolean {
    const old = this.layerView
    if (!old || view.audience !== 'gm' || !samePlacementScope(m.view, view) ||
        !this.layersAllowEdits()) return false
    const { heightfield, implicitWaterLevel, nature, environmentPaint, underlay, terrainLandforms } = view.floor
    const { boundsMm } = view
    const resized = !sameJsonValue(old.boundsMm, boundsMm)
    // Landform handles are editor metadata. Their terrain effect is already
    // represented by the heightfield, so they must not remount the map.
    const floor = { ...old.floor, heightfield, implicitWaterLevel, nature, environmentPaint, underlay, terrainLandforms,
      boundsMm: view.floor.boundsMm, name: view.floor.name }
    const { props, paths, terrainAreas, rooms, walls, lights, buildings, notes, privacyMasks, assets, name, extensions, layers, grid } = view
    if (!sameJsonValue({ ...old, floor, boundsMm, props, paths, terrainAreas, rooms, walls, lights, buildings, notes, privacyMasks,
      derivedRelations: view.derivedRelations, relations: view.relations,
      assets, name, extensions, layers, grid }, view)) return false
    const paintChanged = !sameJsonValue(old.floor.environmentPaint, environmentPaint)
    const gridChanged = !sameJsonValue(old.grid, grid)
    const assetChanged = (id?: string) => !!id && !sameJsonValue(old.assets[id], assets[id])
    const areasChanged = resized || !sameJsonValue(old.terrainAreas, terrainAreas) || terrainAreas.some(area => assetChanged(area.textureAssetId))
      || !sameJsonValue(old.derivedRelations?.waterRegions, view.derivedRelations?.waterRegions)
      || !sameJsonValue(old.derivedRelations?.falls, view.derivedRelations?.falls)
      || !sameJsonValue(old.derivedRelations?.waterfronts, view.derivedRelations?.waterfronts)
    const wallsChanged = !sameJsonValue(old.walls, walls)
    const buildingChanged = wallsChanged || !sameJsonValue(old.rooms, rooms) || !sameJsonValue(old.buildings, buildings) ||
      !sameJsonValue(old.derivedRelations?.foundations, view.derivedRelations?.foundations) ||
      !sameJsonValue(old.derivedRelations?.fenceWallIds, view.derivedRelations?.fenceWallIds) ||
      !sameJsonValue(old.privacyMasks, privacyMasks) || rooms.some(room => assetChanged(room.floorTextureAssetId))
    const lightsChanged = buildingChanged || !sameJsonValue(old.lights, lights)
    // Most stamps and their undos only change a short tail. Shared immutable
    // entries keep their nodes unless a referenced asset or grid size changed.
    let first = 0
    const common = Math.min(old.props.length, props.length)
    if (!gridChanged) while (first < common) {
      const p = props[first]
      if (p !== old.props[first] || assetChanged(p.modelAssetId) || assetChanged(p.textureAssetId) || assetChanged(p.sideTextureAssetId)) break
      first++
    }
    const original = new Map(old.props.slice(first).map(p => [p.id, p] as const))
    const added: WorldViewV2['props'] = []
    const moved = new Set<string>()
    for (let i = first; i < props.length; i++) {
      const prop = props[i]
      const before = original.get(prop.id)
      original.delete(prop.id)
      if (m.pendingProps.has(prop.id)) {
        // An edit may arrive before this part of an earlier fill was drawn.
        m.pendingProps.set(prop.id, prop)
        if (!sameJsonValue(before, prop)) moved.add(prop.id)
        continue
      }
      const modelChanged = before?.packId !== prop.packId || (gridChanged && prop.token?.footprint.mode === 'cells') ||
        assetChanged(prop.modelAssetId) || assetChanged(prop.textureAssetId) || assetChanged(prop.sideTextureAssetId)
      if (!modelChanged && sameJsonValue(before, prop)) continue
      const { positionMm, rotationDeg, elevationMm, roomId } = prop
      if (modelChanged || !before || !sameJsonValue({ ...before, positionMm, rotationDeg, elevationMm, roomId }, prop)) added.push(prop)
      moved.add(prop.id)
    }
    const removed = new Set(original.keys())
    for (const prop of added) if (m.props.has(prop.id)) removed.add(prop.id)
    const relief = buildingChanged || areasChanged || !sameJsonValue(old.floor.heightfield, heightfield)
    const natureChanged = !sameJsonValue(old.floor.nature, nature) ||
      !!m.surfaces.terrain.naturalPixels && (old.relations?.autoVegetation === false) !== (view.relations?.autoVegetation === false) &&
      paths.some(path => effectiveFluidBridgeProfile(view, path) !== undefined)
    const pathsChanged = !sameJsonValue(old.paths, view.paths) || !sameJsonValue(old.derivedRelations?.junctions, view.derivedRelations?.junctions) ||
      fluidBridgeProfilesChanged(old, view)
    const propsChanged = moved.size > 0 || removed.size > 0
    const layersChanged = !sameJsonValue(old.layers, layers)
    const rocksChanged = (relief || pathsChanged || propsChanged || layersChanged || natureChanged) &&
      (hasEdgeEcologyHost(view) || hasEdgeEcologyHost(this.refinement?.source ?? m.view))
    const groundChanged = relief || natureChanged || old.floor.implicitWaterLevel !== implicitWaterLevel || pathsChanged || rocksChanged
    if (buildingChanged || areasChanged || natureChanged || resized || privacyMasks.length) m.sculptGrid = undefined
    if (!groundChanged && !lightsChanged && !moved.size && !removed.size) {
      m.view = this.layerView = view
      if (paintChanged) this.configurePaint(m, view.environment)
      this.syncLayers()
      if (!interactive) this.renderFrame()
      return true
    }
    const contact = (moved.size || removed.size) && (m.surfaces.terrain.naturalPixels || m.surfaces.terrain.fluidSurfaces.length ||
      view.paths.some(path => path.kind === 'bridge'))
    const oldRails = m.surfaces.terrain.bridgeRailPoses
    let changedGround: boolean | BoundsMm = relief
    const finish = (draw: boolean) => {
      if (interactive && added.length > propChunkSize) {
        // The command is already atomic. Materialize a large addition in
        // spatially coherent groups, retaining picking on each finished part.
        const cell = (mm: number) => Math.floor(mm / 64000)
        added.sort((a, b) => cell(a.positionMm.y) - cell(b.positionMm.y) || cell(a.positionMm.x) - cell(b.positionMm.x))
        for (const prop of added.splice(propChunkSize)) m.pendingProps.set(prop.id, prop)
      }
      const tailOnly = first === common && !groundChanged && !lightsChanged && !contact && !m.pendingProps.size
      if (added.length || removed.size || lightsChanged) this.reconcileProps(m, view, removed, added, lightsChanged, tailOnly)
      for (const id of oldRails.keys()) if (!m.surfaces.terrain.bridgeRailPoses.has(id)) moved.add(id)
      const appended = first === old.props.length && added.length === moved.size && added.length && !removed.size
        && !groundChanged && !lightsChanged && !contact && !m.unbatchedProps && !this.layers.size ? added : undefined
      this.finishGroundEdit(m, view, moved, changedGround, natureChanged || areasChanged || paintChanged, draw, appended)
    }
    if (interactive && (groundChanged || contact)) {
      const source = this.refinement?.source ?? old
      const stagedRoom = this.refinement?.keepRoom
      if ((buildingChanged || resized) && stagedRoom && !m.spatial && !this.layers.size && !this.siblingViews.length &&
        !this.refinement?.keepFlat && sameJsonValue(stagedRoom.view, view)) {
        this.cancelRefinement()
        m.surfaces.terrainProvider = stagedRoom.provider
        this.terrainPreview?.rebind(view, m.surfaces.terrain.group)
        this.clearPlacementPreview()
        finish(false)
        return true
      }
      const spare = this.previousSurfaces
      if ((buildingChanged || resized) && spare?.kind === 'room' && !this.refinement && !this.layers.size && !this.siblingViews.length &&
        !m.spatial && !m.pendingProps.size && !m.buildingPreview && !this.rain && this.visuals.surface.drying >= 100 &&
        sameJsonValue(spare.after, old) && sameJsonValue(spare.view, view)) {
        this.previousSurfaces = undefined
        this.clearPlacementPreview()
        this.installSurfaces(m, view, spare.surfaces, () => finish(false), {
          keepRoom: { view: old, provider: m.surfaces.terrainProvider },
        })
        return true
      }
      const addition = buildingChanged && roomAdditions.get(m.surfaces.architecture)
      if (addition && !this.refinement && !m.surfaces.terrain.sampled && !this.layers.size && !this.siblingViews.length &&
        sameJsonValue(addition.after, old) && sameJsonValue(addition.before, view)) {
        const { base, extra } = addition
        addition.unsubscribe()
        replaceGroup(m.group, m.surfaces.architecture.group, base.architecture.group)
        Object.assign(m.surfaces, base)
        extra.architecture.group.removeFromParent()
        this.retire(extra.structureTracker)
        this.clearPlacementPreview()
        this.clearPortals()
        this.refreshShelter(m)
        this.renderer.renderLists.dispose()
        finish(false)
        return true
      }
      const propsOnly = !groundChanged && (!this.refinement || this.refinement.propsOnly === true)
      const changes = relief && !buildingChanged && !areasChanged ? reliefChanges(old, view) : undefined
      const raised = hasSpatialGround(view) || hasNonZeroHeightfield(heightfield)
      const needsTerrain = !!m.surfaces.terrainProvider || raised
      // A street-wide wall/roof rebuild can take several frames. For edits to
      // existing houses keep the last presented street behind the edit guide
      // until the replacement (including the new roof shelter) is ready.
      const pending = this.refinement?.pendingArchitecture
      const canStage = buildingChanged && !m.buildingPreview && !this.siblingViews.length && this.layersPreserveSurfaces() &&
        !privacyMasks.length && !old.privacyMasks.length && !view.privacyVolumes?.length && !old.privacyVolumes?.length
      // The first room can introduce several new shader variants. Give the
      // exact outline a frame before compiling them, even on a small map.
      // Stamps with preloaded materials keep their own tracker and fast path.
      const append = canStage && stageRoom && this.asyncViewport() && !layersChanged && !resized &&
        rooms.length === old.rooms.length + 1 && old.rooms.every((room, i) => room.id === rooms[i].id)
      const firstNewRoom = append ? pending?.firstNewRoom ?? old.rooms.length : !buildingChanged ? pending?.firstNewRoom : undefined
      const deferArchitecture = buildingChanged ? append || canStage && walls.length >= largeWallCount && editedHouseShape(old, view)
        : !!pending
      const updateFoundations = deferArchitecture || (!buildingChanged && walls.length > 0 &&
        (!!this.refinement?.updateFoundations || needsTerrain && relief && foundationsChanged(old, view, changes)))
      const dryRoom = canStage && !this.refinement && !m.spatial && !this.layers.size && !m.pendingProps.size &&
        !this.rain && this.visuals.surface.drying >= 100 && !areasChanged && !pathsChanged && !natureChanged && !propsChanged
      const keepTerrain = dryRoom && !needsTerrain && !m.surfaces.terrain.sampled && !m.surfaces.terrain.naturalPixels &&
        sameFlatGround(old, view)
      // The old mesh must remain exact for undo. While the new foundations
      // are staged the preview already shows the authored room footprint.
      // Resizing can also rebuild the complete floor and its foundations.
      // Retain one reversible pair only when no prop or asset is replaced.
      const resizePair = resized && !buildingChanged && !this.refinement && !m.spatial && !this.layers.size && !this.siblingViews.length &&
        !m.pendingProps.size && !m.buildingPreview && !this.rain && this.visuals.surface.drying >= 100 &&
        !old.privacyMasks.length && !privacyMasks.length && !view.privacyVolumes?.length && !old.privacyVolumes?.length &&
        !propsChanged && !gridChanged && !layersChanged && sameJsonValue(old.assets, assets) && !rocksChanged
      const keepRoom = (resizePair || dryRoom && append && sameJsonValue({ ...old, rooms, walls, buildings }, view)) &&
        !this.paused && !roomAdditions.has(m.surfaces.architecture) &&
        !hasSpatialGround(old) && !hasSpatialGround(view) && stableAssets(view) &&
        !m.surfaces.tracker.installingModels && !m.surfaces.structureTracker.installingModels
        ? { view: old, provider: m.surfaces.terrainProvider } : undefined
      // Only the first stroke leaves the outgoing flat mesh intact. Later
      // strokes refit the live mesh, so it cannot represent their undo state.
      const firstStroke = !m.surfaces.terrain.sampled && !m.surfaces.terrainProvider && raised
      const isolated = (firstStroke || spare?.kind === 'sculpt') && !this.refinement && changes?.length === 1 && !updateFoundations &&
        !this.layers.size && !this.siblingViews.length && !privacyMasks.length && !paths.length &&
        !nature && !Object.keys(assets).length && !m.pendingProps.size && !this.rain &&
        this.visuals.surface.drying >= 100 && m.surfaces.stageMode === 'plinth' &&
        // The floor stores its water-level convention explicitly on sculpt.
        // A swap still requires the entire target view to match in loadView.
        sameJsonValue({ ...old, floor: { ...old.floor, heightfield, implicitWaterLevel, terrainLandforms } }, view)
      const keepFlat = isolated && firstStroke || !!keepRoom && resized && !updateFoundations
      // Starting or stopping the provider can also apply distant foundations
      // and raised areas. Only level floors have unchanged support elsewhere.
      if (changes && (!!m.surfaces.terrainProvider === raised ||
        (rooms.every(r => r.elevationMm === floor.elevationMm) && terrainAreas.every(a => a.elevationMm === floor.elevationMm)))) {
        changedGround = changes[0] ?? false
      }
      if ((isolated || resizePair && !updateFoundations) && spare?.kind === 'sculpt' &&
        spare.surfaces.architecture === m.surfaces.architecture && sameJsonValue(spare.view, view)) {
        const { surfaces } = spare
        this.previousSurfaces = undefined
        this.clearPlacementPreview()
        this.installSurfaces(m, view, surfaces, () => finish(false), { retain: old })
        return true
      }
      const refitOnly = !rocksChanged && !this.refinement && changes?.length === 1 && !updateFoundations && !natureChanged && !pathsChanged &&
        !contact && !gridChanged && !this.rain && this.visuals.surface.drying >= 100 && !m.surfaces.terrain.naturalPixels &&
        m.surfaces.terrain.sampled && m.surfaces.terrainProvider && raised &&
        this.layersPreserveSurfaces() && interiorRelief(old, view, changes[0])
      this.cancelRefinement()
      if (relief || pathsChanged) {
        m.surfaces.terrainProvider = raised ? createTerrainProvider(view) : undefined
        // Keep the last complete ground and rock meshes together until the rebuild is ready.
        if (m.surfaces.terrain.sampled && relief && !resized && !rocksChanged && !keepRoom) {
          refitGround(m.surfaces.terrain, view, m.surfaces.terrainProvider, changes)
        }
        this.terrainPreview?.rebind(view, m.surfaces.terrain.group)
      }
      if (buildingChanged && !deferArchitecture) {
        const prepared = m.buildingPreview
        m.buildingPreview = undefined
        const next = finishBuild(mountArchitecture(view, m.pack, this.surfaceTextureMode, m.surfaces.terrainProvider,
          makePackResolver(m.pack, m.packs), prepared))
        this.swapArchitecture(m, next)
        Object.assign(m.surfaces, next)
        this.refreshShelter(m)
      }
      this.clearPlacementPreview()
      finish(false)
      if (refitOnly || keepTerrain && !deferArchitecture) return true
      const preview = propsOnly ? undefined : previewFootprints(source, view, m.surfaces.terrainProvider,
        !m.surfaces.terrain.sampled && !sameJsonValue(source.floor.heightfield, heightfield), firstNewRoom)
      if (preview) this.scene.add(preview.root)
      this.refinement = { source, preview, propsOnly, keepFlat, keepRoom, keepTerrain, updateFoundations, presentFirst: true,
        pendingArchitecture: deferArchitecture ? { revision: this.viewportRevision, camera: this.camera.matrixWorld.clone(), firstNewRoom } : undefined,
        steps: this.prepareSurfaces(m, view, updateFoundations, propsOnly ? source : undefined) }
    } else if (groundChanged || contact) {
      this.replaceSurfaces(m, view, this.surfaceTextureMode, () => finish(true))
    } else {
      this.clearPlacementPreview()
      finish(!interactive)
    }
    return true
  }

  private reconcileProps(m: MountedView, view: WorldViewV2, removed: Set<string>, added: WorldViewV2['props'], lightsChanged: boolean, tailOnly = false) {
    const { group, pack, tracker, surfaces, props, trees, treeShadow } = m
    const siblings: LightSource[] = []
    const lights = m.lights.filter(light => {
      if (light.parent === group) return !lightsChanged
      if (lightsChanged && m.world && light.parent.parent !== group) {
        siblings.push(light)
        return false
      }
      return !removed.has(light.parent.userData.entity?.id)
    })
    const created = added.map(prop => createProp(prop, view, pack, tracker, this.quality, surfaces, lights,
      object => m.replacedProps.push(object), m.resourceScope, m.packs, this.buildFeatures))
    if (lightsChanged) collectFloorLights(view, group, lights, tracker)
    lights.push(...siblings)
    m.lights = lights
    if (m.lampShadows) {
      if (lightsChanged) m.lampShadows.setWalls(view)
      for (const node of created) attachLampShadows(node, m.lampShadows)
    } else if (view.walls.length && lights.length) {
      const shadows = m.lampShadows = new LampShadows(view, tracker)
      shadows.attach(surfaces.terrain.group)
      if (surfaces.terrain.grass) shadows.attachMaterial(surfaces.terrain.grass.material)
      shadows.attach(surfaces.architecture.group)
      onArchitectureDetail(surfaces.architecture.group, child => shadows.attach(child))
      for (const node of props.values()) attachLampShadows(node, shadows)
      for (const node of created) attachLampShadows(node, shadows)
    }
    this.configureLightPool(m)
    if (!removed.size && !created.length) return
    for (const id of removed) {
      const node = props.get(id)
      if (!node) {
        m.pendingProps.delete(id)
        continue
      }
      m.batches.remove(node)
      retirePropNode(node)
      trees.remove(node)
      props.delete(id)
      m.grassPositions?.delete(id)
      m.replacedProps.push(node)
    }
    for (const [i, node] of created.entries()) {
      const prop = added[i]
      attachTree(prop, node, trees, treeShadow)
      group.add(node)
      props.set(prop.id, node)
      m.batches.add(node, created.length >= 64 ? propChunkSize : 64)
    }
    if (tailOnly && m.overview?.keepAfterStamp(view.props)) return
    m.overview?.dispose()
    const resolvePack = makePackResolver(pack, m.packs)
    m.overview = !m.pendingProps.size && props.size >= largeViewPropCount && view.props.some(prop => resolvePack(prop.packId).overviewModels)
      ? new OverviewPropBatches(group, view.props, props, pack.overviewModels, new Set(lights.map(light => light.parent)), resolvePack) : undefined
    if (m.overview) this.scene.add(m.overview.group)
  }

  private addPendingProps(m: MountedView, selected?: string) {
    const added: WorldViewV2['props'] = []
    if (selected) {
      const prop = m.pendingProps.get(selected)
      if (prop) added.push(prop)
    } else for (const prop of m.pendingProps.values()) {
      added.push(prop)
      if (added.length >= propChunkSize) break
    }
    if (!added.length) return
    for (const prop of added) m.pendingProps.delete(prop.id)
    this.reconcileProps(m, m.view, new Set(), added, false)
    const terrain = m.surfaces.terrain
    for (const prop of added) {
      const node = m.props.get(prop.id)!
      if (m.grassPositions) {
        stampPropGrass(terrain, node, this.elapsed)
        m.grassPositions.set(prop.id, node.position.clone())
      }
      m.bounds.expandByObject(node)
    }
    if (!m.pendingProps.size) {
      m.center.y = (m.bounds.min.y + m.bounds.max.y) / 2
      this.fitSunShadow()
      this.updateCameraRange(m)
      this.syncLayers()
    }
    this.rankLights(m)
  }

  private finishGroundEdit(m: MountedView, view: WorldViewV2, moved: Set<string>, relief: boolean | BoundsMm, updateVisuals: boolean, draw: boolean,
    appended?: WorldViewV2['props'], layer = view): void {
    const { terrain, terrainProvider } = m.surfaces
    let posesChanged = false
    if (relief || moved.size) this.visitLayers(layer => layer.incrementalEdits?.beforePoseEdit?.())
    for (const p of appended ?? view.props) {
      const transformed = moved.has(p.id)
      if (!transformed && (!relief || p.roomId)) continue
      if (!transformed && typeof relief === 'object') {
        const { x, y } = p.positionMm
        if (x < relief.x || x > relief.x + relief.width || y < relief.y || y > relief.y + relief.height) continue
      }
      const node = m.props.get(p.id)
      if (!node) continue
      if (!terrain.bridgeRailPoses.has(p.id)) {
        const y = propGroundY(p, view.floor, terrainProvider)
        if (!transformed && node.position.y === y) continue
        node.position.set(p.positionMm.x / 1000, y, p.positionMm.y / 1000)
        if (transformed) node.rotation.set(0, -THREE.MathUtils.degToRad(p.rotationDeg), 0)
        m.batches.move(node)
        this.clayInspection?.moveProp(m.group, node)
        posesChanged = true
      }
      if (transformed && m.grassPositions) {
        stampPropGrass(terrain, node, this.elapsed, m.grassPositions.get(p.id))
        m.grassPositions.set(p.id, node.position.clone())
      }
    }
    if (posesChanged && !appended) m.overview?.refit(view.props)
    m.propShadowBounds = undefined
    m.view = view
    this.layerView = layer
    if (this.selectedId && !m.props.has(this.selectedId) && !view.terrainAreas.some(area => area.kind === 'water' && area.id === this.selectedId)) {
      this.selectEntity(null)
    }
    if (updateVisuals) this.configureVisuals(m, view.environment)
    if (appended) {
      for (const prop of appended) m.bounds.expandByObject(m.props.get(prop.id)!)
    } else m.bounds = playableBounds(view, m.group, terrain, m.staticBounds, m.unbatchedProps)
    if (m.world) m.bounds.union(m.world.bounds)
    const { x, y, width, height } = view.boundsMm
    m.center.set((x + width / 2) / 1000, (m.bounds.min.y + m.bounds.max.y) / 2, (y + height / 2) / 1000)
    this.fitSunShadow()
    this.updateCameraRange(m)
    this.rankLights(m)
    this.updateSelectionRing()
    this.syncLayers()
    if (draw) this.renderFrame()
  }

  registerLayer(factory: ThreeLayerFactoryV2): () => void {
    if (this.disposed) throw new Error('The Three.js engine has been disposed')
    this.releasePreviousSurfaces()
    const engine = this
    const handle = factory({
      three: THREE, scene: this.scene, camera: this.camera, get renderer() { return engine.renderer },
      controls: this.controls, view: this.layerView,
      getRoofShelter: () => this.scopeBlocked ? undefined : this.mounted?.shelter ?? this.mounted?.surfaces.architecture.roofShelter,
      getSpatialQuery: () => this.getSpatialQuery(),
      getArrivalFeetMm: () => this.scopeBlocked ? undefined : this.arrivalFeet,
      getArrivalRevision: () => this.arrivalRevision,
      getComposition: () => this.mounted?.spatial?.composition ?? (this.multiFloorGroup ? 'xray' : 'single'),
      getEnvironmentAuthority: () => ({ sky: !!this.layerView?.environment.sky, ocean: this.layerView?.environment.globalWaterLevelMm !== undefined }),
      getLighting: () => this.scopeBlocked ? undefined : this.mounted?.lampShadows,
      stampGrass: (x, y, z, radius, fromX, fromZ) => this.mounted?.surfaces.terrain.grass?.stamp(x, y, z, this.elapsed, radius, fromX, fromZ),
    })
    const unregister = () => {
      if (!this.layers.delete(unregister)) return
      try { handle.dispose() } catch (error) { console.error('Three.js layer disposal failed', error) }
      if (!handle.incrementalEdits && !handle.preservesStaticMeshes) this.invalidateStaticMeshes()
      this.syncUnbatchedProps()
    }
    this.layers.set(unregister, handle)
    try {
      if (this.disposed) throw new Error('The Three.js engine has been disposed')
      if (this.layerView) handle.sync(this.layerView)
      // Editor overlays can remount after every audience change. An
      // overlay leaving the static tree untouched cannot change a parked
      // floor. Reuse still requires a fresh, identical filtered projection.
      if (!handle.preservesStaticMeshes) this.trimFloors()
      if (!handle.incrementalEdits && !handle.preservesStaticMeshes) this.invalidateStaticMeshes()
      this.syncUnbatchedProps()
    } catch (error) {
      unregister()
      throw error
    }
    return unregister
  }

  private invalidateStaticMeshes(): void {
    if (this.mounted?.staticBounds) this.mounted.staticBounds = new WeakMap()
    this.mounted?.surfaces.wallBatches.invalidateFast()
    this.mounted?.batches.invalidateFast()
    this.clayInspection?.invalidateProps()
  }

  private layersPreserveStaticMeshes(): boolean {
    for (const layer of this.layers.values()) if (layer.preservesStaticMeshes !== true) return false
    return true
  }

  private layersAllowEdits(): boolean {
    for (const layer of this.layers.values()) if (!layer.preservesStaticMeshes && !layer.incrementalEdits) return false
    return true
  }

  private layersPreserveSurfaces(): boolean {
    for (const layer of this.layers.values()) {
      if (!layer.preservesStaticMeshes && (!layer.incrementalEdits || layer.incrementalEdits.changesSurfaces)) return false
    }
    return true
  }

  private syncUnbatchedProps() {
    const m = this.mounted
    if (!m || this.disposed) return
    const next = new Set<PropNode3D>()
    for (const layer of this.layers.values()) {
      const props = layer.incrementalEdits?.unbatchedProps
      if (props) for (const node of props) {
        const prop = m.props.get(node.userData.entity?.id)
        if (prop && prop === node) next.add(prop)
      }
    }
    if (m.unbatchedProps) for (const prop of m.unbatchedProps) {
      if (next.has(prop) || m.props.get(prop.userData.entity.id) !== prop) continue
      m.staticBounds?.delete(prop)
      m.batches.exclude(prop, false)
      this.clayInspection?.excludeProp(m.group, prop, false)
    }
    for (const prop of next) if (!m.unbatchedProps?.has(prop)) {
      m.batches.exclude(prop, true)
      this.clayInspection?.excludeProp(m.group, prop, true)
      m.propShadowBounds = undefined
    }
    m.unbatchedProps = next.size ? next : undefined
  }

  /** Publish a filtered view after a lightweight host edit, preserving the mounted geometry. */
  syncLayerView(view: WorldViewV2): void {
    if (this.disposed) return
    if (this.pendingProjection && sameFloorPrivacy(this.pendingProjection.view, view)) {
      this.pendingProjection.layer = view
      return
    }
    if (this.layerView !== view) {
      this.viewGeneration++
      this.releasePreviousSurfaces()
    }
    if (!this.layerView || !sameFloorPrivacy(this.layerView, view)) {
      // A host can publish the new audience to extension layers before
      // loadView replaces the resident floor. Retire its optical data now.
      if (this.mounted) {
        this.scopeBlocked = true
        this.cancelProjection()
        this.cancelRefinement()
        this.preparingViewport?.abort()
        this.preparingSettings?.abort()
        this.press = undefined
        this.clearPortals()
        this.visualPass?.resetHistory()
        Object.assign(this.effectMetrics, { aoSamples: 0, aoWidth: 0, aoHeight: 0, a4Bytes: 0 })
        this.mapLabels?.clear()
        this.renderer.clear()
      }
      this.clearPlacementPreview()
      this.terrainPreview?.clear()
    }
    this.layerView = view
    this.syncLayers()
  }

  private syncLayers(): void {
    this.syncEditorGuides()
    const view = this.layerView
    const mounted = this.mounted
    if (view && mounted && this.interactive && !this.staticExport && !this.scopeBlocked && !mounted.spatial?.staticExport &&
      mounted.returnState?.layer !== view && samePlacementScope(mounted.view, view)) {
      mounted.returnState = { layer: view, inputs: returnInputs(view, mounted) }
    }
    if (view) this.visitLayers(layer => { if (this.layerView === view) layer.sync(view) })
    this.syncUnbatchedProps()
    if (this.mounted) {
      const { tracker, view, surfaces } = this.mounted
      setSurfaceDetailWater(tracker, view)
      setSurfaceDetailWater(surfaces.structureTracker, view)
    }
    this.viewportRevision++
    for (const listener of this.viewportListeners) listener()
  }

  private visitLayers(visit: (layer: ThreeLayerHandleV2) => void): void {
    if (!this.layers.size) return
    // A callback can disable another layer or mount one that already received its initial sync.
    for (const unregister of [...this.layers.keys()]) {
      const handle = this.layers.get(unregister)
      if (!handle) continue
      try { visit(handle) } catch (error) {
        unregister()
        console.error('Three.js layer callback failed', error)
      }
    }
  }

  getQuality(): ThreeQuality {
    return this.quality
  }

  setAutomaticQuality(enabled: boolean) {
    if (this.disposed || this.capturing) return
    this.profile = { ...this.profile, adaptiveFallback: enabled }
    if (!this.governor.setAutomatic(enabled && !this.requested.clay)) return
    this.viewportRevision++
    this.visualPass?.resetHistory()
    if (this.paused && this.mounted && !this.preparingViewport) this.renderFrame()
  }

  /** Analysis channels are temporary GM tools. Never persist them into the view or a player capture. */
  setFluidPreview(preview: FluidPreview3D): void {
    if (this.disposed) return
    this.fluidPreview = this.mounted?.view.audience === 'gm' ? { ...preview } : { paused: false, channel: 'surface' }
    this.mounted?.surfaces.terrain.setFluidDebug(this.fluidPreview.channel)
    this.mounted?.surfaces.terrain.setFluidDecorations(!this.fluidPreview.hideDecorations)
  }

  /** Keep rendering the current viewport until the replacement is ready.
   * The Studio aborts obsolete work on another setting or document edit. */
  async prepareSettings(quality: ThreeQuality, mode: SurfaceTextureMode, signal: AbortSignal): Promise<void> {
    this.preparingSettings?.abort()
    if (this.disposed || signal.aborted) return
    if (quality !== this.quality) this.setQuality(quality)
    if (mode === this.surfaceTextureMode) return
    const controller = this.preparingSettings = new AbortController()
    const local = AbortSignal.any([signal, controller.signal])
    const job = this.settingsPreparation = this.buildSettings(mode, local)
    try {
      await job
    } catch (error) {
      if (!controller.signal.aborted || signal.aborted || error !== local.reason) throw error
    } finally {
      if (this.preparingSettings === controller) this.preparingSettings = undefined
      if (this.settingsPreparation === job) this.settingsPreparation = undefined
    }
  }

  private async buildSettings(mode: SurfaceTextureMode, signal: AbortSignal): Promise<void> {
    while (this.pendingProjection || this.contextRestoration) {
      signal.throwIfAborted()
      if (this.contextRestoration) await waitWithAbort(this.contextRestoration.ready, signal)
      else {
        if (this.paused) this.advanceProjection()
        if (this.pendingProjection) await yieldToBrowser()
      }
    }
    signal.throwIfAborted()
    const current = this.mounted
    const view = this.layerView
    if (this.disposed || !current || !view || mode === this.surfaceTextureMode) return
    const quality = this.quality
    const sameVisuals = sameVisualState(current, view, current.pack, current)
    const changeMaps = mode !== this.surfaceTextureMode && (blendsPlanTexture(view) ||
      current.siblingViews.some(blendsPlanTexture) || this.siblingViews.some(s => blendsPlanTexture(s.view)))
    if (!changeMaps) {
      this.surfaceTextureMode = mode
      return
    }
    const generation = ++this.viewGeneration
    if (!current.spatial && sameVisuals) {
      const pixels = current.surfaces.terrain.naturalPixels
      const next = await prepareBuild(mountSurfaces(view, current.pack, mode, quality, this.terrainMeshes, pixels, undefined, current.packs, false, false, this.buildFeatures), signal, 7)
      try {
        await waitWithAbort(awaitRockPbrReady(next.tracker), signal)
        if (signal.aborted || this.disposed || generation !== this.viewGeneration || this.mounted !== current || this.layerView !== view) return
        this.cancelRefinement()
        this.surfaceTextureMode = mode
        this.installSurfaces(current, view, next, () => {
          this.refreshMultiFloorContext()
          this.finishGroundEdit(current, view, new Set(), false, false, true)
        })
      } finally {
        if (current.surfaces !== next) {
          disposeArchitecture(next)
          next.tracker.disposeAll()
        }
      }
      return
    }

    const next = await prepareBuild(this.mountSettings(current, view, quality, mode, signal), signal, 4, this.interactive)
    try {
      await waitWithAbort(Promise.all(mountedRockTrackers(next).map(awaitRockPbrReady)), signal)
      signal.throwIfAborted()
      if (this.disposed || this.mounted !== current) return
      await this.prepareWithContext(signal, warm => prepareBuild(
        this.warmReplacement(next, quality, this.visualPass, this.airEffects, true), warm, 4, this.interactive))
      if (signal.aborted || this.disposed || generation !== this.viewGeneration || this.mounted !== current || this.layerView !== view) return
      this.surfaceTextureMode = mode
      this.applyQualityBudget()
      this.installView(next)
    } finally {
      if (this.mounted !== next) disposeView(next)
    }
  }

  private *mountSettings(current: MountedView, view: WorldViewV2, quality: ThreeQuality, mode: SurfaceTextureMode,
    signal: AbortSignal): BuildSteps<MountedView> {
    // Use the same cancellable worker as an edit. Otherwise a change of
    // quality bakes all rock contacts and sky visibility on the UI thread.
    const scene = this.interactive && !this.buildFeatures && current.spatial?.scene
    const release = scene && startRockBakes(scene, quality, signal, true)
    try {
      if (scene && release) yield* prepareRockBakes(scene, quality, false)
      return yield* WorldSceneAssembler.mount(view, current.pack, quality, mode, this.terrainMeshes,
        residentRasters(current), this.interactive, undefined, current, undefined, this.buildFeatures)
    } finally { if (release) release() }
  }

  getRenderProfile(): RenderProfilePreference {
    return parseRenderProfile(this.profile)!
  }

  // Detached captures use the synchronous, complete geometry builders.
  private get buildFeatures(): RenderFeatures | undefined {
    return this.capturing ? undefined : this.requested
  }

  getEffectiveRenderFeatures(): RenderFeatures {
    const covered = (v: WorldViewV2) => !!(v.privacyMasks.length || v.privacyVolumes?.length)
    const current = this.mounted
    const masked = !!current && current.view.audience === 'player' &&
      (covered(current.view) || current.siblingViews.some(covered) || this.siblingViews.some(s => covered(s.view)))
    return this.governor.resolve(this.requested, {
      purpose: this.capturing ? 'export' : 'viewport',
      masked, stacked: !!this.multiFloorGroup, orthographic: this.projectionMode === 'ortho-topdown',
      mediumSupported: SceneVisualPass.supportsMedium(this.renderer), hdrSupported: this.supportsVisualPass(),
    })
  }

  /** A profile change never cancels an edit or replaces a filtered projection.
   * Later commits reapply the latest profile to newly installed resources. */
  setRenderProfile(profile: RenderProfilePreference): void {
    if (this.disposed || this.capturing) return
    const next = parseRenderProfile(profile)
    if (!next || sameJsonValue(next, this.profile)) return
    this.cancelArrivals()
    this.profileStart = performance.now()
    if (next.preset === 'clay' && !this.requested.clay) this.beforeClay = this.profile
    const previousFeatures = this.requested
    this.profile = next
    this.requested = resolveRenderFeatures(next)
    this.quality = next.preset === 'high' ? 'high' : 'balanced'
    this.governor.setAutomatic(!!next.adaptiveFallback && !this.requested.clay)
    this.governor.resetSample()
    this.applyClayMode(this.requested.clay)
    this.applyQualityBudget()
    // Detached snapshots don't get per-frame resource updates. Drop them when
    // geometry budgets change so their child trackers cannot retain the old tier.
    if (previousFeatures.automaticPropModels !== this.requested.automaticPropModels ||
      !sameJsonValue(previousFeatures.detail, this.requested.detail)) {
      this.trimFloors(0)
      this.releaseStack(this.mounted)
      this.releasePreviousSurfaces()
    }
    this.viewportRevision++
    this.visualPass?.resetHistory()
    const current = this.mounted
    if (current && !this.scopeBlocked && !this.contextRestoration) {
      this.configureLightPool(current)
      this.rankLights(current)
      const weather = this.configureVisuals(current, this.layerView?.environment ?? current.view.environment)
      this.configureWeather(weather)
      this.applyAtmosphere(1)
      this.fitSunShadow()
      this.syncLayers()
      this.arrivals = this.primeArrivals(current)
    }
    this.effectMetrics.profileTiming = { responseMs: performance.now() - this.profileStart }
    if (current && !this.preparingViewport) this.renderFrame()
  }

  setQuality(quality: ThreeQuality): void {
    if (quality !== this.quality || this.profile.preset !== quality)
      this.setRenderProfile({ preset: quality, adaptiveFallback: this.profile.adaptiveFallback })
  }

  private requestSettings(quality: ThreeQuality, mode: SurfaceTextureMode) {
    void this.prepareSettings(quality, mode, new AbortController().signal).catch(error => {
      if (this.onError) this.onError(error)
      else console.error('Three.js settings preparation failed', error)
    })
  }

  private applyQualityBudget(): void {
    const { shadowSize } = lightingBudget(this.requested)
    this.renderer.shadowMap.enabled = shadowSize > 0
    for (const sun of [this.sun, this.clayInspection?.sun]) {
      if (!sun) continue
      const enabled = shadowSize > 0 && (sun !== this.sun || !this.requested.clay)
      const shadow = sun.shadow
      if (!enabled || shadow.mapSize.x !== shadowSize) {
        shadow.map?.dispose()
        shadow.map = null
      }
      sun.castShadow = enabled
      if (enabled) shadow.mapSize.set(shadowSize, shadowSize)
      shadow.needsUpdate = enabled
    }
    this.renderer.shadowMap.needsUpdate = shadowSize > 0 && !!this.mounted
    this.resize()
  }

  private releaseRetiredResources() {
    for (const tracker of this.retiredResources) this.retire(tracker, true)
    this.retiredResources.length = 0
  }

  private retire(tracker: ResourceTracker, releaseTexturesNow = false) {
    if (this.interactive && !this.disposed) this.cleanup.push(tracker.beginDisposal(releaseTexturesNow))
    else tracker.disposeAll()
  }

  private cleanUp(flush = false) {
    const deadline = performance.now() + 3
    while (this.cleanup.length && (flush || performance.now() < deadline)) {
      if (this.cleanup[0].next().done) this.cleanup.shift()
    }
  }

  private clearPortals() {
    this.portalView = undefined
    this.portals.clear()
    this.visualPass?.clearPortals()
    this.effectMetrics.portalCount = 0
  }

  /** Compare the projection actually consumed by portalProjection. Studio
   * can rebox a prepared scene when the active floor or look changes. */
  private samePortalInput(m: MountedView, view: WorldViewV2, options: ThemePackLoadOptions = {}) {
    const world = options.spatial?.composition === 'world'
    if (this.portalView !== m || world !== (m.spatial?.composition === 'world') ||
      !world && m.view.floor.id !== view.floor.id ||
      m.view.environment.globalWaterLevelMm !== view.environment.globalWaterLevelMm ||
      portalFloorEligible(m.view, m) !== portalFloorEligible(view, options) ||
      !!options.publicScene !== !!m.publicScene) return false
    const a = m.publicScene ?? m.spatial?.scene, b = options.publicScene ?? options.spatial?.scene
    if (!a || !b) return !a && !b && this.layerView !== null &&
      sameJsonValue({ ...this.layerView, environment: view.environment }, view)
    if (a === b) return true
    if (a.floors.length !== b.floors.length || a.environment.globalWaterLevelMm !== b.environment.globalWaterLevelMm) return false
    if (onlyLookChanged(a.environment, b.environment)) {
      return sameJsonValue({ ...a, environment: b.environment,
        floors: a.floors.map((v, i) => ({ ...v, environment: b.floors[i].environment })) }, b)
    }
    return sameJsonValue(a, b)
  }

  private get lightVolumesEnabled() {
    return this.requested.postFx.volumetrics && this.requested.localLights !== 'off'
  }

  private projectPortals(mounted: MountedView) {
    if (this.portalView === mounted) return
    const view = mounted.spatial ? mounted.view : this.layerView ?? mounted.view
    this.portals.project(view, mounted, this.scene)
    this.portalView = mounted
  }

  private recordSkyBake(mounted: MountedView) {
    let ms = 0
    const measure = (node: THREE.Object3D) => { ms += node.userData.swSkyVisStats?.bakeMs ?? 0 }
    mounted.surfaces.terrain.group.traverse(measure)
    for (const terrain of mounted.world?.terrains ?? []) terrain.group.traverse(measure)
    this.multiFloorGroup?.group.traverse(measure)
    this.effectMetrics.skyVisBakeMs = ms
  }

  private detachView(previous: MountedView, retain = false) {
    this.clearPortals()
    this.clayInspection?.resetView()
    if (previous.mediumSteps) cancelBuild(previous.mediumSteps)
    previous.mediumSteps = previous.presentation = undefined
    if (this.clayInspection) {
      const shadow = this.clayInspection.sun.shadow
      shadow.map?.dispose()
      shadow.map = null
      shadow.needsUpdate = true
    }
    // A mirror can be the first view drawn for the next audience. Its
    // directional shadow must never come from the retired scene.
    const shadow = this.sun.shadow
    shadow.map?.dispose()
    shadow.map = null
    shadow.needsUpdate = true
    previous.localLights?.reset()
    this.resolvedLights.length = 0
    this.airEffects.reset()
    this.canopy.reset()
    this.visualPass?.releaseTargets()
    this.planVisualPass?.releaseTargets()
    this.refraction.release()
    this.reflection.release()
    this.releasePreviousSurfaces()
    previous.buildingPreview?.disposeAll()
    previous.buildingPreview = undefined
    previous.group.removeFromParent()
    // A sibling can own the only reference to a glass/water shader. Keep
    // its programs until the replacement has rendered, like the active floor.
    this.releaseRetiredResources()
    previous.surfaces.terrain.grass?.group.removeFromParent()
    this.renderer.renderLists.dispose()
    if (retain) {
      previous.world?.group.removeFromParent()
      previous.batches.group.removeFromParent()
      previous.overview?.group.removeFromParent()
      previous.surfaces.wallBatches.group.removeFromParent()
      return
    }
    this.releaseStack(previous)
    previous.world?.dispose(tracker => this.retiredResources.push(tracker))
    previous.batches.dispose(previous.tracker)
    previous.overview?.dispose()
    previous.surfaces.wallBatches.dispose(previous.surfaces.structureTracker)
    // Only resource ownership survives a change of audience. Keep compiled
    // programs alive until the new filtered scene has drawn with them.
    this.retiredResources.push(previous.surfaces.structureTracker, previous.surfaces.tracker, previous.tracker)
    for (const tracker of this.retiredResources) tracker.beginDisposal(true)
  }

  private installView(next: MountedView, draw = true): void {
    this.cancelArrivals()
    this.installations++
    this.rockUploadsPending = true
    this.cancelRefinement()
    this.clearPlacementPreview()
    const { view } = next
    const previous = this.mounted
    if (previous && samePlacementScope(previous.view, view)) this.terrainPreview?.rebind(view, next.surfaces.terrain.group)
    else {
      this.arrivalFeet = undefined
      this.terrainPreview?.clear()
    }
    if (previous?.surfaces.terrain.grass && keepGrassTrails(previous.view, view))
      next.surfaces.terrain.prepareGrass?.()
    const grass = next.surfaces.terrain.grass
    if (grass) {
      next.lampShadows?.attachMaterial(grass.material)
      const continuity = previous && keepGrassTrails(previous.view, view)
      const oldPositions = continuity ? previous.grassPositions : undefined
      if (continuity) grass.inherit(previous.surfaces.terrain.grass)
      next.grassPositions = new Map()
      for (const [id, node] of next.props) {
        const oldPosition = oldPositions?.get(id)
        if (oldPositions && (oldPosition?.x !== node.position.x || oldPosition.z !== node.position.z)) {
          stampPropGrass(next.surfaces.terrain, node, this.elapsed, oldPosition)
        }
        next.grassPositions.set(id, node.position.clone())
      }
    }
    if (!previous || !samePlacementScope(previous.view, view) || !next.surfaces.terrain.hasFluidRefraction) this.refraction.release()
    if (view.audience !== 'gm') this.fluidPreview = { paused: false, channel: 'surface' }
    next.surfaces.terrain.setFluidDebug(this.fluidPreview.channel)
    next.surfaces.terrain.setFluidDecorations(!this.fluidPreview.hideDecorations)
    const sameFloor = previous?.view.sourceId === view.sourceId && previous.view.floor.id === view.floor.id
    const previousSelection = this.selectedId
    const preserveSelection = sameFloor && previousSelection !== null && (next.props.has(previousSelection)
      || (view.audience === 'gm' && view.terrainAreas.some(area => area.kind === 'water' && area.id === previousSelection)))
    if (!preserveSelection) this.selectedId = null
    if (previous) this.detachView(previous)
    try {
      this.mounted = next
      this.scopeBlocked = false
      this.controls.maxPolarAngle = next.spatial ? Math.PI * .985 : Math.PI * .47
      if (next.world) this.scene.add(next.world.group)
      this.scene.add(next.group, next.batches.group, next.surfaces.wallBatches.group)
      if (next.overview) this.scene.add(next.overview.group)
      if (grass) this.scene.add(grass.group)
      if (previous && (!sameFloor || previous.view.audience !== view.audience)) this.siblingViews = []
      this.refreshMultiFloorContext()
      if (!sameFloor && !this.opening?.moved) this.setCameraPreset(this.preset)
      else this.updateCameraRange(next)
      next.surfaces.architecture.applyRoofMode(this.roofMode, this.camera.position)
      this.setEnvironment(view.environment)
      this.applyAtmosphere(previous && sameFloor && previous.view.audience === view.audience ? 0 : 1)
      this.fitSunShadow()
      this.configureLightPool(next)
      this.watchArchitecture(next, next.surfaces)
      next.world?.surfaces.forEach((structure, i) => this.watchArchitecture(next, structure, next.siblingViews[i]))
      this.rankLights(next)
      this.updateSelectionRing()
      this.syncLayers()
      this.arrivals = this.primeArrivals(next)
      if (draw) this.renderFrame()
    } finally {
      if (draw) this.releaseRetiredResources()
    }
    if (previousSelection && !preserveSelection) this.onSelect?.(null)
  }

  private releaseStack(active?: MountedView) {
    if (!active?.suspendedStack) return
    active.suspendedStack.context.dispose(tracker => this.retire(tracker))
    active.suspendedStack = undefined
  }

  private suspendStack(active: MountedView) {
    const context = this.multiFloorGroup
    if (!this.interactive || !context || this.layers.size || active.view.audience !== 'gm' ||
      this.pendingFloors || context.terrains.some(t => t.hasActiveDetailWorker) || hasPendingRockResources(context.tracker) || this.stackedEcology ||
      this.siblingViews.some(({ view }) => view.audience !== active.view.audience ||
        view.sourceId !== active.view.sourceId || !stableAssets(view)) ||
      !context.tracker.fitsBufferBudget(64 * 1024 * 1024, true)) return
    this.releaseStack(active)
    context.group.removeFromParent()
    this.multiFloorGroup = undefined
    active.suspendedStack = { context, siblings: this.siblingViews, view: active.view,
      mode: this.surfaceTextureMode, expires: performance.now() + 15_000 }
    this.renderer.renderLists.dispose()
  }

  setMultiFloorContext(siblings: readonly StackedFloorView3D[]): void {
    if (this.disposed) return
    if (this.mounted?.spatial?.composition === 'world') siblings = []
    if ((this.multiFloorGroup || this.pendingFloors) && siblings.length === this.siblingViews.length &&
      siblings.every(({ view, relative }, index) => {
        const old = this.siblingViews[index]
        return old.relative === relative && sameJsonValue({ ...old.view, environment: view.environment }, view)
          && (onlyLookChanged(old.view.environment, view.environment) || sameJsonValue(old.view.environment, view.environment))
      })) {
      this.siblingViews = [...siblings]
      return
    }
    if (sameJsonValue(siblings, this.siblingViews) && (!siblings.length || this.multiFloorGroup || this.pendingFloors)) return
    this.releasePreviousSurfaces()
    const wasStacked = Boolean(this.multiFloorGroup)
    if (wasStacked && !siblings.length && this.mounted) this.suspendStack(this.mounted)
    this.siblingViews = [...siblings]
    this.refreshMultiFloorContext()
    if (this.mounted) {
      if (wasStacked !== Boolean(this.multiFloorGroup) && this.atPreset()) this.setCameraPreset(this.preset)
      else this.updateCameraRange(this.mounted)
      this.fitSunShadow()
      if (wasStacked || this.multiFloorGroup) this.syncLayers()
      this.renderFrame()
    }
  }

  private refreshMultiFloorContext(): void {
    if (this.pendingFloors) cancelBuild(this.pendingFloors)
    this.pendingFloors = undefined
    if (this.multiFloorGroup) {
      this.multiFloorGroup.dispose(tracker => this.retire(tracker))
      this.multiFloorGroup = undefined
      this.renderer.renderLists.dispose()
    }
    const active = this.mounted
    if (!active) return
    this.recordSkyBake(active)
    if (active.spatial?.composition === 'world') this.siblingViews = []
    const seen = new Set([active.view.floor.id])
    this.siblingViews = this.siblingViews.filter(({ view }) => {
      if (view.audience !== active.view.audience || view.sourceId !== active.view.sourceId || view.packId !== active.view.packId
        || seen.has(view.floor.id)) return false
      seen.add(view.floor.id)
      return true
    })
    const plinth = active.surfaces.terrain.group.getObjectByName('diorama-plinth')
    plinth?.traverse(node => node.layers.enable(0))
    if (!this.siblingViews.length) return
    const saved = active.suspendedStack
    if (saved && saved.expires > performance.now() && !this.layers.size &&
      saved.mode === this.surfaceTextureMode && sameJsonValue(saved.view, active.view) &&
      sameJsonValue(saved.siblings, this.siblingViews)) {
      active.suspendedStack = undefined
      this.installFloorContext(saved.context)
      return
    }
    this.releaseStack(active)
    const steps = this.buildFloorContext(active)
    if (this.interactive && this.siblingViews.some(({ view }) => view.props.length || view.walls.length ||
      view.terrainAreas.length || view.floor.nature || view.floor.heightfield)) {
      this.pendingFloors = steps
    } else this.installFloorContext(finishBuild(steps))
  }

  private *buildFloorContext(active: MountedView): BuildSteps<StackedFloors> {
    const context = new StackedFloors()
    const lamps = this.interactive ? active.lampShadows : undefined
    const scene = active.spatial?.scene
    let complete = false
    try {
      if (scene) for (const { view } of this.siblingViews) bindRockMassScene(view, scene)
      if (this.interactive) for (const { view } of this.siblingViews) void this.prepareViewModels(view, active.pack, active).catch(() => {})
      yield* context.build(this.siblingViews, active.view, active.pack, this.quality, this.surfaceTextureMode, lamps, active.packs, this.buildFeatures)
      const rockTrackers = [context.tracker]
      const ready = yield* stageRockResources(rockTrackers)
      if (ready && this.interactive && this.supportsVisualPass()) {
        // A floor can introduce a large set of new depth and colour programs.
        // Warm its draw list without touching the active floor's shadow map.
        yield
        const stage = new THREE.Scene()
        const sun = this.sun.clone()
        try {
          stage.fog = this.scene.fog
          const pass = this.visualPass
          const spatial = !!pass && this.requested.worldMedium === 'full' && requiresMediumPass(active.view.environment, active.view.enclosures)
          stage.children = [sun, this.ambient, this.hemisphere, ...this.pointPool, context.group]
          context.group.updateMatrixWorld()
          let steps: BuildSteps<void> | undefined
          context.render(() => {
            steps = warmViewport(this.renderer, stage, this.camera, !!pass, {
              background: true, spatial, rockTrackers, target: pass && this.warmupTarget(),
              stageOptics: pass && (root => pass.stageMaterials(root, spatial ? active.view.environment : undefined, active.view.enclosures)),
            })
          })
          yield
          if (steps) yield* steps
        } finally { sun.shadow.dispose() }
      }
      complete = true
      return context
    } finally {
      if (!complete) context.dispose(tracker => this.retire(tracker))
    }
  }

  private installFloorContext(context: StackedFloors) {
    this.rockUploadsPending = true
    this.multiFloorGroup = context
    if (this.mounted) this.recordSkyBake(this.mounted)
    this.updateSkyStrength()
    this.stackedEcology = !!context.group.getObjectByName('edge-ecology')
    this.scene.add(context.group)
    for (const apply of context.surfaces) apply(this.visuals.surface, this.rain, this.targetAtmosphere?.direction ?? this.sunDirection)
    // Let lower rooms show through the display base without touching export geometry.
    if (this.siblingViews.some(sibling => sibling.relative === 'below')) {
      this.mounted?.surfaces.terrain.group.getObjectByName('diorama-plinth')?.traverse(node => node.layers.disable(0))
    }
  }

  private advanceFloors(flush = false, budget = 7) {
    const steps = this.pendingFloors
    if (!steps || !this.mounted) return
    const deadline = performance.now() + budget
    let step = steps.next(flush)
    while (!step.done && (flush || (step.value !== 'frame' && performance.now() < deadline))) step = steps.next(flush)
    if (!step.done) return step.value === 'frame' ? undefined : steps
    this.pendingFloors = undefined
    this.installFloorContext(step.value)
    if (this.atPreset()) {
      this.setCameraPreset(this.preset)
    } else this.updateCameraRange(this.mounted)
    this.fitSunShadow()
    this.syncLayers()
  }

  private replaceSurfaces(mounted: MountedView, view: WorldViewV2, mode: SurfaceTextureMode, finishEdit?: () => void): void {
    this.cancelRefinement()
    if (mounted.spatial) bindRockMassScene(view, mounted.spatial.scene)
    const next = finishBuild(mountSurfaces(view, mounted.pack, mode, this.quality, this.terrainMeshes,
      mounted.surfaces.terrain.naturalPixels, undefined, mounted.packs, false, !!mounted.world, this.buildFeatures))
    this.installSurfaces(mounted, view, next, finishEdit)
  }

  private *prepareSurfaces(m: MountedView, view: WorldViewV2, updateFoundations: boolean, propsBefore?: WorldViewV2): BuildSteps<MountedSurfaces> {
    const previous = m.surfaces
    if (propsBefore && !hasEdgeEcologyHost(propsBefore) && !hasEdgeEcologyHost(view) &&
      (yield* previous.terrain.patchPropContacts(propsBefore, view))) return previous
    if (m.sculptGrid && m.sculptGrid !== 'ready' && hasNonZeroHeightfield(view.floor.heightfield)) {
      // Finish any in-flight cuts with the ordinary refinement budget. The
      // geometry key still has to match before the result can be used.
      const steps = m.sculptGrid
      m.sculptGrid = undefined
      yield* steps
    }
    const before = this.refinement?.pendingArchitecture?.firstNewRoom !== undefined && this.refinement.source
    const room = before && !m.spatial && !this.layers.size && !this.rain && !previous.terrain.sampled &&
      !previous.terrain.naturalPixels && !previous.terrainProvider && !roomAdditions.has(previous.architecture) &&
      this.visuals.surface.drying >= 100 && isolatedRoom(before, view)
    const next = room || this.refinement?.keepTerrain
      ? { ...previous, ...yield* mountArchitecture(room || view, m.pack, this.surfaceTextureMode, undefined, makePackResolver(m.pack, m.packs), undefined, this.buildFeatures) }
      : yield* mountSurfaces(view, m.pack, this.surfaceTextureMode, this.quality, this.terrainMeshes,
        previous.terrain.naturalPixels, updateFoundations ? undefined : previous, m.packs, false, !!m.world, this.buildFeatures)
    let complete = false
    try {
      const rockTrackers = [next.tracker, next.structureTracker]
      const rockReady = yield* stageRockResources(rockTrackers)
      // Picking or exporting must finish synchronously and can skip the warm-up.
      const pendingStreet = this.refinement?.pendingArchitecture
      const spatial = this.requested.worldMedium === 'full' && requiresMediumPass(view.environment, view.enclosures)
      if (pendingStreet && !(yield)) {
        // Pre-upload the actual draw list, including shared wall batches.
        // The old scene stays mounted and remains the owner of the shadow map.
        const { architecture, wallBatches } = next
        architecture.applyRoofMode(this.roofMode, this.camera.position)
        m.lampShadows?.attach(architecture.group)
        if (architecture.updateDetails && pendingStreet.firstNewRoom !== undefined) {
          // Prepare the visible courses offscreen. They join the same warm-up
          // as the walls, without another link and reveal after the swap.
          const frame = this.effectFrame('viewport')
          onArchitectureDetail(architecture.group, child => this.prepareArchitectureMaterials(m, next, view, child))
          yield* primeRoofTileSteps(architecture.group, this.camera, frame)
          if (architecture.updateDetails(this.camera, frame).pending) {
            yield
            architecture.updateDetails(this.camera, frame)
          }
        }
        const pending = new THREE.Group()
        pending.children = [architecture.group, wallBatches.group]
        pending.updateMatrixWorld()
        yield
        let warm: BuildSteps<void> | undefined
        const pass = this.visualPass
        wallBatches.render(() => {
          warm = warmViewport(this.renderer, this.scene, this.camera, !!this.visualPass,
            { pending, upload: true, linkPending: pendingStreet.firstNewRoom !== undefined, spatial,
              stageOptics: pass && (root => pass.stageMaterials(root, spatial ? view.environment : undefined, view.enclosures)),
              rockTrackers: rockReady ? rockTrackers : undefined })
        }, true, true, { camera: this.camera, viewportHeight: this.renderer.domElement.height })
        try {
          yield
          if (warm) yield* warm
        } finally { pass?.finishStaging() }
      }
      if (room && before) {
        const { architecture, applyArchitecture, structureTracker, wallBatches } = previous
        const base = { architecture, applyArchitecture, structureTracker, wallBatches }
        const extra = { architecture: next.architecture, applyArchitecture: next.applyArchitecture,
          structureTracker: next.structureTracker, wallBatches: next.wallBatches }
        const joined = joinRoom(base, extra)
        extra.applyArchitecture(this.visuals.surface, this.rain, this.targetAtmosphere?.direction ?? this.sunDirection)
        extra.architecture.applyRoofMode(this.roofMode, this.camera.position)
        extra.architecture.setWindowLighting(this.windowColor, this.windowIntensity)
        m.lampShadows?.attach(extra.architecture.group)
        this.watchArchitecture(m, extra, view)
        // The new room has only its source meshes in the live graph. The
        // existing batch proxies keep all their original transforms.
        extra.wallBatches.dispose()
        replaceGroup(m.group, architecture.group, joined.architecture.group)
        joined.architecture.group.add(architecture.group, extra.architecture.group)
        const unsubscribe = structureTracker.onDispose(() => extra.structureTracker.disposeAll())
        roomAdditions.set(joined.architecture, { before, after: view, base, extra, unsubscribe })
        Object.assign(previous, joined)
        complete = true
        this.clearPortals()
        this.refreshShelter(m)
        this.finishGroundEdit(m, view, new Set(), false, false, false)
        return previous
      }
      const firstWater = next.terrain.fluidSurfaces.length && !previous.terrain.fluidSurfaces.length
      if (firstWater || (next.terrain.sampled && !previous.terrain.sampled) || next.stageMode !== previous.stageMode) {
        // First water adds a second, linear render of the scene for refraction.
        // Compile this and the new water materials before the visible swap.
        m.lampShadows?.attach(next.terrain.group)
        yield
        const pending = next.terrain.group
        const reflection = this.requested.waterOptics === 'full' && !!firstWater && !spatial && next.terrain.allowFluidReflection && !view.privacyVolumes?.length
        const refraction = this.requested.waterOptics !== 'flat' && !!firstWater && next.terrain.hasFluidRefraction && !this.visualPass
        if (reflection || refraction) {
          let warm: BuildSteps<void> | undefined
          this.drawBatches(m, this.scene, () => {
            warm = warmViewport(this.renderer, this.scene, this.camera, true, { pending, refraction, reflection, programsOnly: !refraction })
          })
          if (warm) yield* warm
        }
        if (spatial) this.visualPass?.stageMedium(pending, view.environment, view.enclosures ?? [])
        yield* warmViewport(this.renderer, this.scene, this.camera, !!this.visualPass,
          { pending, spatial, rockTrackers: rockReady ? rockTrackers : undefined })
      }
      complete = true
      return next
    } finally {
      if (!complete) {
        if (next.architecture !== previous.architecture) disposeArchitecture(next)
        if (next.tracker !== previous.tracker) next.tracker.disposeAll()
      }
    }
  }

  private cancelRefinement(): void {
    this.refinement?.preview?.dispose()
    if (this.refinement) cancelBuild(this.refinement.steps)
    this.refinement = undefined
  }

  private releasePreviousSurfaces() {
    const spare = this.previousSurfaces
    if (!spare) return
    this.previousSurfaces = undefined
    if (spare.kind === 'room') disposeArchitecture(spare.surfaces)
    if (spare.kind !== 'room' || !spare.terrainShared) spare.surfaces.tracker.disposeAll()
  }

  /** One replaceable job. Interactive updates are already pickable while the
   * more expensive contact surfaces are prepared off the live scene. */
  private refineTerrain(flush = false, budget = this.refinement?.pendingArchitecture ? 12 : 9) {
    const m = this.mounted, steps = this.refinement?.steps
    if (!m || !steps) return
    const start = performance.now()
    let result = steps.next(flush)
    while (!result.done && (flush || (result.value !== 'frame' && performance.now() - start < budget))) result = steps.next(flush)
    if (!result.done) return result.value === 'frame' ? undefined : steps
    const flat = this.refinement?.keepFlat ? this.refinement.source : undefined
    const keepRoom = this.refinement?.keepRoom
    this.refinement?.preview?.dispose()
    this.refinement = undefined
    if (result.value === m.surfaces) return this.renderFrame()
    const oldRails = m.surfaces.terrain.bridgeRailPoses
    const current = this.layerView ?? m.view
    this.installSurfaces(m, current, result.value, () => {
      const detached = new Set<string>()
      for (const id of oldRails.keys()) if (!m.surfaces.terrain.bridgeRailPoses.has(id)) detached.add(id)
      this.finishGroundEdit(m, current, detached, false, false, true)
    }, { retain: flat, keepRoom })
  }

  private detailPrograms(shadow = false) {
    const stage = new THREE.Scene()
    const m = this.mounted
    stage.fog = shadow || (this.requested.worldMedium === 'full' && m && requiresMediumPass(m.view.environment, m.view.enclosures)) ? null : this.scene.fog
    stage.children = [this.sun, this.ambient, this.hemisphere, ...this.pointPool]
    return prepareDetailPrograms(this.renderer, this.camera, stage, !!this.visualPass, this.preparingViewport ? this.programTarget : undefined)
  }

  private prepareArchitectureMaterials(mounted: MountedView, structure: MountedArchitecture, owner: WorldViewV2, child: THREE.Group) {
    mountSurfaceDetails(child, owner, structure.structureTracker, {
      pack: mounted.pack, resolvePack: makePackResolver(mounted.pack, mounted.packs), quality: this.quality,
    })
    mounted.lampShadows?.attach(child)
  }

  private watchArchitecture(mounted: MountedView, structure: MountedArchitecture, owner = mounted.view) {
    onArchitectureDetail(structure.architecture.group, child => {
      if (this.disposed || this.mounted !== mounted) return
      this.viewportRevision++
      this.prepareArchitectureMaterials(mounted, structure, owner, child)
      if (!this.interactive || !this.renderer.compileAsync) return
      const spatial = !!this.visualPass && this.requested.worldMedium === 'full' && requiresMediumPass(mounted.view.environment, mounted.view.enclosures)
      if (spatial) this.visualPass?.stageMedium(child, mounted.view.environment, mounted.view.enclosures ?? [])
      const key = [!!this.visualPass, spatial, this.pointPool.length, this.sun.castShadow, this.renderer.shadowMap.enabled].join('/')
      if (mounted.detailPrograms?.key !== key) mounted.detailPrograms = { key, prepare: this.detailPrograms() }
      return mounted.detailPrograms.prepare(child).then(() => {
        // The source is replaced after its program links. A long compilation
        // can outlive the delay before a stationary frame is captured.
        if (!this.disposed && this.mounted === mounted) this.viewportRevision++
      })
    })
  }

  private refreshShelter(m: MountedView, changedGlass?: readonly THREE.Box3[], siblingCover = changedGlass) {
    const { view, query, world, surfaces } = m
    m.shelter = m.spatial || requiresMediumPass(view.environment, view.enclosures)
      ? spatialShelter(view, query, [surfaces.architecture.roofShelter, ...world?.architectures.map(a => a.roofShelter) ?? []],
        [view, ...m.siblingViews]) : undefined
    const shelter = m.shelter ?? surfaces.architecture.roofShelter
    setFluidShelter(surfaces.terrain, shelter, changedGlass)
    for (const layer of world?.terrains ?? []) setFluidShelter(layer, shelter, siblingCover)
  }

  private swapArchitecture(mounted: MountedView, next: MountedArchitecture, retain = false) {
    const previous = mounted.surfaces
    if (previous.architecture === next.architecture) return
    next.applyArchitecture(this.visuals.surface, this.rain, this.targetAtmosphere?.direction ?? this.sunDirection)
    next.architecture.applyRoofMode(this.roofMode, this.camera.position)
    next.architecture.setWindowLighting(this.windowColor, this.windowIntensity)
    mounted.lampShadows?.attach(next.architecture.group)
    this.watchArchitecture(mounted, next)
    replaceGroup(mounted.group, previous.architecture.group, next.architecture.group)
    if (retain) {
      previous.wallBatches.group.removeFromParent()
      this.scene.add(next.wallBatches.group)
      return
    }
    const largeStreet = this.interactive && mounted.view.walls.length >= largeWallCount
    previous.wallBatches.dispose(largeStreet ? previous.structureTracker : undefined)
    this.scene.add(next.wallBatches.group)
    if (largeStreet) this.retiredResources.push(previous.structureTracker)
    else {
      this.retiredStructure?.disposeAll()
      this.retiredStructure = previous.structureTracker
    }
  }

  private installSurfaces(mounted: MountedView, view: WorldViewV2, next: MountedSurfaces, finishEdit?: () => void,
    { retain, siblingCover, keepRoom }: { retain?: WorldViewV2; siblingCover?: readonly THREE.Box3[]
      keepRoom?: { view: WorldViewV2; provider?: TerrainProviderV2 } } = {}): void {
    this.rockUploadsPending = true
    this.releasePreviousSurfaces()
    const previous = mounted.surfaces
    const terrainShared = previous.terrain === next.terrain
    const saveRoom = keepRoom && previous.architecture !== next.architecture && !this.paused && !this.layers.size &&
      !this.siblingViews.length && !this.contextRestoration && !this.rain && this.visuals.surface.drying >= 100 &&
      !previous.structureTracker.installingModels && !previous.tracker.installingModels &&
      !hasPendingRockResources(previous.structureTracker) && !hasPendingRockResources(previous.tracker) &&
      previous.structureTracker.fitsBufferBudget(16 * 1024 * 1024, true) &&
      (terrainShared || previous.tracker.fitsBufferBudget(32 * 1024 * 1024, true))
    next.applySurface(this.visuals.surface, this.rain, this.targetAtmosphere?.direction ?? this.sunDirection)
    this.swapArchitecture(mounted, next, saveRoom)
    if (keepRoom && saveRoom) {
      this.previousSurfaces = { kind: 'room', view: keepRoom.view, surfaces: { ...previous, terrainProvider: keepRoom.provider },
        after: view, terrainShared, expires: performance.now() + 10_000 }
    }
    if (terrainShared) {
      mounted.surfaces = next
      this.clearPortals()
      this.refreshShelter(mounted)
      this.renderer.renderLists.dispose()
      finishEdit?.()
      return
    }
    next.terrain.setFluidDebug(this.fluidPreview.channel)
    next.terrain.setFluidDecorations(!this.fluidPreview.hideDecorations)
    if (!next.terrain.hasFluidRefraction) this.refraction.release()
    this.reflection.release()
    if (previous.terrain.grass && keepGrassTrails(mounted.view, view)) next.terrain.prepareGrass?.()
    const grass = next.terrain.grass
    if (grass) {
      const continuity = keepGrassTrails(mounted.view, view)
      if (continuity) grass.inherit(previous.terrain.grass, saveRoom || !!retain)
      if (!continuity || !mounted.grassPositions) mounted.grassPositions = new Map([...mounted.props].map(([id, prop]) => [id, prop.position.clone()]))
      this.scene.add(grass.group)
    } else mounted.grassPositions = undefined
    previous.terrain.grass?.group.removeFromParent()
    replaceGroup(mounted.group, previous.terrain.group, next.terrain.group)
    mounted.surfaces = next
    this.clearPortals()
    this.recordSkyBake(mounted)
    this.updateSkyStrength(view.environment, view)
    this.refreshShelter(mounted, undefined, siblingCover)
    if (this.multiFloorGroup && this.siblingViews.some(sibling => sibling.relative === 'below')) {
      next.terrain.group.getObjectByName('diorama-plinth')?.traverse(node => node.layers.disable(0))
    }
    this.terrainPreview?.rebind(view, next.terrain.group, this.interactive && !!finishEdit)
    mounted.lampShadows?.attach(next.terrain.group)
    if (grass) mounted.lampShadows?.attachMaterial(grass.material)
    let railsMoved = false
    for (const [id, pose] of next.terrain.bridgeRailPoses) {
      const old = previous.terrain.bridgeRailPoses.get(id)
      if (old?.position.equals(pose.position) && old.rotation.equals(pose.rotation)) continue
      const rail = mounted.props.get(id)
      if (!rail) continue
      if (!railsMoved) this.visitLayers(layer => layer.incrementalEdits?.beforePoseEdit?.())
      applyBridgeRailPose(rail, pose)
      mounted.batches.move(rail)
      this.clayInspection?.moveProp(mounted.group, rail)
      railsMoved = true
    }
    this.renderer.renderLists.dispose()
    try {
      // The refit must include moved props and detached rails.
      // Draw their replacements while identical WebGL programs are still referenced.
      if (railsMoved) mounted.overview?.refit(view.props)
      if (finishEdit) finishEdit()
      else {
        mounted.bounds = playableBounds(view, mounted.group, next.terrain, mounted.staticBounds, mounted.unbatchedProps)
        if (mounted.world) mounted.bounds.union(mounted.world.bounds)
        mounted.center.y = (mounted.bounds.min.y + mounted.bounds.max.y) / 2
      }
    } finally {
      // One short-lived slot, never a stack of prior documents. A matching
      // undo/redo swaps before refitting, so either direction is reversible.
      if (retain && !this.paused && !this.layers.size && !this.siblingViews.length &&
          !previous.tracker.installingModels && !hasPendingRockResources(previous.tracker) &&
          previous.architecture === next.architecture && previous.tracker.fitsBufferBudget(32 * 1024 * 1024, true)) {
        if (keepRoom) previous.terrainProvider = keepRoom.provider
        else if (!previous.terrain.sampled) previous.terrainProvider = undefined
        this.previousSurfaces = { kind: 'sculpt', view: retain, surfaces: previous, expires: performance.now() + 10_000 }
      } else if (this.interactive && mounted.spatial) this.retiredResources.push(previous.tracker)
      else if (!saveRoom) previous.tracker.disposeAll()
    }
  }

  setSurfaceTextureMode(mode: SurfaceTextureMode): void {
    if (this.disposed || mode === this.surfaceTextureMode) return
    if (this.pendingProjection) return this.requestSettings(this.quality, mode)
    this.viewGeneration++
    const mounted = this.mounted
    if (mounted && this.layerView && !sameVisualState(mounted, this.layerView, mounted.pack, mounted)) {
      this.surfaceTextureMode = mode
      this.loadView(this.layerView, mounted.pack, mounted)
      return
    }
    if (mounted) this.replaceSurfaces(mounted, this.layerView ?? mounted.view, mode)
    this.surfaceTextureMode = mode
    if (mounted) {
      this.refreshMultiFloorContext()
      this.syncLayers()
      this.renderFrame()
    }
  }

  setMapLabelCanvas(canvas: HTMLCanvasElement | null, mode: MapLabelMode): void {
    this.mapLabels?.clear()
    this.mapLabels = canvas && mode !== 'none' ? new MapLabelLayer3D(canvas, mode) : undefined
  }

  setRoofMode(mode: RoofMode): void {
    const changed = this.roofMode !== mode
    this.roofMode = mode
    this.mounted?.surfaces.architecture.applyRoofMode(mode, this.camera.position, mode === 'exterior' ? 1 : 0)
    if (changed && this.mounted) {
      this.clearPlacementPreview()
      this.syncLayers()
    }
  }

  setArtStyle2D(style: ArtStyle2D): void {
    const filter = artStyleFilters[style]
    if (this.clayInspection) this.clayInspection.canvasFilter = filter
    else this.renderer.domElement.style.filter = filter
  }

  setClayInspectionMode(enabled: boolean): void {
    if (enabled === this.requested.clay) return
    this.setRenderProfile(enabled ? { preset: 'clay' } : this.beforeClay ?? { preset: 'balanced' })
  }

  private applyClayMode(enabled: boolean): void {
    if (this.disposed || enabled === !!this.clayInspection) return
    const style = this.renderer.domElement.style
    if (enabled) {
      this.clayInspection = new ClayInspection(style.filter)
      style.filter = ''
      this.clearPortals()
      this.releaseLitTargets()
    } else {
      const clay = this.clayInspection!
      this.clayInspection = undefined
      style.filter = clay.canvasFilter
      clay.dispose()
    }
    this.lastFrame = undefined
  }

  private releaseLitTargets(): void {
    this.visualPass?.releaseTargets()
    this.refraction.release()
    this.reflection.release()
    const shadow = this.sun.shadow
    shadow.map?.dispose()
    shadow.map = null
    shadow.needsUpdate = true
  }

  /** A style change cannot affect the compiled terrain, query, shadows or material leases. */
  private switchLook(m: MountedView, environment: EnvironmentV2, view?: WorldViewV2, spatial?: MountedView['spatial']) {
    const geology = m.spatial && geologyForView(m.view)
    const withEnvironment = (floor: WorldViewV2) => {
      const copy = { ...floor, environment }
      if (m.spatial && geology) {
        bindGeologyToView(copy, geology)
        bindRockMassScene(copy, m.spatial.scene)
      }
      return copy
    }
    // Keep the terrain's prepared scene identity on an environment-only
    // update. A synthetic scene loses its link to the unprojected supports
    // and the next water/sky edit would offset the foundations twice.
    if (spatial) m.spatial = spatial
    m.view = withEnvironment(m.view)
    m.siblingViews = m.siblingViews.map(withEnvironment)
    this.siblingViews = this.siblingViews.map(entry => ({ ...entry, view: withEnvironment(entry.view) }))
    this.layerView = view ?? withEnvironment(this.layerView ?? m.view)
    this.configureLighting(m, environment)
    this.applyAtmosphere(1)
    // The new viewport revision invalidates the mirror image while retaining
    // the framebuffer and the shadow-map allocation.
    this.viewportRevision++
    this.visualPass?.cache.invalidate()
    if (!this.interactive || this.paused) this.renderFrame()
  }

  setEnvironment(environment: EnvironmentV2): void {
    const current = this.mounted
    if (this.previousSurfaces && !sameJsonValue(this.previousSurfaces.view.environment, environment)) this.releasePreviousSurfaces()
    if (this.refinement?.keepRoom && !sameJsonValue(this.refinement.keepRoom.view.environment, environment)) {
      this.refinement.keepRoom = undefined
    }
    if (this.pendingProjection && current?.view.environment !== environment) {
      this.pendingProjection.environment = environment
      return
    }
    if (current && !this.pendingProjection && this.layerView && onlyLookChanged(this.layerView.environment, environment)) {
      return this.switchLook(current, environment)
    }
    if (current?.spatial && !sameJsonValue(current.view.environment, environment)) {
      const scene = spatialSceneWithEnvironment(current.spatial.scene, environment)
      const active = scene.floors.find(v => v.floor.id === current.view.floor.id)!
      this.loadView(active, current.pack, { packs: current.packs, visualRevision: current.visualRevision, publicScene: current.publicScene,
        spatial: { ...current.spatial, scene } }, this.asyncViewport() ? 'edit' : 'immediate')
      return
    }
    this.setArtStyle2D(environment.artStyle2D)
    const previous = this.layerView
    if (previous?.environment !== environment) this.viewGeneration++
    // Preserve direct environment edits for rebuilds. The host publishes its complete view via syncLayerView.
    if (this.layerView && environment !== this.layerView.environment) this.layerView = { ...this.layerView, environment }
    const mounted = this.mounted
    if (!mounted) return
    const view = this.layerView ?? { ...mounted.view, environment }
    if (!sameVisualState(mounted, view, mounted.pack, mounted)) {
      this.loadView(view, mounted.pack, mounted)
      return
    }
    if (previous && previous.environment.globalWaterLevelMm !== environment.globalWaterLevelMm) this.clearPortals()
    const weather = this.configureVisuals(mounted, environment)
    this.configureWeather(weather)
    const rockClearanceChanged = previous &&
      (previous.environment.globalWaterLevelMm !== environment.globalWaterLevelMm ||
        !sameJsonValue(previous.environment.sky?.lowClouds, environment.sky?.lowClouds)) &&
      (hasEdgeEcologyHost(view) || hasEdgeEcologyHost(mounted.view))
    if (this.interactive && previous && this.layerView) {
      if ((previous.environment.stageMode ?? 'plinth') !== (environment.stageMode ?? 'plinth') || rockClearanceChanged) {
        // Stage changes can replace the height sampler as well as the horizon.
        // Carry any unfinished edit into the new surface job.
        const source = this.refinement?.source ?? previous
        const updateFoundations = this.refinement?.updateFoundations ?? false
        const preview = this.refinement?.preview
        if (this.refinement) cancelBuild(this.refinement.steps)
        this.refinement = { source, preview, updateFoundations, presentFirst: true, pendingArchitecture: this.refinement?.pendingArchitecture,
          steps: this.prepareSurfaces(mounted, this.layerView, updateFoundations) }
      }
      return
    }
    if (mounted.surfaces.stageMode !== (environment.stageMode ?? 'plinth') || rockClearanceChanged) {
      this.replaceSurfaces(mounted, this.layerView ?? { ...mounted.view, environment }, this.surfaceTextureMode)
      this.refreshMultiFloorContext()
      this.updateCameraRange(mounted)
      this.fitSunShadow()
      this.syncLayers()
      this.renderFrame()
    }
  }

  /** Preview a slider gesture without publishing it to the world or extension layers. */
  previewVisuals(visuals3D: EnvironmentV2['visuals3D'] | null): void {
    if (!this.mounted || this.layerView?.audience !== 'gm') return
    const { environment } = this.layerView
    this.configureVisuals(this.mounted, visuals3D === null ? environment : { ...environment, visuals3D })
  }

  previewEnvironment(stroke?: import('@sceneweave/core').EnvironmentStrokeV2) {
    if (!this.mounted || this.layerView?.audience !== 'gm') return
    this.configurePaint(this.mounted, this.layerView.environment, stroke)
  }

  private configurePaint(mounted: MountedView, environment: EnvironmentV2, draft?: import('@sceneweave/core').EnvironmentStrokeV2) {
    this.viewportRevision++
    this.environmentAtlas.update(mounted.view, environment, draft)
    mounted.trees.local = this.environmentAtlas.field
    this.syncPresentation(mounted, environment)
  }

  private syncPresentation(m: MountedView, environment = this.layerView?.environment ?? m.view.environment) {
    if (this.staticExport || m.spatial?.staticExport) return
    const features = this.getEffectiveRenderFeatures()
    const terrain = m.surfaces.terrain
    const previous = m.presentation
    const slice = this.projectionMode === 'ortho-topdown' ? planSliceForView(this.planViewSlice, m.view) : undefined
    if (previous?.features === features && previous.slice === slice && previous.terrain === terrain && previous.view === m.view &&
      previous.environment === environment && previous.stack === this.multiFloorGroup) return
    const solid = slice && new Set(slice.layers.filter(isSolidPlanLayer).map(layer => layer.floorId))
    const enclosures = solid ? m.view.enclosures?.filter(item => solid.has(item.floorId)) : m.view.enclosures
    const mediumEnvironment = slice && !slice.showOcean ? { ...environment, globalWaterLevelMm: undefined } : environment
    const spatial = (!slice || !!slice.displayFloorId) && requiresMediumPass(mediumEnvironment, enclosures)
    const plan = planRenderFrame(features, spatial)
    this.pipeline.configure(this.renderer, plan, features)
    if (!features.postFx.volumetrics || features.localLights === 'off') this.clearPortals()
    m.presentation = { features, view: m.view, environment, terrain, stack: this.multiFloorGroup, slice }
    if (m.view.enclosures?.length) applyWorldMediumPresentation(m.group, features.worldMedium)
    const sameGeometry = previous?.view === m.view && previous.environment === environment && previous.slice === slice
    if ((spatial || m.medium) && (!sameGeometry || features.worldMedium !== previous?.features.worldMedium)) {
      if (!m.medium) {
        m.medium = new WorldMedium(m.tracker)
        m.group.add(m.medium.group)
      }
      if (m.mediumSteps) cancelBuild(m.mediumSteps)
      const steps = sameGeometry ? m.medium.setMode(features.worldMedium)
        : m.medium.build(mediumEnvironment, m.query?.boundsMm ?? m.view.boundsMm, enclosures ?? [],
          [m.view, ...m.siblingViews].filter(v => !solid || solid.has(v.floor.id)), spatial ? features.worldMedium : 'off')
      m.mediumSteps = steps.next().done ? undefined : steps
    }
    for (const layer of [m, ...m.world?.residentFloors ?? []]) {
      if (!this.capturing) applyPropRenderFeatures(layer.props.values(), features)
      layer.surfaces.terrain.applyRenderFeatures?.(features)
      layer.surfaces.terrain.setFluidFeatures?.(features, features.waterOptics !== 'flat',
        mediumEnvironment.globalWaterLevelMm, enclosures)
    }
    this.multiFloorGroup?.applyFeatures(features)
    if (!terrain.grass) m.grassPositions = undefined
  }

  /** Share one time slice across resident floors. Only the active view can
   * submit work, even if a previous GM floor is cached for quick return. */
  private advancePresentation(m: MountedView, flush = false) {
    if (this.capturing || !flush && (this.pendingProjection || this.refinement || this.pendingFloors || this.fast)) return
    if (m.mediumSteps) {
      const deadline = performance.now() + 2
      do {
        if (m.mediumSteps.next().done) {
          m.mediumSteps = undefined
          this.viewportRevision++
          break
        }
      } while (performance.now() < deadline)
      return
    }
    for (const terrain of [m.surfaces.terrain, ...m.world?.terrains ?? [], ...this.multiFloorGroup?.terrains ?? []]) {
      if (!terrain.pendingDetails) continue
      const grass = terrain.grass
      terrain.advanceDetails?.(flush)
      const created = terrain.grass
      if (created && grass !== created) {
        m.lampShadows?.attachMaterial(created.material)
        if (terrain === m.surfaces.terrain) {
          this.scene.add(created.group)
          m.grassPositions = new Map([...m.props].map(([id, p]) => [id, p.position.clone()]))
        }
      }
      if (!terrain.pendingDetails || grass !== terrain.grass) {
        this.viewportRevision++
        this.updateSkyStrength()
        this.recordSkyBake(m)
        this.sun.shadow.needsUpdate = true
      }
      break
    }
  }

  private updateSkyStrength(environment = this.layerView?.environment, active = this.mounted?.view) {
    const strength = this.look ? A4_LOOK_CALIBRATIONS[this.look].skyStrength : 0
    for (const tracker of this.rockResourceTrackers()) skyVisibilityUniforms(tracker).swSkyVisStrength.value = strength
    const m = this.mounted
    if (!m) return
    const setReturn = (tracker: ResourceTracker, view: WorldViewV2) => {
      const color = groundReturnColor(tracker)
      if (this.look && this.targetAtmosphere) groundReturn(view, this.targetAtmosphere, this.visuals.light.fill, color, environment)
      else color.setScalar(0)
    }
    setReturn(m.surfaces.tracker, active ?? m.view)
    m.world?.surfaces.forEach((surface, i) => setReturn(surface.tracker, m.siblingViews[i]))
  }

  private configureLighting(mounted: MountedView, environment: EnvironmentV2) {
    const lighting = resolveLighting(mounted.view, mounted.pack, environment, this.supportsVisualPass(),
      this.capturing ? undefined : this.previewLook, !!this.clayInspection)
    this.visuals = lighting.settings
    this.targetAtmosphere = lighting.atmosphere
    this.look = lighting.style
    this.updateSkyStrength(environment)
    return lighting
  }

  private configureWeather(weather: WeatherPreset) {
    const tier = this.capturing || this.requested.motion === 'full' ? 'high' : 'balanced'
    for (const layer of this.weather) layer.configure(weather, tier)
  }

  private configureVisuals(mounted: MountedView, environment: EnvironmentV2) {
    const previous = this.visuals
    const { settings, lighting, weather } = this.configureLighting(mounted, environment)
    if (environment.landscape) {
      const color = new THREE.Color(environment.sky?.horizonMist?.color ?? lighting.fogColor)
      tintLandscape(mounted.surfaces.terrain.group, color)
      for (const terrain of mounted.world?.terrains ?? []) tintLandscape(terrain.group, color)
    }
    this.configurePaint(mounted, environment)
    this.sun.shadow.intensity = this.effectiveShadowIntensity(settings.light.shadow / 100, environment)
    this.rain = groundRain(environment.weather)
    const sun = mapLight(environment, settings.light)
    mounted.surfaces.applySurface(settings.surface, this.rain, sun, mounted.view)
    mounted.surfaces.applyArchitecture(settings.surface, this.rain, sun, mounted.view)
    this.multiFloorGroup?.surfaces.forEach(apply => apply(settings.surface, this.rain, sun))
    mounted.world?.surfaces.forEach(({ applySurface, applyArchitecture }, i) => {
      applySurface(settings.surface, this.rain, sun, mounted.siblingViews[i])
      applyArchitecture(settings.surface, this.rain, sun, mounted.siblingViews[i])
    })
    const grass = mounted.view.floor.nature?.enabled === false ? undefined : mounted.view.floor.nature?.grass
    const wind = groundWind(grass, settings.wind)
    this.wind.set(wind.x, wind.y)
    mounted.trees.gust = grass?.gust
    const enableMotes = settings.wind.motes && this.requested.shadows !== 'off' && !this.requested.clay
    if (enableMotes && !this.motes) {
      this.motes = new SunMotes(this.sun)
      this.scene.add(this.motes.points)
    } else if (!enableMotes && this.motes) {
      this.motes.dispose()
      this.motes = undefined
    }
    if (previous.color.exposure !== settings.color.exposure || previous.air.haze !== settings.air.haze ||
      !sameJsonValue(previous.light, settings.light)) this.applyAtmosphere(1)
    return weather
  }

  supportsVisualPass(): boolean {
    return SceneVisualPass.supported(this.renderer)
  }

  /** The split canvas samples the live simulation, including a paused river. */
  getEnvironmentTime() {
    return { grass: this.elapsed, water: this.fluidElapsed }
  }

  get navigationEnabled(): boolean { return this.controls.enabled }

  getPlanCenter(): PointMm {
    const { x, z } = this.controls.target
    return { x: x * 1000, y: z * 1000 }
  }

  centerOn(point: PointMm): void {
    const offset = new THREE.Vector3(point.x / 1000 - this.controls.target.x, 0, point.y / 1000 - this.controls.target.z)
    this.camera.position.add(offset)
    this.controls.target.add(offset)
    this.controls.update()
  }

  setControlPreset(preset: ControlPreset): void {
    if (this.orbitDrag.preset === preset) return
    this.orbitDrag.stop()
    this.orbitDrag.preset = preset
  }

  orbitHorizontal(radians: number): void { this.rotateOrbit(radians, 0) }

  private rotateOrbit(horizontal: number, vertical: number): void {
    if ((!horizontal && !vertical) || !Number.isFinite(horizontal + vertical)
      || !this.controls.enabled || this.projectionMode !== 'perspective') return
    this.orbitDamping = true
    if (this.opening) this.opening.moved = true
    if (horizontal) this.controls.rotateLeft(horizontal)
    if (vertical) this.controls.rotateUp(vertical)
    this.setEditingMotion(true)
  }

  getCapturePose() {
    return {
      position: this.camera.position.toArray(), quaternion: this.camera.quaternion.toArray(),
      target: this.controls.target.toArray(), fov: this.camera.fov,
      widthPx: this.viewportWidth, heightPx: this.viewportHeight,
      roofMode: this.roofMode, projection: this.projectionMode,
    }
  }

  setCapturePose(pose: ReturnType<SceneweaveThreeEngine['getCapturePose']>) {
    this.setProjectionMode(pose.projection)
    if (this.capturing) {
      this.viewportWidth = pose.widthPx
      this.viewportHeight = pose.heightPx
    }
    this.camera.position.fromArray(pose.position)
    this.camera.quaternion.fromArray(pose.quaternion)
    this.controls.target.fromArray(pose.target)
    this.camera.fov = pose.fov
    this.camera.aspect = pose.widthPx / pose.heightPx
    this.camera.updateProjectionMatrix()
    this.camera.updateMatrixWorld()
    this.setRoofMode(pose.roofMode)
    this.applyAtmosphere(1)
  }

  setProjectionMode(mode: ProjectionMode): void {
    if (this.projectionMode === mode) return
    this.projectionMode = mode
    if (mode === 'perspective') this.releasePlanFrame()
    this.rankedCameraPosition.setScalar(Infinity)
    this.orbitDrag.stop()
    this.clearPlacementPreview()
    this.sky.dome.visible = mode === 'perspective'
    // A vertical projection has no horizon geometry. Use the theme's live
    // horizon colour behind holes and isolated islands instead of clearing black.
    this.scene.background = mode === 'perspective' ? null : this.sky.uniformColors.skyHorizon.value
    this.scene.fog = mode === 'perspective' ? this.fog : null
    this.lastPose = undefined
    this.applyAtmosphere(1)
    this.sun.shadow.needsUpdate = true
    this.viewportRevision++
  }

  syncOrthoViewport(viewport: OrthoViewport): void {
    const { centerMm, zoomPxPerM, widthPx, heightPx } = viewport
    if (![centerMm.x, centerMm.y, zoomPxPerM, widthPx, heightPx].every(Number.isFinite)
      || Math.min(zoomPxPerM, widthPx, heightPx) <= 0) return
    if (sameJsonValue(this.orthoViewport, viewport)) return
    this.orthoViewport = { ...viewport, centerMm: { ...centerMm } }
    this.viewportRevision++
  }

  /** Orthographic plan presentation only. Keep all authored geometry resident. */
  setPlanViewSlice(slice: ResolvedPlanViewSlice | undefined): void {
    if (this.disposed || this.planViewSlice === slice) return
    this.planViewSlice = slice
    if (!slice) this.releasePlanFrame()
    this.sun.shadow.needsUpdate = true
    this.viewportRevision++
  }

  private releasePlanFrame() {
    this.planResources.reset()
    this.planVisualPass?.dispose()
    this.planVisualPass = undefined
    this.updatePlanShadowBounds()
  }

  private updatePlanShadowBounds(bounds?: THREE.Box3) {
    if (bounds?.isEmpty()) bounds = undefined
    if (this.planShadowBounds === bounds || (bounds && this.planShadowBounds?.equals(bounds))) return
    this.planShadowBounds = bounds
    this.fitSunShadow()
    this.sun.shadow.needsUpdate = true
  }

  private updateOrthoCamera(plan?: PlanSliceFrame): void {
    const bounds = plan && !plan.bounds.isEmpty() ? plan.bounds : this.mounted && this.displayBounds(this.mounted)
    const viewport = this.orthoViewport ?? {
      centerMm: { x: (bounds ? bounds.min.x + bounds.max.x : 0) * 500, y: (bounds ? bounds.min.z + bounds.max.z : 0) * 500 },
      widthPx: this.viewportWidth, heightPx: this.viewportHeight, zoomPxPerM: 20,
    }
    const environment = this.layerView?.environment
    const water = !plan || plan.slice.showOcean ? environment?.globalWaterLevelMm : undefined
    const clouds = plan?.slice.visibleLowClouds ?? []
    const emptyElevation = plan?.bounds.isEmpty() ? plan.slice.elevationMm / 1000 : undefined
    const bottom = Math.min(emptyElevation ?? bounds?.min.y ?? 0, water == null ? Infinity : water / 1000,
      ...clouds.map(cloud => cloud.baseElevationMm / 1000))
    const top = Math.max(emptyElevation ?? bounds?.max.y ?? 0, water == null ? -Infinity : water / 1000,
      ...clouds.map(cloud => (cloud.baseElevationMm + cloud.thicknessMm) / 1000))
    configureTopDownCamera(this.orthoCamera, viewport, bottom, top)
    this.orthoCamera.layers.mask = this.camera.layers.mask
  }

  setSupportWarnings(ids: readonly string[]): void {
    this.supportWarningIds = new Set(ids)
  }

  private updateSupportWarnings(batch: boolean): void {
    const mounted = this.mounted
    const show = batch && this.interactive && mounted?.view.audience === 'gm'
      && !this.pendingProjection && this.supportWarningIds.size > 0
    this.supportWarnings.visible = show
    if (!show || !mounted) return
    const root = this.supportWarnings
    const geometry = this.supportWarningGeometry ??= (() => {
      const box = new THREE.BoxGeometry(1, 1, 1)
      const edges = new THREE.EdgesGeometry(box)
      box.dispose()
      return this.tracker.trackGeometry(edges)
    })()
    const material = this.supportWarningMaterial ??= this.tracker.trackMaterial(new THREE.LineBasicMaterial({
      color: '#ffb33f', depthWrite: false, fog: false, toneMapped: false,
    }))
    const bulbs = mounted.group.userData.lightProxyGroup as THREE.Group | undefined
    let index = 0
    for (const id of this.supportWarningIds) {
      const prop = mounted.view.props.find(item => item.id === id)
      const node = mounted.props.get(id) ?? bulbs?.children.find(child => child.userData.pickTarget?.id === id)
      if (!node) continue
      let line = root.children[index++]
      if (!line) {
        line = new THREE.LineSegments(geometry, material)
        line.renderOrder = 6
        root.add(line)
      }
      node.getWorldPosition(line.position)
      node.getWorldQuaternion(line.quaternion)
      const width = (prop?.sizeMm.width ?? 350) / 1000
      const height = (prop?.sizeMm.height ?? 350) / 1000
      const depth = (prop?.sizeMm.depth ?? 350) / 1000
      line.scale.set(width + .12, height + .12, depth + .12)
      if (prop) line.position.y += height * .5
      line.visible = true
    }
    for (const line of root.children.slice(index)) line.visible = false
  }

  moveCamera(right: number, forward: number, up: number): void {
    if (this.opening && (right || forward || up)) this.opening.moved = true
    const angle = this.controls.getAzimuthalAngle()
    const sin = Math.sin(angle), cos = Math.cos(angle)
    const scale = Math.max(1, this.camera.position.distanceTo(this.controls.target)) * 0.7
    const offset = new THREE.Vector3(right * cos - forward * sin, up, -right * sin - forward * cos).multiplyScalar(scale)
    this.camera.position.add(offset)
    this.controls.target.add(offset)
    this.controls.update()
  }

  setCameraPreset(preset: CameraPreset, focus?: PlanFocus): void {
    this.preset = preset
    const mounted = this.mounted
    this.camera.fov = 40
    this.controls.minDistance = 0.55
    const waterside = preset === 'waterside' && mounted && !this.multiFloorGroup && !mounted.world
      ? frameWaterside(mounted.view, this.camera, mounted.surfaces.terrainProvider) : undefined
    const overview = preset === 'overview' || (preset === 'waterside' && !waterside)
    const bounds = mounted && this.displayBounds(mounted)
    const center = mounted?.center.clone() ?? new THREE.Vector3()
    if ((this.multiFloorGroup || mounted?.world) && bounds && preset !== 'street') bounds.getCenter(center)
    const radius = bounds ? Math.max(1, bounds.getSize(new THREE.Vector3()).length() / 2) : 6
    const halfFov = THREE.MathUtils.degToRad(this.camera.fov / 2)
    const angle = Math.min(halfFov, Math.atan(Math.tan(halfFov) * this.camera.aspect))
    let direction = new THREE.Vector3(0.86, 0.84, 1)
    let distance = radius / Math.sin(angle) * 1.04
    if (overview && mounted && bounds && !this.multiFloorGroup && !mounted.world && mounted.view.rooms.some(room => room.frontage)) {
      const street = frameStreetOverview(bounds, this.camera, mounted.datum)
      center.copy(street.center)
      direction = street.direction
      distance = street.distance
    }
    if (preset === 'tactical') direction = new THREE.Vector3(0.16, 1.55, 0.25)
    if (preset === 'street') {
      direction = new THREE.Vector3(0.65, 0.21, 1)
      center.y = (mounted?.datum ?? 0) + 1.15
      distance = THREE.MathUtils.clamp(radius * 0.72, 4, 20)
    }
    if (waterside) {
      center.copy(waterside.center)
      direction = waterside.direction
      distance = waterside.distance
    }
    // A hand-positioned plan has an explicit centre and pixels per metre.
    // Keep its scale at the target plane, using the preset for the viewing angle.
    if (mounted && focus && focus.zoomPxPerM > 0 && this.viewportHeight > 0) {
      const { x, y, width, height } = mounted.view.boundsMm
      center.x = THREE.MathUtils.clamp(focus.centerMm.x, x, x + width) / 1000
      center.z = THREE.MathUtils.clamp(focus.centerMm.y, y, y + height) / 1000
      center.y = mounted.surfaces.terrainProvider?.getHeightAt(center.x, center.z) ?? mounted.datum
      distance = THREE.MathUtils.clamp(this.viewportHeight / (2 * focus.zoomPxPerM * Math.tan(halfFov)), 2, radius / Math.sin(angle) * 1.04)
    }
    if (mounted) this.updateCameraRange(mounted, distance)
    this.controls.target.copy(center)
    this.camera.position.copy(center).addScaledVector(direction.normalize(), distance)
    this.controls.update()
    this.presetTarget.copy(this.controls.target)
    this.presetPosition.copy(this.camera.position)
    this.orbitBoundary.remember(this.camera.position, this.controls.target)
    this.presetDistance = this.camera.position.distanceTo(this.controls.target)
    this.mounted?.surfaces.architecture.applyRoofMode(this.roofMode, this.camera.position, 0)
  }

  captureViewpoint(): Pick<CameraViewpointV2, 'positionMm' | 'targetMm' | 'verticalFovDeg'> {
    const target = this.controls.enabled ? this.controls.target : this.camera.getWorldDirection(new THREE.Vector3())
      .multiplyScalar(5).add(this.camera.position)
    return { positionMm: worldPointMm(this.camera.position), targetMm: worldPointMm(target), verticalFovDeg: this.camera.fov }
  }

  applyViewpoint(pose: CameraViewpointV2, arrive = false) {
    const mounted = this.mounted
    if (!mounted || mounted.view.floor.id !== pose.floorId || this.disposed || this.scopeBlocked) return false
    if (mounted.view.audience === 'player' && (pose.visibility !== 'public'
      || !mounted.spatial?.scene.cameraViewpoints.some(item => item.id === pose.id && sameJsonValue(item, pose)))) return false
    if (!this.controls.enabled && !arrive) return false
    if (this.pendingProjection) {
      this.pendingProjection.pose = { viewpoint: pose, arrive }
      return true
    }
    const last = this.lastPose
    if (!arrive && last && this.roofMode === pose.roofMode && last.time === this.elapsed && last.frame === this.viewportFrame &&
      last.revision === this.viewportRevision && this.selectedId === last.selection && !this.detailsPending &&
      !this.refinement && !this.pendingFloors && !this.placementMotion && !this.terrainPreview?.root.visible &&
      !this.placementPreview?.root.visible && !this.supportWarnings.visible && !this.sun.shadow.needsUpdate && !this.renderer.shadowMap.needsUpdate &&
      sameJsonValue(last.pose, pose) && last.matrix.equals(this.camera.matrixWorld) && last.projection.equals(this.camera.projectionMatrix)) {
      this.viewpointChanges++
      return true
    }
    if (arrive && pose.arrivalFeetMm) {
      const feet = pose.arrivalFeetMm
      const q = mounted.query
      const support = q && resolveWalkArrival(q, feet)
      if (!support) return false
      this.arrivalFeet = support
      this.arrivalRevision++
      this.syncLayers()
    }
    if (this.controls.enabled) this.positionViewpoint(pose, mounted)
    this.setRoofMode(pose.roofMode)
    const before = this.viewportFrame
    this.renderFrame()
    if (this.viewportFrame > before) this.rememberPose(pose)
    else this.lastPose = undefined
    this.viewpointChanges++
    return true
  }

  private rememberPose(pose: CameraViewpointV2) {
    this.lastPose = { pose, time: this.elapsed, revision: this.viewportRevision, frame: this.viewportFrame,
      matrix: this.camera.matrixWorld.clone(), projection: this.camera.projectionMatrix.clone(), selection: this.selectedId }
  }

  private positionViewpoint(pose: CameraViewpointV2, mounted: MountedView) {
    const damping = this.controls.enableDamping
    this.controls.enableDamping = false
    this.controls.update()
    this.controls.enableDamping = damping
    this.controls.minDistance = .1
    this.camera.fov = pose.verticalFovDeg
    this.controls.target.copy(spaceVector(pose.targetMm))
    this.camera.position.copy(spaceVector(pose.positionMm))
    this.updateCameraRange(mounted, this.camera.position.distanceTo(this.controls.target))
    this.controls.update()
    this.orbitBoundary.remember(this.camera.position, this.controls.target)
    this.camera.updateMatrixWorld()
    this.viewportRevision++
  }

  getSpatialQuery() {
    return this.scopeBlocked ? undefined : this.mounted?.query
  }

  private atPreset() {
    return this.camera.position.distanceToSquared(this.presetPosition) < 1e-10 &&
      this.controls.target.distanceToSquared(this.presetTarget) < 1e-10
  }

  /** Only explicit pans or dollies should replace a fitted plan. An orbit
   * around the current point leaves its centre and scale alone. */
  getEditedPlanFocus(): PlanFocus | undefined {
    if (this.disposed || !this.mounted || !this.viewportHeight || this.layerView?.audience !== 'gm') return
    const distance = this.camera.position.distanceTo(this.controls.target)
    if (this.controls.target.distanceToSquared(this.presetTarget) < 1e-6 && Math.abs(distance - this.presetDistance) < 1e-3) return
    const { left, top, width, height } = this.renderer.domElement.getBoundingClientRect()
    const point = this.pickPlacement(left + width / 2, top + height / 2, { mode: 'ground' })
    if (!point) return
    const centerMm = point.positionMm
    const ground = new THREE.Vector3(centerMm.x / 1000, point.worldElevationMm / 1000, centerMm.y / 1000)
    const span = 2 * this.camera.position.distanceTo(ground) * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))
    if (span > 0) return { centerMm, zoomPxPerM: this.viewportHeight / span }
  }

  selectEntity(id: string | null): void {
    if (this.pendingProjection) this.pendingProjection.selection = id
    const mounted = this.mounted
    if (id && mounted?.pendingProps.has(id)) this.addPendingProps(mounted, id)
    const prop = id === null ? undefined : mounted?.props.get(id)
    const water = id !== null && mounted?.view.audience === 'gm' &&
      mounted.view.terrainAreas.some(area => area.kind === 'water' && area.id === id)
    const next = prop || water ? id : null
    if (next === this.selectedId) return
    this.selectedId = next
    this.updateSelectionRing()
    this.onSelect?.(prop ? { ...prop.userData.entity } : next === null ? null : { kind: 'terrainArea', id: next })
  }

  /** Only hints under the editable GM root may be hidden. Published masks
   * are ordinary opaque geometry and are never controlled by this switch. */
  setEditorGuides(visible: boolean): void {
    if (this.editorGuides === visible) return
    this.editorGuides = visible
    this.syncEditorGuides()
    this.viewportRevision++
  }

  private syncEditorGuides(visible = this.editorGuides): void {
    const layer = this.mounted
    if (!layer || layer.view.audience !== 'gm') return
    const bulbs = layer.group.userData.lightProxyGroup as THREE.Group | undefined
    if (bulbs) bulbs.visible = visible
    const parent = layer.world ? layer.group : layer.surfaces.architecture.group
    for (const child of parent.children) if (child.name === 'gm-privacy-overlay') child.visible = visible
  }

  setSelectionEnabled(enabled: boolean): void {
    this.selectionEnabled = enabled
    if (!enabled) this.press = undefined
  }

  /** Let OrbitControls track the painting finger for a later pinch without turning the camera. */
  suspendSingleTouchOrbit(): () => void {
    const bindings = this.controls.touches
    const previous = bindings.ONE
    bindings.ONE = null
    return () => { bindings.ONE = previous }
  }

  pickPlacement(clientX: number, clientY: number, options: PropPlacementOptions3D = {}): PropPlacement3D | null {
    const view = this.layerView
    if (view?.audience !== 'gm') return null
    const sculpt = options.mode === 'ground' && options.sculpt && !options.previewVoid
    const mounted = this.updatePointerRay(clientX, clientY, options.mode === 'ground' || options.mode === 'wall', sculpt)
    if (!mounted || !samePlacementScope(view, mounted.view) || Math.abs(this.pointer.x) > 1 || Math.abs(this.pointer.y) > 1) return null
    return pickPropPlacement3D(this.raycaster, mounted.group, view, mounted.surfaces.terrainProvider, options)
  }

  setPlacementPreview(preview: PlacementPreview3D | null): void {
    const view = this.layerView
    const mounted = this.mounted?.view
    if (!preview || this.disposed || view?.audience !== 'gm' || !mounted || !samePlacementScope(view, mounted)) {
      this.clearPlacementPreview()
      return
    }
    if (!this.placementPreview) {
      this.placementPreview = createPlacementPreview(this.tracker)
      this.scene.add(this.placementPreview.root)
    }
    this.placementPreview.update(preview)
  }

  setPlacementMotion(sample?: PlacementMotion3D): void {
    this.placementMotion = this.interactive && this.mounted?.view.audience === 'gm' ? sample : undefined
  }

  /** Queue both model variants while the fill preview is open. Never mount
   * a draft or modify the pack's cached prototype. */
  preparePropFill(draft: readonly Omit<WorldViewV2['props'][number], 'id'>[]) {
    const m = this.mounted
    if (!draft.length || !m || !this.interactive || m.view.audience !== 'gm' || !this.renderer.compileAsync) return
    const props = draft.filter(prop => prop.modelSeed !== undefined).map(prop => ({ ...prop, id: '' }))
    if (!props.length) return
    const seen = m.fillMaterials ??= new WeakSet<THREE.Material>()
    let cancelled = false
    let prepare: ReturnType<typeof prepareDetailPrograms> | undefined
    let prepareDepth: ReturnType<typeof prepareDetailPrograms> | undefined
    const recipe = m.pack.renderRecipe?.surface?.stone
    const warm = (prototype: THREE.Group) => {
      if (cancelled || this.disposed || this.mounted !== m) return
      const samples = new THREE.Group()
      const depths = new THREE.Group()
      // Use the viewport's texture copies, so the first stamp reuses the
      // uploads without changing ownership of the cached GLB.
      const model = m.tracker.trackObject(clonePackAssetScene(prototype, m.tracker, 'fill-preview'))
      model.traverse(node => {
        if (!(node instanceof THREE.Mesh) || node instanceof THREE.SkinnedMesh) return
        for (const source of Array.isArray(node.material) ? node.material : [node.material]) {
          if (seen.has(source)) continue
          seen.add(source)
          // The micro-surface parameters are uniforms. Compile its actual
          // shader with both object types instead of a plain material clone.
          const sample = () => {
            const copy = m.tracker.trackMaterial(source.clone())
            return recipe && copy instanceof THREE.MeshStandardMaterial
              ? attachSurfaceDetail(copy, m.tracker, { kind: 'stone', recipe, quality: this.quality,
                elevationMm: m.view.floor.elevationMm, waterLayer: setSurfaceDetailWater(m.tracker, m.view) })
              : copy
          }
          samples.add(new THREE.Mesh(node.geometry, sample()))
          if (!source.transparent) samples.add(new THREE.InstancedMesh(node.geometry, sample(), 1))
          if (source instanceof THREE.MeshStandardMaterial && source.map && source.alphaTest > 0) {
            const depth = () => m.tracker.trackMaterial(new THREE.MeshDepthMaterial({
              map: source.map, alphaMap: source.alphaMap, alphaTest: source.alphaTest, side: source.side,
            }))
            depths.add(new THREE.Mesh(node.geometry, depth()), new THREE.InstancedMesh(node.geometry, depth(), 1))
          }
          for (const texture of Object.values(source)) if (texture instanceof THREE.Texture && texture.image && texture.version) {
            try { this.renderer.initTexture(texture) } catch { /* retry on the first draw */ }
          }
        }
      })
      if (!samples.children.length) return
      m.lampShadows?.attach(samples)
      prepare ??= this.detailPrograms()
      void prepare(samples).catch(() => {})
      if (depths.children.length) {
        prepareDepth ??= this.detailPrograms(true)
        void prepareDepth(depths).catch(() => {})
      }
    }
    void preloadBuiltinHeroModels({ ...m.view, props }, m.pack, m.packs, warm, this.buildFeatures).catch(() => {})
    return () => { cancelled = true }
  }

  /** Submit the first room's programs only after selecting the room tool.
   * A new palette replaces the previous samples after Three acquires any
   * shared programs. The last palette lives at most as long as this floor. */
  prepareRoomMaterials(pack: ThreeThemePack, style: WallStyleKind, category: MaterialCategory) {
    const m = this.mounted
    if (!m || m.view.audience !== 'gm' || this.layerView?.audience !== 'gm' || this.disposed ||
      m.pack !== pack || this.contextRestoration || this.scopeBlocked || m.tracker.isDisposed()) return
    const wall = pack.getWallMaterials(THREE, style)
    const floor = pack.getSurfaceMaterial(THREE, category)
    if (!this.asyncViewport() || this.paused || this.preparingViewport || this.preparingSettings || this.clayInspection) return
    const owner = new ResourceTracker()
    try {
      const samples = roomProgramSamples(owner, pack, wall, style, floor, category, !!m.view.buildings.length)
      m.lampShadows?.attach(samples)
      const signal = this.contextLife.signal
      const queue = earlyProgramQueue(this.renderer, signal)
      owner.onDispose(queue.dispose)
      const { environment, enclosures } = m.view
      const medium = this.visualPass && this.requested.worldMedium === 'full' && requiresMediumPass(environment, enclosures) ? environment : undefined
      const tracker = m.tracker
      const live = () => !signal.aborted && !owner.isDisposed() && this.mounted === m && tracker === m.tracker &&
        !this.scopeBlocked && !this.paused && this.layerView?.audience === 'gm'
      this.queueEditorPrograms(samples, !!m.localLights, medium, enclosures,
        { scene: this.scene, pass: this.visualPass }, materials => {
          queue.prime(materials)
          queueRoomMaps(this.renderer, materials, owner, queue.enqueueUpload, live)
        })
      m.roomPrograms?.disposeAll()
      m.roomPrograms = owner
      owner.onDispose(m.tracker.onDispose(() => owner.disposeAll()))
    } catch {
      // The ordinary architecture pass retries an unavailable program.
      owner.disposeAll()
    }
  }

  /** Stage maps on the next architecture's tracker. A placement takes
   * ownership of the prepared resources, cancellation releases them. */
  prepareBuildingMaterials(houses: readonly BuildingStamp[]) {
    const mounted = this.mounted
    if (!houses.length || !mounted || !this.interactive || mounted.view.audience !== 'gm') return
    const resolve = makePackResolver(mounted.pack, mounted.packs)
    mounted.buildingPreview?.disposeAll()
    const owner = mounted.buildingPreview = new ResourceTracker()
    const live = () => !this.disposed && this.mounted === mounted && mounted.buildingPreview === owner
    const seen = new Set<string>()
    const pending = new Set<THREE.Texture>()
    let prepare: ReturnType<typeof prepareDetailPrograms> | undefined
    const warm = (prototype: THREE.Group) => {
      const model = owner.trackObject(clonePackAssetScene(prototype, owner))
      mounted.lampShadows?.attach(model)
      model.traverse(node => {
        if (!(node instanceof THREE.Mesh)) return
        for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
          for (const value of Object.values(material)) if (value instanceof THREE.Texture) pending.add(value)
        }
      })
      prepare ??= this.detailPrograms()
      void prepare(model).catch(() => {})
    }
    const collect = (triple?: MaterialTriple<THREE.Texture>) => {
      if (!triple) return
      for (const texture of [triple.map, triple.normalMap, triple.bumpMap, triple.roughnessMap]) {
        if (texture) pending.add(texture)
      }
    }
    const collectNext = () => {
      while (i < houses.length) {
        const { room, roof, frontage } = houses[i++]
        const pack = resolve(room.packId)
        const style = room.wallStyle
        const variant = (((frontage?.facadeSeed ?? 0) % 4) + 4) % 4
        const key = [pack.id, style, room.floorMaterial, roof.material, frontage?.roofTone, variant].join('/')
        if (seen.has(key)) continue
        seen.add(key)
        if (frontage && style && pack.getTownMaterials) {
          const town = pack.getTownMaterials(THREE, style, frontage.roofTone, {
            roofMaterial: roof.material, weatheringLevel: mounted.weatheringLevel, variant,
          })
          collect(town.roof)
          collect(town.wall)
          collect(town.upperWall)
          collect(town.groundDado)
        } else if (roof.style !== 'none') collect(pack.getRoofMaterial(THREE, roof.material))
        if (style) {
          const wall = pack.getWallMaterials(THREE, style)
          collect(wall.exterior)
          collect(wall.interior)
          collect(wall.cap)
        }
        if (room.floorMaterial) collect(pack.getSurfaceMaterial(THREE, room.floorMaterial))
        break
      }
    }
    const until = performance.now() + 1800
    let frame = 0, i = 0, loading = true
    const next = () => {
      if (!live()) return
      const deadline = performance.now() + 4
      if (!i) void preloadBuildingDetails(houses, resolve, warm, live).catch(() => {}).finally(() => { loading = false })
      // A preview can include a finish that will never be used. Defer any
      // failure to the normal build where the editor can report it.
      try { collectNext() } catch { /* skip this finish */ }
      // Upload ready maps across frames. A failed or slow request must not
      // leave a permanent frame callback or hold up the placement command.
      for (const texture of pending) {
        if (performance.now() >= deadline) break
        if (!texture.image || !texture.version) continue
        pending.delete(texture)
        try { this.renderer.initTexture(texture) } catch { /* retry on first draw */ }
      }
      if (i < houses.length || ((pending.size || loading) && performance.now() < until)) frame = this.browser.requestAnimationFrame(next)
    }
    frame = this.browser.requestAnimationFrame(next)
    return () => {
      this.browser.cancelAnimationFrame(frame)
      if (mounted.buildingPreview === owner) {
        mounted.buildingPreview = undefined
        owner.disposeAll()
      }
    }
  }

  setTerrainPreview(preview: TerrainPreview3D | null): void {
    const view = this.layerView
    if (!preview || this.disposed || view?.audience !== 'gm' || !this.mounted || !samePlacementScope(view, this.mounted.view)) {
      if (this.mounted) this.mounted.sculptGrid = undefined
      this.terrainPreview?.clear()
      return
    }
    if (!this.terrainPreview) {
      this.terrainPreview = createTerrainPreview()
      this.scene.add(this.terrainPreview.root)
    }
    const m = this.mounted
    if (this.interactive && !hasSpatialGround(view) && !m.surfaces.terrain.sampled && !m.sculptGrid && !this.refinement && !view.privacyMasks.length &&
      (view.rooms.length || view.terrainAreas.length > 1)) {
      m.sculptGrid = prepareSculptGrid(view, this.terrainMeshes, makePackResolver(m.pack, m.packs))
    }
    this.terrainPreview.update(view, this.mounted.surfaces.terrain.group, preview)
  }

  private readonly clearPlacementPreview = (): void => {
    this.placementPreview?.update(null)
  }

  private readonly beginOrbit = () => { this.orbiting = true }
  private readonly endOrbit = () => { this.orbiting = false }
  private readonly orbitMotion = () => {
    if (this.orbiting) this.setEditingMotion(true)
    if (this.opening && (this.orbiting || this.opening.moved)) {
      this.opening.moved = true
      this.refreshOverview()
    }
  }

  private readonly onContextLost = (event: Event) => {
    event.preventDefault()
    if (this.disposed || this.contextRestoration) return
    let finish!: () => void
    const ready = new Promise<void>(resolve => { finish = resolve })
    this.contextRestoration = { ready, finish }
    this.trimFloors()
    this.releaseStack(this.mounted)
    this.orbitDrag.stop()
    this.cancelArrivals()
    this.contextLife.abort()
    const job = this.pendingProjection
    if (job && this.mounted) {
      cancelBuild(job.steps)
      job.portals = undefined
      job.steps = this.prepareProjection(this.mounted, job)
    }
    // Release bindings while deletion is still safe. A fresh renderer on the
    // restored canvas keeps the scene, CPU assets and viewport controls live.
    this.refraction.release()
    this.reflection.release()
    this.releasePlanFrame()
    this.pipeline.dispose()
    this.programTarget?.dispose()
    this.programTarget = undefined
    for (const sun of [this.sun, this.clayInspection?.sun]) {
      sun?.shadow.map?.dispose()
      if (sun) sun.shadow.map = null
    }
    this.releaseRetiredResources()
    this.cleanUp(true)
    this.releasePreviousSurfaces()
    this.retiredStructure?.disposeAll()
    this.retiredStructure = undefined
    const instances = new Set<THREE.InstancedMesh>()
    for (const tracker of [this.tracker, ...this.rockResourceTrackers()]) tracker.collectInstances(instances)
    this.scene.traverse(node => { if (node instanceof THREE.InstancedMesh) instances.add(node) })
    // Keep matrices, colours and morph textures intact for the next upload.
    for (const mesh of instances) mesh.dispatchEvent({ type: 'dispose' })
    resetRockTextureUploads(this.renderer)
    this.renderer.dispose()
  }

  private readonly onContextRestored = () => {
    if (this.disposed || !this.contextRestoration) return
    this.renderer = this.createRenderer(this.renderer.domElement)
    this.bufferWidth = this.bufferHeight = 0
    this.contextLife = new AbortController()
    this.contextRestoration.finish()
    this.contextRestoration = undefined
    this.rockUploadsPending = true
    this.viewportRevision++
    this.interaction.finish()
    if (this.mounted) {
      this.mounted.detailPrograms = undefined
      this.mounted.presentation = undefined
      this.configurePaint(this.mounted, this.layerView?.environment ?? this.mounted.view.environment)
    }
    this.applyQualityBudget()
    if (this.opening) this.resize()
    if (this.paused && !this.preparingViewport && this.mounted && !this.staticExport) this.renderFrame()
  }

  /** Studio forwards direct manipulation from either pane, including split view. */
  setEditingMotion(moving: boolean) {
    if (!this.interactive || this.disposed) return
    if (moving) this.interaction.motion(this.interactionTime)
    else this.interaction.finish()
  }

  private effectFrame(purpose: EffectFrame['purpose']): EffectFrame {
    const view = this.mounted!.view
    const fast = this.interactive && purpose === 'viewport' && this.interaction.fast(this.interactionTime)
    const covered = (v: WorldViewV2) => !!(v.privacyMasks.length || v.privacyVolumes?.length)
    const masked = covered(view) || this.siblingViews.some(s => covered(s.view)) || !!this.mounted?.siblingViews.some(covered)
    const debug = !!this.scene.overrideMaterial || purpose === 'viewport' && this.fluidPreview.channel !== 'surface'
    return { purpose, features: this.getEffectiveRenderFeatures(), generation: this.viewportRevision, quality: this.quality, elapsed: this.elapsed, fast,
      detailScale: purpose === 'viewport' ? this.governor.detail : 1,
      widthPx: this.viewportWidth, heightPx: this.viewportHeight,
      ...effectPermissions(view.audience, masked, !!this.multiFloorGroup, fast, debug) }
  }

  private updateEcologyFrame(mounted: MountedView, effect: EffectFrame) {
    const { view, world, surfaces: { terrain, tracker } } = mounted
    const speed = this.wind.length()
    const gust = view.floor.nature?.enabled === false ? undefined : view.floor.nature?.grass.gust
    const frame: EdgeEcologyFrameV3 = {
      elapsedSeconds: effect.elapsed,
      windDirX: speed ? this.wind.x / speed : 0,
      windDirZ: speed ? this.wind.y / speed : 0,
      windStrength: Math.min(1, speed * (.6 + .4 * (gust ?? .35))),
      detailScale: effect.detailScale ?? 1, quality: effect.quality, fast: effect.fast, purpose: effect.purpose,
    }
    let maxSwayMm = world?.updateEdgeEcology(frame) ?? 0
    const ecology = terrain.edgeEcology
    if (mounted.group.visible && terrain.group.visible && ecology?.group?.visible && ecology.hasWindMotion) {
      setEdgeEcologyFrame(tracker, frame)
      maxSwayMm = Math.max(maxSwayMm, ecology.maxSwayMm)
    }
    const stacked = this.multiFloorGroup
    if (stacked?.group.visible && this.stackedEcology && mounted === this.mounted) {
      setEdgeEcologyFrame(stacked.tracker, { ...frame, quality: 'balanced' })
    }
    if (maxSwayMm) return { ...frame, maxSwayMm }
  }

  nudgePropTransform(propId: string, delta: { rotationDeg?: number; elevationMm?: number }): void {
    const mounted = this.mounted
    const prop = mounted?.props.get(propId)
    if (!mounted || !prop) return
    this.viewportRevision++
    if (delta.rotationDeg !== undefined && Number.isFinite(delta.rotationDeg)) prop.rotation.y -= THREE.MathUtils.degToRad(delta.rotationDeg)
    if (delta.elevationMm !== undefined && Number.isFinite(delta.elevationMm)) prop.position.y += delta.elevationMm / 1000
    const bridgePose = mounted.surfaces.terrain.bridgeRailPoses.get(propId)
    if (bridgePose && delta.rotationDeg === undefined && delta.elevationMm === undefined) {
      const authored = mounted.view.props.find(candidate => candidate.id === propId)?.positionMm
      // The host resets a cancelled drag to the authored plan position.
      if (authored && prop.position.x === authored.x / 1000 && prop.position.z === authored.y / 1000) {
        prop.position.x = bridgePose.position.x
        prop.position.z = bridgePose.position.z
      }
    }
    mounted.batches.move(prop)
    this.clayInspection?.moveProp(mounted.group, prop)
    if (delta.rotationDeg !== undefined || delta.elevationMm !== undefined) mounted.overview?.invalidate()
    mounted.bounds.expandByObject(prop)
    this.fitSunShadow()
    this.rankLights(mounted)
    this.updateLights()
    this.updateSelectionRing()
  }

  private asyncViewport() {
    return this.interactive && !this.staticExport && typeof this.renderer.compileAsync === 'function'
  }

  private geometryPending() {
    return !!(this.pendingProjection || this.refinement || this.pendingFloors || this.mounted?.pendingProps.size)
  }

  private flushCaptureGeometry() {
    if (this.opening || this.scopeBlocked || this.contextRestoration || this.asyncViewport() &&
      (this.geometryPending() || this.viewportPreparation || this.settingsPreparation)) {
      throw new Error('The 3D viewport is still preparing')
    }
    // Synchronous exports and software renderers do not own an animation loop.
    if (this.pendingProjection) this.advanceProjection(true)
    while (this.mounted?.pendingProps.size) this.addPendingProps(this.mounted)
    this.refineTerrain(true)
    this.advanceFloors(true)
  }

  private rockResourceTrackers(): ResourceTracker[] {
    const trackers = this.mounted ? mountedRockTrackers(this.mounted) : []
    if (this.multiFloorGroup) trackers.push(this.multiFloorGroup.tracker)
    return trackers
  }

  private uploadReadyRockTextures(): boolean {
    const trackers = this.rockResourceTrackers()
    if (trackers.some(hasPendingRockResources)) return false
    for (const tracker of trackers) {
      for (const texture of collectRockCustomTextures(tracker)) uploadRockCustomTexture(this.renderer, texture)
    }
    this.rockUploadsPending = false
    return true
  }

  /** Finish the viewport's current projection while Studio has animation paused. */
  async awaitReadyForCapture(): Promise<void> {
    while (!this.disposed) {
      if (this.scopeBlocked) throw new Error('The 3D viewport is still preparing')
      if (this.contextRestoration) {
        await this.contextRestoration.ready
        continue
      }
      if (this.viewportPreparation || this.settingsPreparation) {
        await Promise.all([this.viewportPreparation, this.settingsPreparation].map(job => job?.catch(error => {
          if (!(error instanceof DOMException && error.name === 'AbortError')) throw error
        })))
        continue
      }
      if (this.asyncViewport() && this.geometryPending()) {
        // A paused capture has no RAF driver. Use the same bounded slices
        // here and check identity again after each browser turn.
        if (this.paused) {
          if (this.pendingProjection) this.advanceProjection()
          else if (this.mounted?.pendingProps.size) this.addPendingProps(this.mounted)
          else if (this.refinement) this.refineTerrain()
          else this.advanceFloors()
        }
        await yieldToBrowser()
        continue
      }
      this.flushCaptureGeometry()
      const m = this.mounted
      if (m && !this.capturing) {
        this.syncPresentation(m)
        const terrain = [m.surfaces.terrain, ...m.world?.terrains ?? []].find(t => t.pendingDetails)
        if (m.mediumSteps || terrain) {
          this.advancePresentation(m, true)
          await yieldToBrowser()
          continue
        }
      }
      const trackers = this.rockResourceTrackers()
      if (trackers.some(hasPendingRockResources)) {
        await Promise.all(trackers.map(awaitRockPbrReady))
        continue
      }
      this.uploadReadyRockTextures()
      return
    }
    throw new Error('The Three.js engine has been disposed')
  }

  capturePng(size?: { widthPx: number; heightPx: number }, options?: { transparentBackground?: boolean }): string {
    if (this.disposed) throw new Error('The Three.js engine has been disposed')
    this.flushCaptureGeometry()
    if (this.contextRestoration || this.viewportWarming || (this.rockUploadsPending && !this.uploadReadyRockTextures())) {
      throw new Error('The 3D viewport is still preparing')
    }
    if (size && (![size.widthPx, size.heightPx].every(Number.isSafeInteger)
      || Math.min(size.widthPx, size.heightPx) <= 0
      || Math.max(size.widthPx, size.heightPx) > this.renderer.capabilities.maxTextureSize)) {
      throw new Error('Invalid Three.js capture dimensions')
    }
    const preview = this.placementPreview?.root
    const sculpt = this.terrainPreview?.root
    const sculptVisible = sculpt?.visible ?? false
    if (sculpt) sculpt.visible = false
    const visible = preview?.visible ?? false
    if (preview) preview.visible = false
    const showRing = this.ring.visible, showWaterOutline = this.waterOutline.visible
    const showWarnings = this.supportWarnings.visible
    this.syncEditorGuides(false)
    this.ring.visible = this.waterOutline.visible = false
    const terrain = this.mounted?.surfaces.terrain
    const transparent = options?.transparentBackground && this.projectionMode === 'ortho-topdown' && this.mounted
      && !!planSliceForView(this.planViewSlice, this.mounted.view)
    const background = this.scene.background
    const clearAlpha = transparent ? this.renderer.getClearAlpha() : undefined
    try {
      if (transparent) {
        this.scene.background = null
        this.renderer.setClearAlpha(0)
      }
      terrain?.setFluidDebug('surface')
      terrain?.setFluidDecorations(true)
      this.renderFrame(false, 0, undefined, size, transparent)
      return this.renderer.domElement.toDataURL('image/png')
    } finally {
      if (clearAlpha !== undefined) {
        this.scene.background = background
        this.renderer.setClearAlpha(clearAlpha)
      }
      terrain?.setFluidDebug(this.fluidPreview.channel)
      terrain?.setFluidDecorations(!this.fluidPreview.hideDecorations)
      this.ring.visible = showRing
      this.syncEditorGuides()
      this.waterOutline.visible = showWaterOutline
      this.supportWarnings.visible = showWarnings
      if (preview) preview.visible = visible
      if (sculpt) sculpt.visible = sculptVisible
    }
  }

  async previewProp(id: string, cancelled: () => boolean): Promise<string | null> {
    const node = this.mounted?.props.get(id)
    const stale = () => this.disposed || this.scopeBlocked || !!this.pendingProjection || this.layerView?.audience !== 'gm'
      || this.mounted?.props.get(id) !== node || cancelled()
    if (!node || stale()) return null
    return previewPropTopDown(this.renderer, node, stale)
  }

  /** Project editor-only controls without attaching helpers to the export scene. */
  getViewportCamera(): THREE.PerspectiveCamera { return this.camera }
  getViewportCanvas(): HTMLCanvasElement { return this.renderer.domElement }
  getViewportRevision(): number { return this.viewportRevision }
  isBuildingPending(): boolean { return !!this.refinement?.pendingArchitecture }
  getBuildingGuides(draft: Pick<WorldViewV2, 'rooms' | 'walls' | 'buildings'>, ids: string[]) {
    const m = this.mounted
    if (this.disposed || this.scopeBlocked || !m || m.view.audience !== 'gm') return
    const visible = new Set(m.view.rooms.map(room => room.id))
    const selected = new Set(ids.filter(id => visible.has(id)))
    const related = new Set(selected)
    for (const wall of draft.walls) {
      if (wall.roomIds.some(id => selected.has(id))) for (const id of wall.roomIds) related.add(id)
    }
    return buildingGuides({
      rooms: draft.rooms.filter(room => related.has(room.id)),
      buildings: draft.buildings.filter(building => building.roomIds.some(id => related.has(id))),
      walls: draft.walls.filter(wall => wall.roomIds.some(id => related.has(id))),
      audience: 'gm',
    }, selected, makePackResolver(m.pack, m.packs))
  }

  getBuildingAnchors(roomId: string) {
    if (this.disposed || this.scopeBlocked || !this.mounted || this.mounted.view.audience !== 'gm') return
    return visibleBuildingAnchors(this.mounted.group, this.camera, roomId)
  }

  observeViewport(listener: () => void): () => void {
    this.controls.addEventListener('change', listener)
    this.viewportListeners.add(listener)
    return () => {
      this.controls.removeEventListener('change', listener)
      this.viewportListeners.delete(listener)
    }
  }

  getViewportRoot(): THREE.Object3D | null {
    return this.disposed || this.scopeBlocked ? null : (this.mounted?.group ?? null)
  }

  getPlanCaptureRoots(): readonly THREE.Object3D[] {
    const mounted = this.mounted
    if (!mounted || this.disposed || this.scopeBlocked) return []
    const slice = this.projectionMode === 'ortho-topdown' && planSliceForView(this.planViewSlice, mounted.view)
    if (!slice) return [mounted.group]
    const visible = new Set(slice.layers.filter(isSolidPlanLayer).map(layer => layer.floorId))
    return [mounted, ...mounted.world?.residentFloors ?? []].filter(floor => visible.has(floor.view.floor.id)).map(floor => floor.group)
  }

  getExportSceneRoot(): THREE.Object3D | null {
    if (this.scopeBlocked || this.contextRestoration || this.asyncViewport() &&
      (this.geometryPending() || this.viewportPreparation || this.settingsPreparation)) return null
    if (this.pendingProjection) this.advanceProjection(true)
    while (!this.disposed && this.mounted?.pendingProps.size) this.addPendingProps(this.mounted)
    if (this.refinement?.pendingArchitecture) this.refineTerrain(true)
    if (!this.disposed && this.mounted) {
      this.mounted.surfaces.architecture.updateDetails?.(this.camera, this.effectFrame('export'))
      for (const arch of this.mounted.world?.architectures ?? []) arch.updateDetails?.(this.camera, this.effectFrame('export'))
      if (this.mounted.spatial?.staticExport && this.mounted.world) {
        // The isolated export runtime owns both groups. Interactive picking
        // never inherits the non-active floor hierarchy.
        this.mounted.group.add(this.mounted.world.group)
      }
    }
    return this.getViewportRoot()
  }

  getNaturalGrassPressure(xM: number, zM: number): number {
    return this.mounted?.surfaces.terrain.grass?.pressureAt(xM, zM, this.elapsed) ?? 0
  }

  getRenderMetrics(): RenderMetrics3D {
    const { render, memory } = this.renderer.info
    const pass = !this.mounted || this.scene.overrideMaterial || this.clayInspection ? undefined
      : this.planVisualPass ?? this.visualPass
    const world = this.mounted?.world
    const fluidSurfaces = (this.mounted?.surfaces.terrain.fluidSurfaces.length ?? 0)
      + (world?.terrains.reduce((count, terrain) => count + terrain.fluidSurfaces.length, 0) ?? 0)
    // The refraction prepass owns the only depth update when enabled.
    // Mirrors never refresh shadows. A legacy colour pass includes transparency.
    const shadow = this.frameShadow
    const { reflection, refraction } = this
    const opaque = { calls: pass?.opaqueCalls ?? render.calls, triangles: pass?.opaqueTriangles ?? render.triangles }
    const transparent = { calls: pass?.transparentCalls ?? 0, triangles: pass?.transparentTriangles ?? 0 }
    const depth = (count: typeof opaque, subtract: boolean) => ({
      calls: count.calls - (subtract ? shadow.calls : 0), triangles: count.triangles - (subtract ? shadow.triangles : 0),
    })
    return {
      // Shadow, refraction and shader warm-up draws do not present a new frame.
      frame: this.disposed ? 0 : this.interactive ? this.viewportFrame : render.frame,
      ...(this.interactive && {
        azimuth: Math.atan2(this.camera.position.x - this.controls.target.x, this.camera.position.z - this.controls.target.z),
        orbitPitch: Math.atan2(this.camera.position.y - this.controls.target.y,
          Math.hypot(this.camera.position.x - this.controls.target.x, this.camera.position.z - this.controls.target.z)),
        orbitTargetX: this.controls.target.x, orbitTargetZ: this.controls.target.z,
      }),
      ...(!this.disposed && this.mounted && { effects: {
        ...this.effectMetrics, composition: this.mounted.spatial?.composition ?? (this.multiFloorGroup ? 'xray' as const : 'single' as const),
        passes: {
          shadow: { ...shadow }, reflection: depth(reflection, false), refraction: depth(refraction, !!refraction.calls),
          scene: depth(opaque, !refraction.calls), transparent,
          composite: { calls: render.calls + (pass?.sceneCalls ?? 0) - opaque.calls - transparent.calls,
            triangles: render.triangles + (pass?.sceneTriangles ?? 0) - opaque.triangles - transparent.triangles },
        },
        performance: { ...this.governor.metrics(), setupMs: this.setupMs, medium: !!pass?.mediumActive, bubbles: pass?.bubbleCount ?? 0,
          installations: this.installations, floorActivations: this.activations, viewpointChanges: this.viewpointChanges,
          startup: this.startup && { ...this.startup },
          sunShadowReuses: this.sunShadowCadence.reuses,
          sunShadowSize: (this.clayInspection?.sun ?? this.sun).shadow.map?.width ?? 0, mirrorBytes: this.reflection.targetBytes,
          bufferWidth: this.renderer.domElement.width, bufferHeight: this.renderer.domElement.height },
      } }),
      ...(this.multiFloorGroup && { stackedFloors: this.siblingViews.length }),
      ...(world && { worldFloors: world.terrains.length + 1 }),
      ...(this.mounted?.unbatchedProps && { unbatchedProps: this.mounted.unbatchedProps.size }),
      ...((this.detailsPending || this.refinement || this.pendingProjection || this.pendingFloors || this.cleanup.length || this.preparingSettings || this.mounted?.pendingProps.size ||
        (this.interactive && this.mounted?.surfaces.terrain.grass?.refining)) && { refining: true }),
      propCount: (this.mounted?.props.size ?? 0) + (world?.propCount ?? 0),
      drawCalls: this.disposed ? 0 : render.calls + this.refraction.calls + this.reflection.calls + (pass?.sceneCalls ?? 0),
      triangles: this.disposed ? 0 : render.triangles + this.refraction.triangles + this.reflection.triangles + (pass?.sceneTriangles ?? 0),
      geometries: this.disposed ? 0 : memory.geometries,
      textures: this.disposed ? 0 : memory.textures,
      rockPbrGpuBytes: this.disposed ? 0 : rockPbrGpuBytesForTrackers(this.rockResourceTrackers()),
      quality: this.quality,
      ...(fluidSurfaces > 0 && { fluid: { surfaces: fluidSurfaces, elapsed: this.fluidElapsed * (this.visuals.motion.water / 100) } }),
      ...(pass && this.effectMetrics.features?.postFx.volumetrics && (this.visuals.air.mist > 0 || this.environmentAtlas.field?.fog) && { volumetricFog: true }),
      ...(this.mounted?.surfaces.terrain.grass && { grass: this.mounted.surfaces.terrain.grass.stats() }),
    }
  }

  getStats() {
    const { triangles, drawCalls } = this.getRenderMetrics()
    const tracked = this.tracker.getStats()
    const current = this.mounted?.surfaces, spare = this.previousSurfaces
    for (const stats of [this.mounted?.tracker.getStats(), current?.tracker.getStats(), current?.structureTracker.getStats(),
      current && roomAdditions.get(current.architecture)?.extra.structureTracker.getStats(),
      this.multiFloorGroup?.tracker.getStats() ?? this.mounted?.world?.stats(),
      spare?.kind === 'room' && spare.surfaces.structureTracker.getStats(),
      spare && (spare.kind === 'sculpt' || !spare.terrainShared) && spare.surfaces.tracker.getStats()]) {
      if (!stats) continue
      tracked.geometries += stats.geometries
      tracked.materials += stats.materials
      tracked.textures += stats.textures
    }
    const propTiers = { A: 0, B: 0, C: 0 }
    for (const prop of this.mounted?.props.values() ?? []) propTiers[prop.userData.entity.tier]++
    return {
      triangles,
      calls: drawCalls,
      tracked,
      propTiers,
      activeLights: this.activeLights,
    }
  }

  resize(): void {
    if (this.disposed) return
    const { clientWidth, clientHeight } = this.container
    if (this.paused && (!clientWidth || !clientHeight)) return
    const width = Math.max(1, clientWidth), height = Math.max(1, clientHeight)
    if (width !== this.viewportWidth || height !== this.viewportHeight) {
      this.viewportWidth = width
      this.viewportHeight = height
      this.clearPlacementPreview()
      this.camera.aspect = clientWidth && clientHeight ? width / height : 1
      this.camera.updateProjectionMatrix()
    }
    // ResizeObserver runs after animation callbacks. Resizing the WebGL
    // buffer there would present a cleared canvas for a whole frame.
    if (!this.interactive || !this.viewportFrame) this.sizeDrawingBuffer(false)
    this.refreshOverview()
  }

  private sizeDrawingBuffer(allowCrop: boolean, capture = false) {
    const { viewportWidth: width, viewportHeight: height, renderer } = this
    const base = this.interaction.ratio(this.quality, this.browser.devicePixelRatio, this.fast, this.requested.detail.resolutionCap)
    const ratio = capture ? base : this.governor.ratio(base, width, height)
    if (height === this.bufferHeight && ratio === renderer.getPixelRatio()) {
      if (width === this.bufferWidth) return
      // Docking a panel removes the sides of a perspective view. Retain
      // a ready backdrop at the same pixel density, bounded to one pane
      // and never across a split, a quality change or an explicit capture.
      if (allowCrop && !this.preparingViewport && !this.detailsPending && !this.siblingViews.length &&
        width < this.bufferWidth && this.bufferWidth <= width * 1.6 &&
        this.visualPass?.cache.ready && this.controls.enabled && this.mounted?.view.audience === 'gm') return
    }
    this.bufferWidth = width
    this.bufferHeight = height
    this.viewportRevision++
    if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio)
    renderer.setSize(width, height, !this.interactive)
  }

  dispose(): void {
    if (this.disposed) return
    this.closeOverview()
    this.scheduledSlice = undefined
    this.clearPortals()
    this.disposed = true
    this.planVisualPass?.dispose()
    this.planVisualPass = undefined
    this.planResources.dispose()
    this.preparingViewport?.abort()
    this.preparingSettings?.abort()
    this.contextLife.abort()
    this.contextRestoration?.finish()
    this.cancelProjection()
    this.cancelRefinement()
    this.browser.cancelAnimationFrame(this.frameId)
    this.observer?.disconnect()
    const canvas = this.renderer.domElement
    this.orbitDrag.dispose()
    canvas.removeEventListener('pointerdown', this.configurePanButton, true)
    canvas.removeEventListener('pointerdown', this.onPointerDown)
    canvas.removeEventListener('pointermove', this.onPointerMove)
    canvas.removeEventListener('pointerup', this.onPointerUp)
    canvas.removeEventListener('pointercancel', this.onPointerCancel)
    for (const unregister of this.layers.keys()) unregister()
    this.layerView = null
    this.controls.removeEventListener('change', this.clearPlacementPreview)
    this.controls.removeEventListener('start', this.beginOrbit)
    this.controls.removeEventListener('change', this.orbitMotion)
    this.controls.removeEventListener('end', this.endOrbit)
    canvas.removeEventListener('webglcontextlost', this.onContextLost)
    canvas.removeEventListener('webglcontextrestored', this.onContextRestored)
    this.viewportListeners.clear()
    this.mapLabels?.clear()
    this.mapLabels = undefined
    this.controls.dispose()
    if (this.pendingFloors) cancelBuild(this.pendingFloors)
    this.pendingFloors = undefined
    this.multiFloorGroup?.dispose()
    this.multiFloorGroup = undefined
    this.siblingViews = []
    this.resizeLightPool(0)
    this.mounted?.world?.dispose()
    this.mounted?.batches.dispose()
    this.canopy.dispose()
    this.airEffects.dispose()
    this.mounted?.buildingPreview?.disposeAll()
    this.trimFloors()
    this.releaseStack(this.mounted)
    this.releasePreviousSurfaces()
    this.mounted?.overview?.dispose()
    this.releaseRetiredResources()
    this.cleanUp(true)
    this.retiredStructure?.disposeAll()
    if (this.mounted) disposeArchitecture(this.mounted.surfaces)
    this.scene.clear()
    this.placementPreview = undefined
    this.terrainPreview?.dispose()
    this.terrainPreview = undefined
    this.mounted?.surfaces.tracker.disposeAll()
    this.mounted?.tracker.disposeAll()
    this.mounted = undefined
    this.targetAtmosphere = undefined
    this.selectedId = null
    this.activeLights = 0
    this.tracker.disposeAll()
    this.refraction.release()
    this.reflection.release()
    this.clayInspection?.dispose()
    this.clayInspection = undefined
    this.pipeline.dispose()
    this.programTarget?.dispose()
    this.programTarget = undefined
    this.motes?.dispose()
    this.motes = undefined
    this.terrainMeshes.fluid.clear()
    this.terrainMeshes.ground = this.terrainMeshes.roads = undefined
    this.terrainMeshes.rain = undefined
    this.environmentAtlas.dispose()
    this.sun.shadow.dispose()
    if (!this.contextRestoration) {
      this.renderer.dispose()
      this.renderer.forceContextLoss()
    }
    canvas.remove()
  }

  private displayBounds(mounted: MountedView): THREE.Box3 {
    return this.multiFloorGroup ? mounted.bounds.clone().union(this.multiFloorGroup.bounds) : mounted.bounds
  }

  private updateCameraRange(mounted: MountedView, distance = 0): void {
    const span = this.displayBounds(mounted).getSize(new THREE.Vector3()).length()
    this.controls.maxDistance = Math.max(35, span * 4, distance)
    const landscape = mounted.view.environment.landscape
    const horizon = landscape ? (landscape.extentMm ?? 650_000) / 1000 : 0
    this.camera.far = Math.max(300, span * 8, distance * 2, horizon ? Math.SQRT2 * horizon + span + this.controls.maxDistance : 0)
    this.camera.updateProjectionMatrix()
  }

  private fitSunShadow(): void {
    const mounted = this.mounted
    if (!mounted) return
    const bounds = this.planShadowBounds ?? this.displayBounds(mounted)
    const center = this.planShadowBounds || this.multiFloorGroup ? bounds.getCenter(new THREE.Vector3()) : mounted.center
    fitDirectionalShadow(this.sun, bounds, center, this.sunDirection)
    this.sunShadowFocus.configure(this.sun.shadow.camera)
    this.sunShadowReceivers.makeEmpty()
    if (mounted.propShadowBounds && !this.planShadowBounds && !this.multiFloorGroup && !mounted.surfaces.terrain.grass) {
      this.sunShadowReceivers.copy(bounds).union(mounted.propShadowBounds).expandByScalar(1)
      const apron = mounted.surfaces.terrain.group.children.find(child => child.name === 'distant-landscape')
      if (apron && !mounted.view.environment.landscape) this.sunShadowReceivers.expandByObject(apron)
    }
  }

  private updateSunShadowFocus(batch: boolean, mounted: MountedView): void {
    const { width, height } = mounted.view.boundsMm
    const focus = batch && Math.max(width, height) >= largeShadowMapSpanMm && this.renderer.shadowMap.enabled
      && this.renderer.shadowMap.autoUpdate !== false && this.sun.shadow.autoUpdate
      && !this.scene.overrideMaterial && this.renderer.sortObjects !== false
    const bounded = focus && !mounted.surfaces.terrain.grass && !this.sunShadowReceivers.isEmpty() && this.layersPreserveStaticMeshes()
      && !this.scene.children.some(child => child !== mounted.group && child !== mounted.batches.group
        && child !== mounted.surfaces.wallBatches.group && child !== mounted.overview?.group && hasShadowReceiver(child))
    const bounds = bounded ? this.sunShadowReceivers : undefined
    const fogFar = requiresMediumPass(mounted.view.environment, mounted.view.enclosures) ? undefined
      : this.scene.fog === this.fog && this.layersPreserveStaticMeshes() ? this.fog.far : undefined
    const shadow = this.sun.shadow
    if (this.sunShadowFocus.update(this.renderCamera, shadow.camera, focus, bounds, fogFar)) shadow.needsUpdate = true
    const { left, right, top, bottom, near, far } = shadow.camera
    const texel = Math.max(right - left, top - bottom) / shadow.mapSize.x
    // A fixed fraction of a kilometre-wide map lifts a trunk off its shadow.
    shadow.bias = focus ? -Math.min(0.0004, (0.014 + texel * 0.28) / (far - near)) : -0.0004
  }

  private configureLightPool(mounted: MountedView): void {
    if (mounted.localLights) {
      mounted.localLights.setCapacity(lightingBudget(this.requested).localLights)
      this.resizeLightPool(0)
      return
    }
    const budget = lightingBudget(this.requested).pointLights
    mounted.lampShadows?.resizePool(budget)
    const count = Math.min(mounted.lights.length, budget)
    if (mounted.lampShadows) mounted.lampShadows.count.value = count
    this.resizeLightPool(this.interactive ? budget : count)
  }

  private resizeLightPool(count: number): void {
    for (const light of this.pointPool.splice(count)) {
      light.removeFromParent()
      light.dispose()
    }
    while (this.pointPool.length < count) {
      const light = new THREE.PointLight()
      this.pointPool.push(light)
      this.scene.add(light)
    }
  }

  private rankLights({ lights: mountedLights, localLights }: MountedView, lights = mountedLights): void {
    if (localLights) return
    this.rankedCameraPosition.copy(this.renderCamera.position)
    if (lights.length <= this.pointPool.length) return
    for (const source of lights) {
      source.parent.localToWorld(this.lightPosition.copy(source.offset))
      const distanceSq = this.lightPosition.distanceToSquared(this.renderCamera.position)
      source.rank = this.mounted && coveredLight(this.mounted.view, this.lightPosition) ? -1
        : source.settings.intensity / (1 + distanceSq / Math.max(4, source.settings.distance ** 2))
    }
    lights.sort((a, b) => b.rank - a.rank)
  }

  private readonly resolvedLights: LocalLightSource[] = []

  private updateLocalLights(mounted: MountedView, local: LocalLights, viewport: boolean, plan?: PlanSliceFrame) {
    const sources = this.resolvedLights
    const time = this.elapsed * (this.visuals.motion.props / 100)
    let count = 0
    // Keep the same vectors as the camera moves. Only the selected slots
    // require a reach calculation and a write to the occlusion texture.
    const next = () => sources[count++] ?? (sources[count - 1] = {
      id: '', position: new THREE.Vector3(), color: new THREE.Color(), distance: 0, intensity: 0, decay: 2,
    })
    for (const lamp of mounted.lights) {
      if (plan && !plan.ownsVisibleLight(lamp.parent)) continue
      const source = next()
      source.id = lamp.id
      lamp.parent.localToWorld(source.position.copy(lamp.offset))
      if (coveredLight(mounted.view, source.position)) {
        count--
        continue
      }
      source.color.copy(lamp.window ? this.windowColor : lamp.settings.color)
      source.distance = lamp.settings.distance
      source.decay = lamp.settings.decay
      // At street scale small flames still cast their full mean light.
      // Fade just the oscillation with distance, keeping close-ups and
      // explicit captures at the authored strength.
      const phase = lamp.phase
      let amplitude = Math.min(1, lamp.flicker)
      if (amplitude && viewport && source.distance > 0) {
        const range = this.renderCamera.position.distanceTo(source.position) / source.distance
        amplitude *= 1 - THREE.MathUtils.smoothstep(range, 12, 24)
      }
      const flicker = amplitude * (.65 * Math.sin(time * 7.4 + phase) + .35 * Math.sin(time * 13.1 + phase * 2.1))
      source.intensity = lamp.settings.intensity * (lamp.window ? this.windowIntensity : this.pointMultiplier) * (1 + flicker)
    }
    for (const floor of [mounted, ...mounted.world?.residentFloors ?? []]) {
      if (plan && !plan.visible(floor.view.floor.id)) continue
      for (const light of floor.surfaces.architecture.exteriorLights ?? []) {
        if (!light.exteriorOnly && this.roofMode !== 'exterior') continue
        const source = next()
        source.id = 'facade/' + light.id
        source.position.copy(light.position)
        if (light.color) source.color.set(light.color)
        else source.color.copy(this.windowColor)
        source.distance = light.radius
        source.decay = 2
        source.intensity = this.windowIntensity * (light.type === 'lantern' ? 2.6 : 1.15)
      }
    }
    sources.length = count
    local.update(this.renderCamera, sources, mounted.lampShadows)
    this.activeLights = local.count
  }

  private updateLights(viewport = this.interactive, plan?: PlanSliceFrame): void {
    const mounted = this.mounted
    this.activeLights = 0
    if (!mounted) return
    if (this.requested.localLights === 'off') return
    mounted.lampShadows?.setPlanWalls(plan?.slice.layers.find(layer => layer.floorId === plan.slice.displayFloorId)?.view)
    if (mounted.localLights) return this.updateLocalLights(mounted, mounted.localLights, viewport, plan)
    const sources = plan ? mounted.lights.filter(light => plan.ownsVisibleLight(light.parent)) : mounted.lights
    if (plan || this.renderCamera.position.distanceToSquared(this.rankedCameraPosition) > 0.01) this.rankLights(mounted, sources)
    if (mounted.lampShadows) mounted.lampShadows.count.value = Math.min(sources.length, this.pointPool.length)
    for (const [index, light] of this.pointPool.entries()) {
      const source = sources[index]
      if (!source) {
        light.intensity = 0
        continue
      }
      source.parent.localToWorld(light.position.copy(source.offset))
      if (coveredLight(mounted.view, light.position)) {
        light.intensity = 0
        continue
      }
      light.color.copy(source.window ? this.windowColor : source.settings.color)
      light.distance = source.settings.distance
      light.decay = source.settings.decay
      const phase = source.phase
      const t = this.elapsed * (this.visuals.motion.props / 100)
      const flicker = Math.min(1, source.flicker) * (0.65 * Math.sin(t * 7.4 + phase) + 0.35 * Math.sin(t * 13.1 + phase * 2.1))
      light.intensity = source.settings.intensity * this.pointMultiplier * (1 + flicker)
      if (source.window) light.intensity *= this.windowIntensity / Math.max(0.001, this.pointMultiplier)
      mounted.lampShadows?.update(index, light)
      if (light.intensity > 0) this.activeLights++
    }
  }

  private isNightEnvironment(environment = this.layerView?.environment ?? this.mounted?.view.environment): boolean {
    return environment?.timeOfDay === 'night' || environment?.mood === 'night'
  }

  private effectiveShadowIntensity(authored: number, environment?: EnvironmentV2): number {
    if (this.projectionMode !== 'ortho-topdown' || this.isNightEnvironment(environment)) return authored
    return Math.min(authored, 0.72)
  }

  private orthoLightingTarget(state: Atmosphere) {
    if (this.projectionMode !== 'ortho-topdown' || this.isNightEnvironment()) {
      return { direction: state.direction, hemiIntensity: state.hemiIntensity, ambientIntensity: state.ambientIntensity }
    }
    let direction = state.direction
    const minY = Math.sin(THREE.MathUtils.degToRad(45))
    if (direction.y < minY) {
      const horiz = Math.hypot(direction.x, direction.z)
      const horizTarget = Math.sqrt(1 - minY * minY)
      const scale = horiz > 1e-4 ? horizTarget / horiz : 0
      direction = new THREE.Vector3(
        horiz > 1e-4 ? direction.x * scale : 0,
        minY,
        horiz > 1e-4 ? direction.z * scale : horizTarget,
      ).normalize()
    }
    const fillOn = state.hemiIntensity > 0 || state.ambientIntensity > 0
    const hemiIntensity = fillOn ? Math.max(state.hemiIntensity, 1.35) : state.hemiIntensity
    const ambientIntensity = fillOn ? Math.max(state.ambientIntensity, 0.22) : state.ambientIntensity
    return { direction, hemiIntensity, ambientIntensity }
  }

  private applyAtmosphere(blend: number): void {
    const state = this.targetAtmosphere
    if (!state) return
    const target = this.orthoLightingTarget(state)
    // Interpolating identical endpoints as two products can toggle the last
    // bit at a cache rounding boundary and rebake an entirely still scene.
    const ease = (from: number, to: number) => blend === 1 ? to : from + (to - from) * blend
    const sky = this.sky.uniformColors
    sky.skyTop.value.lerp(state.skyTop, blend)
    sky.skyHorizon.value.lerp(state.skyHorizon, blend)
    sky.skyBottom.value.lerp(state.skyBottom, blend)
    this.fog.color.lerp(state.fogColor, blend)
    this.fogNear = ease(this.fogNear, state.fogNear)
    this.fogFar = ease(this.fogFar, state.fogFar)
    this.fogClarity = ease(this.fogClarity, state.fogClarity)
    this.sun.color.lerp(state.sunColor, blend)
    this.sun.intensity = ease(this.sun.intensity, state.sunIntensity)
    this.sun.shadow.intensity = ease(this.sun.shadow.intensity, this.effectiveShadowIntensity(this.visuals.light.shadow / 100))
    if (this.sunDirection.distanceToSquared(target.direction) > 0.00000001) {
      this.sunOrientation.setFromUnitVectors(new THREE.Vector3(0, 1, 0), this.sunDirection)
      this.sunTarget.setFromUnitVectors(new THREE.Vector3(0, 1, 0), target.direction)
      this.sunDirection.set(0, 1, 0).applyQuaternion(this.sunOrientation.slerp(this.sunTarget, blend))
      this.fitSunShadow()
    }
    this.hemisphere.color.lerp(state.hemiSky, blend)
    this.hemisphere.groundColor.lerp(state.hemiGround, blend)
    this.hemisphere.intensity = ease(this.hemisphere.intensity, target.hemiIntensity)
    this.ambient.color.lerp(state.ambientColor, blend)
    this.ambient.intensity = ease(this.ambient.intensity, target.ambientIntensity)
    this.renderer.toneMappingExposure = ease(this.renderer.toneMappingExposure, state.exposure)
    this.windowColor.lerp(state.windowColor, blend)
    this.windowIntensity = ease(this.windowIntensity, state.windowIntensity)
    this.mounted?.surfaces.architecture.setWindowLighting(this.windowColor, this.windowIntensity)
    for (const arch of this.mounted?.world?.architectures ?? []) arch.setWindowLighting(this.windowColor, this.windowIntensity)
    this.pointMultiplier = ease(this.pointMultiplier, state.pointMultiplier)
  }

  private updateSelectionRing(): void {
    const selected = this.selectedId === null ? undefined : this.mounted?.props.get(this.selectedId)
    this.ring.visible = Boolean(selected)
    const view = this.mounted?.view
    const water = !selected && this.selectedId !== null && view?.audience === 'gm'
      ? view.terrainAreas.find(area => area.kind === 'water' && area.id === this.selectedId) : undefined
    this.waterOutline.visible = Boolean(water)
    if (water && view) {
      const y = getFluidSurfaceElevationMm(view, water) / 1000
      this.tracker.disposeGeometry(this.waterOutline.geometry)
      this.waterOutline.geometry = this.tracker.trackGeometry(new THREE.BufferGeometry().setFromPoints(
        water.polygonMm.map(p => new THREE.Vector3(p.x / 1000, y, p.y / 1000))))
    }
    if (!selected) return
    const [width, depth] = selected.userData.footprintM
    this.ring.position.copy(selected.position)
    this.ring.position.y += 0.024
    this.ring.rotation.set(-Math.PI / 2, selected.rotation.y, 0, 'YXZ')
    this.ring.scale.set(width / 2 + 0.14, depth / 2 + 0.14, 1)
  }

  /** Called inside the batch and wind scopes, so the capture and each redraw
   * see the same visibility, materials and camera as a normal frame. */
  private stationaryPlan(m: MountedView, frame: EffectFrame, revision: number, movingEcology: boolean): StaticFramePlan | undefined {
    if (this.projectionMode === 'ortho-topdown' || m.world || movingEcology || requiresMediumPass(m.view.environment, m.view.enclosures)) return
    if (!this.interactive || !m.pack.renderRecipe || frame.purpose !== 'viewport' || frame.fast ||
      !frame.allowNeighbourSamples || this.multiFloorGroup || this.pendingFloors || this.refinement ||
      this.detailsPending || this.preparingSettings || this.placementMotion || m.replacedProps.length ||
      m.pendingProps.size || m.unbatchedProps?.size || this.terrainPreview?.root.visible || this.placementPreview?.root.visible || this.supportWarnings.visible ||
      this.roofMode === 'cutaway' || this.canopy.obscuring || m.trees.active || !this.layersPreserveStaticMeshes() ||
      m.surfaces.terrain.grass?.refining || this.fluidPreview.channel !== 'surface' || !this.controls.enabled) return
    if (!m.localLights && this.visuals.motion.props && this.activeLights && m.lights.some(light => light.flicker > 0)) return
    const { scene, camera, renderer, sun, hemisphere, fog } = this
    const { terrain } = m.surfaces
    const key = [this.viewportRevision, this.viewGeneration, revision, m.localLights?.version, this.quality, this.roofMode,
      this.fluidPreview.hideDecorations, m.overview?.group.visible, this.canopy.count,
      ...camera.matrixWorld.elements, ...camera.projectionMatrix.elements,
      this.look, sun.intensity, sun.shadow.intensity, sun.color.getHex(), hemisphere.color.getHex(), hemisphere.intensity,
      hemisphere.groundColor.getHex(), this.ambient.color.getHex(), this.ambient.intensity, renderer.toneMappingExposure,
      this.windowIntensity, this.pointMultiplier,
      ...this.sunDirection.toArray(), fog.near, fog.far, fog.color.getHex(), this.sky.uniformColors.skyTop.value.getHex()]
      // OrbitControls damping can continue to move by sub-millimetre amounts
      // after input ends. Those changes are below a visible pixel at viewport
      // scale and should not keep invalidating the stationary-frame cache.
      .map(value => typeof value === 'number' ? Math.round(value * 1e3) : value).join('/')
    return {
      key, scene, rebakeOnWidthChange: m.view.audience === 'gm',
      fixed: [this.sky.dome, m.group, m.batches.group, m.overview?.group, m.surfaces.wallBatches.group],
      moving: [...terrain.fluidSurfaces, ...(terrain.fluidEffects ?? [])],
      drawMoving: background => {
        if (terrain.hasFluidRefraction && !m.view.privacyMasks.length) terrain.setFluidRefraction(background)
        try { renderer.render(scene, camera) } finally {
          if (terrain.hasFluidRefraction) terrain.setFluidRefraction()
        }
      },
    }
  }

  private renderFrame(batch = true, weatherBlend = 0, prepare?: () => void,
    size?: { widthPx: number; heightPx: number }, transparentBackground = false): void {
    if (this.disposed || this.contextRestoration || this.staticExport || this.scopeBlocked) return
    // Never repopulate a cleared canvas from the previous audience's scene.
    if (this.mounted && !samePlacementScope(this.layerView, this.mounted.view)) return
    if (!prepare && (this.viewportWarming || (this.rockUploadsPending && !this.uploadReadyRockTextures()))) return
    this.fast = batch && this.interactive && this.interaction.fast(this.interactionTime)
    const ortho = this.projectionMode === 'ortho-topdown'
    const renderer = this.renderer
    if (size) {
      this.bufferWidth = size.widthPx
      this.bufferHeight = size.heightPx
      renderer.setDrawingBufferSize(size.widthPx, size.heightPx, 1)
    } else this.sizeDrawingBuffer(!ortho && batch && !prepare && !this.fast && !this.refinement, !batch)
    const mounted = this.mounted
    if (mounted && !prepare) {
      this.syncPresentation(mounted)
      this.advancePresentation(mounted)
    }
    const slice = ortho && mounted ? planSliceForView(this.planViewSlice, mounted.view) : undefined
    const plan = slice && mounted ? this.planResources.frame(slice, mounted, mounted.world?.residentFloors,
      [this.viewGeneration, this.viewportRevision, mounted.world?.revision].join('/')) : undefined
    this.updatePlanShadowBounds(plan?.bounds)
    if (ortho) this.updateOrthoCamera(plan)
    const cropped = !ortho && (this.bufferWidth !== this.viewportWidth || this.bufferHeight !== this.viewportHeight)
    // Only the GPU uses the wider projection. All picking, editor handles
    // and labels use the visible pane, including between animation frames.
    if (cropped) {
      this.camera.aspect = this.bufferWidth / this.bufferHeight
      this.camera.updateProjectionMatrix()
    }
    try {
      const draw = () => this.drawFrame(batch, weatherBlend, prepare, plan, transparentBackground)
      if (plan && mounted) {
        const active = plan.visible(mounted.view.floor.id)
        plan.render(this.scene, renderer, this.fog.color, [this.multiFloorGroup?.group, this.ring, this.waterOutline, this.supportWarnings,
          active ? undefined : this.airEffects.group, active ? undefined : this.motes?.points,
          mounted.group.userData.lightProxyGroup as THREE.Object3D | undefined,
          plan.slice.displayFloorId ? undefined : this.weather[0].object, plan.slice.displayFloorId ? undefined : this.weather[1].object],
          draw, this.roofMode, this.orthoCamera.position)
      } else draw()
    } finally {
      if (cropped) {
        this.camera.aspect = this.viewportWidth / this.viewportHeight
        this.camera.updateProjectionMatrix()
      }
    }
    if (this.mapLabels && this.mounted && !prepare) {
      const { view, surfaces } = this.mounted
      if (ortho || this.clayInspection || this.multiFloorGroup || !this.controls.enabled) this.mapLabels.clear()
      else this.mapLabels.draw(view, this.camera, this.viewportWidth, this.viewportHeight, this.roofMode,
        surfaces.architecture.roofShelter, surfaces.terrainProvider, this.mounted.query, this.mounted.world?.labelFloors)
    }
  }

  private drawFrame(batch: boolean, weatherBlend: number, prepare?: () => void, plan?: PlanSliceFrame, transparentBackground = false) {
    this.visualPass?.finishStaging()
    this.frameShadow.calls = this.frameShadow.triangles = this.frameShadow.updates = 0
    this.updateLights(batch && this.interactive, plan)
    this.sky.dome.position.copy(this.camera.position)
    const { scene, renderCamera: camera, renderer } = this
    const ortho = camera instanceof THREE.OrthographicCamera
    this.updateSupportWarnings(batch && !prepare && !plan)
    const clay = prepare ? undefined : this.clayInspection
    // A distant orbit camera can otherwise put the entire map beyond the theme's
    // visibility limit. Keep intentional close-up, walk and director fog in metres.
    const distance = this.controls.enabled ? camera.position.distanceTo(this.controls.target) : 0
    const pullback = Math.max(0, distance - this.fogFar * 0.4)
    this.fog.near = this.fogNear + pullback * this.fogClarity
    this.fog.far = this.fogFar + pullback * (1 + this.fogClarity)
    if (!this.mounted) {
      if (clay) clay.render(renderer, scene, camera)
      else renderer.render(scene, camera)
      return
    }
    const { surfaces, view } = this.mounted
    const activeVisible = !plan || plan.visible(view.floor.id)
    if (ortho && activeVisible) surfaces.architecture.applyRoofMode(this.roofMode, camera.position, 1)
    this.refraction.calls = this.refraction.triangles = 0
    camera.updateMatrixWorld()
    // Natural floors share a breeze by default. Keep legacy animation on floors without grass.
    const effect = this.effectFrame(!batch || this.capturing ? 'capture' : 'viewport')
    const ecologyWind = this.updateEcologyFrame(this.mounted, effect)
    const movingEcology = !!ecologyWind?.windStrength
    const { query, world } = this.mounted
    const environment = this.layerView?.environment ?? view.environment
    const enclosures = plan?.enclosures ?? view.enclosures
    const features = effect.features!
    const hasMedium = (!plan || !!plan.slice.displayFloorId) && requiresMediumPass(environment, enclosures)
    const medium = features.worldMedium === 'full' && hasMedium
    const terrainLayers = [this.mounted, ...world?.residentFloors ?? []]
      .filter(floor => !plan || plan.visible(floor.view.floor.id)).map(floor => floor.surfaces.terrain)
    if (world && query) {
      world.update(camera, effect, this.wind, this.visuals.wind.sway, this.environmentAtlas, query, this.frameDelta, this.visuals, this.sunDirection)
    }
    this.frameDelta = 0
    const details = prepare || !activeVisible ? undefined : surfaces.architecture.updateDetails?.(camera, effect)
    let tileInstances = details?.tileInstances ?? 0, clippedTiles = details?.clippedTiles ?? 0
    let nearBuildings = details?.nearBuildings ?? 0
    let detailRevision = [this.viewportRevision, this.roofMode, world?.revision, details?.revision].join('/')
    if (this.mounted.replacedProps.length) this.viewportRevision++
    setSurfaceDetailFrame(this.mounted.tracker, effect, this.visuals.surface)
    setSurfaceDetailFrame(surfaces.structureTracker, effect, this.visuals.surface)
    setSurfaceDetailFrame(surfaces.tracker, effect, this.visuals.surface)
    if (this.multiFloorGroup) setSurfaceDetailFrame(this.multiFloorGroup.tracker, effect, this.visuals.surface)
    this.detailsPending = !!details?.pending || linkingArchitectureDetails(surfaces.architecture.group)
    const addition = roomAdditions.get(surfaces.architecture)
    if (addition && (linkingArchitectureDetails(addition.base.architecture.group) ||
      linkingArchitectureDetails(addition.extra.architecture.group))) this.detailsPending = true
    for (const floor of world?.residentFloors ?? []) {
      if (plan && !plan.visible(floor.view.floor.id)) continue
      const arch = floor.surfaces.architecture
      const siblingDetails = prepare ? undefined : arch.updateDetails?.(camera, effect)
      tileInstances += siblingDetails?.tileInstances ?? 0
      clippedTiles += siblingDetails?.clippedTiles ?? 0
      nearBuildings += siblingDetails?.nearBuildings ?? 0
      detailRevision += '/' + (siblingDetails?.revision ?? 0)
      if (siblingDetails?.pending || linkingArchitectureDetails(arch.group)) this.detailsPending = true
    }
    Object.assign(this.effectMetrics, { fast: effect.fast, activeLocalLights: this.activeLights, tileInstances, clippedTiles, nearBuildings })
    const { strength, angle, sway, motes } = this.visuals.wind
    surfaces.architecture.updateWind(this.elapsed, this.wind, sway, query)
    this.mounted.treeShadow.update(this.visuals.light.canopy, this.sunDirection, this.wind, sway, this.elapsed,
      this.environmentAtlas, enclosures, environment.globalWaterLevelMm)
    const breeze = surfaces.terrain.grass || strength !== 100 || angle || sway || motes ? this.wind : undefined
    for (const layer of this.weather) layer.update(this.elapsed, weatherBlend, this.mounted.bounds, this.mounted.shelter ?? surfaces.architecture.roofShelter, breeze, effect.detailScale)
    // Terrain layers are sometimes only 2 mm apart. Give the depth buffer enough
    // precision from above without moving the near plane through any playable floor.
    const top = Math.max(this.mounted.bounds.max.y, this.multiFloorGroup?.bounds.max.y ?? -Infinity)
    const clearance = this.controls.enabled ? camera.position.y - top : 0
    const near = ortho ? camera.near : THREE.MathUtils.clamp(Math.min(clearance, pullback) * 0.12, 0.05, camera.far * 0.05)
    if (camera.near !== near) {
      camera.near = near
      camera.updateProjectionMatrix()
    }
    if (clay) {
      this.planVisualPass?.releaseTargets()
      const mounted = this.mounted
      // Enter the normal proxy scopes before changing the scene material. They
      // suppress the source meshes for the color pass and the shadow pass alike.
      this.drawClayBatches(mounted, clay, () => withTransmissionPolicy(scene, false,
        () => clay.render(renderer, scene, camera, this.displayBounds(mounted))))
      this.reflection.calls = this.reflection.triangles = 0
      Object.assign(this.effectMetrics, { activeLocalLights: 0, particles: 0, treesWithLeaves: 0, aoSamples: 0,
        aoWidth: 0, aoHeight: 0, a4Bytes: 0, portalCount: 0,
        staticCaptureCount: 0, staticReuseCount: 0, reflectionDraws: 0,
        targetBytes: this.refraction.targetBytes + this.reflection.targetBytes })
      this.finishViewportFrame(false, false)
      return
    }
    if (this.sun.castShadow) applySunShadowBudget(this.sun.shadow, lightingBudget(this.requested).shadowSize, effect.detailScale)
    this.updateSunShadowFocus(batch, this.mounted)
    const { terrain } = surfaces
    const grass = terrain.grass
    if (activeVisible && grass && this.mounted.grassPositions) {
      for (const [id, prop] of this.mounted.props) {
        const previous = this.mounted.grassPositions.get(id)
        if (!previous || previous.x === prop.position.x && previous.z === prop.position.z) continue
        stampPropGrass(terrain, prop, this.elapsed, previous)
        previous.copy(prop.position)
      }
      grass.update(camera, this.elapsed, this.wind, this.environmentAtlas, effect)
      if (terrain.sampled && this.interactive) {
        const draft = batch && !prepare ? this.terrainPreview?.draft : undefined
        grass.followRelief(draft ?? view.floor.heightfield)
      }
    }
    this.motes?.update(this.mounted.bounds, this.mounted.datum, this.wind, this.elapsed, this.visuals.wind.motes)
    const mounted = this.mounted
    const { pack, packs } = mounted
    const resolvePack = makePackResolver(pack, packs)
    const darkness = THREE.MathUtils.clamp(this.windowIntensity, 0, 1)
    if (!prepare) {
      if (activeVisible) this.airEffects.update(effect, { view, architecture: surfaces.architecture.group, camera, wind: this.wind, resolvePack,
        groundY: (x, z) => surfaces.terrainProvider?.getGroundHeightAt(x, z) ?? mounted.datum, darkness })
      this.canopy.update(effect, { view, props: activeVisible ? mounted.props : emptyPlanProps, camera, resolvePack, batches: mounted.batches,
        siblings: plan ? world?.canopyFloors.filter(floor => plan.visible(floor.view.floor.id)) : world?.canopyFloors })
    }
    this.effectMetrics.particles = this.airEffects.count
    this.effectMetrics.treesWithLeaves = this.canopy.count
    const helpers = [this.ring, this.waterOutline, this.supportWarnings, this.placementPreview?.root, this.terrainPreview?.root, this.refinement?.preview?.root,
      this.weather[0].object, this.weather[1].object, grass?.group, this.motes?.points, this.airEffects.group,
      mounted.group.userData.lightProxyGroup as THREE.Group | undefined, ...(terrain.fluidEffects ?? [])]
    const allowCapture = features.waterOptics !== 'flat' && effect.allowReflection && !view.privacyMasks.length && !view.privacyVolumes?.length
    const planComposition = !!(plan && (transparentBackground || medium || plan.fadedLayers.length))
    const [firstTerrain, ...otherTerrains] = terrainLayers
    const renderTerrain = () => {
      if (medium || planComposition || pass?.aoSamples || !terrainLayers.some(layer => layer.hasFluidRefraction)) {
        this.refraction.release()
        renderer.render(scene, camera)
        return
      }
      // A screen-space offset must never sample behind a cover or into another floor.
      this.refraction.render(renderer, scene, camera, terrainLayers, allowCapture, helpers)
    }
    let pass = this.visualPass
    if (planComposition && !pass && SceneVisualPass.supportsMedium(renderer)) {
      pass = this.planVisualPass ??= new SceneVisualPass(renderer, this.pipeline.captureScope)
    }
    if (this.planVisualPass && this.planVisualPass !== pass) {
      this.planVisualPass.dispose()
      this.planVisualPass = undefined
    }
    if (scene.overrideMaterial) pass = undefined
    const { datum } = this.mounted
    const bounds = plan && !plan.bounds.isEmpty() ? plan.bounds : this.displayBounds(mounted)
    const interior = this.look === 'monumental' && (surfaces.architecture.roofShelter?.contains(camera.position.x, camera.position.y, camera.position.z)
      || indoorView(view, camera.position) || mounted.siblingViews.some(s => indoorView(s, camera.position))
      || this.siblingViews.some(s => indoorView(s.view, camera.position)))
    // Reflect before any background partition hides fixed geometry. Mirror
    // uniforms stay bound until the live water has been drawn over its depth.
    const dynamic = features.motion !== 'off' && (movingEcology || !!(this.visuals.wind.sway || this.visuals.motion.props))
    const movingDepth = plan && (this.canopy.count || features.motion !== 'off' && (dynamic || terrainLayers.some(layer =>
      layer.grass || layer.fluidSurfaces.some(water => !Array.isArray(water.material) && !water.material.transparent))))
    const reflect = (draw: () => void, reuse: boolean) => {
      if (!firstTerrain) return draw()
      this.reflection.render(renderer, scene, camera, firstTerrain, features.waterOptics === 'full' && allowCapture, helpers, draw, reuse, effect.generation,
        otherTerrains, { elapsed: effect.elapsed, detail: effect.detailScale ?? 1, revision: detailRevision, dynamic,
          stable: cadence, shadowDrawn: this.frameShadow.updates > 0 })
    }
    const lightVolumes = features.postFx.volumetrics && features.localLights !== 'off'
    if (lightVolumes && pass && !plan && !prepare && !this.pendingProjection && this.look) this.projectPortals(mounted)
    const portals = lightVolumes && pass && !plan && this.look && !prepare && this.portalView === mounted ? this.portals.update(
      worldPointMm(camera.position), this.quality, A4_LOOK_CALIBRATIONS[this.look], this.pointMultiplier) : undefined
    const render = pass && !prepare ? () => pass.render(renderer, camera, {
      features, worldScene: scene, environment: plan && !plan.slice.displayFloorId ? undefined : environment,
      enclosures, portals, fast: effect.fast, plan, transparentBackground,
      planDepthRevision: stableGeometry && !movingDepth ? detailRevision : undefined,
      look: this.look, lookGrade: this.targetAtmosphere?.lookGrade, waterLight: this.targetAtmosphere?.waterLight,
      skyFill: this.hemisphere.color, interior,
      budgetScale: effect.detailScale,
      bindOpaqueCapture: allowCapture && terrainLayers.some(layer => layer.hasFluidRefraction)
        ? target => {
            for (const layer of terrainLayers) if (layer.hasFluidRefraction) layer.setFluidRefraction(target, target ? 1 : 0)
          } : undefined,
      bounds, datum, atlas: activeVisible ? this.environmentAtlas : undefined, color: this.fog.color, density: this.targetAtmosphere?.fogDensity ?? 1,
      elapsed: this.elapsed, quality: this.quality, sun: this.sun, settings: this.visuals, wind: breeze,
      grassAngle: view.floor.nature?.enabled === false ? undefined : view.floor.nature?.grass.windAngleDeg,
      focusDistance: Math.max(0.1, camera.position.distanceTo(this.controls.target)),
      allowNeighbourSamples: effect.allowNeighbourSamples,
      vignette: effect.purpose === 'viewport',
      grade: environment.visuals3D?.color?.enabled === false ? undefined : pack.renderRecipe?.grade,
      light: pack.renderRecipe?.light,
      windowGlow: environment.visuals3D?.color?.enabled === false || environment.visuals3D?.color?.glow === 0
        ? 0 : darkness * Math.min(1, this.visuals.light.lamps / 100),
      stationary: this.stationaryPlan(mounted, effect, details?.revision ?? 0, movingEcology),
      reflect: terrainLayers.some(layer => layer.fluidSurfaces.length) ? reflect : undefined,
    }, renderTerrain) : prepare ?? (() => reflect(renderTerrain, false))
    for (const layer of terrainLayers) {
      if (!layer.fluidSurfaces.length && !layer.fluidEffects?.length) continue
      layer.animate(this.fluidElapsed * (this.visuals.motion.water / 100), this.rain > 0)
      layer.setFluidSky(this.sky.uniformColors.skyTop.value, this.sky.uniformColors.skyHorizon.value, breeze, this.environmentAtlas)
    }
    const drawLit = () => this.sunShadowCadence.render(this.sun, this.interactionTime,
      effect.detailScale ?? 1, this.viewGeneration + this.viewportRevision, render,
      cadence ? { scene, camera, dynamic, revision: detailRevision, ecologyWind } : false)
    // Scope material hooks to the actual visible nodes, including the temporary
    // instance and merged proxies installed by each floor's batch renderer.
    const transmission = features.waterOptics === 'full' && effect.allowReflection && !plan
    const drawWorld = () => withTransmissionPolicy(scene, transmission, () => prepare
      ? drawLit() : withGroundReturn(scene, this.pipeline.captureScope, drawLit))
    const draw = () => activeVisible ? this.drawBatches(mounted, scene, drawWorld, batch) : this.canopy.render(drawWorld)
    const context = batch && this.layersPreserveStaticMeshes() && (world ?? this.multiFloorGroup)
    const paint = context ? () => context.render(draw) : draw
    const frame = batch && !prepare && view.audience === 'gm' && this.placementMotion?.(performance.now())
    const drawView = () => {
      if (frame) drawPlacementMotion(frame, surfaces.architecture.group, mounted.props, mounted.batches, paint)
      else if (batch && this.terrainPreview && !prepare) this.terrainPreview.drawRelief(view, terrain, paint)
      else paint()
    }
    // Staged GM edits draw the previous complete projection until the atomic
    // swap in advanceProjection. That swap invalidates both passes by revision.
    const stableGeometry = batch && !prepare && !frame && !this.pendingFloors
      && !this.preparingSettings && !mounted.pendingProps.size && !mounted.replacedProps.length
      && !this.detailsPending && !this.refinement && !this.terrainPreview?.root.visible && !this.placementPreview?.root.visible && !this.supportWarnings.visible
      && !this.multiFloorGroup && !this.canopy.obscuring && this.roofMode !== 'cutaway' && !scene.overrideMaterial && this.layersPreserveStaticMeshes()
    const cadence = stableGeometry && renderer.shadowMap.enabled && renderer.shadowMap.autoUpdate && !renderer.shadowMap.needsUpdate
    drawView()
    if (batch && !prepare && !frame) this.placementMotion = undefined
    if (!prepare) {
      this.effectMetrics.portalCount = portals?.swPortalCount ?? 0
      this.effectMetrics.aoSamples = pass?.aoSamples ?? 0
      this.effectMetrics.aoWidth = pass?.ao.width ?? 0
      this.effectMetrics.aoHeight = pass?.ao.height ?? 0
      this.effectMetrics.a4Bytes = pass?.ao.bytes ?? 0
      this.effectMetrics.staticCaptureCount = pass?.cache.captures ?? 0
      this.effectMetrics.staticReuseCount = pass?.cache.reuses ?? 0
      this.effectMetrics.reflectionDraws = this.reflection.captures
      this.finishViewportFrame(!pass, transmission)
    }
  }

  private finishViewportFrame(directForward: boolean, transmissionAllowed: boolean): void {
    const m = this.mounted!
    const shadow = (this.clayInspection?.sun ?? this.sun).shadow.map
    const terrains = [m.surfaces.terrain, ...m.world?.terrains ?? [], ...this.multiFloorGroup?.terrains ?? []]
    const trackers = this.rockResourceTrackers()
    const pendingResources = Number(!!m.mediumSteps) + Number(this.detailsPending) + m.pendingProps.size
      + terrains.filter(pendingTerrainWork).length
      + trackers.filter(t => hasPendingRockResources(t) || t.installingModels).length
    Object.assign(this.effectMetrics, {
      directForward, transmissionAllowed, preset: this.profile.preset, features: this.getEffectiveRenderFeatures(),
      targetBytes: this.pipeline.targetBytes + (this.planVisualPass?.targetBytes ?? 0),
      planTargetBytes: this.planVisualPass?.targetBytes ?? 0,
      shadowBytes: shadow ? shadow.width * shadow.height * 8 : 0,
      rockPbrGpuBytes: rockPbrGpuBytesForTrackers(trackers), pendingResources,
    })
    const timing = this.effectMetrics.profileTiming
    if (this.profileStart !== undefined && timing) {
      const elapsed = performance.now() - this.profileStart
      timing.firstFrameMs ??= elapsed
      if (!pendingResources) {
        timing.completeMs = elapsed
        this.profileStart = undefined
      }
    }
    this.viewportFrame++
    if (this.retiredResources.length) {
      this.releaseRetiredResources()
      this.cleanUp()
    }
  }

  private drawClayBatches(mounted: MountedView, clay: ClayInspection, render: () => void): void {
    const { scene, renderCamera: camera, renderer } = this
    const context = this.layersPreserveStaticMeshes() && (mounted.world ?? this.multiFloorGroup)
    const propNodes = (root: THREE.Group) => root.children.filter((node): node is PropNode3D =>
      node instanceof THREE.Group && node.userData.entity?.kind === 'prop')
    const floors = [{ root: mounted.group, walls: mounted.surfaces.wallBatches, props: [...mounted.props.values()] }]
    if (context instanceof WorldComposition && context.group.visible) {
      for (const surfaces of context.surfaces) {
        const root = surfaces.architecture.group.parent
        if (root instanceof THREE.Group && root.visible) floors.push({ root, walls: surfaces.wallBatches, props: propNodes(root) })
      }
    }
    // An opaque shrub or crown can share a merged prop buffer with masonry.
    // Filter plant props before merging while keeping the lit buffers available for restoration.
    if (!floors.some(floor => floor.props.some(clayPlant))) {
      clay.retainPropPlans([])
      const draw = () => this.drawBatches(mounted, scene, render, true, true)
      if (context) context.render(draw)
      else draw()
      return
    }

    clay.retainPropPlans(floors.map(({ root }) => root))
    const autoUpdate = scene.matrixWorldAutoUpdate, props = mounted.batches.group, propsVisible = props.visible
    const fast = autoUpdate && this.layersPreserveSurfaces()
    const viewport = fast ? { camera, viewportHeight: renderer.domElement.height } : undefined
    const visit = (index: number): void => {
      const floor = floors[index]
      if (!floor) return render()
      const { root, walls } = floor
      const visible = walls.group.visible
      walls.group.visible = true
      try {
        clay.renderProps(root, floor.props, scene, this.layersAllowEdits(), root === mounted.group ? mounted.unbatchedProps : undefined,
          () => walls.render(() => visit(index + 1), true, fast, viewport))
      }
      finally { walls.group.visible = visible }
    }
    if (autoUpdate) scene.updateMatrixWorld()
    scene.matrixWorldAutoUpdate = false
    props.visible = false
    try {
      if (context instanceof StackedFloors) context.render(() => visit(0))
      else visit(0)
    } finally {
      props.visible = propsVisible
      scene.matrixWorldAutoUpdate = autoUpdate
    }
    this.releaseReplacedMeshes(mounted, scene)
  }

  private drawBatches(mounted: MountedView, scene: THREE.Scene, render: () => void, batch = true, inspection = false) {
    const { batches, overview, surfaces, trees } = mounted
    const { renderer, renderCamera: camera } = this
    const autoUpdate = scene.matrixWorldAutoUpdate
    if (!batch || !inspection && (scene.overrideMaterial || renderer.sortObjects === false)) {
      const visible = batches.group.visible
      batches.group.visible = false
      try { trees.render(batches, camera, this.wind, this.visuals.wind.sway, this.elapsed, () => this.canopy.render(render)) }
      finally { batches.group.visible = visible }
      return
    }
    // An unfurnished street can already contain hundreds of walls and windows.
    const largeProps = mounted.props.size >= largeViewPropCount
    const batchProps = largeProps || (this.interactive && mounted.props.size > 0)
    const reusable = autoUpdate && (batchProps || surfaces.wallBatches.hasFastCandidates) && this.layersPreserveSurfaces()
    const stable = autoUpdate && batchProps && this.layersAllowEdits()
    const draw = () => {
      if (autoUpdate) scene.updateMatrixWorld()
      if (stable) batches.updateEmissiveParts()
      scene.matrixWorldAutoUpdate = false
      try {
        surfaces.wallBatches.render(stable ? render : () => batches.render(render), true, reusable,
          reusable ? { camera, viewportHeight: renderer.domElement.height } : undefined)
      } finally {
        scene.matrixWorldAutoUpdate = autoUpdate
      }
    }
    // The overview draws only its own lightweight proxies.
    // A preset only positions the camera. Zooming out from a street should
    // recover the same overview as zooming in from the full map.
    const distant = !inspection && stable && !mounted.unbatchedProps && !this.multiFloorGroup && this.controls.enabled
      && overview?.renderIfDistant(camera, renderer.domElement.height, () => {
        const visible = batches.group.visible, leaves = this.canopy.group.visible
        this.canopy.group.visible = false
        batches.group.visible = false
        try { draw() } finally { batches.group.visible = visible; this.canopy.group.visible = leaves }
      }, this.requested.detail.treeOverview)
    const drawProps = () => stable ? batches.renderStable(draw) : draw()
    if (inspection) drawProps()
    else if (!distant) trees.render(batches, camera, this.wind, this.visuals.wind.sway, this.elapsed, () => this.canopy.render(drawProps))
    this.releaseReplacedMeshes(mounted, scene)
  }

  private releaseReplacedMeshes(mounted: MountedView, scene: THREE.Scene): void {
    const { tracker, replacedProps } = mounted
    // Retire old meshes after drawing the replacement and restoring the full floor.
    if (mounted === this.mounted && this.retiredStructure) {
      this.retiredStructure.disposeAll()
      this.retiredStructure = undefined
    }
    if (replacedProps.length) tracker.disposeDetached(replacedProps.splice(0), scene)
  }

  /** Keep only detached, completely built layers. Two slots let a direct
   * return take the older layer after the current one has been removed.
   * Full equality is intentional: ids do not imply unchanged visibility. */
  private trimFloors(limit = 0, sourceId?: string) {
    const now = performance.now()
    while (this.recentFloors.length && (this.recentFloors.length > limit ||
      this.recentFloors[0].expires <= now || sourceId && this.recentFloors[0].inputs.layer.sourceId !== sourceId)) {
      const { floor } = this.recentFloors.shift()!
      this.releaseStack(floor)
      floor.world?.dispose(tracker => this.retire(tracker))
      disposeFloor(floor, tracker => this.retire(tracker))
    }
  }

  private restoreFloor(view: WorldViewV2, pack: ThreeThemePack, preset: CameraPreset, focus?: PlanFocus,
    options?: ViewportPreparation) {
    if (!this.recentFloors.length) return false
    this.trimFloors(2, view.sourceId)
    if (this.mounted || this.layers.size || this.contextRestoration || options?.resolveOpening || options?.spatial?.staticExport) return false
    const index = this.recentFloors.findIndex(({ inputs, floor, mode }) => {
      const { layer } = inputs
      if (!samePlacementScope(layer, view) || mode !== this.surfaceTextureMode ||
        !sameVisualState(floor, view, pack, options)) return false
      if (!floor.returnState || !matchesReturnState(floor, floor.returnState.layer, inputs)) return false
      if (!floor.spatial && options?.spatial) return independentStorey(layer, view, options.spatial)
      return sameJsonValue(layer, view) && sameJsonValue(inputs.publicScene, options?.publicScene) &&
        floor.spatial?.composition === options?.spatial?.composition && sameJsonValue(inputs.scene, options?.spatial?.scene)
    })
    if (index < 0) {
      this.trimFloors(1)
      const previous = this.recentFloors.at(-1)
      if (view.audience === 'player' && previous?.inputs.layer.audience === 'gm' &&
        previous.inputs.layer.sourceId === view.sourceId && options?.spatial?.scene.sourceId === view.sourceId) {
        offerPublicTerrain(previous.floor.spatial?.scene, options.spatial.scene)
      }
      return false
    }
    const { floor, portals } = this.recentFloors[index]
    const independent = !floor.spatial && !!options?.spatial
    const start = performance.now()
    if (!floor.spatial && options?.spatial) {
      const context = options.spatial
      const layout = spatialViews(view, context)
      const query = compileSpatialQuery(context.scene, { activeFloorId: view.floor.id, composition: context.composition })
      floor.view = layout.view
      floor.trees.spatial = floor.query = query
      floor.spatial = context
      this.refreshShelter(floor)
    }
    this.recentFloors.splice(index, 1)
    this.viewGeneration++
    this.preset = preset
    this.layerView = view
    floor.publicScene = options?.publicScene
    floor.spatial = options?.spatial
    this.installView(floor, false)
    if (portals && !independent && !this.clayInspection) {
      this.portals = portals
      this.portalView = floor
    }
    const pose = openingPose(view, options?.spatial, focus)
    if (pose) {
      this.positionViewpoint(pose, floor)
      this.setRoofMode(pose.roofMode)
    } else if (focus) this.setCameraPreset(preset, focus)
    const ready = performance.now()
    const before = this.viewportFrame
    this.renderFrame()
    if (pose && this.viewportFrame > before) this.rememberPose(pose)
    this.setupMs = performance.now() - start
    this.startup = { modelsMs: 0, mountMs: 0, installMs: ready - start, warmupMs: 0,
      firstFrameMs: performance.now() - ready, interactiveMs: this.setupMs, completeMs: this.setupMs }
    this.governor.resetSample()
    return true
  }

  /** Always erase the preserved canvas, shadow, reflections and picking.
   * Only a workspace transition may keep an isolated return layer. */
  clearViewport(destination?: WorldViewV2): void {
    if (this.disposed) return
    this.releasePlanFrame()
    const layer = this.layerView, floor = this.mounted
    const state = floor?.returnState
    const retain = destination && floor && layer && destination.sourceId === layer.sourceId &&
      !samePlacementScope(layer, destination) && this.interactive && !this.staticExport && !this.scopeBlocked &&
      !this.opening && !this.contextRestoration && !this.preparingViewport && !this.preparingSettings &&
      !this.geometryPending() && !this.layers.size && !floor.spatial?.staticExport &&
      !this.placementMotion && !this.detailsPending && state && state.layer === layer && canRetainView(floor)
    this.trimFloors(destination ? 1 : 0, destination?.sourceId)
    if (retain && this.multiFloorGroup) this.suspendStack(floor)
    if (retain) this.recentFloors.push({ inputs: state.inputs, floor, mode: this.surfaceTextureMode,
      portals: this.portalView === floor ? this.portals.copyProjection() : undefined, expires: performance.now() + 30_000 })
    this.closeOverview()
    this.mapLabels?.clear()
    this.viewGeneration++
    this.preparingViewport?.abort()
    this.preparingSettings?.abort()
    this.cancelProjection()
    this.detailsPending = false
    this.viewportRevision++
    this.interaction.finish()
    this.setPaused(true)
    this.cancelRefinement()
    this.clearPlacementPreview()
    this.terrainPreview?.clear()
    this.press = undefined
    this.layerView = null
    this.selectedId = null
    this.arrivalFeet = undefined
    this.placementMotion = undefined
    this.terrainMeshes.fluid.clear()
    this.terrainMeshes.rain = undefined
    this.terrainMeshes.ground = this.terrainMeshes.roads = undefined
    this.ring.visible = this.waterOutline.visible = false
    if (this.mounted) {
      const cancelAssets = mountedRockTrackers(this.mounted).some(hasPendingRockResources)
      this.detachView(this.mounted, !!retain)
      if (cancelAssets) this.releaseRetiredResources()
    }
    this.mounted = undefined
    this.viewportWarming = undefined
    this.rockUploadsPending = true
    this.activeLights = 0
    this.resizeLightPool(0)
    this.siblingViews = []
    this.refreshMultiFloorContext()
    this.renderer.clear?.()
    this.renderer.info?.reset?.()
  }

  setPaused(paused: boolean, resume: 'immediate' | 'next-frame' = 'immediate'): void {
    if (this.disposed || this.paused === paused) return
    this.paused = paused
    if (paused) {
      this.scheduledSlice = undefined
      this.orbitDrag.stop()
      this.interaction.finish()
      this.releasePreviousSurfaces()
      this.browser.cancelAnimationFrame(this.frameId)
      this.frameId = 0
    } else {
      this.lastFrame = undefined
      this.frameId = this.browser.requestAnimationFrame(this.animate)
      // A dialog can commit terrain edits while animation is suspended.
      // Show the new footprint in the closing paint, then spend the first
      // animation slice on the replacement surface. Leave idle resumes lazy.
      const pending = this.refinement
      // The plan reattaches its layers after this call. Let the first RAF
      // present the footprint with those layers, avoiding an extra draw of
      // the unstyled scene immediately before the same browser paint.
      if (resume === 'immediate' && this.interactive && pending?.presentFirst && pending.preview && !pending.pendingArchitecture
        && !this.preparingViewport && !this.preparingSettings && !this.pendingProjection) {
        this.renderFrame()
        pending.presentFirst = false
      }
    }
  }

  private updateOrbit(dt: number) {
    this.orbitDrag.tick(dt)
    // OrbitControls applies damping per update. Scale the animation step by
    // elapsed time and keep the base factor for pointer-driven updates.
    const damping = this.controls.dampingFactor
    this.controls.dampingFactor = 1 - (1 - damping) ** (dt * 60)
    try {
      return this.controls.update(dt)
    } finally {
      this.controls.dampingFactor = damping
    }
  }

  private readonly animate = (now: number): void => {
    this.scheduledSlice = undefined
    if (this.disposed || this.paused) return
    this.frameId = this.browser.requestAnimationFrame(this.animate)
    if (this.contextRestoration || this.scopeBlocked) return
    if (this.previousSurfaces && now >= this.previousSurfaces.expires) this.releasePreviousSurfaces()
    if (this.recentFloors.length && now >= this.recentFloors[0].expires) this.trimFloors(2)
    if (this.mounted?.suspendedStack && now >= this.mounted.suspendedStack.expires) this.releaseStack(this.mounted)
    // Clamp simulation time on resume. A delayed browser callback must not
    // impose an additional pause on the next user input.
    const gap = this.lastFrame === undefined ? 0 : now - this.lastFrame
    if (!this.clayInspection && this.interactive && this.governor.sample(gap, this.browser.document?.hidden || !this.mounted
      || !!this.preparingViewport || !!this.preparingSettings || !!this.pendingProjection || !!this.pendingFloors || !!this.refinement)) {
      this.viewportRevision++
      this.visualPass?.resetHistory()
    }
    const dt = this.lastFrame === undefined ? 1 / 60 : Math.min(0.1, gap / 1000)
    this.lastFrame = now
    this.interactionTime += dt
    const simulationDelta = this.capturing || this.requested.motion === 'off' ? 0 : dt
    this.frameDelta = simulationDelta
    if (this.pendingProjection && !this.advanceEdit('projection')) return
    this.elapsed += simulationDelta
    if (!this.fluidPreview.paused) this.fluidElapsed += simulationDelta
    const controlsMoved = this.updateOrbit(dt)
    if (this.controls.enabled && this.mounted?.query) {
      if (this.atPreset()) this.orbitBoundary.remember(this.camera.position, this.controls.target)
      else {
        this.orbitBoundary.constrain(this.camera.position, this.controls.target, this.mounted.query, this.mounted.bounds.max.y, this.orbitDamping)
        this.camera.lookAt(this.controls.target)
      }
    } else this.orbitBoundary.reset()
    if (!controlsMoved && !this.orbiting) this.orbitDamping = false
    this.applyAtmosphere(1 - Math.exp(-dt * 4.5))
    if (this.mounted) {
      const { surfaces, props } = this.mounted
      surfaces.architecture.applyRoofMode(this.roofMode, this.renderCamera.position, 1 - Math.exp(-dt * 13))
      const rate = this.visuals.motion.props / 100
      for (const node of props.values()) {
        if (simulationDelta) for (const animate of node.userData.animators) animate(this.elapsed * rate, simulationDelta * rate)
      }
    }
    if (simulationDelta) this.visitLayers(layer => layer.update?.(simulationDelta, this.elapsed))
    if (this.cleanup.length) this.cleanUp()
    if (this.mounted?.pendingProps.size) this.addPendingProps(this.mounted)
    const refining = this.refinement
    const cuts = this.mounted?.sculptGrid
    if (this.mounted && cuts && cuts !== 'ready' && !refining && !this.pendingFloors && !this.mounted.pendingProps.size) {
      const deadline = performance.now() + 4
      try {
        do {
          if (cuts.next().done) {
            this.mounted.sculptGrid = 'ready'
            break
          }
        } while (performance.now() < deadline)
      } catch {
        // Speculative work must never break the viewport. A real edit
        // retries through the normal build path and reports any failure.
        this.mounted.sculptGrid = 'ready'
      }
    }
    if (this.pendingFloors && !refining && !this.mounted?.pendingProps.size && !this.advanceEdit('floors')) return
    const presentFirst = refining?.presentFirst
    if (refining && presentFirst) refining.presentFirst = false
    else if (refining && !this.advanceEdit('terrain')) return
    const pending = this.refinement?.pendingArchitecture
    if (pending && pending.firstNewRoom === undefined && this.controls.enabled) {
      if (pending.revision === this.viewportRevision && pending.camera.equals(this.camera.matrixWorld)) return
      pending.revision = this.viewportRevision
      pending.camera.copy(this.camera.matrixWorld)
    }
    if (!refining || this.refinement) this.renderFrame(true, 1 - Math.exp(-dt * 5))
    // Submit the requested outline first. Start its real surfaces in the
    // idle part of that frame instead of waiting for the next animation.
    if (presentFirst && refining && refining === this.refinement && refining.pendingArchitecture?.firstNewRoom !== undefined) {
      this.queueEditSlice('terrain', refining.steps)
    }
    if (this.arrivals && !this.fast && !this.orbiting && !this.geometryPending() && !this.preparingSettings && !this.preparingViewport) {
      // Use spare time only. A switch before completion takes the exact same
      // clipping, grass and obstruction paths on demand.
      const deadline = Math.min(now + this.governor.workBudgetMs, performance.now() + 3)
      try {
        while (performance.now() < deadline) {
          const step = this.arrivals.next()
          if (step.done) { this.arrivals = undefined; break }
          if (step.value === 'frame') break
        }
      } catch { this.cancelArrivals() }
    }
  }

  /** A stroke uses the XY hit on the presented mesh and edits the latest
   * heightfield in the store. Keep water, roof and cave rejection on that
   * same ray. Never finish a detached replacement on the input thread. */
  private canSculptPresentedGround({ view: next, pose, layer, environment }: ProjectionIntent) {
    const view = this.layerView
    return !!view && !pose && !layer && !environment && sculptChange(view, next)
  }

  private updatePointerRay(clientX: number, clientY: number, surfacesOnly = false, sculpt = false): MountedView | undefined {
    const mounted = this.mounted
    if (this.disposed || this.scopeBlocked || this.contextRestoration || this.preparingViewport ||
      this.refinement?.pendingArchitecture && this.asyncViewport() || !mounted || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return
    if (this.pendingProjection && !(sculpt && this.canSculptPresentedGround(this.pendingProjection))) return
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    if (this.refinement?.pendingArchitecture) this.refineTerrain(true)
    this.pointer.set((clientX - rect.left) / rect.width * 2 - 1, 1 - (clientY - rect.top) / rect.height * 2)
    this.camera.updateMatrixWorld()
    mounted.group.updateWorldMatrix(true, !surfacesOnly)
    if (surfacesOnly) {
      mounted.surfaces.architecture.group.updateWorldMatrix(false, true)
      mounted.surfaces.terrain.group.updateWorldMatrix(false, true)
    }
    if (this.projectionMode === 'ortho-topdown') this.updateOrthoCamera()
    this.raycaster.setFromCamera(this.pointer, this.renderCamera)
    return mounted
  }

  private readonly configurePanButton = (event: PointerEvent): void => {
    // OrbitControls inverts PAN and ROTATE when pressing these modifiers.
    const pan = event.shiftKey || event.ctrlKey || event.metaKey ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN
    this.controls.mouseButtons.LEFT = this.controls.mouseButtons.MIDDLE = pan
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.preparingViewport || this.projectionMode !== 'perspective' || !this.selectionEnabled || !event.isPrimary) this.press = undefined
    else if (event.button === 0) this.press = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    const press = this.press
    if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5) this.press = undefined
  }

  private readonly onPointerCancel = (): void => {
    this.press = undefined
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    const press = this.press
    this.press = undefined
    if (!press || press.id !== event.pointerId || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5) return
    const hit = this.pickObjectAt(event.clientX, event.clientY)
    if (event.shiftKey) this.onPick?.(hit, true)
    else this.onPick?.(hit)
    if (!hit) {
      this.selectEntity(null)
      return
    }
    const isWater = hit.kind === 'terrainArea' && this.mounted?.view.audience === 'gm'
      && this.mounted.view.terrainAreas.some(area => area.kind === 'water' && area.id === hit.id)
    if (hit.kind === 'prop' || isWater) {
      this.selectEntity(hit.id)
      return
    }
    this.selectEntity(null)
  }

  tracePointer(clientX: number, clientY: number): SpatialTraceHitV2 | undefined {
    const mounted = this.updatePointerRay(clientX, clientY, true)
    if (!mounted) return
    const ray = this.raycaster.ray
    if (!mounted.query) {
      // A first tunnel can be started on a legacy heightfield. Obtain the
      // actual slope normal before the document even has a spatial version.
      const hit = this.raycaster.intersectObject(mounted.surfaces.terrain.group)
        .find(h => h.object.visible && h.object.name === 'terrain-ground' && h.face)
      if (!hit?.face) return
      const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld)
      return { kind: 'ground', floorId: mounted.view.floor.id, pointMm: worldPointMm(hit.point),
        normal: { x: n.x, y: n.z, z: n.y }, t: hit.distance / this.renderCamera.far, distanceMm: hit.distance * 1000 }
    }
    const to = ray.at(this.renderCamera.far, new THREE.Vector3())
    return mounted.query.traceSegment(worldPointMm(ray.origin), worldPointMm(to), 'pick')
  }

  pickObjectAt(clientX: number, clientY: number): PickResult3D | null {
    const mounted = this.updatePointerRay(clientX, clientY)
    if (!mounted) return null
    const hits = this.raycaster.intersectObject(mounted.group)
    const options = { audience: mounted.view.audience, root: mounted.group }
    if (!mounted.query || mounted.view.audience !== 'gm') return resolvePickHits3D(hits, options)
    const ray = this.raycaster.ray
    const end = ray.at(this.renderCamera.far, new THREE.Vector3())
    const contact = mounted.query.traceSegment(worldPointMm(ray.origin), worldPointMm(end), 'pick')
    const active = mounted.view.floor.id
    // Analytical glass has no mesh on this pass. Keep pickable details in
    // front of it, and never select the frames of another world storey.
    const shell = contact?.kind === 'glass' && contact.floorId === active ? contact : undefined
    const hit = resolvePickHits3D(hits.filter(h => {
      const target = h.object.userData.pickTarget
      return !(target?.kind === 'enclosure' && target.floorId !== active)
        && (!shell || h.distance * 1000 <= shell.distanceMm + 3)
    }), options)
    if (shell?.entityId && !hit) return { id: shell.entityId, kind: 'enclosure' }
    if (contact?.spaceId && mounted.view.excavations?.some(c => c.floorId === mounted.view.floor.id && c.id === contact.spaceId)
      && (!hit || hit.kind === 'terrainArea')) return { id: contact.spaceId, kind: 'excavation' }
    return hit
  }

  pickEntityAt(clientX: number, clientY: number): string | null {
    return this.pickObjectAt(clientX, clientY)?.id ?? null
  }
}
