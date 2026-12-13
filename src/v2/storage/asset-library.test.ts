import { Dexie } from 'dexie'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { propSchema } from '../core/validate.js'
import {
  createAssetLibraryStorage, createPropAndAssetsFromPersonalItem, exportAssetLibraryZip, importAssetLibraryZip,
  type PersonalAssetBinaryV2, type PersonalAssetItemV2,
} from './asset-library.js'

// The original RGBA PNG includes a tEXt chunk that must survive backup and restore.
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII='
// A GLB 2.0 JSON chunk with one empty scene.
const glbBase64 = 'Z2xURgIAAABIAAAANAAAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3t9XX0g'
const pngBytes = Uint8Array.from(atob(pngBase64), char => char.charCodeAt(0))
const glbBytes = Uint8Array.from(atob(glbBase64), char => char.charCodeAt(0))
const png: PersonalAssetBinaryV2 = { mimeType: 'image/png', dataUrl: `data:image/png;base64,${pngBase64}`, pixelWidth: 1, pixelHeight: 1 }
const glb: PersonalAssetBinaryV2 = { mimeType: 'model/gltf-binary', dataUrl: `data:model/gltf-binary;base64,${glbBase64}` }

function pngItem(): PersonalAssetItemV2 {
  return {
    id: 'fern', name: 'Fern', category: 'fern', layer: 'ground', volumeKind: 'flat',
    sizeMm: { width: 800, depth: 700, height: 0 }, tags: ['forest', '植物'], textureAsset: { ...png }, createdAt: 10, updatedAt: 20,
  }
}

function modelItem(): PersonalAssetItemV2 {
  return {
    id: 'models/bench', name: 'Carved bench', category: 'wooden-bench', layer: 'object', volumeKind: 'seat',
    sizeMm: { width: 1800, depth: 500, height: 650 }, tags: ['interior'], modelAsset: { ...glb }, textureAsset: { ...png },
    createdAt: 12, updatedAt: 22,
  }
}

type ArchivedMedia = Omit<PersonalAssetBinaryV2, 'dataUrl'> & { archiveEntry: string }
interface Manifest {
  format: string
  schemaVersion: number
  items: (Omit<PersonalAssetItemV2, 'modelAsset' | 'textureAsset'> & { modelAsset?: ArchivedMedia; textureAsset?: ArchivedMedia })[]
}

function manifestOf(entries: Record<string, Uint8Array>): Manifest {
  return JSON.parse(strFromU8(entries['library.json']))
}

function withManifest(entries: Record<string, Uint8Array>, manifest: unknown): Uint8Array {
  return zipSync({ ...entries, 'library.json': strToU8(JSON.stringify(manifest)) })
}

function zipHeaders(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { view, central: view.getUint32(bytes.length - 6, true) }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe.each(['IndexedDB', 'memory'])('personal asset storage in %s', backend => {
  function openStorage() {
    vi.stubGlobal('indexedDB', backend === 'IndexedDB' ? new IDBFactory() : undefined)
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    return createAssetLibraryStorage()
  }

  it('creates, reads, edits, renames and deletes isolated records', async () => {
    const storage = openStorage()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
    const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...input } = pngItem()
    expect(await storage.listAssets()).toEqual([])
    expect(await storage.renameAsset('missing', 'Fern')).toBeUndefined()
    const saved = await storage.saveAsset(input)
    expect(saved).toMatchObject({ ...input, id: expect.any(String), createdAt: 100, updatedAt: 100 })
    expect(saved.id.length).toBeGreaterThan(0)
    saved.sizeMm.width = 1
    input.tags.push('unsaved')
    expect(await storage.getAsset(saved.id)).toMatchObject({ sizeMm: { width: 800 }, tags: ['forest', '植物'] })

    clock.mockReturnValue(200)
    const replacement = await storage.saveAsset({ ...modelItem(), id: saved.id, createdAt: 75 })
    expect(replacement).toStrictEqual({ ...modelItem(), id: saved.id, createdAt: 100, updatedAt: 200 })
    clock.mockReturnValue(300)
    const renamed = await storage.renameAsset(saved.id, 'Long bench')
    expect(renamed).toStrictEqual({ ...replacement, name: 'Long bench', updatedAt: 300 })
    expect(await storage.listAssets()).toStrictEqual([renamed])
    await expect(storage.renameAsset(saved.id, '')).rejects.toThrow()
    expect(await storage.getAsset(saved.id)).toStrictEqual(renamed)
    await storage.deleteAsset(saved.id)
    await storage.deleteAsset(saved.id)
    expect(await storage.getAsset(saved.id)).toBeUndefined()
    expect(await storage.listAssets()).toEqual([])
  })

  it('upserts by ID, preserves import timestamps, sorts ties and validates the entire batch before writing', async () => {
    const storage = openStorage()
    const original = pngItem()
    const revised = { ...original, name: 'Bracken', updatedAt: 30 }
    const peer = { ...modelItem(), id: 'bench', updatedAt: 30 }
    const older = { ...original, id: 'alder', updatedAt: 29 }
    expect(await storage.importMany([])).toEqual([])
    await storage.importMany([original])
    const imported = await storage.importMany([original, peer, older, revised])
    expect(imported).toStrictEqual([revised, peer, older])
    imported[0].tags.length = 0
    expect(await storage.listAssets()).toStrictEqual([peer, revised, older])
    const invalid = { ...peer, modelAsset: { ...glb, dataUrl: 'blob:incomplete' } }
    await expect(storage.importMany([{ ...revised, name: 'Uncommitted' }, invalid])).rejects.toThrow(/embedded base64/i)
    expect(await storage.listAssets()).toStrictEqual([peer, revised, older])
  })
})

