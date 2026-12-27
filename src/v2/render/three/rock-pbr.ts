import * as THREE from 'three'
import type { RockLithology } from '@sceneweave/terrain'
import type { ResourceTracker } from './resource-tracker.js'
import { awaitRockPreparations, registerRockPreparation, waitWithAbort } from './rock-pbr-resources.js'
import type { WorldViewV2 } from '@sceneweave/core'
import { ResourceTracker as RockResourceTracker } from './resource-tracker.js'
import type { RockPbrLease, RockPbrManifest, RockPbrManifestEntry, RockPbrUniformBundle } from './rock-pbr-types.js'

export const ROCK_PBR_ASSET_BASE = 'assets/materials/rock/'

export const ROCK_PBR_DEFAULTS: Readonly<Record<RockLithology, RockPbrManifestEntry>> = {
  sandstone: {
    lithology: 'sandstone',
    albedoFile: 'sandstone-albedo.webp',
    normalFile: 'sandstone-normal.webp',
    controlsFile: 'sandstone-controls.png',
    albedoSize: 1024,
    normalSize: 1024,
    controlsSize: 512,
    albedoMeanLinear: [0.62, 0.62, 0.62],
    macroMeters: [12.4, 11.2],
    microMeters: [3.1, 2.9],
    normalStrength: 1.0,
    bakerVersion: 1,
    seed: 104729,
  },
  basalt: {
    lithology: 'basalt',
    albedoFile: 'basalt-albedo.webp',
    normalFile: 'basalt-normal.webp',
    controlsFile: 'basalt-controls.png',
    albedoSize: 1024,
    normalSize: 1024,
    controlsSize: 512,
    albedoMeanLinear: [0.62, 0.62, 0.62],
    macroMeters: [11.3, 12.7],
    microMeters: [2.8, 3.2],
    normalStrength: 1.05,
    bakerVersion: 1,
    seed: 224737,
  },
  granite: {
    lithology: 'granite',
    albedoFile: 'granite-albedo.webp',
    normalFile: 'granite-normal.webp',
    controlsFile: 'granite-controls.png',
    albedoSize: 1024,
    normalSize: 1024,
    controlsSize: 512,
    albedoMeanLinear: [0.62, 0.62, 0.62],
    macroMeters: [13.1, 10.9],
    microMeters: [2.7, 3.0],
    normalStrength: 1.0,
    bakerVersion: 1,
    seed: 350377,
  },
}

const assetBase = `${import.meta.env?.BASE_URL ?? '/'}${ROCK_PBR_ASSET_BASE}`
const bitmapOptions: ImageBitmapOptions = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }
const diagnostics = new Map<string, string>()
let manifest: Promise<Partial<RockPbrManifest['materials']>> | undefined

export function rockPbrDiagnostics(): ReadonlyMap<string, string> {
  return new Map(diagnostics)
}

function recordFailure(key: string, error: unknown) {
  diagnostics.set(key, error instanceof Error ? error.message : String(error))
}

