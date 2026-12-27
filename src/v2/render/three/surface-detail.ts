import * as THREE from 'three'
import type { RenderFeatures, SurfaceDetailKind, SurfaceDetailRecipe, WorldViewV2, resolveVisuals } from '@sceneweave/core'
import { hasNonZeroHeightfield } from '@sceneweave/terrain'
import type { EffectFrame } from './effect-frame.js'
import type { ThreeQuality } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { builtinMaterialColor } from './builtin-material-color.js'
import { lampAtlasId, plainLampShader, wrapsWithLampShader } from './lamp-shadows.js'
import { surfaceNoiseTexture, surfaceWaterDetails, surfaceWaterTexture, type SurfaceWaterDetails } from './surface-detail-textures.js'

export { surfaceWaterDetails, type SurfaceWaterDetails } from './surface-detail-textures.js'

type SurfaceSettings = ReturnType<typeof resolveVisuals>['surface']
type SurfaceFrame = Pick<EffectFrame, 'features' | 'quality' | 'purpose' | 'fast' | 'detailScale'>

export interface SurfaceDetailOptions {
  kind: SurfaceDetailKind
  recipe?: SurfaceDetailRecipe
  quality?: ThreeQuality
  elevationMm: number
  water?: SurfaceWaterDetails
  waterLayer?: SurfaceWaterLayer
  imported?: boolean
  localGrain?: 'x' | 'y' | 'z'
  pathShade?: number
  mossTint?: THREE.ColorRepresentation
}

// The signed amount distinguishes a post (with a contact gradient) from a
// tread or rail. Keep it out of serialized objects and program identities.
export const nativePathShading = new WeakMap<THREE.BufferGeometry, number>()

const kinds: Record<SurfaceDetailKind, number> = { wall: 0, stone: 1, wood: 2, roof: 3, terrain: 4 }
const frames = new WeakMap<ResourceTracker, { value: THREE.Vector4 }>()
const rockScales = new WeakMap<ResourceTracker, number>()
const surfaceEnabled = new WeakMap<ResourceTracker, boolean>()
const noiseOwners = new WeakMap<ResourceTracker, ResourceTracker>()

interface SurfaceWaterLayer {
  readonly id: number
  readonly swShoreAtlas: { value: THREE.DataTexture | null }
  readonly swShoreRect: { value: THREE.Vector4 }
  readonly swShoreElevations: { value: THREE.Vector2 }
  view?: WorldViewV2
  signature?: string
}

const waterLayers = new WeakMap<ResourceTracker, Map<string, SurfaceWaterLayer>>()

/** Refit one floor's material waterline on view changes without recompiling its materials. */
export function setSurfaceDetailWater(tracker: ResourceTracker, view: WorldViewV2): SurfaceWaterLayer {
  let floors = waterLayers.get(tracker)
  if (!floors) { floors = new Map(); waterLayers.set(tracker, floors) }
  const key = JSON.stringify([view.sourceId, view.floor.id, view.audience])
  let layer = floors.get(key)
  if (!layer) {
    layer = { id: ++lastWaterId, swShoreAtlas: { value: null }, swShoreRect: { value: new THREE.Vector4(0, 0, 0, 0) },
      swShoreElevations: { value: new THREE.Vector2() } }
    floors.set(key, layer)
  }
  if (tracker.isDisposed() || layer.view === view) return layer
  layer.view = view
  if (surfaceEnabled.get(tracker) !== false) refreshSurfaceWaterLayer(tracker, key, layer, view)
  return layer
}

