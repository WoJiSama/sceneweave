import type { RenderCamera } from './render-camera.js'
import * as THREE from 'three'
import { requiresResolvedAlpha } from './indirect-capture.js'

export interface StaticFramePlan {
  readonly key: string
  readonly scene: THREE.Scene
  /** A docked panel can change width without starting a camera gesture. */
  readonly rebakeOnWidthChange?: boolean
  /** Only these owned top-level branches can become part of the background.
   * Extension groups, editor helpers and new top-level children stay live. */
  readonly fixed: readonly (THREE.Object3D | undefined)[]
  readonly moving: readonly (THREE.Object3D | undefined)[]
  readonly drawMoving: (background: THREE.WebGLRenderTarget) => void
}

interface Partition {
  moving: THREE.Object3D[]
  fixed: THREE.Object3D[]
  versions: Map<THREE.Texture, number>
}

function partitionFrame(plan: StaticFramePlan): Partition {
  const moving: THREE.Object3D[] = []
  const fixed: THREE.Object3D[] = []
  const versions = new Map<THREE.Texture, number>()
  const dynamic = new Set(plan.moving)
  const fixedRoots = new Set(plan.fixed)
  function walk(node: THREE.Object3D): boolean {
    if (node instanceof THREE.Light) return true
    const data = node.userData
    if (dynamic.has(node) || data.sceneweaveDynamic || data.windPennant || data.animators?.length ||
      node instanceof THREE.Points || node instanceof THREE.SkinnedMesh || node instanceof THREE.Sprite || node instanceof THREE.Line ||
      node.parent === plan.scene && !fixedRoots.has(node)) {
      moving.push(node)
      return true
    }
    if (!node.visible) return false
    if (node instanceof THREE.Mesh) {
      const materials = Array.isArray(node.material) ? node.material : [node.material]
      // Draw blended surfaces only after the opaque budget has been resolved.
      if (materials.some(m => requiresResolvedAlpha(m) || m.userData.pulsing)) {
        moving.push(node)
        return true
      }
      for (const material of materials) {
        for (const texture of [material.map, material.emissiveMap, material.normalMap, material.roughnessMap]) {
          if (texture && !versions.has(texture)) versions.set(texture, texture.version)
        }
      }
    }
    const start = fixed.length
    let live = false
    for (const child of node.children) live = walk(child) || live
    // Hide whole branches, not the thousands of individual batched members.
    if (!live) {
      fixed.length = start
      fixed.push(node)
    }
    return live
  }
  for (const node of plan.scene.children) walk(node)
  return { moving, fixed, versions }
}

function without(nodes: THREE.Object3D[], draw: () => void) {
  const hidden: THREE.Object3D[] = []
  try {
    for (const node of nodes) if (node.visible) {
      node.visible = false
      hidden.push(node)
    }
    draw()
  } finally {
    for (const node of hidden) node.visible = true
  }
}

export type StaticStep = 'live' | 'bake' | 'reuse'
const steadyFrames = 6

/** A linear, depth-bearing backing image. Atmosphere, colour grading, exposure
 * and output conversion remain live and are applied once, after moving objects. */
export class StaticFrameCache {
  private key = ''
  private steady = 0
  private tree?: Partition
  private background?: THREE.WebGLRenderTarget
  private readonly copy = new THREE.Scene()
  private readonly camera = new THREE.Camera()
  private readonly uniforms = {
    fixedColor: { value: null as THREE.Texture | null },
    fixedDepth: { value: null as THREE.DepthTexture | null },
  }
  private readonly material = new THREE.ShaderMaterial({
    name: 'restore-static-depth', uniforms: this.uniforms, glslVersion: THREE.GLSL3,
    toneMapped: false, depthFunc: THREE.AlwaysDepth, depthWrite: true, blending: THREE.NoBlending,
    vertexShader: `
      out vec2 sampleUV;
      void main() {
        sampleUV = position.xy * 0.5 + 0.5;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D fixedColor;
      uniform sampler2D fixedDepth;
      in vec2 sampleUV;
      out vec4 pixel;
      void main() {
        pixel = texture(fixedColor, sampleUV);
        gl_FragDepth = texture(fixedDepth, sampleUV).r;
      }
    `,
  })
  captures = 0
  reuses = 0

