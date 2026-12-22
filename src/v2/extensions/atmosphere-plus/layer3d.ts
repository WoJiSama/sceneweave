import type * as THREE from 'three'
import { ARCHIVE_LIMITS, type WorldViewV2 } from '@sceneweave/core'
import type { RoofShelter } from '@sceneweave/terrain'
import { activeFloorSeason, panoramaDataUrlSchema, type AtmospherePlusState, type PropMotion, type Season, type SkyEffect, type WeatherConfig } from './model.js'

interface AtmospherePlus3DContext {
  readonly three: typeof THREE
  readonly scene: THREE.Scene
  readonly camera: THREE.Camera
  readonly view: WorldViewV2 | null
  readonly state: AtmospherePlusState | undefined
  readonly getRoofShelter?: () => RoofShelter | undefined
}

type ThreeRuntime = typeof THREE
type SkyDome = { update(camera: THREE.Camera, elapsed: number): void; dispose(): void }

const skyVertexShader = `
  varying vec3 vDirection;
  varying vec2 vUv;
  void main() {
    vDirection = position;
    vUv = uv;
    vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = clip.xyww;
  }
`

const skyEffects = {
  aurora: `
    float azimuth = atan(d.z, d.x);
    float ribbon = 0.28 + 0.08 * sin(3.0 * azimuth + time * 0.30) + 0.035 * sin(7.0 * azimuth - time * 0.45);
    float curtains = exp(-12.0 * abs(d.y - ribbon)) * (0.60 + 0.40 * sin(21.0 * azimuth + 2.0 * sin(5.0 * azimuth + time * 0.35)));
    vec3 color = mix(vec3(0.10, 0.92, 0.64), vec3(0.42, 0.20, 0.95), smoothstep(0.18, 0.55, d.y));
    gl_FragColor = vec4(color, curtains * smoothstep(0.0, 0.14, d.y) * 0.85);
  `,
  galaxy: `
    vec3 cell = floor(d * 190.0);
    vec3 center = vec3(hash(cell), hash(cell.yzx + 9.0), hash(cell.zxy + 27.0)) * 0.5 + 0.25;
    float stars = (1.0 - smoothstep(0.10, 0.30, length(fract(d * 190.0) - center))) * step(0.57, hash(cell + 13.0));
    stars *= 0.76 + 0.24 * sin(time * 1.4 + hash(cell) * 41.0);
    float band = exp(-9.0 * abs(dot(d, normalize(vec3(0.4, 0.7, -0.45)))));
    vec3 nebula = mix(vec3(0.20, 0.32, 0.95), vec3(0.85, 0.30, 0.66), 0.5 + 0.5 * sin(d.x * 5.0 + d.y * 8.0));
    gl_FragColor = vec4(mix(nebula, vec3(1.0), stars), min(1.0, band * 0.46 + stars) * smoothstep(-0.04, 0.14, d.y));
  `,
  bloodmoon: `
    float angle = acos(clamp(dot(d, normalize(vec3(-0.51, 0.48, -0.70))), -1.0, 1.0));
    float disc = 1.0 - smoothstep(0.056, 0.061, angle);
    float halo = exp(-8.0 * angle) * 0.43;
    float crater = 0.72 + 0.28 * sin(d.x * 310.0 + 3.0 * sin(d.y * 208.0)) * sin(d.z * 188.0);
    vec3 color = mix(vec3(0.83, 0.03, 0.13), vec3(1.0, 0.17, 0.10) * crater, disc);
    gl_FragColor = vec4(color, min(1.0, disc + halo + 0.14 * smoothstep(-0.15, 0.6, d.y)));
  `,
  storm: `
    float t = time * 0.23;
    float wave = sin(d.x * 11.0 + d.z * 7.0 + t + 2.0 * sin(d.z * 9.0 - t));
    float clouds = smoothstep(-0.8, 0.86, wave + 0.42 * sin(d.y * 26.0 + d.z * 13.0));
    float flash = pow(max(0.0, cos(time * 1.87 + 0.7 * sin(time))), 31.0) * clouds * 0.56;
    vec3 color = mix(vec3(0.045, 0.055, 0.10), vec3(0.18, 0.21, 0.31), clouds) + vec3(0.64, 0.72, 1.0) * flash;
    gl_FragColor = vec4(color, (0.56 + clouds * 0.34) * smoothstep(-0.12, 0.35, d.y));
  `,
} satisfies Record<Exclude<SkyEffect, 'auto'>, string>

function makeSkyDome(three: ThreeRuntime, group: THREE.Group, fragmentShader: string, effect?: Exclude<SkyEffect, 'auto'>): SkyDome & {
  material: THREE.ShaderMaterial
  mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>
} {
  const time = { value: 0 }
  const material = new three.ShaderMaterial({
    uniforms: { time, panorama: { value: null } }, vertexShader: skyVertexShader, fragmentShader,
    side: three.BackSide, depthWrite: false, transparent: effect !== undefined,
    blending: effect && effect !== 'storm' ? three.AdditiveBlending : three.NormalBlending,
  })
  const mesh = new three.Mesh(new three.SphereGeometry(1, 40, 24), material)
  mesh.name = effect ? `sky-${effect}` : 'sky-panorama'
  mesh.renderOrder = effect ? -98 : -99
  mesh.frustumCulled = false
  group.add(mesh)
  return {
    mesh, material,
    update(camera, elapsed) {
      camera.getWorldPosition(mesh.position)
      time.value = elapsed
    },
    dispose() {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      material.dispose()
    },
  }
}

