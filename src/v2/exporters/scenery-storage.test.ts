import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, expect, it, vi } from 'vitest'
import { filterWorldForAudience, parseWorldBlueprint, WorldStore } from '@sceneweave/core'
import { buildCatalogHouse, generateProceduralWorld } from '@sceneweave/generators'
import { createProjectStorage, exportProjectArchiveV2, importProjectArchiveV2 } from '@sceneweave/storage'
import { buildScene3DBundle } from './scene3d-exporter.js'

afterEach(() => vi.unstubAllGlobals())

it('round-trips the authored street through project bytes and IndexedDB, then exports only filtered instances and facades', async () => {
  const base = generateProceduralWorld({ archetype: 'street', size: 'small', seed: 716 })
  const store = new WorldStore(base, { expandFloorBounds: true })
  const hidden = buildCatalogHouse(199999999, { floorId: base.floors[0].id, originMm: { x: -9000, y: 10000 }, visibility: 'gm' })
  hidden.facade = { seed: 3973572100, weathering: .91 }
  const [hiddenId] = store.addBuildingsBatch([hidden])
  expect(hiddenId).toBeDefined()
  const tree = base.props.find(p => p.modelSeed !== undefined)!
  const privateTree = store.addProp({ ...tree, id: 'gm-tree', visibility: 'gm', modelSeed: 3973572101 })
  expect(privateTree).toBe('gm-tree')
  const house = base.buildings[0]
  expect(store.updateBuildingFacade(house.id, { weathering: 1 })).toBe(true)
  const opening = base.walls.flatMap(w => w.openings).find(o => o.kind === 'door')!
  expect(store.updateOpening(opening.wallId, opening.id, { state: 'open' })).toBe(true)
  const doc = store.getSnapshot()
  const unpacked = importProjectArchiveV2(exportProjectArchiveV2(doc))
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  await createProjectStorage().saveProject(unpacked)
  const loaded = (await createProjectStorage().loadProject(doc.id))!
  expect(loaded).toEqual(doc)
  expect(loaded.walls.find(w => w.id === opening.wallId)?.openings.find(o => o.id === opening.id)?.state).toBe('open')
  const player = buildScene3DBundle(filterWorldForAudience(loaded, 'player'))
  expect(player.rooms.map(room => room.id)).toEqual(base.rooms.map(room => room.id))
  expect(player.terrainAreas.filter(area => area.townSurface).map(area => area.id)).toEqual(
    base.terrainAreas.filter(area => area.kind === 'ground').map(area => area.id))
  expect(player.paths.filter(path => path.townSurface).map(path => path.id)).toEqual(
    base.paths.filter(path => path.kind === 'road').map(path => path.id))
  for (const [index, room] of base.rooms.entries()) {
    const { roof, ...frontage } = room.frontage!
    expect(player.rooms[index].frontage).toMatchObject({ ...frontage, roof: {
      style: roof.style, overhang: roof.overhangMm / 1000, ridgeAxis: roof.ridgeAxis === 'y' ? 'z' : roof.ridgeAxis,
    } })
  }
  expect(player.buildings.map(b => b.id)).toEqual(base.buildings.map(b => b.id))
  expect(player.buildings[0].facade).toEqual({ ...house.facade, weathering: 1 })
  expect(player.props.find(item => item.id === tree.id)).toMatchObject({ modelSeed: tree.modelSeed, scale: tree.scale })
  expect(JSON.stringify(player)).not.toMatch(/397357210[01]|gm-tree/)
  const gm = buildScene3DBundle(filterWorldForAudience(loaded, 'gm'))
  expect(gm.rooms.find(room => room.buildingId === hiddenId)?.frontage).toMatchObject(hidden.frontage!)
  expect(gm.buildings.find(b => b.id === hiddenId)?.facade).toEqual(hidden.facade)
  expect(gm.props.find(item => item.id === privateTree)?.modelSeed).toEqual(3973572101)
})

it('rejects invalid model seeds, facade state and incomplete strict batches without consuming undo', () => {
  const doc = generateProceduralWorld({ archetype: 'street', size: 'small', seed: 44 })
  const store = new WorldStore(doc)
  const first = doc.buildings[0]
  const tree = doc.props.find(p => p.modelSeed !== undefined)!
  const before = store.getSnapshot()
  for (const seed of [-1, 0x100000000, .5, Infinity]) {
    expect(store.updateBuildingFacade(first.id, { seed })).toBe(false)
    expect(() => parseWorldBlueprint({ ...doc, props: [{ ...tree, modelSeed: seed }] })).toThrow()
    expect(store.addPropsBatch([{ ...tree, id: 'valid' }, { ...tree, id: 'invalid', modelSeed: seed }], { requireAll: true })).toEqual([])
  }
  for (const weathering of [-.01, 1.01, NaN]) expect(store.updateBuildingFacade(first.id, { weathering })).toBe(false)
  expect(store.getSnapshot()).toBe(before)
  expect(store.canUndo()).toBe(false)
  expect(store.addPropsBatch([{ ...tree, id: 'valid' }, { ...tree, id: 'invalid', modelSeed: -1 }])).toEqual(['valid'])
})
