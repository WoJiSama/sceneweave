import type { RenderCamera } from './render-camera.js'
import * as THREE from 'three'
import { pointInResolvedMask } from '@sceneweave/core'
import type { BoundsMm, NaturalSurfaceV2, TerrainHeightfieldV2, WorldViewV2 } from '@sceneweave/core'
import { decodeHeightfieldRle, grassWave, hasNonZeroHeightfield, naturalChanges, reliefChanges, sampleHeightfieldMm,
  type NaturalField, type NaturalSample, type TerrainBoundsM } from '@sceneweave/terrain'
import { GrassFootprints, grassFootprintShader } from './grass-footprints.js'
import { finishBuild, type BuildSteps } from './build-steps.js'
import type { EffectFrame } from './effect-frame.js'
import { environmentSampler } from './environment-atlas.js'
import { enclosureShader, enclosureUniforms, setEnclosureUniforms } from './enclosure-uniforms.js'
import { terrainNoise, terrainRandom } from './natural-samples.js'
import type { ThreeQuality } from './prop-adapter.js'
import type { ResourceTracker } from './resource-tracker.js'

const chunkSize = 5
const grassQuality = {
  balanced: { grid: 23, blades: 3, near: 9, far: 19, visible: 18, cache: 42 },
  high: { grid: 27, blades: 4, near: 12, far: 25, visible: 26, cache: 64 },
} as const

const grassAttributes = /* glsl */ `
${environmentSampler}
attribute vec4 grassAnchor;
attribute vec4 grassTraits;
attribute vec3 grassGroundTint;
uniform float grassTime, grassHeight, grassGust;
uniform vec2 grassWind, grassWave;
uniform vec2 grassRange;
uniform vec4 breezeRegion;
uniform sampler2D shelterMap;
varying vec3 vGrassColor;
varying vec3 vGrassGround;
`

const grassVertex = /* glsl */ `
float blade = position.z;
float variety = fract(grassAnchor.w * 2.463 + blade * 0.38197);
float angle = grassAnchor.w * 6.28318530718 + blade * 2.39996 + (variety - 0.5) * 0.72;
vec2 growth = vec2(cos(angle), sin(angle));
vec2 across = vec2(growth.y, -growth.x);
float camDist = distance(cameraPosition, grassAnchor.xyz);
float isPersp = 1.0 - step(0.5, projectionMatrix[3][3]);
float nearFade = mix(1.0, smoothstep(0.55, 1.95, camDist), isPersp);
float lod = (1.0 - smoothstep(grassRange.x, grassRange.y, camDist)) * nearFade;
float height = grassHeight * grassTraits.x * mix(0.54, 1.20, variety);
vec2 leafOffset = growth * mix(0.017, 0.089, variety) * (0.55 + 0.48 * grassTraits.x);
vec2 root = grassAnchor.xz + leafOffset;
float time = grassTime;
vec2 wavePoint = mod(grassAnchor.xz + ${grassWave.periodM / 2}.0, ${grassWave.periodM}.0) - ${grassWave.periodM / 2}.0;
float phase = dot(wavePoint, grassWave) - time * ${grassWave.speed};
float broad = 0.46 + 0.54 * sin(phase * 0.44 + sin(phase * 0.18) * 1.1);
float wave = sin(phase + blade * 0.29) * (0.32 + grassGust * 0.53 * broad);
vec2 wind = grassWind * (0.25 + wave + broad * 0.36 * grassGust);
wind *= 1.0 - paintedEnvironment(shelterMap, breezeRegion, grassAnchor.xz).g;
#ifdef SW_ENCLOSURE_FIELD
if (!swExteriorAir(grassAnchor.xyz + vec3(0.0, 0.035, 0.0))) wind = vec2(0.0);
#endif
vec3 pressure = vec3(0.0);
#ifdef SCENEWEAVE_GRASS_BEND
  if (grassBend.x > 0.0) pressure = grassPressure(grassAnchor.xz, time);
#endif
float h = position.y;
float scaledHeight = height * lod;
float rise = scaledHeight * (1.0 - 0.86 * pressure.z);
vec2 sway = scaledHeight * (growth * mix(0.30, 0.92, variety) + wind + pressure.xy * 1.12);
float width = mix(0.007, 0.014, variety) * min(2.2, sqrt(height * 4.5)) * lod;
float bladeWidth = width * mix(0.30 + 1.40 * h, 1.03 - 0.72 * h, smoothstep(0.11, 0.77, h));
vec2 ground = root + sway * h * h + across * (position.x * bladeWidth + grassTraits.y * h * h * width * 0.6);
vec3 grassPosition = vec3(ground.x, grassAnchor.y + dot(leafOffset, grassTraits.zw) + h * rise, ground.y);
vec3 tangent = vec3(2.0 * h * sway.x, max(0.001, rise), 2.0 * h * sway.y);
vec3 objectNormal = normalize(cross(vec3(across.x, position.x * 0.28, across.y), tangent));
vGrassColor = vec3(h, variety, grassTraits.y);
vGrassGround = grassGroundTint;
`