function mountSkyEffect(three: ThreeRuntime, group: THREE.Group, effect: Exclude<SkyEffect, 'auto'>): SkyDome {
  return makeSkyDome(three, group, `
    uniform float time;
    varying vec3 vDirection;
    float hash(vec3 v) { return fract(sin(dot(v, vec3(12.9898, 78.233, 36.592))) * 43758.5453); }
    void main() {
      vec3 d = normalize(vDirection);
      ${skyEffects[effect]}
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `, effect)
}

function mountPanorama(three: ThreeRuntime, group: THREE.Group, url: string): SkyDome {
  const dome = makeSkyDome(three, group, `
    uniform sampler2D panorama;
    varying vec2 vUv;
    void main() {
      gl_FragColor = vec4(texture2D(panorama, vec2(1.0 - vUv.x, vUv.y)).rgb, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `)
  dome.mesh.visible = false
  let texture: THREE.Texture | undefined
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    dome.dispose()
    texture?.dispose()
  }
  try {
    texture = new three.TextureLoader().load(url, loaded => {
      if (disposed) return
      const image = loaded.image as { width: number; height: number }
      if (image.width > ARCHIVE_LIMITS.imageSide || image.height > ARCHIVE_LIMITS.imageSide
        || image.width * image.height > ARCHIVE_LIMITS.imagePixels) {
        dispose()
        return
      }
      loaded.colorSpace = three.SRGBColorSpace
      dome.material.uniforms.panorama.value = loaded
      dome.mesh.visible = true
    }, undefined, dispose)
    if (disposed) texture.dispose()
  } catch {
    dispose()
  }
  return { update: dome.update, dispose }
}

function panoramaUrl(view: WorldViewV2, state: AtmospherePlusState | undefined): string | undefined {
  if (state?.skyTextureDataUrl) return state.skyTextureDataUrl
  const id = state?.skyTextureAssetId
  if (!id || !Object.hasOwn(view.assets, id)) return undefined
  const asset = view.assets[id]
  const url = asset.dataUrl
  if (!url || asset.mimeType === 'model/gltf-binary') return undefined
  if (url.startsWith('blob:') && URL.canParse(url)) return url
  return panoramaDataUrlSchema.safeParse(url).success ? url : undefined
}

const maxParticles = 960
const weatherStyles = {
  rain: { fall: 6.5, size: 0.30, width: 0.18, spread: 1.0, additive: false },
  snow: { fall: 1.5, size: 0.18, width: 0.90, spread: 0.90, additive: false },
  embers: { fall: 1.1, size: 0.19, width: 0.64, spread: 0.84, additive: true },
  spores: { fall: 0.65, size: 0.22, width: 0.94, spread: 0.94, additive: true },
} satisfies Record<WeatherConfig['type'], { fall: number; size: number; width: number; spread: number; additive: boolean }>

type ParticleBounds = { x: number; y: number; z: number; width: number; height: number; depth: number }

function weatherBounds(view: WorldViewV2, shelter: RoofShelter | undefined): ParticleBounds {
  const { x, y, width, height: depth } = view.boundsMm
  const spanX = Math.max(14, width / 1000 + 4)
  const spanZ = Math.max(14, depth / 1000 + 4)
  const heights = view.floor.heightfield?.rleMm
  let min = 0
  let max = 0
  if (heights) for (let i = 1; i < heights.length; i += 2) {
    min = Math.min(min, heights[i])
    max = Math.max(max, heights[i])
  }
  const ground = (view.floor.elevationMm + min) / 1000
  return {
    x: (x + width / 2) / 1000 - spanX / 2, z: (y + depth / 2) / 1000 - spanZ / 2,
    y: ground, height: Math.max(13 + (max - min) / 1000, (shelter?.maxHeight ?? -Infinity) + 4 - ground),
    width: spanX, depth: spanZ,
  }
}

function particleTexture(three: ThreeRuntime, type: WeatherConfig['type']): THREE.DataTexture {
  const { width, spread } = weatherStyles[type]
  const side = 32
  const pixels = new Uint8Array(side * side * 4)
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const v = (y + 0.5) / side * 2 - 1
    const u = (x + 0.5) / side * 2 - 1 + (type === 'rain' ? v * 0.22 : 0)
    const radius = Math.hypot(u / width, v / spread)
    const alpha = 1 - three.MathUtils.smoothstep(radius, type === 'snow' ? 0.20 : 0.06, 1)
    const i = (y * side + x) * 4
    pixels[i] = pixels[i + 1] = pixels[i + 2] = 255
    pixels[i + 3] = Math.round(alpha * 255)
  }
  const texture = new three.DataTexture(pixels, side, side)
  texture.magFilter = three.LinearFilter
  texture.minFilter = three.LinearFilter
  texture.needsUpdate = true
  return texture
}

function wrap(value: number, origin: number, span: number): number {
  const offset = (value - origin) % span
  return origin + (offset < 0 ? offset + span : offset)
}

