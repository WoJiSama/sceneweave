import * as THREE from 'three'
import { createBlankWorld, filterWorldForAudience, WorldStore } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { describe, expect, it, vi } from 'vitest'
import { buildArchitecture } from './architecture.js'
import { ResourceTracker } from './resource-tracker.js'
import { WallRenderBatches } from './wall-render-batches.js'

type RoofMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
type RoofProxy = THREE.Mesh<THREE.BufferGeometry, THREE.Material[]>

function roofFixture() {
  const world = createBlankWorld({ theme: 'indoor', widthMm: 145_000, heightMm: 15_000 })
  const store = new WorldStore(world)
  for (const [index, x] of [1000, 11_000, 97_000, 107_000, 117_000].entries()) {
    const w = 6000 + index * 140
    const { buildingId } = store.addRoom({
      floorId: world.floors[0].id,
      polygonMm: [{ x, y: 1000 }, { x: x + w, y: 1000 }, { x: x + w, y: 7000 }, { x, y: 7000 }],
    })!
    expect(store.updateBuildingRoof(buildingId, {
      style: index === 4 ? 'flat' : index === 1 ? 'hip' : 'gable',
      material: index === 4 ? 'slate' : 'terracotta',
      hasChimney: true,
    })).toBe(true)
  }
  const pack = createFantasyMedievalPack()
  const texture = new THREE.Texture()
  const getRoofMaterial = vi.fn<typeof pack.getRoofMaterial>((three, kind) => {
    const base = pack.getRoofMaterial(three, kind)
    return kind === 'terracotta' ? { ...base, map: texture } : base
  })
  const tracker = new ResourceTracker()
  const architecture = buildArchitecture(filterWorldForAudience(store.getSnapshot(), 'gm'), { ...pack, getRoofMaterial }, tracker)
  const { group } = architecture
  group.position.set(960_000, 0, -960_000)
  const scene = new THREE.Scene().add(group)
  const roofs = group.children.filter(child => child.userData.roofGroup)
  const batches = new WallRenderBatches(group, tracker)
  scene.add(batches.group)
  scene.updateMatrixWorld()
  const dispose = () => {
    batches.dispose()
    tracker.disposeAll()
    texture.dispose()
    pack.disposeTextures()
  }
  return { architecture, roofs, batches, scene, getRoofMaterial, texture, tracker, dispose }
}

function visibleRoofProxies(batches: WallRenderBatches): RoofProxy[] {
  return batches.group.children.filter(child => child.visible && child.name === 'render-roof-region') as RoofProxy[]
}

function drawsOf(nodes: THREE.Object3D[]): { calls: number; indices: Map<THREE.Material, number> } {
  let calls = 0
  const indices = new Map<THREE.Material, number>()
  for (const root of nodes) root.traverseVisible(node => {
    if (!(node instanceof THREE.Mesh) || node.layers.mask !== 1) return
    const materials = Array.isArray(node.material) ? node.material : [node.material]
    const sections = Array.isArray(node.material) ? node.geometry.groups : [{ count: node.geometry.index!.count, materialIndex: 0 }]
    for (const { count, materialIndex = 0 } of sections) {
      const material = materials[materialIndex]
      calls++
      indices.set(material, (indices.get(material) ?? 0) + count)
    }
  })
  return { calls, indices }
}

