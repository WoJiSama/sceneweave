import * as THREE from 'three'
import type { SpatialQueryV2, WorldPointMm } from '@sceneweave/core'
import type { PropNode3D } from './prop-adapter.js'
import type { StaticPropBatches } from './static-prop-batches.js'
import { isWindCrown, sampleSceneGust } from './wind-field.js'

/** Apply a small wind-driven tilt about each trunk base during the draw only.
 * Picking, placement, persisted transforms and GLB export keep the authored pose. */
export class TreeWind {
  gust?: number
  spatial?: SpatialQueryV2
  private lastQuery?: SpatialQueryV2
  private exposure = new WeakMap<PropNode3D, WorldPointMm & { wind: number }>()
  local?: import('@sceneweave/terrain').LocalEnvironment
  private readonly trees: { node: PropNode3D; heightMm: number }[] = []
  private readonly poses = new Map<PropNode3D, THREE.Quaternion>()
  private readonly grounded: THREE.Object3D[] = []
  private readonly crowns: THREE.Object3D[] = []
  private readonly rest = new WeakMap<THREE.Object3D, THREE.Vector3>()
  private readonly offset = new THREE.Vector3()
  private readonly inverse = new THREE.Matrix3()
  private readonly rotation = new THREE.Quaternion()
  private readonly axis = new THREE.Vector3()
  get active() { return this.poses.size > 0 }

  add(node: PropNode3D, heightMm: number) { this.trees.push({ node, heightMm }) }

  /** Proximity and cutting a canopy can take a tree out of an instance
   * batch. Collect source variants before compact rendering hides them. */
  collectSources(target: THREE.Mesh[]) {
    const visit = (node: THREE.Object3D) => {
      if (node instanceof THREE.Mesh && node.visible) target.push(node)
    }
    for (const { node } of this.trees) node.traverseVisible(visit)
  }

  remove(node: PropNode3D) {
    this.poses.delete(node)
    this.exposure.delete(node)
    const index = this.trees.findIndex(tree => tree.node === node)
    if (index >= 0) this.trees.splice(index, 1)
  }

  private windAt(node: PropNode3D, x: number, y: number, elevationMm: number) {
    if (!this.spatial) return 1
    const cached = this.exposure.get(node)
    if (cached && cached.x === x && cached.y === y && cached.elevationMm === elevationMm) return cached.wind
    const point = { x, y, elevationMm }
    const { wind } = this.spatial.exposureAt(point)
    this.exposure.set(node, { ...point, wind })
    return wind
  }

  private readonly collect = (part: THREE.Object3D) => {
    if (!part.matrixWorldAutoUpdate) return
    if (part.userData.groundDecal) {
      // A contact shadow must not tilt through the floor.
      part.updateWorldMatrix(true, false)
      part.matrixWorldAutoUpdate = false
      this.grounded.push(part)
    } else if (isWindCrown(part) && part.matrixAutoUpdate && part.parent) {
      const original = this.rest.get(part)
      if (original) original.copy(part.position)
      else this.rest.set(part, part.position.clone())
      this.crowns.push(part)
    }
  }

  // Separate leaf clusters catch the gust at their own locations. Add only
  // their difference from the trunk, converted through the fitted model scale.
  private flex(start: number, wind: THREE.Vector2, seconds: number, height: number, trunk: number, amount: number) {
    let parent: THREE.Object3D | undefined
    for (let i = start; i < this.crowns.length; i++) {
      const part = this.crowns[i]
      if (parent !== part.parent) {
        parent = part.parent!
        parent.updateWorldMatrix(true, false)
        this.inverse.setFromMatrix4(parent.matrixWorld).invert()
      }
      const point = this.offset.copy(part.position).applyMatrix4(parent.matrixWorld)
      const branch = sampleSceneGust(point.x, point.z, wind, seconds, height * 0.4, this.gust)
      const distance = (branch - trunk) * height / 1000 * amount * 0.22
      this.offset.set(wind.x * distance, 0, wind.y * distance).applyMatrix3(this.inverse)
      part.position.add(this.offset)
    }
  }

  render(batches: StaticPropBatches, camera: THREE.Camera, wind: THREE.Vector2, amount: number, seconds: number, draw: () => void) {
    const speed = wind.length()
    if ((!amount || !speed || !this.trees.length) && !this.poses.size) return draw()
    if (this.lastQuery !== this.spatial) {
      this.lastQuery = this.spatial
      this.exposure = new WeakMap()
    }
    this.axis.set(wind.y, 0, -wind.x).normalize()
    try {
      for (const { node, heightMm } of this.trees) {
        const d2 = node.position.distanceToSquared(camera.position)
        if (!amount || !speed || d2 >= 32 * 32 || !node.visible || !node.matrixAutoUpdate) {
          if (this.poses.delete(node)) batches.allowMerge(node)
          continue
        }
        const height = heightMm * node.scale.y
        const x = node.position.x * 1000, y = node.position.z * 1000
        const outdoor = this.windAt(node, x, y, node.position.y * 1000 + height * .76)
        const exposure = outdoor * (1 - (this.local?.shelter(x, y) ?? 0))
        if (exposure <= 0) {
          if (this.poses.delete(node)) batches.allowMerge(node)
          continue
        }
        const influence = exposure * (1 - THREE.MathUtils.smoothstep(d2, 14 * 14, 32 * 32))
        const bend = sampleSceneGust(node.position.x, node.position.z, wind, seconds, height, this.gust)
        const pose = this.poses.get(node)
        if (pose) pose.copy(node.quaternion)
        else this.poses.set(node, node.quaternion.clone())
        const start = this.crowns.length
        node.traverse(this.collect)
        this.flex(start, wind, seconds, height, bend, amount / 100 * influence)
        this.rotation.setFromAxisAngle(this.axis, bend * speed * (amount / 100) * influence)
        node.quaternion.premultiply(this.rotation)
        batches.move(node)
      }
      draw()
    } finally {
      for (const part of this.grounded) part.matrixWorldAutoUpdate = true
      this.grounded.length = 0
      for (const part of this.crowns) part.position.copy(this.rest.get(part)!)
      this.crowns.length = 0
      for (const [node, pose] of this.poses) {
        node.quaternion.copy(pose)
        node.updateWorldMatrix(false, true)
        batches.move(node)
      }
    }
  }
}