class ParticleWeather {
  private readonly positions = new Float32Array(maxParticles * 3)
  private readonly attribute: THREE.BufferAttribute
  private readonly points: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>
  private bounds?: ParticleBounds
  private shelter?: RoofShelter
  private config?: WeatherConfig
  private count = 0

  constructor(private readonly three: ThreeRuntime, group: THREE.Group) {
    this.attribute = new three.BufferAttribute(new Float32Array(maxParticles * 3), 3).setUsage(three.DynamicDrawUsage)
    const geometry = new three.BufferGeometry().setAttribute('position', this.attribute)
    const material = new three.PointsMaterial({ transparent: true, depthWrite: false })
    this.points = new three.Points(geometry, material)
    this.points.name = 'weather-particles'
    this.points.frustumCulled = false
    this.points.renderOrder = 5
    group.add(this.points)
  }

  configure(view: WorldViewV2, config: WeatherConfig, shelter: RoofShelter | undefined): void {
    this.shelter = config.type === 'rain' || config.type === 'snow' ? shelter : undefined
    const bounds = weatherBounds(view, this.shelter)
    if (!this.bounds || bounds.x !== this.bounds.x || bounds.y !== this.bounds.y || bounds.z !== this.bounds.z
      || bounds.width !== this.bounds.width || bounds.height !== this.bounds.height || bounds.depth !== this.bounds.depth) {
      this.bounds = bounds
      let seed = 0x3eb2c5f1
      const random = () => {
        seed ^= seed << 13
        seed ^= seed >>> 17
        seed ^= seed << 5
        return (seed >>> 0) / 0x100000000
      }
      for (let i = 0; i < this.positions.length; i += 3) {
        this.positions[i] = bounds.x + random() * bounds.width
        this.positions[i + 1] = bounds.y + random() * bounds.height
        this.positions[i + 2] = bounds.z + random() * bounds.depth
      }
    }
    const material = this.points.material
    const style = weatherStyles[config.type]
    if (this.config?.type !== config.type) {
      material.map?.dispose()
      material.map = particleTexture(this.three, config.type)
      material.blending = style.additive ? this.three.AdditiveBlending : this.three.NormalBlending
      material.needsUpdate = true
    }
    this.config = config
    this.count = Math.round(maxParticles * config.density / 3)
    this.points.visible = this.count > 0 && config.opacity > 0
    material.color.set(config.color)
    material.opacity = config.opacity
    material.size = style.size * config.size
    this.writeVisibleParticles()
  }

  update(dt: number): void {
    const { bounds, config, positions } = this
    if (!bounds || !config || !this.points.visible || dt === 0) return
    const dx = config.windX * dt % bounds.width
    const dy = -config.speed * weatherStyles[config.type].fall * dt
    const dz = config.windZ * dt % bounds.depth
    for (let i = 0; i < this.count * 3; i += 3) {
      positions[i] = wrap(positions[i] + dx, bounds.x, bounds.width)
      positions[i + 1] = wrap(positions[i + 1] + dy, bounds.y, bounds.height)
      positions[i + 2] = wrap(positions[i + 2] + dz, bounds.z, bounds.depth)
    }
    this.writeVisibleParticles()
  }

  private writeVisibleParticles(): void {
    const { attribute, positions, shelter } = this
    const spriteHalfSize = this.points.material.size / 2
    let written = 0
    for (let i = 0; i < this.count * 3; i += 3) {
      const x = positions[i], y = positions[i + 1], z = positions[i + 2]
      // Allow for the lower half of the rain streak or snow sprite.
      if (shelter?.contains(x, y - spriteHalfSize, z)) continue
      attribute.setXYZ(written++, x, y, z)
    }
    this.points.geometry.setDrawRange(0, written)
    if (written) attribute.needsUpdate = true
  }

  dispose(): void {
    this.points.removeFromParent()
    this.points.geometry.dispose()
    this.points.material.map?.dispose()
    this.points.material.dispose()
  }
}

const seasonalColors: Record<Season, string> = { spring: '#ffffff', summer: '#fff4cf', autumn: '#f5b176', winter: '#a9ccf4', blight: '#b1a184' }

type ColorSnapshot = { color: THREE.Color; base: THREE.Color; applied: THREE.Color }

class SeasonAtmosphere {
  private readonly tint: THREE.Color
  private readonly weatherFog: THREE.FogExp2
  private readonly lights: ColorSnapshot[] = []
  private baseFog: THREE.Scene['fog'] = null
  private fogColor?: ColorSnapshot
  private season: Season = 'spring'
  private fogOverride = false

  constructor(private readonly three: ThreeRuntime, private readonly scene: THREE.Scene) {
    this.tint = new three.Color()
    this.weatherFog = new three.FogExp2(0xffffff, 0)
  }

  configure(season: Season, weather: WeatherConfig | undefined): void {
    this.restore()
    this.lights.length = 0
    this.season = season
    this.tint.set(seasonalColors[season])
    if (season !== 'spring') for (const light of this.scene.children) {
      if (light instanceof this.three.AmbientLight || light instanceof this.three.HemisphereLight) {
        this.lights.push(this.snapshot(light.color))
        if (light instanceof this.three.HemisphereLight) this.lights.push(this.snapshot(light.groundColor))
      }
    }
    this.fogOverride = weather !== undefined && weather.fogDensity > 0
    if (this.fogOverride && weather) {
      this.weatherFog.color.set(weather.fogColor)
      this.weatherFog.density = weather.fogDensity
    }
    this.apply()
  }

