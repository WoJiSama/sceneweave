import * as THREE from 'three'
import { writeTransform } from './merged-prop-mesh.js'
import { setGeometryBounds } from './geometry-bounds.js'
import { mergedSurfaceDetail } from './surface-detail.js'
import { finishBuild } from './build-steps.js'
import type { ResourceTracker } from './resource-tracker.js'

// These are independent, fixed leaves built by addBox/addBeam or solidDeckGeometry.
// Path identity, selection, visibility and authored rail poses live on the parent.
const parts = new Set(['bridge-deck-plank', 'bridge-oak-stringer', 'bridge-rail-midrail', 'bridge-rail-post-cap',
  'bridge-arch-upright', 'bridge-railing-arch', 'path-rail-post', 'path-handrail', 'stair-tread',
  'bridge-abutment', 'bridge-pier', 'bridge-sill', 'bridge-end-ramp'])
const identity = new THREE.Matrix4()

type Part = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>

/** Every native box and tread uses tightly packed, indexed triangles. Fill the
 * final arrays directly. Leave unrelated geometry or custom attributes alone. */
function* pathGeometry(batch: Part[], path: THREE.Group, local: boolean) {
  let count = 0, corners = 0
  const colored = batch[0].geometry.hasAttribute('color')
  for (const { geometry } of batch) {
    const { position, normal, uv, color } = geometry.attributes
    if (!geometry.index || Object.keys(geometry.morphAttributes).length ||
      Object.keys(geometry.attributes).length !== (colored ? 4 : 3) ||
      !(position instanceof THREE.BufferAttribute) || !(normal instanceof THREE.BufferAttribute) || !(uv instanceof THREE.BufferAttribute) ||
      position.itemSize !== 3 || normal.itemSize !== 3 || uv.itemSize !== 2 || normal.count !== position.count || uv.count !== position.count ||
      !(position.array instanceof Float32Array) || !(normal.array instanceof Float32Array) || !(uv.array instanceof Float32Array) ||
      position.normalized || normal.normalized || uv.normalized ||
      colored && (!(color instanceof THREE.BufferAttribute) || !(color.array instanceof Uint8Array) ||
        !color.normalized || color.itemSize !== 3 || color.count !== position.count)) return
    count += position.count
    corners += geometry.index.count
  }
  const result = new THREE.BufferGeometry()
  const index = count > 65535 ? new Uint32Array(corners) : new Uint16Array(corners)
  const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3), uvs = new Float32Array(count * 2)
  const colors = colored ? new Uint8Array(count * 3) : undefined
  const grain = local ? new Float32Array(count * 3) : undefined
  result.setIndex(new THREE.BufferAttribute(index, 1))
  result.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  result.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  result.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  if (colors) result.setAttribute('color', new THREE.BufferAttribute(colors, 3, true))
  if (grain) result.setAttribute('swOriginalPosition', new THREE.BufferAttribute(grain, 3))
  const parent = new THREE.Matrix4(), scratch = new THREE.Matrix3()
  let offset = 0, cursor = 0, processed = 0
  for (const mesh of batch) {
    if (++processed % 32 === 0) yield
    mesh.updateMatrix()
    // A stone course is nested one level below the transformed abutment.
    const transform = mesh.parent === path ? mesh.matrix : parent.multiplyMatrices(mesh.parent!.matrix, mesh.matrix)
    const { position, normal, uv, color } = mesh.geometry.attributes
    // Treads in the path's own frame must keep the original normal rounding.
    if (!local && transform.equals(identity)) {
      positions.set(position.array, offset * 3)
      normals.set(normal.array, offset * 3)
    } else writeTransform(result, offset, mesh.geometry, transform, scratch)
    uvs.set(uv.array, offset * 2)
    colors?.set(color.array, offset * 3)
    grain?.set(position.array, offset * 3)
    const ids = mesh.geometry.index!
    for (let i = 0; i < ids.count; i++) index[cursor++] = ids.getX(i) + offset
    offset += position.count
  }
  setGeometryBounds(result, positions)
  return result
}

export function batchPathParts(root: THREE.Group, tracker: ResourceTracker) {
  finishBuild(batchPathPartSteps(root, tracker))
}

export function* batchPathPartSteps(root: THREE.Group, tracker: ResourceTracker) {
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
      yield
      const first = batch[0], source = first.material
      const local = mergedSurfaceDetail(source)?.worldGrain === false
      const geometry = yield* pathGeometry(batch, path, local)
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
