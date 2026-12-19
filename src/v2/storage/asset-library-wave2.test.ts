import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  addRoomWithSharedWalls,
  createBlankWorld,
  type EmbeddedAssetV2,
} from '@sceneweave/core'
import {
  createAssetLibraryStorage,
  createEmbeddedAssetsFromPersonalItem,
  createThumbCache,
  effectivePersonalAssetRoles,
  exportAssetLibraryZip,
  exportMapArchive,
  getThumbCache,
  importAssetLibraryZip,
  importMapArchive,
  makeThumbCacheKey,
  type PersonalAssetBinaryV2,
  type PersonalAssetItemV2,
} from './index.js'

const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII='
const pngBase64Alt = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const glbBase64 = 'Z2xURgIAAABIAAAANAAAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3t9XX0g'

const png: PersonalAssetBinaryV2 = {
  mimeType: 'image/png',
  dataUrl: `data:image/png;base64,${pngBase64}`,
  pixelWidth: 1,
  pixelHeight: 1,
}
const previewPng: PersonalAssetBinaryV2 = {
  mimeType: 'image/png',
  dataUrl: `data:image/png;base64,${pngBase64Alt}`,
  pixelWidth: 1,
  pixelHeight: 1,
}
const glb: PersonalAssetBinaryV2 = {
  mimeType: 'model/gltf-binary',
  dataUrl: `data:model/gltf-binary;base64,${glbBase64}`,
}

function legacyItem(): PersonalAssetItemV2 {
  return {
    id: 'legacy-crate',
    name: 'Legacy Crate',
    category: 'crate',
    layer: 'object',
    sizeMm: { width: 800, depth: 800, height: 800 },
    tags: ['cargo'],
    textureAsset: { ...png },
    createdAt: 100,
    updatedAt: 100,
  }
}