  apply(): void {
    const { scene } = this
    if (scene.fog !== this.weatherFog && scene.fog !== this.baseFog) {
      this.restoreColor(this.fogColor)
      this.baseFog = scene.fog
      this.fogColor = this.baseFog ? this.snapshot(this.baseFog.color) : undefined
    }
    for (const light of this.lights) this.tintColor(light, 0.14)
    if (this.fogOverride) scene.fog = this.weatherFog
    else if (this.season !== 'spring' && this.fogColor) this.tintColor(this.fogColor, 0.19)
  }

  restore(): void {
    if (this.scene.fog === this.weatherFog) this.scene.fog = this.baseFog
    this.restoreColor(this.fogColor)
    for (const light of this.lights) this.restoreColor(light)
  }

  private snapshot(color: THREE.Color): ColorSnapshot {
    return { color, base: color.clone(), applied: color.clone() }
  }

  private tintColor(snapshot: ColorSnapshot, blend: number): void {
    const { color, base, applied } = snapshot
    if (!color.equals(applied)) base.copy(color)
    applied.copy(base).lerp(this.tint, blend)
    color.copy(applied)
  }

  private restoreColor(snapshot: ColorSnapshot | undefined): void {
    if (!snapshot) return
    if (snapshot.color.equals(snapshot.applied)) snapshot.color.copy(snapshot.base)
    else snapshot.base.copy(snapshot.color)
    snapshot.applied.copy(snapshot.color)
  }
}


// The renderer mounts the GLB scene but does not retain the loader's AnimationClip array.
// Read just the animation inputs and bind the channels to the already mounted nodes.
type GlbPath = 'translation' | 'rotation' | 'scale' | 'weights'
type GlbInterpolation = 'LINEAR' | 'STEP' | 'CUBICSPLINE'
type GlbBufferView = { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }
type GlbAccessor = {
  bufferView?: number
  byteOffset?: number
  componentType: number
  normalized?: boolean
  count: number
  type: 'SCALAR' | 'VEC3' | 'VEC4'
  sparse?: {
    count: number
    indices: { bufferView: number; byteOffset?: number; componentType: number }
    values: { bufferView: number; byteOffset?: number }
  }
}
type GlbAnimation = {
  name?: string
  channels: { sampler: number; target: { node?: number; path: GlbPath } }[]
  samplers: { input: number; output: number; interpolation?: GlbInterpolation }[]
}
type GlbData = {
  json: {
    scene?: number
    scenes?: { nodes?: number[] }[]
    nodes?: { children?: number[] }[]
    buffers?: { uri?: string }[]
    bufferViews?: GlbBufferView[]
    accessors?: GlbAccessor[]
    animations?: GlbAnimation[]
  }
  buffers: Map<number, DataView>
  accessors: Map<number, Float32Array>
}

function readGlb(buffer: ArrayBuffer): GlbData | undefined {
  if (buffer.byteLength < 20) return undefined
  const bytes = new DataView(buffer)
  if (bytes.getUint32(0, true) !== 0x46546c67 || bytes.getUint32(4, true) !== 2
    || bytes.getUint32(8, true) !== buffer.byteLength || bytes.getUint32(16, true) !== 0x4e4f534a) return undefined
  const jsonEnd = 20 + bytes.getUint32(12, true)
  if (jsonEnd > buffer.byteLength) return undefined
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonEnd - 20))) as GlbData['json']
  if (!Array.isArray(json?.animations) || !json.animations.length) return undefined
  const buffers = new Map<number, DataView>()
  if (jsonEnd + 8 <= buffer.byteLength && bytes.getUint32(jsonEnd + 4, true) === 0x004e4942) {
    buffers.set(0, new DataView(buffer, jsonEnd + 8, bytes.getUint32(jsonEnd, true)))
  }
  return { json, buffers, accessors: new Map() }
}

function glbBuffer(data: GlbData, index: number): DataView | undefined {
  const cached = data.buffers.get(index)
  if (cached) return cached
  const uri = data.json.buffers?.[index]?.uri
  const payload = typeof uri === 'string' && /^data:[^,]*;base64,([^,]+)$/i.exec(uri)?.[1]
  if (!payload) return undefined
  const bytes = Uint8Array.from(atob(payload), char => char.charCodeAt(0))
  const buffer = new DataView(bytes.buffer)
  data.buffers.set(index, buffer)
  return buffer
}

function glbBufferView(data: GlbData, index: number): DataView {
  const view = data.json.bufferViews?.[index]
  if (!view) throw new Error('Invalid GLB animation buffer view')
  const buffer = glbBuffer(data, view.buffer)
  const start = view.byteOffset ?? 0
  if (!buffer || !Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(view.byteLength)
    || view.byteLength < 0 || start + view.byteLength > buffer.byteLength) throw new Error('Invalid GLB animation buffer range')
  return new DataView(buffer.buffer, buffer.byteOffset + start, view.byteLength)
}

