import type { RenderCamera } from './render-camera.js'
import * as THREE from 'three'
import type { TerrainScene } from './terrain.js'

/** Both water passes capture into their own targets and then resume the active viewport. */
export function captureScene(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget,
  exclude: Iterable<THREE.Object3D | undefined>, draw: () => void, updateShadows: boolean) {
  const original = renderer.getRenderTarget()
  const cube = renderer.getActiveCubeFace?.() ?? 0, mip = renderer.getActiveMipmapLevel?.() ?? 0
  const viewport = renderer.getViewport?.(new THREE.Vector4())
  const currentViewport = renderer.getCurrentViewport?.(new THREE.Vector4())
  const scissor = renderer.getScissor?.(new THREE.Vector4())
  const scissorTest = renderer.getScissorTest?.()
  const { sortObjects, autoClear, autoClearColor, autoClearDepth, autoClearStencil,
    clippingPlanes, localClippingEnabled, shadowMap, xr } = renderer
  const xrEnabled = xr?.enabled
  const { autoUpdate, needsUpdate } = shadowMap
  const hidden: THREE.Object3D[] = []
  let completed = false
  try {
    for (const node of exclude) if (node?.visible) {
      node.visible = false
      hidden.push(node)
    }
    if (xr) xr.enabled = false
    if (!updateShadows) shadowMap.autoUpdate = shadowMap.needsUpdate = false
    renderer.autoClear = renderer.autoClearColor = renderer.autoClearDepth = renderer.autoClearStencil = true
    renderer.setRenderTarget(target)
    draw()
    completed = true
  } finally {
    for (const node of hidden) node.visible = true
    if (xr) xr.enabled = xrEnabled
    shadowMap.autoUpdate = autoUpdate
    if (!updateShadows || !completed) shadowMap.needsUpdate = needsUpdate
    renderer.sortObjects = sortObjects
    renderer.autoClear = autoClear
    renderer.autoClearColor = autoClearColor
    renderer.autoClearDepth = autoClearDepth
    renderer.autoClearStencil = autoClearStencil
    renderer.clippingPlanes = clippingPlanes
    renderer.localClippingEnabled = localClippingEnabled
    if (viewport) renderer.setViewport(viewport)
    if (scissor) renderer.setScissor(scissor)
    if (scissorTest !== undefined) renderer.setScissorTest(scissorTest)
    // Three stores the active target's viewport separately from the canvas viewport.
    if (original && currentViewport) {
      const stored = original.viewport.clone()
      original.viewport.copy(currentViewport)
      try { renderer.setRenderTarget(original, cube, mip) } finally { original.viewport.copy(stored) }
    } else renderer.setRenderTarget(original, cube, mip)
  }
}

/** A single linear colour + depth capture for all visible floors in the active audience. */
export class RefractionPass {
  private target?: THREE.WebGLRenderTarget
  private readonly frustum = new THREE.Frustum()
  private readonly projection = new THREE.Matrix4()
  private readonly worldBounds = new THREE.Box3()
  private readonly eye = new THREE.Vector3()
  calls = 0
  triangles = 0

  get targetBytes() { return this.target ? this.target.width * this.target.height * 12 : 0 }

  release(): void {
    this.target?.dispose()
    this.target = undefined
    this.calls = this.triangles = 0
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: RenderCamera, terrain: TerrainScene | readonly TerrainScene[],
    enabled: boolean, helpers: readonly (THREE.Object3D | undefined)[]): void {
    this.calls = this.triangles = 0
    const layers = 'group' in terrain ? [terrain] : terrain
    const refractive = layers.filter(layer => layer.hasFluidRefraction)
    if (!enabled || !refractive.length || !renderer.extensions?.has('EXT_color_buffer_float')) {
      for (const layer of layers) layer.setFluidRefraction()
      this.release()
      renderer.render(scene, camera)
      return
    }

    // The same camera renders the background and the liquid. Render once per view, regardless of river count.
    camera.updateMatrixWorld()
    if (scene.matrixWorldAutoUpdate) for (const layer of refractive) layer.group.updateWorldMatrix(true, true)
    this.frustum.setFromProjectionMatrix(this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const canvas = renderer.domElement
    this.eye.setFromMatrixPosition(camera.matrixWorld)
    const focalPixels = 0.5 * canvas.height * camera.projectionMatrix.elements[5]
    let pixelsPerMetre = 0
    for (const layer of refractive) for (const mesh of layer.fluidSurfaces) {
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
      this.release()
      for (const layer of refractive) layer.setFluidRefraction()
      // Below the refraction threshold, progressively drop small submerged gravel and
      // sub-pixel blades. Restore the full batches for export and other views.
      const detail = THREE.MathUtils.smoothstep(pixelsPerMetre, 48, 72)
      for (const layer of refractive) layer.setFluidDetail(detail)
      try { renderer.render(scene, camera) } finally {
        for (const layer of refractive) layer.setFluidDetail(1)
      }
      return
    }
    const scale = Math.min(1, 1600 / Math.max(canvas.width, canvas.height))
    const width = Math.max(1, Math.round(canvas.width * scale)), height = Math.max(1, Math.round(canvas.height * scale))
    if (!this.target) {
      this.target = new THREE.WebGLRenderTarget(width, height, {
        type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(width, height),
      })
    } else this.target.setSize(width, height)

    const shadows = renderer.shadowMap
    const autoUpdate = shadows.autoUpdate
    try {
      captureScene(renderer, this.target, [...layers.flatMap(layer => layer.fluidSurfaces), ...helpers], () => {
        renderer.render(scene, camera)
        this.calls = renderer.info.render.calls
        this.triangles = renderer.info.render.triangles
      }, true)
      // Lighting, casters and camera are identical in this pass.
      shadows.autoUpdate = false
      for (const layer of refractive) layer.setFluidRefraction(this.target, weight)
      renderer.render(scene, camera)
    } finally {
      shadows.autoUpdate = autoUpdate
      for (const layer of refractive) layer.setFluidRefraction()
    }
  }
}
