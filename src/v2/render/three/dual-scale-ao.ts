import * as THREE from 'three'
import type { RenderCamera } from './render-camera.js'
import { passBudget } from './adaptive-quality.js'
import { A4_LOOK_CALIBRATIONS, type A4LookCalibration, type A4WarmupJob } from './a4-contract.js'
import { releaseMaterial } from './material-link.js'
import type { ThreeQuality } from './prop-adapter.js'

export function aoTaps(quality: ThreeQuality, detail?: number): readonly [number, number] {
  const budget = passBudget(detail).ao
  if (quality === 'balanced' && budget >= 8) return [5, 3]
  switch (budget) {
    case 18: return [10, 8]
    case 16: return [8, 8]
    case 12: return [7, 5]
    case 6: return [4, 2]
    case 0: return [0, 0]
  }
}

export function aoWeights(recipe: number, cal: A4LookCalibration = A4_LOOK_CALIBRATIONS.miniature, interior = false) {
  const weight = recipe > 0 ? THREE.MathUtils.clamp(recipe / .42, .65, 1.15) : 0
  const { contact, macro, maxRemovable } = cal.ao
  return [contact * weight, macro * weight * (interior ? .35 : 1), maxRemovable] as const
}

const fragmentShader = /* glsl */ `
  uniform sampler2D sceneDepth;
  uniform vec2 viewSlope, clipRange;
  uniform bool orthographic;
  uniform ivec2 radialTaps;
  out vec4 obscurance;
  vec2 pixelStep;

  float metres(float d) {
    if (orthographic) return mix(clipRange.x, clipRange.y, d);
    return clipRange.x * clipRange.y / mix(clipRange.y, clipRange.x, d);
  }
  vec3 viewPosition(vec2 uv, float z) {
    return vec3((2.0 * uv - 1.0) * viewSlope * (orthographic ? 1.0 : z), -z);
  }
  vec3 surfaceDelta(vec2 uv, vec3 p, vec2 delta) {
    vec2 a = uv + delta, b = uv - delta;
    float plus = metres(textureLod(sceneDepth, a, 0.0).r);
    float minus = metres(textureLod(sceneDepth, b, 0.0).r);
    return abs(plus + p.z) < abs(minus + p.z)
      ? viewPosition(a, plus) - p : p - viewPosition(b, minus);
  }
  float radial(vec2 center, vec3 p, vec3 normal, float radius, float pixelM, vec2 direction, int count) {
    float bias = min(.24 * radius, .016 * radius + .58 * pixelM);
    vec2 scale = radius / (2.0 * (orthographic ? 1.0 : -p.z) * viewSlope);
    float sum = 0.0, weight = 0.0;
    for (int i = 0; i < count; ++i) {
      vec2 sampleUV = center + direction * scale * ((float(i) + .6) / float(count));
      direction = mat2(-.73736888, .67549029, -.67549029, -.73736888) * direction;
      if (any(greaterThanEqual(abs(sampleUV - .5), vec2(.5)))) continue;
      float d = textureLod(sceneDepth, sampleUV, 0.0).r;
      if (d >= 1.0) continue;
      vec2 uv = (floor(sampleUV / pixelStep) + .5) * pixelStep;
      vec3 offset = viewPosition(uv, metres(d)) - p;
      float distSq = max(1e-7, dot(offset, offset));
      float falloff = 1.0 - smoothstep(.12, 1.0, distSq / (radius * radius));
      sum += falloff * max(0.0, (dot(normal, offset) - bias) * inversesqrt(distSq) - .06);
      weight += 1.0;
    }
    return min(1.0, 4.3 * sum / max(1.0, weight));
  }

  void main() {
    ivec2 size = textureSize(sceneDepth, 0);
    pixelStep = 1.0 / vec2(size);
    ivec2 origin = ivec2(gl_FragCoord.xy) * 2;
    ivec2 nearest = origin;
    float depth = 1.0;
    // Keep the chosen sample's position and depth together, including odd last rows.
    for (int i = 0; i < 4; ++i) {
      ivec2 p = min(size - 1, origin + ivec2(i % 2, i / 2));
      float d = texelFetch(sceneDepth, p, 0).r;
      if (d < depth) { nearest = p; depth = d; }
    }
    if (depth >= 1.0) { obscurance = vec4(0.0, 0.0, 1.0, 1.0); return; }
    float depthM = metres(depth);
    float code = floor(.5 + 65535.0 * log2(depthM / clipRange.x) / log2(clipRange.y / clipRange.x));
    obscurance = vec4(0.0, 0.0, floor(code / 256.0), mod(code, 256.0)) / 255.0;
    vec2 uv = (vec2(nearest) + .5) * pixelStep;
    vec3 p = viewPosition(uv, depthM);
    vec3 axis = cross(surfaceDelta(uv, p, vec2(pixelStep.x, 0.0)), surfaceDelta(uv, p, vec2(0.0, pixelStep.y)));
    if (dot(axis, axis) < 1e-16) return;
    vec3 normal = normalize(axis);
    float pixelM = 2.0 * (orthographic ? 1.0 : depthM) * viewSlope.y * pixelStep.y;
    float Rc = clamp(.035 * depthM, .25, 1.20);
    float Rm = clamp(1.40 + .12 * depthM, 2.80, 8.00);
    obscurance.r = radial(uv, p, normal, Rc, pixelM, vec2(.9238795, .3826834), radialTaps.x);
    obscurance.g = radial(uv, p, normal, Rm, pixelM, vec2(-.5555702, .8314696), radialTaps.y);
  }
`

