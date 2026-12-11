import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { ArtStyle2D, AtmosphereLightingPreset, BuiltPropLight, EnvironmentV2, RoofMode, WeatherPreset, WorldViewV2 } from '@sceneweave/core'
import { createTerrainProvider, hasNonZeroHeightfield, type TerrainProviderV2 } from '@sceneweave/terrain'
import { buildArchitecture } from './architecture.js'
import type { ArchitectureScene, ThreeThemePack } from './architecture.js'
import { buildPropNode } from './prop-adapter.js'
import type { PropEntity3D, PropNode3D, ThreeQuality } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { StaticPropBatches } from './static-prop-batches.js'
import { buildTerrain } from './terrain.js'
import type { TerrainScene } from './terrain.js'

export type { ThreeQuality } from './prop-adapter.js'
export interface RenderMetrics3D {
  drawCalls: number
  triangles: number
  geometries: number
  textures: number
  quality: ThreeQuality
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
}

export interface ThreeLayerHandleV2 {
  sync(view: WorldViewV2): void
  /** Seconds since the previous animation frame and total simulated seconds. */
  update?(dt: number, elapsed: number): void
  /** Detach the layer's objects and release its resources. */
  dispose(): void
}

export type ThreeLayerFactoryV2 = (context: ThreeLayerContextV2) => ThreeLayerHandleV2

export type SelectedEntity3D = PropEntity3D
/** Each sibling is a floor view already filtered for the active audience. */
export interface StackedFloorView3D {
  view: WorldViewV2
  relative: 'below' | 'above'
}

export type SurfaceTextureMode = 'blend-2d' | 'pure-3d'

const artStyleFilters: Record<ArtStyle2D, string> = {
  original: '',
  handDrawn: 'contrast(1.06) saturate(1.05) sepia(0.08)',
  tea: 'sepia(0.36) saturate(0.84) contrast(1.04) brightness(0.97)',
  lineArt: 'grayscale(0.86) contrast(1.26) brightness(1.08)',
}

type CameraPreset = 'overview' | 'tactical' | 'street'
interface EngineOptions {
  quality?: ThreeQuality
  surfaceTextureMode?: SurfaceTextureMode
  onSelect?: (hit: SelectedEntity3D | null) => void
}

type Atmosphere = ReturnType<typeof atmosphereState>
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
  rank: number
}
interface MountedSurfaces {
  tracker: ResourceTracker
  architecture: ArchitectureScene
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
  batches: StaticPropBatches
  replacedProps: THREE.Object3D[]
  lights: LightSource[]
  bounds: THREE.Box3
  center: THREE.Vector3
  datum: number
}

