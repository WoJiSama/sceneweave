import { readFile } from 'node:fs/promises'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience } from '@sceneweave/core'
import type { EmbeddedAssetV2, PropV2 } from '@sceneweave/core'
import { createFantasyMedievalPack } from '@sceneweave/pack-fantasy-medieval'
import { buildPropNode, clearBuiltinHeroModelCache, preloadBuiltinHeroModels } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'

const coldFire: PropV2 = {
  id: 'cold-fire', floorId: 'ground', name: 'Cold fire pit', category: 'campfire', layer: 'ground',
  visibility: 'public', positionMm: { x: 17800, y: 23900 }, elevationMm: 0, rotationDeg: 0,
  volumeKind: 'flat', sizeMm: { width: 1170, depth: 1170, height: 0 }, textureAssetId: 'fire-pit-image',
}

const image: EmbeddedAssetV2 = {
  id: 'fire-pit-image', mimeType: 'image/png',
  dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=',
}

let tracker: ResourceTracker
let pack: ReturnType<typeof createFantasyMedievalPack>

function fixture(prop: PropV2, assets = [image]) {
  tracker = new ResourceTracker()
  pack = createFantasyMedievalPack()
  const doc = createBlankWorld({ widthMm: 44000, heightMm: 34000 })
  doc.props = [prop]
  doc.assets = Object.fromEntries(assets.map(asset => [asset.id, asset]))
  return filterWorldForAudience(doc, 'player')
}

function stubTextureLoader() {
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) })
  const texture = new THREE.Texture<HTMLImageElement>()
  vi.spyOn(THREE.TextureLoader.prototype, 'load').mockReturnValue(texture)
  return texture
}

