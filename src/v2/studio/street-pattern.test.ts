import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, filterWorldForAudience, parseWorldBlueprint, streetPatternSchema, WorldStore,
  type DistrictEdit, type PropV2, type WorldDocumentV2,
} from '@sceneweave/core'
import { planDistrict } from '@sceneweave/generators'
import {
  createDistrictLibrary, createProjectStorage, exportMapArchive, exportProjectArchiveV2,
  importMapArchive, importProjectArchiveV2, prepareMapArchive,
} from '@sceneweave/storage'
import { captureStreet, configureStreet, streetRecord, type StreetSettings } from './street-capture.js'

const box = (x: number, y: number, w: number, h: number) =>
  [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
const bounds = { x: 0, y: 0, width: 30000, height: 26000 }
const blank = (widthMm = 30000, heightMm = 26000) => createBlankWorld({ theme: 'outdoor', widthMm, heightMm })
const defaults: StreetSettings = { name: '琥珀街', lampSpacingMm: 12000, houses: {}, scenery: {} }
const storeFor = (doc: WorldDocumentV2) => new WorldStore(doc, { districtPlanner: planDistrict, expandFloorBounds: true })
const object = (x: number, y: number): Omit<PropV2, 'id'> => ({
  name: '木凳', category: 'stool', floorId: 'ground', layer: 'object', positionMm: { x, y },
  elevationMm: 0, rotationDeg: 13, visibility: 'public', sizeMm: { width: 500, depth: 450, height: 500 },
})

function street() {
  const store = storeFor(blank())
  const roadId = store.addPath({ kind: 'road', material: 'path-cobble', floorId: 'ground', visibility: 'public',
    centerlineMm: [{ x: 0, y: 13000 }, { x: 30000, y: 13000 }], widthMm: 2400, elevationMm: 0 })!
  for (const [x, y, w, name] of [[2, 5, 5, '木匠小屋'], [11, 5, 6, '琥珀酒馆'], [21, 5, 6, '白石教堂'], [6, 16, 6, '花匠小屋']] as const) {
    store.addRoom({ floorId: 'ground', name, purpose: 'home', polygonMm: box(x * 1000, y * 1000, w * 1000, 5000) })
    const walls = store.getSnapshot().walls.slice(-4)
    store.addOpening(walls[y < 13 ? 2 : 0].id, { kind: 'door', centerOffsetMm: 2300, state: 'open' })
    store.addOpening(walls[1].id, { kind: 'window', centerOffsetMm: 2000 })
  }
  store.addProp({ ...object(3500, 6800), roomId: store.getSnapshot().rooms[0].id })
  store.addProp({ ...object(25000, 19000), name: '集市', category: 'market-stall' })
  store.addProp({ ...object(18000, 19000), name: '榆树', category: 'broadleaf-tree', layer: 'canopy', volumeKind: 'tree',
    sizeMm: { width: 3500, depth: 3200, height: 5600 } })
  const doc = store.getSnapshot()
  const raw = captureStreet(doc, roadId, bounds, 'amber')
  const { source, pattern } = configureStreet(raw, defaults)
  const edit: DistrictEdit = { areaId: doc.terrainAreas[0].id, kind: 'village', side: 'both', density: 0, seed: 19, pattern }
  return { store, doc, raw, source, pattern, edit, adopt: { ...edit, roadId, sourceStreet: source } }
}

function grow(store: WorldStore, width: number) {
  expect(store.updateTerrainArea(store.getSnapshot().terrainAreas[0].id, { polygonMm: box(0, 0, width, 26000) })).toBe(true)
  return store.getSnapshot()
}

const entries = (doc: WorldDocumentV2) => doc.districts![0].members
const lamps = (doc: WorldDocumentV2) => doc.props.filter(p => p.volumeKind === 'lamp')
const trees = (doc: WorldDocumentV2) => doc.props.filter(p => p.volumeKind === 'tree')
const openings = (doc: WorldDocumentV2, id: string) => doc.walls.filter(w => w.roomIds.includes(id)).flatMap(w => w.openings)

describe('custom district streets', () => {
  it('adopts four hand-built homes, extends them tenfold and preserves edits, door IDs, exclusions and undo history', () => {
    const { store, doc, adopt, source, pattern } = street()
    expect(pattern.houses.map(h => h.rule)).toEqual(['repeat', 'unique', 'unique', 'repeat'])
    expect(pattern.scenery.map(s => s.rule)).toEqual(['scatter'])
    expect(source.propIds).toEqual([trees(doc)[0].id])
    const preview = store.previewDistrict(adopt)
    expect(store.getSnapshot()).toBe(doc)
    expect(store.updateDistrict(adopt)).toBe(true)
    const first = store.getSnapshot()
    expect(first.rooms).toEqual(doc.rooms)
    expect(first.walls).toEqual(doc.walls)
    expect(first).toEqual(preview)
    const grown = grow(store, 300000)
    expect(grown.rooms).toHaveLength(40)
    expect(trees(grown)).toHaveLength(10)
    expect(entries(grown).filter(m => m.kind === 'yard')).toHaveLength(38)
    expect(lamps(grown).map(p => p.positionMm.x)).toEqual(Array.from({ length: 25 }, (_, i) => 6000 + i * 12000))
    expect(new Set(grown.buildings.map(b => b.roof.material)).size).toBeGreaterThan(1)
    expect(store.updateDistrict({ ...grown.districts![0] })).toBe(false)
    store.undo()
    expect(store.getSnapshot()).toEqual(first)
    store.redo()
    expect(store.getSnapshot()).toEqual(grown)
    const [furnished, renamed, removed] = grown.rooms.slice(4, 7)
    const stool = grown.props.find(p => p.roomId === furnished.id)!
    expect(stool.positionMm).toEqual({ x: 33500, y: 6800 })
    expect(openings(grown, furnished.id)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'door', state: 'open', centerOffsetMm: 2300 }),
      expect.objectContaining({ kind: 'window', centerOffsetMm: 2000 }),
    ]))
    expect(store.updateProp(stool.id, { rotationDeg: 73 })).toBe(true)
    expect(store.updateRoom(renamed.id, { name: '手工染坊' })).toBe(true)
    const removedSlot = entries(grown).find(m => m.entityId === removed.id)!.slot
    expect(store.deleteRoom(removed.id)).toBe(true)
    expect(store.deleteProp(trees(grown)[4].id)).toBe(true)
    const larger = grow(store, 330000)
    expect(larger.rooms).toHaveLength(43)
    expect(larger.terrainAreas).toHaveLength(42)
    expect(trees(larger)).toHaveLength(10)
    const back = grow(store, 30000)
    const reopened = storeFor(importProjectArchiveV2(exportProjectArchiveV2(back)))
    for (const d of [larger, back, grow(reopened, 330000)]) {
      for (const name of ['琥珀酒馆', '白石教堂', '手工染坊']) expect(d.rooms.filter(r => r.name === name)).toHaveLength(1)
      expect(d.props.filter(p => p.category === 'market-stall')).toEqual([doc.props[1]])
      expect(d.props.find(p => p.id === stool.id)?.rotationDeg).toBe(73)
      expect(openings(d, furnished.id)).toEqual(openings(grown, furnished.id))
      expect(d.rooms.some(r => r.id === removed.id)).toBe(false)
      expect(entries(d).find(m => m.slot === removedSlot)?.entityId).toBeUndefined()
      expect(entries(d).find(m => m.slot === removedSlot.replace(':house:', ':yard:'))?.entityId).toBeUndefined()
      expect(d.props.some(p => p.roomId === removed.id)).toBe(false)
      expect(d.props.filter(p => p.roomId).every(p => d.rooms.some(r => r.id === p.roomId))).toBe(true)
    }
  })

  it('rotates the original furniture, places the street on a second map and moves the whole district as one edit', () => {
    const { edit, pattern } = street()
    const store = storeFor(blank(26000, 90000))
    expect(store.updateDistrict(edit)).toBe(true)
    const north = store.getSnapshot()
    expect(north.rooms).toHaveLength(12)
    expect(north.paths[0]).toMatchObject({ widthMm: pattern.roadWidthMm, material: pattern.roadMaterial })
    expect(north.props.find(p => p.roomId === north.rooms[0].id)).toMatchObject({
      positionMm: { x: 19200, y: 3500 }, rotationDeg: 103,
    })
    expect(north.props.some(p => p.category === 'market-stall')).toBe(false)
    expect(store.moveTerrainArea(edit.areaId, { x: 1500, y: -1000 })).toBe(true)
    const moved = store.getSnapshot()
    for (const [i, area] of north.terrainAreas.entries()) {
      expect(moved.terrainAreas[i].polygonMm).toEqual(area.polygonMm.map(p => ({ x: p.x + 1500, y: p.y - 1000 })))
    }
    expect(entries(moved)).toEqual(entries(north))
    expect(moved.districts![0].pattern).toEqual(pattern)
    store.undo()
    expect(store.getSnapshot()).toEqual(north)
  })

  it('clips a street to its selection and excludes GM content, secret openings, private assets and locked layers', () => {
    const { store, adopt, doc } = street()
    const locked = store.addLayer('锁定')!
    store.addProp({ ...object(24000, 20000), name: '锁定装饰', layerId: locked })
    store.updateLayer(locked, { locked: true })
    store.addProp({ ...object(4000, 6800), name: '密函', roomId: doc.rooms[0].id, visibility: 'gm' })
    store.addProp({ ...object(25500, 20000), name: '隐藏装饰', visibility: 'gm' })
    store.addOpening(doc.walls[0].id, { kind: 'door', centerOffsetMm: 1400, secret: true })
    store.updateRoom(doc.rooms[3].id, { visibility: 'gm' })
    const hidden = store.getSnapshot()
    const { pattern, source } = captureStreet(hidden, adopt.roadId!, { ...bounds, x: 1000, width: 18500 }, 'public')
    expect(source.anchorMm).toEqual({ x: 1000, y: 13000 })
    expect(pattern.lengthMm).toBe(18500)
    expect(pattern.houses).toHaveLength(2)
    expect(pattern.houses[0].openings).toHaveLength(2)
    expect(pattern.houses[0].furniture.map(p => p.name)).toEqual(['木凳'])
    const full = captureStreet(hidden, adopt.roadId!, bounds, 'public')
    expect(JSON.stringify(full.pattern)).not.toMatch(/锁定装饰|密函|隐藏装饰|花匠小屋|secret|roomId|floorId/)
    const { source: filtered, pattern: clean } = configureStreet(full, { ...defaults,
      houses: { [doc.rooms[0].id]: { rule: 'skip' }, [doc.rooms[1].id]: { rule: 'repeat', vary: true, yardDepthMm: 2000 } },
    })
    expect(filtered.roomIds).toEqual([doc.rooms[1].id, doc.rooms[2].id])
    expect(clean.houses[0]).toMatchObject({ name: '琥珀酒馆', rule: 'repeat', vary: true, yardDepthMm: 2000 })
    expect(store.updateDistrict({ ...adopt, pattern: clean, sourceStreet: filtered })).toBe(true)
    expect(filterWorldForAudience(store.getSnapshot(), 'player')).not.toHaveProperty('districts')
    expect(() => captureStreet(hidden, adopt.roadId!, { ...bounds, width: 2000 }, 'empty')).toThrow(/框选/)
    expect(() => captureStreet({ ...hidden, paths: [{ ...hidden.paths[0], centerlineMm: [
      { x: 0, y: 13000 }, { x: 8000, y: 13500 }, { x: 30000, y: 13000 },
    ] }] }, adopt.roadId!, bounds, 'bend')).toThrow(/直路/)
  })

  it('keeps the rule book and real assets through a collision, library removal and offline floor export', async () => {
    const { doc, edit, pattern } = street()
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACnRFWHRUaXRsZQBGZXJuzTwFfAAAAA1JREFUeJxjSA7Q+A8AA9AB23CwUsUAAAAASUVORK5CYII='
    const alt = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNglfv/HwADcAIiMKPLDAAAAABJRU5ErkJggg=='
    const source = { ...doc, assets: { stone: { id: 'stone', mimeType: 'image/png' as const, dataUrl: png } } }
    pattern.houses[3].floorTextureAssetId = 'stone'
    const library = createDistrictLibrary()
    const record = await library.save(streetRecord(pattern, source))
    expect((await library.list())[0]).toEqual(record)
    await expect(library.save(record)).rejects.toThrow()
    await expect(library.save({ pattern: { ...pattern, id: 'missing' }, assets: {} })).rejects.toThrow()
    await expect(library.save({ pattern: { ...pattern, id: 'bad' }, assets: {
      stone: { ...source.assets.stone, dataUrl: 'data:image/png;base64,AQID' },
    } })).rejects.toThrow()
    const target = blank(60000)
    target.assets.stone = { ...source.assets.stone, dataUrl: alt }
    const town = planDistrict(target, { ...edit, pattern: record.pattern, patternAssets: record.assets, side: 'left' })
    expect(town.assets.stone.dataUrl).toBe(alt)
    const remapped = town.districts![0].pattern!.houses[3].floorTextureAssetId!
    expect(remapped).not.toBe('stone')
    expect(town.rooms.every(r => !r.floorTextureAssetId)).toBe(true)
    await library.remove(pattern.id)
    expect(await library.list()).toHaveLength(0)
    const storage = createProjectStorage()
    await storage.saveProject(town)
    const archive = await prepareMapArchive(storage, { kind: 'floor', floorId: 'ground', mapId: town.id })
    const imported = importMapArchive(exportMapArchive(archive)).maps[0].doc
    expect(imported.assets[remapped].dataUrl).toBe(png)
    expect(imported.assets.stone).toBeUndefined()
    const store = storeFor(imported)
    expect(store.updateDistrict({ ...imported.districts![0], side: 'both' })).toBe(true)
    expect(store.getSnapshot().rooms.filter(r => r.floorTextureAssetId === remapped)).toHaveLength(2)
  })

  it('grows when the road alone is extended, leaves a water crossing open and lets a garden sit under a bench', () => {
    const { edit } = street()
    const map = blank(90000)
    const store = storeFor(map)
    const roadId = store.addPath({ floorId: 'ground', visibility: 'public', material: 'path-cobble', kind: 'road',
      centerlineMm: [{ x: 0, y: 13000 }, { x: 30000, y: 13000 }], elevationMm: 0, widthMm: 2400 })!
    const bench = store.addProp(object(4500, 3000))
    expect(store.addTerrainArea({ kind: 'water', visibility: 'public', floorId: 'ground', elevationMm: 0,
      priority: 2, material: 'water-stream', polygonMm: box(43800, 1000, 1800, 10000) })).toBeTruthy()
    expect(store.updateDistrict({ ...edit, roadId })).toBe(true)
    const first = store.getSnapshot()
    expect(first.terrainAreas).toHaveLength(4)
    const yard = first.terrainAreas[2]
    expect(store.updateTerrainArea(yard.id, { material: 'ground-rock' })).toBe(true)
    expect(store.updatePath(roadId, { centerlineMm: [{ x: 0, y: 13000 }, { x: 90000, y: 13000 }] })).toBe(true)
    const long = store.getSnapshot()
    expect(long.rooms).toHaveLength(11)
    expect(long.rooms.slice(0, 4)).toEqual(first.rooms)
    expect(long.walls.slice(0, first.walls.length)).toEqual(first.walls)
    expect(long.props.find(p => p.id === bench)).toEqual(first.props.find(p => p.id === bench))
    expect(long.terrainAreas.find(a => a.id === yard.id)?.material).toBe('ground-rock')
    expect(entries(long).find(m => m.entityId === yard.id)?.pinned).toBe(true)
    expect(entries(long).some(m => m.slot === 'street:amber:house:1:1')).toBe(false)
  })

  it('keeps an opted-out home on the original map when sampling a previously generated district', () => {
    const { edit } = street()
    const store = storeFor(blank())
    expect(store.updateDistrict(edit)).toBe(true)
    const town = store.getSnapshot()
    const retained = town.rooms[1]
    const raw = captureStreet(town, town.paths[0].id, bounds, 'second')
    const { pattern, source } = configureStreet(raw, { ...defaults, houses: { [retained.id]: { rule: 'skip' } } })
    expect(source.keepIds).toContain(retained.id)
    expect(store.updateDistrict({ ...edit, roadId: source.roadId, pattern, sourceStreet: source })).toBe(true)
    const extended = grow(store, 60000)
    expect(extended.rooms).toContainEqual(retained)
    expect(extended.rooms.filter(r => r.name === retained.name)).toHaveLength(1)
    expect(planDistrict(blank(60000), { ...edit, pattern }).rooms.some(r => r.name === retained.name)).toBe(false)
  })

  it('validates slot ownership, rejects invalid rules and limits large previews without committing', () => {
    const { edit, pattern, doc, store, adopt } = street()
    expect(streetPatternSchema.safeParse({ ...pattern, lampSpacingMm: 10 }).success).toBe(false)
    expect(streetPatternSchema.safeParse({ ...pattern, houses: [] }).success).toBe(false)
    expect(streetPatternSchema.safeParse({ ...pattern, houses: [{ ...pattern.houses[0], roomId: 'copied' }] }).success).toBe(false)
    expect(store.updateDistrict({ ...adopt, sourceStreet: { ...adopt.sourceStreet, propIds: [] } })).toBe(false)
    expect(store.getSnapshot()).toBe(doc)
    const invalid = planDistrict(blank(60000), edit)
    entries(invalid)[0].slot = 'street:amber:house:80:1'
    expect(() => parseWorldBlueprint(invalid)).toThrow()
    expect(() => planDistrict(blank(5000000), edit)).toThrow(/分区应用/)
  })

  it('varies canopies and facades over 200 seeds without varying the number of landmarks or the lamp rhythm', () => {
    const { edit } = street()
    const map = blank(60000)
    const positions = new Set<string>(), roofs = new Set<string>(), facades = new Set<number>()
    for (let seed = 0; seed < 200; seed++) {
      const plan = () => planDistrict(map, { ...edit, seed })
      const town = plan()
      expect(JSON.stringify(town)).toBe(JSON.stringify(plan()))
      expect(town.rooms).toHaveLength(8)
      expect(town.rooms.filter(r => r.name === '白石教堂')).toHaveLength(1)
      expect(lamps(town).map(p => p.positionMm.x)).toEqual([6000, 18000, 30000, 42000, 54000])
      expect(trees(town)).toHaveLength(2)
      positions.add(JSON.stringify(trees(town)[0].positionMm))
      roofs.add(town.buildings[0].roof.material)
      facades.add(town.buildings[0].facade!.seed)
    }
    expect(positions.size).toBeGreaterThan(190)
    expect(roofs.size).toBe(3)
    expect(facades.size).toBeGreaterThan(190)
  }, 20000)
})