describe('personal asset persistence', () => {
  it('retains static token footprint and independent physical dimensions after library export and placement', () => {
    const item = modelItem()
    item.tokenFootprint = { mode: 'cells', columns: 2, rows: 1 }
    const [restored] = importAssetLibraryZip(exportAssetLibraryZip([item]))
    const { prop, assets } = createPropAndAssetsFromPersonalItem(restored, 'hall', { x: 2000, y: 3500 })
    expect(prop.token).toEqual({ footprint: item.tokenFootprint })
    expect(prop.sizeMm).toEqual(item.sizeMm)
    expect(assets.map(asset => asset.dataUrl)).toEqual(expect.arrayContaining([glb.dataUrl, png.dataUrl]))
    expect(() => exportAssetLibraryZip([{ ...item, tokenFootprint: { mode: 'cells', columns: 0, rows: 1 } }])).toThrow()
  })

  it('shares the asset database across instances and validates stored data on read', async () => {
    const indexedDB = new IDBFactory()
    vi.stubGlobal('indexedDB', indexedDB)
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const item = modelItem()
    const first = createAssetLibraryStorage()
    await first.importMany([item])
    const second = createAssetLibraryStorage()
    expect(await second.getAsset(item.id)).toStrictEqual(item)
    await Promise.all([first.saveAsset({ ...item, tags: ['updated'] }), second.renameAsset(item.id, 'Renamed')])
    expect(await first.getAsset(item.id)).toMatchObject({ tags: ['updated'], createdAt: item.createdAt })

    const raw = new Dexie('sceneweave-v2-asset-library', { indexedDB, IDBKeyRange })
    try {
      await raw.open()
      const table = raw.table('assets')
      expect(table.schema.primKey.name).toBe('id')
      expect(table.schema.indexes.map(index => index.name).sort()).toEqual(['category', 'name', 'updatedAt'])
      await table.put({ ...item, modelAsset: { ...glb, dataUrl: 'blob:lost' } })
      await expect(second.getAsset(item.id)).rejects.toThrow(/embedded base64/i)
      await expect(first.listAssets()).rejects.toThrow(/embedded base64/i)
    } finally {
      raw.close()
    }
  })

  it('propagates unexpected open failures and retries the persistent database on the next call', async () => {
    const indexedDB = new IDBFactory()
    vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => { throw new DOMException('Storage quota exceeded', 'QuotaExceededError') })
    vi.stubGlobal('indexedDB', indexedDB)
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const storage = createAssetLibraryStorage()
    await expect(storage.listAssets()).rejects.toMatchObject({ name: 'QuotaExceededError' })
    await storage.importMany([pngItem()])
    expect(await createAssetLibraryStorage().getAsset('fern')).toStrictEqual(pngItem())
  })

  it('uses per-instance memory when a browser denies opening IndexedDB', async () => {
    const open = vi.fn(() => { throw new DOMException('Blocked', 'SecurityError') })
    vi.stubGlobal('indexedDB', { open })
    vi.stubGlobal('IDBKeyRange', IDBKeyRange)
    const storage = createAssetLibraryStorage()
    await storage.importMany([pngItem()])
    expect(await storage.getAsset('fern')).toStrictEqual(pngItem())
    expect(open).toHaveBeenCalledTimes(1)
    expect(await createAssetLibraryStorage().listAssets()).toEqual([])
  })
})

