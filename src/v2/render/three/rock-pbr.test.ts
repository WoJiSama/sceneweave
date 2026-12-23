import { crc32, deflateSync } from 'node:zlib'
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResourceTracker } from './resource-tracker.js'

const trackers: ResourceTracker[] = []
function tracker() {
  const owner = new ResourceTracker()
  trackers.push(owner)
  return owner
}

afterEach(() => {
  for (const owner of trackers.splice(0)) owner.disposeAll()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function loader() {
  vi.resetModules()
  return import('./rock-pbr.js')
}

function pixel(x: number, y: number) {
  return [(x + y + 5) % 256, (x + 2 * y + 99) % 256, (7 * x + y + 231) % 256, x % 2 ? 197 : 0]
}

function controlsPng() {
  function chunk(type: string, data: Uint8Array) {
    const bytes = Buffer.alloc(data.length + 12)
    bytes.writeUInt32BE(data.length)
    bytes.write(type, 4, 'ascii')
    bytes.set(data, 8)
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
    return bytes
  }
  const size = 512, stride = size * 4
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size)
  header.writeUInt32BE(size, 4)
  header.set([8, 6], 8)
  const scanlines = new Uint8Array((stride + 1) * size)
  let previous = new Uint8Array(stride)
  for (let y = 0; y < size; y++) {
    const filter = y % 5, offset = y * (stride + 1)
    scanlines[offset] = filter
    const row = new Uint8Array(stride)
    for (let x = 0; x < size; x++) row.set(pixel(x, y), x * 4)
    for (let x = 0; x < stride; x++) {
      const a = x < 4 ? 0 : row[x - 4], b = previous[x], c = x < 4 ? 0 : previous[x - 4]
      const candidates = [a, b, c]
      const prediction = a + b - c
      const paeth = candidates.reduce((best, next) => Math.abs(next - prediction) < Math.abs(best - prediction) ? next : best)
      const filters = [0, a, b, Math.floor((a + b) / 2), paeth]
      scanlines[offset + x + 1] = row[x] - filters[filter]
    }
    previous = row
  }
  const compressed = deflateSync(scanlines)
  const mid = Math.floor(compressed.length / 2)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', compressed.subarray(0, mid)),
    chunk('IDAT', compressed.subarray(mid)), chunk('IEND', new Uint8Array())])
}

const png = controlsPng()
const rgba = new Uint8ClampedArray(1024 * 1024 * 4)
rgba.set([34, 203, 240, 255, 191, 66, 201, 255])
rgba.set([117, 158, 237, 255], rgba.length - 4)
const bitmap = () => ({ width: 1024, height: 1024, close: vi.fn() })
type Bitmap = ReturnType<typeof bitmap>

function browser(materials: object | undefined = {}, decode?: (file: string) => Bitmap | Promise<Bitmap>) {
  const images: Bitmap[] = []
  const canvases: { width: number; height: number }[] = []
  const fetch = vi.fn(async (url: string, _options?: RequestInit) => {
    const name = url.split('/').at(-1)!
    if (name === 'manifest.json') return materials ? Response.json({ version: 1, materials }) : new Response(null, { status: 404 })
    if (name.endsWith('.png')) return new Response(new Uint8Array(png))
    return new Response(name)
  })
  const createImageBitmap = vi.fn(async (blob: Blob, _options: ImageBitmapOptions) => {
    const image = decode ? await decode(await blob.text()) : bitmap()
    images.push(image)
    return image
  })
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('createImageBitmap', createImageBitmap)
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) { canvases.push(this) }
    getContext() { return { drawImage() {}, getImageData: () => ({ data: rgba }) } }
  })
  return { fetch, createImageBitmap, images, canvases }
}

