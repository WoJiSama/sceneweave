import { expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { drawPlacementMotion } from './placement-motion.js'
import type { PropNode3D } from './prop-adapter.js'

it('draws a new structure relative to its base and restores picking and export poses even if the draw fails', () => {
  const wall = new THREE.Group(), old = new THREE.Group(), roof = new THREE.Group()
  const furniture = new THREE.Group() as PropNode3D
  const group = new THREE.Group().add(wall, old, roof)
  wall.userData.wallId = 'wall'
  roof.userData.buildingId = 'house'
  old.userData.wallId = 'old'
  wall.position.y = 3
  wall.scale.y = 0.6
  roof.position.y = 6
  furniture.position.y = 3.8
  const pose = { baseMm: 3000, heightScale: 0.5 }
  const frame = new Map([['wall', pose], ['house', pose], ['table', pose]])
  const batches = { move: vi.fn() }
  expect(() => drawPlacementMotion(frame, group, new Map([['table', furniture]]), batches, () => {
    group.updateMatrixWorld()
    expect(wall.position.y).toBe(3)
    expect(wall.scale.y).toBe(0.3)
    expect(roof.position.y).toBe(4.5)
    expect(furniture.position.y).toBeCloseTo(3.4)
    expect(old.scale.y).toBe(1)
    throw Error('draw failed')
  })).toThrow('draw failed')
  expect(batches.move).toHaveBeenCalledTimes(2)
  expect(wall.scale.y).toBe(0.6)
  expect(roof.matrixWorld.elements[13]).toBe(6)
  expect(furniture.matrixWorld.elements[13]).toBe(3.8)
})
