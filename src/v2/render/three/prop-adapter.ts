import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { clone as cloneSkinnedScene } from 'three/addons/utils/SkeletonUtils.js'
import { z } from 'zod'
import {
  getTacticalGrid, getTokenFootprintMm, hasAbsolutePropElevation, packAssetManifestSchema, packIdPattern, packModelPath, resolveWeathering,
  usesAuthoredTokenTransform, weatheringStrength, type PackAssetManifest,
} from '@sceneweave/core'
import type { BuiltProp3D, BuiltPropLight, EmbeddedAssetV2, PropV2, ResolvedPropV2, WeatheringLevel, WorldViewV2 } from '@sceneweave/core'
import type { TerrainProviderV2 } from '@sceneweave/terrain'
import { addBox, addMesh, embeddedAssetUrl, surfaceMaterial } from './architecture.js'
import type { ThreeThemePack } from './architecture.js'
import { colorBuiltinMaterial } from './builtin-material-color.js'
import { buildContactGrowth } from './contact-growth.js'
import { immutablePackImages } from './pack-layers.js'
import { cloneSurfaceTexture } from './surface-image.js'
import { makePackResolver } from './pack-context.js'
import { buildPropRelationModel } from './prop-relation-model.js'
import { ResourceTracker } from './resource-tracker.js'
import { attachSurfaceDetail, setSurfaceDetailWater } from './surface-detail.js'
import type { RenderFeatures, SurfaceDetailKind } from '@sceneweave/core'

export type ThreeQuality = 'high' | 'balanced'
export interface PropEntity3D {
  kind: 'prop'
  id: string
  name: string
  category: PropV2['category']
  tier: 'A' | 'B' | 'C'
}

export type PropNode3D = THREE.Group & {
  userData: {
    entity: PropEntity3D
    footprintM: [number, number]
    animators: NonNullable<BuiltProp3D<THREE.Object3D>['animators']>
    staticBatchingDisabled?: true
  }
}

type Size = [width: number, height: number, depth: number]
// Async imports can outlive a single stamp, while their shared view tracker
// stays alive. A later redo creates its own node, even when the id is reused.
const retired = new WeakSet<PropNode3D>()
const propDetails = new WeakMap<PropNode3D, (enabled: boolean) => void>()

export function applyPropRenderFeatures(props: Iterable<PropNode3D>, features: RenderFeatures): void {
  for (const prop of props) propDetails.get(prop)?.(features.automaticPropModels)
}

export function retirePropNode(node: PropNode3D): void {
  retired.add(node)
  propDetails.delete(node)
  node.removeFromParent()
}

// Templates contain only static fallback meshes. Each prop gets its own transforms and shares the view's draw resources.
const fallbackTemplates = new WeakMap<ResourceTracker, Map<string, THREE.Group>>()
type LoadedTexture = Pick<EmbeddedAssetV2, 'mimeType' | 'dataUrl'> & { texture: THREE.Texture }
const assetsByTracker = new WeakMap<ResourceTracker, WeakMap<EmbeddedAssetV2, LoadedTexture>>()

declare const __SCENEWEAVE_ASSET_PACKS__: readonly string[] | undefined

const assetBaseUrl = import.meta.env?.BASE_URL ?? '/'
const heroModelDirectory = `${assetBaseUrl}assets/models/`
const packAssetsDirectory = `${assetBaseUrl}assets/packs/`
const heroModelFilename = /^[a-z0-9][a-z0-9._-]*\.glb$/i
const archAssetSlotPattern = /^[a-z0-9][a-z0-9-]*$/i
const builtinHeroRefPattern = /^builtin:([a-z0-9][a-z0-9._-]*)$/i
const packArchRefPattern = /^([a-z0-9][a-z0-9-]*):arch\/([a-z0-9][a-z0-9-]*):(\d+)$/i
const packModelRefPattern = /^([a-z0-9][a-z0-9-]*):(.+)$/

export type ParsedPackAssetId =
  | { source: 'builtin'; heroId: string }
  | { source: 'arch'; packId: string; slot: string; index: number }
  | { source: 'pack-model'; packId: string; file: string }

export function parsePackAssetId(packAssetId: string | null | undefined): ParsedPackAssetId | null {
  if (!packAssetId || typeof packAssetId !== 'string') return null
  const trimmed = packAssetId.trim()
  const builtinMatch = builtinHeroRefPattern.exec(trimmed)
  if (builtinMatch) return { source: 'builtin', heroId: builtinMatch[1] }
  const archMatch = packArchRefPattern.exec(trimmed)
  if (archMatch) {
    const [, packId, slot, rawIndex] = archMatch
    const index = Number.parseInt(rawIndex, 10)
    if (packIdPattern.test(packId) && archAssetSlotPattern.test(slot) && Number.isSafeInteger(index) && index >= 0) {
      return { source: 'arch', packId, slot, index }
    }
    return null
  }
  const modelMatch = packModelRefPattern.exec(trimmed)
  if (modelMatch) {
    const [, packId, file] = modelMatch
    if (packIdPattern.test(packId) && packModelPath.test(file)) {
      return { source: 'pack-model', packId, file }
    }
  }
  return null
}
const millimeters = z.number().int().positive()
const heroModelEntrySchema = z.object({
  id: z.string().min(1),
  category: z.string().min(1),
  file: z.string().regex(heroModelFilename),
  variants: z.array(z.string().regex(heroModelFilename)).min(1).optional(),
  packIds: z.array(z.string().min(1)).optional(),
  license: z.string().min(1),
  defaultSizeMm: z.object({ width: millimeters, depth: millimeters, height: millimeters }),
})
const heroModelManifestSchema = z.object({
  format: z.literal('sceneweave-hero-models'),
  schemaVersion: z.literal(1),
  license: z.string().min(1),
  attribution: z.string().min(1),
  models: z.array(heroModelEntrySchema),
})
export type HeroModelManifest = z.infer<typeof heroModelManifestSchema>
export type { PackAssetManifest } from '@sceneweave/core'

function readDefaultInstalledAssetPacks(): Set<string> {
  const raw = typeof __SCENEWEAVE_ASSET_PACKS__ === 'undefined' ? [] : __SCENEWEAVE_ASSET_PACKS__
  return new Set(raw.filter(id => packIdPattern.test(id)))
}

let installedAssetPacks = readDefaultInstalledAssetPacks()
let meshoptDecoderPromise: Promise<unknown> | undefined
const sharedPackManager = new THREE.LoadingManager()

// A null manifest disables further browser requests until the cache is cleared.
let builtinHeroManifest: Promise<HeroModelManifest | null> | null | undefined
let readyManifest: HeroModelManifest | undefined
const packManifestRequests = new Map<string, Promise<PackAssetManifest | null>>()
const readyPackManifests = new Map<string, PackAssetManifest>()
const readyModels = new Map<string, THREE.Group>()
const builtinHeroScenes = new Map<string, Promise<THREE.Group | null>>()
// GLTFLoader creates a fresh TextureSource per parser even when ImageBitmapLoader
// served the exact same decoded pack image. Three keys its GPU allocations by
// source *and* sampler/format/colour space. Share the source, never the view's
// mutable texture or a private project's decoded assets.
const packImageSources = new WeakMap<object, THREE.Texture['source']>()
const builtinHeroResources = new WeakMap<ResourceTracker, {
  geometries: WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>
  materials: Map<string, WeakMap<THREE.Material, THREE.Material>>
  textures: WeakMap<THREE.Texture, THREE.Texture>
}>()
const fittedGlbTemplates = new WeakMap<ResourceTracker, WeakMap<THREE.Group, Map<string, THREE.Group>>>()
const rigidGlbScenes = new WeakMap<THREE.Group, boolean>()
const { onBeforeRender, onAfterRender, onBeforeShadow, onAfterShadow } = THREE.Object3D.prototype

function pickVariant(
  file: string, variants: readonly string[] | undefined, pattern: RegExp, seed?: string | number, modelVariant?: number | null,
): string | null {
  const candidates = variants?.length ? variants.filter(item => pattern.test(item)) : (pattern.test(file) ? [file] : [])
  if (!candidates.length) return null
  if (modelVariant !== undefined && modelVariant !== null && Number.isInteger(modelVariant) && modelVariant >= 0) {
    return candidates[modelVariant % candidates.length]
  }
  if (candidates.length === 1 || seed === undefined) return candidates[0]
  const index = Math.floor(seededRandom(seed)() * candidates.length) % candidates.length
  return candidates[index]
}

export function resolveBuiltinHeroModelUrl(
  category: PropV2['category'], packId: string, manifest: HeroModelManifest, seed?: string | number, modelVariant?: number | null,
): string | null {
  const matches = manifest.models.filter(model => model.category === category && (heroModelFilename.test(model.file)
    || Boolean(model.variants?.some(item => heroModelFilename.test(item)))))
  const match = matches.find(model => model.packIds?.includes(packId)) ?? matches.find(model => model.packIds === undefined)
  if (!match) return null
  const chosen = pickVariant(match.file, match.variants, heroModelFilename, seed, modelVariant)
  return chosen ? heroModelDirectory + chosen : null
}

