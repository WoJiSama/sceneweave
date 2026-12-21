import * as THREE from 'three'
import { cloudDensity, cloudOffset, cloudSize, cloudSpanMm } from '@sceneweave/terrain'
import type { PackRenderRecipe, resolveVisuals } from '@sceneweave/core'
import type { ThreeQuality } from './prop-adapter.js'
import { visualShader } from './visual-shader.js'
import { environmentSampler } from './environment-atlas.js'
import { WarmHighlights } from './warm-highlights.js'
import { StaticFrameCache, type StaticFramePlan } from './static-frame.js'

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
      const at = (x: number, y: number, z: number) => lattice[((z % period) * period + y % period) * period + x % period]
      const coordinates = Array.from({ length: noiseSize }, (_, i) => {
        const position = (i + 0.5) * period / noiseSize
        const index = Math.floor(position)
        return { index, weight: smoothstep(position - index, 0, 1) }
      })
      let texel = 0
      for (const { index: z, weight: w } of coordinates) {
        for (const { index: y, weight: v } of coordinates) {
          for (const { index: x, weight: u } of coordinates) {
            const front = lerp(lerp(at(x, y, z), at(x + 1, y, z), u), lerp(at(x, y + 1, z), at(x + 1, y + 1, z), u), v)
            const back = lerp(lerp(at(x, y, z + 1), at(x + 1, y, z + 1), u), lerp(at(x, y + 1, z + 1), at(x + 1, y + 1, z + 1), u), v)
            field[texel++] += amplitude * lerp(front, back, w)
          }
        }
      }
    }
    noiseData = Uint8Array.from(field, value => Math.round(value * 255))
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
  out vec3 fogRay;
  void main() {
    fogUV = position.xy * 0.5 + 0.5;
    vec3 viewRay = (clipToView * vec4(position.xy, 0.0, 1.0)).xyz;
    fogRay = viewToWorld * (viewRay / -viewRay.z);
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

const fragmentShader = /* glsl */`
  uniform sampler2D sceneColor;
  uniform sampler2D sceneDepth;
  uniform highp sampler3D densityField;
  uniform vec3 eye;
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
  in vec2 fogUV;
  in vec3 fogRay;
  out vec4 fogColor;
  #define gl_FragColor fogColor
  ${visualShader}
  ${environmentSampler}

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
    vec4 color = texture(sceneColor, fogUV);
    float z = viewDepth(fogUV);
    if (!prefiltered) {
      if (lens.z > 0.0) color.rgb = focusColor(color.rgb, z);
      color.rgb = ambientContact(color.rgb, z);
    }
    #ifdef CACHE_BACKGROUND
    gl_FragDepth = texture(sceneDepth, fogUV).r;
    gl_FragColor = color;
    return;
    #endif
    if (glow > 0.0) color.rgb += softGlow();
    if (warmBloom > 0.0) color.rgb += warmScatter();
    color.rgb = paintLight(underCloud(color.rgb, z), z);
    color.rgb = mix(color.rgb, scatter * 1.55, paintedMist(z));
    if (extinction > 0.0) color.rgb = mix(color.rgb, scatter, fogOpacity(z));
    if (sunScatter.r > 0.0) color.rgb += sunlight(z);
    gl_FragColor = color;
    #include <tonemapping_fragment>
    gl_FragColor.rgb = gradeColor(gl_FragColor.rgb);
    if (vignette) {
      vec2 d = fogUV - 0.5;
      gl_FragColor.rgb *= 1.0 - dot(d, d) * 0.14;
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
    eye: { value: new THREE.Vector3() },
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
    vignette: { value: false },
    glow: { value: 0 },
    occlusionTaps: { value: 0 },
    occlusionWeight: { value: 0 },
    coolAmbient: { value: new THREE.Color() },
    warmSun: { value: new THREE.Color() },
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
  private readonly highlights = new WarmHighlights(this.geometry)
  readonly cache = new StaticFrameCache(this.geometry)
  private readonly camera = new THREE.Camera()
  private readonly samples: number
  private target?: THREE.WebGLRenderTarget
  sceneCalls = 0
  sceneTriangles = 0
  aoSamples = 0

  get targetBytes() {
    const rt = this.target
    return (rt ? rt.width * rt.height * 12 * (1 + rt.samples) : 0) + this.highlights.bytes + this.cache.bytes
  }

  resetHistory() {
    this.cache.invalidate(true)
    this.highlights.release()
    this.uniforms.warmHighlights.value = null
  }

  static supported(renderer: THREE.WebGLRenderer): boolean {
    return Boolean(renderer.extensions?.has('EXT_color_buffer_float') || renderer.extensions?.has('EXT_color_buffer_half_float'))
  }

  static needed({ air, focus, color }: Visuals): boolean {
    return air.clouds > 0 || air.mist > 0 || air.shafts > 0 || focus.blur > 0 || color.glow > 0 ||
      color.warmth !== 0 || color.saturation !== 100 || color.contrast !== 100
  }

  constructor(renderer: THREE.WebGLRenderer) {
    const triangle = new THREE.Mesh(this.geometry, this.material)
    triangle.frustumCulled = false
    this.scene.add(triangle)
    const bakeTriangle = new THREE.Mesh(this.geometry, this.bakeMaterial)
    bakeTriangle.frustumCulled = false
    this.bakeScene.add(bakeTriangle)
    const gl = renderer.getContext() as WebGL2RenderingContext
    const samples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES) as Int32Array | null
    this.samples = samples ? Math.max(0, ...Array.from(samples).filter(count => count <= 4)) : 0
  }

  prepare(renderer: THREE.WebGLRenderer) {
    if (renderer.extensions.has('KHR_parallel_shader_compile')) return Promise.all([
      renderer.compileAsync(this.scene, this.camera), renderer.compileAsync(this.bakeScene, this.camera),
    ])
  }

  render(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, frame: VisualFrame, drawScene: () => void): void {
    const original = renderer.getRenderTarget()
    const width = Math.max(1, original?.width ?? renderer.domElement.width)
    const height = Math.max(1, original?.height ?? renderer.domElement.height)
    const budget = qualityBudgets[frame.quality]
    const scale = Math.min(1, Math.sqrt(budget.pixels / (width * height)))
    const captureWidth = Math.max(1, Math.round(width * scale))
    const captureHeight = Math.max(1, Math.round(height * scale))
    const samples = captureWidth * captureHeight <= budget.msaaPixels ? this.samples : 0
    if (!this.target || this.target.samples !== samples) {
      this.target?.dispose()
      this.target = new THREE.WebGLRenderTarget(captureWidth, captureHeight, {
        type: THREE.HalfFloatType, samples, depthTexture: new THREE.DepthTexture(captureWidth, captureHeight),
      })
      this.uniforms.sceneColor.value = this.target.texture
      this.uniforms.sceneDepth.value = this.target.depthTexture
    } else this.target.setSize(captureWidth, captureHeight)

    this.sceneCalls = this.sceneTriangles = 0
    const phase = this.cache.step(frame.stationary, captureWidth, captureHeight)
    const draw = () => this.compose(renderer, camera, frame, drawScene, phase, width, height, captureWidth, captureHeight, budget.steps)
    if (frame.reflect) frame.reflect(draw, phase === 'reuse')
    else draw()
  }

  private compose(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, frame: VisualFrame, drawScene: () => void,
    phase: ReturnType<StaticFrameCache['step']>, width: number, height: number, captureWidth: number, captureHeight: number, steps: number) {
    if (!this.target) return
    const original = renderer.getRenderTarget()
    if (phase !== 'reuse') {
      try {
        renderer.setRenderTarget(this.target)
        if (phase === 'bake') this.cache.drawStatic(frame.stationary!, renderer, camera)
        else drawScene()
        this.sceneCalls = renderer.info.render.calls
        this.sceneTriangles = renderer.info.render.triangles
      } finally {
        renderer.setRenderTarget(original)
      }
    }

    const { min, max } = frame.bounds
    this.uniforms.clipToView.value.copy(camera.projectionMatrixInverse)
    this.uniforms.viewToWorld.value.setFromMatrix4(camera.matrixWorld)
    this.uniforms.eye.value.setFromMatrixPosition(camera.matrixWorld)
    this.uniforms.eye.value.y -= frame.datum
    this.uniforms.clipRange.value.set(camera.near, camera.far)
    this.uniforms.vignette.value = frame.vignette === true && original === null
    this.uniforms.mapBounds.value.set(min.x, min.z, max.x, max.z)
    if (frame.atlas) this.uniforms.localRegion.value.copy(frame.atlas.region)
    const field = frame.atlas?.field
    if (field) this.uniforms.localRelief.value.set(field.low / 1000, field.relief / 1000)
    const box = field?.fog
    const minFog = this.uniforms.mistMin.value, maxFog = this.uniforms.mistMax.value
    if (box) {
      minFog.set(box.left / 1000, box.low / 1000 - 0.65, box.top / 1000)
      maxFog.set(box.right / 1000, box.high / 1000 + 1.8, box.bottom / 1000)
    } else {
      minFog.setScalar(0)
      maxFog.setScalar(0)
    }
    this.uniforms.localMap.value = frame.atlas?.texture ?? null
    this.uniforms.localLamps.value = field?.light ? frame.settings.light.lamps / 100 : 0
    const { air, focus, color } = frame.settings
    const { wind, sun, focusDistance, allowNeighbourSamples } = frame
    this.uniforms.drift.value.set((frame.elapsed * (wind ? wind.x * 0.51 / 67 : 0.0068)) % 1,
      (frame.elapsed * (wind ? wind.y * 0.51 / 48 : -0.0047)) % 1)
    this.uniforms.scatter.value.copy(frame.color).multiplyScalar(0.69)
    this.uniforms.extinction.value = 0.007 * air.mist * Math.sqrt(THREE.MathUtils.clamp(frame.density / 2.65, 0.38, 1.6))
    this.uniforms.maxSteps.value = steps
    this.uniforms.aspectScale.value.set(height / width, 1)
    this.uniforms.lens.value.set(focusDistance * focus.distance / 100, focusDistance * focus.width / 100,
      allowNeighbourSamples ? focus.blur * 0.000125 : 0)
    this.uniforms.grade.value.set(color.warmth / 100, color.saturation / 100, color.contrast / 100)
    this.uniforms.glow.value = allowNeighbourSamples ? color.glow / 100 : 0
    const grade = frame.grade
    this.uniforms.prefiltered.value = false
    this.uniforms.pixelStep.value.set(1 / captureWidth, 1 / captureHeight)
    this.uniforms.viewSlope.value.set(1 / camera.projectionMatrix.elements[0], 1 / camera.projectionMatrix.elements[5])
    this.uniforms.occlusionTaps.value = allowNeighbourSamples && grade?.ambientOcclusion
      ? frame.quality === 'high' ? 18 : 8 : 0
    this.aoSamples = phase === 'reuse' ? 0 : this.uniforms.occlusionTaps.value
    this.uniforms.occlusionWeight.value = grade?.ambientOcclusion ?? 0
    if (grade) {
      this.uniforms.coolAmbient.value.set(grade.coolAmbient)
      this.uniforms.warmSun.value.set(grade.warmSun)
    }
    if (phase === 'bake') {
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
    const bloom = allowNeighbourSamples && frame.light ? frame.light.halo * (frame.windowGlow ?? 0) : 0
    this.uniforms.warmBloom.value = bloom
    if (bloom > 0 && frame.light) {
      this.uniforms.warmHighlights.value = this.highlights.render(renderer, this.target, frame.light.warmTint)
      this.sceneCalls++
      this.sceneTriangles++
    } else this.uniforms.warmHighlights.value = null
    this.uniforms.datum.value = frame.datum
    const depth = renderer.shadowMap.enabled && sun.castShadow ? sun.shadow.map?.depthTexture : null
    this.uniforms.sunDepth.value = depth?.compareFunction != null ? depth : null
    this.uniforms.worldToSun.value.copy(sun.shadow.matrix)
    this.uniforms.cloudUV.value.w = 0
    if (air.clouds && sun.intensity > 0) {
      if (!this.clouds) {
        const tex = this.clouds = new THREE.DataTexture(cloudDensity(), cloudSize, cloudSize, THREE.RedFormat)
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
    this.uniforms.sunScatter.value.copy(sun.color).multiplyScalar(
      this.uniforms.sunDepth.value ? air.shafts * 0.00074 * sun.intensity * sun.shadow.intensity : 0)
    renderer.render(this.scene, this.camera)
  }

  dispose(): void {
    this.cache.dispose()
    this.highlights.dispose()
    this.bakeMaterial.dispose()
    this.geometry.dispose()
    this.material.dispose()
    this.noise.dispose()
    this.clouds?.dispose()
    this.target?.dispose()
    this.target = undefined
  }
}