const components = {
  5120: { bytes: 1, max: 127, read: (view: DataView, i: number) => view.getInt8(i) },
  5121: { bytes: 1, max: 255, read: (view: DataView, i: number) => view.getUint8(i) },
  5122: { bytes: 2, max: 32767, read: (view: DataView, i: number) => view.getInt16(i, true) },
  5123: { bytes: 2, max: 65535, read: (view: DataView, i: number) => view.getUint16(i, true) },
  5125: { bytes: 4, max: 4294967295, read: (view: DataView, i: number) => view.getUint32(i, true) },
  5126: { bytes: 4, max: 1, read: (view: DataView, i: number) => view.getFloat32(i, true) },
} as const

function glbAccessor(data: GlbData, index: number): Float32Array {
  const cached = data.accessors.get(index)
  if (cached) return cached
  const accessor = data.json.accessors?.[index]
  if (!accessor || !Number.isSafeInteger(accessor.count) || accessor.count < 1 || !Object.hasOwn(components, accessor.componentType)) {
    throw new Error('Invalid GLB animation accessor')
  }
  const width = accessor.type === 'SCALAR' ? 1 : accessor.type === 'VEC3' ? 3 : accessor.type === 'VEC4' ? 4 : 0
  const length = accessor.count * width
  if (!width || length > 32 * 1024 * 1024) throw new Error('Invalid GLB animation accessor dimensions')
  const component = components[accessor.componentType as keyof typeof components]
  const sampleBytes = width * component.bytes
  const start = accessor.byteOffset ?? 0
  const view = accessor.bufferView !== undefined ? glbBufferView(data, accessor.bufferView) : undefined
  const stride = (accessor.bufferView !== undefined && data.json.bufferViews?.[accessor.bufferView]?.byteStride) || sampleBytes
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(stride) || stride < sampleBytes
    || (view && start + stride * (accessor.count - 1) + sampleBytes > view.byteLength)) throw new Error('Invalid GLB animation samples')
  const values = new Float32Array(length)
  function readSample(view: DataView, from: number, to: number) {
    for (let j = 0; j < width; j++) {
      const value = component.read(view, from + j * component.bytes)
      values[to + j] = accessor?.normalized && accessor.componentType !== 5126 ? Math.max(-1, value / component.max) : value
    }
  }
  if (view) for (let i = 0; i < accessor.count; i++) readSample(view, start + i * stride, i * width)
  if (accessor.sparse) {
    const { count, indices, values: packed } = accessor.sparse
    const targets = glbBufferView(data, indices.bufferView)
    const source = glbBufferView(data, packed.bufferView)
    if (![5121, 5123, 5125].includes(indices.componentType) || !Number.isSafeInteger(count) || count < 1 || count > accessor.count) {
      throw new Error('Invalid GLB sparse animation samples')
    }
    const componentIndex = components[indices.componentType as 5121 | 5123 | 5125]
    let previous = -1
    for (let i = 0; i < count; i++) {
      const target = componentIndex.read(targets, (indices.byteOffset ?? 0) + i * componentIndex.bytes)
      if (target <= previous || target >= accessor.count) throw new Error('Invalid GLB sparse animation index')
      readSample(source, (packed.byteOffset ?? 0) + i * sampleBytes, target * width)
      previous = target
    }
  }
  if (!values.every(Number.isFinite)) throw new Error('Non-finite GLB animation samples')
  data.accessors.set(index, values)
  return values
}

function splineTrack(three: ThreeRuntime, track: THREE.KeyframeTrack, packed: Float32Array, rotation: boolean): void {
  const size = track.getValueSize()
  class Spline extends three.Interpolant {
    private normalizeResult() {
      const result = this.resultBuffer
      if (rotation) {
        const length = Math.hypot(result[0], result[1], result[2], result[3])
        if (length > 0) {
          for (let i = 0; i < 4; i++) result[i] /= length
        } else result[3] = 1
      }
      return result
    }

    override copySampleValue_(index: number) {
      const start = (index * 3 + 1) * size
      for (let i = 0; i < size; i++) this.resultBuffer[i] = packed[start + i]
      return this.normalizeResult()
    }

    override interpolate_(next: number, t0: number, time: number, t1: number) {
      const dt = t1 - t0
      const t = (time - t0) / dt
      const t2 = t * t
      const t3 = t2 * t
      const from = (next * 3 - 2) * size
      const to = (next * 3 + 1) * size
      for (let i = 0; i < size; i++) {
        this.resultBuffer[i] = (2 * t3 - 3 * t2 + 1) * packed[from + i]
          + (t3 - 2 * t2 + t) * dt * packed[from + size + i]
          + (-2 * t3 + 3 * t2) * packed[to + i]
          + (t3 - t2) * dt * packed[to - size + i]
      }
      return this.normalizeResult()
    }
  }
  Object.assign(track, {
    createInterpolant: (result?: THREE.Interpolant['resultBuffer']) => new Spline(track.times, track.values, size, result),
  })
}

const glbTargetProperties = {
  translation: 'position', rotation: 'quaternion', scale: 'scale', weights: 'morphTargetInfluences',
} satisfies Record<GlbPath, string>

