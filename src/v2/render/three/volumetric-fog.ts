import type { RenderFeatures } from '@sceneweave/core'
import type { RenderCamera } from './render-camera.js'
import * as THREE from 'three'
import { cloudDensity, cloudOffset, cloudSize, cloudSpanMm } from '@sceneweave/terrain'
import { releaseMaterial } from './material-link.js'
import { detailSamples } from './natural-samples.js'
import { resolveMood, type EnclosureV2, type EnvironmentV2, type PackRenderRecipe, type resolveVisuals } from '@sceneweave/core'
import type { ThreeQuality } from './prop-adapter.js'
import { bloomShader, gradeShader, visualShader } from './visual-shader.js'
import { environmentSampler } from './environment-atlas.js'
import { PostProcessStack } from './post-process-stack.js'
import type { StaticFrameCache, StaticFramePlan } from './static-frame.js'
import { configureOptics, mediumOptics, opticalUniforms } from './medium-optics.js'
import { configureSky, mediumSky, skyUniforms } from './medium-sky.js'
import { MediumTransparency } from './medium-transparent.js'
import { A4_LOOK_CALIBRATIONS, MAX_PORTAL_SLOTS, PORTAL_RECORDS_PER_SLOT,
  type A4LookCalibration, type A4WarmupJob, type PortalUniformBuffers } from './a4-contract.js'
import { aoWeights } from './dual-scale-ao.js'
import { captureIndirect, restoreDetailHooks, stageIndirectCapture } from './indirect-capture.js'
import { planBackdropShader, PlanDepthFadePass } from './plan-depth-fade.js'
import type { PlanSliceFrame } from './plan-view-slice.js'

export function requiresMediumPass(env: EnvironmentV2, items?: readonly EnclosureV2[]) {
  return env.globalWaterLevelMm !== undefined || !!env.sky || !!env.landscape || !!items?.some(item => item.sealMedium)
}

function luminance({ r, g, b }: THREE.Color) {
  return .2126 * r + .7152 * g + .0722 * b
}

const noiseSize = 32
let noiseData: Uint8Array | undefined

function makeNoiseTexture(): THREE.Data3DTexture {
  if (!noiseData) {
    // Bake two octaves of periodic value noise so each ray step needs one texture read.
    let seed = 27111
    const field = new Float32Array(noiseSize ** 3)
    const { lerp, smoothstep } = THREE.MathUtils
    for (const [period, amplitude] of [[6, 0.72], [13, 0.28]]) {
      const lattice = Float32Array.from({ length: period ** 3 }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        return seed / 4294967296
      })
      const coordinates = Array.from({ length: noiseSize }, (_, i) => {
        const position = (i + 0.5) * period / noiseSize
        const index = Math.floor(position)
        return { index, weight: smoothstep(position - index, 0, 1) }
      })
      // Trilinear interpolation is separable. Reuse each row and plane,
      // retaining double precision until the original Float32 accumulation.
      const rows = new Float64Array(period * period * noiseSize)
      for (let row = 0; row < period * period; row++) {
        const base = row * period
        for (let x = 0; x < noiseSize; x++) {
          const { index, weight } = coordinates[x]
          rows[row * noiseSize + x] = lerp(lattice[base + index], lattice[base + (index + 1) % period], weight)
        }
      }
      const area = noiseSize ** 2
      const planes = new Float64Array(period * area)
      for (let z = 0; z < period; z++) for (let y = 0; y < noiseSize; y++) {
        const { index, weight } = coordinates[y]
        const a = (z * period + index) * noiseSize
        const b = (z * period + (index + 1) % period) * noiseSize
        const start = z * area + y * noiseSize
        for (let x = 0; x < noiseSize; x++) planes[start + x] = lerp(rows[a + x], rows[b + x], weight)
      }
      for (let z = 0; z < noiseSize; z++) {
        const { index, weight } = coordinates[z]
        const a = index * area, b = (index + 1) % period * area
        for (let i = 0; i < area; i++) field[z * area + i] += amplitude * lerp(planes[a + i], planes[b + i], weight)
      }
    }
    noiseData = new Uint8Array(field.length)
    for (let i = 0; i < field.length; i++) noiseData[i] = Math.round(field[i] * 255)
  }
  const noise = new THREE.Data3DTexture(noiseData, noiseSize, noiseSize, noiseSize)
  noise.name = 'fog-density-field'
  noise.format = THREE.RedFormat
  noise.wrapS = noise.wrapT = noise.wrapR = THREE.RepeatWrapping
  noise.minFilter = noise.magFilter = THREE.LinearFilter
  noise.needsUpdate = true
  return noise
}

