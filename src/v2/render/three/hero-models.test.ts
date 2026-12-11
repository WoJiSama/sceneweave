import { readFile } from 'node:fs/promises'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PropV2, WorldViewV2 } from '@sceneweave/core'
import type { ThreeThemePack } from './architecture.js'
import { buildPropNode, clearBuiltinHeroModelCache, resolveBuiltinHeroModelUrl } from './prop-adapter.js'
import type { HeroModelManifest } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'

const modelDirectory = new URL('../../../../public/assets/models/', import.meta.url)
const manifest = JSON.parse(await readFile(new URL('manifest.json', modelDirectory), 'utf8')) as HeroModelManifest
const categories = [
  'trestle-table', 'wooden-bench', 'stool', 'bed', 'counter-kitchen', 'stove-masonry', 'barrel', 'crate',
  'lantern', 'pine-tree', 'broadleaf-tree', 'tent', 'campfire', 'sarcophagus', 'stone-altar', 'watch-table',
]
const assetBase = `${import.meta.env.BASE_URL}assets/models/`
const testProp: PropV2 = {
  id: 'test-crate', floorId: 'floor', name: 'Crate', category: 'crate', positionMm: { x: 2000, y: -1500 },
  elevationMm: 250, rotationDeg: 35, sizeMm: { width: 850, depth: 650, height: 620 }, scale: 1.3,
  layer: 'object', visibility: 'public', volumeKind: 'box',
}

function view(packId = 'fantasy-medieval'): WorldViewV2 {
  const boundsMm = { x: -2000, y: -2000, width: 12000, height: 12000 }
  return {
    sourceId: 'fixture', name: 'Hero model fixture', packId, audience: 'gm',
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 45, sunElevationDeg: 50 },
    floor: { id: 'floor', name: 'Floor', index: 0, elevationMm: 0, boundsMm }, boundsMm,
    buildings: [], rooms: [], walls: [], terrainAreas: [], paths: [], props: [], lights: [], privacyMasks: [], notes: [], assets: {},
  }
}

function fixturePack(buildProp: ThreeThemePack['buildProp'] = () => null): ThreeThemePack {
  const surface = { color: '#958066', roughness: 0.86, metalness: 0 }
  return {
    id: 'fixture', name: 'Fixture', description: 'Hero model fallback fixture',
    getAtmosphere() { throw new Error('This fixture only builds props') },
    getSurfaceMaterial: () => surface,
    getRoofMaterial: () => surface,
    getWallMaterials: () => ({ exterior: surface, interior: surface, cap: surface, trimColor: '#725740' }),
    buildProp,
    disposeTextures() {},
  }
}

function stubBrowser(fetchImpl: typeof fetch) {
  vi.stubGlobal('document', {})
  vi.stubGlobal('fetch', fetchImpl)
}

const trackers = new Set<ResourceTracker>()
function newTracker() {
  const tracker = new ResourceTracker()
  trackers.add(tracker)
  return tracker
}