function refreshSurfaceWaterLayer(tracker: ResourceTracker, key: string, layer: SurfaceWaterLayer, view: WorldViewV2) {
  const masked = view.audience === 'player' && view.privacyMasks.length > 0
  const waters = masked ? [] : view.terrainAreas.filter(item => item.kind === 'water')
  const signature = waters.length ? JSON.stringify([view.floor.elevationMm, view.floor.implicitWaterLevel,
    hasNonZeroHeightfield(view.floor.heightfield), waters.map(item => [item.polygonMm, item.elevationMm, item.fluid?.liquid, item.fluid?.surfaceElevationMm])]) : ''
  if (layer.signature === signature) return
  layer.signature = signature
  const old = layer.swShoreAtlas.value
  const data = signature ? surfaceWaterDetails(view) : undefined
  if (!data) {
    if (old) tracker.disposeTexture(old)
    layer.swShoreAtlas.value = null
    layer.swShoreRect.value.set(0, 0, 0, 0)
    return
  }
  // Terrain, props and walls have separate owners but read the same
  // immutable projection. A changed shape takes a new source even when
  // dimensions match, so a pending edit cannot mutate a visible sibling.
  if (old) tracker.disposeTexture(old)
  const texture = tracker.trackTexture(new THREE.DataTexture(data.pixels, data.width, data.height))
  texture.name = 'Sceneweave editable shore elevations'
  texture.magFilter = texture.minFilter = THREE.NearestFilter
  // A layer-filtered floor copy can have a different view object and still
  // produce an identical shoreline. Share only byte-identical projections
  // within the same project, audience and floor. Owners keep separate handles.
  const shared = shoreSources.get(key)?.deref()
  const image = shared?.data
  if (shared && image?.width === data.width && image.height === data.height &&
    (image.data === data.pixels || data.pixels.every((value, i) => value === image.data?.[i]))) texture.source = shared
  else {
    for (const [id, source] of shoreSources) if (!source.deref()) shoreSources.delete(id)
    shoreSources.set(key, new WeakRef(texture.source))
  }
  texture.needsUpdate = true
  layer.swShoreAtlas.value = texture
  layer.swShoreRect.value.copy(data.region)
  layer.swShoreElevations.value.copy(data.elevations)
}

const shoreSources = new Map<string, WeakRef<THREE.DataTexture['source']>>()

export function frameUniform(tracker: ResourceTracker, quality: ThreeQuality = 'high') {
  let state = frames.get(tracker)
  if (!state) {
    state = { value: new THREE.Vector4(quality === 'balanced' ? .55 : 1, 1, 0, 0) }
    frames.set(tracker, state)
  }
  return state
}

export function rockFrameUniform(tracker: ResourceTracker, quality?: ThreeQuality) {
  const frame = frameUniform(tracker, quality)
  const value = new THREE.Vector4()
  return { get value() {
    const scale = rockScales.get(tracker)
    return scale === undefined ? frame.value : value.copy(frame.value).setX(scale)
  } }
}

function rockScale(features: RenderFeatures, cap: number) {
  return Math.min(cap, features.detail.rockDetail === 'full' ? 1 : features.detail.rockDetail === 'standard' ? .55 : 0)
}

export function setSurfaceDetailFeatures(tracker: ResourceTracker, features: RenderFeatures): void {
  if (tracker.isDisposed()) return
  rockScales.set(tracker, rockScale(features, 1))
  const enabled = features.detail.surfaceShader
  if (surfaceEnabled.get(tracker) === enabled) return
  surfaceEnabled.set(tracker, enabled)
  frameUniform(tracker).value.x = +enabled
  if (!enabled) {
    noiseOwners.get(tracker)?.disposeAll()
    noiseOwners.delete(tracker)
  }
  for (const [key, layer] of waterLayers.get(tracker) ?? []) {
    if (enabled && layer.view) refreshSurfaceWaterLayer(tracker, key, layer, layer.view)
    else if (layer.swShoreAtlas.value) {
      tracker.disposeTexture(layer.swShoreAtlas.value)
      layer.swShoreAtlas.value = null
      layer.swShoreRect.value.set(0, 0, 0, 0)
      layer.signature = undefined
    }
  }
}

function surfaceGrain(tracker: ResourceTracker) {
  const enabled = surfaceEnabled.get(tracker)
  if (tracker.isDisposed() || enabled === false) return null
  if (enabled === undefined) return surfaceNoiseTexture(tracker)
  let owner = noiseOwners.get(tracker)
  if (!owner) {
    const created = new ResourceTracker()
    const detach = tracker.onDispose(() => created.disposeAll())
    created.onDispose(detach)
    noiseOwners.set(tracker, owner = created)
  }
  return surfaceNoiseTexture(owner)
}

