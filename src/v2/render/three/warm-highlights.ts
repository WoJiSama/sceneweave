import * as THREE from 'three'
import type { A4WarmupJob } from './a4-contract.js'
import { releaseMaterial } from './material-link.js'

/** Threshold in linear HDR before downsampling, so sky, fog and neutral
 * highlights cannot bleed into a window's coloured halo. */
export class WarmHighlights {
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.Camera()
  private readonly uniforms = {
    lit: { value: null as THREE.Texture | null },
    depth: { value: null as THREE.DepthTexture | null },
    spatial: { value: false },
    stepUV: { value: new THREE.Vector2() },
    tint: { value: new THREE.Color() },
  }
  private readonly material = new THREE.ShaderMaterial({
    name: 'warm-highlight-reduction', glslVersion: THREE.GLSL3, uniforms: this.uniforms,
    depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending,
    vertexShader: `
      out vec2 uvScreen;
      void main() {
        uvScreen = position.xy * 0.5 + 0.5;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D lit;
      uniform sampler2D depth;
      uniform bool spatial;
      uniform vec2 stepUV;
      uniform vec3 tint;
      in vec2 uvScreen;
      out vec4 highlights;
      vec3 extractLight(vec2 uv) {
        vec4 pixel = texture(lit, uv);
        float eligible = spatial ? clamp(pixel.a, 0.0, 1.0) : float(texture(depth, uv).r < .999999);
        vec3 radiance = pixel.rgb;
        float warm = smoothstep(.025, .18, radiance.r - radiance.b);
        vec3 hue = radiance / max(length(radiance), 0.0001);
        float temperature = smoothstep(0.87, 0.983, dot(hue, normalize(tint)));
        float peak = max(max(radiance.r, radiance.g), radiance.b);
        return min(radiance, vec3(3.5)) * eligible * warm * temperature * smoothstep(0.68, 1.9, peak);
      }
      void main() {
        vec3 glow = extractLight(uvScreen + stepUV) + extractLight(uvScreen - stepUV)
          + extractLight(uvScreen + vec2(stepUV.x, -stepUV.y))
          + extractLight(uvScreen + vec2(-stepUV.x, stepUV.y));
        highlights = vec4(glow * 0.25, 1.0);
      }
    `,
  })
  private target?: THREE.WebGLRenderTarget

  constructor(geometry: THREE.BufferGeometry) {
    const triangle = new THREE.Mesh(geometry, this.material)
    triangle.frustumCulled = false
    this.scene.add(triangle)
  }

  get warmup(): A4WarmupJob { return { scene: this.scene, camera: this.camera, target: 'RGBA16F' } }

  render(renderer: THREE.WebGLRenderer, source: THREE.WebGLRenderTarget, tint: string, spatial = false) {
    const width = Math.max(1, Math.ceil(source.width / 4)), height = Math.max(1, Math.ceil(source.height / 4))
    this.target ??= new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, depthBuffer: false,
    })
    this.target.setSize(width, height)
    this.uniforms.spatial.value = spatial
    this.uniforms.lit.value = source.texture
    this.uniforms.depth.value = source.depthTexture
    this.uniforms.stepUV.value.set(1 / source.width, 1 / source.height)
    this.uniforms.tint.value.set(tint)
    const previous = renderer.getRenderTarget()
    try {
      renderer.setRenderTarget(this.target)
      renderer.render(this.scene, this.camera)
    } finally { renderer.setRenderTarget(previous) }
    return this.target.texture
  }

  get bytes() { return this.target ? Math.ceil(this.target.width * this.target.height * 8 * 4 / 3) : 0 }

  release() {
    this.target?.dispose()
    this.target = undefined
    this.uniforms.lit.value = this.uniforms.depth.value = null
  }

  dispose() {
    this.release()
    releaseMaterial(this.material)
  }
}