describe('rock material leases', () => {
  it('loads lazily from the deployment base and swaps the same uniform handles using the manifest', async () => {
    vi.stubEnv('BASE_URL', '/sceneweave/')
    const address = '/sceneweave/assets/materials/rock/'
    const { fetch, images, createImageBitmap, canvases } = browser()
    try {
      const rock = await loader()
      const entry = { ...rock.ROCK_PBR_DEFAULTS.granite, albedoFile: 'granite-v2.webp',
        albedoMeanLinear: [.41, .46, .5], macroMeters: [11, 10], normalStrength: .66 }
      fetch.mockImplementationOnce(async () => Response.json({ version: 1, materials: { granite: entry } }))
      const owner = tracker()
      await rock.preloadRockPbrLithologies([], owner)
      expect(fetch).not.toHaveBeenCalled()
      const lease = rock.acquireRockPbrLease('granite', owner)
      const { swRockReady, swRockNormalXY, swRockAlbedo, swRockControls, swRockMean, swRockScale } = lease.uniforms
      const fallback = swRockAlbedo.value
      expect(swRockReady.value).toBe(0)
      expect(rock.rockPbrGpuBytes(owner)).toBe(10)
      const disposal = vi.spyOn(fallback, 'dispose')
      await rock.awaitRockPbrReady(owner)
      expect(lease.isReady()).toBe(true)
      expect(lease.uniforms.swRockReady).toBe(swRockReady)
      expect(lease.uniforms.swRockNormalXY).toBe(swRockNormalXY)
      expect(swRockReady.value).toBe(1)
      expect(swRockMean.value.toArray()).toEqual(entry.albedoMeanLinear)
      expect(swRockScale.value.toArray().slice(0, 2)).toEqual(entry.macroMeters)
      expect(lease.normalStrength).toBe(.66)
      expect(disposal).toHaveBeenCalledOnce()
      expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual(
        ['manifest.json', 'granite-v2.webp', 'granite-normal.webp', 'granite-controls.png'].map(file => address + file).sort())
      expect(swRockAlbedo.value).toMatchObject({ colorSpace: THREE.SRGBColorSpace, internalFormat: 'SRGB8_ALPHA8',
        wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, minFilter: THREE.LinearMipmapLinearFilter,
        generateMipmaps: true, anisotropy: 4 })
      expect(swRockNormalXY.value).toMatchObject({ format: THREE.RGFormat, internalFormat: 'RG8', colorSpace: THREE.NoColorSpace,
        type: THREE.UnsignedByteType, unpackAlignment: 1, generateMipmaps: true })
      const normal = (swRockNormalXY.value as THREE.DataTexture).image.data as Uint8Array
      expect(normal.byteLength).toBe(1024 * 1024 * 2)
      expect([...normal.slice(0, 4), ...normal.slice(-2)]).toEqual([34, 203, 191, 66, 117, 158])
      expect(swRockControls.value).toMatchObject({ format: THREE.RGBAFormat, internalFormat: 'RGBA8', colorSpace: THREE.NoColorSpace,
        flipY: false, premultiplyAlpha: false, generateMipmaps: true })
      const controls = (swRockControls.value as THREE.DataTexture).image.data as Uint8Array
      for (const y of [0, 1, 2, 3, 4, 511]) {
        for (const x of [0, 1, 22, 511]) {
          const start = (y * 512 + x) * 4
          expect([...controls.subarray(start, start + 4)]).toEqual(pixel(x, y))
        }
      }
      expect(createImageBitmap.mock.calls.every(([, options]) =>
        options.premultiplyAlpha === 'none' && options.colorSpaceConversion === 'none')).toBe(true)
      expect(canvases).toEqual([expect.objectContaining({ width: 0, height: 0 })])
      expect(images.map(image => image.close.mock.calls.length).sort()).toEqual([0, 1])
      expect(rock.rockPbrGpuBytes(owner)).toBe(9_786_706)
      owner.disposeAll()
      expect(images.map(image => image.close.mock.calls.length)).toEqual([1, 1])
    } finally { vi.unstubAllEnvs() }
  })

  it('shares each family across overlapping trackers and releases the GPU texture at the last owner', async () => {
    const { fetch } = browser()
    const rock = await loader()
    const resident = tracker()
    const sandstone = rock.acquireRockPbrLease('sandstone', resident)
    expect(rock.acquireRockPbrLease('sandstone', resident)).toBe(sandstone)
    const sibling = tracker()
    const overlap = rock.acquireRockPbrLease('sandstone', sibling)
    await rock.preloadRockPbrLithologies(['granite', 'basalt', 'sandstone', 'basalt'], resident)
    expect(await overlap.readyPromise).toBe(true)
    expect(overlap.uniforms.swRockNormalXY.value).toBe(sandstone.uniforms.swRockNormalXY.value)
    expect(fetch).toHaveBeenCalledTimes(10)
    expect(rock.rockPbrGpuBytes(resident)).toBe(29_360_118)
    expect(rock.rockPbrGpuBytesForTrackers([resident, sibling])).toBeLessThanOrEqual(28 * 1024 ** 2)
    const maps = rock.collectRockCustomTextures(resident)
    const disposals = maps.map(map => vi.spyOn(map, 'dispose'))
    for (let i = 0; i < 10; i++) {
      const view = tracker()
      expect(rock.acquireRockPbrLease(i % 2 ? 'granite' : 'basalt', view).isReady()).toBe(true)
      view.disposeAll()
      expect(rock.rockPbrGpuBytes(view)).toBe(0)
    }
    expect(fetch).toHaveBeenCalledTimes(10)
    sibling.disposeAll()
    expect(disposals.every(spy => spy.mock.calls.length === 0)).toBe(true)
    resident.disposeAll()
    expect(disposals.every(spy => spy.mock.calls.length === 1)).toBe(true)
    expect(rock.rockPbrGpuBytes(resident)).toBe(0)
  })

  it('ignores a late bitmap once its final owner retires, including when a new owner asks for the same family', async () => {
    let finish!: (result: Bitmap) => void
    const delayed = new Promise<Bitmap>(resolve => { finish = resolve })
    let albedos = 0
    const { fetch, createImageBitmap } = browser({}, url => url.endsWith('-albedo.webp') && ++albedos === 1 ? delayed : bitmap())
    const rock = await loader()
    const old = tracker()
    const lease = rock.acquireRockPbrLease('basalt', old)
    await vi.waitFor(() => expect(createImageBitmap).toHaveBeenCalledTimes(2))
    const retire = old.beginDisposal()
    expect(await lease.readyPromise).toBe(false)
    expect(rock.collectRockCustomTextures(old)).toEqual([])
    const next = rock.acquireRockPbrLease('basalt', tracker())
    expect(await next.readyPromise).toBe(true)
    const late = bitmap()
    finish(late)
    await vi.waitFor(() => expect(late.close).toHaveBeenCalledOnce())
    expect(lease.uniforms.swRockReady.value).toBe(0)
    expect(next.uniforms.swRockAlbedo.value.image).not.toBe(late)
    expect(fetch.mock.calls.filter(([url]) => url.endsWith('manifest.json'))).toHaveLength(1)
    while (!retire.next().done) { /* Complete the normal deferred disposal. */ }
  })

  it('leaves shared decoding active when just one of two pending owners retires', async () => {
    let finish!: (result: Bitmap) => void
    const delayed = new Promise<Bitmap>(resolve => { finish = resolve })
    const { fetch, createImageBitmap } = browser({}, url => url.endsWith('-albedo.webp') ? delayed : bitmap())
    const rock = await loader()
    const a = tracker(), b = tracker()
    const retired = rock.acquireRockPbrLease('basalt', a), retained = rock.acquireRockPbrLease('basalt', b)
    await vi.waitFor(() => expect(createImageBitmap).toHaveBeenCalledTimes(2))
    a.disposeAll()
    expect(await retired.readyPromise).toBe(false)
    const image = bitmap()
    finish(image)
    expect(await retained.readyPromise).toBe(true)
    expect(retained.uniforms.swRockAlbedo.value.image).toBe(image)
    expect(fetch).toHaveBeenCalledTimes(4)
    expect(image.close).not.toHaveBeenCalled()
  })

  it('waits for the family selected by a decoded authored palette', async () => {
    let decode!: (result: Bitmap) => void, resolvePalette!: () => void
    const bitmapDecoded = new Promise<Bitmap>(resolve => { decode = resolve })
    const paletteDecoded = new Promise<void>(resolve => { resolvePalette = resolve })
    const { fetch, createImageBitmap } = browser({}, url => url.endsWith('-albedo.webp') ? bitmapDecoded : bitmap())
    const rock = await loader()
    const { registerRockPreparation } = await import('./rock-pbr-resources.js')
    const owner = tracker()
    registerRockPreparation(owner, paletteDecoded.then(() => { rock.acquireRockPbrLease('basalt', owner) }))
    const ready = vi.fn()
    const barrier = rock.awaitRockPbrReady(owner).then(ready)
    expect(fetch).not.toHaveBeenCalled()
    resolvePalette()
    await vi.waitFor(() => expect(createImageBitmap).toHaveBeenCalledTimes(2))
    expect(fetch.mock.calls.map(([url]) => url.split('/').at(-1)).sort())
      .toEqual(['basalt-albedo.webp', 'basalt-controls.png', 'basalt-normal.webp', 'manifest.json'])
    expect(ready).not.toHaveBeenCalled()
    decode(bitmap())
    await barrier
    expect(ready).toHaveBeenCalledOnce()
  })

  it('falls back to the default manifest and handles 404, timeout and headless decoding', async () => {
    vi.useFakeTimers()
    const { fetch } = browser()
    fetch.mockResolvedValueOnce(new Response(null, { status: 404 }))
    fetch.mockImplementation((url) => url.includes('granite') ? new Promise<Response>(() => {}) :
      Promise.resolve(new Response(null, { status: 404 })))
    const rock = await loader()
    const owner = tracker()
    const missing = rock.acquireRockPbrLease('sandstone', owner)
    const slow = rock.acquireRockPbrLease('granite', owner)
    await vi.advanceTimersByTimeAsync(8_000)
    expect(await missing.readyPromise).toBe(false)
    expect(await slow.readyPromise).toBe(false)
    await rock.awaitRockPbrReady(owner)
    expect(rock.rockPbrDiagnostics().get('manifest')).toMatch(/404/)
    expect(rock.rockPbrDiagnostics().get('sandstone')).toMatch(/sandstone.*404/)
    expect(rock.rockPbrDiagnostics().get('granite')).toMatch(/timed out/)
    expect(rock.rockPbrGpuBytes(owner)).toBe(10)
    vi.stubGlobal('createImageBitmap', undefined)
    const requests = fetch.mock.calls.length
    expect(await rock.acquireRockPbrLease('basalt', tracker()).readyPromise).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(requests)
    expect(rock.rockPbrDiagnostics().get('basalt')).toMatch(/unavailable/)
  })

  it('tracks exact array mip levels and skips the static scene library entirely', async () => {
    const { fetch } = browser()
    const rock = await loader()
    const owner = tracker()
    const texture = owner.trackTexture(new THREE.DataArrayTexture(null, 3, 5, 2))
    texture.generateMipmaps = true
    rock.registerRockCustomTexture(owner, texture)
    expect(rock.collectRockCustomTextures(owner)).toEqual([texture])
    expect(rock.rockPbrGpuBytes(owner)).toBe((3 * 5 + 1 * 2 + 1) * 4 * 2)
    const offline = ResourceTracker.buildStatic(tracker)
    expect(await rock.acquireRockPbrLease('sandstone', offline).readyPromise).toBe(false)
    expect(rock.collectRockCustomTextures(offline)).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
  })
})
