import * as THREE from 'three'
import { expect, it } from 'vitest'
import { withTransmissionPolicy } from './transmission-policy.js'

it('temporarily replaces physical transmission on regular, imported and batched meshes', () => {
  const scene = new THREE.Scene()
  const geometry = new THREE.BoxGeometry()
  const stone = new THREE.MeshStandardMaterial()
  const glass = new THREE.MeshPhysicalMaterial({ transmission: .8, opacity: .9 })
  const batch = new THREE.InstancedMesh(geometry, glass, 2)
  const imported = new THREE.Mesh(geometry, [stone, glass])
  const inspect = () => {
    expect(glass.transmission).toBe(0)
    expect(glass.transparent).toBe(true)
    expect(glass.depthWrite).toBe(false)
    expect(glass.opacity).toBeLessThan(.9)
    expect(stone.transparent).toBe(false)
  }
  scene.add(batch)
  try {
    withTransmissionPolicy(scene, false, inspect)
    scene.add(imported)
    expect(() => withTransmissionPolicy(scene, false, () => {
      inspect()
      withTransmissionPolicy(scene, false, inspect)
      expect(imported.material[1]).toBe(glass)
      throw new Error('interrupt')
    })).toThrow('interrupt')
    withTransmissionPolicy(scene, true, () => {
      expect(glass.transmission).toBe(.8)
      expect(glass.opacity).toBe(.9)
      expect(glass.transparent).toBe(false)
      expect(glass.depthWrite).toBe(true)
    })
  } finally {
    batch.dispose()
    geometry.dispose()
    stone.dispose()
    glass.dispose()
  }
})
