import { Dexie } from 'dexie'
import { IDBDatabase, IDBFactory, IDBKeyRange, IDBObjectStore, IDBVersionChangeEvent } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankWorld } from '@sceneweave/core'
import { createMiniature } from '@sceneweave/pack-miniatures'
import { readHomeMapDirectory, readHomeMiniatures, type MapLinkV2 } from '@sceneweave/storage/home-index'
import { createMiniatureLibrary } from './miniature-library.js'
import { createProjectStorage } from './project-db.js'

const projectDatabase = 'sceneweave-v2-projects'
const miniatureDatabase = 'sceneweave-miniature-parts'
const emptyDirectory = { maps: [], containers: [], links: [] }
const dexieDependencies = { ...Dexie.dependencies }
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII='
const alertPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNglfv/HwADcAIiMKPLDAAAAABJRU5ErkJggg=='
const glb = 'data:model/gltf-binary;base64,Z2xURgIAAABIAAAANAAAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3t9XX0g'

function useDatabase() {
  const indexedDB = new IDBFactory()
  vi.stubGlobal('indexedDB', indexedDB)
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  Object.assign(Dexie.dependencies, { indexedDB, IDBKeyRange })
  return indexedDB
}

function miniatureFixture(name: string) {
  const design = createMiniature('crawler')
  const poses = design.poses.map(pose => ({
    id: pose.id, name: pose.name, sizeMm: { width: 1000, depth: 1200, height: 800 },
    modelAssetId: 'model', textureAssetId: `image-${pose.id}`,
  }))
  return {
    name, design, sourceAssets: {}, appearance: { poseId: 'alert', poses },
    assets: [
      { id: 'model', mimeType: 'model/gltf-binary' as const, dataUrl: glb },
      { id: 'image-crawl', mimeType: 'image/png' as const, dataUrl: png },
      { id: 'image-alert', mimeType: 'image/png' as const, dataUrl: alertPng },
    ],
  }
}