/** Fast viewport gestures skip microdetail branches. Captures and export keep full detail. */
export function setSurfaceDetailFrame(tracker: ResourceTracker, frame: SurfaceFrame, settings?: SurfaceSettings) {
  const state = frameUniform(tracker)
  const cap = frame.purpose !== 'viewport' ? 1 : frame.fast ? 0 : frame.detailScale ?? 1
  if (frame.features) {
    setSurfaceDetailFeatures(tracker, frame.features)
    rockScales.set(tracker, rockScale(frame.features, cap))
  }
  state.value.x = frame.features?.detail.surfaceShader === false ? 0 : Math.min(cap, frame.purpose !== 'viewport' || frame.quality === 'high' ? 1 : .55)
  if (settings) setSurfaceDetailSettings(tracker, settings)
}

export function setSurfaceDetailSettings(tracker: ResourceTracker, settings: SurfaceSettings) {
  const { value } = frameUniform(tracker)
  value.y = settings.relief / 100
  value.z = settings.wet / 100
  value.w = (100 - settings.drying) / 100
}

const vertex = /* glsl */ `
uniform vec4 swDetailPlacement;
varying vec4 swDetailWorld;
varying vec3 swDetailLocal;
#ifdef SW_BATCH_LOCAL_GRAIN
  attribute vec3 swOriginalPosition;
#endif
`

const vertexPosition = /* glsl */ `
vec4 swDetailPosition = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
  swDetailPosition = batchingMatrix * swDetailPosition;
#endif
#ifdef USE_INSTANCING
  swDetailPosition = instanceMatrix * swDetailPosition;
#endif
swDetailWorld = vec4((modelMatrix * swDetailPosition).xyz, 1.0);
#ifdef SW_BATCH_LOCAL_GRAIN
  swDetailLocal = swOriginalPosition;
#else
  swDetailLocal = transformed;
#endif
// Reconstruct the exported vertex value without another USE_COLOR variant.
// Native paths are rigid and their batched normals already include rotation.
if (swDetailPlacement.w != 0.0) {
  float pathUp = clamp((mat3(modelMatrix) * normal).y, -1.0, 1.0);
  float foot = swDetailPlacement.w < 0.0 && swDetailLocal.y < 0.0 ? 0.12 : 0.0;
  swDetailWorld.w = floor(255.0 * (1.0 - abs(swDetailPlacement.w) * (1.0 - pathUp) - foot) + 0.5) / 255.0;
}
`

const fragment = /* glsl */ `
varying vec4 swDetailWorld;
varying vec3 swDetailLocal;
uniform sampler2D swSurfaceNoise;
uniform vec4 swDetailFrame;
uniform vec4 swDetailRecipe;
uniform vec4 swDetailPlacement;
uniform vec3 swDetailMoss;
#ifdef SW_SURFACE_WATER
  uniform sampler2D swShoreAtlas;
  uniform vec4 swShoreRect;
  uniform vec2 swShoreElevations;
#endif

vec4 swDetailSample( vec3 p, vec3 weight ) {
  vec4 detail = vec4(0.0);
  if (swDetailFrame.x > 0.75) {
    detail = texture2D(swSurfaceNoise, p.zy) * weight.x
      + texture2D(swSurfaceNoise, p.xz) * weight.y
      + texture2D(swSurfaceNoise, p.xy) * weight.z;
  } else {
    vec2 uv = weight.y >= max(weight.x, weight.z) ? p.xz
      : weight.x > weight.z ? p.zy : p.xy;
    detail = texture2D(swSurfaceNoise, uv);
  }
  return detail;
}

float swDetailShore( vec3 world ) {
#ifdef SW_SURFACE_WATER
  if (swShoreRect.z <= 0.0) return 0.0;
  vec2 uv = (world.xz - swShoreRect.xy) * swShoreRect.zw;
  if (all(greaterThanEqual(uv,vec2(0.0))) && all(lessThanEqual(uv,vec2(1.0)))) {
    vec4 shore = texture2D(swShoreAtlas, uv);
    float surface = swShoreElevations.x + shore.r * swShoreElevations.y;
    float edge = world.y - surface;
    float damp = (1.0 - smoothstep(0.12,0.78,edge)) * smoothstep(-0.75,-0.18,edge);
    return damp * smoothstep(0.02,0.95,shore.g) * shore.a;
  }
#endif
  return 0.0;
}

vec3 swDetailNormal( vec3 base, vec3 vx, vec3 vy, float height ) {
  vec3 ax = cross(vy, base);
  vec3 ay = cross(base, vx);
  float area = dot(vx, ax);
  vec3 bump = sign(area) * (ax * dFdx(height) + ay * dFdy(height));
  return normalize(max(1e-9, abs(area)) * base - bump);
}
`

