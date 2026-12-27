import * as THREE from 'three'
import { requiresResolvedAlpha } from './indirect-capture.js'
import type { PlanSliceFrame } from './plan-view-slice.js'
import type { RenderCamera } from './render-camera.js'

export const planBackdropShader = /* glsl */`
  vec3 swPlanBackdrop(vec3 color, vec3 air, float fade) {
    vec3 weights = vec3(.2126, .7152, .0722);
    float value = dot(color, weights);
    vec3 neutralAir = dot(air, weights) * vec3(.90, .97, 1.04);
    vec3 tint = mix(air, neutralAir, .75);
    vec3 veil = mix(vec3(value), tint, .58);
    return mix(color, veil, fade);
  }
`

function drawOpaque(scene: THREE.Scene, hidden: THREE.Material, draw: () => void) {
  const originals = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>()
  try {
    scene.traverseVisible(node => {
      const mesh = node as THREE.Mesh
      const material = mesh.material
      if (!material) return
      if (Array.isArray(material) ? !material.some(requiresResolvedAlpha) : !requiresResolvedAlpha(material)) return
      originals.set(mesh, material)
      mesh.material = Array.isArray(material) ? material.map(entry => requiresResolvedAlpha(entry) ? hidden : entry) : hidden
    })
    draw()
  } finally {
    for (const [node, material] of originals) node.material = material
  }
}

/** Replay just the backdrop floors, with the original opaque shaders and
 * depth, to find their visible pixels in the complete world capture. */
export class PlanDepthFadePass {
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.Camera()
  private readonly hidden = new THREE.Material()
  private readonly material = new THREE.ShaderMaterial({
    uniforms: { worldDepth: { value: null }, layerDepth: { value: null }, weight: { value: 0 } },
    name: 'plan-depth-fade-mask', glslVersion: THREE.GLSL3,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
    vertexShader: `out vec2 uvAt;
      void main() {
        uvAt = position.xy * .5 + .5;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: `in vec2 uvAt;
      uniform sampler2D worldDepth, layerDepth;
      uniform float weight;
      out vec4 pixel;
      void main() {
        float depth = texture(worldDepth, uvAt).r;
        float layer = texture(layerDepth, uvAt).r;
        if (depth >= 1.0 || layer != depth) discard;
        pixel = vec4(weight, 0.0, 0.0, 1.0);
      }`,
  })
  private isolated?: THREE.WebGLRenderTarget
  private mask?: THREE.WebGLRenderTarget
  private revision?: string
  private slice?: PlanSliceFrame['slice']
  private readonly projection = new THREE.Matrix4()
  private readonly worldMatrix = new THREE.Matrix4()

  constructor(geometry: THREE.BufferGeometry) {
    this.hidden.visible = false
    const triangle = new THREE.Mesh(geometry, this.material)
    triangle.frustumCulled = false
    this.scene.add(triangle)
  }

  get bytes() {
    return this.isolated ? this.isolated.width * this.isolated.height * (this.isolated.texture.type === THREE.HalfFloatType ? 16 : 12) : 0
  }

  render(renderer: THREE.WebGLRenderer, camera: RenderCamera, scene: THREE.Scene, world: THREE.WebGLRenderTarget,
    plan: PlanSliceFrame, layers: PlanSliceFrame['fadedLayers'], revision?: string) {
    const { width, height, depthTexture } = world
    if (this.mask?.width === width && this.mask.height === height && revision !== undefined && revision === this.revision
      && plan.slice === this.slice && this.projection.equals(camera.projectionMatrix) && this.worldMatrix.equals(camera.matrixWorld)) {
      return { texture: this.mask.texture, calls: 0, triangles: 0 }
    }
    this.revision = undefined
    this.isolated ??= new THREE.WebGLRenderTarget(width, height, { type: world.texture.type, depthTexture: new THREE.DepthTexture(width, height) })
    this.mask ??= new THREE.WebGLRenderTarget(width, height, { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter })
    this.isolated.setSize(width, height)
    this.mask.setSize(width, height)
    const { autoClear } = renderer
    const target = renderer.getRenderTarget()
    const clear = renderer.getClearColor(new THREE.Color()).clone()
    const alpha = renderer.getClearAlpha()
    const shadows = renderer.shadowMap
    const { autoUpdate, needsUpdate } = shadows
    let calls = 0, triangles = 0
    const count = () => {
      calls += renderer.info.render.calls
      triangles += renderer.info.render.triangles
    }
    try {
      shadows.autoUpdate = shadows.needsUpdate = false
      renderer.setClearColor(0, 0)
      renderer.setRenderTarget(this.mask)
      renderer.clear(true, false, false)
      this.material.uniforms.worldDepth.value = depthTexture
      this.material.uniforms.layerDepth.value = this.isolated.depthTexture
      for (const layer of layers) {
        renderer.autoClear = true
        renderer.setRenderTarget(this.isolated)
        plan.drawLayer(scene, layer.floorId, () => drawOpaque(scene, this.hidden, () => renderer.render(scene, camera)))
        count()
        renderer.autoClear = false
        renderer.setRenderTarget(this.mask)
        this.material.uniforms.weight.value = layer.depthFade
        renderer.render(this.scene, this.camera)
        count()
      }
      this.revision = revision
      this.slice = revision === undefined ? undefined : plan.slice
      this.projection.copy(camera.projectionMatrix)
      this.worldMatrix.copy(camera.matrixWorld)
      return { texture: this.mask.texture, calls, triangles }
    } finally {
      renderer.autoClear = autoClear
      shadows.autoUpdate = autoUpdate
      shadows.needsUpdate = needsUpdate
      renderer.setClearColor(clear, alpha)
      renderer.setRenderTarget(target)
    }
  }

  release() {
    this.isolated?.dispose()
    this.mask?.dispose()
    this.isolated = this.mask = undefined
    this.revision = this.slice = undefined
    this.material.uniforms.worldDepth.value = this.material.uniforms.layerDepth.value = null
  }

  dispose() {
    this.release()
    this.material.dispose()
    this.hidden.dispose()
  }
}