export function resolvePackOverlayModelUrl(
  category: PropV2['category'], packId: string, manifest: PackAssetManifest, seed?: string | number, modelVariant?: number | null,
): string | null {
  const match = manifest.models.find(model => model.category === category)
  if (!match) return null
  const chosen = pickVariant(match.file, match.variants, packModelPath, seed, modelVariant)
  return chosen ? `${packAssetsDirectory}${packId}/${chosen}` : null
}

export function resolveExplicitModelUrl(
  prop: Pick<PropV2, 'id' | 'packAssetId' | 'modelVariant' | 'modelSeed'>,
  packManifests: ReadonlyMap<string, PackAssetManifest | null | undefined>,
  builtinManifest?: HeroModelManifest | null,
): string | null {
  const parsed = parsePackAssetId(prop.packAssetId)
  if (!parsed) return null
  const seed = prop.modelSeed ?? prop.id
  if (parsed.source === 'builtin') {
    if (!builtinManifest) return null
    const heroId = parsed.heroId
    const match = builtinManifest.models.find(model =>
      model.id === heroId || model.id === `hero-${heroId}` || model.category === heroId)
    if (!match) return null
    const chosen = pickVariant(match.file, match.variants, heroModelFilename, seed, prop.modelVariant)
    return chosen ? heroModelDirectory + chosen : null
  }
  if (parsed.source === 'arch') {
    const manifest = packManifests.get(parsed.packId)
    const variants = manifest?.architecture?.[parsed.slot]
    if (!variants?.length) return null
    const chosen = variants[parsed.index % variants.length]
    return packModelPath.test(chosen) ? `${packAssetsDirectory}${parsed.packId}/${chosen}` : null
  }
  const manifest = packManifests.get(parsed.packId)
  if (manifest && prop.modelVariant !== undefined && prop.modelVariant !== null && Number.isInteger(prop.modelVariant) && prop.modelVariant >= 0) {
    const match = manifest.models.find(model => model.file === parsed.file || model.variants?.includes(parsed.file))
    if (match) {
      const chosen = pickVariant(match.file, match.variants, packModelPath, seed, prop.modelVariant)
      if (chosen) return `${packAssetsDirectory}${parsed.packId}/${chosen}`
    }
  }
  return `${packAssetsDirectory}${parsed.packId}/${parsed.file}`
}

export function getInstalledAssetPacks(): ReadonlySet<string> {
  return installedAssetPacks
}

export function setInstalledAssetPacksForTesting(packIds: readonly string[]): void {
  installedAssetPacks = new Set(packIds.filter(id => packIdPattern.test(id)))
  packManifestRequests.clear()
  readyPackManifests.clear()
}

export function clearBuiltinHeroModelCache(): void {
  builtinHeroManifest = undefined
  readyManifest = undefined
  packManifestRequests.clear()
  readyPackManifests.clear()
  readyModels.clear()
  builtinHeroScenes.clear()
  installedAssetPacks = readDefaultInstalledAssetPacks()
}

async function fetchBuiltinHeroManifest(): Promise<HeroModelManifest | null> {
  try {
    const response = await fetch(heroModelDirectory + 'manifest.json')
    if (response.ok) {
      const result = heroModelManifestSchema.safeParse(await response.json())
      if (result.success) return result.data
    }
  } catch {
    // Offline or unavailable assets leave the procedural geometry in place.
  }
  return null
}

async function fetchPackAssetManifest(packId: string): Promise<PackAssetManifest | null> {
  if (!packIdPattern.test(packId)) return null
  try {
    const response = await fetch(`${packAssetsDirectory}${packId}/manifest.json`)
    if (response.ok) {
      const result = packAssetManifestSchema.safeParse(await response.json())
      if (result.success && result.data.packId === packId) return result.data
    }
  } catch {
    // Offline or missing external pack falls back to built-in MIT models and procedural geometry.
  }
  return null
}

export function isPackAssetInstalled(packId: string): boolean {
  return installedAssetPacks.has(packId) && typeof document !== 'undefined' && typeof fetch === 'function'
}

export function loadPackAssetScene(url: string): Promise<THREE.Group | null> {
  // Use the same URL, decoder and request cache for architectural details
  // and props, including when the application is hosted under a base path.
  return loadBuiltinHeroScene(url.startsWith('assets/packs/') ? assetBaseUrl + url : url)
}

export function getPackAssetManifest(packId: string): Promise<PackAssetManifest | null> | undefined {
  if (!installedAssetPacks.has(packId) || typeof document === 'undefined' || typeof fetch !== 'function') return undefined
  let request = packManifestRequests.get(packId)
  if (!request) {
    request = Promise.resolve().then(() => fetchPackAssetManifest(packId)).then(manifest => {
      if (packManifestRequests.get(packId) === request && manifest) readyPackManifests.set(packId, manifest)
      return manifest
    })
    packManifestRequests.set(packId, request)
  }
  return request
}

function getBuiltinHeroManifest(): Promise<HeroModelManifest | null> | undefined {
  if (builtinHeroManifest === null || typeof document === 'undefined' || typeof fetch !== 'function') return undefined
  if (!builtinHeroManifest) {
    const request = Promise.resolve().then(fetchBuiltinHeroManifest).then(manifest => {
      if (builtinHeroManifest === request) {
        if (manifest) readyManifest = manifest
        else builtinHeroManifest = null
      }
      return manifest
    })
    builtinHeroManifest = request
  }
  return builtinHeroManifest
}

async function getMeshoptDecoder(): Promise<unknown> {
  if (!meshoptDecoderPromise) {
    meshoptDecoderPromise = import('three/addons/libs/meshopt_decoder.module.js')
      .then(async mod => {
        if (mod.MeshoptDecoder?.ready) await mod.MeshoptDecoder.ready
        return mod.MeshoptDecoder
      })
      .catch(() => null)
  }
  return meshoptDecoderPromise
}

// Normalize before both warm-up and Texture.clone(). Only decoded pack
// images are immutable. Never join live canvases, data textures or targets.
function sharePackImages(node: THREE.Object3D) {
  if (!(node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points)) return
  for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
    for (const map of Object.values(material)) {
      if (!(map instanceof THREE.Texture) || map.mipmaps.length || map.isRenderTargetTexture) continue
      const image: unknown = map.image
      if ((typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) ||
        (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement && image.complete)) {
        const shared = packImageSources.get(image)
        if (shared) map.source = shared
        else packImageSources.set(image, map.source)
        immutablePackImages.add(map.source)
      }
    }
  }
}

function loadBuiltinHeroScene(url: string): Promise<THREE.Group | null> {
  let request = builtinHeroScenes.get(url)
  if (!request) {
    const isPackOverlay = url.startsWith(packAssetsDirectory)
    request = Promise.resolve().then(async () => {
      if (isPackOverlay) THREE.Cache.enabled = true
      const loader = isPackOverlay ? new GLTFLoader(sharedPackManager) : new GLTFLoader()
      if (isPackOverlay) {
        const decoder = await getMeshoptDecoder()
        if (decoder) loader.setMeshoptDecoder(decoder as Parameters<GLTFLoader['setMeshoptDecoder']>[0])
      }
      return loader.loadAsync(url)
    }).then(({ scene, animations }) => {
      const bounds = new THREE.Box3().setFromObject(scene)
      if (bounds.isEmpty() || ![...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite)) return null
      scene.traverse(sharePackImages)
      if (animations?.length) rigidGlbScenes.set(scene, false)
      if (builtinHeroScenes.get(url) === request) readyModels.set(url, scene)
      return scene
    }).catch(() => null)
    builtinHeroScenes.set(url, request)
  }
  return request
}

function allowsPackModel(prop: PropV2): boolean {
  return prop.sizeMm.height > 0 && prop.volumeKind !== 'flat'
}

function allowsBuiltinHeroModel(prop: PropV2): boolean {
  return allowsPackModel(prop) && !prop.modelAssetId && !prop.textureAssetId && !prop.sideTextureAssetId
}