afterEach(() => {
  tracker?.disposeAll()
  pack?.disposeTextures()
  clearBuiltinHeroModelCache()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('flat prop representations', () => {
  it.each([
    { name: 'the cold fire pit', prop: coldFire },
    { name: 'a legacy ground decoration', prop: { ...coldFire, volumeKind: 'box' } },
    { name: 'a zero-height decoration on the object layer', prop: { ...coldFire, layer: 'object', isDecoration: true, volumeKind: undefined } },
    { name: 'an explicit flat prop with a nominal height', prop: { ...coldFire, layer: 'object', sizeMm: { ...coldFire.sizeMm, height: 250 } } },
  ] satisfies { name: string; prop: PropV2 }[])('draws $name as a transparent horizontal decal without pack lights', ({ prop }) => {
    const texture = stubTextureLoader()
    const view = fixture(prop)
    const build = vi.spyOn(pack, 'buildProp')
    const addLight = vi.fn()
    const node = buildPropNode(view.props[0], view, pack, tracker, 'high', addLight)
    const decal = node.getObjectByName('ground-decal') as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
    expect(decal).toBeInstanceOf(THREE.Mesh)
    expect(decal.geometry.parameters).toMatchObject({ width: 1.17, height: 1.17 })
    expect(decal.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([17.8, expect.closeTo(0.012), 23.9])
    expect(decal.rotation.x).toBeCloseTo(-Math.PI / 2)
    expect(decal.material).toMatchObject({ map: texture, transparent: true, depthWrite: false, polygonOffset: true })
    expect(decal.material.alphaTest).toBeGreaterThan(0)
    expect(decal.castShadow).toBe(false)
    expect(texture.colorSpace).toBe(THREE.SRGBColorSpace)
    expect(node.userData.entity.tier).toBe('C')
    expect(node.userData.animators).toEqual([])
    expect(build).not.toHaveBeenCalled()
    expect(addLight).not.toHaveBeenCalled()
  })

  it('keeps the same surface clearance at a small footprint scale', () => {
    stubTextureLoader()
    const view = fixture({ ...coldFire, scale: 0.25, elevationMm: 3000 })
    const node = buildPropNode(view.props[0], view, pack, tracker, 'balanced')
    const decal = node.getObjectByName('ground-decal')!
    expect(decal.getWorldPosition(new THREE.Vector3()).y).toBeCloseTo(3.012, 5)
  })

  it('reflects the local depth axis of a player-visible prop without changing its occupied size', () => {
    stubTextureLoader()
    const view = fixture({ ...coldFire, mirrored: true, rotationDeg: 90, scale: 1.5 })
    const node = buildPropNode(view.props[0], view, pack, tracker, 'high')
    expect(node.scale.toArray()).toEqual([1.5, 1.5, -1.5])
    expect(node.userData.footprintM).toEqual([1.17 * 1.5, 1.17 * 1.5])
    expect(node.localToWorld(new THREE.Vector3(0, 0, 1)).toArray()).toEqual([19.3, 0, 23.9])
    expect(node.matrixWorld.determinant()).toBeLessThan(0)
  })

  it.each([
    { name: 'an explicit flat prop', height: 250, volumeKind: 'flat' },
    { name: 'a zero-height ground prop', height: 0, volumeKind: undefined },
  ] as const)('shows a tinted plane for $name without starting a built-in model load', async ({ height, volumeKind }) => {
    const fetch = vi.fn().mockResolvedValue({ ok: false })
    vi.stubGlobal('document', {})
    vi.stubGlobal('fetch', fetch)
    const view = fixture({
      ...coldFire, category: 'crate', volumeKind, sizeMm: { ...coldFire.sizeMm, height },
      textureAssetId: undefined, tint: '#aa6622',
    }, [])
    await preloadBuiltinHeroModels(view, pack)
    const node = buildPropNode(view.props[0], view, pack, tracker, 'high')
    const decal = node.getObjectByName('ground-decal') as THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
    expect(decal).toBeInstanceOf(THREE.Mesh)
    expect(decal.material.color.getHexString()).toBe('aa6622')
    expect(decal.material.map).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'ground-decal', tier: 'C', overrides: { textureAssetId: undefined, volumeKind: undefined } },
    { name: 'box-volume', tier: 'B', overrides: { textureAssetId: undefined, volumeKind: 'box' } },
    { name: 'standee-card', tier: 'C', overrides: { layer: 'object', volumeKind: undefined } },
  ] satisfies { name: string; tier: string; overrides: Partial<PropV2> }[])('uses a $name for a zero-height campfire without pack lights', ({ name, tier, overrides }) => {
    stubTextureLoader()
    const view = fixture({ ...coldFire, ...overrides })
    const build = vi.spyOn(pack, 'buildProp')
    const addLight = vi.fn()
    const node = buildPropNode(view.props[0], view, pack, tracker, 'high', addLight)
    expect(node.getObjectByName(name)).toBeInstanceOf(THREE.Mesh)
    expect(node.userData.entity.tier).toBe(tier)
    expect(node.userData.animators).toEqual([])
    expect(build).not.toHaveBeenCalled()
    expect(addLight).not.toHaveBeenCalled()
  })

  it('still uses the pack model for a textured ground prop with positive height', () => {
    stubTextureLoader()
    const view = fixture({ ...coldFire, volumeKind: undefined, sizeMm: { ...coldFire.sizeMm, height: 500 } })
    const addLight = vi.fn()
    const node = buildPropNode(view.props[0], view, pack, tracker, 'high', addLight)
    expect(node.getObjectByName('fantasy-medieval/campfire')).toBeDefined()
    expect(node.userData.entity.tier).toBe('A')
    expect(addLight).toHaveBeenCalled()
  })

  it('loads an explicit embedded GLB even when the prop is flat and has a texture', async () => {
    vi.stubGlobal('ProgressEvent', Event)
    const bytes = await readFile(new URL('../../../../public/assets/models/crate.glb', import.meta.url))
    const model: EmbeddedAssetV2 = { id: 'model', mimeType: 'model/gltf-binary', dataUrl: `data:model/gltf-binary;base64,${bytes.toString('base64')}` }
    const view = fixture({ ...coldFire, modelAssetId: model.id }, [image, model])
    const node = buildPropNode(view.props[0], view, pack, tracker, 'high')
    expect(node.getObjectByName('glb-loading-placeholder')).toBeDefined()
    await vi.waitFor(() => expect(node.getObjectByName('glb-loading-placeholder')).toBeUndefined())
    expect(node.userData.entity.tier).toBe('A')
    expect(node.getObjectByName('ground-decal')).toBeUndefined()
  })

  it('uses the texture-backed decal when an embedded GLB fails to load', async () => {
    stubTextureLoader()
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockRejectedValue(new Error('Cannot load GLB'))
    const model: EmbeddedAssetV2 = { id: 'model', mimeType: 'model/gltf-binary', dataUrl: 'data:model/gltf-binary;base64,AAAA' }
    const view = fixture({ ...coldFire, volumeKind: 'box', modelAssetId: model.id }, [image, model])
    const node = buildPropNode(view.props[0], view, pack, tracker, 'high')
    await vi.waitFor(() => expect(node.getObjectByName('ground-decal')).toBeInstanceOf(THREE.Mesh))
    expect(node.getObjectByName('glb-loading-placeholder')).toBeUndefined()
    expect(node.userData.entity.tier).toBe('C')
  })
})
