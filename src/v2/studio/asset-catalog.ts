import {
  getPackPropLabel,
  packAssetManifestSchema,
  packIdPattern,
  type AssetUsageRole,
  type MaterialCategory,
  type OpeningAssetRefV2,
  type OpeningStyleKind,
  type PackAssetManifest,
  type PropCategory,
} from '@sceneweave/core'
import {
  effectivePersonalAssetRoles,
  makeThumbCacheKey,
  type PersonalAssetItemV2,
} from '@sceneweave/storage'
import type {
  InstalledPackSummary,
  UnifiedAssetEntry,
  UnifiedAssetFilter,
} from './asset-catalog-types.js'
import {
  BUILTIN_HERO_MODEL_META,
  BUILTIN_OPENING_PRESETS,
  FANTASY_PACK_ARCH_META,
  FANTASY_PACK_MODEL_META,
  FANTASY_PACK_SURFACE_META,
  type SurfaceTargetKey,
} from './pack-asset-metadata.js'
import { PROP_CATALOG, PROP_GROUP_LABELS } from './prop-catalog.js'

declare const __SCENEWEAVE_ASSET_PACKS__: readonly string[] | undefined

export interface HeroModelEntry {
  id: string
  category: string
  file: string
  packIds?: readonly string[]
  license: string
  defaultSizeMm?: { width: number; depth: number; height: number }
}

export interface HeroModelsManifest {
  format: 'sceneweave-hero-models'
  schemaVersion: 1
  license: string
  attribution: string
  models: HeroModelEntry[]
}

interface ProceduralSurfacePreset {
  material: MaterialCategory
  name: string
  targets: readonly SurfaceTargetKey[]
  tags: readonly string[]
}

const PROCEDURAL_SURFACE_PRESETS: readonly ProceduralSurfacePreset[] = [
  { material: 'wood-floor', name: '木地板', targets: ['floor', 'wall', 'roof'], tags: ['奇幻', '酒馆', '民居', '木质'] },
  { material: 'stone-floor', name: '石地板', targets: ['floor', 'wall', 'roof', 'path'], tags: ['奇幻', '石材', '建筑'] },
  { material: 'basalt-floor', name: '玄武岩地面', targets: ['floor', 'wall', 'terrain'], tags: ['奇幻', '石材', '城防'] },
  { material: 'dirt-floor', name: '夯土地面', targets: ['floor', 'terrain', 'path'], tags: ['奇幻', '民居', '自然'] },
  { material: 'ground-grass', name: '草地', targets: ['terrain', 'floor'], tags: ['奇幻', '植被', '自然'] },
  { material: 'ground-moss', name: '苔藓地', targets: ['terrain', 'floor'], tags: ['奇幻', '植被', '自然'] },
  { material: 'ground-loam', name: '壤土', targets: ['terrain', 'path'], tags: ['奇幻', '自然'] },
  { material: 'ground-gravel', name: '碎石地', targets: ['terrain', 'path'], tags: ['奇幻', '石材', '自然'] },
  { material: 'ground-rock', name: '裸岩地', targets: ['terrain', 'wall'], tags: ['奇幻', '石材', '自然'] },
  { material: 'water-stream', name: '溪流水面', targets: ['terrain'], tags: ['奇幻', '自然'] },
  { material: 'path-gravel', name: '砾石小径', targets: ['path', 'terrain'], tags: ['奇幻', '石材', '道路'] },
  { material: 'path-cobble', name: '鹅卵石路', targets: ['path', 'floor'], tags: ['奇幻', '石材', '道路', '民居'] },
  { material: 'bridge-timber', name: '木桥桥面', targets: ['path', 'floor'], tags: ['奇幻', '木质', '道路'] },
]

const SURFACE_FALLBACK_MATERIAL: Readonly<Record<string, MaterialCategory>> = {
  plaster: 'stone-floor',
  brick: 'stone-floor',
  'red-brick': 'stone-floor',
  'uneven-stone': 'ground-rock',
  cobble: 'path-cobble',
  'round-tiles': 'stone-floor',
  'round-tiles-neutral': 'basalt-floor',
  'wood-light': 'wood-floor',
  'wood-dark': 'wood-floor',
  grass: 'ground-grass',
  gravel: 'path-gravel',
}

const ARCH_DOOR_FRAME_SLOTS = new Set(['door-frame'])
const ARCH_DOOR_LEAF_SLOTS = new Set(['door-leaf'])
const ARCH_WINDOW_SLOTS = new Set(['window-wide', 'window-thin'])
const ARCH_SHUTTER_SLOTS = new Set(['shutters-wide', 'shutters-thin'])

