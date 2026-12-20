import { Mesh, Raycaster, Vector3, type Camera, type Intersection, type Object3D } from 'three'
import type { PointMm } from '@sceneweave/core'

interface Anchor {
  grabPositionMm: PointMm
  elevationMm: number
}

/** A handle is only offered for a visible piece. Ignore the piece's own shell
 * and stop at its anchor, so a wall behind a flower box cannot hide it. */
export function visibleBuildingAnchors(root: Object3D, camera: Camera, roomId: string) {
  const anchors = new Map<string, Anchor>()
  const candidates: { node: Object3D, anchor: Anchor, id: string }[] = []
  const obstacles: Mesh[] = []
  root.traverseVisible(node => {
    const pick = node.userData.pickTarget
    if (pick?.kind === 'buildingAttachment' && pick.roomId === roomId && pick.grabPositionMm &&
        Number.isFinite(pick.elevationMm)) candidates.push({ node, anchor: pick, id: pick.id })
    if (!(node instanceof Mesh) || !camera.layers.test(node.layers) ||
        node.userData.lightProxy || node.userData.archwayHitbox) return
    const materials = Array.isArray(node.material) ? node.material : [node.material]
    if (materials.some(m => m.visible && m.colorWrite && m.depthWrite && (!m.transparent || m.opacity >= .8))) obstacles.push(node)
  })
  if (!candidates.length) return anchors
  root.updateWorldMatrix(true, true)
  camera.updateMatrixWorld()
  const origin = camera.getWorldPosition(new Vector3())
  const ray = new Raycaster()
  const hits: Intersection[] = []
  for (const { node, anchor, id } of candidates) {
    const { grabPositionMm: p, elevationMm } = anchor
    const target = new Vector3(p.x, elevationMm, p.y).multiplyScalar(.001)
    const ndc = target.clone().project(camera)
    if (Math.max(Math.abs(ndc.x), Math.abs(ndc.y), Math.abs(ndc.z)) > 1) continue
    ray.far = origin.distanceTo(target) - .015
    ray.set(origin, target.sub(origin).normalize())
    let blocked = false
    for (const mesh of obstacles) {
      hits.length = 0
      mesh.raycast(ray, hits)
      if (!hits.length) continue
      let part: Object3D | null = mesh
      while (part && part !== node && part.userData.pickTarget !== anchor) part = part.parent
      if (!part) { blocked = true; break }
    }
    if (!blocked) anchors.set(id, anchor)
  }
  return anchors
}