afterEach(() => {
  Object.assign(Dexie.dependencies, dexieDependencies)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('home index', () => {
  it.each(['with databases()', 'without databases()'])('leaves a fresh environment ready for Dexie %s', async mode => {
    const indexedDB = useDatabase()
    const databases = indexedDB.databases.bind(indexedDB)
    if (mode === 'without databases()') Object.defineProperty(indexedDB, 'databases', { value: undefined })
    const open = vi.spyOn(indexedDB, 'open')

    expect(await readHomeMapDirectory()).toEqual(emptyDirectory)
    expect(await readHomeMiniatures()).toEqual([])
    expect(await databases()).toEqual([])
    expect(open.mock.calls).toEqual(mode === 'with databases()' ? [] : [[projectDatabase], [miniatureDatabase]])

    const storage = createProjectStorage()
    const doc = createBlankWorld({ name: 'First map' })
    const summary = await storage.saveProject(doc)
    expect(await storage.listDirectory()).toEqual({ ...emptyDirectory, maps: [summary] })
    expect(await storage.loadProject(doc.id)).toEqual(doc)
    const library = createMiniatureLibrary()
    try {
      expect(await library.listMiniatures()).toEqual([])
      expect(await databases()).toEqual(expect.arrayContaining([
        { name: projectDatabase, version: 20 }, { name: miniatureDatabase, version: 30 },
      ]))
    } finally {
      library.close()
    }
  })

  it('returns empty summaries when IndexedDB is unavailable or opening is denied', async () => {
    vi.stubGlobal('indexedDB', undefined)
    expect(await readHomeMapDirectory()).toEqual(emptyDirectory)
    expect(await readHomeMiniatures()).toEqual([])

    const indexedDB = useDatabase()
    Object.defineProperty(indexedDB, 'databases', { value: undefined })
    vi.spyOn(indexedDB, 'open').mockImplementation(() => { throw new DOMException('Access denied', 'SecurityError') })
    expect(await readHomeMapDirectory()).toEqual(emptyDirectory)
    expect(await readHomeMiniatures()).toEqual([])
  })

  it('returns empty when opening is blocked and closes a connection that arrives later', async () => {
    const indexedDB = useDatabase()
    await createProjectStorage().listDirectory()
    const nativeOpen = indexedDB.open.bind(indexedDB)
    vi.spyOn(indexedDB, 'open').mockImplementation(name => {
      const request = nativeOpen(name)
      queueMicrotask(() => request.onblocked?.(new IDBVersionChangeEvent('blocked')))
      return request
    })
    const close = vi.spyOn(IDBDatabase.prototype, 'close')
    const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction')

    expect(await readHomeMapDirectory()).toEqual(emptyDirectory)
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(transaction).not.toHaveBeenCalled()
  })

  it('matches the full directory using one readonly transaction on the three summary stores', async () => {
    useDatabase()
    const storage = createProjectStorage()
    const city = await storage.createContainer('project', 'City')
    const market = await storage.createContainer('group', 'Market', city.id)
    const older = { ...createBlankWorld({ name: 'Archive' }), id: 'archive' }
    const inn = { ...createBlankWorld({ name: 'Inn' }), id: 'inn' }
    const street = { ...createBlankWorld({ name: 'Street' }), id: 'street' }
    inn.assets.trace = { id: 'trace', mimeType: 'image/png', dataUrl: png }
    const now = vi.spyOn(Date, 'now').mockReturnValue(10)
    await storage.saveProject(older)
    now.mockReturnValue(20)
    await storage.saveProject(street, city.id)
    await storage.saveProject(inn, market.id)
    now.mockRestore()
    const link: MapLinkV2 = {
      id: 'entrance', name: 'Entrance', bidirectional: true, visibility: 'gm',
      source: { kind: 'point', mapId: street.id, floorId: street.floors[0].id, pointMm: { x: 1000, y: 1000 } },
      target: { mapId: inn.id, floorId: inn.floors[0].id, pointMm: { x: 2000, y: 2000 } },
    }
    await storage.putMapLink(link)
    const expected = await storage.listDirectory()
    expect(expected.maps.map(map => map.id)).toEqual([inn.id, street.id, older.id])
    expect(expected.containers).toHaveLength(2)
    expect(expected.links).toEqual([link])

    const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction')
    const getAll = vi.spyOn(IDBObjectStore.prototype, 'getAll')
    const close = vi.spyOn(IDBDatabase.prototype, 'close')
    expect(await readHomeMapDirectory()).toEqual(expected)
    const stores = ['mapSummaries', 'containers', 'mapLinks']
    expect(transaction.mock.calls).toEqual([[stores, 'readonly']])
    expect(getAll.mock.contexts).toEqual(stores.map(name => expect.objectContaining({ name })))
    expect(close).toHaveBeenCalledOnce()
  })

  it('leaves migration of a legacy project database to full storage', async () => {
    const indexedDB = useDatabase()
    const legacy = new Dexie(projectDatabase)
    legacy.version(1).stores({ projects: '&id, name, packId, updatedAt' })
    const doc = createBlankWorld({ name: 'Legacy inn' })
    await legacy.table('projects').add({ id: doc.id, doc, updatedAt: 12 })
    legacy.close()
    const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction')
    const close = vi.spyOn(IDBDatabase.prototype, 'close')

    expect(await readHomeMapDirectory()).toEqual({ needsFullStorage: true })
    expect(transaction).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledOnce()
    expect(await indexedDB.databases()).toEqual([{ name: projectDatabase, version: 10 }])

    const storage = createProjectStorage()
    const upgraded = await storage.listDirectory()
    expect(upgraded.maps).toEqual([expect.objectContaining({ id: doc.id, name: doc.name, updatedAt: 12 })])
    expect(await storage.loadProject(doc.id)).toEqual(doc)
    expect(await indexedDB.databases()).toEqual([{ name: projectDatabase, version: 20 }])
    expect(await readHomeMapDirectory()).toEqual(upgraded)
  })

  it('reads only miniature summaries in update order and strips invalid thumbnail URLs', async () => {
    useDatabase()
    const library = createMiniatureLibrary()
    vi.spyOn(Date, 'now').mockReturnValue(32)
    const newer = await library.addMiniature(miniatureFixture('Crawler with thumbnail'))
    library.close()
    const db = await new Dexie(miniatureDatabase).open()
    const earlier = { id: 'old', name: 'Earlier', updatedAt: 16, thumbnailDataUrl: png }
    const legacy = { id: 'legacy', name: 'Legacy' }
    const unsafe = { id: 'unsafe', name: 'Remote thumbnail', updatedAt: 16 }
    const nonImage = { id: 'non-image', name: 'Non-image thumbnail' }
    await db.table('miniatures').bulkPut([
      earlier, legacy, { ...unsafe, thumbnailDataUrl: 'https://example.test/remote.png' },
      { ...nonImage, thumbnailDataUrl: 'data:text/plain;base64,YQ==', updatedAt: Number.NaN },
      { id: 'invalid', name: 42 },
    ])
    db.close()

    const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction')
    const getAll = vi.spyOn(IDBObjectStore.prototype, 'getAll')
    const close = vi.spyOn(IDBDatabase.prototype, 'close')
    expect(await readHomeMiniatures()).toEqual([newer, earlier, unsafe, legacy, nonImage])
    expect(transaction.mock.calls).toEqual([[['miniatures'], 'readonly']])
    expect(getAll.mock.contexts).toEqual([expect.objectContaining({ name: 'miniatures' })])
    expect(close).toHaveBeenCalledOnce()
  })

  it('leaves an older miniature library without summaries at its existing version', async () => {
    const indexedDB = useDatabase()
    const legacy = new Dexie(miniatureDatabase)
    legacy.version(1).stores({ kits: '&id' })
    await legacy.open()
    legacy.close()

    expect(await readHomeMiniatures()).toEqual([])
    expect(await indexedDB.databases()).toEqual([{ name: miniatureDatabase, version: 10 }])
  })
})

describe('personal miniature library', () => {
  it('saves the active pose PNG and sorts by updated time, including ties and legacy summaries', async () => {
    useDatabase()
    const now = vi.spyOn(Date, 'now').mockReturnValue(10)
    const library = createMiniatureLibrary()
    try {
      const old = await library.addMiniature(miniatureFixture('Old'))
      now.mockReturnValue(20)
      const input = miniatureFixture('  Ready to place  ')
      const newest = await library.addMiniature(input)
      const tie = await library.addMiniature(miniatureFixture('Second pose'))
      expect(newest).toEqual({ id: newest.id, name: 'Ready to place', updatedAt: 20, thumbnailDataUrl: alertPng })
      expect(await library.getMiniature(newest.id)).toMatchObject({ ...newest, appearance: input.appearance })

      const db = await new Dexie(miniatureDatabase).open()
      const legacy = { id: old.id, name: old.name }
      await db.table('miniatures').put(legacy)
      db.close()
      const expected = [...[newest, tie].sort((a, b) => a.id.localeCompare(b.id)), legacy]
      expect(await library.listMiniatures()).toEqual(expected)
      expect(await readHomeMiniatures()).toEqual(expected)
      expect(await library.getMiniature(old.id)).toEqual({ id: old.id, ...miniatureFixture(old.name) })
    } finally {
      library.close()
    }
  })

  it('renames the summary with a new timestamp and keeps its payload and thumbnail', async () => {
    useDatabase()
    const now = vi.spyOn(Date, 'now').mockReturnValue(10)
    const library = createMiniatureLibrary()
    try {
      const input = miniatureFixture('Original')
      const saved = await library.addMiniature(input)
      await expect(library.renameMiniature(saved.id, '  ')).rejects.toThrow('100')
      await expect(library.renameMiniature(saved.id, '棋'.repeat(101))).rejects.toThrow('100')
      expect(await library.listMiniatures()).toEqual([saved])
      expect(await library.renameMiniature('absent', 'Missing')).toBeUndefined()
      now.mockReturnValue(30)
      const renamed = { ...saved, name: 'Updated', updatedAt: 30 }
      expect(await library.renameMiniature(saved.id, ' Updated ')).toEqual(renamed)
      expect(await readHomeMiniatures()).toEqual([renamed])
      expect(await library.getMiniature(saved.id)).toMatchObject({
        ...renamed, assets: input.assets, design: input.design, appearance: input.appearance,
      })
    } finally {
      library.close()
    }
  })

  it('removes the summary and payload in one transaction and reports a missing entry', async () => {
    useDatabase()
    const library = createMiniatureLibrary()
    try {
      const saved = await library.addMiniature(miniatureFixture('To delete'))
      const remove = vi.spyOn(IDBObjectStore.prototype, 'delete')
      expect(await library.deleteMiniature(saved.id)).toBe(true)
      const stores = remove.mock.contexts as IDBObjectStore[]
      expect(stores.map(store => store.name).sort()).toEqual(['miniaturePayloads', 'miniatures'])
      expect(new Set(stores.map(store => store.transaction)).size).toBe(1)
      expect(stores[0].transaction.mode).toBe('readwrite')
      expect(await library.deleteMiniature(saved.id)).toBe(false)
      expect(await readHomeMiniatures()).toEqual([])
      expect(await library.getMiniature(saved.id)).toBeUndefined()
      const db = await new Dexie(miniatureDatabase).open()
      expect(await db.table('miniaturePayloads').count()).toBe(0)
      db.close()
    } finally {
      library.close()
    }
  })
})
