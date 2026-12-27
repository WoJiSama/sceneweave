import * as THREE from 'three'
import { createNaturalField, treeRootShade, type TerrainBoundsM } from '@sceneweave/terrain'
import type { WorldViewV2 } from '@sceneweave/core'
import { createNaturalDetailTexture, createNaturalDetailTextureSteps, createNaturalGroundTextures } from './natural-textures.js'
import { terrainRandom, type NaturalPixels } from './natural-samples.js'
import type { ResourceTracker } from './resource-tracker.js'
import type { BuildResult } from './build-steps.js'
import { attachGroundContact, attachGroundSky } from './rock-contact-atlas.js'
import { A4_SKY_VIS_ATTR } from './a4-contract.js'

const naturalVertex = /* glsl */ `
varying vec2 vNaturalPosition;
uniform vec2 naturalOrigin;
#ifdef SCENEWEAVE_NATURAL_SHOULDER
  attribute float naturalShoulder;
  varying float vNaturalShoulder;
#endif
`

const naturalVaryings = /* glsl */ `
vNaturalPosition = position.xz - naturalOrigin;
#ifdef SCENEWEAVE_NATURAL_SHOULDER
  vNaturalShoulder = naturalShoulder;
#endif
`

const naturalFragment = /* glsl */ `
varying vec2 vNaturalPosition;
uniform highp sampler2DArray naturalLayers;
#ifdef SCENEWEAVE_ROOTS
  uniform sampler2D naturalRoots;
#endif
uniform vec3 surfaceResponse;
uniform highp sampler2DArray naturalDetail;
uniform vec2 naturalMicro;
uniform vec2 naturalOffset;
#ifdef SCENEWEAVE_NATURAL_SHOULDER
  varying float vNaturalShoulder;
#endif

vec4 groundDetail(vec2 coordinates, vec2 dx, vec2 dy, float scale, float layer) {
  if (naturalMicro.x == 0.) return vec4(.5294118, .5, .5, naturalMicro.y);
  return textureGrad(naturalDetail, vec3(coordinates * scale, layer), dx * scale, dy * scale);
}
`

const naturalColor = /* glsl */ `
vec4 weights = texture(naturalLayers, vec3(vMapUv,0.));
float rockWeight = max(0.0, 1.0 - dot(weights, vec4(1.0)));
vec4 response = texture(naturalLayers, vec3(vMapUv,1.));
// Direction comes from the floor plane. Derivatives are uniform across neighbouring fragments.
vec2 p = mat2(0.92, 0.39, -0.39, 0.92) * vNaturalPosition + naturalOffset;
vec2 dx = dFdx(p), dy = dFdy(p);
vec4 details = vec4(.5294118, .5, .5, naturalMicro.y);
if (naturalMicro.x > 0.) {
details = vec4(0.0);
if (weights.r > 0.005) details += weights.r * groundDetail(p, dx, dy, 0.48, 0.0);
if (weights.g > 0.005) {
  mat2 bendAxes = mat2(0.66, 0.83, 0.35, -0.27);
  vec2 wave = bendAxes * p, warp = vec2(0.92, 0.84);
  vec2 dune = p + warp * sin(wave);
  vec2 rate = warp * cos(wave);
  vec2 duneDx = dx + rate * (bendAxes * dx), duneDy = dy + rate * (bendAxes * dy);
  vec4 sand = groundDetail(dune, duneDx, duneDy, 0.41, 1.0);
  float windward = 0.40 + 0.60 * smoothstep(0.28, 0.78, 0.51 + 0.24 * sin(p.x * 0.51 + p.y * 0.36) + 0.21 * sin(p.y * 0.68));
  float exposed = (1.0 - smoothstep(0.16, 0.56, response.r)) * (1.0 - smoothstep(0.22, 0.74, response.g));
  float distanceFade = 1.0 - smoothstep(6.0, 29.0, length(vViewPosition));
  sand.rgb = mix(vec3(0.53, 0.5, 0.5), sand.rgb, 0.13 + 0.87 * exposed * windward * distanceFade);
  details += weights.g * sand;
}
if (weights.b > 0.005) details += weights.b * groundDetail(p, dx, dy, 0.42, 2.0);
if (weights.a > 0.005) {
  vec4 mud = groundDetail(p, dx, dy, 0.50, 3.0);
  mud.gb = mix(mud.gb, vec2(0.5), smoothstep(0.46, 0.92, response.g) * 0.46);
  details += weights.a * mud;
}
if (rockWeight > 0.005) {
  vec4 rock = groundDetail(p, dx, dy, 0.33, 4.0);
  float ledges = 0.19 + 0.81 * smoothstep(0.22, 0.87, rockWeight);
  rock.rgb = mix(vec3(0.51, 0.5, 0.5), rock.rgb, ledges);
  details += rockWeight * rock;
}
}
float wear = response.r * mix(0.72, 1.20, response.a);
float wet = response.g * mix(0.80, 1.13, response.a);
float relief = 1.0 - 0.48 * wear;
diffuseColor.rgb *= mix(1.0, mix(0.46, 1.48, details.r), relief);
diffuseColor.rgb *= mix(vec3(1.0), vec3(0.83, 0.91, 0.96), wet * wet);
#ifdef SCENEWEAVE_ROOTS
  float root = texture2D(naturalRoots, vMapUv).r;
  diffuseColor.rgb *= 1.0 - root * vec3(0.48, 0.67, 0.64);
#endif
#ifdef SCENEWEAVE_NATURAL_SHOULDER
  float verge = smoothstep(0.02, 0.98, vNaturalShoulder + (details.r - 0.5) * 0.24);
  diffuseColor.rgb *= mix(vec3(1.0), vec3(0.84, 0.78, 0.69), verge * (0.53 + 0.45 * response.a));
#endif
`

