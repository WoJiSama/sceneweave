import * as THREE from 'three'
import type { ThreeQuality } from './prop-adapter.js'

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
  uniform vec2 drift;
  uniform vec3 scatter;
  uniform float extinction;
  uniform int maxSteps;
  in vec2 fogUV;
  in vec3 fogRay;
  out vec4 fogColor;
  #define gl_FragColor fogColor

  float fogOpacity() {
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
    float depth = texture(sceneDepth, fogUV).r;
    float hit = (clipRange.x * clipRange.y) / mix(clipRange.y, clipRange.x, depth) * rayLength;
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
      float wisp = smoothstep(0.37, 0.76, texture(densityField, noisePoint).r);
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

  void main() {
    vec4 color = texture(sceneColor, fogUV);
    gl_FragColor = vec4(mix(color.rgb, scatter, fogOpacity()), color.a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`

const qualityBudgets = {
  balanced: { pixels: 1_800_000, msaaPixels: 1_250_000, steps: 8 },
  high: { pixels: 3_000_000, msaaPixels: 1_500_000, steps: 13 },
} satisfies Record<ThreeQuality, { pixels: number; msaaPixels: number; steps: number }>

interface FogFrame {
  bounds: THREE.Box3
  datum: number
  color: THREE.Color
  density: number
  elapsed: number
  quality: ThreeQuality
}

/** Composites a ground mist from the same filtered scene render presented to the viewport. */
export class VolumetricFogPass {
  private readonly noise = makeNoiseTexture()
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
    drift: { value: new THREE.Vector2() },
    scatter: { value: new THREE.Color() },
    extinction: { value: 0 },
    maxSteps: { value: 8 },
  }
  private readonly material = new THREE.ShaderMaterial({
    uniforms: this.uniforms, vertexShader, fragmentShader, glslVersion: THREE.GLSL3,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending, name: 'volumetric-fog',
  })
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.Camera()
  private readonly samples: number
  private target?: THREE.WebGLRenderTarget
  sceneCalls = 0
  sceneTriangles = 0

  static supported(renderer: THREE.WebGLRenderer): boolean {
    return Boolean(renderer.extensions?.has('EXT_color_buffer_float') || renderer.extensions?.has('EXT_color_buffer_half_float'))
  }

  constructor(renderer: THREE.WebGLRenderer) {
    const triangle = new THREE.Mesh(this.geometry, this.material)
    triangle.frustumCulled = false
    this.scene.add(triangle)
    const gl = renderer.getContext() as WebGL2RenderingContext
    const samples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES) as Int32Array | null
    this.samples = samples ? Math.max(0, ...Array.from(samples).filter(count => count <= 4)) : 0
  }

  render(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, frame: FogFrame, drawScene: () => void): void {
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
    try {
      renderer.setRenderTarget(this.target)
      drawScene()
      this.sceneCalls = renderer.info.render.calls
      this.sceneTriangles = renderer.info.render.triangles
    } finally {
      renderer.setRenderTarget(original)
    }

    const { min, max } = frame.bounds
    this.uniforms.clipToView.value.copy(camera.projectionMatrixInverse)
    this.uniforms.viewToWorld.value.setFromMatrix4(camera.matrixWorld)
    this.uniforms.eye.value.setFromMatrixPosition(camera.matrixWorld)
    this.uniforms.eye.value.y -= frame.datum
    this.uniforms.clipRange.value.set(camera.near, camera.far)
    this.uniforms.mapBounds.value.set(min.x, min.z, max.x, max.z)
    this.uniforms.drift.value.set((frame.elapsed * 0.0068) % 1, (frame.elapsed * -0.0047) % 1)
    this.uniforms.scatter.value.copy(frame.color).multiplyScalar(0.69)
    this.uniforms.extinction.value = 0.70 * Math.sqrt(THREE.MathUtils.clamp(frame.density / 2.65, 0.38, 1.6))
    this.uniforms.maxSteps.value = budget.steps
    renderer.render(this.scene, this.camera)
  }

  dispose(): void {
    this.geometry.dispose()
    this.material.dispose()
    this.noise.dispose()
    this.target?.dispose()
    this.target = undefined
  }
}
