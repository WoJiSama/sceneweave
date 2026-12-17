import * as THREE from 'three'
import { grassPhase, treeBend } from '@sceneweave/terrain'
import type { PropNode3D } from './prop-adapter.js'
import type { StaticPropBatches } from './static-prop-batches.js'

/** Apply a small wind-driven tilt about each trunk base during the draw only.
 * Picking, placement, persisted transforms and GLB export keep the authored pose. */
export class TreeWind {
  gust?: number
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

  add(node: PropNode3D, heightMm: number) { this.trees.push({ node, heightMm }) }

  remove(node: PropNode3D) {
    this.poses.delete(node)
    const index = this.trees.findIndex(tree => tree.node === node)
    if (index >= 0) this.trees.splice(index, 1)
  }

  private readonly collect = (part: THREE.Object3D) => {
    if (!part.matrixWorldAutoUpdate) return
    if (part.userData.groundDecal) {
      // A contact shadow must not tilt through the floor.
      part.updateWorldMatrix(true, false)
      part.matrixWorldAutoUpdate = false
      this.grounded.push(part)
    } else if (part.userData.windCrown === true && part.matrixAutoUpdate && part.parent) {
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
      const phase = grassPhase(Math.round(point.x * 1000), Math.round(point.z * 1000), wind)
      const branch = treeBend(phase, seconds, height * 0.4, this.gust)
      const distance = (branch - trunk) * height / 1000 * amount * 0.22
      this.offset.set(wind.x * distance, 0, wind.y * distance).applyMatrix3(this.inverse)
      part.position.add(this.offset)
    }
  }

  render(batches: StaticPropBatches, camera: THREE.Camera, wind: THREE.Vector2, amount: number, seconds: number, draw: () => void) {
    const speed = wind.length()
    if ((!amount || !speed || !this.trees.length) && !this.poses.size) return draw()
    this.axis.set(wind.y, 0, -wind.x).normalize()
    try {
      for (const { node, heightMm } of this.trees) {
        const d2 = node.position.distanceToSquared(camera.position)
        if (!amount || !speed || d2 >= 32 * 32 || !node.visible || !node.matrixAutoUpdate) {
          if (this.poses.delete(node)) batches.allowMerge(node)
          continue
        }
        const exposure = 1 - (this.local?.shelter(node.position.x * 1000, node.position.z * 1000) ?? 0)
        if (exposure <= 0) {
          if (this.poses.delete(node)) batches.allowMerge(node)
          continue
        }
        const influence = exposure * (1 - THREE.MathUtils.smoothstep(d2, 14 * 14, 32 * 32))
        const phase = grassPhase(Math.round(node.position.x * 1000), Math.round(node.position.z * 1000), wind)
        const height = heightMm * node.scale.y
        const bend = treeBend(phase, seconds, height, this.gust)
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
