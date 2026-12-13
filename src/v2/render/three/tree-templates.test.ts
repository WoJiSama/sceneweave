import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, parseWorldBlueprint, type PropV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { buildPropNode, clearBuiltinHeroModelCache, preloadBuiltinHeroModels } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { StaticPropBatches } from './static-prop-batches.js'

const pine: PropV2 = {
  id: 'pine', name: 'Pine', category: 'pine-tree', modelSeed: 1, floorId: 'ground',
  positionMm: { x: 1700, y: 3600 }, sizeMm: { width: 2300, depth: 2200, height: 5200 },
  elevationMm: 0, rotationDeg: 0, layer: 'canopy', visibility: 'public', volumeKind: 'tree',
}

function meshes(object: THREE.Object3D): THREE.Mesh[] {
  const result: THREE.Mesh[] = []
  object.traverse(node => { if (node instanceof THREE.Mesh) result.push(node) })
  return result
}

function foliage(object: THREE.Object3D) {
  const mesh = meshes(object).find(node => node.material instanceof THREE.MeshStandardMaterial && node.material.vertexColors)!
  return mesh.geometry
}

const trackers: ResourceTracker[] = []
function tracker() {
  const result = new ResourceTracker()
  trackers.push(result)
  return result
}

afterEach(() => {
  for (const tracker of trackers.splice(0)) tracker.disposeAll()
  clearBuiltinHeroModelCache()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('seeded tree templates', () => {
  it.each(['pine-tree', 'broadleaf-tree'] as const)('shares %s draw resources while keeping independent, movable nodes', category => {
    const view = filterWorldForAudience(createBlankWorld(), 'gm')
    const pack = createFantasyMedievalPack()
    const scope = {}
    const assets = tracker()
    const first = buildPropNode({ ...pine, category }, view, pack, assets, 'balanced', undefined, undefined, undefined, scope)
    const second = buildPropNode({ ...pine, category, id: 'second', positionMm: { x: 7900, y: 4700 }, rotationDeg: 131, scale: 1.25 },
      view, pack, assets, 'balanced', undefined, undefined, undefined, scope)
    const variant = buildPropNode({ ...pine, category, modelSeed: 19 }, view, pack, assets, 'balanced', undefined, undefined, undefined, scope)
    const alien = buildPropNode({ ...pine, category }, view, pack, tracker(), 'balanced', undefined, undefined, undefined, {})
    expect(meshes(first)).toHaveLength(category === 'pine-tree' ? 4 : 3)
    for (const [i, mesh] of meshes(first).entries()) {
      expect(mesh).not.toBe(meshes(second)[i])
      expect(mesh.geometry).toBe(meshes(second)[i].geometry)
      expect(mesh.material).toBe(meshes(second)[i].material)
      expect(mesh.geometry).not.toBe(meshes(alien)[i].geometry)
    }
    expect(foliage(variant).getAttribute('color').array).not.toEqual(foliage(first).getAttribute('color').array)
    expect(second.position.toArray()).toEqual([7.9, 0, 4.7])
    expect(second.rotation.y).toBeCloseTo(-THREE.MathUtils.degToRad(131))
    expect(second.scale.toArray()).toEqual([1.25, 1.25, 1.25])

    const root = new THREE.Group().add(first, second)
    const batches = new StaticPropBatches(root, new Map([['pine', first], ['second', second]]))
    try {
      batches.renderStable(() => expect(root.children).toHaveLength(0))
      const crowns = batches.group.children.find(part => part instanceof THREE.InstancedMesh && part.geometry === foliage(first)) as THREE.InstancedMesh
      expect(crowns.count).toBe(2)
      const before = new THREE.Matrix4()
      crowns.getMatrixAt(1, before)
      second.position.x += 1
      batches.move(second)
      const after = new THREE.Matrix4()
      batches.renderStable(() => crowns.getMatrixAt(1, after))
      expect(new THREE.Vector3().setFromMatrixPosition(after).x - new THREE.Vector3().setFromMatrixPosition(before).x).toBeCloseTo(1)
      expect(root.children).toEqual([first, second])
      expect(second.userData.entity.id).toBe('second')
    } finally {
      batches.dispose()
    }
  })

  it('retains seeded appearance in saved and player views and keeps unseeded tree detail', () => {
    const doc = parseWorldBlueprint({ ...createBlankWorld(), props: [pine] })
    const gm = filterWorldForAudience(doc, 'gm'), player = filterWorldForAudience(doc, 'player')
    const pack = createFantasyMedievalPack()
    const a = buildPropNode(gm.props[0], gm, pack, tracker(), 'high')
    const b = buildPropNode({ ...player.props[0], id: 'new-id' }, player, pack, tracker(), 'high')
    expect(player.props[0].modelSeed).toBe(1)
    expect(foliage(a).getAttribute('position').array).toEqual(foliage(b).getAttribute('position').array)
    expect(foliage(a).getAttribute('color').array).toEqual(foliage(b).getAttribute('color').array)
    const legacy = buildPropNode({ ...pine, modelSeed: undefined }, gm, pack, tracker(), 'high')
    expect(meshes(legacy)).toHaveLength(12)
  })

  it('fits each rigid built-in size once while preserving independent nodes and view resources', async () => {
    const scene = new THREE.Group()
    const source = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 3), new THREE.MeshStandardMaterial())
    source.name = 'builtin-tree-mesh'
    source.position.set(2, 4, 3)
    scene.add(source)
    vi.stubGlobal('document', {})
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      format: 'sceneweave-hero-models', schemaVersion: 1, license: 'MIT', attribution: 'Fixture',
      models: [{ id: 'pine', category: 'pine-tree', file: 'pine-tree.glb', license: 'MIT', defaultSizeMm: pine.sizeMm }],
    })))
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue({ scene } as GLTF)
    const pack = createFantasyMedievalPack()
    const view = filterWorldForAudience({ ...createBlankWorld(), props: [pine] }, 'gm')
    await preloadBuiltinHeroModels(view, pack)
    const fits = vi.spyOn(THREE.Box3.prototype, 'setFromObject')
    const assets = tracker()
    const first = buildPropNode(pine, view, pack, assets, 'balanced')
    expect(fits).toHaveBeenCalledTimes(2)
    const second = buildPropNode({ ...pine, id: 'second', modelSeed: 5, scale: 1.25 }, view, pack, assets, 'balanced')
    expect(fits).toHaveBeenCalledTimes(2)
    const larger = buildPropNode({ ...pine, sizeMm: { width: 4600, depth: 4400, height: 10_400 } }, view, pack, assets, 'balanced')
    expect(fits).toHaveBeenCalledTimes(4)
    const separate = buildPropNode(pine, view, pack, tracker(), 'balanced')
    expect(fits).toHaveBeenCalledTimes(6)
    expect(first.userData.entity.tier).toBe('A')
    expect(meshes(first)[0].geometry).toBe(meshes(second)[0].geometry)
    expect(meshes(first)[0]).not.toBe(meshes(second)[0])
    expect(meshes(first)[0].geometry).not.toBe(meshes(separate)[0].geometry)
    const size = (object: THREE.Object3D) => new THREE.Box3().setFromObject(object).getSize(new THREE.Vector3())
    expect(size(second).y / size(first).y).toBeCloseTo(1.25)
    expect(size(larger).y / size(first).y).toBeCloseTo(2)
    expect(new THREE.Box3().setFromObject(second).min.y).toBeCloseTo(0)
  })
})