const grassFragment = /* glsl */ `
uniform vec3 grassRootColor, grassTipColor;
uniform float grassSheen;
varying vec3 vGrassColor;
varying vec3 vGrassGround;
`

const grassColor = /* glsl */ `
float bladeTip = smoothstep(0.05, 1.0, vGrassColor.x);
vec3 bladeRoot = mix(grassRootColor * 1.08, vGrassGround * 1.05, 0.42);
vec3 bladeColor = mix(bladeRoot, grassTipColor, bladeTip * mix(0.75, 1.0, vGrassColor.z));
float variation = mix(0.86, 1.15, fract(vGrassColor.y + vGrassColor.z * 0.64));
bladeColor *= variation;
diffuseColor.rgb *= bladeColor;
`

interface GrassChunk {
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshStandardMaterial>
  count: number
  dirty?: boolean
  originalY?: Float32Array
}

interface GrassData {
  anchor: Float32Array
  traits: Float32Array
  tint: Uint8Array
  bounds: THREE.Box3
}

function touchesChunk(key: string, changes: BoundsMm[], pad: number) {
  const [cx, cz] = key.split(',').map(Number)
  const size = chunkSize * 1000, x = cx * size, z = cz * size
  return changes.some(r => r.x <= x + size + pad && r.x + r.width >= x - pad &&
    r.y <= z + size + pad && r.y + r.height >= z - pad)
}

type GroundHeight = (xM: number, zM: number) => number | undefined
type GrassBudget = typeof grassQuality[keyof typeof grassQuality]

function bladeGeometry(blades: number) {
  const positions = [], indices = []
  for (let blade = 0; blade < blades; blade++) {
    const offset = positions.length / 3
    for (const h of [0, 0.34, 0.71]) positions.push(-1, h, blade, 1, h, blade)
    positions.push(0, 1, blade)
    indices.push(offset, offset + 1, offset + 2, offset + 1, offset + 3, offset + 2,
      offset + 2, offset + 3, offset + 4, offset + 3, offset + 5, offset + 4, offset + 4, offset + 5, offset + 6)
  }
  return { positions: new Float32Array(positions), indices: new Uint16Array(indices) }
}

export class NaturalGrassRendering {
  readonly group = new THREE.Group()
  private budget: GrassBudget
  private readonly range = new THREE.Vector2()
  readonly material: THREE.MeshStandardMaterial
  private bladeMesh: ReturnType<typeof bladeGeometry>
  private footprints?: GrassFootprints
  private readonly footprintTexture = { value: null as THREE.DataTexture | null }
  private readonly footprintOrigin = { value: new THREE.Vector2() }
  private readonly footprintBend = { value: new THREE.Vector2() }
  private readonly time = { value: 0 }
  private readonly shelter = { value: null as THREE.DataTexture | null }
  private volumes?: ReturnType<typeof enclosureUniforms>
  private readonly region = new THREE.Vector4()
  private readonly breeze = new THREE.Vector2()
  private readonly baseWind = new THREE.Vector2()
  private readonly wave = new THREE.Vector2(1.32, 0.68)
  private readonly chunks = new Map<string, GrassChunk>()
  private readonly emptyChunks = new Set<string>()
  // A second, CPU-only cache. The renderer instance fixes seed, quality,
  // ground sampler, projection, masks and field. Remove data on consumption
  // so a live relief preview can never mutate an entry in the cache.
  private readonly prepared = new Map<string, GrassData | undefined>()
  private readonly outsideView = new Set<string>()
  private readonly candidates: { x: number; z: number; distance: number }[] = []
  private readonly boundsBox = new THREE.Box3()
  private readonly frustum = new THREE.Frustum()
  private readonly projection = new THREE.Matrix4()
  private readonly cameraPosition = new THREE.Vector3(Infinity, Infinity, Infinity)
  private readonly cameraRotation = new THREE.Quaternion()
  private readonly protectedAreas: { mask: WorldViewV2['privacyMasks'][number]; minX: number; maxX: number; minZ: number; maxZ: number }[]
  private aspect = 0
  private fov = 0
  private pending = false
  private fast = false
  private detail = 1
  private relief?: { target?: TerrainHeightfieldV2; changes?: BoundsMm[]; delta?: (x: number, z: number) => number }
  private visibleChunks = 0
  private visibleTufts = 0

