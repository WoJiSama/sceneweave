import { describe, expect, it, vi } from 'vitest'
import { filterWorldForAudience } from './audience.js'
import { WorldStore, type BuildingStamp } from './commands.js'
import { createBlankWorld } from './starter-scenes.js'
import { parseWorldBlueprint } from './validate.js'

function house(x: number, y = 1000): BuildingStamp {
  return {
    room: { floorId: 'ground', wallStyle: 'plaster-timber', name: '木匠铺', wallHeightMm: 3200, polygonMm: [
      { x, y }, { x: x + 5000, y }, { x: x + 5000, y: y + 4000 }, { x, y: y + 4000 },
    ] },
    roof: { style: 'hip', material: 'slate', pitchDeg: 38, ridgeAxis: 'y', overhangMm: 200 },
    openings: [
      { edgeIndex: 2, kind: 'door', centerOffsetMm: 1250, widthMm: 1100, heightMm: 2100, sillMm: 0 },
      { edgeIndex: 2, kind: 'window', centerOffsetMm: 3750, widthMm: 1200, heightMm: 1150, sillMm: 900 },
    ],
  }
}

function unit(x: number, y = 1000): BuildingStamp {
  return { ...house(x, y), frontage: { storeys: 2, roofTone: 'clay' } }
}

