import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, detachAssemblyMap, filterWorldForAudience, getAssemblyFloors, getAssemblyFocus, parseWorldBlueprint, planAssemblyUpdate,
  WorldStore, type AssemblyImportV2, type EmbeddedAssetV2, type Id, type WorldDocumentV2,
} from './index.js'

const floorId = 'ground'
const rect = (x: number, y: number, w: number, h: number) => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
]
const createMap = (id: Id) => ({ ...createBlankWorld({ theme: 'indoor', widthMm: 50_000, heightMm: 40_000 }), id, name: id })
const pane = (id: Id, dataUrl = 'data:image/png;base64,AQID'): EmbeddedAssetV2 => ({ id, mimeType: 'image/png', dataUrl })
const model = (id: Id): EmbeddedAssetV2 => ({ id, mimeType: 'model/gltf-binary', dataUrl: 'data:model/gltf-binary;base64,BAUG' })
const placement: AssemblyImportV2 = { sourceFloorId: floorId, floorId, anchorMm: { x: 20_000, y: 16_000 }, quarterTurns: 1, sourceUpdatedAt: 40 }

function inn() {
  const doc = createMap('河畔旅店')
  doc.floors[0].underlay = { assetId: 'original-plan', boundsMm: doc.floors[0].boundsMm, opacity: 0.5 }
  doc.assets['original-plan'] = pane('original-plan', 'data:image/png;base64,BwID')
  doc.assets.tiles = pane('tiles')
  doc.extensions = { 'worldkit-gameplay': { script: 'source-script' } }
  const store = new WorldStore(doc)
  const furniture = store.addLayer('布景')!
  const hall = store.addRoom({ floorId, name: '大厅', elevationMm: 160, polygonMm: rect(2000, 2000, 4000, 3000), floorTextureAssetId: 'tiles' })!
  const secret = store.addRoom({ floorId, name: '秘密地窖', polygonMm: rect(6000, 2000, 2500, 3000), visibility: 'gm' })!
  const shared = store.getSnapshot().walls.find(wall => wall.roomIds.length === 2)!
  store.addOpening(shared.id, { kind: 'door', centerOffsetMm: 1100, widthMm: 800, secret: true })
  const exterior = store.getSnapshot().walls.find(wall => wall.roomIds[0] === hall.roomId && wall.roomIds.length === 1)!
  store.addOpening(exterior.id, { kind: 'window', centerOffsetMm: 1400, widthMm: 600 })
  store.updateBuildingRoof(hall.buildingId, { ridgeAxis: 'x', hasChimney: true, chimneyPositionMm: { x: 4200, y: 2700 } })
  const upperFloor = store.addFloor({ name: '二楼', elevationMm: 3500 })!
  store.addRoom({ floorId: upperFloor, name: '客房', polygonMm: rect(3000, 2000, 3000, 3000) })
  store.addPath({ kind: 'stairs', floorId, centerlineMm: [{ x: 2300, y: 2600 }, { x: 4500, y: 2600 }],
    widthMm: 900, material: 'wood-floor', elevationMm: 160, fromElevationMm: 160, toElevationMm: 3500, visibility: 'public' })
  store.addTerrainArea({ floorId, kind: 'ground', polygonMm: rect(1600, 5000, 3500, 800), elevationMm: 0, priority: 1, material: 'stone-floor', visibility: 'public' })
  store.addLight({ floorId, roomId: hall.roomId, positionMm: { x: 4000, y: 3900 }, layerId: furniture, visibility: 'public',
    color: '#ffeedd', radiusMm: 2000, intensity: 1, elevationMm: 2100 })
  store.addNote({ floorId, visibility: 'gm', positionMm: { x: 260_000, y: 4000 }, kind: 'note', text: '主持人私注' })
  store.addPrivacyMask({ floorId, polygonMm: rect(6000, 2000, 2500, 3000) })
  const sizeMm = { width: 600, depth: 700, height: 1500 }
  store.placeMapToken({ floorId, name: '棋子', positionMm: { x: 3700, y: 3500 }, rotationDeg: 35, layerId: furniture,
    appearance: { poseId: 'standing', poses: [{ id: 'standing', name: '站立', sizeMm, modelAssetId: 'figure', textureAssetId: 'tiles' }] },
    footprint: { mode: 'cells', columns: 1, rows: 2 }, assets: [model('figure'), pane('tiles')] })
  return { doc: store.getSnapshot(), upperFloor, secretId: secret.roomId }
}

