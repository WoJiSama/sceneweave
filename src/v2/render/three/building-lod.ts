import type { RenderCamera } from './render-camera.js'
import * as THREE from 'three'
import type { EffectFrame } from './effect-frame.js'

export type RegisterBuildingDetail = (mesh: THREE.Mesh, medium: THREE.BufferGeometry | undefined, fine: boolean) => void

/** Visual only. The native wall, glazing, planters and authored attachment roots remain present. */
export class BuildingPartLod {
  private readonly roots = new Map<THREE.Object3D, {
    bounds: THREE.Box3
    parts: Array<{ mesh: THREE.Mesh; near: THREE.BufferGeometry; medium?: THREE.BufferGeometry; fine: boolean }>
  }>()
  private readonly position = new THREE.Vector3()
  private readonly camera = new THREE.Vector3()
  private readonly forward = new THREE.Vector3()
  private readonly tiers = new WeakMap<THREE.Object3D, number>()
  revision = 0

  readonly add: RegisterBuildingDetail = (mesh, medium, fine) => {
    const root = mesh.parent
    if (!root || (!medium && !fine)) return
    let entry = this.roots.get(root)
    if (!entry) this.roots.set(root, entry = { bounds: new THREE.Box3(), parts: [] })
    if (mesh instanceof THREE.InstancedMesh) {
      mesh.computeBoundingBox()
      if (mesh.boundingBox) entry.bounds.union(mesh.boundingBox)
    } else {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
      if (mesh.geometry.boundingBox) entry.bounds.union(mesh.geometry.boundingBox)
    }
    entry.parts.push({ mesh, near: mesh.geometry, medium, fine })
    mesh.userData.buildingPartLod = true
  }

  get active() { return this.roots.size > 0 }

  update(camera: RenderCamera, frame: EffectFrame) {
    camera.updateWorldMatrix(true, false)
    this.camera.setFromMatrixPosition(camera.matrixWorld)
    this.forward.set(0, 0, -1).transformDirection(camera.matrixWorld)
    const pixelsPerMetre = frame.heightPx * camera.projectionMatrix.elements[5] * .5
    const detail = frame.features?.detail.roofTiles
    for (const [root, { parts, bounds }] of this.roots) {
      root.localToWorld(bounds.getCenter(this.position))
      const depth = this.position.sub(this.camera).dot(this.forward)
      const projected = depth > 0 ? pixelsPerMetre * .22 / (camera instanceof THREE.OrthographicCamera ? 1 : Math.max(camera.near, depth)) : 0
      const before = this.tiers.get(root)
      const near = frame.quality === 'high' ? 12.5 : 16
      const tier = frame.purpose !== 'viewport' ? 2 : frame.fast || detail === 'off' ? 0
        : detail !== 'reduced' && projected > near - (before === 2 ? 2 : 0) ? 2
        : projected > (before === 1 ? 5 : 6.5) ? 1 : 0
      if (tier === before) continue
      this.tiers.set(root, tier)
      this.revision++
      for (const { mesh, near, medium, fine } of parts) {
        mesh.geometry = tier === 2 ? near : medium ?? near
        mesh.visible = tier > 0 || !fine
        mesh.castShadow = !fine || tier === 2
      }
    }
  }
}