  constructor(private view: WorldViewV2, private readonly settings: NaturalSurfaceV2, private field: NaturalField,
    private readonly bounds: TerrainBoundsM, private readonly elevations: [number, number], private readonly groundAt: GroundHeight,
    quality: ThreeQuality, private readonly tracker: ResourceTracker) {
    this.group.name = 'natural-grass'
    this.group.userData.ignorePlacement = true
    Object.assign(this.group.userData, { viewportOnly: true, sceneweaveDynamic: true, exportExclude: true })
    this.budget = grassQuality[quality]
    tracker.onDispose(() => this.prepared.clear())
    this.bladeMesh = bladeGeometry(this.budget.blades)
    this.protectedAreas = view.audience === 'player' ? view.privacyMasks.map(mask => {
      const xs = mask.outerMm.map(point => point.x), zs = mask.outerMm.map(point => point.y)
      return { mask, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) }
    }) : []
    const grass = settings.grass
    this.material = tracker.trackMaterial(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.85 }))
    this.material.name = 'Natural grass blades'
    const angle = THREE.MathUtils.degToRad(grass.windAngleDeg)
    this.baseWind.set(Math.cos(angle), Math.sin(angle)).multiplyScalar(grass.windStrength)
    const uniforms = {
      shelterMap: this.shelter, breezeRegion: { value: this.region },
      grassTime: this.time, grassHeight: { value: grass.heightMm / 1000 }, grassGust: { value: grass.gust },
      grassWind: { value: this.breeze.copy(this.baseWind) }, grassWave: { value: this.wave },
      grassRange: { value: this.range.set(this.budget.near, this.budget.far) },
      grassRootColor: { value: new THREE.Color(grass.rootColor) }, grassTipColor: { value: new THREE.Color(grass.tipColor) },
      grassSheen: { value: grass.sheen },
    }
    const canBend = grass.bend > 0
    this.footprintBend.value.y = Math.max(0.05, grass.recoverySec)
    this.setSpatialShelter(view)
    this.material.customProgramCacheKey = () => (canBend ? 'sceneweave-grass-bend' : 'sceneweave-grass') + (this.volumes ? '-shelter' : '')
    this.material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, uniforms, this.volumes)
      const bend = canBend ? `#define SCENEWEAVE_GRASS_BEND\n${grassFootprintShader}` : ''
      if (canBend) Object.assign(shader.uniforms, {
        grassFootprints: this.footprintTexture, grassFootprintOrigin: this.footprintOrigin, grassBend: this.footprintBend,
      })
      shader.vertexShader = `${this.volumes ? enclosureShader : ''}\n${bend}\n${grassAttributes}\n${shader.vertexShader}`
        .replace('#include <beginnormal_vertex>', grassVertex)
        .replace('#include <begin_vertex>', 'vec3 transformed = grassPosition;')
      shader.fragmentShader = `${grassFragment}\n${shader.fragmentShader}`
        .replace('#include <color_fragment>', `#include <color_fragment>\n${grassColor}`)
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(normal + mat3(viewMatrix) * vec3(0.0, 0.63, 0.0));')
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor -= grassSheen * (0.30 + 0.28 * bladeTip);')
    }
  }

  /** Keep the currently visible reduced chunks while high density fills in.
   * A downgrade releases large instance buffers instead of caching them. */
  setQuality(quality: ThreeQuality): void {
    const budget = grassQuality[quality]
    if (this.budget === budget || this.tracker.isDisposed()) return
    const lower = budget.grid < this.budget.grid
    this.budget = budget
    this.bladeMesh = bladeGeometry(budget.blades)
    this.range.set(budget.near, budget.far)
    this.prepared.clear()
    this.emptyChunks.clear()
    this.outsideView.clear()
    if (lower) {
      for (const { mesh } of this.chunks.values()) {
        mesh.removeFromParent()
        this.tracker.disposeGeometry(mesh.geometry)
      }
      this.chunks.clear()
      this.visibleChunks = this.visibleTufts = 0
    } else for (const chunk of this.chunks.values()) chunk.dirty = true
    this.pending = true
  }

  // Legacy blades keep their lean shader. Once opted into a spatial field,
  // edits, undo and redo update the same uniforms without rebuilding tufts.
  setSpatialShelter(view: WorldViewV2) {
    if (!this.volumes) {
      if (!view.enclosures?.some(e => e.sealMedium) && view.environment.globalWaterLevelMm === undefined) return
      this.volumes = enclosureUniforms()
      this.material.needsUpdate = true
    }
    setEnclosureUniforms(this.volumes, view.enclosures, view.environment.globalWaterLevelMm)
  }

  private isProtected(x: number, z: number): boolean {
    return this.protectedAreas.some(({ mask, minX, maxX, minZ, maxZ }) =>
      x >= minX && x <= maxX && z >= minZ && z <= maxZ && pointInResolvedMask(mask, { x, y: z }))
  }

  /** Match the chunk's position-only geometry for asynchronous compilation. */
  compileSample() {
    const geometry = new THREE.InstancedBufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(this.bladeMesh.positions, 3))
    return new THREE.Mesh(geometry, this.material)
  }

  private *sampleChunk(cx: number, cz: number): BuildSteps<GrassData | undefined> {
    const { seed, grass } = this.settings, { grid } = this.budget
    const field = this.field
    const total = grid * grid
    const order = new Uint16Array(total)
    for (let i = 0; i < total; ++i) order[i] = i
    const chunkSeed = Math.floor(terrainRandom(cx, cz, seed) * 0x7fffffff)
    // Keep the lower-detail prefix representative of the whole chunk.
    for (let i = total - 1; i > 0; i--) {
      const j = Math.floor(terrainRandom(i, 17, chunkSeed) * (i + 1))
      const before = order[i]; order[i] = order[j]; order[j] = before
    }
    const anchor = new Float32Array(total * 4), traits = new Float32Array(total * 4), tint = new Uint8Array(total * 3)
    const color = new THREE.Color()
    const { minX, minZ, maxX, maxZ } = this.bounds
    const cellSize = chunkSize / grid, warp = cellSize * (0.78 + 1.05 * grass.clumping)
    let low = Infinity, high = -Infinity, sample: NaturalSample | undefined
    let count = 0
    for (let j = 0; j < total; ++j) {
      if (j && j % 128 === 0) yield
      const i = order[j]
      const gx = cx * grid + i % grid, gz = cz * grid + Math.floor(i / grid)
      const cellX = gx / grid * chunkSize, cellZ = gz / grid * chunkSize
      const xMm = Math.round((cellX + cellSize * terrainRandom(gx, gz, seed + 51) +
        warp * (terrainNoise(cellX * 2.7, cellZ * 2.7, seed + 51) - 0.5)) * 1000)
      const zMm = Math.round((cellZ + cellSize * terrainRandom(gz, gx, seed + 613) +
        warp * (terrainNoise(cellX * 2.7, cellZ * 2.7, seed + 613) - 0.5)) * 1000)
      const x = xMm / 1000, z = zMm / 1000
      if (x < minX || x > maxX || z < minZ || z > maxZ || this.isProtected(xMm, zMm)) continue
      sample = field.sample(xMm, zMm, sample)
      // The contact field already includes padded room walls, decks, and fluid banks.
      // Shorten the remaining fringe so wind cannot sweep tall blades over the edge.
      const cover = Math.max(sample.indoor, sample.road, sample.water)
      const clearance = 1 - THREE.MathUtils.smoothstep(cover, .12, .66)
      const place = sample.grass * grass.density * clearance
      if (terrainRandom(gx, gz, seed + 127) >= place) continue
      const height = this.groundAt(x, z)
      if (height === undefined) continue
      const y = height - 0.010
      const offset = count * 4
      anchor[offset] = x
      anchor[offset + 1] = y
      anchor[offset + 2] = z
      anchor[offset + 3] = terrainRandom(gz, gx, seed + 433)
      const patch = terrainNoise(x * 0.66, z * 0.66, seed + 77) * 0.70 + terrainNoise(x * 2.8, z * 2.8, seed + 47) * 0.30
      const variation = terrainRandom(gx, gz, seed + 241)
      const colony = THREE.MathUtils.lerp(variation, patch, 0.44 + grass.clumping * 0.56)
      const stem = THREE.MathUtils.smoothstep(colony, 0.40, 0.76)
      const scale = (0.27 + 0.98 * stem) * (0.77 + variation * 0.46) * (1 - sample.wear * 0.48) * clearance
      const slopeX = ((this.groundAt(x + 0.056, z) ?? height) - height) / 0.056
      const slopeZ = ((this.groundAt(x, z + 0.056) ?? height) - height) / 0.056
      traits[offset] = scale
      traits[offset + 1] = patch
      traits[offset + 2] = THREE.MathUtils.clamp(slopeX, -2.5, 2.5)
      traits[offset + 3] = THREE.MathUtils.clamp(slopeZ, -2.5, 2.5)
      color.setHex(Number.parseInt(sample.color.slice(1), 16))
      tint[count * 3] = Math.round(color.r * 255)
      tint[count * 3 + 1] = Math.round(color.g * 255)
      tint[count * 3 + 2] = Math.round(color.b * 255)
      count++
      low = Math.min(low, y); high = Math.max(high, y)
    }
    if (!count) return
    const lift = grass.heightMm / 1000 * 2.2, padding = lift * 1.25 + 0.16
    const bounds = new THREE.Box3(new THREE.Vector3(cx * chunkSize - padding, low, cz * chunkSize - padding),
      new THREE.Vector3((cx + 1) * chunkSize + padding, high + lift, (cz + 1) * chunkSize + padding))
    return { anchor: anchor.slice(0, count * 4), traits: traits.slice(0, count * 4), tint: tint.slice(0, count * 3), bounds }
  }

  private remember(key: string, data?: GrassData) {
    // 32 high-detail cells occupy at most 817 kB, including cells evicted
    // from the GPU. Never retain a mesh or Three.js buffer in this cache.
    if (this.prepared.size >= 32) this.prepared.delete(this.prepared.keys().next().value!)
    this.prepared.set(key, data)
  }

  private createChunk(cx: number, cz: number, key: string): GrassChunk | undefined {
    const data = this.prepared.has(key) ? this.prepared.get(key) : finishBuild(this.sampleChunk(cx, cz))
    this.prepared.delete(key)
    if (!data) return
    const { anchor, traits, tint, bounds } = data
    const count = anchor.length / 4
    const geometry = this.tracker.trackGeometry(new THREE.InstancedBufferGeometry())
    geometry.setIndex(new THREE.BufferAttribute(this.bladeMesh.indices.slice(), 1))
    geometry.setAttribute('position', new THREE.BufferAttribute(this.bladeMesh.positions.slice(), 3))
    geometry.setAttribute('grassAnchor', new THREE.InstancedBufferAttribute(anchor, 4))
    geometry.setAttribute('grassTraits', new THREE.InstancedBufferAttribute(traits, 4))
    geometry.setAttribute('grassGroundTint', new THREE.InstancedBufferAttribute(tint, 3, true))
    geometry.instanceCount = count
    geometry.boundingBox = bounds
    geometry.boundingSphere = geometry.boundingBox.getBoundingSphere(new THREE.Sphere())
    const mesh = new THREE.Mesh(geometry, this.material)
    mesh.name = 'natural-grass-chunk'
    mesh.raycast = () => {}
    mesh.castShadow = false
    mesh.receiveShadow = true
    this.group.add(mesh)
    return { mesh, count }
  }

  private collectCandidates(camera: RenderCamera) {
    camera.updateMatrixWorld()
    this.frustum.setFromProjectionMatrix(this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const { far } = this.budget
    const { bounds, candidates } = this
    const x0 = Math.floor(Math.max(bounds.minX, camera.position.x - far) / chunkSize)
    const z0 = Math.floor(Math.max(bounds.minZ, camera.position.z - far) / chunkSize)
    const x1 = Math.ceil(Math.min(bounds.maxX, camera.position.x + far) / chunkSize)
    const z1 = Math.ceil(Math.min(bounds.maxZ, camera.position.z + far) / chunkSize)
    candidates.length = 0
    for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) {
      this.boundsBox.min.set(x * chunkSize - 0.25, this.elevations[0], z * chunkSize - 0.25)
      this.boundsBox.max.set((x + 1) * chunkSize + 0.25, this.elevations[1], (z + 1) * chunkSize + 0.25)
      const distance = this.boundsBox.distanceToPoint(camera.position)
      if (distance < far && this.frustum.intersectsBox(this.boundsBox)) candidates.push({ x, z, distance })
    }
    candidates.sort((a, b) => a.distance - b.distance)
    return candidates
  }

  /** Warm the first two frames of a saved arrival without allocating Three
   * resources, touching the current draw order or spending its build budget. */
  *primeSteps(camera: RenderCamera): BuildSteps<void> {
    const field = this.field
    const cells = this.collectCandidates(camera).slice()
    let builds = 6
    for (const { x, z } of cells) {
      if (field !== this.field || this.tracker.isDisposed()) return
      const key = `${x},${z}`
      if (this.emptyChunks.has(key) || this.chunks.has(key)) continue
      if (!this.prepared.has(key)) {
        const data = yield* this.sampleChunk(x, z)
        if (field !== this.field || this.tracker.isDisposed()) return
        if (!this.emptyChunks.has(key) && !this.chunks.has(key)) this.remember(key, data)
        yield
      }
      if (!--builds) return
    }
  }

  update(camera: RenderCamera, elapsedSec: number, wind?: THREE.Vector2,
    atlas?: import('./environment-atlas.js').EnvironmentAtlas, effect?: EffectFrame): void {
    const fast = effect?.fast === true
    const detail = effect?.detailScale ?? 1
    this.shelter.value = atlas?.texture ?? null
    if (atlas) this.region.copy(atlas.region)
    this.time.value = elapsedSec
    if (wind) {
      this.breeze.copy(wind).multiplyScalar(this.settings.grass.windStrength)
      this.wave.copy(wind).setLength(grassWave.frequency)
    } else {
      this.breeze.copy(this.baseWind)
      this.wave.copy(this.baseWind).setLength(grassWave.frequency)
    }
    this.footprints?.upload()
    const projection = camera.projectionMatrix.elements
    const framingChanged = this.detail !== detail || this.fast !== fast || this.aspect !== projection[0] || this.fov !== projection[5] ||
      this.cameraPosition.distanceToSquared(camera.position) >= 0.0025 || this.cameraRotation.angleTo(camera.quaternion) >= 0.008
    if (!this.pending && !framingChanged) return
    if (framingChanged) this.outsideView.clear()
    this.pending = false
    this.fast = fast
    this.detail = detail
    this.aspect = projection[0]; this.fov = projection[5]
    this.cameraPosition.copy(camera.position); this.cameraRotation.copy(camera.quaternion)
    const { near, far } = this.budget
    const candidates = this.collectCandidates(camera)
    for (const chunk of this.chunks.values()) chunk.mesh.visible = false
    this.visibleChunks = this.visibleTufts = 0
    let builds = fast ? 0 : Math.ceil(3 * detail)
    const visible = Math.ceil((fast ? 8 : this.budget.visible) * Math.sqrt(detail))
    for (const { x, z, distance } of candidates) {
      if (this.visibleChunks >= visible) break
      const key = `${x},${z}`
      if (this.outsideView.has(key)) continue
      if (this.emptyChunks.delete(key)) {
        this.emptyChunks.add(key)
        continue
      }
      let chunk = this.chunks.get(key)
      // Keep displaying a dirty tile until there is budget to replace it.
      if (chunk?.dirty) {
        if (builds > 0) {
          this.chunks.delete(key)
          this.group.remove(chunk.mesh)
          this.tracker.disposeGeometry(chunk.mesh.geometry)
          chunk = undefined
        } else this.pending = true
      }
      if (chunk === undefined) {
        if (builds <= 0) { this.pending = true; continue }
        chunk = this.createChunk(x, z, key)
        builds--
      } else this.chunks.delete(key)
      if (!chunk) {
        this.emptyChunks.add(key)
        continue
      }
      this.chunks.set(key, chunk)
      if (!this.frustum.intersectsBox(chunk.mesh.geometry.boundingBox!)) {
        this.outsideView.add(key)
        continue
      }
      const fraction = fast ? .2 : 1 - 0.84 * THREE.MathUtils.smoothstep(distance, near * 0.63, far)
      chunk.mesh.geometry.instanceCount = Math.max(1, Math.round(chunk.count * fraction * (1 - (1 - detail) * THREE.MathUtils.smoothstep(distance, 2, near))))
      chunk.mesh.visible = true
      this.visibleChunks++
      this.visibleTufts += chunk.mesh.geometry.instanceCount
    }
    for (const [key, chunk] of this.chunks) {
      if (this.chunks.size <= this.budget.cache) break
      if (chunk.mesh.visible) continue
      if (!chunk.dirty && !chunk.originalY) {
        const geometry = chunk.mesh.geometry
        this.remember(key, { anchor: geometry.getAttribute('grassAnchor').array as Float32Array,
          traits: geometry.getAttribute('grassTraits').array as Float32Array,
          tint: geometry.getAttribute('grassGroundTint').array as Uint8Array, bounds: geometry.boundingBox! })
      }
      this.group.remove(chunk.mesh)
      this.tracker.disposeGeometry(chunk.mesh.geometry)
      this.chunks.delete(key)
    }
    // Remember every empty candidate a stationary camera can see, without keeping empty meshes.
    const emptyLimit = (Math.ceil(far * 2 / chunkSize) + 2) ** 2
    for (const key of this.emptyChunks) {
      if (this.emptyChunks.size <= emptyLimit) break
      this.emptyChunks.delete(key)
    }
  }

  stamp(xM: number, yM: number, zM: number, elapsedSec: number, radiusM = 0, fromX = xM, fromZ = zM): void {
    if (this.settings.grass.bend <= 0 || this.tracker.isDisposed() ||
      ![xM, yM, zM, elapsedSec, radiusM, fromX, fromZ].every(Number.isFinite)) return
    const ground = this.groundAt(xM, zM)
    if (ground === undefined || Math.abs(yM - ground) > 0.52 || this.isProtected(Math.round(xM * 1000), Math.round(zM * 1000))) return
    const radius = this.settings.grass.radiusMm / 1000 + THREE.MathUtils.clamp(radiusM, 0, 2)
    if (radius <= 0) return
    // A direct edit across the map is a fresh contact. Only trace reasonably local drags.
    if (Math.hypot(xM - fromX, zM - fromZ) > 8) { fromX = xM; fromZ = zM }
    this.enableFootprints().stamp(fromX, fromZ, xM, zM, radius, elapsedSec)
  }

  private enableFootprints() {
    if (!this.footprints) {
      const { minX, minZ } = this.bounds
      this.footprints = new GrassFootprints(minX, minZ, this.footprintBend.value.y)
      this.footprintTexture.value = this.tracker.trackTexture(this.footprints.texture)
      this.footprintOrigin.value.copy(this.footprints.origin)
      this.footprintBend.value.x = this.settings.grass.bend
    }
    return this.footprints
  }

  get refining() { return this.pending }

  /** Follow a live stroke without reseeding the blades. Keep their exact
   * triangle contact at rest, including the small offset below the soil. */
  followRelief(target?: TerrainHeightfieldV2): void {
    const source = this.view.floor.heightfield
    if (!this.relief && target === source) return
    if (!this.relief || this.relief.target !== target) {
      for (const chunk of this.chunks.values()) {
        if (!chunk.originalY) continue
        const anchor = chunk.mesh.geometry.getAttribute('grassAnchor')
        for (let i = 0; i < chunk.count; i++) anchor.setY(i, chunk.originalY[i])
        anchor.needsUpdate = true
        chunk.originalY = undefined
        chunk.mesh.frustumCulled = true
      }
      this.relief = undefined
      if (target === source) return
      const changes = reliefChanges(this.view, { ...this.view, floor: { ...this.view.floor, heightfield: target } })
      // A new audience projection may clone an unchanged heightfield. Cache
      // that identity without validating and decoding both grids again.
      if (changes?.length === 0) {
        this.relief = { target }
        return
      }
      const before = source && decodeHeightfieldRle(source), after = target && decodeHeightfieldRle(target)
      this.relief = { target, changes, delta: (x, z) => ((target ? sampleHeightfieldMm(target, x, z, after) : 0)
        - (source ? sampleHeightfieldMm(source, x, z, before) : 0)) / 1000 }
    }
    const { changes, delta } = this.relief
    if (!delta) return
    for (const [key, chunk] of this.chunks) {
      if (!chunk.mesh.visible || chunk.originalY || (changes && !touchesChunk(key, changes, 300))) continue
      const anchor = chunk.mesh.geometry.getAttribute('grassAnchor')
      const original = chunk.originalY = new Float32Array(chunk.count)
      for (let i = 0; i < chunk.count; i++) {
        original[i] = anchor.getY(i)
        anchor.setY(i, original[i] + delta(Math.round(anchor.getX(i) * 1000), Math.round(anchor.getZ(i) * 1000)))
      }
      anchor.needsUpdate = true
      chunk.mesh.frustumCulled = false
    }
  }

  updateContacts(view: WorldViewV2, field: NaturalField, changes: BoundsMm[]) {
    this.view = view
    this.field = field
    // Only the jittered anchor can extend past a tile. The ground and
    // therefore the neighbouring slope samples have not moved.
    for (const [key, chunk] of this.chunks) if (touchesChunk(key, changes, 300)) chunk.dirty = true
    for (const key of this.emptyChunks) if (touchesChunk(key, changes, 300)) this.emptyChunks.delete(key)
    for (const key of this.prepared.keys()) if (touchesChunk(key, changes, 300)) this.prepared.delete(key)
    this.outsideView.clear()
    this.pending = true
  }

  inherit(previous: NaturalGrassRendering | undefined, retainPrevious = false): void {
    if (previous === this) return
    if (previous?.footprints && this.settings.grass.bend > 0) this.enableFootprints().inherit(previous.footprints)
    if (!previous || previous.budget !== this.budget || this.view.audience !== 'gm') return
    if (previous.relief) previous.followRelief(previous.view.floor.heightfield)
    const changes = naturalChanges(previous.view, this.view)
    if (!changes) return
    const sampled = (view: WorldViewV2) => view.environment.stageMode === 'landscape' || hasNonZeroHeightfield(view.floor.heightfield)
    if (sampled(this.view) !== sampled(previous.view)) return
    // Roots can jitter past the chunk edge and read a neighbouring triangle
    // for the blade slope. Include one full grid interval in either direction.
    const pad = 300 + Math.max(500, this.view.boundsMm.width / 256, this.view.boundsMm.height / 256)
    for (const [key, chunk] of previous.chunks) {
      // A reversible edit keeps each version's changed cells. Only the
      // unchanged geometry moves back and forth between the two trackers.
      if (this.chunks.has(key) || this.emptyChunks.has(key)) continue
      if (touchesChunk(key, changes, pad)) {
        if (retainPrevious) continue
        chunk.dirty = true
      }
      this.prepared.delete(key)
      previous.tracker.transferGeometry(chunk.mesh.geometry, this.tracker)
      chunk.mesh.material = this.material
      this.group.add(chunk.mesh)
      this.chunks.set(key, chunk)
      previous.chunks.delete(key)
    }
    for (const key of previous.emptyChunks) {
      if (!this.chunks.has(key) && !touchesChunk(key, changes, pad)) this.emptyChunks.add(key)
    }
    // Undo can reactivate the donor without moving the camera at all.
    for (const grass of [this, previous]) {
      grass.outsideView.clear()
      grass.pending = true
    }
  }

  pressureAt(xM: number, zM: number, elapsedSec: number): number {
    return (this.footprints?.pressureAt(xM, zM, elapsedSec) ?? 0) * this.settings.grass.bend
  }

  stats() {
    return { chunks: this.visibleChunks, tufts: this.visibleTufts, cachedChunks: this.chunks.size }
  }
}