function atmosphereState(lighting: AtmosphereLightingPreset, weather: WeatherPreset, environment: EnvironmentV2) {
  const direction = new THREE.Vector3(...lighting.sunPosition)
  if (direction.lengthSq() === 0) direction.set(0, 1, 0)
  direction.normalize()
  if (environment.timeOfDay !== 'night' && environment.sunElevationDeg > 0) {
    const azimuth = THREE.MathUtils.degToRad(environment.sunAzimuthDeg)
    const elevation = THREE.MathUtils.degToRad(Math.min(88, environment.sunElevationDeg))
    direction.set(Math.sin(azimuth) * Math.cos(elevation), Math.sin(elevation), -Math.cos(azimuth) * Math.cos(elevation))
  }
  const density = Math.max(0.01, weather.fogDensityMultiplier)
  const fogNear = lighting.fogNearM / density
  return {
    skyTop: new THREE.Color(lighting.skyTop),
    skyHorizon: new THREE.Color(lighting.skyHorizon),
    skyBottom: new THREE.Color(lighting.skyBottom),
    fogColor: new THREE.Color(lighting.fogColor),
    fogNear,
    fogFar: Math.max(fogNear + 0.1, lighting.fogFarM / density),
    sunColor: new THREE.Color(lighting.sunColor),
    sunIntensity: lighting.sunIntensity * weather.sunMultiplier,
    direction,
    hemiSky: new THREE.Color(lighting.hemiSkyColor),
    hemiGround: new THREE.Color(lighting.hemiGroundColor),
    hemiIntensity: lighting.hemiIntensity,
    ambientColor: new THREE.Color(lighting.ambientColor),
    ambientIntensity: lighting.ambientIntensity,
    exposure: lighting.exposure,
    windowColor: new THREE.Color(lighting.windowEmissiveColor),
    windowIntensity: lighting.windowEmissiveIntensity,
    pointMultiplier: lighting.pointLightMultiplier,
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
      : new THREE.Points(geometry, new THREE.PointsMaterial({ ...settings, size: 0.095, map: snowTexture() }))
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
      for (let i = 0; i < this.seeds.length; i++) this.seeds[i] = Math.random()
      const geometry = this.object.geometry
      geometry.dispose() // Release any GPU allocation for the old attribute before growing it.
      geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage))
    }
    this.count = count
    this.object.geometry.setDrawRange(0, count * stride / 3)
    this.color.set(preset.particleColor)
    this.targetOpacity = this.kind === 'rain' ? 0.38 : 0.76
  }

  update(elapsed: number, blend: number, bounds: THREE.Box3): void {
    const { object } = this
    const material = object.material
    material.opacity = THREE.MathUtils.lerp(material.opacity, this.targetOpacity, blend)
    material.color.lerp(this.color, blend)
    object.visible = this.count > 0 && material.opacity > 0.005
    if (!object.visible) return

    const rain = this.kind === 'rain'
    const width = Math.max(12, (bounds.max.x - bounds.min.x) * 1.22)
    const depth = Math.max(12, (bounds.max.z - bounds.min.z) * 1.22)
    const height = Math.max(7, bounds.max.y - bounds.min.y + 4)
    const left = (bounds.max.x + bounds.min.x - width) / 2
    const back = (bounds.max.z + bounds.min.z - depth) / 2
    const fract = (value: number) => value - Math.floor(value)
    const stride = rain ? 6 : 3
    for (let i = 0; i < this.count; i++) {
      const [px, py, pz] = [this.seeds[i * 3], this.seeds[i * 3 + 1], this.seeds[i * 3 + 2]]
      const speed = rain ? 5.5 + px * 2.6 : 0.55 + pz * 0.8
      const drift = rain ? elapsed * 0.96 : elapsed * 0.48 + Math.sin(elapsed * 0.9 + py * 45) * 0.48
      const x = left + fract(px + drift / width) * width
      const z = back + fract(pz + elapsed * 0.22 / depth) * depth
      const y = bounds.min.y + fract(py - elapsed * speed / height) * height
      const at = i * stride
      this.positions[at] = x
      this.positions[at + 1] = y
      this.positions[at + 2] = z
      if (rain) {
        this.positions[at + 3] = x - 0.047
        this.positions[at + 4] = y + 0.28 + px * 0.13
        this.positions[at + 5] = z - 0.012
      }
    }
    object.geometry.getAttribute('position').needsUpdate = true
  }
}

function mountSurfaces(view: WorldViewV2, pack: ThreeThemePack, mode: SurfaceTextureMode): MountedSurfaces {
  const tracker = new ResourceTracker()
  try {
    const terrainProvider = hasNonZeroHeightfield(view.floor.heightfield) ? createTerrainProvider(view) : undefined
    const terrain = buildTerrain(view, pack, tracker, mode, true, terrainProvider)
    const architecture = buildArchitecture(view, pack, tracker, mode, terrainProvider)
    return { tracker, terrain, architecture, terrainProvider, stageMode: view.environment.stageMode ?? 'plinth' }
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

function mountView(view: WorldViewV2, pack: ThreeThemePack, quality: ThreeQuality, mode: SurfaceTextureMode): MountedView {
  const surfaces = mountSurfaces(view, pack, mode)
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
    const replacedProps: THREE.Object3D[] = []
    const onReplaced = (object: THREE.Object3D) => { replacedProps.push(object) }
    for (const prop of view.props) {
      const node = buildPropNode(prop, view, pack, tracker, quality, addLight, surfaces.terrainProvider, onReplaced)
      // Legacy pack meshes can contain native lights. Anchor them to the prop so a later model swap preserves their offsets.
      for (const light of node.getObjectsByProperty('isPointLight', true) as THREE.PointLight[]) {
        const offset = node.worldToLocal(light.getWorldPosition(new THREE.Vector3()))
        collect(node, offset, light, Number(light.userData.flicker) || 0)
        for (const child of [...light.children]) light.parent?.attach(child)
        light.removeFromParent()
        light.dispose()
      }
      props.set(prop.id, node)
      group.add(node)
    }
    for (const light of view.lights) {
      addLight(group, { x: light.positionMm.x / 1000, y: light.elevationMm / 1000, z: light.positionMm.y / 1000,
        color: light.color, intensity: light.intensity, distance: light.radiusMm / 1000, flicker: light.flicker })
    }
    const { x, y, width, height } = view.boundsMm
    const datum = view.floor.elevationMm / 1000
    const bounds = playableBounds(view, group, surfaces.terrain)
    const center = new THREE.Vector3((x + width / 2) / 1000, (bounds.min.y + bounds.max.y) / 2, (y + height / 2) / 1000)
    return { group, tracker, view, surfaces, pack, props, batches: new StaticPropBatches(group, props), replacedProps, lights, bounds, center, datum }
  } catch (error) {
    surfaces.tracker.disposeAll()
    tracker.disposeAll()
    throw error
  }
}

function mountStackedFloor({ view, relative }: StackedFloorView3D, active: MountedView, tracker: ResourceTracker,
  quality: ThreeQuality, mode: SurfaceTextureMode): THREE.Group {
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
  const terrain = buildTerrain(view, active.pack, tracker, mode, false, terrainProvider)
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
    styleObject(node, true)
    // Embedded GLBs and pack models replace their initial representation asynchronously.
    node.addEventListener('childadded', ({ child }) => { if (!tracker.isDisposed()) styleObject(child, true) })
    content.add(node)
  }
  return floor
}