export const bilateralAO = /* glsl */ `
  uniform sampler2D swObscurance;
  uniform vec3 swAoWeights;
  float combinedOcclusion(float depthM) {
    float metresPerPixel = 2.0 * (orthographic ? 1.0 : depthM) * viewSlope.y * pixelStep.y;
    float sigma = clamp(2.5 * metresPerPixel, .025, .25);
    vec2 texel = fogUV / pixelStep * .5 - .5;
    vec2 f = fract(texel);
    ivec2 size = textureSize(swObscurance, 0);
    vec2 sum = vec2(0.0);
    float weight = 0.0;
    for (int i = 0; i < 4; ++i) {
      ivec2 at = ivec2(i % 2, i / 2);
      ivec2 index = clamp(ivec2(floor(texel)) + at, ivec2(0), size - 1);
      vec4 data = texelFetch(swObscurance, index, 0);
      float code = dot(data.ba, vec2(256.0, 1.0)) * (255.0 / 65535.0);
      float other = clipRange.x * exp2(code * log2(clipRange.y / clipRange.x));
      float diff = abs(other - depthM);
      if (diff > 3.0 * sigma || code >= 1.0) continue;
      vec2 bilinear = mix(1.0 - f, f, vec2(at));
      float w = bilinear.x * bilinear.y * exp(-diff / sigma);
      sum += w * data.rg;
      weight += w;
    }
    return weight > 0.0 ? min(swAoWeights.z, dot(sum, swAoWeights.xy) / weight) : 0.0;
  }
`

/** The sole AO allocation. No depth, history, filtering buffer or MSAA. */
export class DualScaleAoPass {
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.Camera()
  private readonly uniforms = {
    sceneDepth: { value: null as THREE.DepthTexture | null },
    clipRange: { value: new THREE.Vector2() },
    orthographic: { value: false },
    viewSlope: { value: new THREE.Vector2() },
    radialTaps: { value: new THREE.Vector2() },
  }
  private readonly material = new THREE.ShaderMaterial({
    name: 'dual-scale-ao', glslVersion: THREE.GLSL3, uniforms: this.uniforms, fragmentShader,
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    toneMapped: false, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  })
  private target?: THREE.WebGLRenderTarget
  get width() { return this.target?.width ?? 0 }
  get height() { return this.target?.height ?? 0 }
  get bytes() { return this.width * this.height * 4 }
  get warmup(): A4WarmupJob { return { scene: this.scene, camera: this.camera, target: 'RGBA8' } }

  constructor(geometry: THREE.BufferGeometry) {
    const mesh = new THREE.Mesh(geometry, this.material)
    mesh.frustumCulled = false
    this.scene.add(mesh)
  }

  render(renderer: THREE.WebGLRenderer, source: THREE.WebGLRenderTarget, camera: RenderCamera,
    taps: readonly [number, number]) {
    const width = Math.ceil(source.width / 2), height = Math.ceil(source.height / 2)
    this.target ??= new THREE.WebGLRenderTarget(width, height, {
      type: THREE.UnsignedByteType, internalFormat: 'RGBA8', format: THREE.RGBAFormat, depthBuffer: false,
      generateMipmaps: false, samples: 0, magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter,
    })
    this.target.setSize(width, height)
    this.uniforms.sceneDepth.value = source.depthTexture
    this.uniforms.clipRange.value.set(camera.near, camera.far)
    this.uniforms.orthographic.value = camera instanceof THREE.OrthographicCamera
    this.uniforms.viewSlope.value.set(1 / camera.projectionMatrix.elements[0], 1 / camera.projectionMatrix.elements[5])
    this.uniforms.radialTaps.value.set(...taps)
    const previous = renderer.getRenderTarget()
    try {
      renderer.setRenderTarget(this.target)
      renderer.render(this.scene, this.camera)
    } finally { renderer.setRenderTarget(previous) }
    return this.target.texture
  }

  release() {
    this.target?.dispose()
    this.target = undefined
    this.uniforms.sceneDepth.value = null
  }

  dispose() {
    this.release()
    releaseMaterial(this.material)
  }
}