/** Warm only the built-ins that can replace a procedural build in this filtered view. */
export async function preloadBuiltinHeroModels(
  view: WorldViewV2, pack: ThreeThemePack, packs?: ReadonlyMap<string, ThreeThemePack>,
  prepare?: (prototype: THREE.Group) => void,
  features?: RenderFeatures,
): Promise<void> {
  const resolvePack = makePackResolver(pack, packs)
  const items = new Map<string, Map<PropV2['category'], Set<string>>>()
  const explicitProps: PropV2[] = []
  const neededPackManifests = new Set<string>()
  let needBuiltinManifest = false
  for (const prop of view.props) {
    if (!allowsBuiltinHeroModel(prop)) continue
    const explicit = parsePackAssetId(prop.packAssetId)
    if (explicit) {
      explicitProps.push(prop)
      if (explicit.source === 'builtin') needBuiltinManifest = true
      else neededPackManifests.add(explicit.packId)
      continue
    }
    if (features && !features.automaticPropModels) continue
    const effectivePack = resolvePack(prop.packId)
    if (!effectivePack.canUseCachedModel?.(prop)) continue
    const effectivePackId = prop.packId ?? view.packId
    neededPackManifests.add(effectivePackId)
    needBuiltinManifest = true
    let byCategory = items.get(effectivePackId)
    if (!byCategory) {
      byCategory = new Map()
      items.set(effectivePackId, byCategory)
    }
    let keys = byCategory.get(prop.category)
    if (!keys) {
      keys = new Set()
      byCategory.set(prop.category, keys)
    }
    keys.add(JSON.stringify([prop.modelSeed ?? prop.id, prop.modelVariant ?? null]))
  }
  if (!items.size && !explicitProps.length) return
  const packManifests = new Map<string, PackAssetManifest | null>()
  const packRequests = [...neededPackManifests].map(async packId => {
    const req = getPackAssetManifest(packId)
    packManifests.set(packId, req ? await req : null)
  })
  const request = needBuiltinManifest ? getBuiltinHeroManifest() : undefined
  const [manifest] = await Promise.all([request ?? Promise.resolve(null), ...packRequests])
  if (request && request !== builtinHeroManifest) return
  const urls = new Set<string>()
  for (const prop of explicitProps) {
    const parsed = parsePackAssetId(prop.packAssetId)
    if (!parsed) continue
    if (parsed.source !== 'builtin' && !isPackAssetInstalled(parsed.packId)) continue
    const url = resolveExplicitModelUrl(prop, packManifests, manifest)
    if (url) urls.add(url)
  }
  for (const [packId, byCategory] of items) {
    const overlay = packManifests.get(packId)
    for (const [category, keys] of byCategory) {
      for (const key of keys) {
        const [seed, modelVariant] = JSON.parse(key) as [string | number, number | null]
        const url = (overlay && resolvePackOverlayModelUrl(category, packId, overlay, seed, modelVariant))
          ?? (manifest && resolveBuiltinHeroModelUrl(category, packId, manifest, seed, modelVariant))
        if (url) urls.add(url)
      }
    }
  }
  await Promise.all([...urls].map(async url => {
    const model = await loadBuiltinHeroScene(url)
    if (model) prepare?.(model)
  }))
}

function embeddedTexture(asset: EmbeddedAssetV2 | undefined, tracker: ResourceTracker): THREE.Texture | undefined {
  if (!asset || asset.mimeType === 'model/gltf-binary' || typeof document === 'undefined') return undefined
  let cache = assetsByTracker.get(tracker)
  if (!cache) {
    cache = new WeakMap()
    assetsByTracker.set(tracker, cache)
  }
  const existing = cache.get(asset)
  // Many props share one image. Only scan the base64 payload when the source changes.
  if (existing && existing.dataUrl === asset.dataUrl && existing.mimeType === asset.mimeType) return existing.texture
  const url = embeddedAssetUrl(asset)
  if (!url) return undefined
  const texture = tracker.trackTexture(new THREE.TextureLoader().load(url))
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 4
  cache.set(asset, { texture, dataUrl: url, mimeType: asset.mimeType })
  const ownedAssets = cache
  texture.addEventListener('dispose', () => {
    if (ownedAssets.get(asset)?.texture === texture) ownedAssets.delete(asset)
  })
  return texture
}

function seededRandom(id: string | number): () => number {
  let seed = typeof id === 'number' ? id : 0x811c9dc5
  if (typeof id === 'string') for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 0x01000193)
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let bits = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    bits = (bits + Math.imul(bits ^ (bits >>> 7), 61 | bits)) ^ bits
    return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296
  }
}

function attachLight(group: THREE.Object3D, light: BuiltPropLight): void {
  const point = new THREE.PointLight(light.color, light.intensity, light.distance, 2)
  point.position.set(light.x, light.y, light.z)
  point.userData.flicker = light.flicker ?? 0
  group.add(point)
}

function volumeMaterial(
  prop: PropV2, pack: ThreeThemePack, tracker: ResourceTracker, texture?: THREE.Texture,
): THREE.MeshStandardMaterial {
  const category = prop.volumeKind === 'rock' ? 'ground-rock' : 'wood-floor'
  const triple = pack.getSurfaceMaterial(THREE, category)
  if (texture) {
    return tracker.trackMaterial(new THREE.MeshStandardMaterial({
      color: prop.tint ?? '#ffffff', map: texture, roughness: triple.roughness, metalness: triple.metalness, alphaTest: 0.14,
    }))
  }
  return surfaceMaterial(prop.tint ? { ...triple, color: prop.tint } : triple, tracker)
}

function buildVolume(
  group: THREE.Group, prop: PropV2, [width, height, depth]: Size, pack: ThreeThemePack, tracker: ResourceTracker,
  quality: ThreeQuality, texture?: THREE.Texture, sideTexture?: THREE.Texture,
): void {
  const body = volumeMaterial(prop, pack, tracker, sideTexture ?? texture)
  const top = sideTexture && texture && sideTexture !== texture ? volumeMaterial(prop, pack, tracker, texture) : body
  const boxMaterials = top === body ? body : [body, body, top, body, body, body]
  const segments = quality === 'high' ? 20 : 12
  const box = (name: string, size: Size, at: Size) => addBox(group, name, size, at, boxMaterials)

  switch (prop.volumeKind) {
    case 'table':
    case 'seat': {
      const topHeight = Math.min(0.125, height * 0.23)
      box('volume-top', [width, topHeight, depth], [0, height - topHeight / 2, 0])
      const leg = Math.min(width, depth, height) * 0.16
      const legHeight = height - topHeight
      for (const x of [-width * 0.36, width * 0.36]) {
        for (const z of [-depth * 0.35, depth * 0.35]) {
          addBox(group, 'volume-leg', [leg, legHeight, leg], [x, legHeight / 2, z], body)
        }
      }
      break
    }
    case 'round': {
      const cylinder = addMesh(group, 'round-volume', new THREE.CylinderGeometry(0.5, 0.5, height, segments), [body, top, body])
      cylinder.position.y = height / 2
      cylinder.scale.set(width, 1, depth)
      break
    }
    case 'rock': {
      const rock = addMesh(group, 'rock-volume', new THREE.IcosahedronGeometry(0.5, quality === 'high' ? 1 : 0), top)
      rock.position.y = height / 2
      rock.scale.set(width, height, depth)
      break
    }
    case 'tree': {
      const trunk = surfaceMaterial(pack.getSurfaceMaterial(THREE, 'wood-floor'), tracker)
      trunk.color.multiplyScalar(0.65)
      const crown = texture ? top : surfaceMaterial(pack.getSurfaceMaterial(THREE, 'ground-moss'), tracker)
      const radius = Math.min(width, depth) * 0.075
      const stem = addMesh(group, 'tree-trunk', new THREE.CylinderGeometry(radius * 0.58, radius, height * 0.58, quality === 'high' ? 9 : 6), trunk)
      stem.position.y = height * 0.29
      const leaves = addMesh(group, 'tree-crown', new THREE.IcosahedronGeometry(0.5, quality === 'high' ? 2 : 1), crown)
      leaves.userData.windCrown = true
      leaves.scale.set(width, height * 0.74, depth)
      leaves.position.y = height * 0.63
      break
    }
    case 'tent': {
      const shape = new THREE.Shape().moveTo(-width / 2, 0).lineTo(width / 2, 0).lineTo(0, height).closePath()
      const tent = addMesh(group, 'tent-volume', new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }), [body, top])
      tent.position.z = -depth / 2
      break
    }
    case 'rail': {
      const post = Math.min(depth, width * 0.16, height * 0.16)
      for (const x of [-width / 2 + post / 2, width / 2 - post / 2]) {
        addBox(group, 'rail-post', [post, height, depth], [x, height / 2, 0], body)
      }
      for (const y of [height * 0.47, height * 0.84]) {
        box('rail-crossbar', [width, height * 0.095, depth * 0.76], [0, y, 0])
      }
      break
    }
    case 'lamp': {
      const stem = Math.min(width, depth) * 0.17
      addBox(group, 'lamp-base', [width * 0.66, height * 0.1, depth * 0.66], [0, height * 0.05, 0], body)
      addBox(group, 'lamp-stem', [stem, height * 0.63, stem], [0, height * 0.36, 0], body)
      const shade = tracker.trackMaterial(top.clone())
      shade.emissive.set(prop.glow?.color ?? '#ce9b55')
      shade.emissiveIntensity = 0.36
      addBox(group, 'lamp-shade', [width * 0.9, height * 0.35, depth * 0.9], [0, height * 0.81, 0], shade)
      break
    }
    default:
      box('box-volume', [width, height, depth], [0, height / 2, 0])
  }
}