function glbTracks(three: ThreeRuntime, data: GlbData, animation: GlbAnimation, nodes: Map<number, THREE.Object3D>): THREE.KeyframeTrack[] {
  const tracks: THREE.KeyframeTrack[] = []
  for (const channel of animation.channels) {
    const { node, path } = channel.target
    const target = node === undefined ? undefined : nodes.get(node)
    if (!target || !Object.hasOwn(glbTargetProperties, path)) continue
    const { input, output, interpolation = 'LINEAR' } = animation.samplers[channel.sampler]
    const times = glbAccessor(data, input)
    const packed = glbAccessor(data, output)
    if (!times.every((time, i) => i === 0 ? time >= 0 : time > times[i - 1])) continue
    const spline = interpolation === 'CUBICSPLINE'
    const size = packed.length / (times.length * (spline ? 3 : 1))
    if (!Number.isSafeInteger(size) || size < 1 || (path !== 'weights' && size !== (path === 'rotation' ? 4 : 3))) continue
    let values = packed
    if (spline) {
      values = new Float32Array(times.length * size)
      for (let i = 0; i < times.length; i++) {
        const start = (i * 3 + 1) * size
        values.set(packed.subarray(start, start + size), i * size)
      }
    }
    const makeTrack = (object: THREE.Object3D) => {
      const name = `${object.uuid}.${glbTargetProperties[path]}`
      const Track = path === 'rotation' ? three.QuaternionKeyframeTrack : path === 'weights' ? three.NumberKeyframeTrack : three.VectorKeyframeTrack
      const track = new Track(name, times, values, interpolation === 'STEP' ? three.InterpolateDiscrete : three.InterpolateLinear)
      if (spline) splineTrack(three, track, packed, path === 'rotation')
      tracks.push(track)
    }
    if (path === 'weights') target.traverse(object => {
      if (object instanceof three.Mesh && object.morphTargetInfluences?.length === size) makeTrack(object)
    })
    else makeTrack(target)
  }
  return tracks
}

type BoundClip = { root: THREE.Object3D; clip: THREE.AnimationClip }

function bindGlbClip(three: ThreeRuntime, prop: THREE.Object3D, data: GlbData, name: string): BoundClip | undefined {
  const { json } = data
  const animation = json.animations?.find((clip, i) => (clip.name || `animation_${i}`) === name)
  const roots = json.scenes?.[json.scene ?? 0]?.nodes
  if (!animation || !roots?.length) return undefined
  // PropAdapter places the loaded GLTF scene inside a fitted group, beside any prop lights.
  const wrapper = prop.children.find(child => child instanceof three.Group && child.name !== 'glb-loading-placeholder'
    && child.children.length === 1 && child.children[0] instanceof three.Group && child.children[0].children.length === roots.length)
  const root = wrapper?.children[0]
  if (!root) return undefined
  const mapped = new Map<number, THREE.Object3D>()
  function mapNodes(ids: number[], parent: THREE.Object3D) {
    // Three's loader appends glTF child nodes after the mesh primitives and other attachments.
    const offset = parent.children.length - ids.length
    if (offset < 0) throw new Error('GLB animation nodes do not match the mounted scene')
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]
      const object = parent.children[offset + i]
      const definition = json.nodes?.[id]
      if (!definition || mapped.has(id)) throw new Error('Invalid GLB animation node')
      mapped.set(id, object)
      if (definition.children?.length) mapNodes(definition.children, object)
    }
  }
  mapNodes(roots, root)
  const tracks = glbTracks(three, data, animation, mapped)
  return tracks.length ? { root, clip: new three.AnimationClip(name, -1, tracks) } : undefined
}

function findMountedClip(node: THREE.Object3D, name: string): BoundClip | undefined {
  const clip = node.animations.find(clip => clip.name === name)
  if (clip) return { root: node, clip }
  for (const child of node.children) {
    const clip = findMountedClip(child, name)
    if (clip) return clip
  }
  return undefined
}

interface GlbRequest {
  controller: AbortController
  data?: GlbData
}

function hasAncestor(node: THREE.Object3D, root: THREE.Object3D): boolean {
  for (let current: THREE.Object3D | null = node; current; current = current.parent) if (current === root) return true
  return false
}

class PropAnimation {
  private readonly position: THREE.Vector3
  private rotY: number
  private readonly scale: THREE.Vector3
  private editing = false
  private motion: PropMotion = 'none'
  private clipName?: string
  private mixer?: THREE.AnimationMixer
  private clipRoot?: THREE.Object3D
  source?: GlbRequest

  constructor(private readonly three: ThreeRuntime, readonly node: THREE.Object3D) {
    this.position = node.position.clone()
    this.rotY = node.rotation.y
    this.scale = node.scale.clone()
    node.addEventListener('childadded', this.refreshClip)
    node.addEventListener('childremoved', this.refreshClip)
    node.addEventListener('added', this.refreshClip)
    node.addEventListener('removed', this.resetPose)
  }

  /** Temporarily remove the animation offset while the renderer applies a
   * world edit. A regular layer sync never samples an animated transform. */
  beginEdit() {
    if (this.editing) return
    this.restoreMotion()
    this.editing = true
  }

  finishEdit(elapsed: number) {
    if (!this.editing) return
    this.editing = false
    this.position.copy(this.node.position)
    this.rotY = this.node.rotation.y
    this.scale.copy(this.node.scale)
    this.applyMotion(elapsed)
  }