const vertexShader = /* glsl */`
  uniform mat4 clipToView;
  uniform mat3 viewToWorld;
  out vec2 fogUV;
  uniform bool orthographic;
  out vec3 fogRay;
  out vec3 fogOriginOffset;
  void main() {
    fogUV = position.xy * 0.5 + 0.5;
    vec3 viewRay = (clipToView * vec4(position.xy, 0.0, 1.0)).xyz;
    fogRay = viewToWorld * (orthographic ? vec3(0.0, 0.0, -1.0) : viewRay / -viewRay.z);
    fogOriginOffset = orthographic ? viewToWorld * vec3(viewRay.xy, 0.0) : vec3(0.0);
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

const fragmentShader = /* glsl */`
  uniform sampler2D sceneColor;
  uniform sampler2D sceneDepth;
  uniform highp sampler3D densityField;
  uniform vec3 eyePosition;
  uniform bool orthographic;
  vec3 eye;
  uniform vec2 clipRange;
  uniform vec4 mapBounds;
  uniform sampler2D localMap;
  uniform vec4 localRegion;
  uniform vec2 localRelief;
  uniform vec3 mistMin, mistMax;
  uniform float localLamps;
  uniform vec2 drift;
  uniform vec3 scatter;
  uniform float extinction;
  uniform int maxSteps;
  uniform bool vignette;
  uniform bool colorGrading;
  uniform bool preserveAlpha;
  uniform bool planDepthFade;
  uniform sampler2D planFadeMask;
  in vec2 fogUV;
  in vec3 fogRay;
  in vec3 fogOriginOffset;
  out vec4 fogColor;
  #define gl_FragColor fogColor
  #ifdef SW_SPATIAL
  ${mediumOptics}
  ${mediumSky}
  #endif
  ${visualShader}
  ${environmentSampler}
  ${planBackdropShader}

  #if defined(SW_SPATIAL) && !defined(SW_NO_OCEAN)
  uniform mat4 swWorldToClip;
  uniform bool swReflectScene;

  // Project an upward reflection into the already filtered opaque capture.
  // A second depth test at the estimated hit rejects disoccluded foreground
  // objects. Out-of-frame rays retain the analytic sky and moon.
  vec3 swOceanReflection(vec3 p, vec3 reflected, vec3 fallback) {
    vec3 sky = fallback;
    if (swMoon.w > .0) {
      float d = length(swMoon.xyz - reflected) / max(.025, swMoon.w);
      sky += swMoonColor * (.32 * exp(-1.08 * d*d) + .035 * exp(-.075 * d*d));
    }
    if (!swReflectScene || reflected.y < .012) return sky;
    vec4 origin = swWorldToClip * vec4(p, 1.0);
    vec4 advance = swWorldToClip * vec4(reflected, 0.0);
    float depthOrigin = orthographic ? mix(clipRange.x, clipRange.y, origin.z * .5 + .5) : origin.w;
    float depthStep = orthographic ? advance.z * .5 * (clipRange.y - clipRange.x) : advance.w;
    if (abs(depthStep) <= .08 || depthOrigin > 135.0) return sky;
    float previous = .0;
    for (int i = 1; i <= 8; i++) {
      float travel = 1.43 * float(i*i);
      vec4 probe = origin + advance * travel;
      vec2 uv = probe.xy / probe.w * .5 + .5;
      if (any(greaterThan(abs(uv - .5), vec2(.498)))) break;
      float depth = viewDepth(uv);
      float probeDepth = depthOrigin + travel * depthStep;
      if (orthographic ? depth >= probeDepth : depth < probeDepth) {
        if (depth >= clipRange.y - .001) break;
        float distanceM = (depth - depthOrigin) / depthStep;
        if (distanceM < max(.025, previous - .45)) break;
        vec4 hit = origin + advance * distanceM;
        uv = hit.xy / hit.w * .5 + .5;
        float err = abs(viewDepth(uv) - (depthOrigin + distanceM * depthStep));
        float weight = (1.0 - smoothstep(.10, 1.65, err)) * (1.0 - smoothstep(55.0, 92.0, distanceM));
        weight *= 1.0 - smoothstep(.45, .498, max(abs(uv.x-.5),abs(uv.y-.5)));
        vec3 surface = textureLod(sceneColor, uv, .0).rgb;
        return mix(sky, min(surface, vec3(2.25)) * .78, weight * .87);
      }
      previous = travel;
    }
    return sky;
  }
  #endif

  float fogOpacity(float z) {
    // The camera ray starts above, inside, or below this floor's low-lying air.
    const float bottom = -1.22;
    const float top = 2.60;
    const float maxTravel = 42.0;
    float rayLength = length(fogRay);
    vec3 ray = fogRay / rayLength;
    float slope = abs(ray.y) > 0.00001 ? ray.y : (ray.y < 0.0 ? -0.00001 : 0.00001);
    vec2 heights = (vec2(bottom, top) - eye.y) / slope;
    float entry = max(0.0, min(heights.x, heights.y));

    // Stop at the closest solid surface. Transparent water keeps its own blending and refraction.
    float hit = z * rayLength;
    float travel = min(min(max(heights.x, heights.y), hit) - entry, maxTravel);
    if (travel <= 0.0) return 0.0;

    int steps = clamp(int(ceil(travel * 1.5)), 3, maxSteps);
    float stepLength = travel / float(steps);
    float integral = 0.0;
    for (int i = 0; i < steps; ++i) {
      float distanceInFog = (float(i) + 0.5) * stepLength;
      float distanceFromEye = entry + distanceInFog;
      vec3 p = eye + ray * distanceFromEye;
      #ifdef SW_SPATIAL
      if (!swExteriorAir(p + vec3(0.0, datum, 0.0))) continue;
      #endif
      vec3 noisePoint = p * vec3(1.0 / 67.0, 1.0 / 17.0, 1.0 / 48.0);
      noisePoint.xz -= drift;
      float wisp = smoothstep(0.37, 0.76, textureLod(densityField, noisePoint, 0.0).r);
      float layer = smoothstep(bottom, -0.48, p.y) * (1.0 - smoothstep(0.04, top, p.y));
      vec2 outside = max(max(mapBounds.xy - p.xz, p.xz - mapBounds.zw), vec2(0.0));
      float fringe = 1.0 - smoothstep(2.0, 15.0, length(outside));
      float foreground = smoothstep(2.5, 12.5, distanceFromEye);
      float distanceFade = 1.0 - smoothstep(29.0, maxTravel, distanceInFog);
      integral += (0.035 + 0.965 * wisp * wisp) * layer * fringe * foreground * distanceFade;
    }
    // Keep the silhouettes and walkable surfaces legible even along the densest rays.
    float overhead = 1.0 - 0.26 * smoothstep(0.52, 0.94, -ray.y);
    return 0.58 * overhead * (1.0 - exp(-extinction * integral * stepLength));
  }

  // Intersect the painted volume with the camera ray, stopping at the first
  // visible surface. Painted fog can drift in front of a bank or a doorway.
  float paintedMist(float z) {
    if (mistMax.y <= mistMin.y) return 0.0;
    vec3 ray = normalize(fogRay);
    vec3 inverseRay = mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), ray)) / max(abs(ray), vec3(0.00001));
    vec3 a = (mistMin - eye) * inverseRay, b = (mistMax - eye) * inverseRay;
    vec3 lo = min(a, b), hi = max(a, b);
    float start = max(0.0, max(max(lo.x, lo.z), lo.y));
    float stop = min(z * length(fogRay), min(min(hi.x, hi.z), hi.y));
    if (stop <= start) return 0.0;
    float stride = min(stop - start, 36.0) / float(maxSteps);
    float sum = 0.0;
    for (int i = 0; i < maxSteps; ++i) {
      float distanceFromEye = start + (float(i) + 0.5) * stride;
      vec3 p = eye + ray * distanceFromEye;
      #ifdef SW_SPATIAL
      if (!swExteriorAir(p + vec3(0.0, datum, 0.0))) continue;
      #endif
      vec4 paint = paintedEnvironment(localMap, localRegion, p.xz);
      if (paint.r <= 0.0) continue;
      float ground = localRelief.x + paint.a * localRelief.y;
      float h = p.y - ground;
      vec3 q = p * vec3(0.094, 0.19, 0.094);
      // Full turns across the repeating noise field give seamless long play.
      float wisp = textureLod(densityField, q - vec3(drift.x, 0.0, drift.y) * 3.0, 0.0).r;
      if (paint.g > 0.0) wisp = mix(wisp, textureLod(densityField, q, 0.0).r, paint.g);
      float density = smoothstep(0.22, 0.76, wisp);
      float layer = smoothstep(-0.65, -0.1, h) * (1.0 - smoothstep(0.04, 0.75 + 1.05 * density, h));
      float valley = clamp(1.0 - ground * 0.16, 0.48, 1.18);
      sum += paint.r * valley * (0.28 + density) * layer * smoothstep(0.0, 1.4, distanceFromEye);
    }
    return 0.68 * (1.0 - exp(-0.84 * sum * stride));
  }

  vec3 paintLight(vec3 color, float z) {
    if (localLamps <= 0.0 || z >= clipRange.y * 0.999) return color;
    vec3 p = eye + fogRay * z;
    vec4 paint = paintedEnvironment(localMap, localRegion, p.xz);
    float ground = localRelief.x + paint.a * localRelief.y;
    float above = max(0.0, p.y - ground);
    float lamp = paint.b * localLamps * (1.0 - smoothstep(0.2, 3.5, above));
    return color + (0.12 + color * 0.6) * vec3(1.9, 0.82, 0.22) * lamp;
  }

  void main() {
    eye = eyePosition + fogOriginOffset;
    #ifdef SW_SPATIAL
    swSetRayOrigin(fogOriginOffset);
    #endif
    vec4 color = texture(sceneColor, fogUV);
    float z = viewDepth(fogUV);
    bool sky = textureLod(sceneDepth, fogUV, 0.0).r >= 1.0;
    if (!prefiltered) {
      color = resolveIndirect(color, z, sky);
      if (lens.z > 0.0) color.rgb = focusColor(color.rgb, z);
    }
    #ifdef CACHE_BACKGROUND
    gl_FragDepth = texture(sceneDepth, fogUV).r;
    gl_FragColor = color;
    return;
    #endif
    if (glow > 0.0) color.rgb += softGlow();
    if (!sky && planDepthFade) {
      float fade = texture(planFadeMask, fogUV).r;
      color.rgb = swPlanBackdrop(color.rgb, scatter * 1.12, fade);
    }
    #ifndef SW_SPATIAL
    if (warmBloom > 0.0) color.rgb += warmScatter();
    #endif
    color.rgb = paintLight(underCloud(color.rgb, z), z);
    #ifdef SW_SPATIAL
    float distanceM = z * length(fogRay);
    vec3 ray = normalize(fogRay);
    color.rgb = sky ? swDome(color.rgb, ray) : swIlluminated(color.rgb, swRayEye + ray * distanceM);
    color.rgb = swLowClouds(color.rgb, ray, distanceM, color.a);
    #endif
    color.rgb = mix(color.rgb, scatter * 1.55, paintedMist(z));
    if (extinction > 0.0) color.rgb = mix(color.rgb, scatter, fogOpacity(z));
    if (sunScatter.r > 0.0) color.rgb += sunlight(z);
    #ifdef SW_SPATIAL
    SwPath path = swTransport(ray, distanceM, sky);
    float alpha = preserveAlpha ? 1.0 - (1.0 - color.a) * (1.0 - path.coverage) : max(color.a, path.coverage);
    gl_FragColor = vec4(path.light + path.through * color.rgb, alpha);
    gl_FragDepth = textureLod(sceneDepth, fogUV, 0.0).r;
    #else
    vec4 portals = swPortals(eye + vec3(0.0, datum, 0.0), normalize(fogRay), 0.0, z * length(fogRay), !sky);
    gl_FragColor = vec4(color.rgb + portals.rgb, preserveAlpha ? color.a : 1.0);
    #include <tonemapping_fragment>
    if (colorGrading) gl_FragColor.rgb = gradeColor(gl_FragColor.rgb);
    if (vignette) {
      vec2 d = fogUV - 0.5;
      gl_FragColor.rgb *= 1.0 - dot(d, d) * 0.14;
    }
    #include <colorspace_fragment>
    #endif
  }