function prefersGroundDecal(prop: PropV2, texture: THREE.Texture | undefined): boolean {
  return prop.volumeKind === 'flat'
    || (texture !== undefined && prop.sizeMm.height === 0 && (prop.layer === 'ground' || prop.isDecoration === true))
}

function buildCard(
  group: THREE.Group, prop: PropV2, [width, height, depth]: Size, pack: ThreeThemePack,
  tracker: ResourceTracker, texture?: THREE.Texture,
): void {
  const flat = prop.volumeKind === 'flat' || prop.layer === 'ground'
  const material = tracker.trackMaterial(new THREE.MeshBasicMaterial({
    color: prop.tint ?? (texture ? '#ffffff' : pack.getSurfaceMaterial(THREE, 'wood-floor').color),
    map: texture ?? null,
    side: THREE.DoubleSide,
    transparent: Boolean(texture),
    depthWrite: !flat || !texture,
    alphaTest: 0.12,
    polygonOffset: flat,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  }))
  if (flat) {
    const decal = addMesh(group, 'ground-decal', new THREE.PlaneGeometry(width, depth), material)
    decal.rotation.x = -Math.PI / 2
    decal.position.y = 0.012
    decal.castShadow = false
    return
  }
  const cardHeight = prop.sizeMm.height > 0 ? height : Math.max(depth, width * 0.72)
  const card = addMesh(group, 'standee-card', new THREE.PlaneGeometry(width, cardHeight), material)
  card.position.y = cardHeight / 2
  const frame = volumeMaterial(prop, pack, tracker)
  const rim = Math.min(width, cardHeight, depth) * 0.055
  addBox(group, 'standee-base', [width + rim, rim * 1.5, Math.max(rim * 2, Math.min(depth, 0.19))], [0, rim * 0.75, 0], frame)
  addBox(group, 'standee-header', [width + rim, rim, rim], [0, cardHeight, 0], frame)
  for (const x of [-width / 2, width / 2]) {
    addBox(group, 'standee-jamb', [rim, cardHeight, rim], [x, cardHeight / 2, 0], frame)
  }
}

function addFallbackMeshes(group: THREE.Group, prop: PropV2, size: Size, pack: ThreeThemePack, tracker: ResourceTracker,
  quality: ThreeQuality, weatheringLevel: WeatheringLevel, texture?: THREE.Texture, sideTexture?: THREE.Texture): void {
  let templates = fallbackTemplates.get(tracker)
  if (!templates) {
    templates = new Map()
    fallbackTemplates.set(tracker, templates)
  }
  const key = JSON.stringify([pack.id, weatheringLevel, prop.category, prop.volumeKind, prop.layer, prop.tint, size, prop.sizeMm.height,
    quality, texture?.uuid, sideTexture?.uuid, prop.volumeKind === 'lamp' ? prop.glow?.color : null])
  let template = templates.get(key)
  if (!template) {
    template = new THREE.Group()
    if (prop.volumeKind && prop.volumeKind !== 'flat') buildVolume(template, prop, size, pack, tracker, quality, texture, sideTexture)
    else buildCard(template, prop, size, pack, tracker, texture)
    tracker.trackObject(template)
    templates.set(key, template)
  }
  for (const mesh of template.children) {
    const instance = Object.getPrototypeOf(mesh) === THREE.Mesh.prototype && mesh instanceof THREE.Mesh && !mesh.children.length
      ? new THREE.Mesh(mesh.geometry, mesh.material).copy(mesh, false) : mesh.clone()
    // Keep the decal's clearance above the rendered floor as the footprint scales.
    if (instance.name === 'ground-decal') instance.position.y /= group.scale.y
    group.add(instance)
  }
}

function glbSizeM(sizeMm: PropV2['sizeMm']): Size {
  return [Math.max(0.05, sizeMm.width / 1000), Math.max(0.05, sizeMm.height / 1000), Math.max(0.05, sizeMm.depth / 1000)]
}

export function normalizeLoadedGlbScene(root: THREE.Object3D, sizeMm: PropV2['sizeMm'], authoredScaleAndAnchor = false): THREE.Group {
  const group = new THREE.Group().add(root)
  group.updateMatrixWorld(true)
  if (!authoredScaleAndAnchor) {
    const bounds = new THREE.Box3().setFromObject(root)
    const size = bounds.getSize(new THREE.Vector3())
    if (!bounds.isEmpty() && [...bounds.min.toArray(), ...bounds.max.toArray(), ...size.toArray()].every(Number.isFinite)) {
      const [width, height, depth] = glbSizeM(sizeMm)
      // A flat axis adds no constraint to the uniform fit.
      const axisFit = (target: number, span: number) => span > 0 ? target / span : Infinity
      const scale = Math.min(axisFit(width, size.x), axisFit(height, size.y), axisFit(depth, size.z))
      if (Number.isFinite(scale) && scale > 0) {
        root.scale.multiplyScalar(scale)
        root.updateMatrix()
        bounds.setFromObject(root)
      }
      const center = bounds.getCenter(new THREE.Vector3())
      root.position.sub(center.setY(bounds.min.y))
      root.updateMatrix()
      group.updateMatrixWorld(true)
    }
  }
  root.traverse(node => {
    if (node instanceof THREE.Mesh) {
      node.castShadow = true
      node.receiveShadow = true
    }
  })
  return group
}

function glbPlaceholder(tracker: ResourceTracker) {
  const box = tracker.trackObject(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({
    color: '#706b61', opacity: 0.23, transparent: true, depthWrite: false,
  })))
  const frame = tracker.trackObject(new THREE.LineSegments(new THREE.EdgesGeometry(box.geometry), new THREE.LineBasicMaterial({
    color: '#d9b472', opacity: 0.8, transparent: true, depthWrite: false,
  })))
  return { box, frame, users: 0 }
}

const glbPlaceholders = new WeakMap<ResourceTracker, ReturnType<typeof glbPlaceholder>>()

function addGlbPlaceholder(group: THREE.Group, sizeMm: PropV2['sizeMm'], tracker: ResourceTracker): () => void {
  const resources = glbPlaceholders.get(tracker) ?? glbPlaceholder(tracker)
  glbPlaceholders.set(tracker, resources)
  const placeholder = new THREE.Group().add(new THREE.Mesh(resources.box.geometry, resources.box.material),
    new THREE.LineSegments(resources.frame.geometry, resources.frame.material))
  placeholder.name = 'glb-loading-placeholder'
  placeholder.scale.set(...glbSizeM(sizeMm))
  placeholder.position.y = placeholder.scale.y / 2
  resources.users++
  group.add(placeholder)
  return () => {
    placeholder.removeFromParent()
    if (--resources.users) return
    glbPlaceholders.delete(tracker)
    tracker.disposeGeometry(resources.box.geometry)
    tracker.disposeGeometry(resources.frame.geometry)
    tracker.disposeMaterial(resources.box.material)
    tracker.disposeMaterial(resources.frame.material)
  }
}

function trackGlbScenes(gltf: GLTF, tracker: ResourceTracker): void {
  // The scenes may share materials, geometries and texture images.
  for (const scene of new Set([gltf.scene, ...gltf.scenes])) tracker.trackObject(scene)
}

function hasRigidModelNodes(root: THREE.Object3D): boolean {
  let rigid = true
  root.traverse(node => {
    if (!rigid) return
    const prototype = Object.getPrototypeOf(node)
    rigid = !node.animations.length && node.onBeforeRender === onBeforeRender && node.onAfterRender === onAfterRender
      && node.onBeforeShadow === onBeforeShadow && node.onAfterShadow === onAfterShadow
    if (node instanceof THREE.Mesh && prototype === THREE.Mesh.prototype) {
      const materials = Array.isArray(node.material) ? node.material : [node.material]
      rigid &&= !node.morphTargetInfluences && !(node.geometry instanceof THREE.InstancedBufferGeometry)
        && node.raycast === THREE.Mesh.prototype.raycast
        && !node.customDepthMaterial && !node.customDistanceMaterial
        && materials.every(material => !(material instanceof THREE.ShaderMaterial)
          && material.onBeforeCompile === THREE.Material.prototype.onBeforeCompile
          && material.customProgramCacheKey === THREE.Material.prototype.customProgramCacheKey
          && material.onBeforeRender === THREE.Material.prototype.onBeforeRender)
    } else rigid &&= prototype === THREE.Group.prototype || prototype === THREE.Object3D.prototype
  })
  return rigid
}

// Only used after hasRigidModelNodes. Mesh.clone() constructs a disposable
// default geometry and material before copying the template's shared ones.
// Avoid those allocations for every trunk, crown and other rigid part.
function cloneRigidTemplate(source: THREE.Group): THREE.Group
function cloneRigidTemplate(source: THREE.Object3D): THREE.Object3D
function cloneRigidTemplate(source: THREE.Object3D): THREE.Object3D {
  const copy = source instanceof THREE.Mesh
    ? new THREE.Mesh(source.geometry, source.material).copy(source, false)
    : source.clone(false)
  for (const child of source.children) copy.add(cloneRigidTemplate(child))
  return copy
}

