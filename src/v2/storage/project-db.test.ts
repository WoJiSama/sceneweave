import { Dexie } from 'dexie'
import { IDBDatabase, IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankWorld, WorldStore } from '@sceneweave/core'
import { dataUrlFromBytes } from './archive-io.js'
import { saveEditorSnapshot, type SnapshotReply } from './project-autosave.js'
import {
  createProjectStorage, getIncomingMapLinks, ProjectSaveConflictError, resolveMapLocation,
  type MapContainerV2, type MapLinkV2,
} from './project-db.js'

const databaseName = 'sceneweave-v2-projects'
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII='

function useDatabase() {
  const indexedDB = new IDBFactory()
  vi.stubGlobal('indexedDB', indexedDB)
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  return indexedDB
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('map directory storage', () => {
  it('saves large snapshots locally when workers are unavailable and never retries a dispatched conflict', async () => {
    useDatabase()
    const storage = createProjectStorage()
    const doc = createBlankWorld()
    doc.props = Array.from({ length: 4096 }, (_, i) => ({
      id: 'cargo-' + i, floorId: doc.floors[0].id, positionMm: { x: i, y: 800 }, name: 'Cargo', category: 'crate',
      elevationMm: 0, rotationDeg: 0, sizeMm: { width: 400, depth: 400, height: 600 }, layer: 'object', visibility: 'public',
    }))
    const first = new WorldStore(doc).getSnapshot()
    const save = vi.spyOn(storage, 'saveProject')
    const terminate = vi.fn()
    let ready = false
    vi.stubGlobal('Worker', class {
      terminate = terminate
      onmessage?: (event: { data: SnapshotReply }) => void
      constructor() { queueMicrotask(() => this.onmessage?.({ data: { status: ready ? 'ready' : 'unavailable' } })) }
      postMessage() { queueMicrotask(() => this.onmessage?.({ data: { status: 'conflict' } })) }
    })
    await saveEditorSnapshot(storage, first, null, null)
    expect(save).toHaveBeenCalledOnce()
    ready = true
    const edited = Object.freeze({ ...first, name: '修改' })
    await expect(saveEditorSnapshot(storage, edited, undefined, first)).rejects.toBeInstanceOf(ProjectSaveConflictError)
    expect(terminate).toHaveBeenCalledTimes(2)
    expect(save).toHaveBeenCalledOnce()
    expect((await storage.loadProject(first.id))?.name).toBe(first.name)
  })

  it('runs conflict validation off thread for large heightfields even after the last terrain is removed', async () => {
    useDatabase()
    const storage = createProjectStorage()
    const doc = createBlankWorld({ widthMm: 48000, heightMm: 48000 })
    doc.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 500, cols: 97, rows: 97,
      rleMm: Array.from({ length: 97 * 97 }, (_, i) => [1, i % 2]).flat() }
    const original = new WorldStore(doc).getSnapshot()
    const cleared = new WorldStore({ ...createBlankWorld(), id: doc.id }).getSnapshot()
    const terminate = vi.fn()
    const save = vi.spyOn(storage, 'saveProject')
    vi.stubGlobal('Worker', class {
      onmessage?: (event: { data: SnapshotReply }) => void
      terminate = terminate
      constructor() { queueMicrotask(() => this.onmessage?.({ data: { status: 'ready' } })) }
      postMessage() { queueMicrotask(() => this.onmessage?.({ data: { status: 'conflict' } })) }
    })
    for (const [next, previous] of [[original, null], [cleared, original]] as const) {
      await expect(saveEditorSnapshot(storage, next, null, previous)).rejects.toBeInstanceOf(ProjectSaveConflictError)
    }
    expect(terminate).toHaveBeenCalledTimes(2)
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps miniature drafts at root and detaches older drafts when deleting an empty map folder', async () => {
    const indexedDB = useDatabase()
    const storage = createProjectStorage()
    const folder = await storage.createContainer('project', 'Maps')
    const draft = { ...createBlankWorld({ name: 'Draft' }), packId: 'miniatures' }
    const imported = { ...draft, id: 'imported-token' }
    expect((await storage.saveProject(draft, folder.id)).containerId).toBeNull()
    await storage.importDirectory({ maps: [{ doc: imported, containerId: folder.id }], containers: [], links: [] })
    expect((await storage.listDirectory()).maps.every(map => map.containerId === null)).toBe(true)
    await expect(storage.moveProject(draft.id, folder.id)).rejects.toThrow('棋子草稿')

    const db = await new Dexie(databaseName, { indexedDB, IDBKeyRange }).open()
    await db.table('mapSummaries').update(draft.id, { containerId: folder.id })
    db.close()
    await storage.deleteContainer(folder.id)
    const directory = await storage.listDirectory()
    expect(directory.containers).toEqual([])
    expect(directory.maps).toHaveLength(2)
    expect(directory.maps.every(map => map.containerId === null)).toBe(true)
    expect(await storage.loadProject(draft.id)).toEqual(draft)
  })

  it('migrates old documents into a metadata-only directory without altering coordinates or assets', async () => {
    const indexedDB = useDatabase()
    const legacy = new Dexie(databaseName, { indexedDB, IDBKeyRange })
    legacy.version(1).stores({ projects: '&id, name, packId, updatedAt' })
    const doc = createBlankWorld({ name: '河畔旅店' })
    doc.floors[0].boundsMm.x = -3000
    doc.assets.trace = { id: 'trace', mimeType: 'image/png', dataUrl: png }
    await legacy.table('projects').add({
      id: doc.id, doc, name: doc.name, packId: doc.packId, updatedAt: 12, roomCount: doc.rooms.length, propCount: doc.props.length,
    })
    legacy.close()

    const storage = createProjectStorage()
    expect(await storage.listDirectory()).toEqual({
      containers: [], links: [], maps: [expect.objectContaining({
        id: doc.id, containerId: null, updatedAt: 12, floors: [expect.objectContaining({ boundsMm: doc.floors[0].boundsMm })],
      })],
    })
    const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction')
    await storage.listDirectory()
    expect(transaction.mock.calls.map(([names]) => names).flat()).not.toContain('projects')
    expect(transaction.mock.calls.map(([names]) => names).flat()).not.toContain('assetData')
    expect((await storage.loadProject(doc.id))?.assets.trace.dataUrl).toBe(png)
  })

  it.each(['IndexedDB', 'memory'])('organizes and copies independent maps in %s', async mode => {
    if (mode === 'IndexedDB') useDatabase()
    else vi.stubGlobal('indexedDB', undefined)
    const storage = createProjectStorage()
    const city = await storage.createContainer('project', '王城')
    const market = await storage.createContainer('group', '商业区', city.id)
    const blocks = await storage.createContainer('group', '沿河街坊', market.id)
    await expect(storage.moveContainer(market.id, blocks.id)).rejects.toThrow('子分组')
    await storage.moveContainer(blocks.id, city.id)
    await storage.renameContainer(market.id, '新商业区')

    const inn = new WorldStore(createBlankWorld({ name: '河畔旅店', widthMm: 12000, heightMm: 8000, theme: 'indoor' }))
    expect(inn.addFloor({ name: '旅店二楼', elevationMm: 3500 })).toBeTruthy()
    const original = inn.getSnapshot()
    await storage.saveProject(original)
    await storage.moveProject(original.id, market.id)
    await storage.renameProject(original.id, '河畔旅店与马厩')
    const grouped = (await storage.listDirectory()).maps.find(map => map.id === original.id)
    expect(grouped).toMatchObject({ id: original.id, name: '河畔旅店与马厩', containerId: market.id })
    expect(grouped?.floors.map(floor => floor.id)).toEqual(original.floors.map(floor => floor.id))
    const copy = await storage.duplicateProject(original.id, '旅店副本')
    expect(copy?.id).not.toBe(original.id)
    await storage.moveProject(original.id, null)
    expect(await storage.loadProject(original.id)).toEqual({ ...original, name: '河畔旅店与马厩' })
    expect((await storage.listDirectory()).maps).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: original.id, containerId: null }),
      expect.objectContaining({ id: copy?.id, containerId: market.id }),
    ]))
  })

  it('keeps door and return references through renames, moves and reopen, and protects incoming links on delete', async () => {
    useDatabase()
    const storage = createProjectStorage()
    const street = new WorldStore(createBlankWorld({ name: '商业街道', theme: 'outdoor' }))
    const streetFloor = street.getSnapshot().floors[0].id
    const walls = street.addWallChain({ floorId: streetFloor, pointsMm: [{ x: 1000, y: 3000 }, { x: 8000, y: 3000 }] })!
    const openingId = street.addOpening(walls[0], { kind: 'door', centerOffsetMm: 2200, secret: true })!
    const inn = createBlankWorld({ name: '河畔旅店', theme: 'indoor' })
    const link: MapLinkV2 = {
      id: 'shop-door', name: '街道到旅店', source: { kind: 'door', mapId: street.getSnapshot().id, floorId: streetFloor, openingId },
      target: { mapId: inn.id, floorId: inn.floors[0].id, pointMm: { x: 1200, y: 2600 } },
      visibility: 'gm', bidirectional: true,
    }
    await storage.saveProject(street.getSnapshot())
    await storage.saveProject(inn)
    await storage.putMapLink(link)
    await storage.renameProject(inn.id, '旅店新名')
    const city = await storage.createContainer('project', '王城')
    await storage.moveProject(inn.id, city.id)

    const reopened = createProjectStorage()
    const persisted = await reopened.loadMapLink(link.id)
    expect(persisted).toEqual(link)
    expect(resolveMapLocation((await reopened.loadProject(inn.id))!, persisted!.target!)).toEqual(link.target)
    const origin = (await reopened.loadProject(link.source.mapId))!
    expect(resolveMapLocation(origin, link.source)?.pointMm).toEqual({ x: 3200, y: 3000 })
    expect(resolveMapLocation(origin, link.source, 'player')).toBeNull()
    const directory = await reopened.listDirectory()
    expect(getIncomingMapLinks(directory.links, inn.id, new Set(directory.maps.map(map => map.id)))).toEqual([link])
    await expect(reopened.deleteProject(inn.id, [])).rejects.toThrow('引用已发生变化')
    const renamedLink = { ...link, name: '旅店入口已换名' }
    await reopened.putMapLink(renamedLink)
    await expect(reopened.deleteProject(inn.id, [link])).rejects.toThrow('引用已发生变化')
    expect(await reopened.loadProject(inn.id)).toBeTruthy()
    await reopened.deleteProject(inn.id, [renamedLink])
    expect(await reopened.loadProject(inn.id)).toBeUndefined()
    const pending = { ...renamedLink, target: null }
    expect(await reopened.loadMapLink(link.id)).toEqual(pending)
    await reopened.saveProject(inn)
    expect(await reopened.loadMapLink(link.id)).toEqual(pending)
  })

  it.each(['IndexedDB', 'memory'])('turns a surviving return point into an editable pending entrance in %s', async mode => {
    if (mode === 'IndexedDB') useDatabase()
    else vi.stubGlobal('indexedDB', undefined)
    const storage = createProjectStorage()
    const street = createBlankWorld({ theme: 'outdoor' })
    const inn = createBlankWorld({ theme: 'indoor' })
    const woods = { ...street, id: 'woods' }
    const point = { x: 1500, y: 2500 }
    const source = { kind: 'point' as const, mapId: street.id, floorId: street.floors[0].id, pointMm: point }
    const target = { mapId: inn.id, floorId: inn.floors[0].id, pointMm: point }
    const roundTrip: MapLinkV2 = { id: 'round-trip', name: '旅店入口', source, target, bidirectional: true, visibility: 'gm' }
    const oneWay = { ...roundTrip, id: 'one-way', bidirectional: false }
    const missingTarget = { ...roundTrip, id: 'missing-target', target: { ...target, mapId: 'missing' } }
    const unaffected = { ...oneWay, id: 'unaffected', source: { ...source, mapId: woods.id } }
    await storage.saveProject(street)
    await storage.saveProject(inn)
    await storage.saveProject(woods)
    for (const link of [roundTrip, oneWay, missingTarget, unaffected]) await storage.putMapLink(link)

    const directory = await storage.listDirectory()
    const incoming = getIncomingMapLinks(directory.links, street.id, new Set(directory.maps.map(map => map.id)))
    expect(incoming).toEqual([roundTrip])
    await storage.deleteProject(street.id, incoming)
    const pending = { ...roundTrip, source: { ...target, kind: 'point' as const }, target: null }
    expect(await storage.loadMapLink(roundTrip.id)).toEqual(pending)
    expect(await storage.loadMapLink(oneWay.id)).toBeUndefined()
    expect(await storage.loadMapLink(missingTarget.id)).toBeUndefined()
    expect(await storage.loadMapLink(unaffected.id)).toEqual(unaffected)
    await storage.saveProject(street)
    expect(await storage.loadMapLink(roundTrip.id)).toEqual(pending)
    const retargeted = { ...pending, target: { ...target, mapId: woods.id, floorId: woods.floors[0].id } }
    await storage.putMapLink(retargeted)
    expect(await storage.loadMapLink(roundTrip.id)).toEqual(retargeted)
  })

  it.each(['IndexedDB', 'memory'])('deletes only empty containers, including during simultaneous moves in %s', async mode => {
    if (mode === 'IndexedDB') useDatabase()
    else vi.stubGlobal('indexedDB', undefined)
    const storage = createProjectStorage()
    const city = await storage.createContainer('project', '王城')
    const market = await storage.createContainer('group', '商业区', city.id)
    const inn = createBlankWorld({ name: '旅店' })
    await storage.saveProject(inn, market.id)
    await expect(storage.deleteContainer(city.id)).rejects.toThrow('子分组')
    await expect(storage.deleteContainer(market.id)).rejects.toThrow('地图')
    expect((await storage.listDirectory()).containers).toEqual(expect.arrayContaining([city, market]))
    expect((await storage.loadProject(inn.id))?.name).toBe(inn.name)

    await storage.moveProject(inn.id, null)
    const settled = await Promise.allSettled([
      storage.deleteContainer(market.id),
      storage.moveProject(inn.id, market.id),
    ])
    expect(settled.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const directory = await storage.listDirectory()
    expect(directory.maps[0].containerId).toBe(directory.containers.some(node => node.id === market.id) ? market.id : null)
    await storage.moveProject(inn.id, null)
    await storage.deleteContainer(market.id)
    await storage.deleteContainer(city.id)
    expect((await storage.listDirectory()).containers).toEqual([])
    expect((await storage.loadProject(inn.id))?.name).toBe(inn.name)
  })

  it('reuses checked content for ordinary edits but revalidates changed bytes and image metadata', async () => {
    useDatabase()
    const storage = createProjectStorage()
    const first = createBlankWorld({ theme: 'indoor' })
    first.assets.a = { id: 'a', mimeType: 'image/png', dataUrl: png }
    const digest = vi.spyOn(crypto.subtle, 'digest')
    await storage.saveProject(first)
    expect(digest).toHaveBeenCalledTimes(1)
    const next = structuredClone(first)
    next.name = '旅店'
    await storage.saveProject(next, undefined, first)
    expect(digest).toHaveBeenCalledTimes(1)
    const damaged = structuredClone(next)
    damaged.assets.a.pixelWidth = 2
    await expect(storage.saveProject(damaged, undefined, next)).rejects.toThrow('dimensions')
    damaged.assets.a = { id: 'a', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AQID' }
    await expect(storage.saveProject(damaged, undefined, next)).rejects.toThrow()
    expect(await storage.loadProject(next.id)).toEqual(next)
  })

  it('checks and hashes large snapshots once in the worker and rejects a damaged replacement before writing', async () => {
    useDatabase()
    const storage = createProjectStorage()
    const doc = createBlankWorld({ theme: 'indoor' })
    const bytes = new Uint8Array(200 * 1024).fill(32)
    const header = new DataView(bytes.buffer)
    ;[0x46546c67, 2, bytes.length, bytes.length - 20, 0x4e4f534a].forEach((v, i) => header.setUint32(i * 4, v, true))
    bytes.set(new TextEncoder().encode('{"asset":{"version":"2.0"}}'), 20)
    const mimeType = 'model/gltf-binary'
    doc.assets.model = { id: 'model', mimeType, dataUrl: dataUrlFromBytes(mimeType, bytes) }
    const terminate = vi.fn()
    const scope = { postMessage: vi.fn(), onmessage: async (_event: { data: unknown }) => {} }
    vi.stubGlobal('self', scope)
    await import('./project-media.worker.js')
    vi.stubGlobal('Worker', class {
      terminate = terminate
      onmessage?: (event: { data: unknown }) => void
      postMessage(data: unknown) {
        scope.postMessage.mockImplementationOnce(result => this.onmessage?.({ data: result }))
        void scope.onmessage({ data })
      }
    })
    const digest = vi.spyOn(crypto.subtle, 'digest')
    await storage.saveProject(doc)
    expect(digest).toHaveBeenCalledTimes(1)
    expect(terminate).toHaveBeenCalledTimes(1)
    const loaded = (await storage.loadProject(doc.id))!
    expect(loaded).toEqual(doc)
    const edited = { ...loaded, name: '山顶' }
    await storage.saveProject(edited, undefined, loaded)
    expect(terminate).toHaveBeenCalledTimes(2)
    expect(digest).toHaveBeenCalledTimes(2)
    const damaged = structuredClone(edited)
    bytes[0] = 0
    damaged.assets.model.dataUrl = dataUrlFromBytes(mimeType, bytes)
    await expect(storage.saveProject(damaged, undefined, edited)).rejects.toThrow('GLB')
    expect(terminate).toHaveBeenCalledTimes(3)
    expect(await storage.loadProject(doc.id)).toEqual(edited)
  })

  it('still validates a large embedded asset if the host blocks module workers', async () => {
    useDatabase()
    const storage = createProjectStorage()
    const blocked = vi.fn()
    vi.stubGlobal('Worker', class {
      constructor() { blocked(); throw new DOMException('Worker blocked', 'SecurityError') }
    })
    const doc = createBlankWorld({ theme: 'indoor' })
    const mimeType = 'model/gltf-binary'
    doc.assets.model = { id: 'model', mimeType, dataUrl: dataUrlFromBytes(mimeType, new Uint8Array(200 * 1024)) }
    await expect(storage.saveProject(doc)).rejects.toThrow('GLB')
    expect(blocked).toHaveBeenCalledOnce()
    expect(await storage.loadProject(doc.id)).toBeUndefined()
  })

  it.each(['IndexedDB', 'memory'])('rejects a corrupt media batch without creating any maps in %s', async mode => {
    if (mode === 'IndexedDB') useDatabase()
    else vi.stubGlobal('indexedDB', undefined)
    const storage = createProjectStorage()
    const damaged = createBlankWorld({ theme: 'indoor' })
    damaged.assets.a = { id: 'a', mimeType: 'model/gltf-binary', dataUrl: 'data:model/gltf-binary;base64,AQID' }
    await expect(storage.importDirectory({ containers: [], links: [], maps: [
      { doc: createBlankWorld({ theme: 'outdoor' }), containerId: null }, { doc: damaged, containerId: null },
    ] })).rejects.toThrow('GLB')
    expect((await storage.listDirectory()).maps).toEqual([])
  })

  it('shares identical per-map media until the final referencing map is removed', async () => {
    const indexedDB = useDatabase()
    const storage = createProjectStorage()
    const first = createBlankWorld({ theme: 'indoor' })
    first.assets.a = { id: 'a', mimeType: 'image/png', dataUrl: png }
    const second = createBlankWorld({ theme: 'outdoor' })
    second.assets.b = { id: 'b', mimeType: 'image/png', dataUrl: png }
    await storage.saveProject(first)
    await storage.saveProject(second)
    const native = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const countAssets = () => new Promise<number>((resolve, reject) => {
      const request = native.transaction('assetData').objectStore('assetData').count()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      expect(await countAssets()).toBe(1)
      await storage.deleteProject(first.id)
      expect(await countAssets()).toBe(1)
      expect((await storage.loadProject(second.id))?.assets.b.dataUrl).toBe(png)
      await storage.deleteProject(second.id)
      expect(await countAssets()).toBe(0)
    } finally {
      native.close()
    }
  })

  it('atomically rejects a malformed import and a concurrent stale map save', async () => {
    useDatabase()
    const storage = createProjectStorage()
    const doc = createBlankWorld()
    const nodes: MapContainerV2[] = [
      { kind: 'group', id: 'a', name: 'A', parentId: 'b' },
      { kind: 'group', id: 'b', name: 'B', parentId: 'a' },
    ]
    await expect(storage.importDirectory({
      containers: nodes, maps: [{ doc, containerId: nodes[0].id }], links: [],
    })).rejects.toThrow('子分组')
    expect(await storage.listDirectory()).toEqual({ maps: [], links: [], containers: [] })

    await storage.saveProject(doc)
    const previous = (await storage.loadProject(doc.id))!
    const second = createProjectStorage()
    const writes = await Promise.allSettled([
      storage.saveProject({ ...previous, name: '一号窗口' }, undefined, previous),
      second.saveProject({ ...previous, name: '二号窗口' }, undefined, previous),
    ])
    expect(writes.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = writes.filter(result => result.status === 'rejected')
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toBeInstanceOf(ProjectSaveConflictError)
    const saved = await storage.loadProject(doc.id)
    expect((await storage.listDirectory()).maps[0].name).toBe(saved?.name)
  })
})
