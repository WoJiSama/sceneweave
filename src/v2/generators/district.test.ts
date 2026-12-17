import { describe, expect, it } from 'vitest'
import {
  createBlankWorld, filterWorldForAudience, parseWorldBlueprint, WorldStore,
  type DistrictEdit, type PointMm, type WorldDocumentV2,
} from '@sceneweave/core'
import { compileColliders } from '@sceneweave/terrain'
import { districtBounds, planDistrict, resizeDistrict } from './district.js'
import { propFootprint } from './prop-fill-clearance.js'
import { streetFootprint, streetFootprintsOverlap } from './street-obstacles.js'

const blank = () => createBlankWorld({ theme: 'outdoor', widthMm: 36000, heightMm: 32000 })
const edit = (doc: WorldDocumentV2, kind: DistrictEdit['kind'] = 'village'): DistrictEdit => ({
  kind, areaId: doc.terrainAreas[0].id, density: 75, seed: 19, side: 'both', roadId: doc.districts?.[0].roadId,
})
const resize = (doc: WorldDocumentV2, width: number, x = 0) => resizeDistrict(doc.terrainAreas[0].polygonMm,
  { ...districtBounds(doc.terrainAreas[0].polygonMm), x, width })
function grow(store: WorldStore, width: number) {
  const doc = store.getSnapshot()
  expect(store.updateTerrainArea(doc.terrainAreas[0].id, { polygonMm: resize(doc, width) })).toBe(true)
  return store.getSnapshot()
}
function front(doc: WorldDocumentV2, id: string) {
  return doc.walls.filter(w => w.roomIds.includes(id)).flatMap(w => w.openings).find(o => o.kind === 'door')!
}