describe('personal asset validation', () => {
  it('rejects object URLs, corrupt or mislabelled bytes and mismatched image dimensions', async () => {
    vi.stubGlobal('indexedDB', undefined)
    const storage = createAssetLibraryStorage()
    const corruptPng = pngBytes.slice()
    corruptPng[45] ^= 1
    const corruptGlb = glbBytes.slice()
    corruptGlb[0] = 0
    const cases = [
      { ...pngItem(), textureAsset: { ...png, dataUrl: 'blob:expired' } },
      { ...pngItem(), textureAsset: { ...png, dataUrl: 'data:image/png;base64,A==!' } },
      { ...pngItem(), textureAsset: { ...png, dataUrl: `data:image/png;base64,${btoa(String.fromCharCode(...corruptPng))}` } },
      { ...pngItem(), textureAsset: { ...png, mimeType: 'image/jpeg' as const, dataUrl: `data:image/jpeg;base64,${pngBase64}` } },
      { ...pngItem(), textureAsset: { ...png, pixelHeight: 2 } },
      { ...modelItem(), modelAsset: { ...glb, dataUrl: `data:model/gltf-binary;base64,${btoa(String.fromCharCode(...corruptGlb))}` } },
      { ...modelItem(), modelAsset: { ...glb, dataUrl: 'data:model/gltf-binary;base64,' } },
    ]
    for (const item of cases) {
      await expect(storage.saveAsset(item)).rejects.toThrow()
      expect(() => exportAssetLibraryZip([item])).toThrow()
    }
    expect(await storage.listAssets()).toEqual([])
  })

  it('checks strict nested schemas, media roles and unsafe raw JSON keys before reading their values', async () => {
    vi.stubGlobal('indexedDB', undefined)
    const storage = createAssetLibraryStorage()
    const item = pngItem()
    const cases = [
      { ...item, unexpected: true }, { ...item, textureAsset: undefined }, { ...item, modelAsset: png }, { ...item, textureAsset: glb },
      { ...item, sizeMm: { ...item.sizeMm, radius: 5 } }, { ...item, sizeMm: { ...item.sizeMm, depth: 3.5 } },
      { ...item, textureAsset: { ...png, archiveEntry: 'assets/fern.png' } },
      { ...item, textureAsset: { ...png, ...JSON.parse('{"constructor":{}}') } },
    ]
    for (const invalid of cases) await expect(storage.saveAsset(invalid)).rejects.toThrow()
    const getter = vi.fn(() => item.name)
    await expect(storage.saveAsset(Object.defineProperty(item, 'name', { get: getter }))).rejects.toThrow(/must contain data/i)
    expect(getter).not.toHaveBeenCalled()
    expect(await storage.listAssets()).toEqual([])
  })

  it('checks the 20 MiB GLB limit before decoding its base64 payload', async () => {
    vi.stubGlobal('indexedDB', undefined)
    const oversized = 'A'.repeat(4 * Math.ceil((20 * 1024 * 1024 + 1) / 3))
    const item = { ...modelItem(), modelAsset: { ...glb, dataUrl: `data:model/gltf-binary;base64,${oversized}` } }
    await expect(createAssetLibraryStorage().saveAsset(item)).rejects.toThrow(/20 MiB/i)
  })
})

