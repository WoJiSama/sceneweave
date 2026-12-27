import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankWorld, packAssetManifestSchema } from '@sceneweave/core'
import { planPropFill } from '@sceneweave/generators'
import { FILL_VARIANT_SEEDS } from '../generators/prop-fill.js'
import type { PersonalAssetItemV2 } from '@sceneweave/storage'
import {
  buildUnifiedCatalog,
  clearAssetCatalogCache,
  filterUnifiedAssets,
  loadPackManifestCached,
  type HeroModelsManifest,
} from './asset-catalog.js'
import { catalogFillItem, propFillItem } from './fill-palette.js'
import { describeHouse, FEATURED_HOUSE_IDS } from './asset-catalog-houses.js'
import {
  houseAssetCatalogId, houseKeysFromAssetCatalogIds, propAssetCatalogId, propCatalogKey, propKeysFromAssetCatalogIds,
} from './catalog-preferences.js'
import { furnitureSets } from './furniture.js'
import { PROP_CATALOG, PROP_MODULE_PRESETS } from './prop-catalog.js'
import { bakePersonalModelThumbnails, requestLazyModelThumb } from './thumb-baker.js'

const fantasyManifest = packAssetManifestSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'public/assets/packs/fantasy-medieval/manifest.json'), 'utf8')),
)
const heroManifest = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/assets/models/manifest.json'), 'utf8'),
) as HeroModelsManifest

const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII='
const previewDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const glbDataUrl = 'data:model/gltf-binary;base64,Z2xURgIAAABIAAAANAAAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3t9XX0g'

const personalItems: PersonalAssetItemV2[] = [
  {
    id: 'my-oak-door',
    name: '自制橡木门',
    category: 'generic',
    layer: 'object',
    sizeMm: { width: 1000, depth: 180, height: 2100 },
    tags: ['奇幻', '木质', '自定义'],
    roles: ['door', 'architecture'],
    modelAsset: { mimeType: 'model/gltf-binary', dataUrl: glbDataUrl },
    textureAsset: { mimeType: 'image/png', dataUrl: pngDataUrl, pixelWidth: 1, pixelHeight: 1 },
    previewAsset: { mimeType: 'image/png', dataUrl: previewDataUrl, pixelWidth: 1, pixelHeight: 1 },
    createdAt: 10,
    updatedAt: 20,
  },
  {
    id: 'my-stone-tile',
    name: '自制石砖地',
    category: 'generic',
    layer: 'ground',
    sizeMm: { width: 2000, depth: 2000, height: 0 },
    tags: ['石材', '自定义'],
    roles: ['surface'],
    tileSizeMm: 1800,
    textureAsset: { mimeType: 'image/png', dataUrl: pngDataUrl, pixelWidth: 1, pixelHeight: 1 },
    createdAt: 10,
    updatedAt: 20,
  },
]

