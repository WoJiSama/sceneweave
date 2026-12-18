import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience, parseWorldBlueprint, type PropV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { grassPhase, treeBend } from '@sceneweave/terrain'
import { buildPropNode, clearBuiltinHeroModelCache, preloadBuiltinHeroModels } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { StaticPropBatches } from './static-prop-batches.js'
import { TreeWind } from './tree-wind.js'
import { TreeShadowDepth } from './tree-shadow.js'

it('keeps trunk, cutout and distant canopy depth variants separate but shares the live wind and density', () => {
  const owner = tracker(), depth = owner.trackMaterial(new TreeShadowDepth())
  const map = new THREE.Texture()
  const geometry = new THREE.PlaneGeometry()
  const trunk = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map }))
  const leaves = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map, side: THREE.DoubleSide, alphaTest: 0.47 }))
  const spare = leaves.clone()
  const tree = owner.trackObject(new THREE.Group().add(trunk, leaves, spare))
  for (const mesh of [trunk, leaves, spare]) mesh.castShadow = true
  depth.attach(tree)
  const foliage = leaves.customDepthMaterial as TreeShadowDepth
  expect(foliage).not.toBe(trunk.customDepthMaterial)
  expect(foliage).toBe(spare.customDepthMaterial)
  expect(foliage.overview).toBe(depth)
  const [colour, shadows] = depth.compileSamples(tree)
  expect(colour.children).toHaveLength(4)
  expect(shadows.children).toHaveLength(4)
  expect(shadows.children.filter(node => node instanceof THREE.InstancedMesh)).toHaveLength(2)
  expect(foliage.alphaTest).toBe(0.47)
  expect(foliage.side).toBe(THREE.DoubleSide)
  expect(depth.map).toBeNull()
  const shader = { ...THREE.ShaderLib.depth, uniforms: { ...THREE.ShaderLib.depth.uniforms } } as Parameters<THREE.Material['onBeforeCompile']>[0]
  foliage.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
  depth.update(63, new THREE.Vector3(1, 2, 3), new THREE.Vector2(1, 2), 40, 1.2)
  expect(shader.uniforms.leafCoverage.value).toBe(0.63)
  expect(shader.uniforms.leafDrift.value.length()).toBeGreaterThan(0)
  const release = vi.spyOn(foliage, 'dispose')
  owner.disposeAll()
  expect(release).toHaveBeenCalledTimes(1)
})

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
  it('flexes individual crowns along the map wind, pins the decal and restores every transform even after a failed draw', () => {
    const view = filterWorldForAudience(createBlankWorld(), 'gm')
    const prop = { ...pine, modelSeed: undefined, rotationDeg: 93, scale: 1.25 }
    const tree = buildPropNode(prop, view, createFantasyMedievalPack(), tracker(), 'high')
    const root = new THREE.Group().add(tree)
    const batches = new StaticPropBatches(root, new Map([[prop.id, tree]]))
    const motion = new TreeWind()
    motion.gust = 0.55
    motion.add(tree, prop.sizeMm.height)
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(2, 4, 8)
    const wind = new THREE.Vector2(1.6, 0)
    const crowns = meshes(tree).filter(mesh => mesh.userData.windCrown)
    const shadow = meshes(tree).find(mesh => mesh.userData.groundDecal)!
    root.updateMatrixWorld()
    const original = meshes(tree).map(mesh => mesh.matrixWorld.clone())
    const shadowPose = shadow.matrixWorld.clone()
    const rotation = tree.quaternion.clone()
    const positions = crowns.map(part => part.position.clone())
    const at = tree.position.clone()
    const phase = grassPhase(prop.positionMm.x, prop.positionMm.y, wind)
    const tilt = treeBend(phase, 1.2, prop.sizeMm.height * prop.scale, motion.gust) * wind.x
    try {
      expect(crowns).toHaveLength(4)
      const draw = vi.fn(() => {
        root.updateMatrixWorld()
        expect(shadow.matrixWorld.equals(shadowPose)).toBe(true)
        expect(tree.position.equals(at)).toBe(true)
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(tree.quaternion)
        expect(up.x).toBeCloseTo(Math.sin(tilt), 8)
        expect(up.z).toBeCloseTo(0, 8)
        const delta = crowns.map((part, i) => part.position.distanceTo(positions[i]))
        expect(Math.max(...delta) - Math.min(...delta)).toBeGreaterThan(0.00001)
        throw new Error('interrupted draw')
      })
      expect(() => motion.render(batches, camera, wind, 100, 1.2, draw)).toThrow('interrupted draw')
      expect(shadow.matrixWorldAutoUpdate).toBe(true)
      expect(tree.quaternion.equals(rotation)).toBe(true)
      expect(meshes(tree).map(mesh => mesh.matrixWorld)).toEqual(original)
      expect(crowns.map(part => part.position)).toEqual(positions)
      motion.render(batches, camera, wind.set(0, 0), 100, 1.8, () => {
        expect(tree.quaternion.equals(rotation)).toBe(true)
        expect(crowns.map(part => part.position)).toEqual(positions)
      })
    } finally { batches.dispose() }
  })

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
