import { readFile } from 'node:fs/promises'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PropV2, WorldViewV2 } from '@sceneweave/core'
import { RENDER_PRESETS, resolveRenderFeatures, weatheringStrength } from '@sceneweave/core'
import type { ThreeThemePack } from './architecture.js'
import {
  applyPropRenderFeatures, buildPropNode, clearBuiltinHeroModelCache, clonePackAssetScene, loadPackAssetScene, preloadBuiltinHeroModels,
  resolveBuiltinHeroModelUrl, setInstalledAssetPacksForTesting,
} from './prop-adapter.js'
import type { HeroModelManifest } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { StaticPropBatches } from './static-prop-batches.js'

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
  it('uses a stable procedural fallback for editing and retains full export tessellation', () => {
    const qualities: string[] = []
    const pack = fixturePack((_library, _prop, context) => {
      qualities.push(context.quality)
      return null
    })
    for (const features of [RENDER_PRESETS.high, RENDER_PRESETS.draft, undefined]) {
      buildPropNode(testProp, view(), pack, newTracker(), features === RENDER_PRESETS.draft ? 'balanced' : 'high',
        undefined, undefined, undefined, undefined, undefined, features)
    }
    expect(qualities).toEqual(['balanced', 'balanced', 'high'])
  })

  it('defers automatic detail on draft, rejects a late downgrade, and restores the same fallback root', async () => {
    const cached = await parseModel(await modelBytes('crate.glb'))
    const fetch = vi.fn().mockResolvedValue(Response.json(manifest))
    stubBrowser(fetch)
    let finishLoad!: (gltf: GLTF) => void
    const loading = new Promise<GLTF>(resolve => { finishLoad = resolve })
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockReturnValue(loading)
    const pack = fixturePack(() => {
      const body = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
      body.name = 'draft-crate'
      body.castShadow = true
      return { object: body, castShadow: false, animators: [vi.fn()] }
    })
    const tracker = newTracker()
    const scene = view('cyberpunk-industrial')
    const draft = resolveRenderFeatures({ preset: 'draft', overrides: { detail: { rockDetail: 'full' } } })
    const high = resolveRenderFeatures({ preset: 'high', overrides: { detail: { rockDetail: 'basic' } } })
    await preloadBuiltinHeroModels({ ...scene, props: [testProp] }, pack, undefined, undefined, draft)
    const node = buildPropNode(testProp, scene, pack, tracker, 'balanced',
      undefined, undefined, undefined, undefined, undefined, draft)
    const fallback = node.getObjectByName('draft-crate')
    expect(fallback?.parent).toBe(node)
    expect(fetch).not.toHaveBeenCalled()
    const position = node.position.clone()
    const animators = node.userData.animators
    applyPropRenderFeatures([node], high)
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
    applyPropRenderFeatures([node], draft)
    finishLoad(cached)
    await vi.waitFor(() => expect(tracker.installingModels).toBe(false))
    expect(node.getObjectByName('hero-crate')).toBeUndefined()

    applyPropRenderFeatures([node], RENDER_PRESETS.high)
    await vi.waitFor(() => expect(node.getObjectByName('hero-crate')).toBeDefined())
    const detail = node.getObjectByName('hero-crate')!
    expect(firstMesh(detail).castShadow).toBe(false)
    expect(node.userData.animators).toEqual([])
    applyPropRenderFeatures([node], RENDER_PRESETS.draft)
    expect(node.getObjectByName('draft-crate')).toBe(fallback)
    expect(node.userData.animators).toBe(animators)
    expect(node.position).toEqual(position)
    applyPropRenderFeatures([node], RENDER_PRESETS.high)
    expect(node.getObjectByName('hero-crate')).toBe(detail)
    expect(load).toHaveBeenCalledOnce()
  })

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
    ['watch-table', 'fantasy-medieval', null],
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
  it('shares identical decoded pack images before warm-up without sharing texture state or disposal', async () => {
    class Bitmap { close = vi.fn() }
    vi.stubGlobal('ImageBitmap', Bitmap)
    const image = new Bitmap()
    const source = (bitmap: Bitmap) => {
      const map = new THREE.Texture(bitmap as unknown as ImageBitmap)
      return new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map }))
    }
    const meshes = [source(image), source(image), source(new Bitmap())]
    const models = meshes.map(mesh => new THREE.Group().add(mesh))
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(async url =>
      ({ scene: models[Number(url)] }) as GLTF)
    await Promise.all(['0', '1', '2', '1'].map(loadPackAssetScene))
    expect(load).toHaveBeenCalledTimes(3)
    expect(meshes[0].material.map!.source).toBe(meshes[1].material.map!.source)
    expect(meshes[2].material.map!.source).not.toBe(meshes[1].material.map!.source)
    const original = meshes[0].material.map!
    original.needsUpdate = true
    const revision = original.source.version
    const owners = [newTracker(), newTracker()]
    const [a, b] = owners.map((owner, i) => {
      const copy = owner.trackObject(clonePackAssetScene(models[i], owner))
      return (firstMesh(copy).material as THREE.MeshStandardMaterial).map!
    })
    a.wrapS = THREE.RepeatWrapping
    a.colorSpace = THREE.SRGBColorSpace
    expect(a.source).toBe(b.source)
    expect(a.source.version).toBe(revision)
    expect(a.version).toBeGreaterThan(0)
    expect(b.version).toBeGreaterThan(0)
    a.needsUpdate = true
    expect(original.source.version).toBe(revision + 1)
    expect(b.source.version).toBe(revision + 1)
    expect(b.wrapS).not.toBe(a.wrapS)
    expect(b.colorSpace).not.toBe(a.colorSpace)
    const retire = vi.spyOn(b, 'dispose')
    owners[0].disposeAll()
    expect(retire).not.toHaveBeenCalled()
    owners[1].disposeAll()
    expect(retire).toHaveBeenCalledTimes(1)
    expect(image.close).not.toHaveBeenCalled()
    for (const mesh of meshes) { mesh.geometry.dispose(); mesh.material.map!.dispose(); mesh.material.dispose() }
  })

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

  it('keeps seeded and unseeded recipes and their animations when the effective pack rejects cached models', async () => {
    const loaded = await parseModel(await modelBytes('crate.glb'))
    stubBrowser(vi.fn().mockResolvedValue(Response.json(manifest)))
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(loaded)
    const animate = vi.fn()
    const blocked = {
      ...fixturePack(() => ({ object: new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()), animators: [animate] })),
      id: 'blocked-pack',
      canUseCachedModel: () => false,
    }
    const pack = { ...fixturePack(), canUseCachedModel: () => true }
    const packs = new Map([[blocked.id, blocked]])
    const assets = view()
    const tracker = newTracker()
    const build = (modelSeed?: number) => buildPropNode({ ...testProp, packId: blocked.id, modelSeed },
      assets, pack, tracker, 'balanced', undefined, undefined, undefined, undefined, packs)
    const cold = [build(0), build()]
    const allowed = buildPropNode(testProp, assets, pack, tracker, 'balanced')
    await vi.waitFor(() => expect(allowed.getObjectByName('hero-crate')).toBeDefined())
    const warm = [build(0), build()]
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(load).toHaveBeenCalledOnce()
    for (const node of [...cold, ...warm]) {
      expect(node.getObjectByName('hero-crate')).toBeUndefined()
      expect(node.userData.animators).toEqual([animate])
    }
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

  it('warms one model per eligible category without fetching other assets or building temporary meshes', async () => {
    const loaded = await parseModel(await modelBytes('crate.glb'))
    const fetch = vi.fn().mockResolvedValue(Response.json(manifest))
    stubBrowser(fetch)
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(loaded)
    const recipe = vi.fn(() => null)
    const scene = view()
    scene.props = [testProp, { ...testProp, id: 'next' },
      { ...testProp, id: 'personal', category: 'stool', modelAssetId: 'personal' },
      { ...testProp, id: 'painted', category: 'bed', textureAssetId: 'paint' },
      { ...testProp, id: 'glowing', category: 'lantern' }]
    const pack = { ...fixturePack(recipe), canUseCachedModel: (prop: PropV2) => prop.category !== 'lantern' }
    await preloadBuiltinHeroModels(scene, fixturePack())
    expect(fetch).not.toHaveBeenCalled()
    await Promise.all([preloadBuiltinHeroModels(scene, pack), preloadBuiltinHeroModels(scene, pack)])
    expect(fetch).toHaveBeenCalledExactlyOnceWith(assetBase + 'manifest.json')
    expect(load).toHaveBeenCalledExactlyOnceWith(assetBase + 'crate.glb')
    expect(buildPropNode(testProp, scene, pack, newTracker(), 'high').getObjectByName('hero-crate')).toBeDefined()
    expect(recipe).not.toHaveBeenCalled()
  })

  it('uses a ready static model on remount only with pack consent and isolated GPU resources', async () => {
    const loaded = await parseModel(await modelBytes('crate.glb'))
    stubBrowser(vi.fn().mockResolvedValue(Response.json(manifest)))
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(loaded)
    const recipe = vi.fn(() => null)
    const pack = { ...fixturePack(recipe), canUseCachedModel: () => true }
    const firstView = newTracker()
    const first = buildPropNode(testProp, view(), pack, firstView, 'high')
    await vi.waitFor(() => expect(first.getObjectByName('hero-crate')).toBeDefined())
    const original = firstMesh(first.getObjectByName('hero-crate')!)
    const warm = buildPropNode({ ...testProp, isDecoration: true, glow: { color: '#ff8536', intensity: 1, radiusMm: 4000 } },
      view(), pack, newTracker(), 'balanced')
    const reused = firstMesh(warm.getObjectByName('hero-crate')!)
    expect(recipe).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledTimes(1)
    expect(reused.geometry).not.toBe(original.geometry)
    expect(reused.castShadow).toBe(false)
    expect(warm.getObjectByProperty('isPointLight', true)).toBeDefined()
    const release = vi.spyOn(reused.geometry, 'dispose')
    firstView.disposeAll()
    expect(release).not.toHaveBeenCalled()
    buildPropNode(testProp, view(), fixturePack(recipe), newTracker(), 'balanced')
    expect(recipe).toHaveBeenCalledTimes(2)
    clearBuiltinHeroModelCache()
    expect(buildPropNode(testProp, view(), pack, newTracker(), 'balanced').getObjectByName('hero-crate')).toBeUndefined()
    expect(recipe).toHaveBeenCalledTimes(3)
  })

  it('preloads each effective pack and category and selects its GLB for cold and ready instances', async () => {
    const main = { ...fixturePack(), id: 'main-pack', canUseCachedModel: () => true }
    const foreign = { ...fixturePack(), id: 'foreign-pack', canUseCachedModel: () => true }
    const packs = new Map([[foreign.id, foreign]])
    const mixedManifest = {
      ...manifest,
      models: [main, foreign].map(pack => ({
        ...manifest.models.find(model => model.category === 'crate')!,
        id: `${pack.id}-crate`, file: `${pack.id}.glb`, packIds: [pack.id],
      })),
    }
    const [mainModel, foreignModel] = await Promise.all([
      parseModel(await modelBytes('crate.glb')), parseModel(await modelBytes('barrel.glb')),
    ])
    stubBrowser(vi.fn().mockResolvedValue(Response.json(mixedManifest)))
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(async url =>
      url === assetBase + 'foreign-pack.glb' ? foreignModel : mainModel)
    const sceneView = view(main.id)
    const foreignProp = { ...testProp, id: 'foreign', packId: foreign.id, modelSeed: 0 }
    sceneView.props = [testProp, foreignProp, { ...foreignProp, id: 'duplicate' }]
    const tracker = newTracker()
    const build = (prop: PropV2) => buildPropNode(prop, sceneView, main, tracker, 'balanced',
      undefined, undefined, undefined, undefined, packs)
    const cold = build(foreignProp)
    await preloadBuiltinHeroModels(sceneView, main, packs)
    await vi.waitFor(() => expect(cold.getObjectByName('hero-barrel')).toBeDefined())
    expect(build(testProp).getObjectByName('hero-crate')).toBeDefined()
    expect(build(foreignProp).getObjectByName('hero-barrel')).toBeDefined()
    expect(load.mock.calls.map(([url]) => url).sort()).toEqual([
      assetBase + 'foreign-pack.glb', assetBase + 'main-pack.glb',
    ])
  })

  it('preloads an eligible foreign pack even when the primary pack rejects cached models', async () => {
    const loaded = await parseModel(await modelBytes('crate.glb'))
    const foreign = { ...fixturePack(), id: 'eligible-pack', canUseCachedModel: () => true }
    const source = manifest.models.find(model => model.category === 'crate')!
    stubBrowser(vi.fn().mockResolvedValue(Response.json({
      ...manifest, models: [{ ...source, packIds: [foreign.id] }],
    })))
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(loaded)
    const sceneView = view('primary-pack')
    sceneView.props = [testProp, { ...testProp, id: 'foreign', packId: foreign.id }]
    await preloadBuiltinHeroModels(sceneView, { ...fixturePack(), canUseCachedModel: () => false },
      new Map([[foreign.id, foreign]]))
    expect(load).toHaveBeenCalledExactlyOnceWith(assetBase + 'crate.glb')
  })

  it('passes weathering to the effective recipe and isolates seeded and fallback templates by pack and level', () => {
    vi.stubGlobal('document', undefined)
    const recipe = vi.fn<ThreeThemePack['buildProp']>((_three, _prop, context) => {
      const object = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial())
      object.name = context.weatheringLevel!
      return { object }
    })
    const main: ThreeThemePack = { ...fixturePack(recipe), id: 'main-pack', canUseCachedModel: () => false, canShareSeededModel: () => true }
    const foreignRecipe = vi.fn<ThreeThemePack['buildProp']>(recipe.getMockImplementation()!)
    const foreign: ThreeThemePack = { ...main, id: 'foreign-pack', buildProp: foreignRecipe }
    const packs = new Map([[foreign.id, foreign]])
    const tracker = newTracker()
    const scope = {}
    const sceneView = view(main.id)
    const build = (packId: string, level: 'clean' | 'ruined') => {
      sceneView.environment.weathering = level
      return buildPropNode({ ...testProp, packId, modelSeed: 19 }, sceneView, main, tracker, 'balanced',
        undefined, undefined, undefined, scope, packs)
    }
    const clean = build(main.id, 'clean'), aged = build(main.id, 'ruined'), other = build(foreign.id, 'clean')
    const repeat = build(main.id, 'clean')
    expect(clean.getObjectByName('clean')).toBeDefined()
    expect(aged.getObjectByName('ruined')).toBeDefined()
    expect(other.getObjectByName('clean')).toBeDefined()
    expect(firstMesh(clean).geometry).toBe(firstMesh(repeat).geometry)
    expect(firstMesh(clean).geometry).not.toBe(firstMesh(aged).geometry)
    expect(firstMesh(clean).geometry).not.toBe(firstMesh(other).geometry)
    expect(recipe).toHaveBeenCalledTimes(2)
    expect(foreignRecipe).toHaveBeenCalledOnce()
    expect(recipe.mock.calls.map(([, , context]) => context)).toEqual([
      expect.objectContaining({ weatheringLevel: 'clean', weathering: weatheringStrength('clean'), resourceScope: scope }),
      expect.objectContaining({ weatheringLevel: 'ruined', weathering: weatheringStrength('ruined'), resourceScope: scope }),
    ])
    main.buildProp = () => null
    foreign.buildProp = () => null
    main.canShareSeededModel = () => false
    foreign.canShareSeededModel = () => false
    const fallbackClean = build(main.id, 'clean').getObjectByName('box-volume') as THREE.Mesh
    const fallbackAged = build(main.id, 'ruined').getObjectByName('box-volume') as THREE.Mesh
    const fallbackOther = build(foreign.id, 'clean').getObjectByName('box-volume') as THREE.Mesh
    expect(fallbackClean).toBeDefined()
    expect(fallbackAged.material).not.toBe(fallbackClean.material)
    expect(fallbackOther.material).not.toBe(fallbackClean.material)
    expect((build(main.id, 'clean').getObjectByName('box-volume') as THREE.Mesh).material).toBe(fallbackClean.material)
  })

  it('isolates hero materials by pack and weathering while preserving clean and protected surfaces', async () => {
    const loaded = await parseModel(await modelBytes('crate.glb'))
    const source = firstMesh(loaded.scene).material as THREE.MeshStandardMaterial
    source.color.setRGB(0.8, 0.6, 0.4)
    source.roughness = 0.5
    const protectedMaterials = [
      new THREE.MeshStandardMaterial({ color: '#8090a0', metalness: 1, roughness: 0.2 }),
      new THREE.MeshStandardMaterial({ color: '#8090a0', emissive: '#ff8800', emissiveIntensity: 2 }),
      new THREE.MeshStandardMaterial({ color: '#8090a0', transparent: true, opacity: 0.4 }),
      new THREE.MeshPhysicalMaterial({ color: '#8090a0', transmission: 1 }),
    ]
    const protectedSnapshots = protectedMaterials.map(material => material.toJSON())
    const protectedMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), protectedMaterials)
    protectedMesh.name = 'protected-surfaces'
    loaded.scene.add(protectedMesh)
    const before = source.toJSON()
    stubBrowser(vi.fn().mockResolvedValue(Response.json({
      ...manifest, models: manifest.models.map(model => ({ ...model, packIds: undefined })),
    })))
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(loaded)
    const main = { ...fixturePack(), id: 'main-pack', canUseCachedModel: () => true }
    const foreign = { ...main, id: 'foreign-pack' }
    const packs = new Map([[foreign.id, foreign]])
    const tracker = newTracker()
    const sceneView = view(main.id)
    const build = (packId: string, level: NonNullable<WorldViewV2['environment']['weathering']>, resources = tracker) => {
      sceneView.environment.weathering = level
      return buildPropNode({ ...testProp, packId, modelSeed: 19 }, sceneView, main, resources, 'balanced',
        undefined, undefined, undefined, undefined, packs)
    }
    // The universal crate is deliberately shared by both packs in the global GLB cache.
    const cold = build(main.id, 'ruined')
    await vi.waitFor(() => expect(cold.getObjectByName('hero-crate')).toBeDefined())
    const heroMesh = (node: THREE.Object3D) => firstMesh(node.getObjectByName('hero-crate')!)
    const material = (node: THREE.Object3D) => heroMesh(node).material as THREE.MeshStandardMaterial
    const states = (['clean', 'lived-in', 'weathered', 'ruined'] as const).map(level => build(main.id, level))
    const [clean, livedIn, weathered, ruined] = states.map(material)
    expect(clean.color.equals(source.color)).toBe(true)
    expect(clean.roughness).toBe(source.roughness)
    expect(new Set([clean, livedIn, weathered, ruined]).size).toBe(4)
    expect(clean.color.r).toBeGreaterThan(livedIn.color.r)
    expect(livedIn.color.r).toBeGreaterThan(weathered.color.r)
    expect(weathered.color.r).toBeGreaterThan(ruined.color.r)
    expect(clean.roughness).toBeLessThan(livedIn.roughness)
    expect(livedIn.roughness).toBeLessThan(weathered.roughness)
    expect(weathered.roughness).toBeLessThan(ruined.roughness)
    expect(material(cold)).toBe(ruined)
    expect(material(build(main.id, 'clean'))).toBe(clean)
    expect(material(build(foreign.id, 'ruined'))).not.toBe(ruined)
    expect(material(build(main.id, 'clean', newTracker())).color.equals(source.color)).toBe(true)
    expect(states.every(node => heroMesh(node).geometry === heroMesh(cold).geometry)).toBe(true)
    for (const node of [cold, ...states]) {
      const copies = (node.getObjectByName('protected-surfaces') as THREE.Mesh).material as THREE.Material[]
      copies.forEach((copy, i) => {
        expect(copy).not.toBe(protectedMaterials[i])
        expect({ ...copy.toJSON(), uuid: protectedSnapshots[i].uuid }).toEqual(protectedSnapshots[i])
      })
    }
    expect(source.toJSON()).toEqual(before)
    expect(protectedMaterials.map(material => material.toJSON())).toEqual(protectedSnapshots)
    expect(load).toHaveBeenCalledOnce()
  })

  it('shares a textured built-in batch across seeded color variations and an unseeded original', async () => {
    const loaded = await parseModel(await modelBytes('crate.glb'))
    const source = firstMesh(loaded.scene).material as THREE.MeshStandardMaterial
    const texture = new THREE.DataTexture(new Uint8Array([185, 210, 240, 255]), 1, 1)
    source.map = texture
    source.color.setRGB(0.8, 0.4, 0.2)
    stubBrowser(vi.fn().mockResolvedValue(Response.json(manifest)))
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(loaded)
    const pack = {
      ...fixturePack(),
      canUseCachedModel: () => true,
      builtinMaterialMultiplier: vi.fn((prop: PropV2, name: string) => {
        if (name === source.name) return prop.modelSeed === 0 ? [2, 0.5, 0.75] as const : [0.8, 1.3, 0.6] as const
      }),
    }
    const tracker = newTracker()
    const sceneView = view()
    sceneView.environment.weathering = 'clean'
    const cold = buildPropNode({ ...testProp, modelSeed: 0 }, sceneView, pack, tracker, 'balanced')
    expect(cold.getObjectByName('hero-crate')).toBeUndefined()
    await vi.waitFor(() => expect(cold.getObjectByName('hero-crate')).toBeDefined())
    const make = (id: string, modelSeed?: number, resources = tracker) => buildPropNode({
      ...testProp, id, modelSeed, positionMm: { x: 4000, y: -1500 },
    }, sceneView, pack, resources, 'balanced')
    const warm = make('color-5', 5), repeat = make('color-0', 0), plain = make('plain')
    expect(load).toHaveBeenCalledOnce()
    const nodes = [cold, warm, repeat, plain]
    const parts = nodes.map(node => firstMesh(node.getObjectByName('hero-crate')!))
    const [first, second, reused, original] = parts.map(part => part.material as THREE.MeshStandardMaterial)
    expect(first.color.toArray()).toEqual([1, 0.2, expect.closeTo(0.15, 6)])
    expect(second.color.toArray()).toEqual([expect.closeTo(0.64, 6), expect.closeTo(0.52, 6), 0.12])
    expect(first).toBe(reused)
    expect(parts.every(part => part.geometry === parts[0].geometry)).toBe(true)
    expect(first.map).toBe(original.map)
    expect(second.map).toBe(original.map)
    expect(original.map).not.toBe(texture)
    expect(original.color.equals(source.color)).toBe(true)
    expect(pack.builtinMaterialMultiplier.mock.calls.every(([prop]) => prop.modelSeed !== undefined)).toBe(true)

    const root = new THREE.Group().add(...nodes)
    const batches = new StaticPropBatches(root, new Map(nodes.map(node => [node.userData.entity.id, node])))
    const instance = () => batches.group.children.find(node => node instanceof THREE.InstancedMesh && node.geometry === parts[0].geometry) as THREE.InstancedMesh
    const color = new THREE.Color()
    try {
      batches.renderStable(() => {
        const batch = instance()
        expect(batch.count).toBe(4)
        expect(batch.material).toBe(original)
        expect(batches.group.children.length).toBe(cold.getObjectByName('hero-crate')!.children.length)
        for (const [i, expected] of [[1.25, 0.5, 0.75], [0.8, 1.3, 0.6], [1.25, 0.5, 0.75], [1, 1, 1]].entries()) {
          batch.getColorAt(i, color)
          expect(color.toArray()).toEqual(expected.map(Math.fround))
        }
      })
      expect(root.children).toEqual(nodes)
      expect(parts[0].material).toBe(first)
      expect(parts[1].material).toBe(second)
      root.updateMatrixWorld()
      batches.render(() => { expect(instance().count).toBe(4) })
      second.roughness = 0.24
      batches.render(() => {
        expect(instance().count).toBe(3)
        expect(parts[1].layers.mask).toBe(1)
        expect(parts[0].layers.mask).toBe(0)
      })
      expect(parts.every(part => part.layers.mask === 1)).toBe(true)
      second.roughness = original.roughness
      batches.renderStable(() => { expect(instance().count).toBe(4) })
      batches.render(() => { expect(instance().count).toBe(4) })
      second.onBeforeCompile = vi.fn()
      batches.render(() => {
        expect(instance().count).toBe(3)
        expect(parts[1].layers.mask).toBe(1)
      })

      const other = firstMesh(make('other', 0, newTracker()).getObjectByName('hero-crate')!)
      expect(other.material).not.toBe(first)
      const retire = vi.spyOn(first, 'dispose')
      const releaseBase = vi.spyOn(original, 'dispose')
      const releaseOther = vi.spyOn(other.material as THREE.Material, 'dispose')
      batches.dispose()
      tracker.disposeAll()
      expect(retire).toHaveBeenCalledOnce()
      expect(releaseBase).toHaveBeenCalledOnce()
      expect(releaseOther).not.toHaveBeenCalled()
    } finally { batches.dispose() }
  })

  it('keeps the authored material of a built-in GLB with animation clips', async () => {
    const loaded = await parseModel(await modelBytes('crate.glb'))
    loaded.animations.push(new THREE.AnimationClip('Fixture', 1))
    stubBrowser(vi.fn().mockResolvedValue(Response.json(manifest)))
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(loaded)
    const sceneView = view()
    sceneView.environment.weathering = 'clean'
    const seeded = { ...testProp, modelSeed: 19 }
    sceneView.props = [seeded]
    const pack = {
      ...fixturePack(),
      canUseCachedModel: () => true,
      builtinMaterialMultiplier: vi.fn(() => [0.3, 0.7, 0.4] as const),
    }
    await preloadBuiltinHeroModels(sceneView, pack)
    const node = buildPropNode(seeded, sceneView, pack, newTracker(), 'balanced')
    const material = firstMesh(node.getObjectByName('hero-crate')!).material as THREE.MeshStandardMaterial
    expect(material.color.equals((firstMesh(loaded.scene).material as THREE.MeshStandardMaterial).color)).toBe(true)
    expect(pack.builtinMaterialMultiplier).not.toHaveBeenCalled()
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

  it('prefers an installed per-pack overlay manifest with deterministic seeded variants and falls back cleanly', async () => {
    setInstalledAssetPacksForTesting(['fantasy-medieval'])
    const packBase = `${import.meta.env.BASE_URL}assets/packs/fantasy-medieval/`
    const overlay = {
      format: 'sceneweave-pack-assets',
      schemaVersion: 1,
      packId: 'fantasy-medieval',
      version: 'v1',
      license: 'CC0-1.0',
      attribution: 'Quaternius (CC0)',
      models: [{
        id: 'q-pine',
        category: 'pine-tree',
        file: 'models/pine-01.glb',
        variants: ['models/pine-01.glb', 'models/pine-02.glb', 'models/pine-03.glb'],
        license: 'CC0-1.0',
      }],
    }
    const fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url === packBase + 'manifest.json') return Response.json(overlay)
      if (url === assetBase + 'manifest.json') return Response.json(manifest)
      return new Response(null, { status: 404 })
    })
    stubBrowser(fetch)
    const cached = await parseModel(await modelBytes('pine-tree.glb'))
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(cached)
    const pack = { ...fixturePack(), canUseCachedModel: () => true }
    const pineA: PropV2 = { ...testProp, id: 'p1', category: 'pine-tree', modelSeed: 1 }
    const pineB: PropV2 = { ...testProp, id: 'p2', category: 'pine-tree', modelSeed: 2 }
    const pineC: PropV2 = { ...testProp, id: 'p3', category: 'pine-tree', modelSeed: 3 }
    const pineD: PropV2 = { ...testProp, id: 'p4', category: 'pine-tree', modelSeed: 7 }
    const crate: PropV2 = { ...testProp, id: 'c1', category: 'crate' }
    await preloadBuiltinHeroModels({ ...view(), props: [pineA, pineB, pineC, pineD, crate] }, pack)
    const loadedUrls = load.mock.calls.map(([url]) => url)
    expect(loadedUrls.some(url => url.startsWith(packBase + 'models/pine-'))).toBe(true)
    expect(new Set(loadedUrls.filter(url => url.startsWith(packBase))).size).toBeGreaterThan(1)
    expect(loadedUrls).toContain(assetBase + 'crate.glb')
    expect(loadedUrls).not.toContain(assetBase + 'pine-tree.glb')
  })

  it('rejects path traversal entries in per-pack overlay manifests', async () => {
    setInstalledAssetPacksForTesting(['fantasy-medieval'])
    const packBase = `${import.meta.env.BASE_URL}assets/packs/fantasy-medieval/`
    const badOverlay = {
      format: 'sceneweave-pack-assets',
      schemaVersion: 1,
      packId: 'fantasy-medieval',
      version: 'v1',
      license: 'CC0-1.0',
      attribution: 'Bad',
      models: [{ id: 'bad', category: 'crate', file: '../secret.glb', license: 'CC0-1.0' }],
    }
    stubBrowser(vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      return url === packBase + 'manifest.json' ? Response.json(badOverlay) : Response.json(manifest)
    }))
    const cached = await parseModel(await modelBytes('crate.glb'))
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(cached)
    const node = buildPropNode(testProp, view(), fixturePack(), newTracker(), 'balanced')
    await vi.waitFor(() => expect(node.userData.entity.tier).toBe('A'))
    expect(load).toHaveBeenCalledExactlyOnceWith(assetBase + 'crate.glb')
  })
})