async function fetchAsset(file: string, signal: AbortSignal) {
  const response = await fetch(assetBase + file, { signal })
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`)
  return response
}

function loadManifest() {
  if (manifest) return manifest
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('Rock PBR manifest request timed out')), 1_500)
  const job = fetchAsset('manifest.json', controller.signal).then(response => response.json() as Promise<RockPbrManifest>)
  manifest = waitWithAbort(job, controller.signal).then(data => {
    if (data?.version !== 1 || !data.materials || typeof data.materials !== 'object') throw new Error('Invalid rock PBR manifest')
    return data.materials
  }).catch(error => {
    recordFailure('manifest', error)
    return {}
  }).finally(() => clearTimeout(timer))
  return manifest
}

function descriptor(entry: RockPbrManifestEntry | undefined, defaults: RockPbrManifestEntry): RockPbrManifestEntry {
  if (!entry) return defaults
  const tuple = (value: readonly number[], length: number) =>
    Array.isArray(value) && value.length === length && value.every(v => Number.isFinite(v) && v > 0)
  if (entry.lithology === defaults.lithology && entry.albedoSize === 1024 && entry.normalSize === 1024 && entry.controlsSize === 512 &&
    /^[\w-]+\.webp$/.test(entry.albedoFile) && /^[\w-]+\.webp$/.test(entry.normalFile) && /^[\w-]+\.png$/.test(entry.controlsFile) &&
    tuple(entry.albedoMeanLinear, 3) && entry.albedoMeanLinear.every(v => v <= 1) &&
    tuple(entry.macroMeters, 2) && tuple(entry.microMeters, 2) &&
    Number.isFinite(entry.normalStrength) && entry.normalStrength >= 0) return entry
  recordFailure('manifest', `Invalid rock PBR material: ${defaults.lithology}`)
  return defaults
}

function configure<T extends THREE.Texture>(texture: T, name: string, srgb = false, mipmaps = true): T {
  texture.name = name
  texture.userData.rockPbrRuntime = true
  texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  texture.internalFormat = srgb ? 'SRGB8_ALPHA8' : texture.format === THREE.RGFormat ? 'RG8' : 'RGBA8'
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter
  texture.generateMipmaps = mipmaps
  texture.anisotropy = mipmaps ? 4 : 1
  texture.flipY = texture.premultiplyAlpha = false
  texture.needsUpdate = true
  return texture
}

async function decodeBitmap(blob: Blob, size: number): Promise<ImageBitmap> {
  const bitmap = await createImageBitmap(blob, bitmapOptions)
  if (bitmap.width === size && bitmap.height === size) return bitmap
  bitmap.close()
  throw new Error(`Expected a ${size} × ${size} rock map`)
}

async function decodeNormal(blob: Blob, size: number, signal: AbortSignal) {
  const bitmap = await decodeBitmap(blob, size)
  let canvas: OffscreenCanvas | HTMLCanvasElement | undefined
  try {
    signal.throwIfAborted()
    canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(size, size) : document.createElement('canvas')
    canvas.width = canvas.height = size
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true }) as
      CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
    if (!context) throw new Error('Cannot read rock normal pixels')
    context.drawImage(bitmap, 0, 0)
    const rgba = context.getImageData(0, 0, size, size).data
    const xy = new Uint8Array(size * size * 2)
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 2) {
      xy[j] = rgba[i]
      xy[j + 1] = rgba[i + 1]
    }
    return new THREE.DataTexture(xy, size, size, THREE.RGFormat, THREE.UnsignedByteType)
  } finally {
    bitmap.close()
    if (canvas) canvas.width = canvas.height = 0
  }
}

function paeth(left: number, above: number, corner: number) {
  const al = Math.abs(above - corner), aa = Math.abs(left - corner), ac = Math.abs(left + above - 2 * corner)
  return al <= aa && al <= ac ? left : aa <= ac ? above : corner
}

/** Canvas uses a premultiplied backing store and discards RGB under zero alpha.
 * Read the baker's 8-bit RGBA PNG scanlines without colour or alpha transforms. */
async function decodeControls(blob: Blob, size: number, signal: AbortSignal) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const png = new DataView(bytes.buffer)
  if (bytes.length < 45 || png.getBigUint64(0) !== 0x89504e470d0a1a0an ||
    png.getUint32(8) !== 13 || png.getUint32(12) !== 0x49484452 ||
    png.getUint32(16) !== size || png.getUint32(20) !== size ||
    bytes[24] !== 8 || bytes[25] !== 6 || bytes[26] || bytes[27] || bytes[28]) {
    throw new Error(`Expected a non-interlaced ${size} × ${size} RGBA8 rock controls PNG`)
  }
  const parts: Uint8Array<ArrayBuffer>[] = []
  let ended = false
  for (let i = 33; i + 12 <= bytes.length;) {
    const length = png.getUint32(i), type = png.getUint32(i + 4), end = i + 8 + length
    if (end + 4 > bytes.length) break
    if (type === 0x49444154) parts.push(bytes.subarray(i + 8, end)) // IDAT
    if (type === 0x49454e44) { ended = length === 0; break } // IEND
    i = end + 4
  }
  if (!ended || !parts.length) throw new Error('Incomplete rock controls PNG')
  const stride = size * 4
  const filtered = new Uint8Array((stride + 1) * size)
  const reader = new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  let offset = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const result = await reader.read()
      if (result.done) break
      if (offset + result.value.length > filtered.length) throw new Error('Oversized rock controls PNG')
      filtered.set(result.value, offset)
      offset += result.value.length
    }
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  if (offset !== filtered.length) throw new Error('Truncated rock controls PNG')
  const rgba = new Uint8Array(stride * size)
  for (let y = 0; y < size; y++) {
    const dst = y * stride, src = dst + y + 1, filter = filtered[src - 1]
    if (filter > 4) throw new Error('Invalid rock controls PNG filter')
    for (let x = 0; x < stride; x++) {
      const left = x < 4 ? 0 : rgba[dst + x - 4]
      const above = y ? rgba[dst + x - stride] : 0
      const corner = y && x >= 4 ? rgba[dst + x - stride - 4] : 0
      const prediction = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? above :
        filter === 3 ? (left + above) >> 1 : paeth(left, above, corner)
      rgba[dst + x] = filtered[src + x] + prediction
    }
  }
  return new THREE.DataTexture(rgba, size, size, THREE.RGBAFormat, THREE.UnsignedByteType)
}

type RockMaps = { albedo: THREE.Texture; normal: THREE.Texture; controls: THREE.Texture }
type LoadedRock = { maps: RockMaps; entry: RockPbrManifestEntry }
type SharedRock = { owners: number; controller: AbortController; ready: Promise<LoadedRock | undefined>; loaded?: LoadedRock }

const shared = new Map<RockLithology, SharedRock>()

function discard(texture: THREE.Texture) {
  texture.dispose()
  const image = texture.image as Partial<ImageBitmap> | undefined
  image?.close?.()
}

async function loadRock(lithology: RockLithology, controller: AbortController): Promise<LoadedRock | undefined> {
  const { signal } = controller
  const timer = setTimeout(() => controller.abort(new Error('Rock PBR texture request timed out')), 8_000)
  const maps: THREE.Texture[] = []
  try {
    const entries = await waitWithAbort(loadManifest(), signal)
    const entry = descriptor(entries[lithology], ROCK_PBR_DEFAULTS[lithology])
    async function texture(file: string, decode: (blob: Blob) => Promise<THREE.Texture>, srgb = false) {
      const response = await fetchAsset(file, signal)
      const blob = await response.blob()
      signal.throwIfAborted()
      const result = await decode(blob)
      if (signal.aborted) {
        discard(result)
        throw signal.reason
      }
      maps.push(result)
      return configure(result, file, srgb)
    }
    const [albedo, normal, controls] = await waitWithAbort(Promise.all([
      texture(entry.albedoFile, async blob => new THREE.Texture(await decodeBitmap(blob, entry.albedoSize)), true),
      texture(entry.normalFile, blob => decodeNormal(blob, entry.normalSize, signal)),
      texture(entry.controlsFile, blob => decodeControls(blob, entry.controlsSize, signal)),
    ]), signal)
    return { maps: { albedo, normal, controls }, entry }
  } catch (error) {
    if (!signal.aborted || signal.reason?.name !== 'AbortError') recordFailure(lithology, error)
    controller.abort(error)
    for (const map of maps) discard(map)
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

function retainRock(lithology: RockLithology): SharedRock {
  let rock = shared.get(lithology)
  if (!rock) {
    const controller = new AbortController()
    const asset: SharedRock = { owners: 0, controller, ready: loadRock(lithology, controller).then(loaded => {
      if (!loaded) return
      if (controller.signal.aborted) {
        for (const texture of Object.values(loaded.maps)) discard(texture)
        return
      }
      diagnostics.delete(lithology)
      return asset.loaded = loaded
    }) }
    shared.set(lithology, rock = asset)
  }
  rock.owners++
  return rock
}

function releaseRock(lithology: RockLithology, rock: SharedRock) {
  if (--rock.owners) return
  shared.delete(lithology)
  rock.controller.abort()
  if (rock.loaded) for (const texture of Object.values(rock.loaded.maps)) discard(texture)
  rock.loaded = undefined
}

type Owner = {
  leases: Map<RockLithology, RockPbrLease>
  lifetime: AbortController
  fallback?: RockMaps
  custom: Map<THREE.Texture, number | undefined>
}
const owners = new WeakMap<ResourceTracker, Owner>()
let retiredFallback: RockMaps | undefined

function ownerFor(tracker: ResourceTracker): Owner {
  let owner = owners.get(tracker)
  if (!owner) {
    const state: Owner = { leases: new Map(), lifetime: new AbortController(), custom: new Map() }
    owners.set(tracker, owner = state)
    tracker.onDispose(() => {
      state.lifetime.abort()
      state.leases.clear()
      state.custom.clear()
      state.fallback = undefined
    })
  }
  return owner
}

function neutralMaps(): RockMaps {
  const tile = (pixels: number[], role: string, format = THREE.RGBAFormat as THREE.PixelFormat, srgb = false) =>
    configure(new THREE.DataTexture(new Uint8Array(pixels), 1, 1, format), 'rock-pbr-fallback-' + role, srgb, false)
  return { albedo: tile([255, 255, 255, 255], 'albedo', THREE.RGBAFormat, true),
    normal: tile([128, 128], 'normal', THREE.RGFormat), controls: tile([255, 214, 128, 0], 'controls') }
}

function fallbackFor(tracker: ResourceTracker, owner: Owner) {
  if (tracker.isDisposed()) return retiredFallback ??= neutralMaps()
  if (owner.fallback) return owner.fallback
  const maps = owner.fallback = neutralMaps()
  for (const map of Object.values(maps)) tracker.trackTexture(map)
  return maps
}

function releaseUnusedFallback(tracker: ResourceTracker, owner: Owner) {
  const fallback = owner.fallback
  if (!fallback || Array.from(owner.leases.values()).some(lease => lease.uniforms.swRockAlbedo.value === fallback.albedo)) return
  owner.fallback = undefined
  for (const map of Object.values(fallback)) tracker.disposeTexture(map)
}

function shareMaps(tracker: ResourceTracker, maps: RockMaps) {
  for (const texture of Object.values(maps)) tracker.trackSharedTexture(texture)
}

interface DetailPbr {
  owner?: ResourceTracker
  readonly refresh: Set<() => void>
}
const detailPbr = new WeakMap<ResourceTracker, Map<WorldViewV2, DetailPbr>>()
const detailTextureOwners = new WeakMap<ResourceTracker, Set<ResourceTracker>>()

export function trackRockDetailTextures(tracker: ResourceTracker, owner: ResourceTracker) {
  let owners = detailTextureOwners.get(tracker)
  if (!owners) detailTextureOwners.set(tracker, owners = new Set())
  const active = owners
  active.add(owner)
  owner.onDispose(() => active.delete(owner))
}

export function manageRockPbr(view: WorldViewV2, tracker: ResourceTracker) {
  let floors = detailPbr.get(tracker)
  if (!floors) detailPbr.set(tracker, floors = new Map())
  if (floors.has(view)) return
  const state: DetailPbr = { refresh: new Set() }
  floors.set(view, state)
  tracker.onDispose(() => {
    state.owner?.disposeAll()
    state.refresh.clear()
    floors.delete(view)
  })
}

export function setManagedRockPbr(view: WorldViewV2, tracker: ResourceTracker, enabled: boolean) {
  const state = detailPbr.get(tracker)?.get(view)
  if (!state || tracker.isDisposed() || enabled === !!state.owner) return
  state.owner?.disposeAll()
  state.owner = enabled ? new RockResourceTracker() : undefined
  if (state.owner) trackRockDetailTextures(tracker, state.owner)
  for (const refresh of state.refresh) refresh()
}

export function rockPbrSource(view: WorldViewV2, tracker: ResourceTracker, refresh: () => void) {
  const state = detailPbr.get(tracker)?.get(view)
  state?.refresh.add(refresh)
  return () => state ? state.owner : tracker
}

export function unregisterRockCustomTexture(tracker: ResourceTracker, texture: THREE.Texture) {
  owners.get(tracker)?.custom.delete(texture)
}

export function registerRockCustomTexture(tracker: ResourceTracker, texture: THREE.Texture, gpuBytes?: number): void {
  if (!tracker.isDisposed() && !tracker.staticScene) {
    texture.userData.rockPbrRuntime = true
    ownerFor(tracker).custom.set(texture, gpuBytes === undefined ? undefined : Math.max(0, gpuBytes))
  }
}

function collect(tracker: ResourceTracker, visit: (texture: THREE.Texture, bytes?: number) => void) {
  if (tracker.isDisposed() || tracker.staticScene) return
  for (const child of detailTextureOwners.get(tracker) ?? []) collect(child, visit)
  const owner = owners.get(tracker)
  if (!owner) return
  for (const [texture, bytes] of owner.custom) visit(texture, bytes)
  for (const { uniforms } of owner.leases.values()) {
    visit(uniforms.swRockAlbedo.value)
    visit(uniforms.swRockNormalXY.value)
    visit(uniforms.swRockControls.value)
  }
}

export function collectRockCustomTextures(tracker: ResourceTracker): THREE.Texture[] {
  const textures = new Set<THREE.Texture>()
  collect(tracker, texture => textures.add(texture))
  return [...textures]
}

function allocatedBytes(texture: THREE.Texture): number {
  const image = texture.image as { width?: number; height?: number; depth?: number } | undefined
  if (!image?.width || !image?.height) return 0
  let { width, height } = image
  const layers = image.depth ?? 1
  const channels = texture.format === THREE.RGFormat ? 2 : texture.format === THREE.RedFormat ? 1 :
    texture.format === THREE.RGBFormat ? 3 : 4
  const pixelBytes = texture.type === THREE.UnsignedShort4444Type || texture.type === THREE.UnsignedShort5551Type ? 2 :
    channels * (texture.type === THREE.FloatType ? 4 : texture.type === THREE.HalfFloatType ? 2 : 1)
  let texels = width * height
  if (texture.generateMipmaps || texture.mipmaps.length) {
    const levels = texture.generateMipmaps ? 1 + Math.floor(Math.log2(Math.max(width, height))) : texture.mipmaps.length
    for (let level = 1; level < levels; level++) {
      width = Math.max(1, Math.floor(width / 2))
      height = Math.max(1, Math.floor(height / 2))
      texels += width * height
    }
  }
  return texels * pixelBytes * layers
}

export function rockPbrGpuBytesForTrackers(trackers: Iterable<ResourceTracker>): number {
  const textures = new Map<THREE.Texture, number | undefined>()
  for (const tracker of trackers) collect(tracker, (texture, bytes) => {
    if (bytes !== undefined || !textures.has(texture)) textures.set(texture, bytes)
  })
  let total = 0
  for (const [texture, bytes] of textures) total += bytes ?? allocatedBytes(texture)
  return total
}

export function rockPbrGpuBytes(tracker: ResourceTracker): number {
  return rockPbrGpuBytesForTrackers([tracker])
}

export function acquireRockPbrLease(lithology: RockLithology, tracker: ResourceTracker): RockPbrLease {
  const owner = ownerFor(tracker)
  const current = owner.leases.get(lithology)
  if (current) return current
  const canDecode = typeof fetch === 'function' && typeof createImageBitmap === 'function' &&
    typeof DecompressionStream === 'function' && (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined')
  const runtime = !tracker.isDisposed() && !tracker.staticScene
  const rock = runtime && canDecode ? retainRock(lithology) : undefined
  if (runtime && !canDecode) recordFailure(lithology, 'Rock image decoders unavailable')
  if (rock) tracker.onDispose(() => releaseRock(lithology, rock))
  let entry = rock?.loaded?.entry ?? ROCK_PBR_DEFAULTS[lithology]
  const maps = rock?.loaded?.maps ?? fallbackFor(tracker, owner)
  if (rock?.loaded) shareMaps(tracker, maps)
  const uniforms: RockPbrUniformBundle = {
    swRockAlbedo: { value: maps.albedo },
    swRockNormalXY: { value: maps.normal },
    swRockControls: { value: maps.controls },
    swRockMean: { value: new THREE.Vector3(...(rock?.loaded?.entry.albedoMeanLinear ?? [1, 1, 1])) },
    swRockScale: { value: new THREE.Vector4(...entry.macroMeters, ...entry.microMeters) },
    swRockProfile: { value: new THREE.Vector4(lithology === 'sandstone' ? 0 : lithology === 'basalt' ? 1 : 2, entry.normalStrength, .85, 0) },
    swRockReady: { value: rock?.loaded ? 1 : 0 },
  }
  const readyPromise = !rock || rock.loaded ? Promise.resolve(!!rock?.loaded) :
    waitWithAbort(rock.ready, owner.lifetime.signal).then(loaded => {
      if (!loaded || tracker.isDisposed()) return false
      shareMaps(tracker, loaded.maps)
      entry = loaded.entry
      uniforms.swRockAlbedo.value = loaded.maps.albedo
      uniforms.swRockNormalXY.value = loaded.maps.normal
      uniforms.swRockControls.value = loaded.maps.controls
      uniforms.swRockMean.value.set(...entry.albedoMeanLinear)
      uniforms.swRockScale.value.set(...entry.macroMeters, ...entry.microMeters)
      uniforms.swRockProfile.value.y = entry.normalStrength
      uniforms.swRockReady.value = 1
      releaseUnusedFallback(tracker, owner)
      return true
    }, () => false)
  const lease: RockPbrLease = { lithology, uniforms, readyPromise, isReady: () => !tracker.isDisposed() && uniforms.swRockReady.value === 1,
    get macroMeters() { return entry.macroMeters },
    get microMeters() { return entry.microMeters },
    get normalStrength() { return entry.normalStrength },
    get albedoMeanLinear() { return entry.albedoMeanLinear },
  }
  if (!tracker.isDisposed()) owner.leases.set(lithology, lease)
  if (rock && !rock.loaded) registerRockPreparation(tracker, readyPromise)
  return lease
}

export async function preloadRockPbrLithologies(lithologies: Iterable<RockLithology>, tracker: ResourceTracker): Promise<void> {
  if (!tracker.isDisposed()) await Promise.all(Array.from(new Set(lithologies), lithology => acquireRockPbrLease(lithology, tracker).readyPromise))
}

export function awaitRockPbrReady(tracker: ResourceTracker): Promise<void> {
  return awaitRockPreparations(tracker)
}