const packManifestCache = new Map<string, Promise<PackAssetManifest | null>>()
let heroManifestCache: Promise<HeroModelsManifest | null> | undefined

function defaultBaseUrl(): string {
  const base = import.meta.env?.BASE_URL
  return typeof base === 'string' && base.length > 0 ? (base.endsWith('/') ? base : `${base}/`) : '/'
}

function getInstalledPackIds(): readonly string[] {
  return typeof __SCENEWEAVE_ASSET_PACKS__ === 'undefined' ? [] : __SCENEWEAVE_ASSET_PACKS__
}

/** Clear cached manifest promises (primarily for tests). */
export function clearAssetCatalogCache(): void {
  packManifestCache.clear()
  heroManifestCache = undefined
}

/**
 * Load and validate an installed external CC0 pack manifest once.
 * Uninstalled packs return `null` immediately without issuing a network request.
 */
export async function loadPackManifestCached(
  packId: string,
  installedPackIds?: readonly string[],
): Promise<PackAssetManifest | null> {
  if (!packIdPattern.test(packId)) return null
  const installed = installedPackIds ?? getInstalledPackIds()
  if (!installed.includes(packId)) return null
  const base = defaultBaseUrl()
  const key = `${base}::${packId}`
  let pending = packManifestCache.get(key)
  if (!pending) {
    pending = (async () => {
      try {
        const response = await fetch(`${base}assets/packs/${packId}/manifest.json`)
        if (!response.ok) return null
        const parsed = packAssetManifestSchema.safeParse(await response.json())
        if (!parsed.success || parsed.data.packId !== packId) return null
        return parsed.data
      } catch {
        return null
      }
    })()
    packManifestCache.set(key, pending)
  }
  return pending
}

/** Load and cache the built-in MIT hero models manifest from `assets/models/manifest.json`. */
export async function loadHeroModelsManifestCached(): Promise<HeroModelsManifest | null> {
  if (!heroManifestCache) {
    const base = defaultBaseUrl()
    heroManifestCache = (async () => {
      try {
        const response = await fetch(`${base}assets/models/manifest.json`)
        if (!response.ok) return null
        const json: unknown = await response.json()
        if (!json || typeof json !== 'object') return null
        const candidate = json as Partial<HeroModelsManifest>
        if (candidate.format !== 'sceneweave-hero-models' || candidate.schemaVersion !== 1 || !Array.isArray(candidate.models)) {
          return null
        }
        return candidate as HeroModelsManifest
      } catch {
        return null
      }
    })()
  }
  return heroManifestCache
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map(v => v.trim()).filter(Boolean))]
}

function uniqueRoles(values: readonly AssetUsageRole[]): AssetUsageRole[] {
  return [...new Set(values)]
}

function buildArchOpeningRef(packId: string, slot: string, file: string): {
  roles: AssetUsageRole[]
  openingKind?: 'door' | 'window'
  openingAssetRef?: OpeningAssetRefV2
} {
  if (ARCH_DOOR_FRAME_SLOTS.has(slot)) {
    return { roles: ['door', 'architecture'], openingKind: 'door', openingAssetRef: { source: 'pack', packId, frameFile: file } }
  }
  if (ARCH_DOOR_LEAF_SLOTS.has(slot)) {
    return { roles: ['door', 'architecture'], openingKind: 'door', openingAssetRef: { source: 'pack', packId, leafFile: file } }
  }
  if (ARCH_WINDOW_SLOTS.has(slot)) {
    return { roles: ['window', 'architecture'], openingKind: 'window', openingAssetRef: { source: 'pack', packId, windowFile: file } }
  }
  if (ARCH_SHUTTER_SLOTS.has(slot)) {
    return { roles: ['window', 'architecture'], openingKind: 'window', openingAssetRef: { source: 'pack', packId, shutterFile: file } }
  }
  return { roles: ['architecture', 'prop'] }
}

function fallbackDisplayName(file: string): string {
  const base = file.split('/').pop() ?? file
  return base.replace(/\.glb$/i, '').replace(/[-_]+/g, ' ')
}

export interface BuildUnifiedCatalogParams {
  packManifests: readonly PackAssetManifest[]
  heroModels?: readonly HeroModelEntry[]
  personalItems: readonly PersonalAssetItemV2[]
  activePackId?: string
  baseUrl?: string
}

export interface UnifiedAssetCatalog {
  entries: UnifiedAssetEntry[]
  packSummaries: InstalledPackSummary[]
}

/**
 * Merge external CC0 packs, built-in MIT hero GLBs, built-in procedural presets,
 * and personal library items into a single searchable catalog.
 */