const naturalRoughness = /* glsl */ `
roughnessFactor = clamp(details.a - wet * wet * (0.28 + 0.22 * weights.a) - wear * 0.15, 0.27, 0.99);
roughnessFactor = clamp(roughnessFactor * surfaceResponse.x, 0.05, 1.0);
`

const naturalNormal = /* glsl */ `
vec2 slope = mat2(0.92, -0.39, 0.39, 0.92) * (details.gb * 2.0 - 1.0) * relief;
normal = normalize(normal - mat3(viewMatrix) * vec3(slope.x, 0.0, slope.y) * surfaceResponse.y);
`

const roadVertex = /* glsl */ `
attribute vec3 naturalRoadEdge;
varying vec3 vNaturalRoadEdge;
varying vec2 vNaturalRoadPosition;
uniform vec2 naturalOrigin;
`

const roadFragment = /* glsl */ `
varying vec3 vNaturalRoadEdge;
varying vec2 vNaturalRoadPosition;
uniform float naturalRoadFade;
uniform highp sampler2DArray naturalDetail;
uniform vec2 naturalMicro;
uniform sampler2D naturalGroundColor;
uniform vec2 naturalInverseSpan;
`

// Vary the sampling phase along gravel roads. Keep all PBR channels registered
// and leave regular paving, intersections, edge distances and export UVs alone.
const gravelPhase = /* glsl */ `
vec2 groundPoint = position.xz - naturalOrigin;
vec2 drift = 0.29 * sin(mat2(0.83, -0.58, 0.46, 0.77) * groundPoint)
  + 0.105 * sin(mat2(1.3, 1.7, -1.2, 1.1) * groundPoint);
#ifdef USE_MAP
  vMapUv += drift;
#endif
#ifdef USE_ROUGHNESSMAP
  vRoughnessMapUv += drift;
#endif
#ifdef USE_BUMPMAP
  vBumpMapUv += drift;
#endif
`

const roadFade = /* glsl */ `
vec2 edge = vNaturalRoadPosition;
#ifdef SCENEWEAVE_GRAVEL
  // Different rotations keep repeated noise off the road axes in a grazing view.
  float gravel = naturalMicro.x > 0. ? texture(naturalDetail, vec3(mat2(1.17, 0.57, -0.57, 1.17) * edge, 3.0)).r : .5;
  float erosion = naturalMicro.x > 0. ? texture(naturalDetail, vec3(mat2(0.25, -0.18, 0.18, 0.25) * edge + vec2(1.38, -0.89), 4.0)).r : .52;
#else
  float gravel = naturalMicro.x > 0. ? texture(naturalDetail, vec3(edge * 1.3, 3.0)).r : .5;
  float erosion = naturalMicro.x > 0. ? texture(naturalDetail, vec3(edge * 0.31 + vec2(1.38, -0.89), 4.0)).r : .52;
#endif
float width = min(vNaturalRoadEdge.y - abs(vNaturalRoadEdge.x), vNaturalRoadEdge.z) / naturalRoadFade;
float cover = smoothstep(0.04, 1.0, width + (erosion - 0.52) * 0.70 + (gravel - 0.5) * 0.52);
vec3 verge = texture2D(naturalGroundColor, edge * naturalInverseSpan).rgb;
#ifdef SCENEWEAVE_GRAVEL
  diffuseColor.rgb *= mix(0.78, 1.19, erosion) * mix(0.86, 1.13, gravel);
#endif
diffuseColor.rgb = mix(verge, diffuseColor.rgb, smoothstep(0.12, 0.91, cover));
diffuseColor.a *= cover * smoothstep(0.0, 0.16, width);
`

