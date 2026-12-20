import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, WorldStore } from '@sceneweave/core'
import { describe, expect, it, vi } from 'vitest'
import { CanopyDetails } from './canopy-details.js'
import type { EffectFrame } from './effect-frame.js'
import type { PackResolver } from './pack-context.js'
import type { PropNode3D } from './prop-adapter.js'

const frame: EffectFrame = {
  quality: 'high', fast: false, purpose: 'viewport', generation: 1, heightPx: 900,
  widthPx: 1440, elapsed: 1, allowNeighbourSamples: true, allowReflection: true,
}

function scene() {
  const source = createBlankWorld({ theme: 'outdoor', widthMm: 60_000, heightMm: 60_000 })
  const store = new WorldStore(source)
  const floorId = source.floors[0].id
  const id = store.addProp({ floorId, name: 'Canopy', positionMm: { x: 15000, y: 14000 },
    category: 'broadleaf-tree', sizeMm: { width: 4000, depth: 4200, height: 6500 }, layer: 'canopy',
    rotationDeg: 0, elevationMm: 0, visibility: 'public' })!
  const node = new THREE.Group() as PropNode3D
  const root = new THREE.Group()
  const crown = new THREE.Mesh(new THREE.SphereGeometry(1.6, 8, 6), new THREE.MeshStandardMaterial())
  crown.position.y = 4.7
  crown.userData.windCrown = true
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(.2, .3, 4), new THREE.MeshStandardMaterial())
  trunk.position.y = 2
  node.add(trunk, crown)
  node.position.set(15, 0, 14)
  root.add(node)
  const camera = new THREE.PerspectiveCamera(38, 1.6, .1, 500)
  camera.position.set(17, 5.3, 20)
  camera.lookAt(15, 4, 14)
  const view = filterWorldForAudience(store.getSnapshot(), 'gm')
  const props = new Map([[id, node]])
  const batches = { exclude: vi.fn() }
  const resolvePack = (() => ({ renderRecipe: { canopy: { density: .87, leafTint: '#718e5b' } } })) as unknown as PackResolver
  return { node, crown, trunk, camera, view, props, batches, resolvePack }
}

describe('nearby tree canopy', () => {
  it('wakes once and follows the wind pose during both color and shadow draws, then releases its instances at distance', () => {
    const fixture = scene()
    const { node, camera } = fixture
    const canopy = new CanopyDetails()
    try {
      canopy.update(frame, fixture)
      expect(canopy.count).toBe(1)
      const leaves = canopy.group.children[0] as THREE.InstancedMesh
      expect(leaves).toMatchObject({ castShadow: true, receiveShadow: true })
      expect(leaves.geometry.index!.count).toBeGreaterThan(15)
      node.rotation.z = .18
      canopy.render(() => {
        expect(leaves.matrixWorld.elements).toEqual(node.matrixWorld.elements)
      })
      canopy.update({ ...frame, elapsed: 1.09 }, fixture)
      expect(canopy.group.children[0]).toBe(leaves)
      const instanceDispose = vi.spyOn(leaves, 'dispose'), geometryDispose = vi.spyOn(leaves.geometry, 'dispose')
      camera.position.set(81, 8, 80)
      camera.lookAt(15, 4, 14)
      canopy.update({ ...frame, elapsed: 1.11 }, fixture)
      expect(canopy.count).toBe(0)
      expect(instanceDispose).toHaveBeenCalledOnce()
      expect(geometryDispose).toHaveBeenCalledOnce()
    } finally { canopy.dispose() }
  })

  it('temporarily shrinks the obscuring crown, keeps the trunk unchanged and restores the crown for export', () => {
    const fixture = scene()
    const { node, camera, batches, crown, trunk } = fixture
    camera.position.set(15, 4.55, 15.7)
    camera.lookAt(15, 4.5, 12)
    const canopy = new CanopyDetails()
    const original = crown.scale.clone(), keep = trunk.scale.clone()
    try {
      for (let i = 0; i < 8; i++) canopy.update({ ...frame, elapsed: i * .032 + 1 }, fixture)
      expect(canopy.obscuring).toBe(true)
      expect(batches.exclude).toHaveBeenCalledWith(node, true)
      canopy.render(() => {
        expect(crown.scale.x).toBeLessThan(.2)
        expect(trunk.scale).toEqual(keep)
      })
      expect(crown.scale).toEqual(original)
      canopy.update({ ...frame, purpose: 'export' }, fixture)
      expect(canopy.count).toBe(0)
      expect(crown.scale).toEqual(original)
      expect(batches.exclude).toHaveBeenLastCalledWith(node, false)
    } finally { canopy.dispose() }
  })

  it('resamples a newly loaded canopy with descriptive imported geometry names', () => {
    const fixture = scene()
    const canopy = new CanopyDetails()
    try {
      canopy.update(frame, fixture)
      const fallback = canopy.group.children[0] as THREE.InstancedMesh
      const dispose = vi.spyOn(fallback, 'dispose')
      fixture.node.clear()
      const model = new THREE.Group()
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(1.6, 8, 6), new THREE.MeshStandardMaterial())
      mesh.material.name = 'Tree foliage'
      mesh.position.y = 4.7
      model.add(mesh, fixture.trunk)
      fixture.node.add(model)
      canopy.update({ ...frame, elapsed: 1.12 }, fixture)
      expect(canopy.count).toBe(1)
      expect(canopy.group.children[0]).not.toBe(fallback)
      expect(dispose).toHaveBeenCalledOnce()
    } finally { canopy.dispose() }
  })
})
