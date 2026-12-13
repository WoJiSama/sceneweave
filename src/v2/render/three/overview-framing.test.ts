import * as THREE from 'three'
import { expect, it } from 'vitest'
import { frameStreetOverview } from './overview-framing.js'

it('centres raised streets and keeps every corner inside the frame in portrait and landscape', () => {
  for (const aspect of [0.56, 1, 1.53, 2.4]) for (const [width, depth] of [[73, 65], [8, 89], [40, 12]]) {
    const bounds = new THREE.Box3(new THREE.Vector3(-82, 19, 34), new THREE.Vector3(-82 + width, 34, 34 + depth))
    const camera = new THREE.PerspectiveCamera(40, aspect, .05, 600)
    const { center, direction, distance } = frameStreetOverview(bounds, camera)
    expect(center.y).toBeGreaterThanOrEqual(bounds.min.y + 2 - 1e-6)
    camera.position.copy(center).addScaledVector(direction, distance)
    camera.lookAt(center)
    camera.updateMatrixWorld()
    let maximum = 0
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
      const point = new THREE.Vector3(x, y, z).project(camera)
      expect(Math.abs(point.z)).toBeLessThan(1)
      maximum = Math.max(maximum, Math.abs(point.x), Math.abs(point.y))
    }
    expect(maximum).toBeCloseTo(.91, 5)
  }
})