type EmbeddedModelAsset = {
  url: string
  request?: Promise<GLTF | undefined>
  scene?: THREE.Group
  separateInstances?: true
}
const embeddedModels = new WeakMap<ResourceTracker, WeakMap<EmbeddedAssetV2, EmbeddedModelAsset | null>>()

function embeddedModelAsset(asset: EmbeddedAssetV2 | undefined, tracker: ResourceTracker): EmbeddedModelAsset | undefined {
  if (asset?.mimeType !== 'model/gltf-binary') return
  let assets = embeddedModels.get(tracker)
  if (!assets) {
    assets = new WeakMap()
    embeddedModels.set(tracker, assets)
  }
  const cached = assets.get(asset)
  if (cached !== undefined) return cached ?? undefined
  const url = embeddedAssetUrl(asset)
  const entry = url ? { url } : null
  assets.set(asset, entry)
  return entry ?? undefined
}

async function fetchEmbeddedGlb(url: string, tracker: ResourceTracker): Promise<GLTF | undefined> {
  if (tracker.isDisposed()) return
  let gltf: GLTF | undefined
  try {
    const manager = new THREE.LoadingManager().setURLModifier(resourceUrl => {
      if (resourceUrl.startsWith('data:') || resourceUrl.startsWith('blob:')) return resourceUrl
      throw new Error('GLB dependencies must be embedded')
    })
    gltf = await new GLTFLoader(manager).loadAsync(url)
    if (!tracker.isDisposed()) {
      trackGlbScenes(gltf, tracker)
      return gltf
    }
  } catch {
    // The prop can still use its volume or card representation.
  }
  if (gltf) {
    const unused = new ResourceTracker()
    trackGlbScenes(gltf, unused)
    unused.disposeAll()
  }
  return undefined
}

function fitGlbTemplate(
  scene: THREE.Group, tracker: ResourceTracker, sizeMm: PropV2['sizeMm'], clone: () => THREE.Object3D,
  cacheKey: string, authored = false,
): THREE.Group {
  let scenes = fittedGlbTemplates.get(tracker)
  if (!scenes) {
    scenes = new WeakMap()
    fittedGlbTemplates.set(tracker, scenes)
  }
  let sizes = scenes.get(scene)
  if (!sizes) {
    sizes = new Map()
    scenes.set(scene, sizes)
  }
  const { width, height, depth } = sizeMm
  const key = JSON.stringify([cacheKey, authored ? 'authored' : [width, height, depth]])
  const cached = sizes.get(key)
  if (cached) return cloneRigidTemplate(cached)
  const fitted = normalizeLoadedGlbScene(clone(), sizeMm, authored)
  if (sizes.size >= 64) return fitted
  sizes.set(key, fitted)
  return cloneRigidTemplate(fitted)
}

async function mountEmbeddedGlb(
  group: PropNode3D, asset: EmbeddedModelAsset, prop: PropV2, tracker: ResourceTracker, cacheKey: string,
): Promise<THREE.Group | undefined> {
  const authored = usesAuthoredTokenTransform(prop.token)
  if (asset.separateInstances) {
    const gltf = await fetchEmbeddedGlb(asset.url, tracker)
    return gltf && !tracker.isDisposed() && !retired.has(group) ? mountUnsharedGlb(group, gltf, prop, authored) : undefined
  }
  const request = asset.request ??= fetchEmbeddedGlb(asset.url, tracker)
  const gltf = await request
  if (!gltf) {
    if (asset.request === request) asset.request = undefined
    return
  }
  if (tracker.isDisposed() || retired.has(group)) return
  if (asset.separateInstances) {
    // The first consumer claimed the animated scene. Each subsequent actor needs its own copy from the loader.
    const separate = await fetchEmbeddedGlb(asset.url, tracker)
    return separate && !tracker.isDisposed() && !retired.has(group) ? mountUnsharedGlb(group, separate, prop, authored) : undefined
  }
  if (asset.scene || (!gltf.animations.length && hasRigidModelNodes(gltf.scene))) {
    asset.scene = gltf.scene
    asset.request = undefined
    return fitGlbTemplate(gltf.scene, tracker, prop.sizeMm, () => gltf.scene.clone(true), cacheKey, authored)
  }
  asset.separateInstances = true
  asset.request = undefined
  return mountUnsharedGlb(group, gltf, prop, authored)
}

function mountUnsharedGlb(group: PropNode3D, gltf: GLTF, prop: PropV2, authored: boolean): THREE.Group {
  group.userData.staticBatchingDisabled = true
  const model = normalizeLoadedGlbScene(gltf.scene, prop.sizeMm, authored)
  // Preserve the engine's atmosphere and light pool when the model arrives.
  model.traverse(node => { if (node instanceof THREE.Light) node.layers.disableAll() })
  return model
}

function cloneResource<T extends { clone(): T }>(source: T, copies: WeakMap<T, T>, clone?: (value: T) => T): T {
  const existing = copies.get(source)
  if (existing) return existing
  const copy = clone ? clone(source) : source.clone()
  copies.set(source, copy)
  return copy
}

export function clonePackAssetScene(scene: THREE.Group, tracker: ResourceTracker, cacheKey = 'architecture', weathering = 0): THREE.Group {
  let resources = builtinHeroResources.get(tracker)
  if (!resources) {
    resources = { geometries: new WeakMap(), materials: new Map(), textures: new WeakMap() }
    builtinHeroResources.set(tracker, resources)
  }
  const { geometries, textures } = resources
  let materials = resources.materials.get(cacheKey)
  if (!materials) {
    materials = new WeakMap()
    resources.materials.set(cacheKey, materials)
  }
  const materialCopies = materials
  const copyMaterial = (source: THREE.Material) => {
    const existing = materialCopies.get(source)
    if (existing) return existing
    const copy = source.clone()
    if (weathering > 0 && copy instanceof THREE.MeshStandardMaterial
      && copy.metalness === 0 && !copy.transparent && copy.opacity === 1
      && !(copy instanceof THREE.MeshPhysicalMaterial && copy.transmission > 0)
      && !(copy.emissiveIntensity > 0 && (copy.emissiveMap || copy.emissive.r || copy.emissive.g || copy.emissive.b))) {
      copy.color.multiplyScalar(Math.max(0.9, 1 - weathering * 0.035))
      copy.roughness = Math.min(1, copy.roughness + weathering * 0.04)
    }
    for (const [key, texture] of Object.entries(source)) {
      if (!(texture instanceof THREE.Texture)) continue
      // The view owns the texture copy. Its decoded image still belongs to the cached scene.
      tracker.trackSharedTexture(texture)
      Reflect.set(copy, key, cloneResource(texture, textures, immutablePackImages.has(texture.source) ? cloneSurfaceTexture : undefined))
    }
    materialCopies.set(source, copy)
    return copy
  }
  const model = scene.getObjectByProperty('type', 'SkinnedMesh') ? cloneSkinnedScene(scene) : scene.clone(true)
  // Share draw resources among instances in this view so other views can dispose independently.
  model.traverse(node => {
    if (node instanceof THREE.Light) node.layers.disableAll()
    if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points) {
      node.geometry = cloneResource(node.geometry, geometries)
      node.material = Array.isArray(node.material) ? node.material.map(copyMaterial) : copyMaterial(node.material)
    }
  })
  return model as THREE.Group
}

export function applyTintToModel(model: THREE.Object3D, tint: string, tracker: ResourceTracker): void {
  const tintColor = new THREE.Color(tint)
  const cloned = new WeakMap<THREE.Material, THREE.Material>()
  const tintMaterial = (source: THREE.Material): THREE.Material => {
    const existing = cloned.get(source)
    if (existing) return existing
    const copy = tracker.trackMaterial(source.clone())
    if ('color' in copy && copy.color instanceof THREE.Color) {
      copy.color.multiply(tintColor)
    }
    copy.userData.tinted = true
    cloned.set(source, copy)
    return copy
  }
  model.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return
    node.material = Array.isArray(node.material) ? node.material.map(tintMaterial) : tintMaterial(node.material)
  })
}

function attachCandleGlowCue(model: THREE.Object3D, prop: PropV2, tracker: ResourceTracker): void {
  if (prop.category !== 'candle-cluster') return
  const bounds = new THREE.Box3().setFromObject(model)
  const topY = !bounds.isEmpty() && Number.isFinite(bounds.max.y) ? bounds.max.y : Math.max(0.18, prop.sizeMm.height / 1000)
  const color = prop.glow?.color ?? '#ffba66'
  const glowMaterial = tracker.trackMaterial(new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  }))
  const glowGeometry = tracker.trackGeometry(new THREE.SphereGeometry(Math.max(0.025, Math.min(0.075, topY * 0.14)), 8, 6))
  const cue = new THREE.Mesh(glowGeometry, glowMaterial)
  cue.name = 'candle-glow-cue'
  cue.position.set(0, topY + 0.015, 0)
  cue.castShadow = false
  cue.receiveShadow = false
  cue.userData.ignorePlacement = true
  model.add(cue)
}