  get ready() { return !!this.tree && !!this.background }

  constructor(geometry: THREE.BufferGeometry) {
    const quad = new THREE.Mesh(geometry, this.material)
    quad.frustumCulled = false
    this.copy.add(quad)
  }

  step(plan: StaticFramePlan | undefined, width: number, height: number, lightingKey = ''): StaticStep {
    const key = plan && plan.key + '/' + lightingKey + '/' + width + 'x' + height
    if (!plan || !key || this.key !== key) {
      // Rebuild the stationary image at its new width before compositing.
      const resized = plan?.rebakeOnWidthChange && this.ready &&
        this.background?.height === height && this.background.width !== width
      this.invalidate()
      this.key = key ?? ''
      if (resized) {
        this.steady = steadyFrames
        return 'bake'
      }
      return 'live'
    }
    if (++this.steady < steadyFrames) return 'live'
    if (this.tree) {
      for (const [texture, version] of this.tree.versions) {
        if (texture.version !== version) {
          this.invalidate()
          return 'live'
        }
      }
      return 'reuse'
    }
    return 'bake'
  }

  drawStatic(plan: StaticFramePlan, renderer: THREE.WebGLRenderer, camera: RenderCamera) {
    this.tree = partitionFrame(plan)
    try {
      without(this.tree.moving, () => renderer.render(plan.scene, camera))
    } catch (error) {
      this.invalidate()
      throw error
    }
  }

  bake(renderer: THREE.WebGLRenderer, width: number, height: number, paint: () => void) {
    this.filter(renderer, width, height, paint)
    this.captures++
  }

  /** A live legacy frame can borrow the same color/depth pair for the
   * transparent draw. It is never reusable until a real static bake. */
  filter(renderer: THREE.WebGLRenderer, width: number, height: number, paint: () => void) {
    this.background ??= new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(width, height),
    })
    const target = this.background
    target.setSize(width, height)
    const previous = renderer.getRenderTarget()
    try {
      renderer.setRenderTarget(target)
      paint()
      this.uniforms.fixedColor.value = target.texture
      this.uniforms.fixedDepth.value = target.depthTexture
      return target
    } catch (error) {
      this.invalidate()
      throw error
    } finally { renderer.setRenderTarget(previous) }
  }

  composite(plan: StaticFramePlan, renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, reuse: boolean) {
    const { scene } = plan
    const original = renderer.getRenderTarget()
    const { autoClear } = renderer
    const { autoUpdate } = renderer.shadowMap
    const background = scene.background
    try {
      renderer.setRenderTarget(target)
      renderer.render(this.copy, this.camera)
      renderer.autoClear = false
      renderer.shadowMap.autoUpdate = false
      scene.background = null
      without(this.tree!.fixed, () => plan.drawMoving(this.background!))
      if (reuse) this.reuses++
    } catch (error) {
      this.invalidate()
      throw error
    } finally {
      scene.background = background
      renderer.autoClear = autoClear
      renderer.shadowMap.autoUpdate = autoUpdate
      renderer.setRenderTarget(original)
    }
  }

  get bytes() { return this.background ? this.background.width * this.background.height * 12 : 0 }

  invalidate(release = false) {
    this.tree = undefined
    this.steady = 0
    this.key = ''
    if (release) {
      this.background?.dispose()
      this.uniforms.fixedColor.value = this.uniforms.fixedDepth.value = null
      this.background = undefined
    }
  }

  dispose() {
    this.invalidate(true)
    this.material.dispose()
  }
}