export type NaturalGround = NonNullable<BuildResult<ReturnType<typeof createNaturalGround>>>

export function* createNaturalGround(view: WorldViewV2, bounds: TerrainBoundsM, tracker: ResourceTracker, previous?: NaturalPixels, deferDetail = false) {
  const nature = view.floor.nature
  if (!nature || nature.enabled === false) return
  const field = createNaturalField(view)
  const { albedo, weights, response, pixels, patch: update } = yield* createNaturalGroundTextures(field, bounds, nature.seed, view, previous)
  yield
  // The two linear maps have identical dimensions, filtering and publication
  // boundaries. Retain all eight channels with one sampler and GPU allocation.
  const data = new Uint8Array(pixels.biomes.length * 2)
  const layers = tracker.trackTexture(new THREE.DataArrayTexture(data, weights.image.width, weights.image.height, 2))
  layers.name = 'Natural biomes and response'
  layers.minFilter = weights.minFilter
  layers.magFilter = weights.magFilter
  layers.generateMipmaps = weights.generateMipmaps
  // On a cold open the ground worker may still be filling its arrays while
  // the geometry is built. Read the published channels at upload time.
  layers.image = {
    width: weights.image.width, height: weights.image.height, depth: 2,
    get data() {
      data.set(pixels.biomes)
      data.set(pixels.controls, pixels.biomes.length)
      return data
    },
  }
  layers.needsUpdate = true
  weights.dispose()
  response.dispose()
  function* patch(...args: Parameters<typeof update>) {
    yield* update(...args)
    if (args[2].length) layers.needsUpdate = true
  }
  const shade = treeRootShade(view)
  const roots = shade && tracker.trackTexture(new THREE.DataTexture(shade.values, shade.width, shade.height, THREE.RedFormat))
  if (roots) {
    roots.name = 'Trunk contact'
    roots.magFilter = THREE.LinearFilter
    roots.minFilter = THREE.LinearMipmapLinearFilter
    roots.generateMipmaps = true
    roots.needsUpdate = true
  }
  const spanX = Math.max(0.001, bounds.maxX - bounds.minX), spanZ = Math.max(0.001, bounds.maxZ - bounds.minZ)
  const roughness = { meadow: 0.85, sand: 0.94, snow: 0.83, mud: 0.61, rock: 0.77 }[nature.biome]
  const uniforms = {
    naturalOrigin: { value: new THREE.Vector2(bounds.minX, bounds.minZ) },
    naturalOffset: { value: new THREE.Vector2(terrainRandom(3, 19, nature.seed) * 4, terrainRandom(6, 2, nature.seed) * 4) },
    naturalDetail: { value: deferDetail ? null : tracker.trackTexture(createNaturalDetailTexture(previous?.detail)) },
    naturalMicro: { value: new THREE.Vector2(deferDetail ? 0 : 1, roughness) },
    naturalLayers: { value: layers },
    naturalRoots: { value: roots ?? null },
    surfaceResponse: { value: new THREE.Vector3(1, 1, 0) },
  }
  tracker.trackTexture(albedo)
  const materials = new Map<boolean, THREE.MeshStandardMaterial>()
  function material(shoulder: boolean) {
    const existing = materials.get(shoulder)
    if (existing) return existing
    // The mapped PBR material also supplies the static view used by glTF.
    const result = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness, map: albedo })
    if (roots) result.defines = { ...result.defines, SCENEWEAVE_ROOTS: 1 }
    result.name = shoulder ? 'Natural road shoulder' : 'Natural ground'
    result.userData.naturalSurface = true
    result.customProgramCacheKey = () => shoulder ? 'sceneweave-natural-shoulder' : 'sceneweave-natural-ground'
    result.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, uniforms)
      const define = shoulder ? '#define SCENEWEAVE_NATURAL_SHOULDER\n' : ''
      shader.vertexShader = `${define}${naturalVertex}\n${shader.vertexShader}`
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${naturalVaryings}`)
      shader.fragmentShader = `${define}${naturalFragment}\n${shader.fragmentShader}`
        .replace('#include <map_fragment>', `#include <map_fragment>\n${naturalColor}`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${naturalRoughness}`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${naturalNormal}`)
    }
    if (!shoulder && !tracker.staticScene) {
      // Flat paint can share the natural material without a welded surface.
      Object.assign(result, { defaultAttributeValues: { [A4_SKY_VIS_ATTR]: [1] } })
      attachGroundSky(result, tracker)
      attachGroundContact(result, view, tracker, true)
    }
    materials.set(shoulder, tracker.trackMaterial(result))
    return result
  }

  function apply(geometry: THREE.BufferGeometry, shoulder?: { width: number; fade: number; tileWidth: number }) {
    const positions = geometry.getAttribute('position')
    if (shoulder) {
      const uv = geometry.getAttribute('uv'), feather = new Float32Array(positions.count)
      for (let i = 0; i < positions.count; i++) {
        const across = Math.abs(uv.getY(i) * shoulder.tileWidth - shoulder.width / 2)
        feather[i] = THREE.MathUtils.clamp((shoulder.width / 2 - across) / shoulder.fade, 0, 1)
      }
      geometry.setAttribute('naturalShoulder', new THREE.BufferAttribute(feather, 1))
    }
    const uv = new Float32Array(positions.count * 2)
    for (let i = 0; i < positions.count; i++) {
      uv[i * 2] = (positions.getX(i) - bounds.minX) / spanX
      uv[i * 2 + 1] = (positions.getZ(i) - bounds.minZ) / spanZ
    }
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    return material(Boolean(shoulder))
  }

  function featherRoad(material: THREE.MeshStandardMaterial, width: number, gravel: boolean): void {
    material.alphaHash = true
    material.customProgramCacheKey = () => gravel ? 'sceneweave-natural-gravel-edge' : 'sceneweave-natural-road-edge'
    if (gravel) material.defines = { ...material.defines, SCENEWEAVE_GRAVEL: 1 }
    material.onBeforeCompile = shader => {
      shader.uniforms.naturalDetail = uniforms.naturalDetail
      shader.uniforms.naturalMicro = uniforms.naturalMicro
      shader.uniforms.naturalOrigin = uniforms.naturalOrigin
      shader.uniforms.naturalRoadFade = { value: Math.min(0.32, width * 0.29) }
      shader.uniforms.naturalGroundColor = { value: albedo }
      shader.uniforms.naturalInverseSpan = { value: new THREE.Vector2(1 / spanX, 1 / spanZ) }
      shader.vertexShader = `${roadVertex}\n${shader.vertexShader}`.replace('#include <begin_vertex>', /* glsl */ `
        #include <begin_vertex>
        vNaturalRoadEdge = naturalRoadEdge;
        vNaturalRoadPosition = position.xz - naturalOrigin;
      `)
      if (gravel) shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>\n${gravelPhase}`)
      shader.fragmentShader = `${roadFragment}\n${shader.fragmentShader}`
        .replace('#include <alphahash_fragment>', `${roadFade}\n#include <alphahash_fragment>`)
    }
  }

  function* prepareDetail() {
    if (uniforms.naturalDetail.value || tracker.isDisposed()) return
    const texture = yield* createNaturalDetailTextureSteps(previous?.detail)
    if (tracker.isDisposed()) texture.dispose()
    else {
      uniforms.naturalDetail.value = tracker.trackTexture(texture)
      uniforms.naturalMicro.value.x = 1
    }
  }

  function releaseDetail() {
    const texture = uniforms.naturalDetail.value
    if (texture) tracker.disposeTexture(texture)
    uniforms.naturalDetail.value = null
    uniforms.naturalMicro.value.x = 0
  }

  return { apply, featherRoad, pixels, patch, field, prepareDetail, releaseDetail,
    settings: nature, surfaceResponse: uniforms.surfaceResponse.value }
}
