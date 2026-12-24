import { afterEach, describe, expect, it } from 'vitest'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { WorldStore } from '../core/commands.js'
import { createBlankWorld } from '../core/starter-scenes.js'
import {
  createTemplateLibraryStorage,
  exportTemplateLibraryZip,
  extractGroupTemplate,
  extractRoomTemplate,
  importTemplateLibraryZip,
  stampTemplateOntoStore,
} from './template-library.js'
import type { QuarterTurns } from './template-library.js'

const VALID_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGM4m+n9HwAGCQKB2IKg4gAAAABJRU5ErkJggg=='
const VALID_GLB_DATA_URL = 'data:model/gltf-binary;base64,Z2xURgIAAABIAAAANAAAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3t9XX0g'

const originalIDB = globalThis.indexedDB
const originalIDBKeyRange = globalThis.IDBKeyRange

afterEach(() => {
  Object.defineProperty(globalThis, 'indexedDB', { value: originalIDB, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'IDBKeyRange', { value: originalIDBKeyRange, configurable: true, writable: true })
})

function buildSampleRoomWorld() {
  const store = new WorldStore(createBlankWorld({ theme: 'indoor', name: 'Source Tavern' }))
  const floorId = store.getSnapshot().floors[0].id
  expect(store.upsertAsset({ id: 'floor-tex', mimeType: 'image/png', dataUrl: VALID_PNG_DATA_URL, pixelWidth: 1, pixelHeight: 1 })).toBe(true)
  expect(store.upsertAsset({ id: 'table-glb', mimeType: 'model/gltf-binary', dataUrl: VALID_GLB_DATA_URL })).toBe(true)

  const added = store.addRoom({
    floorId,
    name: '客堂',
    purpose: 'common',
    polygonMm: [
      { x: 2000, y: 2000 },
      { x: 6000, y: 2000 },
      { x: 6000, y: 5000 },
      { x: 2000, y: 5000 },
    ],
    floorMaterial: 'wood-floor',
    floorTextureAssetId: 'floor-tex',
    visibility: 'public',
  })
  expect(added).not.toBeNull()
  const roomId = added!.roomId
  const walls = store.getSnapshot().walls.filter(w => w.roomIds.includes(roomId))
  expect(walls.length).toBe(4)

  const northWall = walls.find(w => w.startMm.y === 2000 && w.endMm.y === 2000)!
  const eastWall = walls.find(w => w.startMm.x === 6000 && w.endMm.x === 6000)!
  expect(store.addOpening(northWall.id, { kind: 'door', centerOffsetMm: 2000, widthMm: 1000, state: 'open' })).toBeTruthy()
  expect(store.addOpening(eastWall.id, { kind: 'window', centerOffsetMm: 1500, widthMm: 1200 })).toBeTruthy()

  const propId = store.addProp({
    floorId,
    roomId,
    name: '长木桌',
    category: 'trestle-table',
    positionMm: { x: 4500, y: 3500 },
    elevationMm: 0,
    rotationDeg: 0,
    sizeMm: { width: 1600, depth: 800, height: 750 },
    layer: 'object',
    visibility: 'public',
    modelAssetId: 'table-glb',
  })
  const lightId = store.addLight({
    floorId,
    roomId,
    positionMm: { x: 4500, y: 3500 },
    elevationMm: 1500,
    color: '#ffb35c',
    radiusMm: 3000,
    intensity: 2,
    visibility: 'public',
  })
  const noteId = store.addNote({
    floorId,
    positionMm: { x: 3000, y: 3000 },
    text: '桌面暗格线索',
    kind: 'clue',
    visibility: 'gm',
  })
  expect(propId && lightId && noteId).toBeTruthy()
  return { store, floorId, roomId, propId: propId!, lightId: lightId!, noteId: noteId! }
}

describe('Cross-project template library (Wave D2)', () => {
  it('collects alternate token pose assets and remaps their references when stamping', () => {
    const source = new WorldStore(createBlankWorld())
    const floorId = source.getSnapshot().floors[0].id
    const sizeMm = { width: 1200, depth: 1600, height: 850 }
    const asset = { id: 'miniature-model', mimeType: 'model/gltf-binary', dataUrl: VALID_GLB_DATA_URL } as const
    const image = { mimeType: 'image/png', dataUrl: VALID_PNG_DATA_URL, pixelWidth: 1, pixelHeight: 1 } as const
    const added = source.placeMapToken({
      floorId, name: 'Burrower', positionMm: { x: 2000, y: 1500 }, footprint: { mode: 'cells', columns: 1, rows: 1 },
      assets: [asset, { ...image, id: 'crawl-png' }, { ...image, id: 'alert-png' }],
      appearance: { poseId: 'crawl', poses: [
        { id: 'crawl', name: 'Crawl', modelAssetId: asset.id, textureAssetId: 'crawl-png', sizeMm },
        { id: 'alert', name: 'Alert', modelAssetId: asset.id, textureAssetId: 'alert-png', sizeMm },
      ] },
    })!
    const extracted = extractGroupTemplate(source.getSnapshot(), floorId, [{ kind: 'prop', id: added }], 'Burrower')
    expect(Object.keys(extracted.assets).sort()).toEqual(['alert-png', 'crawl-png', 'miniature-model'])
    const destination = new WorldStore(createBlankWorld())
    expect(destination.upsertAsset({ ...asset, id: 'alert-png' })).toBe(true)
    const stamped = stampTemplateOntoStore(destination, { ...extracted, id: 'token-set', createdAt: 0, updatedAt: 0 }, floorId, { x: 2000, y: 2000 })
    expect(stamped.ok).toBe(true)
    const token = destination.getSnapshot().props[0]
    expect(token.token?.appearance?.poses[1].textureAssetId).not.toBe('alert-png')
    expect(destination.setMapTokenPose(token.id, 'alert')).toBe(true)
    const active = destination.getSnapshot().props[0]
    expect(destination.getSnapshot().assets[active.textureAssetId!]).toMatchObject(image)
    expect(destination.getSnapshot().assets['alert-png']).toMatchObject({ mimeType: 'model/gltf-binary' })
  })

  it('supports IndexedDB CRUD and graceful memory fallback', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { value: new IDBFactory(), configurable: true, writable: true })
    Object.defineProperty(globalThis, 'IDBKeyRange', { value: IDBKeyRange, configurable: true, writable: true })

    const { store, floorId, propId, lightId } = buildSampleRoomWorld()
    const storage = createTemplateLibraryStorage()
    const draft = extractGroupTemplate(store.getSnapshot(), floorId, [
      { kind: 'prop', id: propId },
      { kind: 'light', id: lightId },
    ], '酒馆餐桌组')

    const saved = await storage.saveTemplate(draft)
    expect(saved.kind).toBe('group')
    expect((await storage.listTemplates()).map(t => t.id)).toEqual([saved.id])

    const renamed = await storage.renameTemplate(saved.id, '标准餐桌组合')
    expect(renamed?.name).toBe('标准餐桌组合')
    expect((await storage.getTemplate(saved.id))?.name).toBe('标准餐桌组合')

    await storage.deleteTemplate(saved.id)
    expect(await storage.listTemplates()).toEqual([])

    // Memory fallback when IndexedDB is unavailable.
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true })
    const memStorage = createTemplateLibraryStorage()
    const memSaved = await memStorage.saveTemplate(draft)
    expect((await memStorage.listTemplates()).length).toBe(1)
    expect((await memStorage.getTemplate(memSaved.id))?.name).toBe('酒馆餐桌组')
  })

  it('stamps group templates at 0/90/180/270 deg with single-step undo', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true })
    const { store, floorId, propId, lightId, noteId } = buildSampleRoomWorld()
    const storage = createTemplateLibraryStorage()
    const saved = await storage.saveTemplate(
      extractGroupTemplate(store.getSnapshot(), floorId, [
        { kind: 'prop', id: propId },
        { kind: 'light', id: lightId },
        { kind: 'note', id: noteId },
      ], '餐桌+灯+线索'),
    )

    const targetStore = new WorldStore(createBlankWorld({ theme: 'indoor', name: 'Target' }))
    const targetFloorId = targetStore.getSnapshot().floors[0].id

    for (const turns of [0, 1, 2, 3] as QuarterTurns[]) {
      const result = stampTemplateOntoStore(targetStore, saved, targetFloorId, { x: 8000, y: 7000 }, turns)
      expect(result.ok).toBe(true)
      expect(result.addedRefs.length).toBe(3)
      const doc = targetStore.getSnapshot()
      expect(doc.props.length).toBe(1)
      expect(doc.props[0].rotationDeg).toBe(turns * 90)
      expect(doc.lights.length).toBe(1)
      expect(doc.notes.length).toBe(1)
      expect(doc.assets[doc.props[0].modelAssetId!]).toBeDefined()

      // One undo reverts the entire stamp atomically.
      expect(targetStore.undo()).toBe(true)
      expect(targetStore.getSnapshot().props.length).toBe(0)
      expect(targetStore.getSnapshot().lights.length).toBe(0)
      expect(targetStore.getSnapshot().notes.length).toBe(0)
    }
  })

  it('preserves a street unit and rotates its ridge and chimney when reused as a room', () => {
    const { store, roomId, floorId } = buildSampleRoomWorld()
    const roof = { style: 'gable', material: 'slate', ridgeAxis: 'x', pitchDeg: 32, overhangMm: 140,
      hasChimney: true, chimneyPositionMm: { x: 4900, y: 3500 } } as const
    const unit = { storeys: 3, roofTone: 'plum', wallStyle: 'ruins-stone', terrace: 'garden', roof } as const
    expect(store.updateRoomFrontage(roomId, unit)).toBe(true)
    const template = { ...extractRoomTemplate(store.getSnapshot(), roomId), id: 'row-house', createdAt: 1, updatedAt: 1 }
    const target = new WorldStore(createBlankWorld())
    const result = stampTemplateOntoStore(target, template, floorId, { x: 8000, y: 7000 }, 1)
    expect(result.ok).toBe(true)
    const rotated = target.getSnapshot()
    expect(rotated.rooms[0].frontage).toEqual({ ...unit,
      roof: { ...roof, ridgeAxis: 'y', chimneyPositionMm: { x: 8000, y: 7900 } } })
    expect(rotated.buildings[0].roof).toEqual(rotated.rooms[0].frontage?.roof)
    expect(target.undo()).toBe(true)
    expect(target.getSnapshot().rooms).toHaveLength(0)
  })

  it('extracts a full room template and stamps it rotated 90 deg with shared-wall merging & openings', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true })
    const { store, roomId } = buildSampleRoomWorld()
    const storage = createTemplateLibraryStorage()
    const roomTemplate = await storage.saveTemplate(extractRoomTemplate(store.getSnapshot(), roomId, '标准客堂'))

    expect(roomTemplate.kind).toBe('room')
    if (roomTemplate.kind !== 'room') throw new Error('Expected room template')
    expect(roomTemplate.openings.length).toBe(2)
    expect(roomTemplate.props.length).toBe(1)
    expect(Object.keys(roomTemplate.assets).sort()).toEqual(['floor-tex', 'table-glb'])

    // Target world has an existing adjacent room on [2000..5000] x [2000..6000].
    // Rotated 90 deg, our 4000x3000 room becomes 3000x4000; stamping centered at (6500, 4000) puts it at [5000..8000] x [2000..6000] sharing x=5000!
    const target = new WorldStore(createBlankWorld({ theme: 'indoor', name: 'Inn Expansion' }))
    const targetFloorId = target.getSnapshot().floors[0].id
    target.addRoom({
      floorId: targetFloorId,
      name: '大厅',
      polygonMm: [
        { x: 2000, y: 2000 },
        { x: 5000, y: 2000 },
        { x: 5000, y: 6000 },
        { x: 2000, y: 6000 },
      ],
      floorMaterial: 'stone-floor',
      visibility: 'public',
    })

    const stamped = stampTemplateOntoStore(target, roomTemplate, targetFloorId, { x: 6500, y: 4000 }, 1)
    expect(stamped.ok).toBe(true)
    expect(stamped.roomId).toBeTruthy()

    const after = target.getSnapshot()
    expect(after.rooms.length).toBe(2)
    // Adjacent wall at x=5000 merged cleanly into a shared wall!
    expect(after.walls.some(w => w.roomIds.length === 2)).toBe(true)
    const openings = after.walls.flatMap(w => w.openings)
    expect(openings.some(o => o.kind === 'door')).toBe(true)
    expect(openings.some(o => o.kind === 'window')).toBe(true)
    expect(after.props.length).toBe(1)
    expect(after.props[0].rotationDeg).toBe(90)
    expect(after.lights.length).toBe(1)
    expect(after.notes.length).toBe(1)

    // Single undo removes the stamped room, openings, props, lights, and notes.
    expect(target.undo()).toBe(true)
    expect(target.getSnapshot().rooms.length).toBe(1)
    expect(target.getSnapshot().props.length).toBe(0)
  })

  it('exports and imports secure template library ZIPs and rejects path traversal / bad binaries', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true })
    const { store, roomId } = buildSampleRoomWorld()
    const storage = createTemplateLibraryStorage()
    const saved = await storage.saveTemplate(extractRoomTemplate(store.getSnapshot(), roomId, '备份房间'))

    const zipBytes = exportTemplateLibraryZip([saved])
    const restored = importTemplateLibraryZip(zipBytes)
    expect(restored).toEqual([saved])

    // Reject path traversal & forbidden names before extraction.
    const evilZip = zipSync({
      '../escape.png': new Uint8Array([1, 2, 3]),
      'templates.json': strToU8(JSON.stringify({ format: 'sceneweave-template-library', schemaVersion: 2, items: [] })),
    })
    expect(() => importTemplateLibraryZip(evilZip)).toThrow()

    const protoZip = zipSync({
      'assets/__proto__.png': new Uint8Array([1, 2, 3]),
      'templates.json': strToU8(JSON.stringify({ format: 'sceneweave-template-library', schemaVersion: 2, items: [] })),
    })
    expect(() => importTemplateLibraryZip(protoZip)).toThrow()

    // Reject blob: URLs when saving.
    const badRoom = {
      ...saved,
      assets: { ...saved.assets, 'floor-tex': { id: 'floor-tex', mimeType: 'image/png' as const, dataUrl: 'blob:https://example.test/123' } },
    }
    await expect(storage.saveTemplate(badRoom)).rejects.toThrow()
  })

  it('round-trips a local template and rejects public backdrop fields at the template boundary', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { value: new IDBFactory(), configurable: true, writable: true })
    Object.defineProperty(globalThis, 'IDBKeyRange', { value: IDBKeyRange, configurable: true, writable: true })
    const { store, floorId, propId } = buildSampleRoomWorld()
    const storage = createTemplateLibraryStorage()
    const draft = extractGroupTemplate(store.getSnapshot(), floorId, [{ kind: 'prop', id: propId }], 'Table fitting')
    const saved = await storage.saveTemplate(draft)
    const archive = exportTemplateLibraryZip([saved])
    const [restored] = importTemplateLibraryZip(archive)
    expect(restored).toStrictEqual(await storage.getTemplate(saved.id))
    expect(restored.props[0]).not.toHaveProperty('publicBackdrop')
    expect(restored.assets['table-glb'].dataUrl).toBe(VALID_GLB_DATA_URL)

    const forged = { ...saved, props: saved.props.map(prop => ({ ...prop, publicBackdrop: true as const })) }
    await expect(storage.saveTemplate(forged)).rejects.toThrow(/publicBackdrop/)
    expect(() => exportTemplateLibraryZip([forged])).toThrow(/publicBackdrop/)
    const entries = unzipSync(archive)
    const manifest = JSON.parse(strFromU8(entries['templates.json']))
    manifest.items[0].props[0].publicBackdrop = true
    entries['templates.json'] = strToU8(JSON.stringify(manifest))
    expect(() => importTemplateLibraryZip(zipSync(entries))).toThrow(/publicBackdrop/)
    expect(await storage.listTemplates()).toEqual([saved])

    const target = new WorldStore(createBlankWorld())
    const before = target.getSnapshot()
    const center = { x: 8000, y: 7000 }
    expect(stampTemplateOntoStore(target, forged, before.floors[0].id, center).ok).toBe(false)
    expect(target.getSnapshot()).toBe(before)
    expect(stampTemplateOntoStore(target, restored, before.floors[0].id, center).ok).toBe(true)
    expect(target.getSnapshot().props[0]).not.toHaveProperty('publicBackdrop')
  })
})