export function buildUnifiedCatalog(params: BuildUnifiedCatalogParams): UnifiedAssetCatalog {
  const { packManifests, heroModels = [], personalItems, activePackId } = params
  const rawBase = params.baseUrl ?? defaultBaseUrl()
  const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`

  const entries: UnifiedAssetEntry[] = []
  const packSummaries: InstalledPackSummary[] = []
  const propCatalogByCategory = new Map(PROP_CATALOG.map(item => [item.category, item]))

  // 1. External CC0 packs
  for (const manifest of packManifests) {
    const { packId, version, license, attribution } = manifest
    const packRoot = `${base}assets/packs/${packId}/`
    let variantCount = 0

    for (const model of manifest.models) {
      const files = model.variants?.length ? model.variants : [model.file]
      const catMeta = FANTASY_PACK_MODEL_META[model.category]
      const catalogItem = propCatalogByCategory.get(model.category as PropCategory)

      files.forEach((variantFile, index) => {
        variantCount++
        const fileMeta = catMeta?.variants[variantFile]
        const variantName = model.variantNames?.[index]
          ?? (files.length === 1 ? model.name : undefined)
          ?? fileMeta?.name
          ?? (model.name ? `${model.name} ${index + 1}` : undefined)
          ?? (catMeta ? `${catMeta.label}${files.length > 1 ? ` ${index + 1}` : ''}` : fallbackDisplayName(variantFile))
        const roles = uniqueRoles(model.roles ?? fileMeta?.roles ?? catMeta?.roles ?? ['prop'])
        const tags = uniqueStrings([
          ...(model.tags ?? []),
          ...(fileMeta?.tags ?? catMeta?.tags ?? []),
        ])
        const sizeMm = model.defaultSizeMm ?? fileMeta?.sizeMm ?? catalogItem?.defaultSizeMm

        entries.push({
          id: `cc0:${packId}:${model.category}:${variantFile}`,
          name: variantName,
          source: 'cc0-pack',
          sourceLabel: 'CC0 3D',
          roles,
          tags,
          packId,
          packVersion: version,
          propCategory: model.category as PropCategory,
          modelFile: variantFile,
          modelVariant: index,
          packAssetId: `${packId}:${variantFile}`,
          sizeMm: sizeMm ? { ...sizeMm } : undefined,
          layer: catalogItem?.layer,
          thumbnailUrl: model.thumbnail ? `${packRoot}${model.thumbnail}` : undefined,
          bakeModelUrl: `${packRoot}${variantFile}`,
          thumbCacheKey: makeThumbCacheKey(`pack:${packId}`, version, variantFile, 'card'),
          license: model.license,
        })
      })
    }

    let archCount = 0
    for (const [slot, files] of Object.entries(manifest.architecture ?? {})) {
      const slotMeta = FANTASY_PACK_ARCH_META[slot]
      const manifestSlotMeta = manifest.architectureMeta?.[slot]
      files.forEach((file, index) => {
        archCount++
        const fileMeta = slotMeta?.files[file]
        const archInfo = buildArchOpeningRef(packId, slot, file)
        const roles = uniqueRoles(manifestSlotMeta?.roles ?? fileMeta?.roles ?? slotMeta?.roles ?? archInfo.roles)
        const tags = uniqueStrings([
          ...(manifestSlotMeta?.tags ?? []),
          ...(fileMeta?.tags ?? slotMeta?.tags ?? []),
        ])
        const name = manifestSlotMeta?.variantNames?.[index]
          ?? fileMeta?.name
          ?? (manifestSlotMeta?.name ? `${manifestSlotMeta.name}${files.length > 1 ? ` ${index + 1}` : ''}` : undefined)
          ?? (slotMeta ? `${slotMeta.label}${files.length > 1 ? ` ${index + 1}` : ''}` : fallbackDisplayName(file))
        const sizeMm = fileMeta?.sizeMm ?? slotMeta?.defaultSizeMm

        entries.push({
          id: `cc0:${packId}:arch:${slot}:${file}`,
          name,
          source: 'cc0-pack',
          sourceLabel: 'CC0 3D',
          roles,
          tags,
          packId,
          packVersion: version,
          archSlot: slot,
          modelFile: file,
          modelVariant: index,
          packAssetId: archInfo.openingAssetRef ? undefined : `${packId}:arch/${slot}:${index}`,
          openingKind: archInfo.openingKind,
          openingAssetRef: archInfo.openingAssetRef,
          sizeMm: sizeMm ? { ...sizeMm } : undefined,
          bakeModelUrl: `${packRoot}${file}`,
          thumbCacheKey: makeThumbCacheKey(`pack:${packId}`, version, file, 'card'),
          license,
        })
      })
    }

    const textureEntries = Object.entries(manifest.textures ?? {})
    for (const [surfaceKey, tex] of textureEntries) {
      const meta = FANTASY_PACK_SURFACE_META[surfaceKey]
      const repeatMeters = tex.repeatMeters ?? meta?.repeatMeters ?? [2.4, 2.4]
      const tileSizeMm = Math.max(100, Math.round(repeatMeters[0] * 1000))
      const tags = uniqueStrings([...(tex.tags ?? []), ...(meta?.tags ?? [])])

      entries.push({
        id: `cc0:${packId}:surface:${surfaceKey}`,
        name: tex.name ?? meta?.name ?? surfaceKey,
        source: 'cc0-pack',
        sourceLabel: 'CC0 材质',
        roles: ['surface'],
        tags,
        packId,
        packVersion: version,
        surfaceAssetRef: { source: 'pack', packId, surfaceKey, tileSizeMm },
        fallbackMaterial: SURFACE_FALLBACK_MATERIAL[surfaceKey] ?? 'stone-floor',
        surfaceTargets: meta?.targets ?? ['floor', 'wall', 'terrain', 'path', 'roof'],
        tileSizeMm,
        thumbnailUrl: `${packRoot}${tex.color}`,
        license,
      })
    }

    const tokens = manifest.tokens ?? []
    for (const token of tokens) {
      const tags = uniqueStrings(['奇幻', '角色', '棋子', token.group ?? ''])
      entries.push({
        id: `cc0:${packId}:token:${token.id}`,
        name: token.name,
        source: 'cc0-pack',
        sourceLabel: 'CC0 3D',
        roles: ['token'],
        tags,
        packId,
        packVersion: version,
        modelFile: token.file,
        sizeMm: { ...token.sizeMm },
        tokenId: token.id,
        tokenGroup: token.group,
        thumbnailUrl: token.thumbnail ? `${packRoot}${token.thumbnail}` : undefined,
        bakeModelUrl: `${packRoot}${token.file}`,
        thumbCacheKey: makeThumbCacheKey(`pack:${packId}`, version, token.file, 'card'),
        license: token.license,
      })
    }

    packSummaries.push({
      packId,
      version,
      license,
      attribution,
      installed: true,
      modelCount: manifest.models.length,
      variantCount,
      archCount,
      surfaceCount: textureEntries.length,
      tokenCount: tokens.length,
    })
  }

  // 2. Built-in MIT hero GLBs
  for (const model of heroModels) {
    const meta = BUILTIN_HERO_MODEL_META[model.id]
    const catalogItem = propCatalogByCategory.get(model.category as PropCategory)
    const sizeMm = model.defaultSizeMm ?? meta?.defaultSizeMm ?? catalogItem?.defaultSizeMm
    entries.push({
      id: `builtin-glb:${model.id}`,
      name: meta?.name ?? `${catalogItem?.label ?? model.category}（内置）`,
      source: 'builtin-glb',
      sourceLabel: '内置 3D',
      roles: uniqueRoles(meta?.roles ?? ['prop']),
      tags: uniqueStrings(meta?.tags ?? []),
      propCategory: model.category as PropCategory,
      modelFile: model.file,
      sizeMm: sizeMm ? { ...sizeMm } : undefined,
      layer: catalogItem?.layer,
      bakeModelUrl: `${base}assets/models/${model.file}`,
      thumbCacheKey: makeThumbCacheKey('builtin-glb', 'v1', model.file, 'card'),
      license: model.license,
    })
  }

  // 3. Built-in procedural catalog (props + openings + surfaces)
  for (const item of PROP_CATALOG) {
    const label = activePackId ? getPackPropLabel(activePackId, item.category) : item.label
    entries.push({
      id: `procedural:prop:${item.category}`,
      name: label,
      source: 'procedural',
      sourceLabel: '程序化',
      roles: ['prop'],
      tags: uniqueStrings([PROP_GROUP_LABELS[item.group], ...item.keywords]),
      propCategory: item.category,
      sizeMm: { ...item.defaultSizeMm },
      layer: item.layer,
    })
  }

  for (const preset of BUILTIN_OPENING_PRESETS) {
    entries.push({
      id: `procedural:${preset.kind}:${preset.id}`,
      name: preset.name,
      source: 'procedural',
      sourceLabel: '程序化',
      roles: uniqueRoles(preset.roles),
      tags: uniqueStrings(preset.tags),
      openingKind: preset.kind,
      openingStyle: preset.id as OpeningStyleKind,
      sizeMm: { width: preset.defaultWidthMm, depth: 200, height: preset.defaultHeightMm },
    })
  }

  for (const surface of PROCEDURAL_SURFACE_PRESETS) {
    entries.push({
      id: `procedural:surface:${surface.material}`,
      name: surface.name,
      source: 'procedural',
      sourceLabel: '程序化',
      roles: ['surface'],
      tags: uniqueStrings(surface.tags),
      fallbackMaterial: surface.material,
      surfaceTargets: surface.targets,
      tileSizeMm: 2000,
    })
  }

  // 4. Personal asset library items
  for (const item of personalItems) {
    const roles = effectivePersonalAssetRoles(item)
    const isDoor = roles.includes('door')
    const isWindow = roles.includes('window')
    const isSurface = roles.includes('surface')
    const modelAssetId = item.modelAsset ? `personal-${item.id}-model` : undefined
    const textureAssetId = item.textureAsset ? `personal-${item.id}-texture` : undefined
    const tileSizeMm = item.tileSizeMm ?? 2000

    entries.push({
      id: `personal:${item.id}`,
      name: item.name,
      source: 'personal',
      sourceLabel: '个人素材',
      roles,
      tags: uniqueStrings(item.tags),
      propCategory: item.category,
      sizeMm: { ...item.sizeMm },
      tileSizeMm,
      layer: item.layer,
      volumeKind: item.volumeKind,
      tokenFootprint: item.tokenFootprint ? structuredClone(item.tokenFootprint) : undefined,
      thumbnailUrl: item.previewAsset?.dataUrl ?? item.textureAsset?.dataUrl,
      personalItemId: item.id,
      openingKind: isDoor ? 'door' : isWindow ? 'window' : undefined,
      openingAssetRef: (isDoor || isWindow) && (modelAssetId || textureAssetId)
        ? {
            source: 'embedded',
            ...(modelAssetId && { modelAssetId }),
            ...(textureAssetId && { textureAssetId }),
          }
        : undefined,
      surfaceAssetRef: isSurface && textureAssetId
        ? { source: 'embedded', assetId: textureAssetId, tileSizeMm }
        : undefined,
      surfaceTargets: isSurface ? ['floor', 'wall', 'terrain', 'path', 'roof'] : undefined,
    })
  }

  return { entries, packSummaries }
}

/** Filter unified catalog entries by role, source, pack, opening kind, surface target, favorites, tags, and search query. */
export function filterUnifiedAssets(
  entries: readonly UnifiedAssetEntry[],
  filter: UnifiedAssetFilter,
): UnifiedAssetEntry[] {
  const requiredTags = (filter.tags ?? []).map(t => t.trim()).filter(Boolean)
  const terms = (filter.query ?? '').normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean)

  return entries.filter(entry => {
    if (filter.role && filter.role !== 'all' && !entry.roles.includes(filter.role)) return false
    if (filter.source && filter.source !== 'all' && entry.source !== filter.source) return false
    if (filter.packId && filter.packId !== 'all' && entry.packId !== filter.packId) return false
    if (filter.openingKind && entry.openingKind !== filter.openingKind) return false
    if (filter.surfaceTarget && !entry.surfaceTargets?.includes(filter.surfaceTarget)) return false
    if (filter.favoritesOnly && !filter.favoriteIds?.has(entry.id)) return false
    if (requiredTags.length > 0 && !requiredTags.every(tag => entry.tags.includes(tag))) return false
    if (terms.length > 0) {
      const searchable = [
        entry.name,
        ...entry.tags,
        entry.propCategory ?? '',
        entry.sourceLabel,
        entry.id,
        entry.packAssetId ?? '',
        entry.archSlot ?? '',
      ].join(' ').normalize('NFKC').toLowerCase()
      if (!terms.every(term => searchable.includes(term))) return false
    }
    return true
  })
}

/** Async convenience loader that reads installed pack manifests and hero manifest, then builds the unified catalog. */
export async function loadUnifiedAssetCatalog(
  personalItems: readonly PersonalAssetItemV2[],
  activePackId?: string,
): Promise<UnifiedAssetCatalog> {
  const installedIds = [...new Set(getInstalledPackIds().filter(id => packIdPattern.test(id)))].sort()
  const [packManifestResults, heroManifest] = await Promise.all([
    Promise.all(installedIds.map(id => loadPackManifestCached(id, installedIds))),
    loadHeroModelsManifestCached(),
  ])
  const packManifests = packManifestResults.filter((m): m is PackAssetManifest => m !== null)
  return buildUnifiedCatalog({
    packManifests,
    heroModels: heroManifest?.models ?? [],
    personalItems,
    activePackId,
  })
}