function buildBuiltinHeroModel(
  scene: THREE.Group, prop: PropV2, tracker: ResourceTracker, pack: ThreeThemePack,
  weatheringLevel: WeatheringLevel, weathering: number,
): THREE.Group {
  const palette = pack.canUseCachedModel?.(prop) ? pack : undefined
  const age = palette && weatheringLevel !== 'clean' ? weathering : 0
  const cacheKey = JSON.stringify([pack.id, weatheringLevel, age])
  const clone = () => clonePackAssetScene(scene, tracker, cacheKey, age)
  let rigid = rigidGlbScenes.get(scene)
  if (rigid === undefined) {
    rigid = hasRigidModelNodes(scene)
    rigidGlbScenes.set(scene, rigid)
  }
  if (!rigid) {
    const animated = normalizeLoadedGlbScene(clone(), prop.sizeMm)
    if (prop.tint) applyTintToModel(animated, prop.tint, tracker)
    if (prop.category === 'candle-cluster') attachCandleGlowCue(animated, prop, tracker)
    return animated
  }
  const model = fitGlbTemplate(scene, tracker, prop.sizeMm, clone, cacheKey)
  const tint = prop.tint ? new THREE.Color(prop.tint) : undefined
  if (tint || (prop.modelSeed !== undefined && palette?.builtinMaterialMultiplier)) model.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return
    const color = (material: THREE.Material, seeded: boolean) => {
      const factors = seeded && prop.modelSeed !== undefined && palette?.builtinMaterialMultiplier?.(prop, material.name)
      const base = factors ? colorBuiltinMaterial(material, factors, tracker) : material
      return tint ? colorBuiltinMaterial(base, [tint.r, tint.g, tint.b], tracker) : base
    }
    node.material = Array.isArray(node.material) ? node.material.map(m => color(m, false)) : color(node.material, true)
  })
  if (prop.category === 'candle-cluster') attachCandleGlowCue(model, prop, tracker)
  return model
}

function mountBuiltinHeroModel(
  group: PropNode3D, prop: PropV2, packId: string, tracker: ResourceTracker,
  pack: ThreeThemePack, weatheringLevel: WeatheringLevel, weathering: number,
  addLight: (group: THREE.Object3D, light: BuiltPropLight) => void,
  onReplaced?: (object: THREE.Object3D) => void,
  detailModel?: (object: THREE.Object3D, imported?: boolean) => void,
  upgrade?: { eligible(): boolean; install(model: THREE.Group): void },
): Promise<void> | undefined {
  const explicit = parsePackAssetId(prop.packAssetId)
  const targetPackId = explicit && explicit.source !== 'builtin' ? explicit.packId : packId
  const packRequest = explicit?.source === 'builtin' ? undefined : getPackAssetManifest(targetPackId)
  const manifestRequest = explicit && explicit.source !== 'builtin' ? undefined : getBuiltinHeroManifest()
  const directPackModelUrl = explicit?.source === 'pack-model' && isPackAssetInstalled(explicit.packId)
    ? `${packAssetsDirectory}${explicit.packId}/${explicit.file}` : undefined
  if (!packRequest && !manifestRequest && !directPackModelUrl) return
  const seed = prop.modelSeed ?? prop.id
  const task = Promise.all([packRequest ?? Promise.resolve(null), manifestRequest ?? Promise.resolve(null)]).then(async ([overlay, manifest]) => {
    if (tracker.isDisposed() || retired.has(group) || upgrade?.eligible() === false) return
    if (manifestRequest && builtinHeroManifest !== manifestRequest) return
    if (packRequest && packManifestRequests.get(targetPackId) !== packRequest) return
    let url: string | null = null
    if (explicit) {
      if (explicit.source !== 'builtin' && !isPackAssetInstalled(explicit.packId)) return
      const map = new Map<string, PackAssetManifest | null>([[targetPackId, overlay]])
      url = resolveExplicitModelUrl(prop, map, manifest)
    } else {
      url = (overlay && resolvePackOverlayModelUrl(prop.category, packId, overlay, seed, prop.modelVariant))
        ?? (manifest && resolveBuiltinHeroModelUrl(prop.category, packId, manifest, seed, prop.modelVariant))
    }
    if (!url) return
    const scene = await loadBuiltinHeroScene(url)
    if (!scene || tracker.isDisposed() || retired.has(group) || upgrade?.eligible() === false
      || (manifestRequest && builtinHeroManifest !== manifestRequest)
      || (packRequest && packManifestRequests.get(targetPackId) !== packRequest)
      || (!explicit && pack.canUseCachedModel?.(prop) === false)) return
    const model = buildBuiltinHeroModel(scene, prop, tracker, pack, weatheringLevel, weathering)
    detailModel?.(model, explicit?.source === 'pack-model')
    tracker.trackObject(model)
    if (upgrade) {
      upgrade.install(model)
      return
    }
    const fallbacks = group.children.filter(child => !(child instanceof THREE.Light))
    let hasLight = group.children.some(child => child instanceof THREE.Light)
    group.add(model)
    for (const fallback of fallbacks) {
      const lights: THREE.Light[] = []
      fallback.traverse(node => { if (node instanceof THREE.Light) lights.push(node) })
      // The mounted light pool holds references to the original point lights.
      for (const light of lights) {
        group.attach(light)
        hasLight = true
      }
      fallback.removeFromParent()
      onReplaced?.(fallback)
    }
    if (prop.category === 'candle-cluster' && !hasLight && !prop.glow) {
      const height = Math.max(0.15, prop.sizeMm.height / 1000)
      addLight(group, { x: 0, y: height * 0.92, z: 0, color: '#ffba66', distance: 3.2, intensity: 1.05, flicker: 0.42 })
    }
    group.userData.animators = []
    group.userData.entity.tier = 'A'
  }).catch(() => {
    // Keep the procedural geometry if the model cannot be installed.
  })
  tracker.trackModel(task)
  return task
}

/** Keep the authored root and original light parents across detail changes. */
function managePropDetail(group: PropNode3D, tracker: ResourceTracker, load: (upgrade: {
  eligible(): boolean
  install(model: THREE.Group): void
}) => Promise<void> | undefined) {
  const fallbacks = group.children.filter(child => !(child instanceof THREE.Light))
  const animators = group.userData.animators
  const tier = group.userData.entity.tier
  const casts = fallbacks.some(fallback => {
    let casts = false
    fallback.traverse(node => { casts ||= node instanceof THREE.Mesh && node.castShadow })
    return casts
  })
  let enabled = false
  let pending = false
  let model: THREE.Group | undefined
  const showModel = () => {
    if (!model) return
    for (const fallback of fallbacks) fallback.removeFromParent()
    group.add(model)
    group.userData.animators = []
    group.userData.entity.tier = 'A'
  }
  propDetails.set(group, next => {
    if (next === enabled || tracker.isDisposed() || retired.has(group)) return
    enabled = next
    if (!enabled) {
      if (model?.parent === group) {
        model.removeFromParent()
        group.add(...fallbacks)
        group.userData.animators = animators
        group.userData.entity.tier = tier
      }
      return
    }
    if (model) return showModel()
    if (pending) return
    pending = true
    const task = load({
      eligible: () => enabled,
      install: loaded => {
        model = loaded
        for (const fallback of fallbacks) {
          const lights: THREE.Light[] = []
          fallback.traverse(node => { if (node instanceof THREE.Light) lights.push(node) })
          for (const light of lights) group.attach(light)
        }
        if (!casts) model.traverse(node => { node.castShadow = false })
        showModel()
      },
    })
    if (task) void task.finally(() => { pending = false })
    else pending = false
  })
}

type StaticModel = BuiltProp3D<THREE.Object3D>
const staticTemplates = new WeakMap<ResourceTracker, WeakMap<ThreeThemePack, Map<string, StaticModel>>>()
const maxStaticTemplates = 192

// Seeded foliage deforms each crown independently. Cache the unmodified
// subdivision and spherical UVs only. BufferGeometry.copy gives every pack
// fresh writable attributes and a separate disposal lifetime. Keep the real
// prototype and parameters for packs which inspect or clone the primitive.
const primitives = new Map<string, THREE.IcosahedronGeometry>()
const propThree: typeof THREE = {
  ...THREE,
  IcosahedronGeometry: new Proxy(THREE.IcosahedronGeometry, {
    construct(Type, args: [number?, number?], ctor) {
      const [radius = 1, detail = 0] = args
      if (!Number.isInteger(detail) || detail < 1 || detail > 3 || !(radius > 0 && Number.isFinite(radius))) {
        return Reflect.construct(Type, args, ctor)
      }
      const key = radius + '/' + detail
      let base = primitives.get(key)
      if (!base) {
        if (primitives.size >= 16) return Reflect.construct(Type, args, ctor)
        primitives.set(key, base = new Type(radius, detail))
      }
      const geometry: THREE.IcosahedronGeometry = Reflect.construct(THREE.BufferGeometry, [], ctor)
      Object.assign(geometry, { type: base.type })
      geometry.copy(base)
      geometry.userData = {}
      return geometry
    },
  }),
}

