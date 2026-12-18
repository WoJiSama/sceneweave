import type * as THREE from 'three'
import type { PropNode3D } from './prop-adapter.js'

interface Rise {
  baseMm?: number
  heightScale: number
}
export type PlacementMotion3D = (now: number) => ReadonlyMap<string, Rise> | undefined

/** Apply the rise only to the live draw. The scene used for placement, ray
 * tests and export always retains the final pose, even after a failed draw. */
export function drawPlacementMotion(frame: ReadonlyMap<string, Rise>, architecture: THREE.Group,
  props: ReadonlyMap<string, PropNode3D>, batches: { move(node: PropNode3D): void }, draw: () => void) {
  const poses: { node: THREE.Object3D; y: number; scale: number; prop?: PropNode3D }[] = []
  function rise(node: THREE.Object3D, part: Rise, prop?: PropNode3D) {
    if (part.heightScale === 1) return
    const y = node.position.y
    const base = part.baseMm === undefined ? y : part.baseMm / 1000
    poses.push({ node, y, scale: node.scale.y, prop })
    node.position.y = base + (y - base) * part.heightScale
    node.scale.y *= part.heightScale
    if (prop) batches.move(prop)
  }
  try {
    for (const node of architecture.children) {
      const { wallId, buildingId, roomId } = node.userData
      const part = frame.get(wallId ?? buildingId ?? roomId)
      if (part) rise(node, part)
    }
    for (const [id, part] of frame) {
      const prop = props.get(id)
      if (prop) rise(prop, part, prop)
    }
    draw()
  } finally {
    for (const { node, y, scale, prop } of poses) {
      node.position.y = y
      node.scale.y = scale
      node.updateWorldMatrix(false, true)
      if (prop) batches.move(prop)
    }
  }
}