describe('standalone personal asset backup', () => {
  it('round-trips raw media bytes, both thumbnail and model references, Unicode metadata and an empty library', () => {
    const modelOnly = modelItem()
    delete modelOnly.textureAsset
    const items = [{ ...pngItem(), id: 'models?bench' }, modelItem(), { ...modelOnly, id: '3D 模型' }]
    const zip = exportAssetLibraryZip(items)
    const entries = unzipSync(zip)
    const manifest = manifestOf(entries)
    expect(manifest).toMatchObject({ format: 'sceneweave-asset-library', schemaVersion: 2 })
    expect(strFromU8(entries['library.json'])).not.toMatch(/dataUrl|base64,/)
    expect(manifest.items[0].textureAsset?.archiveEntry).toBe('assets/0-models_bench.png')
    expect(manifest.items[1].modelAsset?.archiveEntry).toBe('assets/1-models_bench.glb')
    expect(manifest.items[1].textureAsset?.archiveEntry).toBe('assets/1-models_bench.png')
    expect(Object.keys(entries)).toHaveLength(5)
    for (const { modelAsset, textureAsset } of manifest.items) {
      if (modelAsset) expect(entries[modelAsset.archiveEntry]).toEqual(glbBytes)
      if (textureAsset) expect(entries[textureAsset.archiveEntry]).toEqual(pngBytes)
    }
    unzipSync(zip, { filter: entry => {
      if (entry.name.startsWith('assets/')) expect(entry.compression).toBe(0)
      return false
    } })
    expect(importAssetLibraryZip(zip)).toStrictEqual(items)
    expect(importAssetLibraryZip(exportAssetLibraryZip([]))).toEqual([])
  })

  it('preserves GLB bytes across multiple ZIP and base64 chunks', () => {
    const bytes = new Uint8Array(glbBytes.length + 32_768).fill(0x20)
    bytes.set(glbBytes)
    const header = new DataView(bytes.buffer)
    header.setUint32(8, bytes.length, true)
    header.setUint32(12, bytes.length - 20, true) // The JSON chunk now includes the trailing spaces.
    const dataUrl = 'data:model/gltf-binary;base64,' + btoa(String.fromCharCode(...bytes))
    const item = { ...modelItem(), modelAsset: { ...glb, dataUrl } }
    const zip = exportAssetLibraryZip([item])
    expect(unzipSync(zip)['assets/0-models_bench.glb']).toEqual(bytes)
    expect(importAssetLibraryZip(zip)).toStrictEqual([item])
  })

  it.each([
    ['image/webp', 'webp', 'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAdQqI4Vpf+BiOh/AAA='],
    ['image/jpeg', 'jpg', '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCQASzH/9k='],
  ] as const)('round-trips a verified %s image', (mimeType, extension, base64) => {
    const item = { ...pngItem(), textureAsset: { mimeType, dataUrl: `data:${mimeType};base64,${base64}` } }
    const zip = exportAssetLibraryZip([item])
    expect(Object.keys(unzipSync(zip))).toContain(`assets/0-fern.${extension}`)
    expect(importAssetLibraryZip(zip)).toStrictEqual([item])
  })

  it.each(['../evil.png', '/library.json', 'C:\\library.json', 'assets/../evil.png', 'assets/__proto__.png',
    'assets/constructor.glb', 'assets/prototype.webp'])('rejects unsafe ZIP path %s', path => {
    const zip = zipSync({ 'library.json': strToU8('{}'), [path]: Uint8Array.of(1) })
    expect(() => importAssetLibraryZip(zip)).toThrow(/unsafe.*path/i)
  })

  it('rejects duplicate names and unsupported methods during central-directory inspection', () => {
    const zip = zipSync({ 'library.json': strToU8('{}'), 'library.jsox': strToU8('{}') })
    const { view, central } = zipHeaders(zip)
    const second = central + 46 + 'library.json'.length
    zip.set(strToU8('library.json'), second + 46)
    expect(() => importAssetLibraryZip(zip)).toThrow(/duplicate.*entry/i)
    view.setUint16(central + 10, 99, true)
    expect(() => importAssetLibraryZip(zip)).toThrow(/unsupported.*compression/i)
  })

  it('checks the cumulative 128 MiB declaration before extraction and bounds actual inflation', () => {
    const zip = zipSync({ 'library.json': strToU8('{}'), 'assets/x.png': pngBytes })
    const { view, central } = zipHeaders(zip)
    view.setUint32(central + 24, 128 * 1024 * 1024, true)
    expect(() => importAssetLibraryZip(zip)).toThrow(/128 MiB/i)
    const understated = zipSync({ 'library.json': strToU8(' '.repeat(80_000)) })
    const headers = zipHeaders(understated)
    headers.view.setUint32(22, 4, true)
    headers.view.setUint32(headers.central + 24, 4, true)
    expect(() => importAssetLibraryZip(understated)).toThrow(/exceeds its declared size/i)
  })

  it('requires a strict versioned manifest and safe JSON keys and asset pointers', () => {
    const entries = unzipSync(exportAssetLibraryZip([pngItem()]))
    const manifest = manifestOf(entries)
    for (const invalid of [{ ...manifest, format: 'sceneweave-world' }, { ...manifest, schemaVersion: 1 },
      { ...manifest, unknown: true }, { ...manifest, ...JSON.parse('{"__proto__":{}}') }]) {
      expect(() => importAssetLibraryZip(withManifest(entries, invalid))).toThrow()
    }
    const item = manifest.items[0]
    for (const textureAsset of [{ ...item.textureAsset, dataUrl: png.dataUrl }, { ...item.textureAsset, archiveEntry: '../fern.png' },
      { ...item.textureAsset, archiveEntry: 'assets/fern.glb' }, undefined]) {
      expect(() => importAssetLibraryZip(withManifest(entries, { ...manifest, items: [{ ...item, textureAsset }] }))).toThrow()
    }
  })

  it('rejects missing, reused and unreferenced media entries', () => {
    const entries = unzipSync(exportAssetLibraryZip([pngItem(), modelItem()]))
    const manifest = manifestOf(entries)
    const path = manifest.items[0].textureAsset!.archiveEntry
    manifest.items[1].textureAsset!.archiveEntry = path
    expect(() => importAssetLibraryZip(withManifest(entries, manifest))).toThrow(/duplicate.*reference/i)
    expect(() => importAssetLibraryZip(zipSync({ ...entries, 'assets/extra.png': pngBytes }))).toThrow(/unreferenced/i)
    delete entries[path]
    expect(() => importAssetLibraryZip(zipSync(entries))).toThrow(/missing.*reference/i)
    delete entries['library.json']
    expect(() => importAssetLibraryZip(zipSync(entries))).toThrow(/missing library.json/i)
  })

  it('verifies restored PNG bytes and GLB magic and version independently of the manifest', () => {
    const entries = unzipSync(exportAssetLibraryZip([modelItem()]))
    const item = manifestOf(entries).items[0]
    const texture = entries[item.textureAsset!.archiveEntry]
    texture[45] ^= 1
    expect(() => importAssetLibraryZip(zipSync(entries))).toThrow(/CRC/i)
    texture[45] ^= 1
    const model = entries[item.modelAsset!.archiveEntry]
    model[0] = 0
    expect(() => importAssetLibraryZip(zipSync(entries))).toThrow(/GLB/i)
    model[0] = glbBytes[0]
    model[4] = 1
    expect(() => importAssetLibraryZip(zipSync(entries))).toThrow(/GLB/i)
  })
})

