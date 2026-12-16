import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { EnvironmentAtlas } from './environment-atlas.js'
import { pointInResolvedMask, resolveVisuals, sameJsonValue } from '@sceneweave/core'
import type { ArtStyle2D, AtmosphereLightingPreset, BuiltPropLight, EnvironmentV2, RoofMode, WeatherPreset, WorldViewV2 } from '@sceneweave/core'
import { createTerrainProvider, getFluidSurfaceElevationMm, groundRain, groundWind, hasNonZeroHeightfield, isWindTree, mapLight, daylightTime, windowLights, type RoofShelter, type TerrainProviderV2 } from '@sceneweave/terrain'
import { buildArchitecture } from './architecture.js'
import type { ArchitectureScene, ThreeThemePack } from './architecture.js'
import { applyBridgeRailPose } from './bridge-railings.js'
import { createPlacementPreview, type PlacementPreview3D } from './placement-preview.js'
import { createTerrainPreview, type TerrainPreview3D } from './terrain-preview.js'
import { pickPropPlacement3D } from './placement.js'
import type { PropPlacement3D, PropPlacementOptions3D } from './placement.js'
import { buildPropNode, preloadBuiltinHeroModels } from './prop-adapter.js'
import type { PropEntity3D, PropNode3D, ThreeQuality } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { RefractionPass } from './refraction.js'
import { FluidMeshCache } from './fluid-mesh-cache.js'
import { StaticPropBatches } from './static-prop-batches.js'
import { OverviewPropBatches } from './overview-prop-batches.js'
import { frameStreetOverview } from './overview-framing.js'
import { hasShadowReceiver, SunShadowFocus } from './sun-shadow-focus.js'
import { buildTerrain } from './terrain.js'
import type { FluidDebugView, TerrainScene } from './terrain.js'
import { SceneVisualPass } from './volumetric-fog.js'
import { SunMotes } from './sun-motes.js'
import { LampShadows } from './lamp-shadows.js'
import { TreeShadowDepth } from './tree-shadow.js'
import { TreeWind } from './tree-wind.js'
import { surfaceVisuals } from './surface-visuals.js'
import { WallRenderBatches } from './wall-render-batches.js'
import { frameWaterside } from './waterside-framing.js'

export type { ThreeQuality } from './prop-adapter.js'
export interface RenderMetrics3D {
  frame: number
  propCount: number
  drawCalls: number
  triangles: number
  geometries: number
  textures: number
  quality: ThreeQuality
  fluid?: { surfaces: number; elapsed: number }
  volumetricFog?: boolean
  grass?: { chunks: number; tufts: number; cachedChunks: number }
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
  /** Press grass with a grounded actor, using metres on the current filtered floor. */
  readonly stampGrass?: (xM: number, yM: number, zM: number, radiusM?: number, fromX?: number, fromZ?: number) => void
}

export interface ThreeLayerHandleV2 {
  /** Opt in only while the layer leaves the floor's static mesh tree and materials untouched. */
  readonly preservesStaticMeshes?: boolean
  sync(view: WorldViewV2): void
  /** Seconds since the previous animation frame and total simulated seconds. */
  update?(dt: number, elapsed: number): void
  /** Detach the layer's objects and release its resources. */
  dispose(): void
}

export type ThreeLayerFactoryV2 = (context: ThreeLayerContextV2) => ThreeLayerHandleV2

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
interface EngineOptions {
  quality?: ThreeQuality
  surfaceTextureMode?: SurfaceTextureMode
  onSelect?: (hit: SelectedEntity3D | null) => void
}

type Atmosphere = ReturnType<typeof atmosphereState>
const largeViewPropCount = 128
const largeShadowMapSpanMm = 128_000
const qualityBudgets = {
  balanced: { pixelRatio: 1, shadowSize: 1024, pointLights: 12 },
  high: { pixelRatio: 2, shadowSize: 2048, pointLights: 24 },
} satisfies Record<ThreeQuality, { pixelRatio: number; shadowSize: number; pointLights: number }>

type PointLightSettings = Pick<THREE.PointLight, 'color' | 'intensity' | 'distance' | 'decay'>
interface LightSource {
  parent: THREE.Object3D
  offset: THREE.Vector3
  settings: PointLightSettings
  flicker: number
  phase: number
  window?: boolean
  rank: number
}
interface MountedSurfaces {
  applySurface: ReturnType<typeof surfaceVisuals>
  tracker: ResourceTracker
  architecture: ArchitectureScene
  wallBatches: WallRenderBatches
  terrain: TerrainScene
  stageMode: NonNullable<EnvironmentV2['stageMode']>
  terrainProvider?: TerrainProviderV2
}
interface MountedView {
  group: THREE.Group
  tracker: ResourceTracker
  view: WorldViewV2
  surfaces: MountedSurfaces
  pack: ThreeThemePack
  props: Map<string, PropNode3D>
  trees: TreeWind
  treeShadow: TreeShadowDepth
  grassPositions?: Map<string, THREE.Vector3>
  batches: StaticPropBatches
  overview?: OverviewPropBatches
  replacedProps: THREE.Object3D[]
  lights: LightSource[]
  lampShadows?: LampShadows
  bounds: THREE.Box3
  propShadowBounds?: THREE.Box3
  center: THREE.Vector3
  datum: number
}