export class SceneweaveThreeEngine {
  private readonly scene = new THREE.Scene()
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
  private readonly sunDirection = new THREE.Vector3(-0.5, 1, 0.46).normalize()
  private readonly sunTarget = new THREE.Quaternion()
  private readonly sunOrientation = new THREE.Quaternion()
  private readonly windowColor = new THREE.Color('#ffd294')
  private readonly weather = [new WeatherLayer('rain', this.tracker), new WeatherLayer('snow', this.tracker)]
  private readonly ring = selectionRing(this.tracker)
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointer = new THREE.Vector2()
  private press?: { id: number; x: number; y: number }
  private mounted?: MountedView
  /** Can be newer than the geometry after a lightweight host edit. */
  private layerView: WorldViewV2 | null = null
  private readonly layers = new Map<() => void, ThreeLayerHandleV2>()
  private siblingViews: readonly StackedFloorView3D[] = []
  private multiFloorGroup?: { group: THREE.Group; tracker: ResourceTracker; bounds: THREE.Box3 }
  private targetAtmosphere?: Atmosphere
  private selectedId: string | null = null
  private roofMode: RoofMode = 'exterior'
  private surfaceTextureMode: SurfaceTextureMode
  private preset: CameraPreset = 'overview'
  private windowIntensity = 0
  private pointMultiplier = 1
  private activeLights = 0
  private elapsed = 0
  private lastFrame?: number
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
    this.sun.castShadow = true
    this.sun.shadow.bias = -0.0004
    this.sun.shadow.normalBias = 0.025
    this.sun.shadow.radius = 2.3
    this.scene.fog = this.fog
    this.scene.add(this.sky.dome, this.sun, this.sun.target, this.hemisphere, this.ambient, this.ring,
      ...this.weather.map(layer => layer.object))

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

  loadView(view: WorldViewV2, pack: ThreeThemePack): void {
    if (this.disposed) throw new Error('The Three.js engine has been disposed')
    const next = mountView(view, pack, this.quality, this.surfaceTextureMode)
    this.layerView = view
    this.installView(next)
  }