function buildPackProp(
  prop: ResolvedPropV2, pack: ThreeThemePack, tracker: ResourceTracker, quality: ThreeQuality,
  weatheringLevel: WeatheringLevel, weathering: number, texture?: THREE.Texture, resourceScope?: object,
): StaticModel | null {
  // Model-backed packs key their own texture and primitive libraries by
  // namespace. Keep the same Three identity they receive for architecture.
  const library = resourceScope && !pack.canUseCachedModel ? propThree : THREE
  const build = () => pack.buildProp(library, prop, {
    rand: seededRandom(prop.modelSeed ?? prop.id), embeddedTexture: texture, quality, resourceScope, weatheringLevel, weathering,
    joint: prop.joint, mount: prop.mount,
  })
  if (prop.modelSeed === undefined || prop.textureAssetId || prop.sideTextureAssetId || prop.modelAssetId
    || prop.token || prop.glow || !pack.canShareSeededModel?.(prop)) return build()
  let packs = staticTemplates.get(tracker)
  if (!packs) {
    packs = new WeakMap()
    staticTemplates.set(tracker, packs)
  }
  let models = packs.get(pack)
  if (!models) {
    models = new Map()
    packs.set(pack, models)
  }
  const { width, depth, height } = prop.sizeMm
  const key = JSON.stringify([pack.id, weatheringLevel, prop.category, prop.modelSeed, width, depth, height, quality, prop.tint, !!prop.isDecoration])
  const cached = models.get(key)
  if (cached) return { ...cached, object: cloneRigidTemplate(cached.object) }
  const result = build()
  // A detached template never inherits selection changes or another instance's local transform.
  if (models.size < maxStaticTemplates && result && !result.lights?.length && !result.animators?.length
    && hasRigidModelNodes(result.object)) {
    // Shared draw resources stay with the mounted view when a built-in asset replaces the fallback.
    const shared = { ...result, ownsDrawResources: undefined }
    models.set(key, { ...shared, object: cloneRigidTemplate(result.object) })
    return shared
  }
  return result
}

export function propGroundY(prop: ResolvedPropV2, floor: WorldViewV2['floor'], terrain?: TerrainProviderV2) {
  if (!terrain || hasAbsolutePropElevation(prop) || prop.roomId || prop.mount || prop.pinnedMount || prop.growth
    || (prop.spaceId && terrain.isExcavation?.(prop.spaceId))) return prop.elevationMm / 1000
  return terrain.getGroundHeightAt(prop.positionMm.x / 1000, prop.positionMm.y / 1000, prop.spaceId, prop.supportElevationMm) + (prop.elevationMm - floor.elevationMm) / 1000
}

export function buildPropNode(
  prop: ResolvedPropV2, view: WorldViewV2, pack: ThreeThemePack, tracker: ResourceTracker, quality: ThreeQuality,
  addLight: (group: THREE.Object3D, light: BuiltPropLight) => void = attachLight,
  terrainProvider?: TerrainProviderV2,
  onReplaced?: (object: THREE.Object3D) => void,
  resourceScope?: object,
  packs?: ReadonlyMap<string, ThreeThemePack>,
  features?: RenderFeatures,
): PropNode3D {
  const effectivePack = makePackResolver(pack, packs)(prop.packId)
  const effectivePackId = prop.packId ?? view.packId
  const weatheringLevel = resolveWeathering(view.environment, view.packId)
  const weathering = weatheringStrength(weatheringLevel)
  const recipes = effectivePack.renderRecipe?.surface
  const waterLayer = recipes ? setSurfaceDetailWater(tracker, view) : undefined
  const elevationMm = (prop.roomId ? view.rooms.find(room => room.id === prop.roomId)?.elevationMm : undefined) ?? view.floor.elevationMm
  const detailModel = recipes && ((object: THREE.Object3D, imported = false) => {
    object.traverse(node => {
      if (!(node instanceof THREE.Mesh) || /glass|glow|leaf|foliage|canopy|flare|shadow|decal/i.test(node.name)) return
      const detail = (material: THREE.Material) => {
        if (!(material instanceof THREE.MeshStandardMaterial) || /glass|glow|leaf|foliage|canopy|flame|decal/i.test(material.name)) return material
        if (material.emissiveMap || (material.emissiveIntensity > 0 && material.emissive.getHex() !== 0)) return material
        const name = [node.name, material.name, prop.category].join(' ')
        const kind: SurfaceDetailKind = /wood|bench|table|chest|chair|crate|barrel|post|fence|scaffold|door|trunk|twig|branch|stump|reed/i.test(name) ? 'wood' : 'stone'
        let localGrain: 'x' | 'y' | 'z' | undefined
        if (kind === 'wood') {
          if (!node.geometry.boundingBox) node.geometry.computeBoundingBox()
          const size = node.geometry.boundingBox?.getSize(new THREE.Vector3())
          if (size) localGrain = size.x >= Math.max(size.y, size.z) ? 'x' : size.y >= size.z ? 'y' : 'z'
        }
        return attachSurfaceDetail(material, tracker, { kind, recipe: recipes[kind], quality, elevationMm, waterLayer,
          localGrain, imported, mossTint: effectivePack.renderRecipe?.canopy?.leafTint })
      }
      node.material = Array.isArray(node.material) ? node.material.map(detail) : detail(node.material)
    })
  })
  const cacheKey = JSON.stringify([effectivePack.id, weatheringLevel])
  const relationModel = (prop.growth && buildContactGrowth(prop, effectivePack))
    || buildPropRelationModel(prop, effectivePack.getRelationStyle?.(), tracker)
  const embedded = embeddedModelAsset(prop.modelAssetId ? view.assets[prop.modelAssetId] : undefined, tracker)
  const loadTexture = () => prop.textureAssetId ? embeddedTexture(view.assets[prop.textureAssetId], tracker) : undefined
  const texture = embedded ? undefined : loadTexture()
  // The interactive fallback survives tier changes. Keep its tessellation
  // independent of the opening preset. Detached exports use full geometry.
  const fallbackQuality = features ? 'balanced' : quality
  const explicit = parsePackAssetId(prop.packAssetId)
  const builtinCandidate = !relationModel && allowsBuiltinHeroModel(prop) && !tracker.isDisposed()
  const packAllowsBuiltin = builtinCandidate && (Boolean(explicit) || effectivePack.canUseCachedModel?.(prop))
  const builtin = builtinCandidate && packAllowsBuiltin !== false
  const managed = !!features && builtin && !prop.packAssetId
  const seed = prop.modelSeed ?? prop.id
  const readyUrl = !managed && builtin && packAllowsBuiltin
    ? (explicit
      ? resolveExplicitModelUrl(prop, readyPackManifests, readyManifest)
      : ((readyPackManifests.get(effectivePackId) && resolvePackOverlayModelUrl(prop.category, effectivePackId, readyPackManifests.get(effectivePackId)!, seed, prop.modelVariant))
        ?? (readyManifest && resolveBuiltinHeroModelUrl(prop.category, effectivePackId, readyManifest, seed, prop.modelVariant))
        ?? null))
    : null
  const ready = readyUrl && readyModels.get(readyUrl)
  const model = ready && buildBuiltinHeroModel(ready, prop, tracker, effectivePack, weatheringLevel, weathering)
  const built = relationModel ?? (!embedded && !model && allowsPackModel(prop)
    ? buildPackProp(prop, effectivePack, tracker, fallbackQuality, weatheringLevel, weathering, texture, resourceScope) : null)
  const tier: PropEntity3D['tier'] = embedded || model || built ? 'A' : 'C'
  const scale = prop.scale ?? 1
  const width = prop.sizeMm.width / 1000
  const depth = prop.sizeMm.depth / 1000
  const height = Math.max(0.025, prop.sizeMm.height / 1000)
  const occupied = prop.token ? getTokenFootprintMm(prop.token, getTacticalGrid(view)) : undefined
  const footprintM: [number, number] = occupied ? [occupied.width / 1000, occupied.depth / 1000] : [width * scale, depth * scale]
  const group: PropNode3D = Object.assign(new THREE.Group(), {
    userData: {
      entity: { kind: 'prop' as const, id: prop.id, name: prop.name, category: prop.category, tier },
      footprintM,
      animators: built?.animators ?? [],
    },
  })
  group.name = 'prop'
  group.position.set(prop.positionMm.x / 1000, propGroundY(prop, view.floor, terrainProvider), prop.positionMm.y / 1000)
  group.rotation.y = -THREE.MathUtils.degToRad(prop.rotationDeg)
  group.scale.set(scale, scale, prop.mirrored ? -scale : scale)
  if (!features && quality === 'balanced' && (prop.isDecoration || prop.layer === 'ground')) {
    group.addEventListener('childadded', ({ child }) => child.traverse(node => { node.castShadow = false }))
  }
  const addFallback = (topTexture: THREE.Texture | undefined) => {
    const volumeKind = prefersGroundDecal(prop, topTexture) ? 'flat' : prop.volumeKind
    const fallback = volumeKind === prop.volumeKind ? prop : { ...prop, volumeKind }
    const fallbackTier = volumeKind && volumeKind !== 'flat' ? 'B' : 'C'
    const sideTexture = fallbackTier === 'B' && prop.sideTextureAssetId ? embeddedTexture(view.assets[prop.sideTextureAssetId], tracker) : undefined
    addFallbackMeshes(group, fallback, [width, height, depth], effectivePack, tracker, fallbackQuality, weatheringLevel, topTexture, sideTexture)
    detailModel?.(group, !!topTexture || !!sideTexture)
    group.userData.entity.tier = fallbackTier
  }
  let emitsLight = false
  if (model) {
    detailModel?.(model, explicit?.source === 'pack-model')
    group.add(model)
  } else if (embedded?.scene) {
    const scene = embedded.scene
    const mounted = fitGlbTemplate(scene, tracker, prop.sizeMm, () => scene.clone(true), cacheKey, usesAuthoredTokenTransform(prop.token))
    detailModel?.(mounted, true)
    group.add(mounted)
  } else if (embedded) {
    const removePlaceholder = addGlbPlaceholder(group, prop.sizeMm, tracker)
    tracker.trackModel(mountEmbeddedGlb(group, embedded, prop, tracker, cacheKey).then(model => {
      if (tracker.isDisposed()) return
      if (retired.has(group)) return removePlaceholder()
      if (model) {
        removePlaceholder()
        detailModel?.(model, true)
        group.add(model)
      } else {
        addFallback(loadTexture())
        removePlaceholder()
        tracker.trackObject(group)
      }
    }).catch(() => {
      // Retain the placeholder if the pack's fallback also fails to build.
    }))
  } else if (built) {
    detailModel?.(built.object, !!texture)
    built.object.traverse(node => {
      if (node instanceof THREE.PointLight && node.intensity > 0) emitsLight = true
      if (node instanceof THREE.Mesh) {
        if (built.castShadow === false || (built.castShadow === true && node === built.object)) node.castShadow = built.castShadow
        if (built.receiveShadow !== undefined) node.receiveShadow = built.receiveShadow
      }
    })
    group.add(built.object)
    for (const light of built.lights ?? []) {
      addLight(group, light)
      emitsLight ||= light.intensity > 0
    }
  } else {
    addFallback(texture)
  }
  if (prop.glow && !emitsLight) {
    addLight(group, { x: 0, y: Math.max(0.1 / scale, height * 0.75), z: 0, color: prop.glow.color,
      distance: Math.max(0.1, prop.glow.radiusMm / 1000), intensity: prop.glow.intensity, flicker: prop.glow.flicker })
    emitsLight = true
  } else if (prop.category === 'candle-cluster' && model && !emitsLight) {
    addLight(group, { x: 0, y: Math.max(0.1 / scale, height * 0.92), z: 0, color: '#ffba66',
      distance: 3.2, intensity: 1.05, flicker: 0.42 })
  }
  if (managed && features) {
    managePropDetail(group, tracker, upgrade => mountBuiltinHeroModel(group, prop, effectivePackId, tracker, effectivePack,
      weatheringLevel, weathering, addLight, undefined, detailModel, upgrade))
    applyPropRenderFeatures([group], features)
  } else if (builtin && !model) {
    mountBuiltinHeroModel(group, prop, effectivePackId, tracker, effectivePack, weatheringLevel, weathering, addLight,
      built?.ownsDrawResources ? onReplaced : undefined, detailModel)
  }
  return tracker.trackObject(group, !!built)
}

