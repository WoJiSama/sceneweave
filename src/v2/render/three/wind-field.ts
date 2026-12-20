import { grassPhase, treeBend } from '@sceneweave/terrain'
import { Mesh, type Object3D, type Vector2 } from 'three'

/** Imported meshes may carry a descriptive mesh or material name instead of a procedural tag. */
export function isWindCrown(node: Object3D): boolean {
  if (node.userData.windCrown === true) return true
  if (!(node instanceof Mesh) || node.userData.groundDecal) return false
  const foliage = /canopy|foliage|needles?|leaves|leaf|crown/i
  return foliage.test(node.name) || (Array.isArray(node.material) ? node.material : [node.material]).some(
    material => foliage.test(material.name))
}

/** A travelling gust sampled in world space by vegetation and roof flags. */
export function sampleSceneGust(xM: number, zM: number, wind: Vector2, seconds: number, heightMm: number, gust?: number): number {
  const phase = grassPhase(Math.round(xM * 1000), Math.round(zM * 1000), wind)
  return treeBend(phase, seconds, heightMm, gust)
}