`

// The two spatial targets are linear single-sample buffers. Restore the
// original opaque depth in the transport draw, then apply the display
// conversion exactly once, after the transparent draw has finished.
const displayShader = /* glsl */ `
  uniform sampler2D composedColor;
  uniform vec3 grade;
  uniform bool vignette;
  uniform bool colorGrading;
  uniform bool preserveAlpha;
  in vec2 fogUV;
  out vec4 pixel;
  #define gl_FragColor pixel
  ${gradeShader}
  ${bloomShader}
  void main() {
    gl_FragColor = texture(composedColor, fogUV);
    if (warmBloom > 0.0) gl_FragColor.rgb += warmScatter();
    if (preserveAlpha) gl_FragColor.rgb = gl_FragColor.a > .0001 ? gl_FragColor.rgb / gl_FragColor.a : vec3(0.0);
    else gl_FragColor.a = 1.0;
    #include <tonemapping_fragment>
    if (colorGrading) gl_FragColor.rgb = gradeColor(gl_FragColor.rgb);
    if (vignette) {
      vec2 d = fogUV - .5;
      gl_FragColor.rgb *= 1.0 - dot(d,d) * .14;
    }
    #include <colorspace_fragment>
  }
`

const qualityBudgets = {
  balanced: { pixels: 1_800_000, msaaPixels: 1_250_000, steps: 8 },
  high: { pixels: 3_000_000, msaaPixels: 1_500_000, steps: 13 },
} satisfies Record<ThreeQuality, { pixels: number; msaaPixels: number; steps: number }>

type Visuals = ReturnType<typeof resolveVisuals>
interface VisualFrame {
  features?: RenderFeatures
  look?: EnvironmentV2['lookStyle']
  lookGrade?: THREE.Vector3
  interior?: boolean
  waterLight?: THREE.Color
  skyFill?: THREE.Color
  portals?: PortalUniformBuffers
  worldScene?: THREE.Scene
  environment?: EnvironmentV2
  enclosures?: readonly EnclosureV2[]
  fast?: boolean
  budgetScale?: number
  bindOpaqueCapture?: (target?: THREE.WebGLRenderTarget) => void
  atlas?: import('./environment-atlas.js').EnvironmentAtlas
  bounds: THREE.Box3
  datum: number
  color: THREE.Color
  density: number
  elapsed: number
  quality: ThreeQuality
  settings: Visuals
  focusDistance: number
  sun: THREE.DirectionalLight
  wind?: THREE.Vector2
  grassAngle?: number
  allowNeighbourSamples: boolean
  vignette?: boolean
  grade?: PackRenderRecipe['grade']
  light?: PackRenderRecipe['light']
  windowGlow?: number
  stationary?: StaticFramePlan
  reflect?: (draw: () => void, reuse: boolean) => void
  plan?: PlanSliceFrame
  planDepthRevision?: string
  transparentBackground?: boolean
}

/** One capture of the filtered scene, regardless of how many effects are active. */
export class SceneVisualPass {
  private readonly noise = makeNoiseTexture()
  private clouds?: THREE.DataTexture
  private readonly geometry = new THREE.BufferGeometry().setAttribute('position',
    new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
  private readonly uniforms = {
    sceneColor: { value: null as THREE.Texture | null },
    sceneDepth: { value: null as THREE.DepthTexture | null },
    densityField: { value: this.noise },
    clipToView: { value: new THREE.Matrix4() },
    viewToWorld: { value: new THREE.Matrix3() },
    eyePosition: { value: new THREE.Vector3() },
    orthographic: { value: false },
    clipRange: { value: new THREE.Vector2() },
    mapBounds: { value: new THREE.Vector4() },
    localMap: { value: null as THREE.DataTexture | null },
    localRegion: { value: new THREE.Vector4() },
    localRelief: { value: new THREE.Vector2() },
    mistMin: { value: new THREE.Vector3() },
    mistMax: { value: new THREE.Vector3() },
    localLamps: { value: 1 },
    drift: { value: new THREE.Vector2() },
    scatter: { value: new THREE.Color() },
    extinction: { value: 0 },
    maxSteps: { value: 8 },
    lens: { value: new THREE.Vector3() },
    aspectScale: { value: new THREE.Vector2() },
    grade: { value: new THREE.Vector3() },
    colorGrading: { value: true },
    vignette: { value: false },
    preserveAlpha: { value: false },
    planDepthFade: { value: false },
    planFadeMask: { value: null as THREE.Texture | null },
    glow: { value: 0 },
    occlusionTaps: { value: 0 },
    swObscurance: { value: null as THREE.Texture | null },
    swAoWeights: { value: new THREE.Vector3() },
    swLookGrade: { value: new THREE.Vector3(0, 1, 1) },
    swShadowLift: { value: new THREE.Vector3() },
    swPortalData: { value: new Float32Array(MAX_PORTAL_SLOTS * PORTAL_RECORDS_PER_SLOT * 4) },
    swPortalCount: { value: 0 },
    swPortalSteps: { value: 4 },
    swPortalGain: { value: 0 },
    swPortalGrazing: { value: 0 },
    shaftBounds: { value: new THREE.Vector3() },
    shaftSteps: { value: 0 },
    shaftBias: { value: 0 },
    pixelStep: { value: new THREE.Vector2() },
    viewSlope: { value: new THREE.Vector2() },
    warmHighlights: { value: null as THREE.Texture | null },
    warmBloom: { value: 0 },
    prefiltered: { value: false },
    sunDepth: { value: null as THREE.DepthTexture | null },
    cloudMap: { value: null as THREE.DataTexture | null },
    cloudUV: { value: new THREE.Vector4() },
    skySlope: { value: new THREE.Vector2() },
    worldToSun: { value: new THREE.Matrix4() },
    sunScatter: { value: new THREE.Color() },
    datum: { value: 0 },
  }
  private readonly material = new THREE.ShaderMaterial({
    uniforms: this.uniforms, vertexShader, fragmentShader, glslVersion: THREE.GLSL3,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending, name: 'scene-visuals',
  })
  private readonly scene = new THREE.Scene()
  private readonly bakeScene = new THREE.Scene()
  private readonly bakeMaterial = new THREE.ShaderMaterial({
    name: 'bake-static-occlusion-and-focus', uniforms: this.uniforms, vertexShader, fragmentShader,
    defines: { CACHE_BACKGROUND: 1 }, glslVersion: THREE.GLSL3, toneMapped: false,
    depthFunc: THREE.AlwaysDepth, depthWrite: true, blending: THREE.NoBlending,
  })
  private readonly post = new PostProcessStack(this.geometry)
  readonly ao = this.post.ao
  private readonly planFade = new PlanDepthFadePass(this.geometry)
  private readonly optical = opticalUniforms()
  private readonly sky = skyUniforms()
  private readonly swWorldToClip = { value: new THREE.Matrix4() }
  private readonly swReflectScene = { value: false }
  private readonly medium = new THREE.Scene()
  private readonly mediumMaterial = new THREE.ShaderMaterial({
    name: 'spatial-optical-transport', uniforms: { ...this.uniforms, ...this.optical, ...this.sky,
      swWorldToClip: this.swWorldToClip, swReflectScene: this.swReflectScene },
    vertexShader, fragmentShader, glslVersion: THREE.GLSL3, toneMapped: false, defines: { SW_SPATIAL: 1 },
    depthFunc: THREE.AlwaysDepth, depthWrite: true, blending: THREE.NoBlending,
  })
  private readonly display = new THREE.Scene()
  private readonly displayMaterial = new THREE.ShaderMaterial({
    name: 'spatial-display', uniforms: {
      composedColor: { value: null as THREE.Texture | null },
      colorGrading: this.uniforms.colorGrading, grade: this.uniforms.grade, vignette: this.uniforms.vignette,
      preserveAlpha: this.uniforms.preserveAlpha,
      swLookGrade: this.uniforms.swLookGrade, swShadowLift: this.uniforms.swShadowLift,
      warmBloom: this.uniforms.warmBloom, warmHighlights: this.uniforms.warmHighlights,
    },
    vertexShader: `out vec2 fogUV;
      void main() {
        fogUV = position.xy * .5 + .5;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: displayShader, glslVersion: THREE.GLSL3,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  })
  private readonly captureScope: object
  private features?: RenderFeatures
  private readonly transparency: MediumTransparency
  readonly cache = this.post.cache
  private readonly camera = new THREE.Camera()
  private readonly samples: number
  private readonly hdr: boolean
  private target?: THREE.WebGLRenderTarget
  private composed?: THREE.WebGLRenderTarget
  get bubbleCount() { return this.transparency.count }
  get mediumActive() { return !!this.composed }
  sceneCalls = 0
  sceneTriangles = 0
  opaqueCalls = 0
  opaqueTriangles = 0
  transparentCalls = 0
  transparentTriangles = 0
  aoSamples = 0

  get targetBytes() {
    const rt = this.target
    const bytes = this.hdr ? 12 : 8
    return (rt ? rt.width * rt.height * bytes * (1 + rt.samples) : 0)
      + (this.composed ? this.composed.width * this.composed.height * bytes : 0)
      + this.post.bytes + this.planFade.bytes
  }

  applyFeatures(features: RenderFeatures, medium: boolean) {
    if (this.features === features && (medium || !this.composed)) return
    if (this.features !== features) this.resetHistory()
    this.features = features
    if (!medium && this.composed) this.releaseComposed()
  }

  private releaseComposed() {
    this.composed?.dispose()
    this.composed = undefined
    this.displayMaterial.uniforms.composedColor.value = null
    this.transparency.reset(true)
  }

  releaseTargets() {
    this.finishStaging()
    this.resetHistory()
    this.releaseComposed()
    this.target?.dispose()
    this.target = undefined
    this.planFade.release()
    this.uniforms.sceneColor.value = this.uniforms.sceneDepth.value = null
    this.uniforms.planFadeMask.value = this.uniforms.sunDepth.value = null
    this.uniforms.localMap.value = null
    this.uniforms.sunScatter.value.setScalar(0)
    this.swReflectScene.value = false
  }

  clearPortals() {
    this.uniforms.swPortalData.value.fill(0)
    this.uniforms.swPortalCount.value = 0
  }

  resetHistory() {
    this.clearPortals()
    this.post.reset()
    this.aoSamples = this.uniforms.occlusionTaps.value = 0
    this.uniforms.swObscurance.value = null
    this.uniforms.warmHighlights.value = null
  }

  static supported(renderer: THREE.WebGLRenderer): boolean {
    return Boolean(renderer.extensions?.has('EXT_color_buffer_float') || renderer.extensions?.has('EXT_color_buffer_half_float'))
  }

  static supportsMedium(renderer: THREE.WebGLRenderer): boolean {
    return typeof (renderer.getContext?.() as WebGL2RenderingContext | undefined)?.getInternalformatParameter === 'function'
  }

  static needed({ air, focus, color }: Visuals): boolean {
    return air.clouds > 0 || air.mist > 0 || air.shafts > 0 || focus.blur > 0 || color.glow > 0 ||
      color.warmth !== 0 || color.saturation !== 100 || color.contrast !== 100
  }

  constructor(renderer: THREE.WebGLRenderer, scope: object = {}) {
    this.captureScope = scope
    const triangle = new THREE.Mesh(this.geometry, this.material)
    triangle.frustumCulled = false
    this.scene.add(triangle)
    const bakeTriangle = new THREE.Mesh(this.geometry, this.bakeMaterial)
    bakeTriangle.frustumCulled = false
    this.bakeScene.add(bakeTriangle)
    const medium = new THREE.Mesh(this.geometry, this.mediumMaterial)
    const display = new THREE.Mesh(this.geometry, this.displayMaterial)
    medium.frustumCulled = display.frustumCulled = false
    this.medium.add(medium)
    this.display.add(display)
    this.hdr = SceneVisualPass.supported(renderer)
    this.transparency = new MediumTransparency(this.optical, this.hdr ? this.captureScope : undefined)
    const gl = renderer.getContext() as WebGL2RenderingContext
    const samples = this.hdr ? gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES) as Int32Array | null : null
    this.samples = samples ? Math.max(0, ...Array.from(samples).filter(count => count <= 4)) : 0
  }

  private warm(renderer: THREE.WebGLRenderer, jobs: A4WarmupJob[]) {
    return this.post.warm(renderer, jobs, this.hdr, this.features?.postFx)
  }

  prepare(renderer: THREE.WebGLRenderer) {
    const jobs: A4WarmupJob[] = [{ scene: this.scene, camera: this.camera, target: 'screen' }]
    if (this.hdr) jobs.push({ scene: this.bakeScene, camera: this.camera, target: 'RGBA16F' })
    return this.warm(renderer, jobs)
  }

  finishStaging() { restoreDetailHooks(this.captureScope) }

  stageOpaque(root: THREE.Object3D) {
    if (this.hdr) stageIndirectCapture(root, this.captureScope)
  }

  stageMaterials(root: THREE.Object3D, env?: EnvironmentV2, shells?: readonly EnclosureV2[]) {
    if (env) this.stageMedium(root, env, shells ?? [])
    else this.stageOpaque(root)
  }

  // Treat missing staging information conservatively. The real draw also
  // checks the filtered scene in case a live edit adds the first enclosure.
  private configureMedium(noSeals: boolean, noOcean: boolean) {
    const current = this.mediumMaterial.defines
    if (!!current.SW_NO_SEALS === noSeals && !!current.SW_NO_OCEAN === noOcean) return
    this.mediumMaterial.defines = { SW_SPATIAL: 1, ...(noSeals && { SW_NO_SEALS: 1 }), ...(noOcean && { SW_NO_OCEAN: 1 }) }
    this.mediumMaterial.needsUpdate = true
    this.transparency.configure(noSeals, noOcean)
  }

  stageMedium(scene: THREE.Object3D, env?: EnvironmentV2, shells?: readonly EnclosureV2[]) {
    this.configureMedium(!!shells && !shells.some(item => item.sealMedium), !!env && env.globalWaterLevelMm === undefined)
    this.transparency.stage(scene)
    this.optical.swOcean.value.x = env?.globalWaterLevelMm === undefined ? 0 : 1
  }

  prepareMedium(renderer: THREE.WebGLRenderer, world: THREE.Scene) {
    const target = this.hdr ? 'RGBA16F' : 'RGBA8'
    const jobs: A4WarmupJob[] = [
      { scene: this.display, camera: this.camera, target: 'screen' },
      { scene: this.medium, camera: this.camera, target },
    ]
    if (this.optical.swOcean.value.x) jobs.push(this.transparency.bubbleJob(this.camera, world, target))
    return this.warm(renderer, jobs)
  }

  private configureAtmosphere(frame: VisualFrame, cal: A4LookCalibration | undefined, graded: boolean) {
    const { swAerial, swSun, swSkyFill, swAir } = this.optical
    const { min, max } = frame.bounds
    const aerial = (cal ?? A4_LOOK_CALIBRATIONS.miniature).aerial
    swAerial.value.set(min.y, Math.max(6, max.y - min.y), aerial.midWeight, aerial.verticalVariation)
    const fill = frame.skyFill ?? swAir.value
    swSkyFill.value.copy(fill)
    if (!cal || !frame.environment?.sky) return 1

    const { smoothstep, lerp } = THREE.MathUtils
    const visibleSun = frame.sun.visible ? this.sky.swSkyBody.value.x : 0
    const day = visibleSun * smoothstep(swSun.value.y, .50, .70)
    if (day === 1) return day
    const airY = luminance(swAir.value), fillY = luminance(fill)
    const dark = 1 - smoothstep(airY, .30, .60)
    // Match only the atmospheric copy. The hemisphere stays in scene-linear HDR.
    if (fillY > 1e-6) swSkyFill.value.multiplyScalar(airY / fillY)
    else swSkyFill.value.copy(swAir.value)
    swSkyFill.value.lerp(fill, day)
    const { dusk, night } = aerial
    swAerial.value.z = lerp(lerp(dusk.midWeight, night.midWeight, dark), aerial.midWeight, day)
    swAerial.value.w = lerp(lerp(dusk.verticalVariation, night.verticalVariation, dark), aerial.verticalVariation, day)
    if (graded && !frame.interior) {
      const shadow = this.uniforms.swShadowLift.value
      if (resolveMood(frame.environment) === 'warm') shadow.y = cal.warmToe * (1 - day) * (1 - dark)
      if (cal.nightShadow) {
        const weight = dark * (1 - day)
        shadow.x = lerp(cal.shadowLiftStrength, cal.nightShadow.lift, weight)
        shadow.z = cal.nightShadow.strength * weight
      }
    }
    return day
  }

  render(renderer: THREE.WebGLRenderer, camera: RenderCamera, frame: VisualFrame, drawScene: () => void): void {
    const original = renderer.getRenderTarget()
    const width = Math.max(1, original?.width ?? renderer.domElement.width)
    const height = Math.max(1, original?.height ?? renderer.domElement.height)
    const budget = qualityBudgets[frame.quality]
    const scale = Math.min(1, Math.sqrt(budget.pixels / (width * height)))
    const captureWidth = Math.max(1, Math.round(width * scale))
    const captureHeight = Math.max(1, Math.round(height * scale))
    const faded = frame.plan?.fadedLayers ?? []
    const features = frame.features ?? this.features
    const useOptics = !features || features.worldMedium === 'full'
    const spatial = frame.worldScene && frame.environment && (frame.transparentBackground ||
      useOptics && (faded.length > 0 || requiresMediumPass(frame.environment, frame.enclosures)))
    const samples = !spatial && !faded.length && captureWidth * captureHeight <= budget.msaaPixels ? this.samples : 0
    const type = this.hdr ? THREE.HalfFloatType : THREE.UnsignedByteType
    if (!this.target || this.target.samples !== samples) {
      this.target?.dispose()
      this.target = new THREE.WebGLRenderTarget(captureWidth, captureHeight, {
        type, samples, depthTexture: new THREE.DepthTexture(captureWidth, captureHeight),
      })
      this.uniforms.sceneColor.value = this.target.texture
      this.uniforms.sceneDepth.value = this.target.depthTexture
    } else this.target.setSize(captureWidth, captureHeight)

    this.sceneCalls = this.sceneTriangles = this.opaqueCalls = this.opaqueTriangles = 0
    this.transparentCalls = this.transparentTriangles = 0
    if (spatial) {
      if (!this.composed) {
        this.cache.invalidate(true)
        this.composed = new THREE.WebGLRenderTarget(captureWidth, captureHeight, { type, samples: 0 })
        this.displayMaterial.uniforms.composedColor.value = this.composed.texture
      } else this.composed.setSize(captureWidth, captureHeight)
    } else if (this.composed || this.transparency.hasBindings) {
      this.composed?.dispose()
      this.composed = undefined
      this.displayMaterial.uniforms.composedColor.value = null
      this.transparency.reset(true)
    }
    this.uniforms.sceneColor.value = this.target.texture
    this.uniforms.sceneDepth.value = this.target.depthTexture
    this.uniforms.preserveAlpha.value = !!frame.transparentBackground
    this.uniforms.planDepthFade.value = false
    this.uniforms.planFadeMask.value = null
    if (!faded.length) this.planFade.release()
    const look = frame.look ?? frame.environment?.lookStyle
    const cal = look ? A4_LOOK_CALIBRATIONS[look] : undefined
    const weights = aoWeights(frame.grade?.ambientOcclusion ?? 0, cal, frame.interior)
    this.uniforms.swAoWeights.value.set(...weights)
    this.uniforms.swLookGrade.value.set(0, 1, 1)
    this.uniforms.colorGrading.value = features?.postFx.colorGrading !== false
    const graded = this.uniforms.colorGrading.value && !!cal && frame.environment?.visuals3D?.color?.enabled !== false
    if (graded && frame.lookGrade) {
      const grade = this.uniforms.swLookGrade.value.copy(frame.lookGrade)
      if (frame.interior) grade.z = 1
    }
    this.uniforms.swShadowLift.value.set(graded ? cal.shadowLiftStrength : 0, 0, 0)
    const neighbours = frame.allowNeighbourSamples && !frame.fast
    const phase = this.cache.step(spatial || !this.hdr || !neighbours ? undefined : frame.stationary, captureWidth, captureHeight,
      [look, ...weights, frame.quality, frame.budgetScale, frame.sun.intensity.toFixed(3), frame.sun.color.getHex(), frame.sun.shadow.intensity,
        frame.settings.focus.blur, frame.settings.focus.distance, frame.settings.focus.width].join('/'))
    const steps = Math.max(3, Math.round(budget.steps * THREE.MathUtils.clamp(frame.budgetScale ?? 1, .4, 1)))
    const scene = frame.worldScene, fog = scene?.fog ?? null
    let day = 1
    try {
      if (spatial && scene && frame.environment) {
        configureOptics(this.optical, frame.environment, frame.enclosures ?? [], camera, captureWidth, captureHeight,
          frame.sun, frame.elapsed, frame.color, fog, frame.plan?.slice.showOcean)
        this.configureMedium(this.optical.swCount.value === 0, this.optical.swOcean.value.x === 0)
        configureSky(this.sky, frame.environment, renderer.toneMappingExposure, frame.plan?.slice.visibleLowClouds)
        const u = this.optical
        day = this.configureAtmosphere(frame, cal, graded)
        if (this.sky.swMoon.value.w > 0 && !this.sky.swSkyBody.value.x) {
          const moon = this.sky.swMoon.value
          u.swForward.value.set(moon.x, moon.y, moon.z)
          u.swBeamColor.value.copy(this.sky.swMoonColor.value).multiplyScalar(.28)
        } else {
          u.swForward.value.copy(u.swSun.value)
          u.swBeamColor.value.copy(u.swLight.value).multiplyScalar(this.sky.swSkyBody.value.x)
        }
        if (frame.waterLight && frame.environment.globalWaterLevelMm !== undefined) u.swLight.value.copy(frame.waterLight)
        this.swWorldToClip.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        this.swReflectScene.value = (!features || features.waterOptics === 'full') && frame.allowNeighbourSamples && !frame.fast && frame.environment.globalWaterLevelMm !== undefined
          && (frame.budgetScale ?? 1) >= .7 && (features ? features.waterOptics === 'full' : frame.quality === 'high')
        this.optical.swQuality.value = THREE.MathUtils.clamp((frame.budgetScale ?? 1) * (frame.fast ? .5 : 1), .3, 1)
        scene.fog = null
      }
      const draw = () => this.compose(renderer, camera, frame, drawScene, phase, width, height, captureWidth, captureHeight, steps, day, faded)
      // Spatial water is drawn with the other transparent surfaces. Delay its
      // mirror until the main camera has populated the complete sun depth map.
      if (frame.reflect && !spatial) frame.reflect(draw, phase === 'reuse')
      else draw()
    } finally {
      this.finishStaging()
      if (spatial && scene) scene.fog = fog
    }
  }

  private compose(renderer: THREE.WebGLRenderer, camera: RenderCamera, frame: VisualFrame, drawScene: () => void,
    phase: ReturnType<StaticFrameCache['step']>, width: number, height: number, captureWidth: number, captureHeight: number,
    steps: number, day: number, faded: PlanSliceFrame['fadedLayers']) {
    if (!this.target) return
    const original = renderer.getRenderTarget()
    const allowNeighbourSamples = frame.allowNeighbourSamples && !frame.fast
    const features = frame.features ?? this.features
    const fx = features?.postFx
    const post = this.post.plan(fx, this.hdr, allowNeighbourSamples, phase, frame.quality, frame.budgetScale,
      frame.grade?.ambientOcclusion, (frame.light?.halo ?? 0) * (frame.windowGlow ?? 0))
    const { taps, volume, bloom } = post
    this.aoSamples = post.aoSamples
    const signed = this.aoSamples > 0
    const scene = frame.worldScene ?? frame.stationary?.scene
    if (phase !== 'reuse') {
      try {
        renderer.setRenderTarget(this.target)
        captureIndirect(this.captureScope, signed, () => {
          if (phase === 'bake') {
            if (signed) this.stageOpaque(frame.stationary!.scene)
            this.cache.drawStatic(frame.stationary!, renderer, camera)
          } else if (scene && (this.composed || signed)) this.transparency.drawOpaque(scene, drawScene, !!this.composed)
          else drawScene()
        })
        this.sceneCalls = this.opaqueCalls = renderer.info.render.calls
        this.sceneTriangles = this.opaqueTriangles = renderer.info.render.triangles
      } finally {
        renderer.setRenderTarget(original)
      }
    }
    if (scene && frame.plan && faded.length) {
      const mask = this.planFade.render(renderer, camera, scene, this.target, frame.plan, faded, frame.planDepthRevision)
      this.uniforms.planFadeMask.value = mask.texture
      this.uniforms.planDepthFade.value = true
      this.sceneCalls += mask.calls
      this.sceneTriangles += mask.triangles
    }

    const portals = volume ? frame.portals : undefined
    this.clearPortals()
    if (portals?.swPortalCount) {
      const data = portals.swPortalData
      if (data instanceof Float32Array) this.uniforms.swPortalData.value.set(data)
      else data.forEach((record, i) => record.toArray(this.uniforms.swPortalData.value, 4 * i))
      this.uniforms.swPortalCount.value = portals.swPortalCount
      this.uniforms.swPortalSteps.value = frame.quality === 'high' ? 4 : 3
      this.uniforms.swPortalGain.value = portals.swPortalGain
      this.uniforms.swPortalGrazing.value = portals.swPortalGrazing
    }
    const { min, max } = frame.bounds
    this.uniforms.clipToView.value.copy(camera.projectionMatrixInverse)
    this.uniforms.viewToWorld.value.setFromMatrix4(camera.matrixWorld)
    this.uniforms.eyePosition.value.setFromMatrixPosition(camera.matrixWorld)
    this.uniforms.eyePosition.value.y -= frame.datum
    this.uniforms.clipRange.value.set(camera.near, camera.far)
    this.uniforms.orthographic.value = camera instanceof THREE.OrthographicCamera
    this.uniforms.vignette.value = post.grade && frame.vignette === true && original === null
    this.uniforms.mapBounds.value.set(min.x, min.z, max.x, max.z)
    if (frame.atlas) this.uniforms.localRegion.value.copy(frame.atlas.region)
    const field = frame.atlas?.field
    if (field) this.uniforms.localRelief.value.set(field.low / 1000, field.relief / 1000)
    const box = volume ? field?.fog : undefined
    const minFog = this.uniforms.mistMin.value, maxFog = this.uniforms.mistMax.value
    if (box) {
      minFog.set(box.left / 1000, box.low / 1000 - 0.65, box.top / 1000)
      maxFog.set(box.right / 1000, box.high / 1000 + 1.8, box.bottom / 1000)
    } else {
      minFog.setScalar(0)
      maxFog.setScalar(0)
    }
    this.uniforms.localMap.value = frame.atlas?.texture ?? null
    this.uniforms.localLamps.value = features?.localLights !== 'off' && field?.light ? frame.settings.light.lamps / 100 : 0
    const { air, focus, color } = frame.settings
    const { wind, sun, focusDistance } = frame
    const dx = frame.elapsed * (wind ? wind.x * 0.51 / 67 : 0.0068)
    const dy = frame.elapsed * (wind ? wind.y * 0.51 / 48 : -0.0047)
    this.uniforms.drift.value.set(dx % 1, dy % 1)
    // Clouds use different frequencies. Wrapping the shared fog phase
    // before their frequency scaling would snap their positions mid-flight.
    this.sky.swCloudDrift.value.set(dx, dy)
    this.uniforms.scatter.value.copy(frame.color).multiplyScalar(0.69)
    this.uniforms.extinction.value = volume ? 0.007 * air.mist * Math.sqrt(THREE.MathUtils.clamp(frame.density / 2.65, 0.38, 1.6)) : 0
    this.uniforms.maxSteps.value = steps
    this.uniforms.aspectScale.value.set(height / width, 1)
    this.uniforms.lens.value.set(focusDistance * focus.distance / 100, focusDistance * focus.width / 100,
      post.dof ? focus.blur * 0.000125 : 0)
    this.uniforms.grade.value.set(color.warmth / 100, color.saturation / 100, color.contrast / 100)
    this.uniforms.glow.value = post.glow ? color.glow / 100 : 0
    this.uniforms.prefiltered.value = false
    this.uniforms.pixelStep.value.set(1 / captureWidth, 1 / captureHeight)
    this.uniforms.viewSlope.value.set(1 / camera.projectionMatrix.elements[0], 1 / camera.projectionMatrix.elements[5])
    this.uniforms.occlusionTaps.value = this.aoSamples
    this.uniforms.swObscurance.value = null
    if (signed) {
      this.uniforms.swObscurance.value = this.ao.render(renderer, this.target, camera, taps)
      this.sceneCalls++
      this.sceneTriangles++
    }
    let resolved = this.target
    if (phase === 'live' && signed && !this.composed && scene && this.transparency.hasTransparent) {
      // Reuse the legacy background pair for opaque resolve. The signed
      // texture is never a blending destination, including for particles.
      resolved = this.cache.filter(renderer, captureWidth, captureHeight, () => renderer.render(this.bakeScene, this.camera))
      this.sceneCalls++
      this.sceneTriangles++
      this.uniforms.prefiltered.value = true
      this.uniforms.sceneColor.value = resolved.texture
      this.uniforms.sceneDepth.value = resolved.depthTexture
      const shadows = renderer.shadowMap
      const { autoUpdate, needsUpdate } = shadows
      try {
        shadows.autoUpdate = shadows.needsUpdate = false
        renderer.setRenderTarget(resolved)
        frame.bindOpaqueCapture?.(this.target)
        if (this.transparency.drawTransparent(scene, renderer, camera, 0, frame.elapsed, captureHeight)) {
          this.transparentCalls = renderer.info.render.calls
          this.transparentTriangles = renderer.info.render.triangles
          this.sceneCalls += this.transparentCalls
          this.sceneTriangles += this.transparentTriangles
        }
      } finally {
        frame.bindOpaqueCapture?.()
        shadows.autoUpdate = autoUpdate
        shadows.needsUpdate = needsUpdate
        renderer.setRenderTarget(original)
      }
    }
    if (phase === 'bake') {
      // A bake may render depth with moving casters hidden. The next live
      // view must not treat that partial depth map as a complete one.
      if (sun.castShadow && sun.shadow.autoUpdate) sun.shadow.needsUpdate = true
      this.cache.bake(renderer, captureWidth, captureHeight, () => renderer.render(this.bakeScene, this.camera))
      this.sceneCalls++
      this.sceneTriangles++
    }
    if (phase !== 'live') {
      this.cache.composite(frame.stationary!, renderer, this.target, phase === 'reuse')
      this.sceneCalls += 1 + renderer.info.render.calls
      this.sceneTriangles += 1 + renderer.info.render.triangles
      this.uniforms.prefiltered.value = true
    }
    this.uniforms.warmBloom.value = bloom
    this.uniforms.warmHighlights.value = null
    const reduceHighlights = (source: THREE.WebGLRenderTarget, spatial: boolean) => {
      if (bloom <= 0 || !frame.light) return
      this.uniforms.warmHighlights.value = this.post.highlights.render(renderer, source, frame.light.warmTint, spatial)
      this.sceneCalls++
      this.sceneTriangles++
    }
    this.uniforms.datum.value = frame.datum
    const depth = volume && renderer.shadowMap.enabled && sun.castShadow ? sun.shadow.map?.depthTexture : null
    const valid = phase === 'live' && sun.visible && sun.intensity > 0 && !sun.shadow.needsUpdate && !renderer.shadowMap.needsUpdate
      && (depth?.compareFunction === THREE.LessEqualCompare || depth?.compareFunction === THREE.GreaterEqualCompare)
      && sun.shadow.matrix.elements.every(Number.isFinite)
    this.uniforms.sunDepth.value = valid ? depth : null
    this.uniforms.shaftBias.value = depth?.compareFunction === THREE.GreaterEqualCompare ? -sun.shadow.bias : sun.shadow.bias
    this.uniforms.shaftSteps.value = frame.quality === 'high' ? 12 : 7
    const h = Math.max(6, max.y - min.y)
    const diagonal = Math.hypot(max.x - min.x, max.y - min.y, max.z - min.z)
    this.uniforms.shaftBounds.value.set(min.y - frame.datum - Math.max(1, .04 * h),
      max.y - frame.datum + Math.max(3, .12 * h), THREE.MathUtils.clamp(.65 * diagonal + .20 * focusDistance, 26, 110))
    this.uniforms.worldToSun.value.copy(sun.shadow.matrix)
    this.uniforms.cloudUV.value.w = 0
    if (volume && air.clouds && sun.intensity > 0) {
      if (!this.clouds) {
        const samples = detailSamples?.clouds
        const data = samples?.length === cloudSize ** 2 ? samples : cloudDensity()
        const tex = this.clouds = new THREE.DataTexture(data, cloudSize, cloudSize, THREE.RedFormat)
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping
        tex.magFilter = tex.minFilter = THREE.LinearFilter
        tex.needsUpdate = true
        this.uniforms.cloudMap.value = tex
      }
      const offset = cloudOffset(frame.grassAngle, frame.settings, frame.elapsed)
      const origin = sun.target.position, pos = sun.position
      this.uniforms.skySlope.value.set(pos.x - origin.x, pos.z - origin.z).multiplyScalar(1 / Math.max(0.01, pos.y - origin.y))
      this.uniforms.cloudUV.value.set(offset.x / 1000, offset.y / 1000, 1000 / cloudSpanMm,
        air.clouds / 100 * Math.min(1, sun.intensity / 1.1))
    }
    const authoredAir = frame.environment?.visuals3D?.air
    const intensity = Math.max(0, sun.intensity)
    const shaftIntensity = day < 1 && authoredAir?.shafts === undefined
      ? THREE.MathUtils.lerp(2 * intensity / (2 + intensity), intensity, day) : intensity
    const shaftsEnabled = this.uniforms.sunDepth.value && authoredAir?.enabled !== false && authoredAir?.shafts !== 0
      && (!this.composed || !frame.environment?.sky || this.sky.swSkyBody.value.x > 0)
    this.uniforms.sunScatter.value.copy(sun.color).multiplyScalar(
      shaftsEnabled ? air.shafts * 0.00074 * shaftIntensity * sun.shadow.intensity : 0)
    if (!this.composed || !frame.worldScene) {
      reduceHighlights(resolved, false)
      renderer.render(this.scene, this.camera)
      return
    }
    const shadows = renderer.shadowMap
    const { autoUpdate, needsUpdate } = shadows
    try {
      shadows.autoUpdate = shadows.needsUpdate = false
      renderer.setRenderTarget(this.composed)
      renderer.render(this.medium, this.camera)
      this.sceneCalls++
      this.sceneTriangles++
      const scene = frame.worldScene
      const drawTransparent = () => {
        frame.bindOpaqueCapture?.(this.target)
        const bubbles = (frame.environment?.underwater?.bubbles ?? .55) * (frame.fast ? .45 : 1)
          * (frame.budgetScale ?? 1) * (frame.quality === 'balanced' ? .65 : 1)
        if (this.transparency.drawTransparent(scene, renderer, camera, bubbles, frame.elapsed, captureHeight)) {
          this.transparentCalls = renderer.info.render.calls
          this.transparentTriangles = renderer.info.render.triangles
          this.sceneCalls += this.transparentCalls
          this.sceneTriangles += this.transparentTriangles
        }
      }
      if (frame.reflect) frame.reflect(drawTransparent, false)
      else drawTransparent()
    } finally {
      shadows.autoUpdate = autoUpdate
      shadows.needsUpdate = needsUpdate
      renderer.setRenderTarget(original)
      frame.bindOpaqueCapture?.()
    }
    reduceHighlights(this.composed, true)
    renderer.render(this.display, this.camera)
  }

  dispose(): void {
    this.finishStaging()
    this.post.dispose()
    this.planFade.dispose()
    releaseMaterial(this.bakeMaterial)
    releaseMaterial(this.mediumMaterial)
    releaseMaterial(this.displayMaterial)
    this.transparency.dispose()
    this.composed?.dispose()
    this.composed = undefined
    this.geometry.dispose()
    releaseMaterial(this.material)
    this.noise.dispose()
    this.clouds?.dispose()
    this.target?.dispose()
    this.target = undefined
  }
}
