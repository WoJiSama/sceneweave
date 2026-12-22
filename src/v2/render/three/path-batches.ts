import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { mergedSurfaceDetail } from './surface-detail.js'
import type { ResourceTracker } from './resource-tracker.js'

// These are independent, fixed leaves built by addBox/addBeam or solidDeckGeometry.
// Path identity, selection, visibility and authored rail poses live on the parent.
const parts = new Set(['bridge-deck-plank', 'bridge-oak-stringer', 'bridge-rail-midrail', 'bridge-rail-post-cap',
  'bridge-arch-upright', 'bridge-railing-arch', 'path-rail-post', 'path-handrail', 'stair-tread',
  'bridge-abutment', 'bridge-pier', 'bridge-sill', 'bridge-end-ramp'])
const identity = new THREE.Matrix4()

type Part = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>

export function batchPathParts(root: THREE.Group, tracker: ResourceTracker) {
  for (const path of root.children) {
    if (!(path instanceof THREE.Group) || !path.userData.pathId) continue
    const batches = new Map<string, Part[]>()
    for (const node of path.children) {
      if (!(node instanceof THREE.Mesh) || !node.visible || Object.keys(node.userData).length) continue
      const material = node.material
      if (!(material instanceof THREE.MeshStandardMaterial) || material.transparent || material.opacity !== 1 ||
        !mergedSurfaceDetail(material) && material.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) continue
      // All courses and the cap use the pier's stone. Keep the whole subtree
      // untouched if any part has an independent state or attachment.
      const masonry = node.name === 'bridge-stone-abutment'
      if (masonry ? !node.children.every(child => child instanceof THREE.Mesh &&
        (child.name === 'bridge-stone-block' || child.name === 'bridge-stone-cap') &&
        !child.children.length && !Object.keys(child.userData).length && child.visible &&
        child.material === material && child.castShadow === node.castShadow && child.receiveShadow === node.receiveShadow &&
        child.layers.mask === node.layers.mask && child.frustumCulled === node.frustumCulled && child.renderOrder === node.renderOrder)
        : !parts.has(node.name) || node.children.length) continue
      const key = [node.name, material.id, node.castShadow, node.receiveShadow, node.layers.mask,
        node.frustumCulled, node.renderOrder].join('/')
      let batch = batches.get(key)
      if (!batch) batches.set(key, batch = [])
      batch.push(node)
      if (masonry) batch.push(...node.children as Part[])
    }
    for (const batch of batches.values()) {
      if (batch.length < 2) continue
      const first = batch[0], source = first.material
      const local = mergedSurfaceDetail(source)?.worldGrain === false
      const buffers = batch.map(mesh => {
        mesh.updateMatrix()
        // Treads are already in the path's frame. Avoid an extra transform
        // and normal renormalization for them.
        const transform = mesh.parent === path ? mesh.matrix : new THREE.Matrix4().multiplyMatrices(mesh.parent!.matrix, mesh.matrix)
        if (!local && transform.equals(identity)) return mesh.geometry
        const copy = new THREE.BufferGeometry().copy(mesh.geometry).applyMatrix4(transform)
        if (local) copy.setAttribute('swOriginalPosition', mesh.geometry.getAttribute('position'))
        return copy
      })
      const geometry = mergeGeometries(buffers)
      if (!geometry) continue
      if (local) {
        // Surface detail has chosen the grain axis on each original piece.
        // Keep its coordinates and program hooks without changing other uses.
        const material = tracker.trackMaterial(source.clone(), true)
        first.material = material
        material.defines = { ...source.defines, SW_BATCH_LOCAL_GRAIN: '' }
        material.onBeforeCompile = source.onBeforeCompile
        const key = source.customProgramCacheKey()
        material.customProgramCacheKey = () => key + '/path-grain'
      }
      for (const mesh of batch) tracker.disposeGeometry(mesh.geometry)
      for (let i = 1; i < batch.length; i++) batch[i].removeFromParent()
      first.geometry = tracker.trackGeometry(geometry)
      first.position.setScalar(0)
      first.quaternion.identity()
      first.scale.setScalar(1)
      first.updateMatrix()
    }
  }
}