function street() {
  const doc = createMap('商业街道')
  doc.floors[0].elevationMm = 4000
  doc.grid = { kind: 'square', unit: 'ft', sizeMm: 1524, originMm: { x: 800, y: 300 } }
  doc.assets.tiles = pane('tiles', 'data:image/png;base64,CAkK')
  doc.assets['asset-92'] = pane('asset-92')
  return doc
}

describe('map assemblies', () => {
  it('rotates and aligns a two-floor building, preserving topology, token scale, privacy and reusable media', () => {
    const source = inn().doc
    const store = new WorldStore(street())
    const initial = store.getSnapshot()
    const group = store.placeAssembly(source, placement)
    const placed = store.getSnapshot()
    expect(placed.assemblies).toEqual([group])
    expect(group.source).toMatchObject({ mapId: source.id, floorId, updatedAt: 40, anchorMm: { x: 5250, y: 3500 } })
    const upper = getAssemblyFloors(placed, group.id)[1]
    expect(upper).toMatchObject({ elevationMm: 7500, index: 1 })
    expect(placed.rooms.find(room => room.name === '大厅')).toMatchObject({ floorId, elevationMm: 4160, floorTextureAssetId: 'asset-92' })
    expect(placed.rooms.find(room => room.name === '大厅')!.polygonMm[0]).toEqual({ x: 21_500, y: 12_750 })
    const shared = placed.walls.find(wall => wall.roomIds.length === 2)!
    expect(shared).toMatchObject({ floorId, openings: [{ wallId: shared.id, centerOffsetMm: 1100, widthMm: 800, secret: true }] })
    expect(placed.walls.flatMap(wall => wall.openings).find(opening => opening.kind === 'window')).toMatchObject({ centerOffsetMm: 1400 })
    expect(placed.buildings.find(building => building.floorId === floorId)?.roof).toMatchObject({ ridgeAxis: 'y', chimneyPositionMm: { x: 20_800, y: 14_950 } })
    expect(placed.paths[0]).toMatchObject({ fromElevationMm: 4160, toElevationMm: 7500 })
    expect(placed.terrainAreas).toHaveLength(2)
    expect(placed.props[0]).toMatchObject({ rotationDeg: 125, token: { footprint: { mode: 'physical', widthMm: 1000, depthMm: 2000 } } })
    expect(placed.props[0].textureAssetId).toBe('asset-92')
    expect(placed.lights[0].roomId).toBe(placed.rooms.find(room => room.name === '大厅')?.id)
    expect(Object.keys(placed.assets)).toHaveLength(3)
    expect(placed.floors[0].underlay).toBeUndefined()
    expect(placed.extensions).toBeUndefined()
    expect(placed.floors[0].boundsMm).toEqual(initial.floors[0].boundsMm)
    const player = filterWorldForAudience(placed, 'player', floorId)
    expect(player.privacyMasks).toHaveLength(1)
    expect(player.walls.find(wall => wall.id === shared.id)?.openings).toEqual([])
    expect(JSON.stringify(player)).not.toMatch(/秘密地窖|主持人私注|河畔旅店|source-script|standing|original-plan/)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(initial)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(placed)
  })

  it('keeps new interior edits with the group through move, duplicate, remove and reopen', () => {
    const source = inn().doc
    const store = new WorldStore(street())
    const group = store.placeAssembly(source, placement)
    const focus = getAssemblyFocus(store.getSnapshot(), group.id)
    const positionMm = { x: group.anchorMm.x, y: group.anchorMm.y }
    const note = store.addNote({ floorId, layerId: focus.layerId, positionMm, visibility: 'public', kind: 'label', text: '新店招' })!
    const wall = store.addWall({ floorId, layerId: focus.layerId, startMm: { x: 25_000, y: 17_000 }, endMm: { x: 25_000, y: 19_000 } })!
    const extraRoom = store.addRoom({ floorId, layerId: focus.layerId, polygonMm: rect(22_000, 19_000, 2200, 2200), name: '新增房间' })!
    expect(extraRoom).toBeTruthy()
    expect(store.deleteLayer(focus.layerId)).toBe(false)
    const edited = store.getSnapshot()
    const moved = store.moveAssembly(group.id, { floorId, anchorMm: { x: 31_000, y: 9400 }, quarterTurns: 2 })
    const updated = store.getSnapshot()
    expect(updated.notes.find(item => item.id === note)?.positionMm).toEqual(moved.anchorMm)
    expect(updated.walls.find(item => item.id === wall)?.startMm).toEqual({ x: 30_000, y: 14_400 })
    expect(updated.rooms.find(item => item.id === extraRoom.roomId)?.name).toBe('新增房间')
    expect(updated.props[0].rotationDeg).toBe(215)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(edited)
    expect(store.redo()).toBe(true)

    const reopened = new WorldStore(parseWorldBlueprint(JSON.stringify(store.getSnapshot())))
    const copy = reopened.duplicateAssembly(group.id, { floorId, anchorMm: { x: 11_000, y: 10_000 }, quarterTurns: 0 })
    expect(copy.id).not.toBe(group.id)
    expect(reopened.getSnapshot().notes.find(item => item.layerId === copy.editLayerId && item.text === '新店招')?.positionMm).toEqual(copy.anchorMm)
    expect(reopened.getSnapshot().props.map(item => item.textureAssetId)).toEqual(['asset-92', 'asset-92'])
    const both = reopened.getSnapshot()
    expect(reopened.removeAssembly(group.id)).toBe(true)
    expect(reopened.getSnapshot().notes.map(item => item.id)).not.toContain(note)
    expect(reopened.getSnapshot().assemblies).toEqual([copy])
    expect(reopened.undo()).toBe(true)
    expect(reopened.getSnapshot()).toBe(both)
    expect(source.notes.map(item => item.text)).toEqual(['主持人私注'])
  })

  it('detaches local edits and composes a nested street that remains independently editable in a larger city', () => {
    const source = inn().doc
    const store = new WorldStore(street())
    const group = store.placeAssembly(source, placement)
    const detached = detachAssemblyMap(store.getSnapshot(), group.id, '独立旅店', '修订旅店')
    expect(detached).toMatchObject({ id: '独立旅店', name: '修订旅店', assemblies: [], rooms: expect.any(Array) })
    expect(detached.terrainAreas).toHaveLength(1)
    expect(detached.floors).toHaveLength(2)
    expect(detached.floors[0].boundsMm.width).toBeLessThan(10_000)
    expect(detached.notes).toHaveLength(1)
    expect(detached.assets.tiles).toBeUndefined()
    expect(new WorldStore(detached).updateRoom(detached.rooms[0].id, { name: '独立大厅' })).toBe(true)

    const city = new WorldStore(createMap('王城'))
    const streetGroup = city.placeAssembly(store.getSnapshot(), { ...placement, anchorMm: { x: 41_000, y: 28_000 }, quarterTurns: 0 })
    const nested = city.getSnapshot().assemblies!.find(item => item.parentId === streetGroup.id)!
    expect(nested.name).toBe(group.name)
    const start = nested.anchorMm
    city.moveAssembly(streetGroup.id, { floorId, anchorMm: { x: 42_000, y: 28_000 }, quarterTurns: 0 })
    expect(city.getSnapshot().assemblies![1].anchorMm).toEqual({ x: start.x + 1000, y: start.y })
    const larger = detachAssemblyMap(city.getSnapshot(), streetGroup.id, '独立街道')
    expect(larger.assemblies).toEqual([expect.objectContaining({ id: nested.id, parentId: undefined })])
    expect(() => new WorldStore(larger)).not.toThrow()
  })

  it('rejects overlap, unsafe terrain, mixed group room links and missing blobs before committing', () => {
    const source = inn().doc
    const store = new WorldStore(street())
    const initial = store.getSnapshot()
    const hilly: WorldDocumentV2 = { ...source, floors: [{ ...source.floors[0], heightfield: {
      originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols: 2, rows: 2, rleMm: [4, 120],
    } }, source.floors[1]] }
    expect(() => store.placeAssembly(hilly, placement)).toThrow(/起伏地表/)
    expect(() => store.placeAssembly({ ...source, assets: {} }, placement)).toThrow(/内嵌文件/)
    expect(store.getSnapshot()).toBe(initial)
    expect(store.undo()).toBe(false)
    const group = store.placeAssembly(source, placement)
    const placed = store.getSnapshot()
    expect(() => store.placeAssembly(source, placement)).toThrow(/重叠/)
    expect(store.getSnapshot()).toBe(placed)
    const ownedHall = placed.rooms.find(room => room.name === '大厅')!
    const light = store.addLight({ floorId, roomId: ownedHall.id, positionMm: { x: 20_900, y: 13_900 }, visibility: 'gm', color: '#fdb',
      intensity: 1, radiusMm: 1500, elevationMm: 6000 })!
    expect(light).toBeTruthy()
    const linked = store.getSnapshot()
    expect(() => store.moveAssembly(group.id, { ...placement, anchorMm: { x: 30_000, y: 20_000 } })).toThrow(/组外房间/)
    expect(store.getSnapshot()).toBe(linked)
  })

  it('moves and duplicates room occupants across groups with atomic lock checks', () => {
    const store = new WorldStore(street())
    const source = inn().doc
    const a = store.placeAssembly(source, { ...placement, quarterTurns: 0 })
    const b = store.duplicateAssembly(a.id, { ...placement, quarterTurns: 0, anchorMm: { x: 32_000, y: 16_000 } })
    const before = store.getSnapshot()
    const prop = before.props[0]
    const light = before.lights[0]
    const refs = [{ kind: 'prop', id: prop.id }, { kind: 'light', id: light.id }] as const
    expect(store.updateLayer(b.editLayerId, { locked: true })).toBe(true)
    const locked = store.getSnapshot()
    expect(store.batchMoveEntities(floorId, refs, { x: 12_000, y: 0 })).toBe(false)
    expect(store.batchDuplicateEntities(floorId, refs, { x: 12_000, y: 0 })).toBeNull()
    expect(store.getSnapshot()).toBe(locked)
    expect(store.undo()).toBe(true)
    const added = store.batchDuplicateEntities(floorId, refs, { x: 12_000, y: 0 })!
    expect(added).toHaveLength(2)
    expect(store.getSnapshot().props.find(item => item.id === added[0].id)?.layerId).toBe(b.editLayerId)
    expect(store.getSnapshot().lights.find(item => item.id === added[1].id)?.layerId).toBe(b.editLayerId)
    expect(store.batchMoveEntities(floorId, refs, { x: 12_000, y: 0 })).toBe(true)
    expect(store.getSnapshot().props.find(item => item.id === prop.id)?.layerId).toBe(b.editLayerId)
    expect(store.getSnapshot().lights.find(item => item.id === light.id)?.layerId).toBe(b.editLayerId)
  })

  it('replaces a selected local version only after acceptance and refuses to invalidate referenced doors or landing points', () => {
    const source = new WorldStore(inn().doc)
    const store = new WorldStore(street())
    const group = store.placeAssembly(source.getSnapshot(), placement)
    const untouched = store.duplicateAssembly(group.id, { ...placement, anchorMm: { x: 31_000, y: 16_000 } })
    store.addNote({ floorId, layerId: group.editLayerId, positionMm: group.anchorMm, visibility: 'public', kind: 'label', text: '本地店招' })
    store.updateLayer(group.editLayerId, { name: '我的旅店图层' })
    const before = store.getSnapshot()
    const oldDoor = before.walls.find(wall => wall.roomIds.length === 2)!.openings[0].id
    const originalRoom = source.getSnapshot().rooms.find(room => room.name === '大厅')!
    source.addRoom({ floorId, name: '门房', polygonMm: rect(1000, 2000, 1000, 3000) })
    source.updateRoom(originalRoom.id, { name: '新版大厅' })
    const version = source.getSnapshot()
    expect(() => store.updateAssemblyFromSource(group.id, version, 41, [{ floorId, openingId: oldDoor }])).toThrow(/关联入口/)
    expect(() => store.updateAssemblyFromSource(group.id, version, 41, [{ floorId, pointMm: group.anchorMm }])).toThrow(/落点/)
    const preview = planAssemblyUpdate(before, group.id, version, 41, [])
    expect(preview.assembly).toMatchObject({ id: group.id, anchorMm: group.anchorMm, floorId, quarterTurns: 1, editLayerId: group.editLayerId })
    expect(preview.doc.rooms.find(room => room.name === '新版大厅')?.polygonMm).toEqual(before.rooms.find(room => room.layerId === group.editLayerId && room.name === '大厅')?.polygonMm)
    expect(store.getSnapshot()).toBe(before)
    store.updateAssemblyFromSource(group.id, version, 41, [])
    const accepted = store.getSnapshot()
    expect(accepted.assemblies).toMatchObject([{ id: group.id, source: { updatedAt: 41 } }, untouched])
    expect(accepted.layers?.find(layer => layer.id === group.editLayerId)?.name).toBe('我的旅店图层')
    expect(accepted.notes.some(note => note.text === '本地店招')).toBe(false)
    expect(accepted.rooms.some(room => room.layerId === untouched.editLayerId && room.name === '大厅')).toBe(true)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(source.getSnapshot()).toBe(version)
  })

  it('keeps movable door references and blocks moves or deletion that would break fixed or scripted anchors', () => {
    const store = new WorldStore(street())
    const group = store.placeAssembly(inn().doc, placement)
    const placed = store.getSnapshot()
    const door = placed.walls.find(wall => wall.openings.some(opening => opening.kind === 'door'))!.openings[0].id
    const reference = { floorId, openingId: door, visibility: 'gm' } as const
    const nextAnchor = { x: 31_000, y: 13_000 }
    const move = { floorId, anchorMm: nextAnchor, quarterTurns: 3 } as const
    expect(() => store.moveAssembly(group.id, move, [{ floorId, pointMm: group.anchorMm }])).toThrow(/固定点位/)
    expect(() => store.moveAssembly(group.id, move, [{ floorId, pointMm: nextAnchor }])).toThrow(/固定点位/)
    expect(store.getSnapshot()).toBe(placed)
    expect(store.moveAssembly(group.id, move, [reference]).id).toBe(group.id)
    expect(store.getSnapshot().walls.flatMap(wall => wall.openings).some(opening => opening.id === door)).toBe(true)
    expect(() => store.removeAssembly(group.id, [reference])).toThrow(/关联入口/)
    expect(() => store.removeAssembly(group.id, [{ floorId, pointMm: nextAnchor }])).toThrow(/关联入口/)
    expect(store.setExtensionData('test-encounter', { triggers: [{ doorId: door }] })).toBe(true)
    const scripted = store.getSnapshot()
    expect(() => store.removeAssembly(group.id)).toThrow(/脚本或扩展/)
    expect(store.getSnapshot()).toBe(scripted)
  })

  it('rejects moving a private linked door outside the board when player-safe bounds cannot expand to include it', () => {
    const source = new WorldStore(createMap('秘密别院'))
    source.addRoom({ floorId, polygonMm: rect(3000, 3000, 3500, 3000), visibility: 'gm' })
    source.addOpening(source.getSnapshot().walls[0].id, { kind: 'door', centerOffsetMm: 1700, widthMm: 800, secret: true })
    const store = new WorldStore(street())
    const group = store.placeAssembly(source.getSnapshot(), placement)
    const placed = store.getSnapshot()
    const door = placed.walls[0].openings[0].id
    expect(() => store.moveAssembly(group.id, { floorId, anchorMm: { x: 150_000, y: 10_000 }, quarterTurns: 2 },
      [{ floorId, openingId: door }])).toThrow(/使关联门无法使用/)
    expect(store.getSnapshot()).toBe(placed)
  })

  it('applies a source stair update while protecting local additions, modifications, removals and assets', () => {
    const source = new WorldStore(inn().doc)
    const signSource = source.addNote({ floorId, title: '旅店招牌', text: '来源店名', kind: 'label', visibility: 'public', positionMm: { x: 3500, y: 3000 } })!
    const pendingDeletion = source.addNote({ floorId, text: '旧价目牌', kind: 'label', visibility: 'public', positionMm: { x: 4400, y: 3300 } })!
    const store = new WorldStore(street())
    const building = store.placeAssembly(source.getSnapshot(), placement)
    const local = store.getSnapshot()
    const [token] = local.props
    const sign = local.notes.find(note => note.text === '来源店名')!
    const deleted = local.notes.find(note => note.text === '旧价目牌')!
    store.updateNote(sign.id, { text: '商业街定制店名' })
    store.deleteNote(deleted.id)
    store.setMapTokenFootprint(token.id, { mode: 'physical', widthMm: 780, depthMm: 860 })
    const decoration = store.addProp({ floorId, layerId: building.editLayerId, name: '本地屏风', category: 'generic', layer: 'object', visibility: 'public',
      sizeMm: { width: 810, depth: 200, height: 1700 }, rotationDeg: 23.421255, positionMm: { x: 20_300, y: 15_500 }, elevationMm: 4160,
      textureAssetId: 'local-screen' }, pane('local-screen', 'data:image/png;base64,JTg5'))!
    const unmovedCopy = store.duplicateAssembly(building.id, { floorId, anchorMm: { x: 13_000, y: 12_000 }, quarterTurns: 3 })
    const moved = store.moveAssembly(building.id, { floorId, anchorMm: { x: 34_000, y: 22_000 }, quarterTurns: 2 })
    const reopened = new WorldStore(parseWorldBlueprint(JSON.stringify(store.getSnapshot())))
    const before = reopened.getSnapshot()
    expect(reopened.addNote({ id: deleted.id, floorId, kind: 'label', visibility: 'public', text: '新牌', positionMm: moved.anchorMm })).toBeNull()
    const staircase = source.getSnapshot().paths[0]
    source.updatePath(staircase.id, { stepCount: 14 })
    source.updateNote(signSource, { text: '来源新版店名' })
    source.updateNote(pendingDeletion, { text: '新版价目牌' })
    source.addNote({ floorId, text: '来源新增楼梯标示', kind: 'label', visibility: 'public', positionMm: { x: 4400, y: 3600 } })
    const version = source.getSnapshot()
    const planned = planAssemblyUpdate(before, building.id, version, 42, [], 'keep-local')
    expect(planned.sceneryChanges).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'prop', name: '本地屏风', local: 'added' }),
      expect.objectContaining({ kind: 'token', name: '棋子', local: 'changed' }),
      expect.objectContaining({ kind: 'note', name: '旅店招牌', local: 'changed', source: 'changed' }),
      expect.objectContaining({ kind: 'note', name: '新版价目牌', local: 'removed', source: 'changed' }),
      expect.objectContaining({ kind: 'note', name: '来源新增楼梯标示', source: 'added' }),
    ]))
    expect(planned.sceneryChanges).toHaveLength(5)
    expect(reopened.getSnapshot()).toBe(before)
    reopened.updateAssemblyFromSource(building.id, version, 42, [], 'keep-local')
    const accepted = reopened.getSnapshot()
    expect(accepted.paths.find(path => path.layerId === building.editLayerId)?.stepCount).toBe(14)
    expect(accepted.paths.find(path => path.layerId === unmovedCopy.editLayerId)?.stepCount).toBeUndefined()
    expect(accepted.notes.filter(note => note.layerId === building.editLayerId).map(note => note.text)).toEqual(expect.arrayContaining(['商业街定制店名', '来源新增楼梯标示']))
    expect(accepted.notes.some(note => ['来源新版店名', '旧价目牌', '新版价目牌'].includes(note.text))).toBe(false)
    expect(accepted.props.find(prop => prop.id === token.id)?.token?.footprint).toEqual({ mode: 'physical', widthMm: 780, depthMm: 860 })
    expect(accepted.props.find(prop => prop.id === decoration)).toMatchObject(before.props.find(prop => prop.id === decoration)!)
    expect(accepted.assets['local-screen']).toEqual(before.assets['local-screen'])
    expect(accepted.assemblies?.[0].scenery?.notes.find(binding => binding.sourceId === pendingDeletion)?.localId).toBeUndefined()
    expect(reopened.undo()).toBe(true)
    expect(reopened.getSnapshot()).toBe(before)
    expect(reopened.redo()).toBe(true)
    expect(reopened.getSnapshot()).toBe(accepted)
    expect(source.getSnapshot()).toBe(version)

    const afterReopen = new WorldStore(parseWorldBlueprint(JSON.stringify(accepted)))
    source.updatePath(staircase.id, { stepCount: 18 })
    afterReopen.updateAssemblyFromSource(building.id, source.getSnapshot(), 43, [], 'keep-local')
    expect(afterReopen.getSnapshot().notes.filter(note => note.text === '商业街定制店名')).toHaveLength(2)
    expect(afterReopen.getSnapshot().notes.some(note => note.text === '新版价目牌')).toBe(false)
    expect(afterReopen.getSnapshot().props.filter(prop => prop.id === token.id)).toHaveLength(1)
    expect(afterReopen.getSnapshot().paths.find(path => path.layerId === building.editLayerId)?.stepCount).toBe(18)

    const priorSource = source.getSnapshot()
    source.deleteNote(pendingDeletion)
    afterReopen.updateAssemblyFromSource(building.id, source.getSnapshot(), 44, [], 'keep-local')
    source.replaceDocument(priorSource)
    afterReopen.updateAssemblyFromSource(building.id, source.getSnapshot(), 45, [], 'keep-local')
    expect(afterReopen.getSnapshot().notes.some(note => note.text === '新版价目牌')).toBe(false)
  })

  it('carries the local baseline through rotations and nesting while leaving legacy copies unclassified', () => {
    const source = new WorldStore(inn().doc)
    const streetStore = new WorldStore(street())
    const group = streetStore.placeAssembly(source.getSnapshot(), placement)
    const copy = streetStore.duplicateAssembly(group.id, { floorId, anchorMm: { x: 10_000, y: 12_000 }, quarterTurns: 0 })
    streetStore.moveAssembly(group.id, { floorId, anchorMm: { x: 28_000, y: 14_000 }, quarterTurns: 3 })
    const city = new WorldStore(createMap('王城'))
    const outer = city.placeAssembly(streetStore.getSnapshot(), { ...placement, anchorMm: { x: 33_000, y: 17_000 }, quarterTurns: 2 })
    const district = city.getSnapshot()
    const child = district.assemblies!.find(item => item.name === group.name && item.parentId === outer.id)!
    const next = new WorldStore(source.getSnapshot())
    next.updatePath(next.getSnapshot().paths[0].id, { stepCount: 15 })
    expect(planAssemblyUpdate(streetStore.getSnapshot(), group.id, next.getSnapshot(), 41, [], 'keep-local').sceneryChanges).toEqual([])
    expect(planAssemblyUpdate(streetStore.getSnapshot(), copy.id, next.getSnapshot(), 41, [], 'keep-local').sceneryChanges).toEqual([])
    expect(planAssemblyUpdate(district, child.id, next.getSnapshot(), 41, [], 'keep-local').sceneryChanges).toEqual([])
    expect(() => planAssemblyUpdate(district, outer.id, streetStore.getSnapshot(), 41, [], 'keep-local')).toThrow(/含子建筑/)

    const legacyDoc = { ...streetStore.getSnapshot(), assemblies: [{ ...streetStore.getSnapshot().assemblies![0], scenery: undefined }, copy] }
    const legacy = new WorldStore(legacyDoc)
    expect(() => legacy.updateAssemblyFromSource(group.id, next.getSnapshot(), 41, [], 'keep-local')).toThrow(/尚无布景基线/)
    expect(legacy.updateAssemblyFromSource(group.id, next.getSnapshot(), 41, [], 'source').scenery?.notes).toHaveLength(1)
  })

  it('protects retained hidden and scripted items when the source geometry or visibility changes', () => {
    const source = new WorldStore(inn().doc)
    const sourceNoteId = source.addNote({ floorId, visibility: 'public', positionMm: { x: 1000, y: 1200 }, kind: 'label', text: '秘密菜单' })!
    const store = new WorldStore(street())
    const group = store.placeAssembly(source.getSnapshot(), placement)
    const initial = store.getSnapshot()
    const note = initial.notes.find(note => note.text === '秘密菜单')!
    store.addPrivacyMask({ floorId, polygonMm: rect(note.positionMm.x - 300, note.positionMm.y - 300, 600, 600), layerId: group.editLayerId, preservePublicRooms: false })
    const token = store.getSnapshot().props[0]
    store.setMapTokenFootprint(token.id, { mode: 'physical', widthMm: 780, depthMm: 860 })
    expect(store.setExtensionData('test-encounter', { sign: note.id, occupant: token.id })).toBe(true)
    source.updateNote(sourceNoteId, { title: '新版店牌' })
    source.updateProp(source.getSnapshot().props[0].id, { visibility: 'gm' })
    const incoming = source.getSnapshot()
    const before = store.getSnapshot()
    expect(filterWorldForAudience(before, 'player', floorId).notes).toEqual([])
    expect(() => store.updateAssemblyFromSource(group.id, incoming, 41, [], 'source')).toThrow(/扩展引用/)
    expect(store.getSnapshot()).toBe(before)
    const keep = planAssemblyUpdate(before, group.id, incoming, 41, [], 'keep-local')
    expect(keep.sceneryChanges.filter(change => change.private)).toHaveLength(2)
    const updated = store.updateAssemblyFromSource(group.id, incoming, 41, [], 'keep-local')
    const accepted = store.getSnapshot()
    expect(accepted.notes.find(item => item.id === note.id)?.visibility).toBe('gm')
    expect(accepted.props.find(item => item.id === token.id)?.visibility).toBe('gm')
    expect(accepted.props[0].roomId).toBe(accepted.rooms.find(room => room.name === '大厅')?.id)
    expect(accepted.assemblies?.[0].scenery).toBeDefined()
    const player = filterWorldForAudience(accepted, 'player', updated.floorId)
    expect(player.notes).toEqual([])
    expect(player.props).toEqual([])
    expect(JSON.stringify(player)).not.toMatch(/秘密菜单|fingerprint|sourceId":"河畔旅店/)
  })

  it('detects asset replacements under the same ID and honors a later choice to use the source scenery', () => {
    const source = new WorldStore(inn().doc)
    const store = new WorldStore(createMap('王城原图'))
    const group = store.placeAssembly(source.getSnapshot(), placement)
    const prop = store.getSnapshot().props[0]
    const textureId = prop.textureAssetId!
    expect(store.setMapTokenFootprint(prop.id, { mode: 'physical', widthMm: 1000, depthMm: 2000 })).toBe(true)
    expect(planAssemblyUpdate(store.getSnapshot(), group.id, source.getSnapshot(), 41, [], 'keep-local').sceneryChanges)
      .toEqual([expect.objectContaining({ kind: 'token', local: 'changed', source: undefined })])
    store.undo()
    expect(store.upsertAsset(pane(textureId, 'data:image/png;base64,CQkJ'))).toBe(true)
    const preview = planAssemblyUpdate(store.getSnapshot(), group.id, source.getSnapshot(), 41, [], 'keep-local')
    expect(preview.sceneryChanges).toEqual([expect.objectContaining({ kind: 'token', local: 'changed', source: undefined })])
    store.updateAssemblyFromSource(group.id, source.getSnapshot(), 41, [], 'keep-local')
    expect(store.getSnapshot().assets[store.getSnapshot().props[0].textureAssetId!].dataUrl).toBe('data:image/png;base64,CQkJ')
    expect(store.getSnapshot().props[0].id).toBe(prop.id)

    store.updateAssemblyFromSource(group.id, source.getSnapshot(), 42, [], 'source')
    const published = store.getSnapshot()
    expect(published.assets[published.props[0].textureAssetId!].dataUrl).toBe('data:image/png;base64,AQID')
    expect(published.props[0].id).not.toBe(prop.id)
    expect(planAssemblyUpdate(published, group.id, source.getSnapshot(), 43, [], 'keep-local').sceneryChanges).toEqual([])
  })

  it('retains the placed building theme during a default source update after the map theme changes', () => {
    const source = new WorldStore(inn().doc)
    const store = new WorldStore(street())
    const group = store.placeAssembly(source.getSnapshot(), placement)
    expect(store.switchPack('modern-urban', { syncBuildings: false, syncProps: false, syncSurfaces: false })).toBe(true)

    const frozen = store.getSnapshot()
    const targetRoom = frozen.rooms.find(room => room.layerId === group.editLayerId)!
    expect(frozen.packId).toBe('modern-urban')
    expect(targetRoom.packId).toBe('fantasy-medieval')
    source.updateRoom(source.getSnapshot().rooms[0].id, { name: 'Updated Assembly Room' })

    const planned = planAssemblyUpdate(frozen, group.id, source.getSnapshot(), 41, [])
    expect(planned.doc.rooms.find(room => room.layerId === group.editLayerId)?.packId).toBe(targetRoom.packId)
    expect(planned.doc.packId).toBe('modern-urban')
  })
})