const finish = /* glsl */ `
diffuseColor.rgb *= swDetailWorld.w;
if (swDetailFrame.x > 0.0) {
  vec3 worldDx = dFdx(swDetailWorld.xyz);
  vec3 worldDy = dFdy(swDetailWorld.xyz);
  vec3 plane = cross(worldDx, worldDy);
  vec3 steepness = abs(plane) / max(1e-10, length(plane));
  vec3 weights = steepness * steepness;
  weights = weights * weights;
  weights /= max(1e-10, weights.x + weights.y + weights.z);
  float kind = swDetailPlacement.y;
  float timber = 1.0 - step(0.1,abs(kind - 2.0));
  float ceramic = 1.0 - step(0.1,abs(kind - 3.0));
  float terrain = step(3.5,kind);
  float stone = max(terrain, 1.0 - step(0.1,abs(kind - 1.0)));
  float masonry = 1.0 - step(1.5,kind);
  vec4 grain = swDetailSample(swDetailWorld.xyz * (0.59 + kind * 0.06), weights);
  float weather = grain.b;
  float relief = mix(grain.r - 0.5, (grain.g - 0.46) * 0.64 + (grain.r - 0.5) * 0.36, stone);
  if (timber > 0.0) {
    vec3 wood = swDetailLocal;
    if (swDetailPlacement.z < 0.5) wood = swDetailWorld.xyz;
    vec2 axis = swDetailPlacement.z > 2.5 ? wood.zx
      : swDetailPlacement.z > 1.5 ? wood.yz : wood.xz;
    vec2 strand = axis * vec2(0.22, 1.65);
    float grainNoise = texture2D(swSurfaceNoise, strand).r;
    float growth = 1.0 - abs(fract(strand.y * 11.0 + grainNoise * 0.28) - 0.5) * 2.0;
    float stripe = mix(0.5,growth,1.0 - smoothstep(0.2,0.82,fwidth(strand.y * 11.0)));
    relief = (grainNoise - 0.5) * 0.62 + (stripe - 0.5) * 0.38;
  }
  float effective = swDetailFrame.x * swDetailRecipe.w;
  float up = clamp((normal * mat3(viewMatrix)).y, 0.0, 1.0);
  float cliff = terrain * (1.0 - smoothstep(0.53,0.76,up));
  float band = mix(weather, grain.a, 0.2);
  float crease = (1.0 - smoothstep(0.04,0.31,grain.g)) * (0.25 + 0.75 * band);
  float groundLine = swDetailWorld.y - swDetailPlacement.x;
  float capillary = (1.0 - smoothstep(0.10, 0.68 + weather * 0.35, groundLine))
    * smoothstep(-0.22,-0.05,groundLine) * (1.0 - up * 0.8);
  float wallFace = masonry * (1.0 - smoothstep(0.15,0.72,up));
  float wallBase = wallFace * (1.0 - smoothstep(0.05,0.55,groundLine))
    * (0.82 + 0.18 * weather) * swDetailRecipe.y;
  capillary *= 1.0 - wallFace * 0.48;
  float nearWater = swDetailShore(swDetailWorld.xyz);
  float wet = clamp(max(nearWater,capillary * (0.54 + weather * 0.46))
    * swDetailRecipe.y * (0.78 + swDetailFrame.z + swDetailFrame.w * 0.25),0.0,1.0);
  float mottling = smoothstep(0.48,0.81,weather + grain.r * 0.12);
  float moss = clamp((wet * 1.12 + cliff * crease * 0.5) * mottling * swDetailRecipe.z,0.0,1.0);
  moss *= smoothstep(0.0,0.38,up);
  float oxide = max(ceramic, metalnessFactor * 0.72) * swDetailRecipe.y
    * smoothstep(0.63,0.91,weather + grain.r * 0.24);
  float mineral = (grain.r - 0.5) * 0.62 + (weather - 0.5) * 0.38;
  relief += masonry * mineral * 0.24;
  vec3 paint = diffuseColor.rgb * (1.0 + relief * 0.16 * swDetailRecipe.x);
  paint *= 1.0 + masonry * mineral * swDetailRecipe.x * vec3(0.10,0.11,0.13);
  paint *= 1.0 - wallBase * vec3(0.085,0.14,0.18);
  // Mineral firing varies the hue over broad patches and across nearby courses.
  float firing = (weather - 0.5) * 0.72 + (grain.a - 0.5) * 0.28;
  paint *= 1.0 + ceramic * firing * (swDetailRecipe.x * 0.34 + swDetailRecipe.y * 0.66)
    * vec3(0.22,0.025,-0.23);
  paint *= 1.0 + cliff * swDetailRecipe.x * (0.09 * (band - 0.5) - 0.045 * crease);
  paint *= 1.0 - wet * vec3(0.31,0.34,0.37);
  paint = mix(paint, swDetailMoss * (0.6 + 0.65 * band), min(0.64,moss + oxide * 0.28));
  diffuseColor.rgb = mix(diffuseColor.rgb,paint,effective);
  roughnessFactor = mix(roughnessFactor, clamp(roughnessFactor - wet * 0.28 + moss * 0.17 + cliff * crease * 0.12,0.095,1.0), effective);
  metalnessFactor *= 1.0 - effective * oxide * 0.25;
  float height = (relief * 0.006 - cliff * crease * 0.005) * swDetailRecipe.x * effective * swDetailFrame.y;
  if (swDetailFrame.y > 0.0) normal = swDetailNormal(normal, dFdx(-vViewPosition), dFdy(-vViewPosition), height);
}
`