  configure(motion: PropMotion, clipName?: string, source?: GlbRequest): void {
    if (clipName !== this.clipName || source !== this.source) this.stopClip()
    if (motion !== this.motion) this.restoreMotion()
    this.motion = motion
    this.clipName = clipName
    this.source = source
    this.refreshClip()
  }

  readonly refreshClip = (): void => {
    if (!this.clipName || (this.clipRoot && hasAncestor(this.clipRoot, this.node))) return
    this.stopClip()
    try {
      const bound = findMountedClip(this.node, this.clipName)
        ?? (this.source?.data && bindGlbClip(this.three, this.node, this.source.data, this.clipName))
      if (!bound) return
      this.clipRoot = bound.root
      this.mixer = new this.three.AnimationMixer(bound.root)
      this.mixer.clipAction(bound.clip).play()
    } catch {
      // A malformed clip must leave the prop and the rest of the layer usable.
      this.stopClip()
    }
  }

  update(dt: number, elapsed: number): void {
    this.mixer?.update(dt)
    this.applyMotion(elapsed)
  }

  private applyMotion(elapsed: number) {
    const { node } = this
    switch (this.motion) {
      case 'spin': node.rotation.y = this.rotY + elapsed * 0.68; break
      case 'float': node.position.y = this.position.y + (1 - Math.cos(elapsed * 2.2)) * 0.19; break
      case 'sway': node.rotation.y = this.rotY + Math.sin(elapsed * 2.5) * 0.22; break
      case 'patrol':
        node.position.x = this.position.x + Math.sin(elapsed * 0.9) * 0.85
        node.position.z = this.position.z + (1 - Math.cos(elapsed * 0.9)) * 0.52
        break
      case 'pulse': node.scale.copy(this.scale).multiplyScalar(1 + Math.sin(elapsed * 3.2) * 0.11); break
    }
  }

  dispose(): void {
    this.node.removeEventListener('childadded', this.refreshClip)
    this.node.removeEventListener('childremoved', this.refreshClip)
    this.node.removeEventListener('added', this.refreshClip)
    this.node.removeEventListener('removed', this.resetPose)
    this.resetPose()
    this.source = undefined
  }

  private readonly resetPose = (): void => {
    this.stopClip()
    this.restoreMotion()
  }

  private restoreMotion(): void {
    const { node } = this
    switch (this.motion) {
      case 'spin': case 'sway': node.rotation.y = this.rotY; break
      case 'float': node.position.y = this.position.y; break
      case 'patrol': node.position.x = this.position.x; node.position.z = this.position.z; break
      case 'pulse': node.scale.copy(this.scale); break
    }
  }

  private stopClip(): void {
    if (this.mixer && this.clipRoot) {
      this.mixer.stopAllAction()
      this.mixer.uncacheRoot(this.clipRoot)
    }
    this.mixer = undefined
    this.clipRoot = undefined
  }
}