function topDownScene(object: THREE.Object3D) {
  const bounds = new THREE.Box3().setFromObject(object)
  if (bounds.isEmpty()) return null
  const size = bounds.getSize(new THREE.Vector3())
  const center = bounds.getCenter(new THREE.Vector3())
  const half = Math.max(0.01, size.x, size.z) * 0.61
  const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0.01, size.y + 8)
  camera.up.set(0, 0, -1)
  camera.position.set(center.x, bounds.max.y + 3, center.z)
  camera.lookAt(center)
  const scene = new THREE.Scene()
  const key = new THREE.DirectionalLight('#ffe7ca', 2.2)
  key.position.set(center.x - 3, bounds.max.y + 6, center.z - 4)
  key.target.position.copy(center)
  scene.add(object, key, key.target, new THREE.HemisphereLight('#fff5e9', '#756f67', 1.9))
  return { scene, camera }
}

/** Render the selected model offscreen on the existing WebGL context.
 * Materials and skeletons belong to the thumbnail. Geometry and maps belong
 * to the live model and must never be disposed by the preview. */
export async function previewPropTopDown(renderer: THREE.WebGLRenderer, prop: PropNode3D, cancelled: () => boolean) {
  const size = 112
  const target = new THREE.WebGLRenderTarget(size, size, { samples: 4, colorSpace: THREE.SRGBColorSpace })
  const materials = new Map<THREE.Material, THREE.Material>()
  const clones = new Set<THREE.Skeleton | THREE.InstancedMesh>()
  function copyMaterial(source: THREE.Material) {
    const cached = materials.get(source)
    if (cached) return cached
    const copy = source.clone()
    // Offscreen targets normally skip display tone mapping. Match the ACES
    // view used for a standalone top-down bake without touching the live camera.
    if (copy.toneMapped && !(copy instanceof THREE.ShaderMaterial)) {
      copy.onBeforeCompile = shader => {
        shader.uniforms.toneMappingExposure = { value: 1 }
        shader.fragmentShader = '#include <tonemapping_pars_fragment>\n' + shader.fragmentShader.replace(
          '#include <tonemapping_fragment>', 'gl_FragColor.rgb = ACESFilmicToneMapping(gl_FragColor.rgb);')
      }
    }
    materials.set(source, copy)
    return copy
  }
  try {
    const copy = cloneSkinnedScene(prop)
    copy.position.set(0, 0, 0)
    copy.rotation.set(0, 0, 0)
    copy.scale.setScalar(1)
    copy.traverse(node => {
      if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points || node instanceof THREE.Sprite) {
        node.material = Array.isArray(node.material) ? node.material.map(copyMaterial) : copyMaterial(node.material)
      }
      if (node instanceof THREE.SkinnedMesh) clones.add(node.skeleton)
      if (node instanceof THREE.InstancedMesh) clones.add(node)
    })
    const setup = topDownScene(copy)
    if (!setup) return null
    const { scene, camera } = setup
    if (renderer.extensions.has('KHR_parallel_shader_compile')) {
      const previous = renderer.getRenderTarget()
      let ready
      try {
        renderer.setRenderTarget(target)
        ready = renderer.compileAsync(scene, camera)
      } finally {
        renderer.setRenderTarget(previous)
      }
      await ready
    }
    if (cancelled()) return null
    const previous = renderer.getRenderTarget()
    const color = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha()
    try {
      renderer.setRenderTarget(target)
      renderer.setClearColor(0, 0)
      renderer.render(scene, camera)
    } finally {
      renderer.setClearColor(color, alpha)
      renderer.setRenderTarget(previous)
    }
    const pixels = new Uint8Array(size * size * 4)
    await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size, pixels)
    if (cancelled()) return null
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    const image = ctx.createImageData(size, size)
    for (let y = 0; y < size; y++) {
      const start = (size - 1 - y) * size * 4
      image.data.set(pixels.subarray(start, start + size * 4), y * size * 4)
    }
    ctx.putImageData(image, 0, 0)
    return canvas.toDataURL('image/png')
  } finally {
    for (const material of materials.values()) material.dispose()
    for (const clone of clones) clone.dispose()
    target.dispose()
  }
}

export function bakePropTopDownDataUrl(prop: PropV2, pack: ThreeThemePack, sizePx = 128): string | null {
  if (typeof document === 'undefined' || !Number.isFinite(sizePx) || sizePx < 1) return null
  const tracker = new ResourceTracker()
  let renderer: THREE.WebGLRenderer | undefined
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('webgl2', { alpha: true, antialias: true, preserveDrawingBuffer: true })
    if (!context) return null
    renderer = new THREE.WebGLRenderer({ canvas, context, alpha: true, antialias: true, preserveDrawingBuffer: true })
    renderer.setSize(Math.floor(sizePx), Math.floor(sizePx), false)
    renderer.setClearColor(0x000000, 0)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping

    const built = pack.buildProp(THREE, prop, { rand: seededRandom(prop.modelSeed ?? prop.id), quality: 'high' })
    if (!built) return null
    const object = tracker.trackObject(built.object, true)
    const setup = topDownScene(object)
    if (!setup) return null
    const { scene, camera } = setup
    renderer.render(scene, camera)
    return canvas.toDataURL('image/png')
  } catch {
    return null
  } finally {
    tracker.disposeAll()
    renderer?.dispose()
    renderer?.forceContextLoss()
  }
}