describe('terraced building placement', () => {
  it('bridges two rows and edits a single unit without changing shared walls or adjacent roofs', () => {
    const store = new WorldStore(createBlankWorld())
    const before = store.getSnapshot()
    const ids = store.addBuildingsBatch([unit(0), unit(10000), unit(5000)])
    const built = store.getSnapshot()
    expect(built.buildings).toHaveLength(1)
    expect(ids).toEqual(Array(3).fill(built.buildings[0].id))
    expect(built.walls).toHaveLength(10)
    const shared = built.walls.filter(wall => wall.roomIds.length === 2)
    expect(shared).toHaveLength(2)
    expect(shared.every(wall => wall.openings.length === 0)).toBe(true)
    expect(built.walls.flatMap(w => w.openings)).toHaveLength(6)
    const middle = built.rooms[2]
    const roof = { ...middle.frontage!.roof, style: 'flat' as const, pitchDeg: 0 }
    expect(store.updateRoomFrontage(middle.id, { storeys: 4, roofTone: 'teal', wallStyle: 'ruins-stone', roof })).toBe(true)
    const edited = store.getSnapshot()
    expect(edited.rooms.slice(0, 2)).toEqual(built.rooms.slice(0, 2))
    expect(edited.rooms[2].frontage).toEqual({ storeys: 4, roofTone: 'teal', wallStyle: 'ruins-stone', roof })
    expect(edited.walls.filter(w => w.roomIds.length === 2)).toEqual(shared)
    expect(edited.walls.filter(w => w.style === 'ruins-stone')).toHaveLength(2)
    expect(parseWorldBlueprint(JSON.stringify(edited))).toEqual(edited)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(built)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo() && store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(edited)
    expect(store.deleteRoom(middle.id)).toBe(true)
    expect(store.getSnapshot().walls).toHaveLength(8)
    expect(store.getSnapshot().walls.every(w => w.roomIds.length === 1)).toBe(true)
    expect(store.getSnapshot().walls.flatMap(w => w.openings)).toHaveLength(4)
  })

  it('rolls back mismatched, partial or pierced joins and never consumes existing rooms', () => {
    const store = new WorldStore(createBlankWorld())
    const before = store.getSnapshot()
    const hidden = unit(5000)
    hidden.room.visibility = 'gm'
    const tall = unit(5000)
    tall.room.wallHeightMm = 3400
    const pierced = unit(5000)
    pierced.openings[0].edgeIndex = 3
    const invalid = unit(5000)
    invalid.frontage!.storeys = 7 as 4
    for (const other of [house(5000), unit(5000, 1020), unit(5000, 1001), hidden, tall, pierced, invalid]) {
      expect(store.addBuildingsBatch([unit(0), other])).toEqual([])
      expect(store.getSnapshot()).toBe(before)
    }
    expect(store.addBuildingsBatch([pierced, unit(0)])).toEqual([])
    expect(store.canUndo()).toBe(false)
    expect(store.addBuildingsBatch([unit(0)])).toHaveLength(1)
    const built = store.getSnapshot()
    expect(store.addBuildingsBatch([unit(5000), unit(10000)])).toEqual([])
    expect(store.updateRoomFrontage(built.rooms[0].id, { roofTone: 'invalid' as 'clay' })).toBe(false)
    expect(store.getSnapshot()).toBe(built)
  })

  it('exposes the correct plaster on each side when a neighbour is hidden, moved or removed', () => {
    const store = new WorldStore(createBlankWorld())
    const right = unit(5000)
    right.room.wallStyle = 'timber-cabin'
    expect(store.addBuildingsBatch([unit(0), right])).toHaveLength(2)
    const [a, b] = store.getSnapshot().rooms
    expect(store.updateRoom(a.id, { visibility: 'gm' })).toBe(true)
    const view = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(view.walls).toHaveLength(4)
    expect(view.walls.every(w => w.style === 'timber-cabin')).toBe(true)
    expect(store.undo()).toBe(true)
    expect(store.moveRoom(b.id, { x: 2000, y: 0 })).toBe(true)
    expect(store.getSnapshot().walls.filter(w => w.roomIds.includes(b.id)).map(w => w.style)).toEqual(Array(4).fill('timber-cabin'))
    expect(store.undo()).toBe(true)
    expect(store.deleteRoom(a.id)).toBe(true)
    expect(store.getSnapshot().walls.every(w => w.style === 'timber-cabin')).toBe(true)
    expect(store.getSnapshot().buildings[0].wallStyle).toBe('timber-cabin')
  })

  it('keeps the street exterior intact when a hand-drawn extension updates its own building defaults', () => {
    const store = new WorldStore(createBlankWorld())
    const [buildingId] = store.addBuildingsBatch([unit(0), unit(5000)])
    expect(store.addRoom(house(10000).room)?.buildingId).toBe(buildingId)
    const before = store.getSnapshot()
    expect(store.updateBuildingRoof(buildingId, { style: 'flat' })).toBe(true)
    expect(store.updateBuildingWallStyle(buildingId, 'ruins-stone')).toBe(true)
    const after = store.getSnapshot()
    expect(after.buildings[0]).toMatchObject({ roof: { style: 'flat' }, wallStyle: 'ruins-stone' })
    expect(after.rooms).toEqual(before.rooms)
    const streetWalls = (doc: typeof before) => doc.walls.filter(w => w.roomIds.some(id => id !== before.rooms[2].id))
    expect(streetWalls(after)).toEqual(streetWalls(before))
    expect(after.walls.filter(w => w.style === 'ruins-stone')).toHaveLength(3)
  })

  it('protects a locked row and omits the private neighbour and its chimney from the player view', () => {
    const store = new WorldStore(createBlankWorld())
    const layer = store.addLayer('沿街')!
    const homes = [unit(0), unit(5000)]
    homes.forEach(home => { home.room.layerId = layer })
    homes[0].roof = { ...homes[0].roof, hasChimney: true, chimneyPositionMm: { x: 7200, y: 3200 } }
    expect(store.addBuildingsBatch(homes)).toHaveLength(2)
    const [left, right] = store.getSnapshot().rooms
    expect(store.updateRoom(right.id, { visibility: 'gm', name: '秘密阁楼' })).toBe(true)
    expect(store.updateLayer(layer, { locked: true })).toBe(true)
    const locked = store.getSnapshot()
    expect(store.updateRoomFrontage(left.id, { storeys: 3 })).toBe(false)
    expect(store.getSnapshot()).toBe(locked)
    const player = filterWorldForAudience(locked, 'player')
    expect(player.rooms.map(room => room.id)).toEqual([left.id])
    expect(player.rooms[0].frontage?.roof.hasChimney).toBe(false)
    expect(player.rooms[0].frontage?.roof.chimneyPositionMm).toBeUndefined()
    expect(JSON.stringify(player)).not.toContain('秘密阁楼')
    expect(locked.rooms[0].frontage?.roof.chimneyPositionMm).toEqual({ x: 7200, y: 3200 })
  })

  it('keeps the ridge and chimney attached during movement and rotated map placement', () => {
    const store = new WorldStore({ ...createBlankWorld(), id: 'source' })
    const left = unit(0)
    left.roof = { ...left.roof, hasChimney: true, chimneyPositionMm: { x: 2500, y: 3000 } }
    expect(store.addBuildingsBatch([left, unit(5000)])).toHaveLength(2)
    const source = store.getSnapshot()
    expect(store.moveRoom(source.rooms[0].id, { x: -1000, y: 1000 })).toBe(true)
    const moved = store.getSnapshot()
    expect(moved.rooms[0].frontage?.roof.chimneyPositionMm).toEqual({ x: 1500, y: 4000 })
    expect(moved.walls.filter(w => w.roomIds.length === 2)).toHaveLength(0)
    const target = new WorldStore(createBlankWorld({ widthMm: 30000, heightMm: 30000 }))
    target.placeAssembly(source, { sourceFloorId: 'ground', floorId: 'ground', anchorMm: { x: 15000, y: 15000 },
      quarterTurns: 1, sourceUpdatedAt: 1 })
    const rotated = target.getSnapshot()
    expect(rotated.walls.filter(w => w.roomIds.length === 2)).toHaveLength(1)
    expect(rotated.rooms[0].frontage?.roof).toMatchObject({ ridgeAxis: 'x', chimneyPositionMm: { x: 15000, y: 12500 } })
  })
})