function richItem(): PersonalAssetItemV2 {
  return {
    id: 'oak-door',
    name: 'Oak Door',
    category: 'generic',
    layer: 'object',
    volumeKind: 'box',
    sizeMm: { width: 1000, depth: 180, height: 2100 },
    tags: ['木质', '奇幻'],
    roles: ['door', 'surface'],
    tileSizeMm: 1600,
    modelAsset: { ...glb },
    textureAsset: { ...png },
    previewAsset: { ...previewPng },
    createdAt: 200,
    updatedAt: 250,
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('storage index re-exports thumb-cache', () => {
  it('exports createThumbCache, getThumbCache, and makeThumbCacheKey', () => {
    expect(typeof createThumbCache).toBe('function')
    expect(typeof getThumbCache).toBe('function')
    expect(makeThumbCacheKey('pack:fantasy-medieval', 'v1', 'models/crate.glb', 'card'))
      .toContain('pack%3Afantasy-medieval')
  })
})

describe('effectivePersonalAssetRoles', () => {
  it('returns explicit deduplicated roles or falls back by tokenFootprint', () => {
    expect(effectivePersonalAssetRoles({ roles: ['door', 'architecture', 'door'] }))
      .toEqual(['door', 'architecture'])
    expect(effectivePersonalAssetRoles({ roles: [] })).toEqual(['prop'])
    expect(effectivePersonalAssetRoles({ roles: [], tokenFootprint: { mode: 'cells', columns: 1, rows: 1 } }))
      .toEqual(['token'])
    expect(effectivePersonalAssetRoles({})).toEqual(['prop'])
    expect(effectivePersonalAssetRoles({ tokenFootprint: { mode: 'physical', widthMm: 1000, depthMm: 1000 } }))
      .toEqual(['token'])
  })
})

describe('asset-library ZIP backward compatibility & previewAsset', () => {
  it('round-trips roles, tileSizeMm, and previewAsset using a distinct archive entry stem', () => {
    const item = richItem()
    const zip = exportAssetLibraryZip([item])
    const entries = unzipSync(zip)
    const names = Object.keys(entries).sort()
    expect(names).toContain('assets/0-oak-door.glb')
    expect(names).toContain('assets/0-oak-door.png')
    expect(names).toContain('assets/0-oak-door-preview.png')
    const manifest = JSON.parse(strFromU8(entries['library.json']))
    expect(manifest.schemaVersion).toBe(2)
    expect(manifest.items[0].previewAsset.archiveEntry).toBe('assets/0-oak-door-preview.png')
    expect(manifest.items[0].roles).toEqual(['door', 'surface'])
    expect(manifest.items[0].tileSizeMm).toBe(1600)

    const restored = importAssetLibraryZip(zip)
    expect(restored).toEqual([item])
  })

  it('still imports legacy schemaVersion 2 backups without roles, tileSizeMm, or previewAsset', () => {
    const item = legacyItem()
    const zip = exportAssetLibraryZip([item])
    const entries = unzipSync(zip)
    const manifest = JSON.parse(strFromU8(entries['library.json']))
    delete manifest.items[0].roles
    delete manifest.items[0].tileSizeMm
    delete manifest.items[0].previewAsset
    const legacyZip = zipSync({ ...entries, 'library.json': strToU8(JSON.stringify(manifest)) })

    const restored = importAssetLibraryZip(legacyZip)
    expect(restored).toEqual([item])
    expect(effectivePersonalAssetRoles(restored[0])).toEqual(['prop'])
  })

  it('rejects corrupt previewAsset bytes on import and save', async () => {
    const item = richItem()
    const zip = exportAssetLibraryZip([item])
    const entries = unzipSync(zip)
    entries['assets/0-oak-door-preview.png'] = new Uint8Array([1, 2, 3, 4])
    expect(() => importAssetLibraryZip(zipSync(entries))).toThrow()

    const storage = createAssetLibraryStorage()
    await expect(storage.saveAsset({
      ...item,
      previewAsset: { mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA', pixelWidth: 1, pixelHeight: 1 },
    })).rejects.toThrow()
  })
})

describe.each(['IndexedDB', 'memory'])('asset-library updateAsset in %s', backend => {
  function openStorage() {
    vi.stubGlobal('indexedDB', backend === 'IndexedDB' ? new IDBFactory() : undefined)
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    return createAssetLibraryStorage()
  }

  it('patches metadata fields, clears tokenFootprint with null, and rejects invalid updates atomically', async () => {
    const storage = openStorage()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
    const saved = await storage.saveAsset({
      ...richItem(),
      tokenFootprint: { mode: 'cells', columns: 1, rows: 1 },
    })
    expect(await storage.updateAsset('missing', { name: 'Nope' })).toBeUndefined()

    clock.mockReturnValue(2000)
    const updated = await storage.updateAsset(saved.id, {
      name: 'Carved Oak Door',
      roles: ['door', 'architecture'],
      tags: ['门', '木质'],
      sizeMm: { width: 1200, depth: 200, height: 2200 },
      tileSizeMm: 2400,
      category: 'wooden-bench',
      layer: 'ground',
      volumeKind: 'seat',
      tokenFootprint: null,
    })
    expect(updated).toMatchObject({
      id: saved.id,
      name: 'Carved Oak Door',
      roles: ['door', 'architecture'],
      tags: ['门', '木质'],
      sizeMm: { width: 1200, depth: 200, height: 2200 },
      tileSizeMm: 2400,
      category: 'wooden-bench',
      layer: 'ground',
      volumeKind: 'seat',
      updatedAt: 2000,
      createdAt: 200,
    })
    expect(updated?.tokenFootprint).toBeUndefined()
    expect(updated?.previewAsset).toEqual(previewPng)

    await expect(storage.updateAsset(saved.id, { tileSizeMm: 0 })).rejects.toThrow()
    await expect(storage.updateAsset(saved.id, { name: '' })).rejects.toThrow()
    expect(await storage.getAsset(saved.id)).toEqual(updated)
  })
})

describe('createEmbeddedAssetsFromPersonalItem', () => {
  it('builds embedded model/texture assets and typed openingAssetRef/surfaceAssetRef', () => {
    const built = createEmbeddedAssetsFromPersonalItem(richItem(), 'lib')
    expect(built.modelAsset?.id).toBe('lib-oak-door-model')
    expect(built.textureAsset?.id).toBe('lib-oak-door-texture')
    expect(built.assets).toHaveLength(2)
    expect(built.openingAssetRef).toEqual({
      source: 'embedded',
      modelAssetId: 'lib-oak-door-model',
      textureAssetId: 'lib-oak-door-texture',
    })
    expect(built.surfaceAssetRef).toEqual({
      source: 'embedded',
      assetId: 'lib-oak-door-texture',
      tileSizeMm: 1600,
    })

    const legacyBuilt = createEmbeddedAssetsFromPersonalItem(legacyItem())
    expect(legacyBuilt.surfaceAssetRef).toEqual({
      source: 'embedded',
      assetId: 'personal-legacy-crate-texture',
      tileSizeMm: 2000,
    })
    expect(legacyBuilt.openingAssetRef).toEqual({
      source: 'embedded',
      textureAssetId: 'personal-legacy-crate-texture',
    })
  })
})

describe('map-archive embedded asset reference scanning', () => {
  it('retains embedded assets referenced by opening.assetRef and surfaceAssetRef across entities', () => {
    const tex = (id: string): EmbeddedAssetV2 => ({ id, ...png })
    const model = (id: string): EmbeddedAssetV2 => ({ id, ...glb })

    const base = createBlankWorld({ name: 'Refs Map' })
    const floorId = base.floors[0].id
    const roomBuilt = addRoomWithSharedWalls(base, {
      floorId,
      polygonMm: [{ x: 1000, y: 1000 }, { x: 5000, y: 1000 }, { x: 5000, y: 5000 }, { x: 1000, y: 5000 }],
    })
    const next = roomBuilt.doc
    const wall = next.walls[0]
    wall.openings.push({
      id: 'door-1',
      wallId: wall.id,
      kind: 'door',
      centerOffsetMm: 2000,
      widthMm: 1000,
      heightMm: 2100,
      sillMm: 0,
      state: 'closed',
      locked: false,
      secret: false,
      revealed: true,
      assetRef: { source: 'embedded', modelAssetId: 'door-glb', textureAssetId: 'door-tex' },
    })

    const roofAsset = tex('roof-tex')
    const roomAsset = tex('room-tex')
    const wallAsset = tex('wall-tex')
    const areaAsset = tex('area-tex')
    const pathAsset = tex('path-tex')
    const doorModel = model('door-glb')
    const doorTex = tex('door-tex')
    const frontageRoofTex = tex('frontage-roof-tex')

    next.assets = {
      [roofAsset.id]: roofAsset,
      [roomAsset.id]: roomAsset,
      [wallAsset.id]: wallAsset,
      [areaAsset.id]: areaAsset,
      [pathAsset.id]: pathAsset,
      [doorModel.id]: doorModel,
      [doorTex.id]: doorTex,
      [frontageRoofTex.id]: frontageRoofTex,
    }
    next.buildings[0].roof.surfaceAssetRef = { source: 'embedded', assetId: roofAsset.id, tileSizeMm: 2000 }
    next.rooms[0].surfaceAssetRef = { source: 'embedded', assetId: roomAsset.id, tileSizeMm: 1500 }
    next.rooms[0].frontage = {
      storeys: 2,
      roofTone: 'clay',
      wallStyle: 'plaster-timber',
      roof: { ...next.buildings[0].roof, surfaceAssetRef: { source: 'embedded', assetId: frontageRoofTex.id } },
    }
    next.walls[0].surfaceAssetRef = { source: 'embedded', assetId: wallAsset.id }
    next.terrainAreas.push({
      id: 'ground-1',
      floorId,
      kind: 'ground',
      material: 'ground-grass',
      elevationMm: 0,
      priority: 1,
      polygonMm: [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 8000 }, { x: 0, y: 8000 }],
      surfaceAssetRef: { source: 'embedded', assetId: areaAsset.id },
      visibility: 'public',
    })
    next.paths.push({
      id: 'path-1',
      floorId,
      kind: 'road',
      material: 'path-gravel',
      widthMm: 1200,
      elevationMm: 0,
      centerlineMm: [{ x: 0, y: 6000 }, { x: 8000, y: 6000 }],
      surfaceAssetRef: { source: 'embedded', assetId: pathAsset.id },
      visibility: 'public',
    })

    const archive = exportMapArchive({
      containers: [],
      links: [],
      maps: [{ doc: next, containerId: null }],
    })
    const imported = importMapArchive(archive)
    expect(Object.keys(imported.maps[0].doc.assets).sort()).toEqual([
      areaAsset.id,
      doorModel.id,
      doorTex.id,
      frontageRoofTex.id,
      pathAsset.id,
      roofAsset.id,
      roomAsset.id,
      wallAsset.id,
    ].sort())
  })
})