describe('roof rendering regions', () => {
  it('shares tile and chimney materials and submits the same roof triangles by region and material', () => {
    const { architecture, roofs, batches, scene, getRoofMaterial, texture, tracker, dispose } = roofFixture()
    try {
      const decks = roofs.slice(0, 4).map(roof => roof.getObjectByName('pitched-roof-deck') as RoofMesh)
      const chimney = roofs.slice(0, 4).map(roof => roof.getObjectByName('stone-chimney') as RoofMesh)
      expect(getRoofMaterial.mock.calls.map(([, kind]) => kind)).toEqual(['terracotta', 'stone', 'slate'])
      expect(decks.every(deck => deck.material === decks[0].material && deck.material.map === texture)).toBe(true)
      expect(chimney.every(mesh => mesh.material === chimney[0].material)).toBe(true)
      const original = drawsOf(roofs)
      expect(original.calls).toBeGreaterThan(35)

      // Starting in indoor mode still prepares the exterior for the next mode switch.
      architecture.applyRoofMode('floor', new THREE.Vector3())
      scene.updateMatrixWorld()
      batches.render(() => expect(visibleRoofProxies(batches)).toEqual([]), true, true)
      const proxies = batches.group.getObjectsByProperty('name', 'render-roof-region') as RoofProxy[]
      expect(proxies).toHaveLength(2)
      architecture.applyRoofMode('exterior', new THREE.Vector3())
      scene.updateMatrixWorld()
      batches.render(() => {
        expect(visibleRoofProxies(batches)).toEqual(proxies)
        expect(proxies.every(proxy => proxy.castShadow && proxy.receiveShadow)).toBe(true)
        const drawn = drawsOf([...roofs, ...proxies])
        expect(drawn.calls).toBeLessThan(original.calls / 2)
        expect(drawn.indices).toEqual(original.indices)
        expect(proxies.map(proxy => proxy.geometry.boundingBox!.getSize(new THREE.Vector3()).x).every(width => width < 30)).toBe(true)
        const first = new THREE.Vector3().fromBufferAttribute(proxies[0].geometry.getAttribute('position'), 0).applyMatrix4(proxies[0].matrixWorld)
        const expected = new THREE.Vector3().fromBufferAttribute(decks[0].geometry.getAttribute('position'), 0).applyMatrix4(decks[0].matrixWorld)
        expect(first.distanceTo(expected)).toBeLessThan(0.000002)
      }, true, true)

      const ray = new THREE.Raycaster(new THREE.Vector3(960_004, 12, -959_996), new THREE.Vector3(0, -1, 0))
      expect(ray.intersectObject(batches.group)).toEqual([])
      expect(ray.intersectObjects(roofs).some(hit => hit.object.name === 'pitched-roof-deck')).toBe(true)
      expect(architecture.group.getObjectByName('render-roof-region')).toBeUndefined()
      expect(drawsOf(roofs)).toEqual(original)

      const releaseProxy = vi.spyOn(proxies[0].geometry, 'dispose')
      const releaseShared = vi.spyOn(decks[0].material, 'dispose')
      const releaseTexture = vi.spyOn(texture, 'dispose')
      batches.dispose()
      expect(releaseProxy).toHaveBeenCalledOnce()
      expect(releaseShared).not.toHaveBeenCalled()
      tracker.disposeAll()
      expect(releaseShared).toHaveBeenCalledOnce()
      expect(releaseTexture).not.toHaveBeenCalled()
    } finally {
      dispose()
    }
  })

  it('falls back to the original roofs for per-mesh overrides, fades and shadow changes', () => {
    const { roofs, batches, tracker, dispose } = roofFixture()
    try {
      const deck = roofs[0].getObjectByName('pitched-roof-deck') as RoofMesh
      const second = roofs[1].getObjectByName('pitched-roof-deck') as RoofMesh
      const original = deck.material
      let proxies: RoofProxy[] = []
      batches.render(() => { proxies = visibleRoofProxies(batches) }, true, true)
      const [near, far] = proxies
      const fade = tracker.trackMaterial(original.clone())
      fade.transparent = true
      fade.opacity = 0.35
      deck.material = fade
      batches.render(() => {
        expect(visibleRoofProxies(batches)).toEqual([far])
        expect(deck.layers.mask).toBe(1)
        expect(second.material).toBe(original)
        expect(second.material.opacity).toBe(1)
      }, true, true)
      deck.material = original
      original.transparent = true
      original.opacity = 0.5
      batches.render(() => {
        expect(visibleRoofProxies(batches)).toEqual([])
        expect(second.layers.mask).toBe(1)
      }, true, true)
      original.transparent = false
      original.opacity = 1
      deck.castShadow = false
      batches.render(() => {
        expect(visibleRoofProxies(batches)).toEqual([far])
        expect(deck.layers.mask).toBe(1)
      }, true, true)
      deck.castShadow = true
      roofs[1].visible = false
      batches.render(() => {
        expect(visibleRoofProxies(batches)).toEqual([far])
        expect(near.visible).toBe(false)
        expect(deck.layers.mask).toBe(1)
      }, true, true)
      roofs[1].visible = true
      batches.render(() => expect(visibleRoofProxies(batches)).toEqual(proxies), true, true)
      expect(proxies.every(proxy => !proxy.visible)).toBe(true)
    } finally {
      dispose()
    }
  })
})