afterEach(() => {
  for (const tracker of trackers) tracker.disposeAll()
  trackers.clear()
  clearBuiltinHeroModelCache()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const modelBytes = (file: string) => readFile(new URL(file, modelDirectory))
const parseModel = (bytes: Buffer) => new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')

function firstMesh(scene: THREE.Object3D): THREE.Mesh {
  const mesh = scene.children.find(child => child instanceof THREE.Mesh)
  if (!mesh) throw new Error(`Expected a mesh in ${scene.name}`)
  return mesh
}

describe('built-in hero assets', () => {
  it('lists the 16 original and individually MIT-licensed models', () => {
    expect(manifest.format).toBe('sceneweave-hero-models')
    expect(manifest.schemaVersion).toBe(1)
    expect(manifest.license).toBe('MIT')
    expect(manifest.attribution).toContain('Sceneweave Original')
    expect(manifest.models.map(model => model.category).sort()).toEqual([...categories].sort())
    expect(new Set(manifest.models.map(model => model.id)).size).toBe(categories.length)
    for (const model of manifest.models) {
      expect(model.id).toBe(`hero-${model.category}`)
      expect(model.file).toBe(`${model.category}.glb`)
      expect(model.license).toBe('MIT')
    }
  })

  it('ships compact glTF 2.0 binaries with multiple materials and grounded dimensions', async () => {
    let totalBytes = 0
    for (const { file, defaultSizeMm } of manifest.models) {
      const bytes = await modelBytes(file)
      expect(bytes.length, file).toBeGreaterThan(20)
      expect(bytes.length, file).toBeLessThan(256 * 1024)
      expect(bytes.readUInt32LE(0), file).toBe(0x46546c67)
      expect(bytes.readUInt32LE(4), file).toBe(2)
      expect(bytes.readUInt32LE(8), file).toBe(bytes.length)
      totalBytes += bytes.length

      const { scene } = await parseModel(bytes)
      expect(scene.userData.license, file).toBe('MIT')
      expect(scene.children.filter(node => node instanceof THREE.Mesh).length, file).toBeGreaterThanOrEqual(3)
      const bounds = new THREE.Box3().setFromObject(scene)
      const span = bounds.getSize(new THREE.Vector3())
      const center = bounds.getCenter(new THREE.Vector3())
      expect([center.x, bounds.min.y, center.z], file).toEqual([expect.closeTo(0), expect.closeTo(0), expect.closeTo(0)])
      expect([span.x, span.y, span.z], file).toEqual([
        expect.closeTo(defaultSizeMm.width / 1000, 5),
        expect.closeTo(defaultSizeMm.height / 1000, 5),
        expect.closeTo(defaultSizeMm.depth / 1000, 5),
      ])
    }
    expect(totalBytes).toBeLessThan(3 * 1024 * 1024)
  })
})

describe('resolveBuiltinHeroModelUrl', () => {
  it.each([
    ['trestle-table', 'fantasy-medieval', 'trestle-table.glb'],
    ['pine-tree', 'fantasy-medieval', 'pine-tree.glb'],
    ['trestle-table', 'cyberpunk-industrial', null],
    ['pine-tree', 'cyberpunk-industrial', null],
    ['watch-table', 'cyberpunk-industrial', 'watch-table.glb'],
    ['crate', 'cyberpunk-industrial', 'crate.glb'],
    ['barrel', 'fantasy-medieval', 'barrel.glb'],
    ['lantern', 'another-pack', null],
    ['generic', 'fantasy-medieval', null],
  ] as const)('resolves %s for %s', (category, packId, file) => {
    expect(resolveBuiltinHeroModelUrl(category, packId, manifest)).toBe(file ? assetBase + file : null)
  })

  it('prefers a pack-specific model and supports universal entries for future packs', () => {
    const crate = manifest.models.find(model => model.category === 'crate')!
    const universal = { ...crate, id: 'hero-universal-crate', packIds: undefined, file: 'universal-crate.glb' }
    const withUniversal = { ...manifest, models: [universal, crate] }
    expect(resolveBuiltinHeroModelUrl('crate', 'another-pack', withUniversal)).toBe(assetBase + universal.file)
    expect(resolveBuiltinHeroModelUrl('crate', 'cyberpunk-industrial', withUniversal)).toBe(assetBase + crate.file)
    expect(resolveBuiltinHeroModelUrl('crate', 'another-pack', { ...manifest, models: [{ ...universal, file: '../crate.glb' }] }))
      .toBeNull()
  })
})

describe('lazy built-in model loading', () => {
  it('renders the procedural volume synchronously in Node without fetching', () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('document', undefined)
    const node = buildPropNode(testProp, view(), fixturePack(), newTracker(), 'balanced')
    expect(node.getObjectByName('box-volume')).toBeInstanceOf(THREE.Mesh)
    expect(node.userData.entity.tier).toBe('B')
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(['offline', '404'])('keeps the procedural fallback when the manifest is %s', async mode => {
    const fetch = mode === 'offline'
      ? vi.fn().mockRejectedValue(new TypeError('offline'))
      : vi.fn().mockResolvedValue(new Response(null, { status: 404 }))
    stubBrowser(fetch)
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync')
    const tracker = newTracker()
    const node = buildPropNode(testProp, view(), fixturePack(), tracker, 'balanced')
    expect(node.getObjectByName('box-volume')).toBeDefined()
    await new Promise<void>(resolve => setImmediate(resolve))
    buildPropNode(testProp, view(), fixturePack(), tracker, 'balanced')
    expect(fetch).toHaveBeenCalledExactlyOnceWith(assetBase + 'manifest.json')
    expect(load).not.toHaveBeenCalled()
    expect(node.userData.entity.tier).toBe('B')
  })

  it.each(['unavailable', 'empty'])('retains the procedural fallback for a shared %s model', async mode => {
    const emptyScene = await new GLTFLoader().parseAsync(JSON.stringify({ asset: { version: '2.0' }, scenes: [{}] }), '')
    stubBrowser(vi.fn().mockResolvedValue(Response.json(manifest)))
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync')
    if (mode === 'empty') load.mockResolvedValue(emptyScene)
    else load.mockRejectedValue(new Error('404'))
    const tracker = newTracker()
    const first = buildPropNode(testProp, view(), fixturePack(), tracker, 'balanced')
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
    const next = buildPropNode(testProp, view(), fixturePack(), tracker, 'balanced')
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(load).toHaveBeenCalledExactlyOnceWith(assetBase + 'crate.glb')
    for (const node of [first, next]) expect(node.getObjectByName('box-volume')).toBeDefined()
  })

  it.each(['modelAssetId', 'textureAssetId'] as const)('respects a custom %s', field => {
    const fetch = vi.fn()
    stubBrowser(fetch)
    const node = buildPropNode({ ...testProp, [field]: 'custom' }, view(), fixturePack(), newTracker(), 'balanced')
    expect(node.getObjectByName('box-volume')).toBeDefined()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('shares a single load, preserves mounted lights and gives each view independent resource ownership', async () => {
    const cached = await parseModel(await modelBytes('crate.glb'))
    const fetch = vi.fn().mockResolvedValue(Response.json(manifest))
    stubBrowser(fetch)
    let finishLoad!: (gltf: GLTF) => void
    const loading = new Promise<GLTF>(resolve => { finishLoad = resolve })
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockReturnValue(loading)
    const pack = fixturePack((_three, prop) => {
      const body = new THREE.Group()
      body.name = 'procedural-crate'
      body.position.set(0.1, 0, 0)
      const light = new THREE.PointLight('#ffa35a', 1, 2)
      light.name = 'procedural-light'
      light.position.set(0, 0.35, 0.1)
      body.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()), light)
      return { object: body, ownsDrawResources: prop.id === testProp.id ? true : undefined, animators: [vi.fn()] }
    })
    const tracker = newTracker()
    const otherView = newTracker()
    const tornDown = newTracker()
    const sceneView = view('cyberpunk-industrial')
    const onReplaced = vi.fn()
    const first = buildPropNode(testProp, sceneView, pack, tracker, 'balanced', undefined, undefined, onReplaced)
    const kept = vi.fn()
    const second = buildPropNode({ ...testProp, id: 'second' }, sceneView, pack, tracker, 'balanced', undefined, undefined, kept)
    const other = buildPropNode(testProp, sceneView, pack, otherView, 'balanced')
    const late = buildPropNode(testProp, sceneView, pack, tornDown, 'balanced')
    const fallback = first.getObjectByName('procedural-crate')!
    const light = first.getObjectByName('procedural-light')!
    const lightPosition = light.getWorldPosition(new THREE.Vector3())
    expect(fallback.parent).toBe(first)
    expect(first.userData.animators).toHaveLength(1)
    await vi.waitFor(() => expect(load).toHaveBeenCalledExactlyOnceWith(assetBase + 'crate.glb'))
    tornDown.disposeAll()
    finishLoad(cached)
    await vi.waitFor(() => expect(first.getObjectByName('hero-crate')).toBeDefined())
    expect(fetch).toHaveBeenCalledExactlyOnceWith(assetBase + 'manifest.json')
    expect(fallback.parent).toBeNull()
    expect(onReplaced).toHaveBeenCalledExactlyOnceWith(fallback)
    expect(kept).not.toHaveBeenCalled()
    expect(light.parent).toBe(first)
    expect(light.getWorldPosition(new THREE.Vector3()).distanceTo(lightPosition)).toBeCloseTo(0)
    expect(first.userData.animators).toEqual([])
    expect(first.userData.entity.tier).toBe('A')
    expect(late.getObjectByName('hero-crate')).toBeUndefined()
    expect(tornDown.getStats()).toEqual({ geometries: 0, materials: 0, textures: 0 })

    const roots = [first, second, other].map(node => node.getObjectByName('hero-crate')!)
    expect(new Set([cached.scene, ...roots]).size).toBe(4)
    const [firstMeshInstance, secondMeshInstance, otherMeshInstance] = roots.map(firstMesh)
    expect(firstMeshInstance.geometry).toBe(secondMeshInstance.geometry)
    expect(firstMeshInstance.geometry).not.toBe(otherMeshInstance.geometry)
    expect(firstMeshInstance.geometry).not.toBe(firstMesh(cached.scene).geometry)
    expect(firstMeshInstance.castShadow).toBe(true)
    expect(firstMeshInstance.receiveShadow).toBe(true)
    expect(new THREE.Box3().setFromObject(first).min.y).toBeCloseTo(testProp.elevationMm / 1000)
    const disposeOwned = vi.spyOn(firstMeshInstance.geometry, 'dispose')
    const disposeOther = vi.spyOn(otherMeshInstance.geometry, 'dispose')
    tracker.disposeAll()
    expect(disposeOwned).toHaveBeenCalledOnce()
    expect(disposeOther).not.toHaveBeenCalled()
  })

  it('upgrades a Tier B fallback and retains its prop glow', async () => {
    const cached = await parseModel(await modelBytes('crate.glb'))
    stubBrowser(vi.fn().mockResolvedValue(Response.json(manifest)))
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(cached)
    const glow = { color: '#ee9e58', radiusMm: 1700, intensity: 0.8, flicker: 0.11 }
    const node = buildPropNode({ ...testProp, glow }, view(), fixturePack(), newTracker(), 'balanced')
    expect(node.userData.entity.tier).toBe('B')
    const light = node.children.find(child => child instanceof THREE.PointLight)!
    expect(light).toBeInstanceOf(THREE.PointLight)
    await vi.waitFor(() => expect(node.userData.entity.tier).toBe('A'))
    expect(node.getObjectByName('box-volume')).toBeUndefined()
    expect(light.parent).toBe(node)
    expect(light.intensity).toBe(glow.intensity)
    expect(light.userData.flicker).toBe(glow.flicker)
  })
})