export function mount3d(ctx: AtmospherePlus3DContext) {
  const { three, scene, camera } = ctx
  const group = new three.Group()
  group.name = 'ext-atmosphere-plus'
  scene.add(group)
  const atmosphere = new SeasonAtmosphere(three, scene)
  const animations = new Map<THREE.Object3D, PropAnimation>()
  const activeProps: PropAnimation[] = []
  const glbRequests = new Map<string, GlbRequest>()
  const weatherMasks = new Map<THREE.Object3D, number>()
  let sky: SkyDome | undefined
  let panorama: SkyDome | undefined
  let weather: ParticleWeather | undefined
  let skyEffect: SkyEffect = 'auto'
  let skyUrl: string | undefined
  let elapsed = 0
  let disposed = false

  // Let the engine blend its native lights and fog between frames without accumulating the tint.
  const previousBeforeRender = scene.onBeforeRender
  const previousAfterRender = scene.onAfterRender
  const beforeRender: typeof previousBeforeRender = function (...args) {
    previousBeforeRender.apply(scene, args)
    if (disposed) return
    atmosphere.apply()
    sky?.update(args[2], elapsed)
    panorama?.update(args[2], elapsed)
  }
  const afterRender: typeof previousAfterRender = function (...args) {
    try {
      previousAfterRender.apply(scene, args)
    } finally {
      if (!disposed) atmosphere.restore()
    }
  }
  scene.onBeforeRender = beforeRender
  scene.onAfterRender = afterRender

  function restoreBaseWeather() {
    for (const [node, mask] of weatherMasks) node.layers.mask = mask
    weatherMasks.clear()
  }

  function loadClipSource(url: string): GlbRequest {
    const existing = glbRequests.get(url)
    if (existing) return existing
    const controller = new AbortController()
    const request: GlbRequest = { controller }
    glbRequests.set(url, request)
    void fetch(url, { signal: controller.signal }).then(response => {
      if (response.ok) return response.arrayBuffer()
    }).then(buffer => {
      if (controller.signal.aborted || !buffer) return
      request.data = readGlb(buffer)
      if (request.data) for (const prop of activeProps) if (prop.source === request) prop.refreshClip()
    }).catch(() => { /* The mounted prop can still use procedural motion. */ })
    return request
  }

  function releaseUnusedClips() {
    for (const [url, source] of glbRequests) if (!activeProps.some(prop => prop.source === source)) {
      source.controller.abort()
      glbRequests.delete(url)
    }
  }

  function syncProps(view: WorldViewV2, state: AtmospherePlusState | undefined) {
    for (const animation of activeProps) animation.finishEdit(elapsed)
    const seen = new Set<THREE.Object3D>()
    const motions = state?.propMotions
    const clips = state?.propClips
    activeProps.length = 0
    if ((motions && Object.keys(motions).length) || (clips && Object.keys(clips).length)) {
      const props = new Map(view.props.map(prop => [prop.id, prop]))
      scene.traverse(node => {
        const entity = node.userData.entity as { kind?: string; id?: string } | undefined
        if (entity?.kind !== 'prop' || typeof entity.id !== 'string') return
        const id = entity.id
        const motion = motions && Object.hasOwn(motions, id) ? motions[id] : 'none'
        const clip = clips && Object.hasOwn(clips, id) ? clips[id] : undefined
        if (motion === 'none' && !clip) return
        const prop = props.get(id)
        const assetId = clip && prop?.modelAssetId
        const asset = assetId && Object.hasOwn(view.assets, assetId) ? view.assets[assetId] : undefined
        const url = asset?.mimeType === 'model/gltf-binary' ? asset.dataUrl : undefined
        const source = url && (url.startsWith('data:model/gltf-binary;base64,') || (url.startsWith('blob:') && URL.canParse(url)))
          ? loadClipSource(url) : undefined
        let animation = animations.get(node)
        if (!animation) {
          animation = new PropAnimation(three, node)
          animations.set(node, animation)
        }
        animation.configure(motion, clip, source)
        activeProps.push(animation)
        seen.add(node)
      })
    }
    for (const [node, animation] of animations) if (!seen.has(node)) {
      animation.dispose()
      animations.delete(node)
    }
    releaseUnusedClips()
  }

  function sync(view: WorldViewV2, state: AtmospherePlusState | undefined) {
    if (disposed) return
    // Native skies and global oceans are authored fields. Keep the legacy
    // extension settings intact so removing the fields restores the old sky.
    const nativeSky = !!view.environment.sky || view.environment.globalWaterLevelMm !== undefined
    const nextEffect = nativeSky ? 'auto' : state?.skyEffect ?? 'auto'
    if (nextEffect !== skyEffect) {
      sky?.dispose()
      sky = nextEffect === 'auto' ? undefined : mountSkyEffect(three, group, nextEffect)
      skyEffect = nextEffect
    }
    sky?.update(camera, elapsed)
    const nextUrl = nativeSky ? undefined : panoramaUrl(view, state)
    if (nextUrl !== skyUrl) {
      panorama?.dispose()
      panorama = nextUrl ? mountPanorama(three, group, nextUrl) : undefined
      skyUrl = nextUrl
    }
    panorama?.update(camera, elapsed)
    const config = state?.weatherConfig?.enabled ? state.weatherConfig : undefined
    if (config) {
      weather ??= new ParticleWeather(three, group)
      weather.configure(view, config, ctx.getRoofShelter?.())
      for (const node of scene.children) {
        if ((node.name === 'weather-rain' || node.name === 'weather-snow') && !weatherMasks.has(node)) {
          weatherMasks.set(node, node.layers.mask)
          node.layers.disableAll()
        }
      }
    } else {
      weather?.dispose()
      weather = undefined
      restoreBaseWeather()
    }
    const nativeFog = nativeSky || !!view.environment.landscape || view.enclosures?.some(item => item.sealMedium)
    atmosphere.configure(activeFloorSeason(view) ?? state?.season ?? 'spring', nativeFog ? undefined : config)
    syncProps(view, state)
  }

  if (ctx.view) sync(ctx.view, ctx.state)

  return {
    get preservesStaticMeshes() { return activeProps.length === 0 },
    incrementalEdits: {
      get unbatchedProps() { return animations.keys() },
      beforePoseEdit() { for (const animation of activeProps) animation.beginEdit() },
    },
    sync,
    update(dt: number, time: number) {
      if (disposed) return
      elapsed = time
      const step = Number.isFinite(dt) ? Math.max(0, Math.min(1, dt)) : 0
      atmosphere.apply()
      sky?.update(camera, elapsed)
      panorama?.update(camera, elapsed)
      weather?.update(step)
      for (let i = 0; i < activeProps.length; i++) {
        const prop = activeProps[i]
        if (hasAncestor(prop.node, scene)) prop.update(step, elapsed)
        else {
          prop.dispose()
          animations.delete(prop.node)
          activeProps[i] = activeProps[activeProps.length - 1]
          activeProps.pop()
          i--
          releaseUnusedClips()
        }
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (scene.onBeforeRender === beforeRender) scene.onBeforeRender = previousBeforeRender
      if (scene.onAfterRender === afterRender) scene.onAfterRender = previousAfterRender
      atmosphere.restore()
      restoreBaseWeather()
      weather?.dispose()
      sky?.dispose()
      panorama?.dispose()
      for (const prop of activeProps) prop.dispose()
      activeProps.length = 0
      animations.clear()
      releaseUnusedClips()
      group.removeFromParent()
    },
  }
}
