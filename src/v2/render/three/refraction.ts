import * as THREE from 'three'
import type { TerrainScene } from './terrain.js'

/** A single linear colour + depth capture for the active audience and floor. */
export class RefractionPass {
  private target?: THREE.WebGLRenderTarget
  private readonly hidden: THREE.Object3D[] = []
  private readonly frustum = new THREE.Frustum()
  private readonly projection = new THREE.Matrix4()
  private readonly worldBounds = new THREE.Box3()
  private readonly eye = new THREE.Vector3()
  calls = 0
  triangles = 0

  release(): void {
    this.target?.dispose()
    this.target = undefined
    this.calls = this.triangles = 0
  }

  private hide(node: THREE.Object3D | undefined): void {
    if (node?.visible) {
      this.hidden.push(node)
      node.visible = false
    }
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, terrain: TerrainScene,
    enabled: boolean, helpers: readonly (THREE.Object3D | undefined)[]): void {
    this.calls = this.triangles = 0
    if (!enabled || !terrain.hasFluidRefraction || !renderer.extensions?.has('EXT_color_buffer_float')) {
      terrain.setFluidRefraction()
      this.release()
      renderer.render(scene, camera)
      return
    }

    // The same camera renders the background and the liquid. Render once per view, regardless of river count.
    camera.updateMatrixWorld()
    if (scene.matrixWorldAutoUpdate) terrain.group.updateWorldMatrix(true, true)
    this.frustum.setFromProjectionMatrix(this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const canvas = renderer.domElement
    this.eye.setFromMatrixPosition(camera.matrixWorld)
    const focalPixels = 0.5 * canvas.height * camera.projectionMatrix.elements[5]
    let pixelsPerMetre = 0
    for (const mesh of terrain.fluidSurfaces) {
      if (!mesh.visible || mesh.userData.refractive === false) continue
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
      this.worldBounds.copy(mesh.geometry.boundingBox!).applyMatrix4(mesh.matrixWorld)
      if (!this.frustum.intersectsBox(this.worldBounds)) continue
      const distance = Math.max(camera.near, this.worldBounds.distanceToPoint(this.eye))
      pixelsPerMetre = Math.max(pixelsPerMetre, focalPixels / distance)
    }
    // The fine ripples displace the bed by about 14 mm. Skip the capture below a pixel of detail.
    const weight = THREE.MathUtils.smoothstep(pixelsPerMetre, 72, 116)
    if (!weight) {
      terrain.setFluidRefraction()
      // Below the refraction threshold, progressively drop small submerged gravel and
      // sub-pixel blades. Restore the full batches for export and other views.
      terrain.setFluidDetail(THREE.MathUtils.smoothstep(pixelsPerMetre, 48, 72))
      try { renderer.render(scene, camera) } finally { terrain.setFluidDetail(1) }
      return
    }
    const scale = Math.min(1, 1600 / Math.max(canvas.width, canvas.height))
    const width = Math.max(1, Math.round(canvas.width * scale)), height = Math.max(1, Math.round(canvas.height * scale))
    if (!this.target) {
      this.target = new THREE.WebGLRenderTarget(width, height, {
        type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(width, height),
      })
    } else this.target.setSize(width, height)

    const original = renderer.getRenderTarget()
    const shadows = renderer.shadowMap
    const autoUpdate = shadows.autoUpdate
    try {
      try {
        for (const surface of terrain.fluidSurfaces) this.hide(surface)
        for (const helper of helpers) this.hide(helper)
        renderer.setRenderTarget(this.target)
        renderer.render(scene, camera)
        this.calls = renderer.info.render.calls
        this.triangles = renderer.info.render.triangles
      } finally {
        for (const node of this.hidden) node.visible = true
        this.hidden.length = 0
        renderer.setRenderTarget(original)
      }
      // Lighting, casters and camera are identical in this pass.
      shadows.autoUpdate = false
      terrain.setFluidRefraction(this.target, weight)
      renderer.render(scene, camera)
    } finally {
      shadows.autoUpdate = autoUpdate
      terrain.setFluidRefraction()
    }
  }
}