afterEach(() => {
  clearAssetCatalogCache()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('loadPackManifestCached', () => {
  it('returns null without fetching when a pack is not installed', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const result = await loadPackManifestCached('uninstalled-pack', ['fantasy-medieval'])
    expect(result).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('rejects unsafe pack IDs without fetching', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const result = await loadPackManifestCached('../secret', ['../secret'])
    expect(result).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('fetches and caches an installed pack manifest once', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(fantasyManifest), { status: 200 }),
    )
    const [first, second] = await Promise.all([
      loadPackManifestCached('fantasy-medieval', ['fantasy-medieval']),
      loadPackManifestCached('fantasy-medieval', ['fantasy-medieval']),
    ])
    expect(first?.packId).toBe('fantasy-medieval')
    expect(second).toEqual(first)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })
})

describe('buildUnifiedCatalog', () => {
  const catalog = buildUnifiedCatalog({
    packManifests: [fantasyManifest],
    heroModels: heroManifest.models,
    personalItems,
    baseUrl: '/app/',
  })

  it('produces globally unique IDs and exact counts across all 4 sources', () => {
    const ids = catalog.entries.map(e => e.id)
    expect(new Set(ids).size).toBe(ids.length)

    expect(catalog.packSummaries).toHaveLength(1)
    expect(catalog.packSummaries[0]).toMatchObject({
      packId: 'fantasy-medieval',
      installed: true,
      modelCount: 33,
      variantCount: 75,
      archCount: 23,
      surfaceCount: 11,
      tokenCount: 12,
    })

    const cc0Props = catalog.entries.filter(e => e.source === 'cc0-pack' && e.propCategory && !e.archSlot)
    const cc0Arch = catalog.entries.filter(e => e.source === 'cc0-pack' && e.archSlot)
    const cc0Surfaces = catalog.entries.filter(e => e.source === 'cc0-pack' && e.roles.includes('surface'))
    const cc0Tokens = catalog.entries.filter(e => e.source === 'cc0-pack' && e.roles.includes('token'))
    const builtinGlb = catalog.entries.filter(e => e.source === 'builtin-glb')
    const procProps = catalog.entries.filter(e => e.source === 'procedural' && e.propCategory)
    const procOpenings = catalog.entries.filter(e => e.source === 'procedural' && e.openingStyle)
    const procSurfaces = catalog.entries.filter(e => e.source === 'procedural' && e.roles.includes('surface'))
    const personal = catalog.entries.filter(e => e.source === 'personal')

    expect(cc0Props).toHaveLength(75)
    expect(cc0Arch).toHaveLength(23)
    expect(cc0Surfaces).toHaveLength(11)
    expect(cc0Tokens).toHaveLength(12)
    expect(builtinGlb).toHaveLength(16)
    expect(procProps).toHaveLength(PROP_CATALOG.length + PROP_MODULE_PRESETS.length)
    expect(procProps.filter(entry => entry.moduleKind)).toHaveLength(10)
    expect(catalog.entries.filter(entry => entry.furnitureSetIndex !== undefined)).toHaveLength(furnitureSets.length)
    expect(catalog.entries.filter(entry => entry.buildingId)).toHaveLength(FEATURED_HOUSE_IDS.length)
    expect(procOpenings).toHaveLength(13)
    expect(procSurfaces).toHaveLength(13)
    expect(personal).toHaveLength(2)
  })

  it('revives candle-cluster variants and red-brick PBR surface with proper refs', () => {
    const candles = catalog.entries.filter(e => e.source === 'cc0-pack' && e.propCategory === 'candle-cluster')
    expect(candles).toHaveLength(2)
    expect(candles[0].packAssetId).toBe('fantasy-medieval:models/props-candlestick-triple.glb')
    expect(candles[0].modelVariant).toBe(0)
    expect(candles[1].packAssetId).toBe('fantasy-medieval:models/props-candlestick-stand.glb')
    expect(candles[1].modelVariant).toBe(1)

    const redBrick = catalog.entries.find(e => e.id === 'cc0:fantasy-medieval:surface:red-brick')
    expect(redBrick).toMatchObject({
      name: '红砖砌面',
      source: 'cc0-pack',
      roles: ['surface'],
      thumbnailUrl: '/app/assets/packs/fantasy-medieval/textures/surfaces/red-brick-color.webp',
      surfaceAssetRef: {
        source: 'pack',
        packId: 'fantasy-medieval',
        surfaceKey: 'red-brick',
        tileSizeMm: 2400,
      },
    })
  })

  it('wires openingAssetRef for doors/windows and packAssetId for decorative architecture', () => {
    const doorFrame = catalog.entries.find(e => e.source === 'cc0-pack' && e.archSlot === 'door-frame')
    expect(doorFrame?.openingKind).toBe('door')
    expect(doorFrame?.openingAssetRef).toMatchObject({ source: 'pack', packId: 'fantasy-medieval', frameFile: expect.any(String) })

    const windowWide = catalog.entries.find(e => e.source === 'cc0-pack' && e.archSlot === 'window-wide')
    expect(windowWide?.openingKind).toBe('window')
    expect(windowWide?.openingAssetRef).toMatchObject({ source: 'pack', packId: 'fantasy-medieval', windowFile: expect.any(String) })

    const chimney = catalog.entries.find(e => e.source === 'cc0-pack' && e.archSlot === 'chimney')
    expect(chimney?.roles).toEqual(['architecture', 'prop'])
    expect(chimney?.packAssetId).toBe('fantasy-medieval:arch/chimney:0')
  })

  it('maps personal items with previewAsset preference and pre-populated refs', () => {
    const door = catalog.entries.find(e => e.id === 'personal:my-oak-door')
    expect(door).toMatchObject({
      source: 'personal',
      sourceLabel: '个人素材',
      personalItemId: 'my-oak-door',
      thumbnailUrl: previewDataUrl,
      openingKind: 'door',
      openingAssetRef: {
        source: 'embedded',
        modelAssetId: 'personal-my-oak-door-model',
        textureAssetId: 'personal-my-oak-door-texture',
      },
    })

    const tile = catalog.entries.find(e => e.id === 'personal:my-stone-tile')
    expect(tile?.surfaceAssetRef).toEqual({
      source: 'embedded',
      assetId: 'personal-my-stone-tile-texture',
      tileSizeMm: 1800,
    })
  })

  it('resolves each model variant to its own overhead image, and keeps front views for openings', () => {
    const crates = catalog.entries.filter(entry => entry.source === 'cc0-pack' && entry.propCategory === 'crate')
    expect(new Set(crates.map(entry => entry.thumbCacheKey)).size).toBe(crates.length)
    expect(crates.every(entry => entry.thumbCacheKey?.endsWith('|top') && entry.bakeModelUrl?.endsWith(entry.modelFile!))).toBe(true)
    expect(catalog.entries.find(entry => entry.archSlot === 'door-frame')?.thumbCacheKey).toMatch(/\|card$/)
    const table = catalog.entries.find(entry => entry.id === 'builtin-glb:hero-trestle-table')
    expect(table).toMatchObject({ packAssetId: 'builtin:hero-trestle-table', bakeModelUrl: '/app/assets/models/trestle-table.glb' })
    expect(table?.thumbCacheKey).toMatch(/\|top$/)
    const personal = buildUnifiedCatalog({
      packManifests: [], personalItems: [{ ...personalItems[0], roles: ['prop'], tags: ['通用'] }],
    }).entries.find(entry => entry.source === 'personal')
    expect(personal).toMatchObject({ thumbnailUrl: pngDataUrl, places: ['indoor', 'outdoor'] })
  })

  it('round-trips legacy stamps, modules and house identifiers without confusing them with other favorites', () => {
    const items = [...PROP_CATALOG, ...PROP_MODULE_PRESETS]
    const keys = items.map(propCatalogKey)
    const ids = catalog.entries.map(entry => entry.id)
    expect(propKeysFromAssetCatalogIds(ids)).toEqual(keys)
    expect(houseKeysFromAssetCatalogIds(ids)).toEqual(FEATURED_HOUSE_IDS)
    expect(ids).toEqual(expect.arrayContaining([...keys.map(propAssetCatalogId), ...FEATURED_HOUSE_IDS.map(houseAssetCatalogId)]))
  })
})

describe('filterUnifiedAssets', () => {
  const { entries } = buildUnifiedCatalog({
    packManifests: [fantasyManifest],
    heroModels: heroManifest.models,
    personalItems,
  })

  it('combines place, source, category, all tags and search for tables and trees', () => {
    const tables = filterUnifiedAssets(entries, {
      place: 'indoor', source: 'builtin', role: 'prop', tags: ['家具', '桌子'], query: '酒馆 ＴＲＥＳＴＬＥ',
    })
    expect(tables.map(entry => entry.source).sort()).toEqual(['builtin-glb', 'procedural'])
    expect(tables.every(entry => entry.propCategory === 'trestle-table')).toBe(true)
    expect(filterUnifiedAssets(entries, { role: 'prop', place: 'indoor', tags: ['树木'] })).toHaveLength(0)
    const trees = filterUnifiedAssets(entries, { role: 'prop', place: 'outdoor', tags: ['树木'], query: '松' })
    expect(trees.length).toBeGreaterThan(1)
    expect(trees.every(entry => entry.propCategory === 'pine-tree')).toBe(true)
    for (const place of ['indoor', 'outdoor'] as const) {
      expect(filterUnifiedAssets(entries, { role: 'prop', place }).some(entry => entry.propCategory === 'wooden-bench')).toBe(true)
      expect(filterUnifiedAssets(entries, { source: 'personal', place })).toEqual([])
    }
    expect(filterUnifiedAssets(entries, { source: 'personal' })).toHaveLength(2)
  })

  it('keeps complete set and building identities with exact house numbers and most-recent-first results', () => {
    const [set] = filterUnifiedAssets(entries, { role: 'set', place: 'indoor', tags: ['家具', '桌子'], query: '长桌双凳' })
    expect(set.furnitureSetIndex).toBe(0)
    const buildings = filterUnifiedAssets(entries, { role: 'building', place: 'outdoor', query: '＃００１' })
    expect(buildings).toHaveLength(1)
    expect(buildings[0]).toMatchObject({ buildingId: '1', tags: describeHouse('1').tags })
    expect(filterUnifiedAssets(entries, { role: 'building', place: 'indoor' })).toHaveLength(0)
    const recentIds = [set.id, buildings[0].id, 'missing', 'procedural:prop:stool']
    const favoriteIds = new Set([buildings[0].id, set.id])
    expect(filterUnifiedAssets(entries, { recentIds, favoritesOnly: true, favoriteIds })).toEqual([set, buildings[0]])
    expect(filterUnifiedAssets(entries, { recentIds: [] })).toEqual([])
  })

  it('filters by role, source, packId, openingKind, surfaceTarget, tags, favorites, and query', () => {
    const doors = filterUnifiedAssets(entries, { role: 'door', openingKind: 'door' })
    expect(doors.length).toBeGreaterThan(10)
    expect(doors.every(e => e.roles.includes('door') && e.openingKind === 'door')).toBe(true)

    const roofs = filterUnifiedAssets(entries, { role: 'surface', surfaceTarget: 'roof' })
    expect(roofs.some(e => e.id === 'cc0:fantasy-medieval:surface:round-tiles')).toBe(true)

    const tagged = filterUnifiedAssets(entries, { tags: ['奇幻', '木质', '自定义'] })
    expect(tagged.map(e => e.id)).toEqual(['personal:my-oak-door'])

    const queried = filterUnifiedAssets(entries, { source: 'cc0-pack', query: '红砖' })
    expect(queried.map(e => e.id)).toEqual(['cc0:fantasy-medieval:surface:red-brick'])

    const favIds = new Set(['cc0:fantasy-medieval:surface:red-brick', 'personal:my-stone-tile'])
    const favs = filterUnifiedAssets(entries, { favoritesOnly: true, favoriteIds: favIds })
    expect(favs).toHaveLength(2)

    const packScoped = filterUnifiedAssets(entries, { packId: 'fantasy-medieval' })
    expect(packScoped.every(e => e.packId === 'fantasy-medieval')).toBe(true)
  })
})

describe('thumb-baker headless resilience', () => {
  it('fails gracefully without throwing when WebGL is unavailable', async () => {
    const result = await requestLazyModelThumb({
      thumbCacheKey: 'pack:fantasy-medieval|v1|models/props-crate-wooden.glb|card',
      bakeModelUrl: '/assets/packs/fantasy-medieval/models/props-crate-wooden.glb',
    })
    expect(result).toBeUndefined()

    const baked = await bakePersonalModelThumbnails(new Uint8Array([1, 2, 3]))
    expect(baked).toEqual({})
  })
})

describe('fill-palette and multi-variant prop-fill', () => {
  it('expands FILL_VARIANT_SEEDS to 12 distinct seeds and preserves explicit packAssetId/modelVariant', () => {
    expect(FILL_VARIANT_SEEDS).toHaveLength(12)
    expect(new Set(FILL_VARIANT_SEEDS).size).toBe(12)

    const item = catalogFillItem('crate', 3, {
      packAssetId: 'fantasy-medieval:models/props-farmcrate-apple.glb',
      modelVariant: 2,
    })
    expect(item.packAssetId).toBe('fantasy-medieval:models/props-farmcrate-apple.glb')
    expect(item.modelVariant).toBe(2)

    const fromProp = propFillItem({
      id: 'p1',
      floorId: 'ground',
      category: 'crate',
      name: '苹果木箱',
      layer: 'object',
      sizeMm: { width: 800, depth: 600, height: 600 },
      positionMm: { x: 0, y: 0 },
      elevationMm: 0,
      rotationDeg: 0,
      visibility: 'public',
      packAssetId: 'fantasy-medieval:models/props-farmcrate-apple.glb',
      modelVariant: 2,
    })
    expect(fromProp?.packAssetId).toBe('fantasy-medieval:models/props-farmcrate-apple.glb')
    expect(fromProp?.modelVariant).toBe(2)

    const doc = createBlankWorld({ name: 'Fill Test' })
    const floorId = doc.floors[0].id
    doc.terrainAreas.push({
      id: 'ground-1',
      floorId,
      kind: 'ground',
      material: 'ground-grass',
      elevationMm: 0,
      priority: 1,
      polygonMm: [{ x: 0, y: 0 }, { x: 20_000, y: 0 }, { x: 20_000, y: 20_000 }, { x: 0, y: 20_000 }],
      visibility: 'public',
    })
    const placed = planPropFill(doc, { kind: 'ground', id: 'ground-1' }, {
      items: [item],
      seed: 7,
      count: 6,
      spacingMm: 500,
      minScale: 1,
      maxScale: 1,
      pattern: 'grid',
      rotation: 'aligned',
    })
    expect(placed.length).toBeGreaterThan(0)
    expect(placed.every(p =>
      p.packAssetId === 'fantasy-medieval:models/props-farmcrate-apple.glb'
      && p.modelVariant === 2
      && p.modelSeed === undefined,
    )).toBe(true)
  })
})