  registerLayer(factory: ThreeLayerFactoryV2): () => void {
    if (this.disposed) throw new Error('The Three.js engine has been disposed')
    const handle = factory({ three: THREE, scene: this.scene, camera: this.camera, renderer: this.renderer, controls: this.controls, view: this.layerView })
    const unregister = () => {
      if (!this.layers.delete(unregister)) return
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

  /** Publish a filtered view after a lightweight host edit, preserving the mounted geometry. */
  syncLayerView(view: WorldViewV2): void {
    if (this.disposed) return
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

  setQuality(quality: ThreeQuality): void {
    if (this.disposed || quality === this.quality) return
    const mounted = this.mounted
    const next = mounted && mountView(this.layerView ?? mounted.view, mounted.pack, quality, this.surfaceTextureMode)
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
    const { view } = next
    const previous = this.mounted
    const sameFloor = previous?.view.sourceId === view.sourceId && previous.view.floor.id === view.floor.id
    const previousSelection = this.selectedId
    const preserveSelection = sameFloor && previousSelection !== null && next.props.has(previousSelection)
    if (!preserveSelection) this.selectedId = null
    if (previous) {
      this.scene.remove(previous.group)
      previous.batches.dispose()
      previous.surfaces.tracker.disposeAll()
      previous.tracker.disposeAll()
      this.renderer.renderLists.dispose()
    }
    this.mounted = next
    this.scene.add(next.group, next.batches.group)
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
      for (const sibling of this.siblingViews) group.add(mountStackedFloor(sibling, active, tracker, this.quality, this.surfaceTextureMode))
      this.multiFloorGroup = { group, tracker, bounds: new THREE.Box3().setFromObject(group) }
      this.scene.add(group)
      // Let lower rooms show through the display base. The active export geometry stays intact.
      if (this.siblingViews.some(sibling => sibling.relative === 'below')) plinth?.traverse(node => node.layers.disable(0))
    } catch (error) {
      tracker.disposeAll()
      throw error
    }
  }

  private replaceSurfaces(mounted: MountedView, view: WorldViewV2, mode: SurfaceTextureMode): void {
    const next = mountSurfaces(view, mounted.pack, mode)
    next.architecture.applyRoofMode(this.roofMode, this.camera.position)
    next.architecture.setWindowLighting(this.windowColor, this.windowIntensity)
    next.terrain.animate(this.elapsed)
    const previous = mounted.surfaces
    mounted.group.remove(previous.terrain.group, previous.architecture.group)
    mounted.group.add(next.terrain.group, next.architecture.group)
    mounted.surfaces = next
    mounted.bounds = playableBounds(view, mounted.group, next.terrain)
    mounted.center.y = (mounted.bounds.min.y + mounted.bounds.max.y) / 2
    previous.tracker.disposeAll()
    this.renderer.renderLists.dispose()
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
    if (changed && this.mounted) this.syncLayers()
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
    const { lighting, weather } = mounted.pack.getAtmosphere(environment.timeOfDay, environment.weather)
    this.targetAtmosphere = atmosphereState(lighting, weather, environment)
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

  setCameraPreset(preset: CameraPreset): void {
    this.preset = preset
    const mounted = this.mounted
    const bounds = mounted && this.displayBounds(mounted)
    const center = mounted?.center.clone() ?? new THREE.Vector3()
    if (this.multiFloorGroup && bounds && preset !== 'street') bounds.getCenter(center)
    const radius = bounds ? Math.max(1, bounds.getSize(new THREE.Vector3()).length() / 2) : 6
    const halfFov = THREE.MathUtils.degToRad(this.camera.fov / 2)
    const angle = Math.min(halfFov, Math.atan(Math.tan(halfFov) * this.camera.aspect))
    let direction = new THREE.Vector3(0.86, 0.84, 1)
    let distance = radius / Math.sin(angle) * 1.04
    if (preset === 'tactical') direction = new THREE.Vector3(0.16, 1.55, 0.25)
    if (preset === 'street') {
      direction = new THREE.Vector3(0.65, 0.21, 1)
      center.y = (mounted?.datum ?? 0) + 1.15
      distance = THREE.MathUtils.clamp(radius * 0.72, 4, 20)
    }
    if (mounted) this.updateCameraRange(mounted, distance)
    this.controls.target.copy(center)
    this.camera.position.copy(center).addScaledVector(direction.normalize(), distance)
    this.controls.update()
    this.mounted?.surfaces.architecture.applyRoofMode(this.roofMode, this.camera.position, 0)
  }

  selectEntity(id: string | null): void {
    const prop = id === null ? undefined : this.mounted?.props.get(id)
    const next = prop?.userData.entity.id ?? null
    if (next === this.selectedId) return
    this.selectedId = next
    this.updateSelectionRing()
    this.onSelect?.(prop ? { ...prop.userData.entity } : null)
  }

  nudgePropTransform(propId: string, delta: { rotationDeg?: number; elevationMm?: number }): void {
    const mounted = this.mounted
    const prop = mounted?.props.get(propId)
    if (!mounted || !prop) return
    if (delta.rotationDeg !== undefined && Number.isFinite(delta.rotationDeg)) prop.rotation.y -= THREE.MathUtils.degToRad(delta.rotationDeg)
    if (delta.elevationMm !== undefined && Number.isFinite(delta.elevationMm)) prop.position.y += delta.elevationMm / 1000
    mounted.bounds.expandByObject(prop)
    this.fitSunShadow()
    this.rankLights(mounted)
    this.updateLights()
    this.updateSelectionRing()
  }

  capturePng(): string {
    if (this.disposed) throw new Error('The Three.js engine has been disposed')
    this.renderFrame()
    return this.renderer.domElement.toDataURL('image/png')
  }

  getExportSceneRoot(): THREE.Object3D | null {
    return this.disposed ? null : (this.mounted?.group ?? null)
  }

  getRenderMetrics(): RenderMetrics3D {
    const { render, memory } = this.renderer.info
    return {
      drawCalls: this.disposed ? 0 : render.calls,
      triangles: this.disposed ? 0 : render.triangles,
      geometries: this.disposed ? 0 : memory.geometries,
      textures: this.disposed ? 0 : memory.textures,
      quality: this.quality,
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
    this.controls.dispose()
    this.multiFloorGroup?.tracker.disposeAll()
    this.multiFloorGroup = undefined
    this.siblingViews = []
    this.resizeLightPool(0)
    this.mounted?.batches.dispose()
    this.scene.clear()
    this.mounted?.surfaces.tracker.disposeAll()
    this.mounted?.tracker.disposeAll()
    this.mounted = undefined
    this.targetAtmosphere = undefined
    this.selectedId = null
    this.activeLights = 0
    this.tracker.disposeAll()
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
      light.color.copy(source.settings.color)
      light.distance = source.settings.distance
      light.decay = source.settings.decay
      const phase = source.phase
      const flicker = Math.min(1, source.flicker) * (0.65 * Math.sin(this.elapsed * 7.4 + phase) + 0.35 * Math.sin(this.elapsed * 13.1 + phase * 2.1))
      light.intensity = source.settings.intensity * this.pointMultiplier * (1 + flicker)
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
    this.fog.near = ease(this.fog.near, state.fogNear)
    this.fog.far = ease(this.fog.far, state.fogFar)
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
    if (!selected) return
    const [width, depth] = selected.userData.footprintM
    this.ring.position.copy(selected.position)
    this.ring.position.y += 0.024
    this.ring.rotation.set(-Math.PI / 2, selected.rotation.y, 0, 'YXZ')
    this.ring.scale.set(width / 2 + 0.14, depth / 2 + 0.14, 1)
  }

  private renderFrame(): void {
    if (this.disposed) return
    this.updateLights()
    this.sky.dome.position.copy(this.camera.position)
    const { scene, camera, renderer } = this
    if (!this.mounted) {
      renderer.render(scene, camera)
      return
    }
    const { tracker, replacedProps, batches } = this.mounted
    const autoUpdate = scene.matrixWorldAutoUpdate
    if (autoUpdate) scene.updateMatrixWorld()
    scene.matrixWorldAutoUpdate = false
    try {
      batches.render(() => {
        if (replacedProps.length) tracker.disposeDetached(replacedProps.splice(0), scene)
        renderer.render(scene, camera)
      })
    } finally {
      scene.matrixWorldAutoUpdate = autoUpdate
    }
  }

  private readonly animate = (now: number): void => {
    if (this.disposed) return
    this.frameId = this.browser.requestAnimationFrame(this.animate)
    const dt = this.lastFrame === undefined ? 1 / 60 : Math.min(0.1, (now - this.lastFrame) / 1000)
    this.lastFrame = now
    this.elapsed += dt
    this.controls.update(dt)
    this.applyAtmosphere(1 - Math.exp(-dt * 4.5))
    if (this.mounted) {
      const { surfaces, bounds, props } = this.mounted
      surfaces.architecture.applyRoofMode(this.roofMode, this.camera.position, 1 - Math.exp(-dt * 13))
      surfaces.terrain.animate(this.elapsed)
      for (const node of props.values()) {
        for (const animate of node.userData.animators) animate(this.elapsed, dt)
      }
      for (const layer of this.weather) layer.update(this.elapsed, 1 - Math.exp(-dt * 5), bounds)
    }
    this.visitLayers(layer => layer.update?.(dt, this.elapsed))
    this.renderFrame()
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (!event.isPrimary) this.press = undefined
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
    if (!press || press.id !== event.pointerId || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5 || !this.mounted) return
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    this.pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2)
    this.camera.updateMatrixWorld()
    this.mounted.group.updateWorldMatrix(true, true)
    this.raycaster.setFromCamera(this.pointer, this.camera)
    let selected: string | null = null
    for (const { object } of this.raycaster.intersectObject(this.mounted.group)) {
      let hit: PropEntity3D | undefined
      let visible = object.name !== 'window-pane' && object.name !== 'water-surface' && object.name !== 'shallow-water-rim'
      for (let node: THREE.Object3D | null = object; node && visible; node = node.parent) {
        visible = node.visible && node.name !== 'gm-privacy-overlay'
        if (node.parent === this.mounted.group) hit = node.userData.entity as PropEntity3D | undefined
      }
      if (!visible) continue
      selected = hit?.id ?? null
      break
    }
    this.selectEntity(selected)
  }
}