describe('detached building placement', () => {
  it('keeps editable walls, attached openings, roof and board expansion in one history entry', () => {
    const store = new WorldStore(createBlankWorld(), { expandFloorBounds: true })
    const before = store.getSnapshot()
    const notify = vi.fn()
    store.subscribe(notify)
    const input = [house(-7500), house(2500), house(22222)]
    const ids = store.addBuildingsBatch(input)
    expect(ids).toHaveLength(3)
    expect(notify).toHaveBeenCalledTimes(1)
    const after = store.getSnapshot()
    expect(after.floors[0].boundsMm).toMatchObject({ x: -7500, width: 34722 })
    expect(after.walls).toHaveLength(12)
    expect(after.buildings.map(item => item.id)).toEqual(ids)
    const allIds = [...ids, ...after.rooms.map(r => r.id), ...after.walls.flatMap(w => [w.id, ...w.openings.map(o => o.id)])]
    expect(new Set(allIds).size).toBe(allIds.length)
    for (const [index, stamp] of input.entries()) {
      expect(after.buildings[index]).toMatchObject({ name: '木匠铺', roof: stamp.roof, roomIds: [after.rooms[index].id] })
      const front = after.walls.find(w => w.buildingId === ids[index] && w.openings.length)!
      expect(front.startMm).toEqual(stamp.room.polygonMm[2])
      expect(front.openings).toMatchObject([
        { wallId: front.id, kind: 'door', centerOffsetMm: 1250 }, { wallId: front.id, kind: 'window', centerOffsetMm: 3750 },
      ])
    }
    expect(parseWorldBlueprint(JSON.stringify(after))).toEqual(after)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(after)
    const opening = after.walls.flatMap(w => w.openings)[0]
    expect(store.updateOpening(opening.wallId, opening.id, { state: 'open' })).toBe(true)
    expect(store.moveRoom(after.rooms[0].id, { x: 100, y: 500 })).toBe(true)
    expect(store.getSnapshot().walls.flatMap(w => w.openings).find(o => o.id === opening.id)?.state).toBe('open')
  })

  it('never partly commits on overlap, shared walls, invalid openings, locks or masks', () => {
    const doc = createBlankWorld()
    doc.layers = [{ id: 'locked', locked: true, order: 0, name: '保护', visible: true }]
    doc.privacyMasks.push({ id: 'secret', floorId: 'ground', polygonMm: house(20000).room.polygonMm, preservePublicRooms: true })
    const store = new WorldStore(doc, { expandFloorBounds: true })
    const before = store.getSnapshot()
    const locked = house(10000)
    locked.room.layerId = 'locked'
    const badWindow = house(10000)
    badWindow.openings[1].centerOffsetMm = 1250
    const badEdge = house(10000)
    badEdge.openings[0].edgeIndex = 4
    const badHeight = house(10000)
    badHeight.openings[1].heightMm = 3200
    for (const conflict of [house(2100), house(5000), house(21000), locked, badWindow, badEdge, badHeight]) {
      expect(store.addBuildingsBatch([house(0), conflict])).toEqual([])
      expect(store.getSnapshot()).toBe(before)
    }
    expect(store.undo()).toBe(false)
  })

  it('rejects detached walls crossing the building and fences entirely inside it', () => {
    const store = new WorldStore(createBlankWorld())
    expect(store.addWall({ floorId: 'ground', startMm: { x: 3000, y: 2700 }, endMm: { x: 5500, y: 2700 } })).toBeTruthy()
    const before = store.getSnapshot()
    expect(store.addBuildingsBatch([house(2000)])).toEqual([])
    expect(store.addBuildingsBatch([house(4000)])).toEqual([])
    expect(store.getSnapshot()).toBe(before)
  })

  it('edits weathering in a single undo step and protects the entire facade of a locked building', () => {
    const store = new WorldStore(createBlankWorld())
    const layer = store.addLayer('street')!
    const stamp = house(1000)
    stamp.room.layerId = layer
    stamp.facade = { seed: 0, weathering: .14 }
    const [id] = store.addBuildingsBatch([stamp])
    expect(store.updateBuildingFacade(id, { weathering: .75 })).toBe(true)
    expect(store.getSnapshot().buildings[0].facade).toEqual({ seed: 0, weathering: .75 })
    store.undo()
    expect(store.getSnapshot().buildings[0].facade).toEqual(stamp.facade)
    expect(store.updateLayer(layer, { locked: true })).toBe(true)
    const before = store.getSnapshot()
    expect(store.updateBuildingFacade(id, { seed: 10, weathering: .5 })).toBe(false)
    expect(store.updateBuildingRoof(id, { style: 'flat' })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
  })

  it('keeps GM plots out of player walls, roofs and doors, and never recycles undone IDs', () => {
    const store = new WorldStore(createBlankWorld())
    const secret = house(9000)
    secret.room.visibility = 'gm'
    const first = store.addBuildingsBatch([house(0), secret])
    const view = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(view.buildings.map(b => b.id)).toEqual([first[0]])
    expect(view.rooms).toHaveLength(1)
    expect(view.walls).toHaveLength(4)
    expect(view.walls.flatMap(w => w.openings)).toHaveLength(2)
    expect(store.undo()).toBe(true)
    expect(store.addBuildingsBatch([house(0)]).some(id => first.includes(id))).toBe(false)
  })
})
