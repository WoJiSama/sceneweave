import * as THREE from 'three'
import { afterEach, expect, it, vi } from 'vitest'
import type { WorldViewV2 } from '@sceneweave/core'
import { clearPackSurfaceTextureCache, resolveSurfaceAssetMaterial, type ThreeThemePack } from './architecture.js'
import { makePackResolver } from './pack-context.js'
import { packBinding, stagePackLayers } from './pack-layers.js'
import { clearBuiltinHeroModelCache, setInstalledAssetPacksForTesting } from './prop-adapter.js'
import { ResourceTracker } from './resource-tracker.js'
import { loadSurfaceTexture } from './surface-image.js'

class Bitmap {
  width = 16
  height = 16
  close = vi.fn()
}

// Header for testing selection only. The actual byte decoder is stubbed.
function surface(type = 'VP8 ', width = 16) {
  const data = new Uint8Array(30)
  const view = new DataView(data.buffer)
  data.set(new TextEncoder().encode('RIFF....WEBP' + type))
  view.setUint32(4, 22, true)
  view.setUint32(16, 10, true)
  view.setUint16(26, width, true)
  view.setUint16(28, 16, true)
  return new Response(data, { headers: { 'content-type': 'image/webp' } })
}

function get(url = 'surface.webp') {
  return new Promise<THREE.Texture>((resolve, reject) => loadSurfaceTexture(THREE, url, resolve, reject))
}

afterEach(() => {
  clearPackSurfaceTextureCache()
  clearBuiltinHeroModelCache()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('supplies the same stateless loader to independent packs without touching unused themes', () => {
  const setup = vi.fn(), other = vi.fn()
  const a = { id: 'a', setSurfaceTextureLoader: setup } as unknown as ThreeThemePack
  const b = { id: 'b', setSurfaceTextureLoader: other } as unknown as ThreeThemePack
  const resolve = makePackResolver(a, new Map([[b.id, b]]))
  expect(resolve()).toBe(a)
  expect(other).not.toHaveBeenCalled()
  expect(resolve(b.id)).toBe(b)
  makePackResolver(b)
  expect(setup.mock.calls).toEqual([[loadSurfaceTexture]])
  expect(other.mock.calls).toEqual(setup.mock.calls)
})

it('keeps the original loader for PNG, JPEG and clients without bitmap support', async () => {
  const decode = vi.fn()
  vi.stubGlobal('createImageBitmap', decode)
  const load = vi.spyOn(THREE.TextureLoader.prototype, 'load').mockImplementation((_url, onLoad) => {
    const texture = new THREE.Texture<HTMLImageElement>()
    onLoad?.(texture)
    return texture
  })
  for (const url of ['alpha.png', 'profile.jpg', 'portrait.jpeg']) (await get(url)).dispose()
  vi.stubGlobal('createImageBitmap', undefined)
  const fallback = await get()
  fallback.dispose()
  expect(load).toHaveBeenCalledTimes(4)
  expect(decode).not.toHaveBeenCalled()
})

it('keeps the original row order for extended, lossless, large and failed WebP bitmap decodes', async () => {
  const decode = vi.fn().mockRejectedValue(Error('unsupported'))
  vi.stubGlobal('createImageBitmap', decode)
  const original = { width: 16, height: 16 } as HTMLImageElement
  vi.spyOn(THREE.ImageLoader.prototype, 'loadAsync').mockResolvedValue(original)
  for (const response of [surface('VP8X'), surface('VP8L'), surface('VP8 ', 4096), surface()]) {
    vi.stubGlobal('fetch', async () => response)
    const map = await get()
    expect(map.image).toBe(original)
    expect(map.flipY).toBe(true)
    map.dispose()
  }
  expect(decode).toHaveBeenCalledOnce()
})

it('reports a missing file once without retrying or publishing a partial texture', async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 404 }))
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('createImageBitmap', vi.fn())
  const failed = vi.spyOn(THREE.DefaultLoadingManager, 'itemError')
  const fallback = vi.spyOn(THREE.ImageLoader.prototype, 'loadAsync')
  await expect(get()).rejects.toBeUndefined()
  expect(fetch).toHaveBeenCalledOnce()
  expect(failed).toHaveBeenCalledOnce()
  expect(fallback).not.toHaveBeenCalled()
})