describe('placing a personal asset into a world', () => {
  it('sets integer world placement and links independent embedded copies of the model and its thumbnail', () => {
    const item = modelItem()
    const point = { x: -250, y: 990 }
    const { prop, assets } = createPropAndAssetsFromPersonalItem(item, 'floor-2', point, 'drop')
    expect(prop).toStrictEqual({
      floorId: 'floor-2', positionMm: point, name: item.name, category: item.category, layer: item.layer,
      volumeKind: item.volumeKind, sizeMm: item.sizeMm, elevationMm: 0, rotationDeg: 0, visibility: 'public',
      modelAssetId: 'drop-models/bench-model', textureAssetId: 'drop-models/bench-texture',
    })
    expect(propSchema.parse({ id: 'placed', ...prop })).toEqual({ id: 'placed', ...prop })
    expect(assets).toStrictEqual([{ id: prop.modelAssetId, ...glb }, { id: prop.textureAssetId, ...png }])
    prop.sizeMm.height++
    prop.positionMm.x++
    assets[1].pixelWidth = 3
    expect(item).toStrictEqual(modelItem())
    expect(point).toEqual({ x: -250, y: 990 })
  })

  it('reuses stable IDs for a 2D prop and omits missing media in both directions', () => {
    const item = pngItem()
    delete item.volumeKind
    const point = { x: 0, y: 0 }
    const result = createPropAndAssetsFromPersonalItem(item, 'floor', point)
    const second = createPropAndAssetsFromPersonalItem(item, 'upper', { x: 500, y: 100 })
    expect(result.assets).toStrictEqual([{ id: result.prop.textureAssetId, ...png }])
    expect(second.assets).toStrictEqual(result.assets)
    expect(result.prop).not.toHaveProperty('modelAssetId')
    expect(result.prop).not.toHaveProperty('volumeKind')
    const modelOnly = modelItem()
    delete modelOnly.textureAsset
    const placed = createPropAndAssetsFromPersonalItem(modelOnly, 'floor', point)
    expect(placed.assets).toStrictEqual([{ id: placed.prop.modelAssetId, ...glb }])
    expect(placed.prop).not.toHaveProperty('textureAssetId')
    expect(() => createPropAndAssetsFromPersonalItem(item, 'floor', { x: 1.5, y: 0 })).toThrow()
  })
})