function atmosphereState(lighting: AtmosphereLightingPreset, weather: WeatherPreset, environment: EnvironmentV2,
  { air, light, color }: ReturnType<typeof resolveVisuals>, volumeSupported: boolean) {
  const sun = mapLight(environment, light)
  const direction = new THREE.Vector3(sun.x, sun.y, sun.z)
  const fogDensity = Math.max(0.01, weather.fogDensityMultiplier)
  const base = environment.weather === 'fog' && volumeSupported ? THREE.MathUtils.lerp(1, fogDensity, 0.12) : fogDensity
  const density = Math.max(0.001, base * air.haze / 100)
  const fogNear = lighting.fogNearM / density
  return {
    skyTop: new THREE.Color(lighting.skyTop),
    skyHorizon: new THREE.Color(lighting.skyHorizon),
    skyBottom: new THREE.Color(lighting.skyBottom),
    fogColor: new THREE.Color(lighting.fogColor),
    fogNear,
    fogFar: Math.max(fogNear + 0.1, lighting.fogFarM / density),
    fogClarity: 1 / Math.sqrt(Math.max(1, density)),
    fogDensity,
    sunColor: new THREE.Color(lighting.sunColor),
    sunIntensity: lighting.sunIntensity * weather.sunMultiplier * light.sun / 100,
    direction,
    hemiSky: new THREE.Color(lighting.hemiSkyColor),
    hemiGround: new THREE.Color(lighting.hemiGroundColor),
    hemiIntensity: lighting.hemiIntensity * light.fill / 100,
    ambientColor: new THREE.Color(lighting.ambientColor),
    ambientIntensity: lighting.ambientIntensity * light.fill / 100,
    exposure: lighting.exposure * color.exposure / 100,
    windowColor: new THREE.Color(lighting.windowEmissiveColor),
    windowIntensity: lighting.windowEmissiveIntensity * light.lamps / 100,
    pointMultiplier: lighting.pointLightMultiplier * light.lamps / 100,
  }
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

  update(elapsed: number, blend: number, bounds: THREE.Box3, shelter: RoofShelter | undefined, wind?: THREE.Vector2): void {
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
    for (let i = 0; i < this.count; i++) {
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

function mountSurfaces(view: WorldViewV2, pack: ThreeThemePack, mode: SurfaceTextureMode, quality: ThreeQuality, meshes: FluidMeshCache,
  previous?: TerrainScene['naturalPixels']): MountedSurfaces {
  const tracker = new ResourceTracker()
  try {
    const terrainProvider = hasNonZeroHeightfield(view.floor.heightfield) ? createTerrainProvider(view) : undefined
    const terrain = buildTerrain(view, pack, tracker, mode, true, terrainProvider, quality, meshes, previous)
    const architecture = buildArchitecture(view, pack, tracker, mode, terrainProvider)
    // Roof clipping for rain remains in force when the GM peels back a roof.
    for (const water of terrain.fluidSurfaces) {
      const p = water.geometry.getAttribute('position')
      const outside = new Uint8Array(p.count)
      const roof = architecture.roofShelter
      if (!roof) outside.fill(1)
      else for (let i = 0; i < p.count; i++) {
        outside[i] = roof.contains(p.getX(i), p.getY(i), p.getZ(i)) ? 0 : 1
      }
      water.geometry.setAttribute('fluidOutdoor', new THREE.BufferAttribute(outside, 1))
    }
    const wallBatches = new WallRenderBatches(architecture.group, tracker)
    return { tracker, terrain, architecture, wallBatches, terrainProvider, stageMode: view.environment.stageMode ?? 'plinth',
      applySurface: surfaceVisuals(terrain, architecture.group, view, tracker) }
  } catch (error) {
    tracker.disposeAll()
    throw error
  }
}

function playableBounds(view: WorldViewV2, group: THREE.Group, terrain: TerrainScene): THREE.Box3 {
  const { x, y, width, height } = view.boundsMm
  const datum = view.floor.elevationMm / 1000
  const bounds = new THREE.Box3(new THREE.Vector3(x / 1000, datum, y / 1000), new THREE.Vector3((x + width) / 1000, datum, (y + height) / 1000))
  for (const child of group.children) {
    if (child !== terrain.group) bounds.expandByObject(child)
    else for (const surface of child.children) if (surface.name !== 'distant-landscape') bounds.expandByObject(surface)
  }
  return bounds
}

function mountView(view: WorldViewV2, pack: ThreeThemePack, quality: ThreeQuality, mode: SurfaceTextureMode, meshes: FluidMeshCache,
  previous?: TerrainScene['naturalPixels']): MountedView {
  const surfaces = mountSurfaces(view, pack, mode, quality, meshes, previous)
  const group = new THREE.Group().add(surfaces.terrain.group, surfaces.architecture.group)
  const tracker = new ResourceTracker()
  try {
    const lights: LightSource[] = []
    const collect = (parent: THREE.Object3D, offset: THREE.Vector3, settings: PointLightSettings, flicker = 0) => {
      if (settings.intensity > 0) lights.push({ parent, offset, settings, flicker, phase: lights.length * 2.39996, rank: 0 })
    }
    const addLight = (parent: THREE.Object3D, light: BuiltPropLight) => collect(parent, new THREE.Vector3(light.x, light.y, light.z),
      { color: new THREE.Color(light.color), intensity: light.intensity, distance: light.distance, decay: 2 }, light.flicker)
    const props = new Map<string, PropNode3D>()
    const trees = new TreeWind()
    const treeShadow = tracker.trackMaterial(new TreeShadowDepth())
    const resourceScope = view.props.length >= largeViewPropCount || view.props.some(p => p.modelSeed !== undefined) ? {} : undefined
    const propShadowBounds = new THREE.Box3()
    const propCorner = new THREE.Vector3()
    let knowsPropBounds = Math.max(view.boundsMm.width, view.boundsMm.height) >= largeShadowMapSpanMm
    const replacedProps: THREE.Object3D[] = []
    const onReplaced = (object: THREE.Object3D) => { replacedProps.push(object) }
    for (const prop of view.props) {
      const node = buildPropNode(prop, view, pack, tracker, quality, addLight, surfaces.terrainProvider, onReplaced, resourceScope)
      applyBridgeRailPose(node, surfaces.terrain.bridgeRailPoses.get(prop.id))
      if (knowsPropBounds && (prop.modelAssetId || node.userData.animators.length)) knowsPropBounds = false
      if (knowsPropBounds) {
        // Built-in GLBs can arrive after mount. Fitting keeps them inside the authored size.
        const { x, y, z } = node.position
        const scale = prop.scale ?? 1
        const radius = Math.hypot(prop.sizeMm.width, prop.sizeMm.depth) * scale / 2000
        propShadowBounds.expandByPoint(propCorner.set(x - radius, y, z - radius))
        propShadowBounds.expandByPoint(propCorner.set(x + radius, y + prop.sizeMm.height * scale / 1000, z + radius))
      }
      // Legacy pack meshes can contain native lights. Anchor them to the prop so a later model swap preserves their offsets.
      for (const light of node.getObjectsByProperty('isPointLight', true) as THREE.PointLight[]) {
        const offset = node.worldToLocal(light.getWorldPosition(new THREE.Vector3()))
        collect(node, offset, light, Number(light.userData.flicker) || 0)
        for (const child of [...light.children]) light.parent?.attach(child)
        light.removeFromParent()
        light.dispose()
      }
      props.set(prop.id, node)
      if (isWindTree(prop)) {
        trees.add(node, prop.sizeMm.height)
        treeShadow.attach(node)
        node.addEventListener('childadded', () => treeShadow.attach(node))
      }
      group.add(node)
    }
    for (const light of view.lights) {
      addLight(group, { x: light.positionMm.x / 1000, y: light.elevationMm / 1000, z: light.positionMm.y / 1000,
        color: light.color, intensity: light.intensity, distance: light.radiusMm / 1000, flicker: light.flicker })
    }
    for (const lamp of windowLights(view)) {
      if (view.audience === 'player' && view.privacyMasks.some(mask => pointInResolvedMask(mask, lamp.positionMm))) continue
      collect(group, new THREE.Vector3(lamp.positionMm.x / 1000, lamp.elevationMm / 1000, lamp.positionMm.y / 1000),
        { color: new THREE.Color('#ffbd68'), intensity: 1.65, distance: lamp.radiusMm / 1000, decay: 2 })
      lights[lights.length - 1].window = true
    }
    const lampShadows = view.walls.length && lights.length ? new LampShadows(view, tracker) : undefined
    if (lampShadows) {
      lampShadows.attach(group)
      // Embedded GLBs and built-in replacements may arrive after the first frame.
      const attachChild = ({ child }: { child: THREE.Object3D }) => lampShadows.attach(child)
      for (const prop of props.values()) prop.addEventListener('childadded', attachChild)
    }
    const { x, y, width, height } = view.boundsMm
    const datum = view.floor.elevationMm / 1000
    const bounds = playableBounds(view, group, surfaces.terrain)
    const center = new THREE.Vector3((x + width / 2) / 1000, (bounds.min.y + bounds.max.y) / 2, (y + height / 2) / 1000)
    const overview = props.size >= largeViewPropCount && pack.overviewModels
      ? new OverviewPropBatches(group, view.props, props, pack.overviewModels, new Set(lights.map(light => light.parent))) : undefined
    return { group, tracker, view, surfaces, pack, props, trees, treeShadow, batches: new StaticPropBatches(group, props), overview, replacedProps, lights, lampShadows, bounds, center, datum,
      propShadowBounds: knowsPropBounds ? propShadowBounds : undefined }
  } catch (error) {
    surfaces.tracker.disposeAll()
    tracker.disposeAll()
    throw error
  }
}

function stampPropGrass(terrain: TerrainScene, node: PropNode3D, elapsed: number, previous?: THREE.Vector3): void {
  if (!node.visible) return
  const [width, depth] = node.userData.footprintM
  const { x, y, z } = node.position
  terrain.grass?.stamp(x, y, z, elapsed, Math.max(width, depth) * 0.35, previous?.x, previous?.z)
}

function mountStackedFloor({ view, relative }: StackedFloorView3D, active: MountedView, tracker: ResourceTracker,
  quality: ThreeQuality, mode: SurfaceTextureMode) {
  const ghost = relative === 'above'
  const floor = new THREE.Group()
  floor.name = 'stacked-floor-' + relative
  floor.userData.floorId = view.floor.id
  const datum = view.floor.elevationMm / 1000
  floor.position.y = (view.floor.elevationMm - active.view.floor.elevationMm) / 1000
    || (view.floor.index - active.view.floor.index) * 3 || (ghost ? 3 : -3)
  // The builders emit absolute elevations. Rebase once before placing this floor relative to the active datum.
  const content = new THREE.Group()
  content.position.y = -datum
  floor.add(content)
  const terrainProvider = hasNonZeroHeightfield(view.floor.heightfield) ? createTerrainProvider(view) : undefined
  const terrain = buildTerrain(view, active.pack, tracker, mode, false, terrainProvider, 'balanced')
  const architecture = buildArchitecture({ ...view, buildings: [] }, active.pack, tracker, mode, terrainProvider)
  content.add(terrain.group, architecture.group)

  const styled = new WeakSet<THREE.Material>()
  const propVariants = new WeakMap<THREE.Material, THREE.Material>()
  function floorMaterial(source: THREE.Material, prop: boolean): THREE.Material {
    if (styled.has(source)) return source
    const cached = propVariants.get(source)
    if (cached) return cached
    // Hero instances can share a source material across upper and lower floors in this tracker.
    const material = prop ? tracker.trackMaterial(source.clone()) : source
    if (prop) propVariants.set(source, material)
    material.opacity = ghost ? 0.28 : 0.92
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
    if (node instanceof THREE.Light) node.layers.disableAll()
    if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points || node instanceof THREE.Sprite) {
      if (ghost) node.castShadow = false
      node.material = Array.isArray(node.material) ? node.material.map(m => floorMaterial(m, prop)) : floorMaterial(node.material, prop)
    }
    for (const child of node.children) styleObject(child, prop)
  }
  styleObject(content, false)
  for (const prop of view.props) {
    // Context floors are unlit by their own props.
    const node = buildPropNode(prop, view, active.pack, tracker, quality, () => {}, terrainProvider)
    applyBridgeRailPose(node, terrain.bridgeRailPoses.get(prop.id))
    styleObject(node, true)
    // Embedded GLBs and pack models replace their initial representation asynchronously.
    node.addEventListener('childadded', ({ child }) => { if (!tracker.isDisposed()) styleObject(child, true) })
    content.add(node)
  }
  return { floor, applySurface: surfaceVisuals(terrain, architecture.group, view, tracker) }
}

export class SceneweaveThreeEngine {
  private readonly scene = new THREE.Scene()
  private readonly environmentAtlas = new EnvironmentAtlas()
  private readonly tracker = new ResourceTracker()
  private readonly renderer: THREE.WebGLRenderer
  private readonly camera = new THREE.PerspectiveCamera(40, 1, 0.05, 600)
  private readonly controls: OrbitControls
  private readonly browser: Window
  private readonly observer?: ResizeObserver
  private quality: ThreeQuality
  private readonly onSelect?: (hit: SelectedEntity3D | null) => void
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
  private terrainPreview?: ReturnType<typeof createTerrainPreview>
  private selectionEnabled = true
  private press?: { id: number; x: number; y: number }
  private mounted?: MountedView
  /** Can be newer than the geometry after a lightweight host edit. */
  private layerView: WorldViewV2 | null = null
  private readonly layers = new Map<() => void, ThreeLayerHandleV2>()
  private siblingViews: readonly StackedFloorView3D[] = []
  private multiFloorGroup?: { group: THREE.Group; tracker: ResourceTracker; bounds: THREE.Box3; surfaces: ReturnType<typeof surfaceVisuals>[] }
  private targetAtmosphere?: Atmosphere
  private selectedId: string | null = null
  private roofMode: RoofMode = 'exterior'
  private surfaceTextureMode: SurfaceTextureMode
  private preset: CameraPreset = 'overview'
  private windowIntensity = 0
  private pointMultiplier = 1
  private activeLights = 0
  private elapsed = 0
  private fluidElapsed = 0
  private fluidPreview: FluidPreview3D = { paused: false, channel: 'surface' }
  private readonly refraction = new RefractionPass()
  private visualPass?: SceneVisualPass
  private visuals = resolveVisuals({ weather: 'clear' })
  private readonly wind = new THREE.Vector2()
  private rain = 0
  private motes?: SunMotes
  private readonly fluidMeshes = new FluidMeshCache()
  private lastFrame?: number
  private yieldFrames = 0
  private deferUntil = 0
  private paused = false
  private frameId = 0
  private disposed = false

  constructor(private readonly container: HTMLElement, options: EngineOptions = {}) {
    this.quality = options.quality ?? 'balanced'
    this.surfaceTextureMode = options.surfaceTextureMode ?? 'blend-2d'
    this.onSelect = options.onSelect
    this.browser = container.ownerDocument.defaultView ?? window
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' })
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.shadowMap.enabled = true
    // Three.js r187 uses its soft PCF implementation for WebGL shadows.
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    const canvas = this.renderer.domElement
    canvas.style.display = 'block'
    canvas.style.touchAction = 'none'
    container.appendChild(canvas)

    this.controls = new OrbitControls(this.camera, canvas)
    if (THREE.TOUCH) this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN }
    this.controls.enableDamping = true
    this.controls.dampingFactor = 0.085
    this.controls.maxPolarAngle = Math.PI * 0.47
    this.controls.minDistance = 0.55
    this.controls.addEventListener('change', this.clearPlacementPreview)
    this.sun.castShadow = true
    this.sun.shadow.bias = -0.0004
    this.sun.shadow.normalBias = 0.025
    this.sun.shadow.radius = 2.3
    this.scene.fog = this.fog
    this.waterOutline.name = 'water-selection'
    this.waterOutline.visible = false
    this.waterOutline.renderOrder = 4
    this.scene.add(this.sky.dome, this.sun, this.sun.target, this.hemisphere, this.ambient, this.ring,
      this.waterOutline, ...this.weather.map(layer => layer.object))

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
    this.frameId = this.browser.requestAnimationFrame(this.animate)
  }

  /** A slow asset server must not hold the editor behind the loading overlay. */
  async prepareViewModels(view: WorldViewV2, pack: ThreeThemePack): Promise<void> {
    if (this.disposed || view.props.length < largeViewPropCount || !pack.canUseCachedModel) return
    let timer: number | undefined
    const deadline = new Promise<void>(resolve => { timer = this.browser.setTimeout(resolve, 800) })
    try {
      await Promise.race([preloadBuiltinHeroModels(view, pack), deadline])
    } finally {
      this.browser.clearTimeout(timer)
    }
  }

  loadView(view: WorldViewV2, pack: ThreeThemePack): void {
    if (this.disposed) throw new Error('The Three.js engine has been disposed')
    const old = this.layerView
    if (old && this.mounted?.pack === pack && old.audience === view.audience &&
        (old.floor.environmentPaint || view.floor.environmentPaint) &&
        sameJsonValue({ ...old, floor: { ...old.floor, environmentPaint: view.floor.environmentPaint } }, view)) {
      this.mounted.view = this.layerView = view
      this.configurePaint(this.mounted, view.environment)
      this.syncLayers()
      this.renderFrame()
      return
    }
    if (this.mounted?.pack === pack && this.translateOnGround(this.mounted, view)) return
    const next = mountView(view, pack, this.quality, this.surfaceTextureMode, this.fluidMeshes, this.mounted?.surfaces.terrain.naturalPixels)
    this.layerView = view
    this.installView(next)
  }

  /** Only the contact surfaces change on a plan translation. Keep the live
   * GLBs, lights and batched meshes, and refit rails at their new stations. */
  private translateOnGround(m: MountedView, view: WorldViewV2): boolean {
    const old = this.layerView
    if (!old || view.audience !== 'gm' || !view.floor.nature || this.multiFloorGroup ||
        !this.layersPreserveStaticMeshes() ||
        old.props.length !== view.props.length || old.paths.length !== view.paths.length ||
        !sameJsonValue({ ...old, props: view.props, paths: view.paths }, view)) return false
    const moved = view.props.filter((p, i) => !sameJsonValue(p, old.props[i]))
    if (!moved.length && sameJsonValue(old.paths, view.paths)) return false
    const original = new Map(old.props.map(p => [p.id, p]))
    for (const p of moved) {
      const before = original.get(p.id)
      if (!before || !sameJsonValue({ ...before, positionMm: p.positionMm }, p)) return false
    }
    const oldRails = m.surfaces.terrain.bridgeRailPoses
    const reposition = new Set(moved.map(p => p.id))
    this.replaceSurfaces(m, view, this.surfaceTextureMode, () => {
      for (const id of oldRails.keys()) if (!m.surfaces.terrain.bridgeRailPoses.has(id)) reposition.add(id)
      this.finishTranslation(m, view, reposition)
    })
    return true
  }

  private finishTranslation(m: MountedView, view: WorldViewV2, reposition: Set<string>): void {
    const { terrain, terrainProvider } = m.surfaces
    for (const p of view.props) {
      if (!reposition.has(p.id)) continue
      const node = m.props.get(p.id)!
      if (!terrain.bridgeRailPoses.has(p.id)) {
        node.position.set(p.positionMm.x / 1000, p.elevationMm / 1000, p.positionMm.y / 1000)
        if (terrainProvider && !p.roomId) node.position.y += terrainProvider.getGroundHeightAt(node.position.x, node.position.z) - m.datum
        node.rotation.set(0, -THREE.MathUtils.degToRad(p.rotationDeg), 0)
        m.batches.move(node)
      }
      if (m.grassPositions) {
        stampPropGrass(terrain, node, this.elapsed, m.grassPositions.get(p.id))
        m.grassPositions.set(p.id, node.position.clone())
      }
    }
    m.overview?.refit(view.props)
    m.propShadowBounds = undefined
    m.view = this.layerView = view
    m.bounds = playableBounds(view, m.group, terrain)
    m.center.y = (m.bounds.min.y + m.bounds.max.y) / 2
    this.fitSunShadow()
    this.updateCameraRange(m)
    this.rankLights(m)
    this.updateSelectionRing()
    this.syncLayers()
    this.renderFrame()
  }

  registerLayer(factory: ThreeLayerFactoryV2): () => void {
    if (this.disposed) throw new Error('The Three.js engine has been disposed')
    this.invalidateStaticMeshes()
    const handle = factory({
      three: THREE, scene: this.scene, camera: this.camera, renderer: this.renderer, controls: this.controls, view: this.layerView,
      getRoofShelter: () => this.mounted?.surfaces.architecture.roofShelter,
      stampGrass: (x, y, z, radius, fromX, fromZ) => this.mounted?.surfaces.terrain.grass?.stamp(x, y, z, this.elapsed, radius, fromX, fromZ),
    })
    const unregister = () => {
      if (!this.layers.delete(unregister)) return
      this.invalidateStaticMeshes()
      try { handle.dispose() } catch (error) { console.error('Three.js layer disposal failed', error) }
    }
    this.layers.set(unregister, handle)
    try {
      if (this.disposed) throw new Error('The Three.js engine has been disposed')
      if (this.layerView) handle.sync(this.layerView)
    } catch (error) {
      unregister()
      throw error
    }
    return unregister
  }

  private invalidateStaticMeshes(): void {
    this.mounted?.surfaces.wallBatches.invalidateFast()
    this.mounted?.batches.invalidateFast()
  }

  private layersPreserveStaticMeshes(): boolean {
    for (const layer of this.layers.values()) if (layer.preservesStaticMeshes !== true) return false
    return true
  }

  /** Publish a filtered view after a lightweight host edit, preserving the mounted geometry. */
  syncLayerView(view: WorldViewV2): void {
    if (this.disposed) return
    if (!samePlacementScope(this.layerView, view)) {
      this.clearPlacementPreview()
      this.terrainPreview?.clear()
    }
    this.layerView = view
    this.syncLayers()
  }

  private syncLayers(): void {
    const view = this.layerView
    if (view) this.visitLayers(layer => { if (this.layerView === view) layer.sync(view) })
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

  /** Analysis channels are temporary GM tools. Never persist them into the view or a player capture. */
  setFluidPreview(preview: FluidPreview3D): void {
    if (this.disposed) return
    this.fluidPreview = this.mounted?.view.audience === 'gm' ? { ...preview } : { paused: false, channel: 'surface' }
    this.mounted?.surfaces.terrain.setFluidDebug(this.fluidPreview.channel)
    this.mounted?.surfaces.terrain.setFluidDecorations(!this.fluidPreview.hideDecorations)
  }

  setQuality(quality: ThreeQuality): void {
    if (this.disposed || quality === this.quality) return
    const mounted = this.mounted
    const next = mounted && mountView(this.layerView ?? mounted.view, mounted.pack, quality, this.surfaceTextureMode, this.fluidMeshes)
    this.quality = quality
    this.applyQualityBudget()
    if (next) this.installView(next)
  }

  private applyQualityBudget(): void {
    const { shadowSize } = qualityBudgets[this.quality]
    const shadow = this.sun.shadow
    shadow.map?.dispose()
    shadow.map = null
    shadow.mapSize.set(shadowSize, shadowSize)
    shadow.needsUpdate = true
    this.resize()
  }

  private installView(next: MountedView): void {
    this.clearPlacementPreview()
    const { view } = next
    const previous = this.mounted
    if (previous && samePlacementScope(previous.view, view)) this.terrainPreview?.rebind(view, next.surfaces.terrain.group)
    else this.terrainPreview?.clear()
    const grass = next.surfaces.terrain.grass
    if (grass) {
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
    if (previous) {
      this.scene.remove(previous.group)
      previous.surfaces.terrain.grass?.group.removeFromParent()
      previous.batches.dispose()
      previous.overview?.dispose()
      previous.surfaces.wallBatches.dispose()
      previous.surfaces.tracker.disposeAll()
      previous.tracker.disposeAll()
      this.renderer.renderLists.dispose()
    }
    this.mounted = next
    this.scene.add(next.group, next.batches.group, next.surfaces.wallBatches.group)
    if (next.overview) this.scene.add(next.overview.group)
    if (grass) this.scene.add(grass.group)
    if (previous && (!sameFloor || previous.view.audience !== view.audience)) this.siblingViews = []
    this.refreshMultiFloorContext()
    if (!sameFloor) this.setCameraPreset(this.preset)
    else this.updateCameraRange(next)
    next.surfaces.architecture.applyRoofMode(this.roofMode, this.camera.position)
    this.setEnvironment(view.environment)
    this.applyAtmosphere(previous ? 0 : 1)
    this.fitSunShadow()
    this.resizeLightPool(Math.min(next.lights.length, qualityBudgets[this.quality].pointLights))
    this.rankLights(next)
    this.updateSelectionRing()
    this.syncLayers()
    this.renderFrame()
    if (previousSelection && !preserveSelection) this.onSelect?.(null)
  }

  setMultiFloorContext(siblings: readonly StackedFloorView3D[]): void {
    if (this.disposed) return
    if (!siblings.length && !this.siblingViews.length && !this.multiFloorGroup) return
    this.siblingViews = [...siblings]
    const wasStacked = Boolean(this.multiFloorGroup)
    this.refreshMultiFloorContext()
    if (this.mounted) {
      if (wasStacked !== Boolean(this.multiFloorGroup)) this.setCameraPreset(this.preset)
      else this.updateCameraRange(this.mounted)
      this.fitSunShadow()
      if (wasStacked || this.multiFloorGroup) this.syncLayers()
      this.renderFrame()
    }
  }

  private refreshMultiFloorContext(): void {
    if (this.multiFloorGroup) {
      this.multiFloorGroup.group.removeFromParent()
      this.multiFloorGroup.tracker.disposeAll()
      this.multiFloorGroup = undefined
      this.renderer.renderLists.dispose()
    }
    const active = this.mounted
    if (!active) return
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
    const group = new THREE.Group()
    group.name = 'multi-floor-context'
    group.position.y = active.datum
    const tracker = new ResourceTracker()
    try {
      const surfaces = this.siblingViews.map(sibling => {
        const { floor, applySurface } = mountStackedFloor(sibling, active, tracker, this.quality, this.surfaceTextureMode)
        group.add(floor)
        applySurface(this.visuals.surface, this.rain, this.targetAtmosphere?.direction ?? this.sunDirection)
        return applySurface
      })
      this.multiFloorGroup = { group, tracker, surfaces, bounds: new THREE.Box3().setFromObject(group) }
      this.scene.add(group)
      // Let lower rooms show through the display base. The active export geometry stays intact.
      if (this.siblingViews.some(sibling => sibling.relative === 'below')) plinth?.traverse(node => node.layers.disable(0))
    } catch (error) {
      tracker.disposeAll()
      throw error
    }
  }

  private replaceSurfaces(mounted: MountedView, view: WorldViewV2, mode: SurfaceTextureMode, finishTranslation?: () => void): void {
    const next = mountSurfaces(view, mounted.pack, mode, this.quality, this.fluidMeshes, mounted.surfaces.terrain.naturalPixels)
    next.applySurface(this.visuals.surface, this.rain, this.targetAtmosphere?.direction ?? this.sunDirection)
    this.clearPlacementPreview()
    next.architecture.applyRoofMode(this.roofMode, this.camera.position)
    next.architecture.setWindowLighting(this.windowColor, this.windowIntensity)
    next.terrain.setFluidDebug(this.fluidPreview.channel)
    next.terrain.setFluidDecorations(!this.fluidPreview.hideDecorations)
    if (!next.terrain.hasFluidRefraction) this.refraction.release()
    const previous = mounted.surfaces
    const grass = next.terrain.grass
    if (grass) {
      const continuity = keepGrassTrails(mounted.view, view)
      if (continuity) grass.inherit(previous.terrain.grass)
      if (!continuity || !mounted.grassPositions) mounted.grassPositions = new Map([...mounted.props].map(([id, prop]) => [id, prop.position.clone()]))
      this.scene.add(grass.group)
    } else mounted.grassPositions = undefined
    previous.terrain.grass?.group.removeFromParent()
    mounted.group.remove(previous.terrain.group, previous.architecture.group)
    mounted.group.add(next.terrain.group, next.architecture.group)
    previous.wallBatches.dispose()
    this.scene.add(next.wallBatches.group)
    mounted.surfaces = next
    this.terrainPreview?.rebind(view, next.terrain.group)
    mounted.lampShadows?.attach(next.terrain.group)
    mounted.lampShadows?.attach(next.architecture.group)
    let railsMoved = false
    for (const [id, pose] of next.terrain.bridgeRailPoses) {
      const old = previous.terrain.bridgeRailPoses.get(id)
      if (old?.position.equals(pose.position) && old.rotation.equals(pose.rotation)) continue
      const rail = mounted.props.get(id)
      if (!rail) continue
      applyBridgeRailPose(rail, pose)
      mounted.batches.move(rail)
      railsMoved = true
    }
    this.renderer.renderLists.dispose()
    try {
      // On translation the refit must include the moved props and detached rails.
      // Draw their replacements while identical WebGL programs are still referenced.
      if (finishTranslation) finishTranslation()
      else {
        if (railsMoved) mounted.overview?.refit(view.props)
        mounted.bounds = playableBounds(view, mounted.group, next.terrain)
        mounted.center.y = (mounted.bounds.min.y + mounted.bounds.max.y) / 2
      }
    } finally {
      previous.tracker.disposeAll()
    }
  }

  setSurfaceTextureMode(mode: SurfaceTextureMode): void {
    if (this.disposed || mode === this.surfaceTextureMode) return
    const mounted = this.mounted
    if (mounted) this.replaceSurfaces(mounted, this.layerView ?? mounted.view, mode)
    this.surfaceTextureMode = mode
    if (mounted) {
      this.refreshMultiFloorContext()
      this.syncLayers()
      this.renderFrame()
    }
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
    this.renderer.domElement.style.filter = artStyleFilters[style]
  }

  setEnvironment(environment: EnvironmentV2): void {
    this.setArtStyle2D(environment.artStyle2D)
    // Preserve direct environment edits for rebuilds. The host publishes its complete view via syncLayerView.
    if (this.layerView && environment !== this.layerView.environment) this.layerView = { ...this.layerView, environment }
    const mounted = this.mounted
    if (!mounted) return
    const weather = this.configureVisuals(mounted, environment)
    for (const layer of this.weather) layer.configure(weather, this.quality)
    if (mounted.surfaces.stageMode !== (environment.stageMode ?? 'plinth')) {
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
    this.environmentAtlas.update(mounted.view, environment, draft)
    mounted.trees.local = this.environmentAtlas.field
    const field = this.environmentAtlas.field
    if (this.supportsVisualPass() && (SceneVisualPass.needed(this.visuals) || field?.fog || (field?.light && this.visuals.light.lamps))) {
      this.visualPass ??= new SceneVisualPass(this.renderer)
    } else {
      this.visualPass?.dispose()
      this.visualPass = undefined
    }
  }

  private configureVisuals(mounted: MountedView, environment: EnvironmentV2) {
    const previous = this.visuals
    const settings = this.visuals = resolveVisuals(environment)
    const { from, to, t } = daylightTime(environment, settings.light.minute)
    const context = { townSurface: mounted.view.terrainAreas.some(area => area.townSurface) }
    const { lighting, weather } = mounted.pack.getAtmosphere(from, environment.weather, context)
    const supported = this.supportsVisualPass()
    this.configurePaint(mounted, environment)
    this.sun.shadow.intensity = settings.light.shadow / 100
    this.rain = groundRain(environment.weather)
    const sun = mapLight(environment, settings.light)
    mounted.surfaces.applySurface(settings.surface, this.rain, sun)
    this.multiFloorGroup?.surfaces.forEach(apply => apply(settings.surface, this.rain, sun))
    const grass = mounted.view.floor.nature?.enabled === false ? undefined : mounted.view.floor.nature?.grass
    const wind = groundWind(grass, settings.wind)
    this.wind.set(wind.x, wind.y)
    mounted.trees.gust = grass?.gust
    if (settings.wind.motes && !this.motes) {
      this.motes = new SunMotes(this.sun)
      this.scene.add(this.motes.points)
    } else if (!settings.wind.motes && this.motes) {
      this.motes.dispose()
      this.motes = undefined
    }
    this.targetAtmosphere = atmosphereState(lighting, weather, environment, settings, supported)
    if (from !== to && t > 0) {
      const preset = mounted.pack.getAtmosphere(to, environment.weather, context)
      const target = atmosphereState(preset.lighting, preset.weather, environment, settings, supported)
      const current = this.targetAtmosphere
      for (const key of Object.keys(current) as (keyof Atmosphere)[]) {
        const a = current[key], b = target[key]
        if (a instanceof THREE.Color && b instanceof THREE.Color) a.lerp(b, t)
        if (typeof a === 'number' && typeof b === 'number') Object.assign(current, { [key]: THREE.MathUtils.lerp(a, b, t) })
      }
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

  setCameraPreset(preset: CameraPreset): void {
    this.preset = preset
    const mounted = this.mounted
    const waterside = preset === 'waterside' && mounted && !this.multiFloorGroup
      ? frameWaterside(mounted.view, this.camera, mounted.surfaces.terrainProvider) : undefined
    const overview = preset === 'overview' || (preset === 'waterside' && !waterside)
    const bounds = mounted && this.displayBounds(mounted)
    const center = mounted?.center.clone() ?? new THREE.Vector3()
    if (this.multiFloorGroup && bounds && preset !== 'street') bounds.getCenter(center)
    const radius = bounds ? Math.max(1, bounds.getSize(new THREE.Vector3()).length() / 2) : 6
    const halfFov = THREE.MathUtils.degToRad(this.camera.fov / 2)
    const angle = Math.min(halfFov, Math.atan(Math.tan(halfFov) * this.camera.aspect))
    let direction = new THREE.Vector3(0.86, 0.84, 1)
    let distance = radius / Math.sin(angle) * 1.04
    if (overview && mounted && bounds && !this.multiFloorGroup && mounted.view.rooms.some(room => room.frontage)) {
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
    if (mounted) this.updateCameraRange(mounted, distance)
    this.controls.target.copy(center)
    this.camera.position.copy(center).addScaledVector(direction.normalize(), distance)
    this.controls.update()
    this.mounted?.surfaces.architecture.applyRoofMode(this.roofMode, this.camera.position, 0)
  }

  selectEntity(id: string | null): void {
    const mounted = this.mounted
    const prop = id === null ? undefined : mounted?.props.get(id)
    const water = id !== null && mounted?.view.audience === 'gm' &&
      mounted.view.terrainAreas.some(area => area.kind === 'water' && area.id === id)
    const next = prop || water ? id : null
    if (next === this.selectedId) return
    this.selectedId = next
    this.updateSelectionRing()
    this.onSelect?.(prop ? { ...prop.userData.entity } : next === null ? null : { kind: 'terrainArea', id: next })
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
    const mounted = this.updatePointerRay(clientX, clientY)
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

  setTerrainPreview(preview: TerrainPreview3D | null): void {
    const view = this.layerView
    if (!preview || this.disposed || view?.audience !== 'gm' || !this.mounted || !samePlacementScope(view, this.mounted.view)) {
      this.terrainPreview?.clear()
      return
    }
    if (!this.terrainPreview) {
      this.terrainPreview = createTerrainPreview()
      this.scene.add(this.terrainPreview.root)
    }
    this.terrainPreview.update(view, this.mounted.surfaces.terrain.group, preview)
  }

  private readonly clearPlacementPreview = (): void => {
    this.placementPreview?.update(null)
  }

  nudgePropTransform(propId: string, delta: { rotationDeg?: number; elevationMm?: number }): void {
    const mounted = this.mounted
    const prop = mounted?.props.get(propId)
    if (!mounted || !prop) return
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
    if (delta.rotationDeg !== undefined || delta.elevationMm !== undefined) mounted.overview?.invalidate()
    mounted.bounds.expandByObject(prop)
    this.fitSunShadow()
    this.rankLights(mounted)
    this.updateLights()
    this.updateSelectionRing()
  }

  capturePng(): string {
    if (this.disposed) throw new Error('The Three.js engine has been disposed')
    const preview = this.placementPreview?.root
    const sculpt = this.terrainPreview?.root
    const sculptVisible = sculpt?.visible ?? false
    if (sculpt) sculpt.visible = false
    const visible = preview?.visible ?? false
    if (preview) preview.visible = false
    const showRing = this.ring.visible, showWaterOutline = this.waterOutline.visible
    this.ring.visible = this.waterOutline.visible = false
    const terrain = this.mounted?.surfaces.terrain
    try {
      terrain?.setFluidDebug('surface')
      terrain?.setFluidDecorations(true)
      this.renderFrame(false)
      return this.renderer.domElement.toDataURL('image/png')
    } finally {
      terrain?.setFluidDebug(this.fluidPreview.channel)
      terrain?.setFluidDecorations(!this.fluidPreview.hideDecorations)
      this.ring.visible = showRing
      this.waterOutline.visible = showWaterOutline
      if (preview) preview.visible = visible
      if (sculpt) sculpt.visible = sculptVisible
    }
  }

  getExportSceneRoot(): THREE.Object3D | null {
    return this.disposed ? null : (this.mounted?.group ?? null)
  }

  getNaturalGrassPressure(xM: number, zM: number): number {
    return this.mounted?.surfaces.terrain.grass?.pressureAt(xM, zM, this.elapsed) ?? 0
  }

  getRenderMetrics(): RenderMetrics3D {
    const { render, memory } = this.renderer.info
    const pass = this.scene.overrideMaterial ? undefined : this.visualPass
    const fluidSurfaces = this.mounted?.surfaces.terrain.fluidSurfaces.length ?? 0
    return {
      frame: this.disposed ? 0 : render.frame,
      propCount: this.mounted?.props.size ?? 0,
      drawCalls: this.disposed ? 0 : render.calls + this.refraction.calls + (pass?.sceneCalls ?? 0),
      triangles: this.disposed ? 0 : render.triangles + this.refraction.triangles + (pass?.sceneTriangles ?? 0),
      geometries: this.disposed ? 0 : memory.geometries,
      textures: this.disposed ? 0 : memory.textures,
      quality: this.quality,
      ...(fluidSurfaces > 0 && { fluid: { surfaces: fluidSurfaces, elapsed: this.fluidElapsed * (this.visuals.motion.water / 100) } }),
      ...(pass && (this.visuals.air.mist > 0 || this.environmentAtlas.field?.fog) && { volumetricFog: true }),
      ...(this.mounted?.surfaces.terrain.grass && { grass: this.mounted.surfaces.terrain.grass.stats() }),
    }
  }

  getStats() {
    const { triangles, drawCalls } = this.getRenderMetrics()
    const persistent = this.tracker.getStats()
    const props = this.mounted?.tracker.getStats()
    const surfaces = this.mounted?.surfaces.tracker.getStats()
    const siblings = this.multiFloorGroup?.tracker.getStats()
    const propTiers = { A: 0, B: 0, C: 0 }
    for (const prop of this.mounted?.props.values() ?? []) propTiers[prop.userData.entity.tier]++
    return {
      triangles,
      calls: drawCalls,
      tracked: {
        geometries: persistent.geometries + (props?.geometries ?? 0) + (surfaces?.geometries ?? 0) + (siblings?.geometries ?? 0),
        materials: persistent.materials + (props?.materials ?? 0) + (surfaces?.materials ?? 0) + (siblings?.materials ?? 0),
        textures: persistent.textures + (props?.textures ?? 0) + (surfaces?.textures ?? 0) + (siblings?.textures ?? 0),
      },
      propTiers,
      activeLights: this.activeLights,
    }
  }

  resize(): void {
    if (this.disposed) return
    this.clearPlacementPreview()
    const width = Math.max(1, this.container.clientWidth)
    const height = Math.max(1, this.container.clientHeight)
    const ratio = Math.min(this.browser.devicePixelRatio || 1, qualityBudgets[this.quality].pixelRatio)
    if (this.renderer.getPixelRatio() !== ratio) this.renderer.setPixelRatio(ratio)
    this.renderer.setSize(width, height)
    this.camera.aspect = this.container.clientWidth && this.container.clientHeight ? width / height : 1
    this.camera.updateProjectionMatrix()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.browser.cancelAnimationFrame(this.frameId)
    this.observer?.disconnect()
    const canvas = this.renderer.domElement
    canvas.removeEventListener('pointerdown', this.onPointerDown)
    canvas.removeEventListener('pointermove', this.onPointerMove)
    canvas.removeEventListener('pointerup', this.onPointerUp)
    canvas.removeEventListener('pointercancel', this.onPointerCancel)
    for (const unregister of this.layers.keys()) unregister()
    this.layerView = null
    this.controls.removeEventListener('change', this.clearPlacementPreview)
    this.controls.dispose()
    this.multiFloorGroup?.tracker.disposeAll()
    this.multiFloorGroup = undefined
    this.siblingViews = []
    this.resizeLightPool(0)
    this.mounted?.batches.dispose()
    this.mounted?.overview?.dispose()
    this.mounted?.surfaces.wallBatches.dispose()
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
    this.visualPass?.dispose()
    this.visualPass = undefined
    this.motes?.dispose()
    this.motes = undefined
    this.fluidMeshes.clear()
    this.environmentAtlas.dispose()
    this.sun.shadow.dispose()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
    canvas.remove()
  }

  private displayBounds(mounted: MountedView): THREE.Box3 {
    return this.multiFloorGroup ? mounted.bounds.clone().union(this.multiFloorGroup.bounds) : mounted.bounds
  }

  private updateCameraRange(mounted: MountedView, distance = 0): void {
    const span = this.displayBounds(mounted).getSize(new THREE.Vector3()).length()
    this.controls.maxDistance = Math.max(35, span * 4, distance)
    this.camera.far = Math.max(300, span * 8, distance * 2)
    this.camera.updateProjectionMatrix()
  }

  private fitSunShadow(): void {
    const mounted = this.mounted
    if (!mounted) return
    const bounds = this.displayBounds(mounted)
    const center = this.multiFloorGroup ? bounds.getCenter(new THREE.Vector3()) : mounted.center
    const span = bounds.getSize(new THREE.Vector3()).length()
    this.sun.target.position.copy(center)
    this.sun.position.copy(center).addScaledVector(this.sunDirection, Math.max(12, span * 1.25))
    const shadowCamera = this.sun.shadow.camera
    shadowCamera.position.copy(this.sun.position)
    shadowCamera.lookAt(center)
    shadowCamera.updateMatrixWorld(true)
    const lightBounds = bounds.clone().applyMatrix4(shadowCamera.matrixWorldInverse)
    const padding = Math.max(0.32, span * 0.025)
    shadowCamera.left = lightBounds.min.x - padding
    shadowCamera.right = lightBounds.max.x + padding
    shadowCamera.bottom = lightBounds.min.y - padding
    shadowCamera.top = lightBounds.max.y + padding
    shadowCamera.near = Math.max(0.1, -lightBounds.max.z - padding)
    shadowCamera.far = Math.max(shadowCamera.near + 1, -lightBounds.min.z + padding)
    shadowCamera.updateProjectionMatrix()
    this.sunShadowFocus.configure(shadowCamera)
    this.sunShadowReceivers.makeEmpty()
    if (mounted.propShadowBounds && !this.multiFloorGroup && !mounted.surfaces.terrain.grass) {
      this.sunShadowReceivers.copy(bounds).union(mounted.propShadowBounds).expandByScalar(1)
      const apron = mounted.surfaces.terrain.group.children.find(child => child.name === 'distant-landscape')
      if (apron) this.sunShadowReceivers.expandByObject(apron)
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
    const fogFar = this.scene.fog === this.fog && this.layersPreserveStaticMeshes() ? this.fog.far : undefined
    const shadow = this.sun.shadow
    if (this.sunShadowFocus.update(this.camera, shadow.camera, focus, bounds, fogFar)) shadow.needsUpdate = true
    const { left, right, top, bottom, near, far } = shadow.camera
    const texel = Math.max(right - left, top - bottom) / shadow.mapSize.x
    // A fixed fraction of a kilometre-wide map lifts a trunk off its shadow.
    shadow.bias = focus ? -Math.min(0.0004, (0.014 + texel * 0.28) / (far - near)) : -0.0004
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

  private rankLights({ lights }: MountedView): void {
    this.rankedCameraPosition.copy(this.camera.position)
    if (lights.length <= this.pointPool.length) return
    for (const source of lights) {
      source.parent.localToWorld(this.lightPosition.copy(source.offset))
      const distanceSq = this.lightPosition.distanceToSquared(this.camera.position)
      source.rank = source.settings.intensity / (1 + distanceSq / Math.max(4, source.settings.distance ** 2))
    }
    lights.sort((a, b) => b.rank - a.rank)
  }

  private updateLights(): void {
    const mounted = this.mounted
    this.activeLights = 0
    if (!mounted) return
    if (this.camera.position.distanceToSquared(this.rankedCameraPosition) > 0.01) this.rankLights(mounted)
    for (const [index, light] of this.pointPool.entries()) {
      const source = mounted.lights[index]
      source.parent.localToWorld(light.position.copy(source.offset))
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

  private applyAtmosphere(blend: number): void {
    const state = this.targetAtmosphere
    if (!state) return
    const ease = (from: number, to: number) => THREE.MathUtils.lerp(from, to, blend)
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
    if (this.sunDirection.distanceToSquared(state.direction) > 0.00000001) {
      this.sunOrientation.setFromUnitVectors(new THREE.Vector3(0, 1, 0), this.sunDirection)
      this.sunTarget.setFromUnitVectors(new THREE.Vector3(0, 1, 0), state.direction)
      this.sunDirection.set(0, 1, 0).applyQuaternion(this.sunOrientation.slerp(this.sunTarget, blend))
      this.fitSunShadow()
    }
    this.hemisphere.color.lerp(state.hemiSky, blend)
    this.hemisphere.groundColor.lerp(state.hemiGround, blend)
    this.hemisphere.intensity = ease(this.hemisphere.intensity, state.hemiIntensity)
    this.ambient.color.lerp(state.ambientColor, blend)
    this.ambient.intensity = ease(this.ambient.intensity, state.ambientIntensity)
    this.renderer.toneMappingExposure = ease(this.renderer.toneMappingExposure, state.exposure)
    this.windowColor.lerp(state.windowColor, blend)
    this.windowIntensity = ease(this.windowIntensity, state.windowIntensity)
    this.mounted?.surfaces.architecture.setWindowLighting(this.windowColor, this.windowIntensity)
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

  private renderFrame(batch = true, weatherBlend = 0): void {
    if (this.disposed) return
    this.updateLights()
    this.sky.dome.position.copy(this.camera.position)
    const { scene, camera, renderer } = this
    // A distant orbit camera can otherwise put the entire map beyond the theme's
    // visibility limit. Keep intentional close-up, walk and director fog in metres.
    const distance = this.controls.enabled ? camera.position.distanceTo(this.controls.target) : 0
    const pullback = Math.max(0, distance - this.fogFar * 0.4)
    this.fog.near = this.fogNear + pullback * this.fogClarity
    this.fog.far = this.fogFar + pullback * (1 + this.fogClarity)
    if (!this.mounted) {
      renderer.render(scene, camera)
      return
    }
    const { tracker, replacedProps, batches, overview, surfaces, view, trees } = this.mounted
    // Natural floors share a breeze by default. Keep legacy animation on floors without grass.
    const { strength, angle, sway, motes } = this.visuals.wind
    this.mounted.treeShadow.update(this.visuals.light.canopy, this.sunDirection, this.wind, sway, this.elapsed, this.environmentAtlas)
    const breeze = surfaces.terrain.grass || strength !== 100 || angle || sway || motes ? this.wind : undefined
    for (const layer of this.weather) layer.update(this.elapsed, weatherBlend, this.mounted.bounds, surfaces.architecture.roofShelter, breeze)
    // Terrain layers are sometimes only 2 mm apart. Give the depth buffer enough
    // precision from above without moving the near plane through any playable floor.
    const top = Math.max(this.mounted.bounds.max.y, this.multiFloorGroup?.bounds.max.y ?? -Infinity)
    const clearance = this.controls.enabled ? camera.position.y - top : 0
    const near = THREE.MathUtils.clamp(Math.min(clearance, pullback) * 0.12, 0.05, camera.far * 0.05)
    if (camera.near !== near) {
      camera.near = near
      camera.updateProjectionMatrix()
    }
    this.updateSunShadowFocus(batch, this.mounted)
    const autoUpdate = scene.matrixWorldAutoUpdate
    const { terrain } = surfaces
    const grass = terrain.grass
    if (grass && this.mounted.grassPositions) {
      for (const [id, prop] of this.mounted.props) {
        const previous = this.mounted.grassPositions.get(id)
        if (!previous || previous.x === prop.position.x && previous.z === prop.position.z) continue
        stampPropGrass(terrain, prop, this.elapsed, previous)
        previous.copy(prop.position)
      }
      grass.update(camera, this.elapsed, this.wind, this.environmentAtlas)
    }
    this.motes?.update(this.mounted.bounds, this.mounted.datum, this.wind, this.elapsed, this.visuals.wind.motes)
    const renderTerrain = () => {
      if (!terrain.hasFluidRefraction) {
        renderer.render(scene, camera)
        return
      }
      // A screen-space offset must never sample behind a cover or into another floor.
      const enabled = !scene.overrideMaterial && !this.multiFloorGroup && !view.privacyMasks.length
      this.refraction.render(renderer, scene, camera, terrain, enabled,
        [this.ring, this.waterOutline, this.placementPreview?.root, this.terrainPreview?.root, this.weather[0].object, this.weather[1].object, grass?.group, this.motes?.points])
    }
    const pass = scene.overrideMaterial ? undefined : this.visualPass
    const { bounds, datum } = this.mounted
    const render = pass ? () => pass.render(renderer, camera, {
      bounds, datum, atlas: this.environmentAtlas, color: this.fog.color, density: this.targetAtmosphere?.fogDensity ?? 1,
      elapsed: this.elapsed, quality: this.quality, sun: this.sun, settings: this.visuals, wind: breeze,
      grassAngle: view.floor.nature?.enabled === false ? undefined : view.floor.nature?.grass.windAngleDeg,
      focusDistance: Math.max(0.1, camera.position.distanceTo(this.controls.target)),
      allowNeighbourSamples: view.audience === 'gm' || (!view.privacyMasks.length && !this.siblingViews.some(s => s.view.privacyMasks.length)),
    }, renderTerrain) : renderTerrain
    if (terrain.fluidSurfaces.length) {
      terrain.animate(this.fluidElapsed * (this.visuals.motion.water / 100), this.rain > 0)
      terrain.setFluidSky(this.sky.uniformColors.skyTop.value, this.sky.uniformColors.skyHorizon.value, breeze, this.environmentAtlas)
    }
    if (!batch || scene.overrideMaterial || renderer.sortObjects === false) {
      const visible = batches.group.visible
      batches.group.visible = false
      try { trees.render(batches, camera, this.wind, this.visuals.wind.sway, this.elapsed, render) } finally { batches.group.visible = visible }
      return
    }
    // An unfurnished street can already contain hundreds of walls and windows.
    const largeProps = this.mounted.props.size >= largeViewPropCount
    const reusable = autoUpdate && (largeProps || surfaces.wallBatches.hasFastCandidates) && this.layersPreserveStaticMeshes()
    const stable = reusable && largeProps
    const draw = () => {
      if (autoUpdate) scene.updateMatrixWorld()
      scene.matrixWorldAutoUpdate = false
      try {
        surfaces.wallBatches.render(stable ? render : () => batches.render(render), true, reusable,
          reusable ? { camera, viewportHeight: renderer.domElement.height } : undefined)
      } finally {
        scene.matrixWorldAutoUpdate = autoUpdate
      }
    }
    // A full-map overview may be the first frame. Avoid building the detailed batches until needed.
    // A preset only positions the camera. Zooming out from a street should
    // recover the same overview as zooming in from the full map.
    const distant = stable && !this.multiFloorGroup && this.controls.enabled
      && overview?.renderIfDistant(camera, renderer.domElement.height, () => {
        const visible = batches.group.visible
        batches.group.visible = false
        try { draw() } finally { batches.group.visible = visible }
      })
    if (!distant) trees.render(batches, camera, this.wind, this.visuals.wind.sway, this.elapsed, () => {
      if (stable) batches.renderStable(draw)
      else draw()
    })
    // Retire old meshes only after rebuilding the proxies and restoring the full floor.
    if (replacedProps.length) tracker.disposeDetached(replacedProps.splice(0), scene)
  }

  setPaused(paused: boolean): void {
    if (this.disposed || this.paused === paused) return
    this.paused = paused
    if (paused) {
      this.browser.cancelAnimationFrame(this.frameId)
      this.frameId = 0
    } else {
      this.lastFrame = undefined
      this.yieldFrames = 0
      this.deferUntil = 0
      this.frameId = this.browser.requestAnimationFrame(this.animate)
    }
  }

  private readonly animate = (now: number): void => {
    if (this.disposed || this.paused) return
    this.frameId = this.browser.requestAnimationFrame(this.animate)
    if (this.yieldFrames > 0 || now < this.deferUntil) {
      if (this.yieldFrames > 0) this.yieldFrames--
      this.lastFrame = now
      return
    }
    const gap = this.lastFrame === undefined ? 0 : now - this.lastFrame
    if (gap >= 200) {
      // Yield between very slow GPU frames so input, DOM layout and compositor commits are not starved.
      this.yieldFrames = 3
      this.deferUntil = now + Math.min(400, Math.max(120, Math.round(gap * 0.35)))
      this.lastFrame = now
      return
    }
    const dt = this.lastFrame === undefined ? 1 / 60 : Math.min(0.1, gap / 1000)
    this.lastFrame = now
    this.elapsed += dt
    if (!this.fluidPreview.paused) this.fluidElapsed += dt
    this.controls.update(dt)
    this.applyAtmosphere(1 - Math.exp(-dt * 4.5))
    if (this.mounted) {
      const { surfaces, props } = this.mounted
      surfaces.architecture.applyRoofMode(this.roofMode, this.camera.position, 1 - Math.exp(-dt * 13))
      const rate = this.visuals.motion.props / 100
      for (const node of props.values()) {
        for (const animate of node.userData.animators) animate(this.elapsed * rate, dt * rate)
      }
    }
    this.visitLayers(layer => layer.update?.(dt, this.elapsed))
    this.renderFrame(true, 1 - Math.exp(-dt * 5))
  }

  private updatePointerRay(clientX: number, clientY: number): MountedView | undefined {
    const mounted = this.mounted
    if (this.disposed || !mounted || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    this.pointer.set((clientX - rect.left) / rect.width * 2 - 1, 1 - (clientY - rect.top) / rect.height * 2)
    this.camera.updateMatrixWorld()
    mounted.group.updateWorldMatrix(true, true)
    this.raycaster.setFromCamera(this.pointer, this.camera)
    return mounted
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!this.selectionEnabled || !event.isPrimary) this.press = undefined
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
    const mounted = this.updatePointerRay(event.clientX, event.clientY)
    if (!mounted) return
    let selected: string | null = null
    for (const { object } of this.raycaster.intersectObject(mounted.group)) {
      let hit: PropEntity3D | undefined
      const waterId = mounted.view.audience === 'gm' ? object.userData.fluidAreaId : undefined
      let visible = object.name !== 'window-pane' && (object.name !== 'water-surface' || Boolean(waterId)) && object.name !== 'shallow-water-rim'
      for (let node: THREE.Object3D | null = object; node && visible; node = node.parent) {
        visible = node.visible && !node.userData.ignorePlacement && node.name !== 'gm-privacy-overlay'
        if (node.parent === mounted.group) hit = node.userData.entity as PropEntity3D | undefined
      }
      if (!visible) continue
      selected = hit?.id ?? waterId ?? null
      break
    }
    this.selectEntity(selected)
  }
}