describe('persistent districts', () => {
  it('retains walls, storefronts, manual planting, cleared slots and independent items through retreat and expansion', () => {
    const linked = new Set<string>()
    const store = new WorldStore(blank(), { districtPlanner: (doc, e, ids) => planDistrict(doc, e, ids, linked) })
    const before = store.getSnapshot()
    const plan = store.previewDistrict(edit(before))
    expect(store.getSnapshot()).toBe(before)
    expect(store.updateDistrict(edit(before))).toBe(true)
    const first = store.getSnapshot()
    expect(first).toEqual(plan)
    expect(first.rooms).toHaveLength(10)
    expect(store.updateDistrict(edit(first))).toBe(false)
    const [home, deleted, , , , , , shop, inn] = first.rooms
    linked.add(shop.id)
    const [tree, removed] = first.props.filter(p => p.layer === 'canopy')
    expect(store.updateProp(tree.id, { name: '老松树', scale: 1.25 })).toBe(true)
    expect(store.deleteProp(removed.id)).toBe(true)
    expect(store.deleteRoom(deleted.id)).toBe(true)
    expect(store.updateRoom(home.id, { name: '手工住宅' })).toBe(true)
    expect(store.openDistrictInterior(inn.id, true)).toBe(true)
    const marketId = store.addProp({ name: '集市', category: 'market-stall', positionMm: removed.positionMm, floorId: tree.floorId,
      rotationDeg: 0, elevationMm: 0, visibility: 'public', layer: 'object', sizeMm: { width: 2400, depth: 1800, height: 2900 } })
    expect(marketId).toBeTruthy()
    const detailed = store.getSnapshot()
    expect(store.updateDistrict(edit(first), first)).toBe(false)
    const cleared = detailed.districts![0].members.filter(m => !m.entityId)
    expect(cleared).toHaveLength(2)
    const grown = grow(store, 108000)
    expect(grown.rooms.length).toBeGreaterThan(25)
    expect(grown.paths[0].centerlineMm.at(-1)?.x).toBe(108000)
    expect(grown.rooms.slice(0, detailed.rooms.length)).toEqual(detailed.rooms)
    store.undo()
    expect(store.getSnapshot()).toEqual(detailed)
    store.redo()
    expect(store.getSnapshot()).toEqual(grown)
    const small = grow(store, 12000)
    expect(small.rooms.length).toBeLessThan(first.rooms.length)
    const more = grow(store, 144000)
    for (const snapshot of [grown, small, more]) {
      expect(snapshot.districts![0].members.filter(m => !m.entityId)).toEqual(cleared)
      expect(snapshot.props.find(p => p.id === marketId)).toEqual(detailed.props.find(p => p.id === marketId))
      expect(snapshot.props.find(p => p.id === tree.id)).toMatchObject({ name: '老松树', scale: 1.25 })
      expect(snapshot.props.filter(p => p.roomId === inn.id)).toEqual(detailed.props.filter(p => p.roomId === inn.id))
      for (const id of [home.id, shop.id, inn.id]) {
        expect(snapshot.rooms.find(r => r.id === id)).toEqual(detailed.rooms.find(r => r.id === id))
        expect(snapshot.walls.filter(w => w.roomIds.includes(id))).toEqual(detailed.walls.filter(w => w.roomIds.includes(id)))
      }
    }
    expect(more.props.some(p => p.positionMm.x === removed.positionMm.x && p.positionMm.y === removed.positionMm.y &&
      p.layer === 'canopy')).toBe(false)
    expect(more.rooms.some(r => r.polygonMm[0].x === deleted.polygonMm[0].x && r.polygonMm[0].y === deleted.polygonMm[0].y)).toBe(false)
    expect(store.freezeDistrict(first.terrainAreas[0].id)).toBe(true)
    const frozen = grow(store, 170000)
    expect(frozen.districts).toEqual([])
    expect(frozen.rooms).toEqual(more.rooms)
    expect(frozen.props).toEqual(more.props)
  })

  it('opens only the local door, preserves its identity and excludes private content from the player view', () => {
    const store = new WorldStore(blank(), { districtPlanner: planDistrict })
    store.updateDistrict(edit(store.getSnapshot()))
    const village = store.getSnapshot()
    const [inn, shop] = village.rooms
    const door = front(village, inn.id), exterior = front(village, shop.id)
    const blocked = (id: string) => compileColliders(filterWorldForAudience(store.getSnapshot(), 'player'))
      .some(box => box.id.startsWith('door:' + id + ':'))
    expect(blocked(door.id)).toBe(true)
    expect(store.openDistrictInterior(inn.id, true)).toBe(true)
    expect(blocked(door.id)).toBe(false)
    expect(blocked(exterior.id)).toBe(true)
    expect(store.toggleOpeningState(exterior.wallId, exterior.id)).toBe(false)
    expect(store.updateOpening(exterior.wallId, exterior.id, { locked: false })).toBe(false)
    const counter = store.getSnapshot().props.find(p => p.roomId === inn.id)!
    expect(store.updateProp(counter.id, { roomId: shop.id })).toBe(false)
    expect(store.toggleOpeningState(door.wallId, door.id)).toBe(true)
    expect(blocked(door.id)).toBe(true)
    expect(store.updateRoom(inn.id, { visibility: 'gm' })).toBe(true)
    const view = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(view).not.toHaveProperty('districts')
    expect(view.rooms.some(r => r.id === inn.id)).toBe(false)
    expect(view.props.some(p => p.roomId === inn.id)).toBe(false)
    expect(view.walls.flatMap(w => w.openings).some(o => o.id === door.id)).toBe(false)
  })

  it('moves an entire district in one step, including the road, attached market, door, roof and furniture', () => {
    const store = new WorldStore(blank(), { districtPlanner: planDistrict, expandFloorBounds: true })
    store.updateDistrict(edit(store.getSnapshot()))
    const first = store.getSnapshot()
    const inn = first.rooms[0]
    store.openDistrictInterior(inn.id, true)
    store.addProp({ name: '集市', category: 'market-stall', positionMm: { x: 2300, y: 1200 }, floorId: inn.floorId,
      rotationDeg: 0, elevationMm: 0, visibility: 'public', layer: 'object', sizeMm: { width: 2000, depth: 1300, height: 2300 } })
    const before = store.getSnapshot()
    const offset = { x: 2600, y: -500 }
    const move = (p: PointMm) => ({ x: p.x + offset.x, y: p.y + offset.y })
    expect(store.moveTerrainArea(first.terrainAreas[0].id, offset)).toBe(true)
    const moved = store.getSnapshot()
    expect(moved.props).toEqual(before.props.map(p => ({ ...p, positionMm: move(p.positionMm) })))
    expect(moved.paths[0].centerlineMm).toEqual(before.paths[0].centerlineMm.map(move))
    expect(moved.rooms[0].polygonMm).toEqual(inn.polygonMm.map(move))
    expect(moved.walls).toEqual(before.walls.map(w => ({ ...w, startMm: move(w.startMm), endMm: move(w.endMm) })))
    expect(front(moved, inn.id)).toEqual(front(before, inn.id))
    expect(moved.districts![0].anchorMm).toEqual(move(before.districts![0].anchorMm))
    store.undo()
    expect(store.getSnapshot()).toEqual(before)
  })

  it('keeps a constant layout and 550 mm of plant clearance across 200 incremental meadow and forest extensions', () => {
    const doc = blank()
    const expand = (d: WorldDocumentV2, width: number) => planDistrict(d, { ...d.districts![0], polygonMm: resize(d, width) })
    const locations = (d: WorldDocumentV2) => d.props.toSorted((a, b) => a.positionMm.x - b.positionMm.x || a.positionMm.y - b.positionMm.y)
      .map(p => [p.positionMm.x, p.positionMm.y, p.category, p.rotationDeg, p.scale])
    for (let seed = 0; seed < 200; seed++) {
      const start = planDistrict(doc, { ...edit(doc, seed % 2 ? 'meadow' : 'forest'), seed, polygonMm: resize(doc, 16000) })
      const direct = expand(start, 40500)
      const stepped = expand(expand(start, 27200), 40500)
      expect(locations(stepped)).toEqual(locations(direct))
      expect(locations(expand(direct, 16000))).toEqual(locations(start))
      for (const prop of start.props) {
        const old = direct.props.find(p => p.id === prop.id)
        if (old !== prop) expect(old).toEqual(prop)
      }
      const footprints = direct.props.map(p => propFootprint(p.positionMm, p.sizeMm.width * p.scale!, p.sizeMm.depth * p.scale!, p.rotationDeg))
      for (const [i, shape] of footprints.entries()) {
        if (footprints.slice(0, i).some(other => streetFootprintsOverlap(other, shape, 550))) throw new Error('Overlap at seed ' + seed)
      }
    }
  }, 30000)

  it('rejects invalid bindings, huge previews and locked ground without pushing changes into history', () => {
    const store = new WorldStore(blank(), { districtPlanner: planDistrict })
    const doc = store.getSnapshot()
    expect(store.updateDistrict({ ...edit(doc), polygonMm: resize(doc, 400000000) })).toBe(false)
    expect(store.updateDistrict({ ...edit(doc), density: 101 })).toBe(false)
    expect(store.getSnapshot()).toBe(doc)
    const layerId = store.addLayer('受保护的土地')!
    store.updateTerrainArea(doc.terrainAreas[0].id, { layerId })
    store.updateLayer(layerId, { locked: true })
    expect(store.updateDistrict(edit(doc))).toBe(false)
    store.updateLayer(layerId, { locked: false })
    expect(store.updateDistrict(edit(doc))).toBe(true)
    const live = store.getSnapshot()
    const d = live.districts![0], invalid = { ...d.members[0], entityId: 'missing' }
    for (const bad of [{ ...d, members: [invalid] }, { ...d, members: [...d.members, d.members[0]] },
      { ...d, roadId: 'missing' }, { ...d, areaId: 'missing' }]) {
      expect(() => parseWorldBlueprint({ ...live, districts: [bad] })).toThrow()
    }
  })

  it('replans along a redrawn street while retaining the original entrance of a converted building', () => {
    const store = new WorldStore(blank(), { districtPlanner: planDistrict })
    const ground = store.getSnapshot()
    store.updateDistrict(edit(ground, 'meadow'))
    const centerlineMm: PointMm[] = [{ x: 0, y: 16000 }, { x: 36000, y: 16000 }]
    const roadId = store.addPath({ floorId: ground.floors[0].id, centerlineMm, widthMm: 2600, elevationMm: 0,
      material: 'path-cobble', visibility: 'public', kind: 'road' })!
    expect(store.getSnapshot().props.every(p => Math.abs(p.positionMm.y - 16000) > 1300)).toBe(true)
    store.updateDistrict({ ...edit(ground), roadId })
    const inn = store.getSnapshot().rooms[0]
    store.openDistrictInterior(inn.id, true)
    const before = store.getSnapshot()
    const moved = centerlineMm.map(p => ({ ...p, y: 21000 }))
    expect(store.updatePath(roadId, { centerlineMm: moved })).toBe(true)
    const after = store.getSnapshot()
    expect(front(after, inn.id)).toEqual(front(before, inn.id))
    const others = after.rooms.filter(r => r.id !== inn.id)
    expect(others.length).toBeGreaterThan(2)
    expect(others.every(r => !streetFootprintsOverlap(streetFootprint(r.polygonMm), streetFootprint(moved), 1300))).toBe(true)
    store.undo()
    expect(store.getSnapshot()).toEqual(before)
  })

  it('does not let a locked district block an unrelated road on an editable layer', () => {
    const store = new WorldStore(blank(), { districtPlanner: planDistrict })
    const doc = store.getSnapshot(), area = doc.terrainAreas[0]
    const layerId = store.addLayer('林地')!
    store.updateTerrainArea(area.id, { layerId, polygonMm: resize(doc, 16000) })
    expect(store.updateDistrict(edit(doc, 'forest'))).toBe(true)
    store.updateLayer(layerId, { locked: true })
    const locked = store.getSnapshot()
    const roadId = store.addPath({ floorId: area.floorId, kind: 'road', visibility: 'public', material: 'path-cobble',
      centerlineMm: [{ x: 21000, y: 15000 }, { x: 35000, y: 15000 }], widthMm: 2000, elevationMm: 0 })
    expect(roadId).toBeTruthy()
    expect(store.movePath(roadId!, { x: -19000, y: 0 })).toBe(true)
    expect(store.getSnapshot().props).toEqual(locked.props)
    expect(store.getSnapshot().districts).toEqual(locked.districts)
    expect(store.moveTerrainArea(area.id, { x: 1000, y: 50 })).toBe(false)
  })

  it('keeps a frozen village theme on expansion without pinning members after a retained pack switch', () => {
    const store = new WorldStore(blank(), { districtPlanner: planDistrict })
    const initial = store.getSnapshot()
    expect(store.updateDistrict(edit(initial))).toBe(true)
    const before = store.getSnapshot()
    expect(before.packId).toBe('fantasy-medieval')
    expect(before.rooms.length).toBeGreaterThan(0)
    expect(before.districts![0].members.some(m => m.pinned)).toBe(false)

    expect(store.switchPack('modern-urban', { syncBuildings: false, syncProps: false, syncSurfaces: false })).toBe(true)
    const switched = store.getSnapshot()
    expect(switched.packId).toBe('modern-urban')
    expect(switched.districts![0].members.some(m => m.pinned)).toBe(false)
    expect(switched.districts![0].generationPacks).toEqual({
      buildings: 'fantasy-medieval', props: 'fantasy-medieval', surfaces: 'fantasy-medieval',
    })

    const existingRooms = new Set(switched.rooms.map(r => r.id))
    const expanded = grow(store, 72000)
    const addedRooms = expanded.rooms.filter(r => !existingRooms.has(r.id))
    expect(addedRooms.length).toBeGreaterThan(0)
    expect(addedRooms.every(r => r.packId === 'fantasy-medieval')).toBe(true)
    expect(addedRooms.every(r => expanded.buildings.find(b => b.id === r.buildingId)?.packId === 'fantasy-medieval')).toBe(true)
    expect(addedRooms.every(r => expanded.walls.filter(w => w.roomIds.includes(r.id) && w.roomIds.length === 1)
      .every(w => w.packId === 'fantasy-medieval'))).toBe(true)
    expect(parseWorldBlueprint(expanded)).toEqual(expanded)
  })
})