type Standard = THREE.MeshStandardMaterial
const variants = new WeakMap<ResourceTracker, WeakMap<Standard, Map<string, Standard>>>()
const installed = new WeakSet<Standard>()
const batchable = new WeakMap<THREE.Material, {
  hooks: readonly [THREE.Material['onBeforeCompile'], THREE.Material['customProgramCacheKey']]
  worldGrain: boolean
  uniformKey: string
}>()
const instanceColors = new WeakMap<THREE.Material, { base: Standard; multiplier: THREE.Color }>()
const waterIds = new WeakMap<SurfaceWaterDetails, number>()
let lastWaterId = 0

function waterId(water?: SurfaceWaterDetails) {
  if (!water) return 0
  let id = waterIds.get(water)
  if (id === undefined) { id = ++lastWaterId; waterIds.set(water, id) }
  return id
}

export function isInstancedSurfaceDetailMaterial(material: THREE.Material): boolean {
  const batch = batchable.get(material)
  return batch !== undefined && ((material.onBeforeCompile === batch.hooks[0] && material.customProgramCacheKey === batch.hooks[1])
    || wrapsWithLampShader(material, batch.hooks))
}

export function isWorldSurfaceDetailMaterial(material: THREE.Material) {
  return batchable.get(material)?.worldGrain === true && isInstancedSurfaceDetailMaterial(material)
}

export function mergedSurfaceDetail(material: THREE.Material) {
  return isInstancedSurfaceDetailMaterial(material) ? batchable.get(material) : undefined
}

export function surfaceDetailInstanceColor(material: THREE.Material) {
  const color = instanceColors.get(material)
  if (!color) return
  const { base, multiplier } = color
  if (!(material instanceof THREE.MeshStandardMaterial)) return
  const same = material.color.r === Math.min(1, base.color.r * multiplier.r)
    && material.color.g === Math.min(1, base.color.g * multiplier.g)
    && material.color.b === Math.min(1, base.color.b * multiplier.b)
    && material.roughness === base.roughness && material.metalness === base.metalness && material.map === base.map
    && material.normalMap === base.normalMap && material.bumpMap === base.bumpMap
  if (same) return color
}

function installSurfaceShader(source: Standard, material: Standard, hasWater: boolean, uniforms: object) {
  const previous = source.onBeforeCompile, previousKey = source.customProgramCacheKey
  const defaultKey = previousKey === THREE.Material.prototype.customProgramCacheKey ? previous.toString() : undefined
  material.customProgramCacheKey = () => (defaultKey ?? previousKey.call(source)) + (hasWater ? '/sw-surface/water' : '/sw-surface/dry')
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer)
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = vertex + shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n' + vertexPosition)
    shader.fragmentShader = (hasWater ? '#define SW_SURFACE_WATER\n' : '') + fragment + shader.fragmentShader.replace(
      '#include <clearcoat_normal_fragment_begin>', finish + '\n#include <clearcoat_normal_fragment_begin>')
  }
}

