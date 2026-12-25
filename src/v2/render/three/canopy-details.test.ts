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
  it('keeps leaf instances on a spatial re-projection and drops them across audience changes', () => {
    const fixture = scene()
    const canopy = new CanopyDetails()
    try {
      canopy.update(frame, fixture)
      const leaves = canopy.group.children[0] as THREE.InstancedMesh
      const dispose = vi.spyOn(leaves.material as THREE.Material, 'dispose')
      const view = { ...fixture.view, floor: { ...fixture.view.floor }, props: [...fixture.view.props] }
      canopy.update(frame, { ...fixture, view })
      expect(canopy.group.children[0]).toBe(leaves)
      expect(dispose).not.toHaveBeenCalled()
      const mask = { id: 'mask', floorId: view.floor.id, holesMm: [],
        outerMm: [{ x: 0, y: 0 }, { x: 30000, y: 0 }, { x: 30000, y: 30000 }, { x: 0, y: 30000 }] }
      canopy.update(frame, { ...fixture, view: { ...view, audience: 'player', privacyMasks: [mask] } })
      expect(canopy.count).toBe(0)
      expect(dispose).toHaveBeenCalledOnce()
    } finally { canopy.dispose() }
  })

  it('invalidates the canopy if a node is replaced under the same prop id', () => {
    const fixture = scene()
    const canopy = new CanopyDetails()
    try {
      canopy.update(frame, fixture)
      const leaves = canopy.group.children[0]
      const node = fixture.node.clone() as PropNode3D
      fixture.node.parent!.add(node)
      fixture.props.set(fixture.view.props[0].id, node)
      canopy.update(frame, { ...fixture, view: { ...fixture.view } })
      expect(canopy.count).toBe(1)
      expect(canopy.group.children[0]).not.toBe(leaves)
    } finally { canopy.dispose() }
  })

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

  it('cuts off-axis and inside-crown canopies in perspective but never in ortho top-down', () => {
    const fixture = scene()
    const { node, camera, batches, crown, trunk } = fixture
    const canopy = new CanopyDetails()
    const original = crown.scale.clone(), keep = trunk.scale.clone()
    try {
      // Off-center tree occupying half the screen (~1.05 * crownRadius lateral offset).
      // node at (15, 0, 14), size width=4m/depth=4.2m/height=6.5m -> crownRadius=2.1m, at=(15, 4.55, 14)
      camera.position.set(17.2, 4.55, 17.0)
      camera.lookAt(17.2, 4.55, 10.0)
      for (let i = 0; i < 8; i++) canopy.update({ ...frame, elapsed: i * .032 + 1 }, fixture)
      expect(canopy.obscuring).toBe(true)
      expect(batches.exclude).toHaveBeenCalledWith(node, true)
      canopy.render(() => {
        expect(crown.scale.x).toBeLessThan(.2)
        expect(trunk.scale).toEqual(keep)
      })
      expect(crown.scale).toEqual(original)

      // Camera inside the crown looking away from its center still cuts it out.
      camera.position.set(15, 3.6, 14.8)
      camera.lookAt(15, 3.6, 20)
      for (let i = 0; i < 8; i++) canopy.update({ ...frame, elapsed: i * .032 + 2 }, fixture)
      expect(canopy.obscuring).toBe(true)

      // Orthographic top-down view never cuts crowns even when directly over the tree.
      const ortho = new THREE.OrthographicCamera(-10, 10, 10, -10, .1, 100)
      ortho.position.set(15, 5.2, 14)
      ortho.up.set(0, 0, -1)
      ortho.lookAt(15, 0, 14)
      ortho.updateProjectionMatrix()
      ortho.updateMatrixWorld()
      const orthoFixture = { ...fixture, camera: ortho }
      for (let i = 0; i < 16; i++) canopy.update({ ...frame, elapsed: i * .06 + 3 }, orthoFixture)
      expect(canopy.obscuring).toBe(false)
      expect(batches.exclude).toHaveBeenLastCalledWith(node, false)
    } finally { canopy.dispose() }
  })

  it('cuts obscuring trees on sibling floors using the sibling floor batches', () => {
    const primary = scene()
    const sibling = scene()
    // Move the sibling tree near the camera while the primary tree stays far away.
    sibling.node.position.set(15, 0, 14)
    primary.node.position.set(55, 0, 55)
    primary.camera.position.set(17.1, 4.55, 16.5)
    primary.camera.lookAt(17.1, 4.55, 10)
    const canopy = new CanopyDetails()
    const original = sibling.crown.scale.clone(), keep = sibling.trunk.scale.clone()
    try {
      const input = {
        ...primary,
        siblings: [{ view: sibling.view, props: sibling.props, batches: sibling.batches }],
      }
      for (let i = 0; i < 8; i++) canopy.update({ ...frame, elapsed: i * .032 + 1 }, input)
      expect(canopy.obscuring).toBe(true)
      expect(sibling.batches.exclude).toHaveBeenCalledWith(sibling.node, true)
      expect(primary.batches.exclude).not.toHaveBeenCalled()
      canopy.render(() => {
        expect(sibling.crown.scale.x).toBeLessThan(.2)
        expect(sibling.trunk.scale).toEqual(keep)
      })
      expect(sibling.crown.scale).toEqual(original)

      // Pulling away restores exclusion on the sibling floor's batches.
      primary.camera.position.set(17.1, 4.55, 34)
      primary.camera.lookAt(17.1, 4.55, 10)
      for (let i = 0; i < 16; i++) canopy.update({ ...frame, elapsed: i * .06 + 2 }, input)
      expect(canopy.obscuring).toBe(false)
      expect(sibling.batches.exclude).toHaveBeenLastCalledWith(sibling.node, false)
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

  it('samples the crown palette, warms upward-facing leaves, and refreshes the budget when quality changes', () => {
    const fixture = scene()
    const { crown } = fixture
    const pink = new THREE.Color('#e89290')
    const positions = crown.geometry.getAttribute('position')
    const colors = new Float32Array(positions.count * 3)
    for (let i = 0; i < positions.count; i++) pink.toArray(colors, i * 3)
    crown.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    crown.material.vertexColors = true
    const canopy = new CanopyDetails()
    try {
      canopy.update({ ...frame, quality: 'balanced' }, fixture)
      const balanced = canopy.group.children[0] as THREE.InstancedMesh
      expect(balanced.count).toBe(Math.round(125 * .87))
      const dispose = vi.spyOn(balanced, 'dispose')
      canopy.update({ ...frame, elapsed: 1.06 }, fixture)
      const high = canopy.group.children[0] as THREE.InstancedMesh
      expect(high.count).toBe(Math.round(220 * .87))
      expect(high.material).toMatchObject({ side: THREE.DoubleSide, roughness: .84 })
      expect(dispose).toHaveBeenCalledOnce()

      const color = new THREE.Color(), matrix = new THREE.Matrix4(), normal = new THREE.Vector3()
      const upper: number[] = [], lower: number[] = []
      for (let i = 0; i < high.count; i++) {
        high.getColorAt(i, color)
        high.getMatrixAt(i, matrix)
        normal.set(0, 0, 1).transformDirection(matrix)
        expect(color.r).toBeGreaterThan(color.g)
        if (normal.y > .6) upper.push(color.r / color.b)
        if (normal.y < -.6) lower.push(color.r / color.b)
      }
      expect(upper.length).toBeGreaterThan(0)
      expect(lower.length).toBeGreaterThan(0)
      expect(Math.min(...upper)).toBeGreaterThan(Math.max(...lower))
      expect(high.instanceColor!.array.slice(0, balanced.count * 3)).toEqual(balanced.instanceColor!.array)
    } finally {
      canopy.dispose()
      crown.geometry.dispose()
      crown.material.dispose()
      fixture.trunk.geometry.dispose()
      fixture.trunk.material.dispose()
    }
  })
})