it('closes the result of a late decode when the requesting pack has been released', async () => {
  const image = new Bitmap()
  let finish!: (result: Bitmap) => void
  const pending = new Promise<Bitmap>(resolve => { finish = resolve })
  const decode = vi.fn(() => pending)
  vi.stubGlobal('fetch', async () => surface())
  vi.stubGlobal('createImageBitmap', decode)
  const ready = vi.fn(), failed = vi.fn()
  const map = loadSurfaceTexture(THREE, 'surface.webp', ready, failed)
  await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce())
  map.dispose()
  finish(image)
  await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce())
  expect(ready).not.toHaveBeenCalled()
  expect(map.image).toBeNull()
  expect(image.close).toHaveBeenCalledOnce()
})

it('keeps a decoded surface alive for other storeys and export after cache eviction', async () => {
  const image = new Bitmap()
  const decode = vi.fn(async () => image)
  vi.stubGlobal('document', {})
  vi.stubGlobal('ImageBitmap', Bitmap)
  vi.stubGlobal('createImageBitmap', decode)
  vi.stubGlobal('fetch', async (url: string) => url.endsWith('.json') ? Response.json({
    format: 'sceneweave-pack-assets', schemaVersion: 1, packId: 'fixture', version: '1',
    license: 'MIT', attribution: 'Fixture', models: [], textures: { stone: { color: 'surface.webp' } },
  }) : surface())
  setInstalledAssetPacksForTesting(['fixture'])
  const a = new ResourceTracker(), b = new ResourceTracker()
  const material = (tracker: ResourceTracker, tileSizeMm: number) => resolveSurfaceAssetMaterial(
    { color: '#ffffff', metalness: 0, roughness: 1, repeatMeters: [2, 2] },
    { source: 'pack', packId: 'fixture', surfaceKey: 'stone', tileSizeMm },
    {} as WorldViewV2, tracker, 'pure-3d')
  try {
    const one = material(a, 1000), two = material(b, 2000)
    await vi.waitFor(() => expect(two.map?.image).toBe(image))
    expect(one.map).not.toBe(two.map)
    expect(one.map?.source).toBe(two.map?.source)
    expect(one.map?.repeat.x).toBe(2)
    expect(two.map?.repeat.x).toBe(1)
    expect(decode.mock.calls).toEqual([[expect.any(Blob), {
      imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none',
    }]])
    expect(two.map).toMatchObject({ colorSpace: THREE.SRGBColorSpace, flipY: false })
    a.disposeAll()
    clearPackSurfaceTextureCache()
    expect(image.close).not.toHaveBeenCalled()
    expect(two.map?.image).toBe(image)
    b.disposeAll()
    expect(image.close).toHaveBeenCalledOnce()
  } finally { a.disposeAll(); b.disposeAll() }
})

it('restores the same unflipped array layers on context recreation without redecoding', async () => {
  vi.stubGlobal('ImageBitmap', Bitmap)
  vi.stubGlobal('fetch', async () => surface())
  const decode = vi.fn(async () => new Bitmap())
  vi.stubGlobal('createImageBitmap', decode)
  const owner = new THREE.Texture()
  const maps = [await get('a.webp'), await get('b.webp')]
  const materials = maps.map(normalMap => {
    normalMap.userData.staticSurface = true
    normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping
    const material = new THREE.MeshStandardMaterial({ normalMap })
    packBinding(material, owner)
    return material
  })
  const upload = vi.fn()
  const renderer = Object.assign(Object.create(THREE.WebGLRenderer.prototype) as THREE.WebGLRenderer, {
    properties: { has: () => false }, getContext: () => ({ texSubImage3D: upload, generateMipmap: vi.fn() }),
  })
  try {
    const textures = new Set(maps)
    stagePackLayers(renderer, new Set(materials), textures)
    const [array] = [...textures]
    expect([...textures]).toEqual([expect.any(THREE.DataArrayTexture)])
    expect(array.flipY).toBe(false)
    array.onUpdate!(array)
    array.onUpdate!(array)
    expect(upload.mock.calls.map(args => args.at(-1))).toEqual([...maps, ...maps].map(map => map.image))
    expect(decode).toHaveBeenCalledTimes(2)
  } finally {
    owner.dispose()
    for (const material of materials) material.dispose()
    for (const map of maps) map.dispose()
  }
})