/** Compile-only samples never draw. Use the exact editable shader without
 * preparing noise textures or a projection of the floor's waterline. */
export function stageSurfaceShader(sample: Standard, recipe?: SurfaceDetailRecipe) {
  if (recipe && (recipe.relief || recipe.staining || recipe.moss) && !sample.transparent && !sample.emissive.getHex()) {
    installSurfaceShader(sample, sample, true, {})
  }
}

/** Clone the assigned lit material, retain upstream GLSL and all authored PBR textures. */
export function attachSurfaceDetail(source: Standard, tracker: ResourceTracker, options: SurfaceDetailOptions): Standard {
  const { kind, recipe, quality, water, waterLayer, imported, localGrain, mossTint } = options
  if (!recipe || (!recipe.relief && !recipe.staining && !recipe.moss) || tracker.isDisposed() || installed.has(source)
    || source.userData.pulsing === true || source.transparent
    || (source instanceof THREE.MeshPhysicalMaterial && source.transmission > 0)) return source
  const weight = imported ? recipe.importedWeight : source.normalMap || source.bumpMap ? 0.43 : source.map ? 0.72 : 1
  if (!weight) return source
  const moss = new THREE.Color(mossTint ?? '#87946f')
  const grain = localGrain === 'z' ? 3 : localGrain === 'y' ? 2 : localGrain === 'x' ? 1 : 0
  // Geometry batches share actual material objects. Retain their complete
  // uniform identity here and keep it out of Three's GLSL program cache.
  const variantKey = [kind, recipe.relief, recipe.staining, recipe.moss, weight, grain, options.pathShade ?? 0,
    options.elevationMm, moss.r, moss.g, moss.b, waterLayer?.id ?? waterId(water)].join('/')
  let sourceVariants = variants.get(tracker)
  if (!sourceVariants) { sourceVariants = new WeakMap(); variants.set(tracker, sourceVariants) }
  let materials = sourceVariants.get(source)
  if (!materials) { materials = new Map(); sourceVariants.set(source, materials) }
  const existing = materials.get(variantKey)
  if (existing) return existing

  const colored = builtinMaterialColor(source, new Map())
  let instanceBase: Standard | undefined
  if (colored && colored.base instanceof THREE.MeshStandardMaterial) {
    const detailedBase = attachSurfaceDetail(colored.base, tracker, options)
    if (isInstancedSurfaceDetailMaterial(detailedBase)) instanceBase = detailedBase
  }

  const material = tracker.trackMaterial(source.clone(), true)
  material.onBeforeRender = source.onBeforeRender
  if (source.defines) material.defines = { ...source.defines }
  const hasWater = Boolean(waterLayer || water)
  const frame = frameUniform(tracker, quality)
  const uniforms = {
    swSurfaceNoise: { get value() { return surfaceGrain(tracker) } }, swDetailFrame: frame,
    swDetailRecipe: { value: new THREE.Vector4(recipe.relief, recipe.staining, recipe.moss, weight) },
    swDetailPlacement: { value: new THREE.Vector4(options.elevationMm / 1000, kinds[kind], grain, options.pathShade ?? 0) },
    swDetailMoss: { value: moss },
    ...(waterLayer ? {
      swShoreAtlas: waterLayer.swShoreAtlas, swShoreRect: waterLayer.swShoreRect, swShoreElevations: waterLayer.swShoreElevations,
    } : water && {
      swShoreAtlas: { value: surfaceWaterTexture(tracker, water) },
      swShoreRect: { value: water.region }, swShoreElevations: { value: water.elevations },
    }),
  }
  installSurfaceShader(source, material, hasWater, uniforms)
  installed.add(material)
  if (instanceBase && colored) instanceColors.set(material, { base: instanceBase, multiplier: colored.multiplier })
  if (Object.getPrototypeOf(source) === THREE.MeshStandardMaterial.prototype && plainLampShader(source)) {
    batchable.set(material, { hooks: [material.onBeforeCompile, material.customProgramCacheKey], worldGrain: !localGrain,
      uniformKey: lampAtlasId(source) + '/' + variantKey })
  }
  materials.set(variantKey, material)
  material.addEventListener('dispose', () => {
    if (materials.get(variantKey) === material) materials.delete(variantKey)
  })
  return material
}
