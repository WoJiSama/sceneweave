import { describe, expect, it, vi } from 'vitest'
import { filterWorldForAudience, pointInPolygonMm } from './audience.js'
import { buildDefaultPropSightlinesMm, isLayerHidden, isLayerLocked, transformPropSightlinesToWorldMm, WorldStore } from './commands.js'
import type { BatchEntityRef } from './commands.js'
import { resolveDistrictGenerationPack } from './district.js'
import { createNaturalSurface } from './natural-surface.js'
import { getPackPropLabel } from './pack-labels.js'
import { createBlankMapProject, createBlankWorld, createCyberpunkHubStarter } from './starter-scenes.js'
import { addRoomWithSharedWalls, clampOpeningOnWall, computeClearanceWarnings, distancePointToSegmentMm, wallLengthMm } from './topology.js'
import { parseWorldBlueprint } from './validate.js'
import type { DistrictV2, EmbeddedAssetV2, LightV2, PointMm, PropV2, TerrainHeightfieldV2, WorldDocumentV2 } from './world.js'

const ground = 'ground'
const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]

function required<T>(result: T | undefined | null): T {
  if (result === null || result === undefined) throw new Error('Expected the edit or lookup to succeed')
  return result
}

function prop(floorId: string, positionMm: PointMm, patch: Partial<PropV2> = {}): Omit<PropV2, 'id'> {
  return {
    floorId, positionMm, name: 'Cargo', category: 'crate', elevationMm: 0, rotationDeg: 0,
    sizeMm: { width: 400, depth: 400, height: 600 }, layer: 'object', visibility: 'public', ...patch,
  }
}

function light(floorId: string, positionMm: PointMm, patch: Partial<LightV2> = {}): Omit<LightV2, 'id'> {
  return { floorId, positionMm, color: '#aaf', elevationMm: 2200, radiusMm: 1800, intensity: 2, visibility: 'public', ...patch }
}

function verticalWalls(doc: WorldDocumentV2, x: number) {
  return doc.walls.filter(wall => wall.startMm.x === x && wall.endMm.x === x)
    .sort((a, b) => Math.min(a.startMm.y, a.endMm.y) - Math.min(b.startMm.y, b.endMm.y))
}

function roundTrip(store: WorldStore, before: WorldDocumentV2) {
  const after = store.getSnapshot()
  expect(parseWorldBlueprint(after)).toEqual(after)
  expect(store.undo()).toBe(true)
  expect(store.getSnapshot()).toBe(before)
  expect(store.redo()).toBe(true)
  expect(store.getSnapshot()).toBe(after)
}

function expectOpeningAt(doc: WorldDocumentV2, id: string, positionMm: PointMm) {
  const matches = doc.walls.flatMap(wall => wall.openings.filter(opening => opening.id === id).map(opening => ({ wall, opening })))
  expect(matches).toHaveLength(1)
  const [{ wall, opening }] = matches
  const { distMm, offsetMm } = distancePointToSegmentMm(positionMm, wall.startMm, wall.endMm)
  expect(distMm).toBeCloseTo(0, 6)
  expect(opening.wallId).toBe(wall.id)
  expect(opening.centerOffsetMm).toBeCloseTo(offsetMm, 6)
  return { wall, opening }
}

const image: EmbeddedAssetV2 = { id: 'cargo-image', mimeType: 'image/png', pixelWidth: 2, pixelHeight: 2 }

describe('temporary collection locks', () => {
  it('protects openings, shared wall changes and the parent command without writing layers or undo steps', () => {
    const store = new WorldStore(createBlankWorld())
    const { roomId } = required(store.addRoom({ floorId: ground, polygonMm: rect(0, 0, 4000, 4000) }))
    const wall = verticalWalls(store.getSnapshot(), 4000)[0]
    const door = required(store.addOpening(wall.id, { kind: 'door', centerOffsetMm: 2000 }))
    const before = store.getSnapshot()
    const blocked = vi.fn()
    const release = store.bindCollectionLocks(['walls'], blocked)
    expect(store.updateOpening(wall.id, door, { secret: true })).toBe(false)
    expect(store.addRoom({ floorId: ground, polygonMm: rect(4000, 0, 7000, 4000) })).toBeNull()
    expect(store.deleteRoom(roomId)).toBe(false)
    expect(blocked).toHaveBeenCalledWith('walls')
    expect(store.getSnapshot()).toBe(before)
    expect(store.updateRoom(roomId, { name: 'Renamed room' })).toBe(true)
    roundTrip(store, before)
    release()
    expect(store.updateOpening(wall.id, door, { secret: true })).toBe(true)
  })

  it('guards direct, mixed and replacement commands and preserves an independent user layer lock', () => {
    const store = new WorldStore(createBlankWorld())
    const position = { x: 1000, y: 2000 }
    const layer = required(store.addLayer('Protected'))
    const fixed = required(store.addProp(prop(ground, position, { layerId: layer })))
    const box = required(store.addProp(prop(ground, position)))
    const lamp = required(store.addLight(light(ground, position)))
    expect(store.updateLayer(layer, { locked: true })).toBe(true)
    const before = store.getSnapshot()
    const release = store.bindCollectionLocks(['props'])
    const second = store.bindCollectionLocks(['props', 'notes'])
    expect(store.addProp(prop(ground, position))).toBeNull()
    expect(store.updateProp(box, { name: 'Changed' })).toBe(false)
    expect(store.batchMoveEntities(ground, [{ kind: 'light', id: lamp }, { kind: 'prop', id: box }], { x: 200, y: 0 })).toBe(false)
    expect(store.replaceDocument({ ...before, props: before.props.filter(p => p.id !== box) })).toBe(false)
    release()
    expect(store.batchRotateProps([box], 90)).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    second()
    expect(store.updateProp(fixed, { name: 'Changed' })).toBe(false)
    expect(store.updateProp(box, { name: 'Changed' })).toBe(true)
    roundTrip(store, before)
  })
})

describe('atomic theme migration', () => {
  const originalPack = 'fantasy-medieval'
  const nextPack = 'cyberpunk-industrial'
  const explicitPack = 'cthulhu-investigation'

  function mixedWorld(): WorldDocumentV2 {
    const store = new WorldStore(createBlankWorld({ theme: 'indoor', widthMm: 30000, heightMm: 20000 }))
    const upper = required(store.addFloor({ name: 'Upper', elevationMm: 3000 }))
    for (const floorId of [ground, upper]) for (const [index, packId] of [undefined, explicitPack].entries()) {
      const x = 1000 + index * 6000
      required(store.addRoom({ floorId, packId, name: `Unit ${index}`, purpose: 'district-exterior', polygonMm: rect(x, 1000, x + 4000, 5000) }))
      required(store.addProp(prop(floorId, { x: x + 1500, y: 8500 }, { packId, category: 'pine-tree',
        name: getPackPropLabel(packId ?? originalPack, 'pine-tree'), nameOrigin: 'catalog' })))
      required(store.addTerrainArea({ floorId, packId, kind: 'ground', polygonMm: rect(x, 7000, x + 4000, 11000),
        elevationMm: 0, priority: 1, material: 'ground-grass', visibility: 'public' }))
      required(store.addPath({ floorId, packId, kind: 'road', centerlineMm: [{ x, y: 12000 }, { x: x + 4000, y: 12000 }],
        elevationMm: 0, widthMm: 1000, material: 'path-gravel', visibility: 'public' }))
    }
    const doc = store.getSnapshot()
    const districts: DistrictV2[] = doc.floors.map((floor, index) => {
      const areas = doc.terrainAreas.filter(item => item.floorId === floor.id)
      const [yard, area] = areas
      const road = doc.paths.find(item => item.floorId === floor.id)!
      const room = doc.rooms.find(item => item.floorId === floor.id)!
      const item = doc.props.find(item => item.floorId === floor.id)!
      return { areaId: area.id, floorId: floor.id, anchorMm: { x: 1000, y: 7000 }, kind: 'village', seed: 23, density: 50,
        roadId: road.id, roadAnchorMm: { x: 1000, y: 12000 }, side: 'left',
        ...(index && { generationPacks: { buildings: explicitPack, props: explicitPack, surfaces: explicitPack } }),
        members: [{ kind: 'room', slot: 'home:left:0', entityId: room.id },
          { kind: 'prop', slot: 'tree:0:0', entityId: item.id },
          { kind: 'yard', slot: 'street:theme-fixture:yard:0:0', entityId: yard.id, pinned: true },
          { kind: 'prop', slot: 'tree:0:1', clearedId: `deleted-${index}` }] }
    })
    const room = doc.rooms[0], building = doc.buildings[0]
    districts[0].pattern = { id: 'theme-fixture', name: 'Theme fixture', lengthMm: 10000, roadWidthMm: 1000,
      roadMaterial: 'path-gravel', lampSpacingMm: 0, scenery: [], houses: [{ name: 'Unit', purpose: 'house', rule: 'repeat',
        vary: false, yardDepthMm: 0, positionMm: { x: 4000, y: 0 }, polygonMm: rect(-2000, -2000, 2000, 2000),
        floorMaterial: room.floorMaterial, wallStyle: building.wallStyle, roof: building.roof,
        wallHeightMm: 2700, wallThicknessMm: 220, openings: [], furniture: [] }] }
    return { ...doc, districts }
  }

  const combinations = Array.from({ length: 8 }, (_, bits) => ({ syncProps: !!(bits & 1), syncBuildings: !!(bits & 2), syncSurfaces: !!(bits & 4) }))
  it.each(combinations)('applies the full option combination $syncProps/$syncBuildings/$syncSurfaces on every floor', options => {
    const store = new WorldStore(mixedWorld())
    const before = store.getSnapshot()
    expect(store.switchPack(nextPack, options)).toBe(true)
    const after = store.getSnapshot()
    expect(after.packId).toBe(nextPack)
    for (const [key, sync] of [['props', options.syncProps], ['buildings', options.syncBuildings], ['rooms', options.syncBuildings],
      ['walls', options.syncBuildings], ['terrainAreas', options.syncSurfaces], ['paths', options.syncSurfaces]] as const) {
      expect(new Set(after[key].map(entity => entity.floorId)).size).toBe(2)
      for (const entity of after[key]) {
        const previous = before[key].find(item => item.id === entity.id)!
        expect(entity.packId).toBe(sync ? undefined : previous.packId ?? originalPack)
        if (sync) expect(Object.hasOwn(entity, 'packId')).toBe(false)
      }
    }
    for (const item of after.props) expect(item.name).toBe(options.syncProps ? getPackPropLabel(nextPack, item.category)
      : before.props.find(previous => previous.id === item.id)!.name)
    for (const [index, district] of after.districts!.entries()) {
      expect(district.members).toEqual(before.districts![index].members)
      expect(district.pattern).toEqual(before.districts![index].pattern)
      expect(district.roadAnchorMm).toEqual(before.districts![index].roadAnchorMm)
      for (const [kind, sync] of [['props', options.syncProps], ['buildings', options.syncBuildings], ['surfaces', options.syncSurfaces]] as const) {
        expect(district.generationPacks?.[kind]).toBe(sync ? undefined : index ? explicitPack : originalPack)
        expect(resolveDistrictGenerationPack(district, kind, after.packId)).toBe(sync ? nextPack : index ? explicitPack : originalPack)
      }
      if (options.syncProps && options.syncBuildings && options.syncSurfaces) expect(Object.hasOwn(district, 'generationPacks')).toBe(false)
    }
    roundTrip(store, before)
    expect(store.undo()).toBe(true)
    expect(store.undo()).toBe(false)
  })

  it('supports consecutive changes with independently frozen categories and atomic undo/redo', () => {
    const store = new WorldStore(mixedWorld())
    const first = store.getSnapshot()
    expect(store.switchPack(nextPack, { syncProps: false, syncBuildings: false, syncSurfaces: true })).toBe(true)
    const second = store.getSnapshot()
    expect(store.switchPack('modern-urban', { syncProps: true, syncBuildings: false, syncSurfaces: false })).toBe(true)
    const third = store.getSnapshot()
    expect(third.props.every(item => item.packId === undefined && item.name === getPackPropLabel('modern-urban', item.category))).toBe(true)
    expect(third.rooms.map(item => item.packId)).toEqual(second.rooms.map(item => item.packId))
    expect(third.paths.every(item => item.packId === nextPack)).toBe(true)
    expect(third.districts![0].generationPacks).toEqual({ buildings: originalPack, surfaces: nextPack })
    expect(third.districts![1].generationPacks).toEqual({ buildings: explicitPack, surfaces: nextPack })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(second)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(first)
    expect(store.redo()).toBe(true)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(third)
  })

  it('translates catalog and legacy defaults using each previous effective theme while protecting authored names', () => {
    const doc = createBlankWorld({ theme: 'indoor' })
    const name = getPackPropLabel(originalPack, 'crate')
    const patches: Partial<PropV2>[] = [
      { name, nameOrigin: 'catalog' }, { name, nameOrigin: 'generated' }, { name, nameOrigin: 'custom' },
      { name }, { name: 'Keeper cargo' }, { packId: nextPack, name: getPackPropLabel(nextPack, 'crate') },
      { packId: nextPack, name: getPackPropLabel('modern-urban', 'crate') },
    ]
    doc.props = patches.map((patch, index) => ({ ...prop(ground, { x: 1000 + index * 500, y: 2000 }, patch), id: `named-${index}` }))
    const store = new WorldStore(doc)
    expect(store.switchPack(explicitPack)).toBe(true)
    const names = store.getSnapshot().props.map(item => item.name)
    const translated = getPackPropLabel(explicitPack, 'crate')
    expect(names).toEqual([translated, name, name, translated, 'Keeper cargo', translated, patches[6].name])
    expect(store.getSnapshot().props.map(item => item.nameOrigin)).toEqual(patches.map(item => item.nameOrigin))
  })

  it.each([true, false])('protects tokens and each custom asset binding with syncProps=%s', syncProps => {
    const doc = createBlankWorld({ theme: 'indoor' })
    doc.assets = { image: { id: 'image', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AQID' },
      model: { id: 'model', mimeType: 'model/gltf-binary', dataUrl: 'data:model/gltf-binary;base64,AQID' } }
    const patches: Partial<PropV2>[] = [{ token: { footprint: { mode: 'cells', columns: 1, rows: 1 } } },
      { modelAssetId: 'model', packId: explicitPack }, { textureAssetId: 'image' }, { sideTextureAssetId: 'image', packId: explicitPack }]
    doc.props = patches.map((patch, index) => ({ ...prop(ground, { x: 1000 + index * 1000, y: 2000 },
      { name: getPackPropLabel(originalPack, 'crate'), nameOrigin: 'catalog', ...patch }), id: `protected-${index}` }))
    const store = new WorldStore(doc), before = store.getSnapshot()
    expect(store.switchPack(nextPack, { syncProps })).toBe(true)
    expect(store.getSnapshot().props).toEqual(before.props)
    expect(store.getSnapshot().assets).toEqual(before.assets)
  })

  it.each(['props', 'rooms', 'walls', 'terrainAreas', 'paths'] as const)('rejects the complete migration when %s on a locked layer would change', key => {
    const doc = mixedWorld()
    doc.layers = [{ id: 'locked-theme', name: 'Locked', visible: true, locked: true, order: 0 }]
    ;(doc as unknown as Record<string, unknown>)[key] = doc[key].map((item, index) => index ? item : { ...item, layerId: 'locked-theme', packId: explicitPack })
    const store = new WorldStore(doc), before = store.getSnapshot()
    expect(store.switchPack(nextPack)).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.undo()).toBe(false)
  })

  it('allows unchanged locked entities and keeps no-op and invalid requests out of history', () => {
    const doc = createBlankWorld({ theme: 'indoor' })
    doc.layers = [{ id: 'locked-theme', name: 'Locked', visible: true, locked: true, order: 0 }]
    doc.props = [{ ...prop(ground, { x: 2000, y: 2000 }, { name: 'Private cargo', nameOrigin: 'custom', layerId: 'locked-theme' }), id: 'cargo' }]
    const store = new WorldStore(doc), before = store.getSnapshot()
    expect(store.switchPack('')).toBe(false)
    expect(store.switchPack('  ')).toBe(false)
    expect(store.switchPack(originalPack)).toBe(false)
    expect(store.undo()).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.switchPack(nextPack)).toBe(true)
    const after = store.getSnapshot()
    expect(store.switchPack(nextPack)).toBe(false)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.undo()).toBe(false)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(after)
  })

  it('retains the original setPackId behavior without rewriting any entity binding or name', () => {
    const store = new WorldStore(mixedWorld()), before = store.getSnapshot()
    expect(store.setPackId(nextPack)).toBe(true)
    for (const key of ['props', 'buildings', 'rooms', 'walls', 'terrainAreas', 'paths', 'districts'] as const) {
      expect(store.getSnapshot()[key]).toEqual(before[key])
    }
    roundTrip(store, before)
  })

  it('keeps imported appearance fields stable on a transform and still honours explicit clearing', () => {
    const doc = createBlankWorld()
    doc.props.push({ id: 'rock', name: '岩石', category: 'boulder', layer: 'object', visibility: 'public',
      floorId: doc.floors[0].id, positionMm: { x: 2000, y: 2000 }, rotationDeg: 0, elevationMm: 0,
      sizeMm: { width: 1000, depth: 1000, height: 700 }, tint: null, glow: null, modelVariant: null })
    const store = new WorldStore(doc), before = store.getSnapshot()
    const positionMm = { x: 2500, y: 2200 }
    expect(store.updateProp('rock', { positionMm })).toBe(true)
    const moved = store.getSnapshot().props.find(p => p.id === 'rock')!
    expect(moved).toEqual({ ...before.props.find(p => p.id === 'rock'), positionMm })
    expect(store.updateProp('rock', { tint: null, glow: null, modelVariant: null })).toBe(true)
    const cleared = store.getSnapshot().props.find(p => p.id === 'rock')!
    for (const key of ['tint', 'glow', 'modelVariant']) expect(Object.hasOwn(cleared, key)).toBe(false)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().props).toContainEqual(moved)
  })

  it('pins manual theme edits and removes nullable overrides from every editable entity kind', () => {
    const store = new WorldStore(mixedWorld())
    const doc = store.getSnapshot(), room = doc.rooms[0], item = doc.props[0], wall = doc.walls.find(item => item.roomIds.includes(room.id))!
    const edits = [() => store.updateProp(item.id, { packId: nextPack }), () => store.updateRoom(room.id, { packId: nextPack }),
      () => store.updateWall(wall.id, { packId: nextPack }), () => store.updateTerrainArea(doc.terrainAreas[0].id, { packId: nextPack })]
    for (const edit of edits) {
      expect(edit()).toBe(true)
      const members = store.getSnapshot().districts![0].members
      expect(members.find(member => member.entityId === (edit === edits[0] ? item.id : edit === edits[3] ? doc.terrainAreas[0].id : room.id))?.pinned).toBe(true)
      expect(store.undo()).toBe(true)
      expect(store.getSnapshot()).toBe(doc)
    }
    expect(store.updateProp(item.id, { packId: nextPack })).toBe(true)
    expect(store.updateProp(item.id, { packId: null, name: 'Hand named' })).toBe(true)
    expect(store.getSnapshot().props[0].nameOrigin).toBe('custom')
    expect(Object.hasOwn(store.getSnapshot().props[0], 'packId')).toBe(false)
    expect(store.updateProp(item.id, { name: 'Generator name', nameOrigin: 'generated' })).toBe(true)
    expect(store.getSnapshot().props[0].nameOrigin).toBe('generated')
    for (const [update, id, key] of [[store.updateRoom.bind(store), room.id, 'rooms'], [store.updateWall.bind(store), wall.id, 'walls'],
      [store.updateTerrainArea.bind(store), doc.terrainAreas[0].id, 'terrainAreas'], [store.updatePath.bind(store), doc.paths[0].id, 'paths']] as const) {
      expect(update(id, { packId: nextPack })).toBe(true)
      expect(update(id, { packId: null })).toBe(true)
      expect(Object.hasOwn(store.getSnapshot()[key].find(entity => entity.id === id)!, 'packId')).toBe(false)
    }
  })

  it('cascades a building theme atomically to its units and exclusive walls while leaving party walls neutral', () => {
    const store = new WorldStore(createBlankWorld({ theme: 'indoor' }))
    const first = required(store.addRoom({ floorId: ground, polygonMm: rect(1000, 1000, 5000, 5000), packId: explicitPack }))
    const second = required(store.addRoom({ floorId: ground, polygonMm: rect(5000, 1000, 9000, 5000), packId: nextPack }))
    const before = store.getSnapshot(), shared = required(before.walls.find(wall => wall.roomIds.length === 2))
    expect(store.setBuildingPackId(first.buildingId, 'modern-urban')).toBe(true)
    expect(store.getSnapshot().buildings[0].packId).toBe('modern-urban')
    expect(store.getSnapshot().rooms.every(room => room.packId === 'modern-urban')).toBe(true)
    expect(store.getSnapshot().walls.filter(wall => wall.roomIds.length === 1).every(wall => wall.packId === 'modern-urban')).toBe(true)
    expect(store.getSnapshot().walls.find(wall => wall.id === shared.id)).toEqual(shared)
    roundTrip(store, before)
    expect(store.setBuildingPackId(first.buildingId, explicitPack, 'unit', second.roomId)).toBe(true)
    expect(store.getSnapshot().rooms.find(room => room.id === first.roomId)?.packId).toBe('modern-urban')
    expect(store.getSnapshot().rooms.find(room => room.id === second.roomId)?.packId).toBe(explicitPack)
    expect(store.setBuildingPackId(first.buildingId, null)).toBe(true)
    expect(store.getSnapshot().rooms.every(room => !Object.hasOwn(room, 'packId'))).toBe(true)
    expect(Object.hasOwn(store.getSnapshot().buildings[0], 'packId')).toBe(false)
  })
})

describe('integer-millimetre geometry and wall topology', () => {
  it('projects onto the segment including diagonals, endpoints and a zero-length segment', () => {
    const a = { x: 0, y: 0 }
    const b = { x: 3, y: 4 }
    expect(wallLengthMm({ startMm: a, endMm: b })).toBe(5)
    const hit = distancePointToSegmentMm({ x: 3, y: 0 }, a, b)
    expect(hit.distMm).toBeCloseTo(2.4)
    expect(hit.offsetMm).toBeCloseTo(1.8)
    expect(hit.projectedMm).toEqual({ x: 1, y: 1 })
    expect(distancePointToSegmentMm({ x: 3, y: 5 }, a, b)).toEqual({ distMm: 1, offsetMm: 5, projectedMm: b })
    expect(distancePointToSegmentMm(b, a, a)).toEqual({ distMm: 5, offsetMm: 0, projectedMm: a })
  })

  it.each([0, 40])('reuses one shared wall for a reversed edge drawn %s mm from the wall', offset => {
    const original = createBlankWorld()
    const ring = [...rect(0.2, 0.2, 4000.2, 5000.2), { x: 0.4, y: 0.3 }]
    const left = addRoomWithSharedWalls(original, { floorId: ground, name: 'West', polygonMm: ring })
    const existing = required(verticalWalls(left.doc, 4000)[0])
    const right = addRoomWithSharedWalls(left.doc, {
      floorId: ground, name: 'East', polygonMm: rect(4000 + offset, 0, 7500, 5000),
    })
    expect(original.rooms).toEqual([])
    expect(ring.at(-1)).toEqual({ x: 0.4, y: 0.3 })
    expect(left.doc.rooms[0].polygonMm).toEqual(rect(0, 0, 4000, 5000))
    expect(right.doc.rooms[1].polygonMm).toEqual(rect(4000, 0, 7500, 5000))
    expect(right.buildingId).toBe(left.buildingId)
    expect(right.doc.walls).toHaveLength(7)
    expect(verticalWalls(right.doc, 4000)).toEqual([{ ...existing, roomIds: [left.roomId, right.roomId] }])
  })

  it('keeps parallel room edges outside the tolerance and overlapping edges on another floor independent', () => {
    const store = new WorldStore(createBlankWorld())
    const first = required(store.addRoom({ floorId: ground, polygonMm: rect(0, 0, 4000, 5000) }))
    const distant = required(store.addRoom({ floorId: ground, polygonMm: rect(4041, 0, 7500, 5000) }))
    const upper = required(store.addFloor({ name: 'Upper' }))
    const upperRoom = required(store.addRoom({ floorId: upper, polygonMm: rect(0, 0, 4000, 5000) }))
    const doc = store.getSnapshot()
    expect(new Set([first.buildingId, distant.buildingId, upperRoom.buildingId]).size).toBe(3)
    expect(doc.walls).toHaveLength(12)
    expect(doc.walls.filter(wall => wall.floorId === upper && wall.elevationMm === 3000)).toHaveLength(4)
  })

  it('keeps openings on all three pieces of a partially shared wall and rebases their offsets', () => {
    const store = new WorldStore(createBlankWorld())
    const left = required(store.addRoom({ floorId: ground, polygonMm: rect(0, 0, 6000, 10000) }))
    const wall = required(verticalWalls(store.getSnapshot(), 6000)[0])
    const early = required(store.addOpening(wall.id, { kind: 'door', centerOffsetMm: 1700, widthMm: 780 }))
    const middle = required(store.addOpening(wall.id, {
      kind: 'door', centerOffsetMm: 5600, widthMm: 960, secret: true, locked: true, state: 'open',
    }))
    const late = required(store.addOpening(wall.id, { kind: 'window', centerOffsetMm: 8500, widthMm: 800, sillMm: 1100 }))
    const before = store.getSnapshot()
    const right = required(store.addRoom({ floorId: ground, polygonMm: rect(6000, 3000, 9000, 7500) }))
    const after = store.getSnapshot()
    const pieces = verticalWalls(after, 6000)
    expect(pieces.map(piece => [piece.startMm.y, piece.endMm.y, piece.roomIds])).toEqual([
      [0, 3000, [left.roomId]], [3000, 7500, [left.roomId, right.roomId]], [7500, 10000, [left.roomId]],
    ])
    expect(pieces[0].id).toBe(wall.id)
    expect(new Set(pieces.map(piece => piece.id)).size).toBe(3)
    expect(pieces[0].openings[0]).toMatchObject({ id: early, wallId: wall.id, centerOffsetMm: 1700 })
    expect(pieces[1].openings[0]).toMatchObject({
      id: middle, wallId: pieces[1].id, centerOffsetMm: 2600, widthMm: 960, secret: true, locked: true, state: 'open',
    })
    expect(pieces[2].openings[0]).toMatchObject({ id: late, wallId: pieces[2].id, centerOffsetMm: 1000, sillMm: 1100 })
    expect(parseWorldBlueprint(after)).toEqual(after)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(after)
  })

  it('builds the uncovered ends of a new edge extending past an existing wall', () => {
    const left = addRoomWithSharedWalls(createBlankWorld(), { floorId: ground, polygonMm: rect(0, 3000, 6000, 7000) })
    const shared = verticalWalls(left.doc, 6000)[0]
    const right = addRoomWithSharedWalls(left.doc, { floorId: ground, polygonMm: rect(6000, 1000, 9000, 9000) })
    expect(verticalWalls(right.doc, 6000).map(wall => [Math.min(wall.startMm.y, wall.endMm.y), wallLengthMm(wall), wall.roomIds]))
      .toEqual([[1000, 2000, [right.roomId]], [3000, 4000, [left.roomId, right.roomId]], [7000, 2000, [right.roomId]]])
    expect(verticalWalls(right.doc, 6000)[1].id).toBe(shared.id)
  })

  it('can share multiple existing wall segments along one edge', () => {
    const store = new WorldStore(createBlankWorld())
    const north = required(store.addRoom({ floorId: ground, polygonMm: rect(0, 0, 4000, 3000) }))
    const south = required(store.addRoom({ floorId: ground, polygonMm: rect(0, 3000, 4000, 7000) }))
    const previous = verticalWalls(store.getSnapshot(), 4000)
    const east = required(store.addRoom({ floorId: ground, polygonMm: rect(4000, 1500, 7500, 6000) }))
    const walls = verticalWalls(store.getSnapshot(), 4000)
    expect(walls.map(wall => [wall.startMm.y, wall.endMm.y, wall.roomIds])).toEqual([
      [0, 1500, [north.roomId]], [1500, 3000, [north.roomId, east.roomId]],
      [3000, 6000, [south.roomId, east.roomId]], [6000, 7000, [south.roomId]],
    ])
    expect(walls[0].id).toBe(previous[0].id)
    expect(walls[2].id).toBe(previous[1].id)
    expect(east.buildingId).toBe(north.buildingId)
  })

  it('rebases split diagonal openings along the wall rather than on a coordinate axis', () => {
    const store = new WorldStore(createBlankWorld())
    const a = { x: 0, y: 0 }
    const b = { x: 6000, y: 6000 }
    const first = required(store.addRoom({ floorId: ground, polygonMm: [a, b, { x: 0, y: 8000 }] }))
    const diagonal = store.getSnapshot().walls[0]
    const door = required(store.addOpening(diagonal.id, { kind: 'door', centerOffsetMm: 5300 }))
    const start = { x: 2000, y: 2000 }
    const end = { x: 5000, y: 5000 }
    const second = required(store.addRoom({ floorId: ground, polygonMm: [end, start, { x: 6500, y: 2500 }] }))
    const shared = required(store.getSnapshot().walls.find(wall => wall.roomIds.length === 2))
    expect(shared).toMatchObject({ startMm: start, endMm: end, roomIds: [first.roomId, second.roomId] })
    expect(shared.openings[0]).toMatchObject({ id: door, wallId: shared.id, widthMm: 900 })
    expect(shared.openings[0].centerOffsetMm).toBeCloseTo(5300 - Math.hypot(start.x, start.y))
  })

  it('rejects a split through an opening and a degenerate polygon as atomic failures', () => {
    const store = new WorldStore(createBlankWorld())
    required(store.addRoom({ floorId: ground, polygonMm: rect(0, 0, 4000, 7000) }))
    const wall = verticalWalls(store.getSnapshot(), 4000)[0]
    required(store.addOpening(wall.id, { kind: 'door', centerOffsetMm: 3000 }))
    expect(store.setName('Undo this')).toBe(true)
    expect(store.undo()).toBe(true)
    const before = store.getSnapshot()
    const listener = vi.fn()
    store.subscribe(listener)
    expect(store.addRoom({ floorId: ground, polygonMm: rect(4000, 3000, 7500, 6000) })).toBeNull()
    expect(store.addRoom({ floorId: ground, polygonMm: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 2000, y: 0 }] })).toBeNull()
    expect(store.addRoom({ floorId: ground, polygonMm: [
      { x: 0, y: 8000 }, { x: 4000, y: 8000 }, { x: 2000, y: 8000 }, { x: 4000, y: 12000 }, { x: 0, y: 12000 },
    ] })).toBeNull()
    expect(store.getSnapshot()).toBe(before)
    expect(store.canRedo()).toBe(true)
    expect(listener).not.toHaveBeenCalled()
  })

  it('merges buildings bridged by a room and preserves the established roof', () => {
    const store = new WorldStore(createBlankWorld())
    const west = required(store.addRoom({ floorId: ground, polygonMm: rect(0, 0, 3000, 4500), wallStyle: 'timber-cabin' }))
    const east = required(store.addRoom({ floorId: ground, polygonMm: rect(6000, 0, 9000, 4500), wallStyle: 'ruins-stone' }))
    const freeWall = required(store.addWall({ floorId: ground, startMm: { x: 1000, y: 6000 }, endMm: { x: 3500, y: 6000 } }))
    expect(store.getSnapshot().buildings.map(building => building.roof.style)).toEqual(['gable', 'flat'])
    expect(store.updateBuildingRoof(west.buildingId, { style: 'hip', material: 'slate', pitchDeg: 28 })).toBe(true)
    const bridge = required(store.addRoom({ floorId: ground, polygonMm: rect(3000, 0, 6000, 4500) }))
    const merged = store.getSnapshot()
    expect(bridge.buildingId).toBe(west.buildingId)
    expect(merged.buildings).toHaveLength(1)
    expect(merged.buildings[0]).toMatchObject({
      id: west.buildingId, roomIds: [west.roomId, east.roomId, bridge.roomId], roof: { style: 'hip', material: 'slate', pitchDeg: 28 },
    })
    expect(merged.rooms.every(room => room.buildingId === west.buildingId)).toBe(true)
    expect(merged.walls.filter(wall => wall.roomIds.length === 2)).toHaveLength(2)
    expect(merged.walls.filter(wall => wall.id !== freeWall).every(wall => wall.buildingId === west.buildingId)).toBe(true)
    expect(store.updateBuildingWallStyle(west.buildingId, 'plaster-timber')).toBe(true)
    const restyled = store.getSnapshot()
    expect(restyled.buildings[0].wallStyle).toBe('plaster-timber')
    expect(restyled.walls.filter(wall => wall.buildingId === west.buildingId).every(wall => wall.style === 'plaster-timber')).toBe(true)
    expect(restyled.walls.find(wall => wall.id === freeWall)?.style).toBe('tavern-masonry')
    expect(restyled.buildings[0].roof).toEqual(merged.buildings[0].roof)
  })

  it('deletes the room and its exclusive walls while retaining the neighbor wall and detaching occupants', () => {
    const store = new WorldStore(createBlankWorld())
    const left = required(store.addRoom({ floorId: ground, polygonMm: rect(0, 0, 4000, 5000) }))
    const right = required(store.addRoom({ floorId: ground, polygonMm: rect(4000, 0, 8500, 5000) }))
    const shared = verticalWalls(store.getSnapshot(), 4000)[0]
    const opening = required(store.addOpening(shared.id, { kind: 'door', centerOffsetMm: 1800 }))
    required(store.addProp(prop(ground, { x: 6000, y: 2000 }, { roomId: right.roomId })))
    required(store.addLight(light(ground, { x: 6000, y: 3000 }, { roomId: right.roomId })))
    expect(store.deleteRoom(right.roomId)).toBe(true)
    const remaining = store.getSnapshot()
    expect(remaining.rooms.map(room => room.id)).toEqual([left.roomId])
    expect(remaining.buildings[0].roomIds).toEqual([left.roomId])
    expect(remaining.walls).toHaveLength(4)
    expect(remaining.walls.find(wall => wall.id === shared.id)).toMatchObject({
      roomIds: [left.roomId], openings: [{ id: opening, wallId: shared.id }],
    })
    expect(remaining.props[0].roomId).toBeUndefined()
    expect(remaining.lights[0].roomId).toBeUndefined()
    expect(store.deleteRoom(right.roomId)).toBe(false)
    expect(store.deleteRoom(left.roomId)).toBe(true)
    expect(store.getSnapshot()).toMatchObject({ rooms: [], walls: [], buildings: [] })
  })
})

describe('opening placement and player privacy', () => {
  it('clamps openings into free spans, supports editing one in place, and refuses an overfull wall', () => {
    const store = new WorldStore(createBlankWorld())
    const wallId = required(store.addWall({ floorId: ground, startMm: { x: 0, y: 0 }, endMm: { x: 2200, y: 0 } }))
    const door = required(store.addOpening(wallId, { kind: 'door', centerOffsetMm: -100, widthMm: 900 }))
    const window = required(store.addOpening(wallId, { kind: 'window', centerOffsetMm: 600, widthMm: 900 }))
    const wall = store.getSnapshot().walls[0]
    expect(wall.openings.map(opening => opening.centerOffsetMm)).toEqual([500, 1400])
    expect(clampOpeningOnWall(wall, 500, 900, door)).toEqual({ centerOffsetMm: 500, widthMm: 900 })
    expect(clampOpeningOnWall(wall, 500, 900)).toBeNull()
    expect(store.addOpening(wallId, { kind: 'door', centerOffsetMm: 500, widthMm: 400 })).toBeNull()
    expect(store.updateOpening(wallId, door, { widthMm: 850, locked: true })).toBe(true)
    expect(store.toggleOpeningState(wallId, door)).toBe(false)
    expect(store.updateOpening(wallId, door, { widthMm: 1000 })).toBe(false)
    expect(store.updateOpening(wallId, window, { heightMm: -400 })).toBe(false)
    expect(store.deleteOpening(wallId, window)).toBe(true)
    expect(store.updateOpening(wallId, door, { widthMm: 1000, state: 'open' })).toBe(true)
    expect(store.getSnapshot().walls[0].openings[0]).toMatchObject({ id: door, centerOffsetMm: 550, state: 'open' })
    expect(store.deleteOpening(wallId, window)).toBe(false)
    expect(clampOpeningOnWall({ ...wall, endMm: { x: 1501, y: 0 }, openings: [] }, 1000, 2000)).toEqual({
      centerOffsetMm: 750.5, widthMm: 1401,
    })
  })

  it('derives player masks without passing through GM room, opening, occupant, note, or asset data', () => {
    const store = new WorldStore(createBlankWorld())
    const vault = required(store.addRoom({ floorId: ground, name: 'Hidden reactor', polygonMm: rect(4000, 0, 8000, 4000), visibility: 'gm' }))
    expect(store.updateBuildingRoof(vault.buildingId, { hasChimney: true, chimneyPositionMm: { x: 5000, y: 2000 } })).toBe(true)
    const lobby = required(store.addRoom({ floorId: ground, name: 'Public lobby', polygonMm: rect(0, 0, 4000, 4000) }))
    const shared = verticalWalls(store.getSnapshot(), 4000)[0]
    const door = required(store.addOpening(shared.id, { kind: 'door', centerOffsetMm: 2000, widthMm: 650, secret: true }))
    const mask = required(store.addPrivacyMask({ floorId: ground, polygonMm: rect(2500, 0, 8100, 4000) }))
    const privateAsset = { ...image, id: 'reactor-blueprint-image' }
    const occupant = required(store.addProp(prop(ground, { x: 5500, y: 2000 }, { roomId: vault.roomId }), privateAsset))
    const lamp = required(store.addLight(light(ground, { x: 5600, y: 2000 })))
    const note = required(store.addNote({
      floorId: ground, positionMm: { x: 6500, y: 2300 }, title: 'Reactor sequence', text: 'Pink before green', kind: 'clue', visibility: 'gm',
    }))
    const doc = store.getSnapshot()
    const gm = filterWorldForAudience(doc, 'gm')
    const player = filterWorldForAudience(doc, 'player')
    expect(gm.rooms).toHaveLength(2)
    expect(gm.walls.find(wall => wall.id === shared.id)?.openings[0].id).toBe(door)
    expect(gm.assets[privateAsset.id]).toEqual(privateAsset)
    expect(player.rooms.map(room => room.id)).toEqual([lobby.roomId])
    expect(player.buildings[0]).toMatchObject({ id: lobby.buildingId, roomIds: [lobby.roomId] })
    expect(player.buildings[0].roof.chimneyPositionMm).toBeUndefined()
    expect(player.walls).toHaveLength(4)
    expect(player.walls.find(wall => wall.id === shared.id)).toMatchObject({ roomIds: [lobby.roomId], openings: [] })
    expect(player).toMatchObject({ props: [], lights: [], notes: [], assets: {} })
    const masked = (point: PointMm) => player.privacyMasks.some(shape => pointInPolygonMm(point, shape.outerMm)
      && shape.holesMm.every(hole => !pointInPolygonMm(point, hole)))
    expect(masked({ x: 5500, y: 2000 })).toBe(true)
    expect(masked({ x: 3500, y: 2000 })).toBe(false)
    const playerJson = JSON.stringify(player)
    for (const privateValue of [vault.roomId, vault.buildingId, door, mask, occupant, lamp, note, privateAsset.id, 'Hidden reactor', 'Pink before green']) {
      expect(playerJson).not.toContain(JSON.stringify(privateValue))
    }
    expect(computeClearanceWarnings(gm).some(warning => warning.reason === 'narrow-door')).toBe(true)
    expect(computeClearanceWarnings(player)).toEqual([])
    expect(store.deleteRoom(vault.roomId)).toBe(true)
    expect(store.getSnapshot().props[0]).toMatchObject({ visibility: 'gm' })
    expect(store.getSnapshot().props[0].roomId).toBeUndefined()
    expect(filterWorldForAudience(store.getSnapshot(), 'player')).toMatchObject({ props: [], lights: [], assets: {} })
  })

  it('checks the door height against signs, floor paint and scaled objects on raised ground', () => {
    const store = new WorldStore(createBlankWorld())
    const wall = required(store.addWall({ floorId: ground, startMm: { x: 0, y: 0 }, endMm: { x: 6000, y: 0 } }))
    const door = required(store.addOpening(wall, { kind: 'door', centerOffsetMm: 2000, widthMm: 1000, heightMm: 2100 }))
    const near = { x: 2000, y: 400 }
    required(store.addProp(prop(ground, near, { elevationMm: 2100 })))
    required(store.addProp(prop(ground, near, { volumeKind: 'flat' })))
    const low = required(store.addProp(prop(ground, near, { elevationMm: 2099 })))
    const tall = required(store.addProp(prop(ground, near, { scale: 2 })))
    const view = filterWorldForAudience(store.getSnapshot(), 'player')
    expect(computeClearanceWarnings(view).map(w => w.id)).toEqual([`${door}:${low}:swing`, `${door}:${tall}:swing`])
    const raised = { ...view, terrainAreas: [{ id: 'landing', kind: 'ground' as const, floorId: ground, polygonMm: rect(500, 0, 3500, 1000),
      priority: 10, elevationMm: 500, material: 'stone-floor' as const, visibility: 'public' as const }],
      walls: view.walls.map(w => ({ ...w, elevationMm: 1400 })) }
    expect(computeClearanceWarnings(raised).map(w => w.id)).toEqual(raised.props.filter(p => p.volumeKind !== 'flat').map(p => `${door}:${p.id}:swing`))
  })

  it('reports narrow doors and encroaching scaled and rotated footprints without affecting history', () => {
    const store = new WorldStore(createBlankWorld())
    const wall = required(store.addWall({ floorId: ground, startMm: { x: 0, y: 0 }, endMm: { x: 6000, y: 0 } }))
    const opening = required(store.addOpening(wall, { kind: 'door', centerOffsetMm: 2000, widthMm: 700 }))
    required(store.addOpening(wall, { kind: 'window', centerOffsetMm: 5000, widthMm: 500 }))
    const near = required(store.addProp(prop(ground, { x: 2000, y: 900 }, {
      sizeMm: { width: 700, depth: 160, height: 1000 }, rotationDeg: 90, scale: 1.2,
    })))
    required(store.addProp(prop(ground, { x: 2000, y: 1600 })))
    required(store.addProp(prop(ground, { x: 5000, y: 450 })))
    const before = store.getSnapshot()
    const view = filterWorldForAudience(before, 'gm')
    const warnings = computeClearanceWarnings(view)
    expect(warnings).toEqual([
      { id: `${opening}:width`, positionMm: { x: 2000, y: 0 }, measuredMm: 700, requiredMm: 850, reason: 'narrow-door' },
      { id: `${opening}:${near}:swing`, positionMm: { x: 2000, y: 0 }, measuredMm: 480, requiredMm: 600, reason: 'prop-in-door-swing' },
    ])
    expect(computeClearanceWarnings(view, 650)).toEqual([warnings[1]])
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(true)
  })
})

describe('atomic world editing', () => {
  it('shares only validated immutable props and checks new rows and document relations on each edit', () => {
    const store = new WorldStore(createBlankWorld())
    const a = required(store.addProp(prop(ground, { x: 1200, y: 1300 })))
    const before = store.getSnapshot()
    const input = prop(ground, { x: 2200, y: 2300 })
    required(store.addProp(input))
    const after = store.getSnapshot()
    expect(after.props[0]).toBe(before.props[0])
    expect(Object.isFrozen(after.props[0].positionMm)).toBe(true)
    input.positionMm.x += 1000
    expect(after.props[1].positionMm.x).toBe(2200)
    roundTrip(store, before)
    expect(store.addProp({ ...input, id: a })).toBeNull()
    expect(store.addProp({ ...input, sizeMm: { ...input.sizeMm, width: -1 } })).toBeNull()
    expect(store.addProp({ ...input, positionMm: { x: 0.5, y: 1 } })).toBeNull()
    expect(store.addProp({ ...input, extras: JSON.parse('{"constructor":1}') })).toBeNull()
    expect(store.getSnapshot()).toBe(after)
    expect(store.replaceDocument({ ...after, props: [{ ...after.props[0], scale: -1 }] })).toBe(false)
    expect(store.getSnapshot()).toBe(after)
  })

  it('round-trips multi-floor terrain, bridge, wall, prop, light, note, mask, and asset edits through history', () => {
    const store = new WorldStore(createBlankWorld())
    const snapshots = [store.getSnapshot()]
    store.subscribe(doc => snapshots.push(doc))
    expect(store.setName('Station')).toBe(true)
    expect(store.setPackId('cyberpunk-industrial')).toBe(true)
    const upper = required(store.addFloor({ name: 'Upper', elevationMm: 3400, boundsMm: { x: 0, y: 0, width: 10000, height: 8000 } }))
    expect(store.renameFloor(upper, 'Service Level')).toBe(true)
    const room = required(store.addRoom({ floorId: upper, polygonMm: rect(800, 800, 4600, 4200) }))
    expect(store.updateRoom(room.roomId, { name: 'Mezzanine', floorMaterial: 'stone-floor', elevationMm: 3500 })).toBe(true)
    const wall = required(store.addWall({ floorId: upper, startMm: { x: 600, y: 600 }, endMm: { x: 5000, y: 600 } }))
    expect(store.updateWall(wall, { heightMm: 2900, blocksSight: false })).toBe(true)
    required(store.addOpening(wall, { kind: 'door', centerOffsetMm: 1300 }))
    const water = required(store.addTerrainArea({
      id: 'water', floorId: upper, kind: 'water', polygonMm: rect(1000, 5400, 8000, 6800),
      elevationMm: 3100, priority: 1, material: 'water-stream', visibility: 'public',
    }))
    expect(store.updateTerrainArea(water, { priority: 2 })).toBe(true)
    const bridge = required(store.addPath({
      floorId: upper, kind: 'bridge', centerlineMm: [{ x: 3500, y: 5000 }, { x: 3500, y: 7200 }],
      widthMm: 1500, elevationMm: 3450, material: 'bridge-timber', visibility: 'public',
    }))
    expect(store.updatePath(bridge, { widthMm: 1700 })).toBe(true)
    const placed = required(store.addProp(prop(upper, { x: 1800, y: 2100 }, { roomId: room.roomId }), image))
    const copy = required(store.duplicateProp(placed, { x: 500, y: -300 }))
    expect(copy).not.toBe(placed)
    expect(store.getSnapshot().props[1]).toMatchObject({ id: copy, textureAssetId: image.id, positionMm: { x: 2300, y: 1800 } })
    expect(store.deleteProp(copy)).toBe(true)
    expect(store.getSnapshot().assets[image.id]).toEqual(image)
    expect(store.upsertAsset({ ...image, pixelWidth: 4 })).toBe(true)
    expect(store.upsertAsset({ ...image, pixelWidth: 4 })).toBe(false)
    const lamp = required(store.addLight(light(upper, { x: 2700, y: 1800 }, { roomId: room.roomId })))
    expect(store.updateLight(lamp, { intensity: 3 })).toBe(true)
    const mask = required(store.addPrivacyMask({ floorId: upper, polygonMm: rect(800, 800, 3500, 3500), preservePublicRooms: false }))
    const note = required(store.addNote({ floorId: upper, positionMm: { x: 2200, y: 1600 }, text: 'Supply access', kind: 'label', visibility: 'public' }))
    expect(store.updateNote(note, { text: 'Service access' })).toBe(true)
    expect(store.deleteWall(wall)).toBe(true)
    expect(store.deleteTerrainArea(water)).toBe(true)
    expect(store.deletePath(bridge)).toBe(true)
    expect(store.deleteLight(lamp)).toBe(true)
    expect(store.deletePrivacyMask(mask)).toBe(true)
    expect(store.deleteNote(note)).toBe(true)

    expect(store.deleteFloor(upper)).toBe(true)
    const final = store.getSnapshot()
    expect(final).toMatchObject({ rooms: [], buildings: [], walls: [], props: [], paths: [], lights: [], notes: [], privacyMasks: [] })
    expect(final.terrainAreas).toHaveLength(1)
    expect(final.assets[image.id].pixelWidth).toBe(4)
    expect(store.deleteFloor(ground)).toBe(false)
    const replacement = createCyberpunkHubStarter()
    expect(store.replaceDocument(replacement)).toBe(true)
    expect(store.getSnapshot()).toEqual(replacement)
    expect(store.replaceDocument(replacement)).toBe(false)

    const edits = [...snapshots]
    expect(new Set(edits).size).toBe(edits.length)
    expect(edits).toHaveLength(31)
    for (const snapshot of edits.slice(0, -1).reverse()) {
      expect(store.undo()).toBe(true)
      expect(store.getSnapshot()).toBe(snapshot)
    }
    expect(store.undo()).toBe(false)
    for (const snapshot of edits.slice(1)) {
      expect(store.redo()).toBe(true)
      expect(store.getSnapshot()).toBe(snapshot)
    }
    expect(store.redo()).toBe(false)
  })

  it.each(['stairs', 'ramp'] as const)('round-trips %s elevations and railings through blueprint validation and history', kind => {
    const store = new WorldStore(createBlankWorld())
    const initial = store.getSnapshot()
    const path = { floorId: ground, kind, centerlineMm: [{ x: 0, y: 0 }, { x: 1600, y: 0 }, { x: 1600, y: 800 }],
      widthMm: 950, elevationMm: -200, fromElevationMm: -200, toElevationMm: 1060, stepCount: 7, railing: false,
      material: 'stone-floor' as const, visibility: 'public' as const }
    const id = required(store.addPath(path))
    const created = store.getSnapshot()
    expect(created.paths).toContainEqual({ ...path, id })
    expect(store.updatePath(id, { fromElevationMm: 1200, toElevationMm: -480, stepCount: 10, railing: true })).toBe(true)
    const edited = store.getSnapshot()
    expect(parseWorldBlueprint(JSON.stringify(edited)).paths[0]).toEqual({ ...path, id, fromElevationMm: 1200,
      toElevationMm: -480, stepCount: 10, railing: true })
    for (const invalid of [{ stepCount: 1 }, { stepCount: 65 }, { stepCount: 3.5 }, { toElevationMm: 12.5 }]) {
      expect(store.updatePath(id, invalid)).toBe(false)
    }
    expect(store.getSnapshot()).toBe(edited)
    for (const previous of [created, initial]) {
      expect(store.undo()).toBe(true)
      expect(store.getSnapshot()).toBe(previous)
    }
    for (const next of [created, edited]) {
      expect(store.redo()).toBe(true)
      expect(store.getSnapshot()).toBe(next)
    }
  })

  it('rejects unsafe input and invalid references without changing the snapshot or claiming an ID', () => {
    const store = new WorldStore(createBlankWorld())
    const before = store.getSnapshot()
    const listener = vi.fn()
    store.subscribe(listener)
    expect(store.setPackId('')).toBe(false)
    expect(store.addFloor({ name: 'Bad', elevationMm: 1.5 })).toBeNull()
    expect(store.addLight(light('unknown', { x: 0, y: 0 }))).toBeNull()
    expect(store.addProp(prop(ground, { x: 0, y: 0 }, { roomId: 'unknown' }), image)).toBeNull()
    expect(store.upsertAsset({ id: 'unsafe', mimeType: 'image/png', dataUrl: 'https://example.invalid/not-embedded.png' })).toBe(false)
    const accessor = vi.fn(() => ground)
    const mask = { floorId: ground, polygonMm: rect(0, 0, 4000, 4000) }
    Object.defineProperty(mask, 'floorId', { get: accessor })
    expect(store.addPrivacyMask(mask)).toBeNull()
    expect(accessor).not.toHaveBeenCalled()
    expect(store.replaceDocument({ ...before, floors: [] })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
    expect(listener).not.toHaveBeenCalled()

    const id = required(store.addProp(prop(ground, { x: 0, y: 0 }), image))
    expect(store.addProp({ ...prop(ground, { x: 100, y: 0 }), id })).toBeNull()
    expect(store.addProp(prop(ground, { x: 100, y: 0 }), { ...image, pixelWidth: 3 })).toBeNull()
    const firstCopy = required(store.duplicateProp(id))
    expect(store.undo()).toBe(true)
    const secondCopy = required(store.duplicateProp(id))
    expect(secondCopy).not.toBe(firstCopy)
    expect(store.canRedo()).toBe(false)
    expect(Object.isFrozen(store.getSnapshot().props[0].positionMm)).toBe(true)
  })
})

describe('room reshaping and shared walls', () => {
  it('reshapes a detached room into an L and keeps its roof, surviving wall finish and window hardware', () => {
    const { doc, roomId, buildingId } = addRoomWithSharedWalls(createBlankWorld(), { floorId: ground, name: 'Workshop', purpose: 'repairs',
      polygonMm: rect(1000, 1000, 8000, 7000), floorMaterial: 'stone-floor', elevationMm: 120, wallStyle: 'timber-cabin' })
    doc.buildings[0].name = 'Potters Guild'
    const store = new WorldStore(doc)
    const roof = { style: 'hip', material: 'slate', overhangMm: 620, pitchDeg: 27, ridgeAxis: 'y',
      hasChimney: true, chimneyPositionMm: { x: 4600, y: 2400 } } as const
    expect(store.updateBuildingRoof(buildingId, roof)).toBe(true)
    const top = required(store.getSnapshot().walls.find(wall => wall.startMm.y === 1000 && wall.endMm.y === 1000))
    const finish = { style: 'plaster-timber', thicknessMm: 315, heightMm: 3450, blocksSight: false, blocksMovement: false } as const
    expect(store.updateWall(top.id, finish)).toBe(true)
    const layerId = required(store.addLayer('Workshop'))
    expect(store.setEntityLayer({ kind: 'room', id: roomId }, layerId)).toBe(true)
    expect(store.setEntityLayer({ kind: 'wall', id: top.id }, layerId)).toBe(true)
    const window = required(store.addOpening(top.id, { kind: 'window', centerOffsetMm: 4350, widthMm: 1040,
      sillMm: 1110, heightMm: 940, state: 'open', locked: true, secret: true }))
    expect(store.updateOpening(top.id, window, { revealed: true })).toBe(true)
    const lostDoor = required(store.addOpening(top.id, { kind: 'door', centerOffsetMm: 800, widthMm: 700 }))
    const before = store.getSnapshot()
    const polygonMm = [{ x: 3000, y: 1000 }, { x: 8000, y: 1000 }, { x: 8000, y: 3500 },
      { x: 5000, y: 3500 }, { x: 5000, y: 7000 }, { x: 3000, y: 7000 }]

    expect(store.reshapeRoom(roomId, polygonMm)).toBe(true)
    const after = store.getSnapshot()
    expect(after.buildings).toEqual([{ ...before.buildings[0], id: buildingId, name: 'Potters Guild', roof }])
    expect(after.rooms).toEqual([{ ...before.rooms[0], polygonMm }])
    expect(after.walls).toHaveLength(polygonMm.length)
    const edges = after.walls.map(wall => [wall.startMm, wall.endMm])
    for (const [i, point] of polygonMm.entries()) {
      expect(edges).toContainEqual(expect.arrayContaining([point, polygonMm[(i + 1) % polygonMm.length]]))
    }
    for (const wall of after.walls) expect(wall).toMatchObject({ buildingId, roomIds: [roomId] })
    const retained = expectOpeningAt(after, window, { x: 5350, y: 1000 })
    expect(retained.wall).toMatchObject({ ...finish, layerId, elevationMm: 120 })
    expect(retained.opening).toMatchObject({ kind: 'window', widthMm: 1040, sillMm: 1110, heightMm: 940,
      state: 'open', locked: true, secret: true, revealed: true })
    expect(after.walls.flatMap(wall => wall.openings).map(opening => opening.id)).not.toContain(lostDoor)
    roundTrip(store, before)
  })

  it('reshapes an octagon beside a locked diagonal, then translates both exclusive openings when unlocked', () => {
    const store = new WorldStore(createBlankWorld())
    const ring = [{ x: 2000, y: 1000 }, { x: 6000, y: 1000 }, { x: 7200, y: 2600 }, { x: 7200, y: 5000 },
      { x: 6000, y: 6600 }, { x: 2000, y: 6600 }, { x: 1000, y: 5000 }, { x: 1000, y: 2600 }]
    const { roomId, buildingId } = required(store.addRoom({ floorId: ground, polygonMm: ring, visibility: 'gm' }))
    const roof = { style: 'hip', material: 'thatch', ridgeAxis: 'x' } as const
    expect(store.updateBuildingRoof(buildingId, roof)).toBe(true)
    const [front, diagonal] = store.getSnapshot().walls
    const door = required(store.addOpening(front.id, { kind: 'door', centerOffsetMm: 1200 }))
    const windowId = required(store.addOpening(diagonal.id, { kind: 'window', centerOffsetMm: 500, widthMm: 600 }))
    const occupant = required(store.addProp(prop(ground, { x: 3500, y: 2500 }, { roomId })))
    const layer = required(store.addLayer('Angled facade'))
    expect(store.setEntityLayer({ kind: 'wall', id: diagonal.id }, layer)).toBe(true)
    expect(store.updateLayer(layer, { locked: true })).toBe(true)
    const before = store.getSnapshot()
    const reshaped = ring.map(point => point.x === 1000 ? { ...point, x: 1400 } : point)
    expect(store.reshapeRoom(roomId, reshaped)).toBe(true)
    expect(store.getSnapshot().buildings[0]).toMatchObject({ id: buildingId, roof })
    expectOpeningAt(store.getSnapshot(), door, { x: 3200, y: 1000 })
    expect(expectOpeningAt(store.getSnapshot(), windowId, { x: 6300, y: 1400 }).wall).toEqual(before.walls[1])
    roundTrip(store, before)

    expect(store.updateLayer(layer, { locked: false })).toBe(true)
    const beforeMove = store.getSnapshot()
    expect(store.moveRoom(roomId, { x: 10000, y: 2000 })).toBe(true)
    const moved = store.getSnapshot()
    expectOpeningAt(moved, door, { x: 13200, y: 3000 })
    expectOpeningAt(moved, windowId, { x: 16300, y: 3400 })
    expect(moved.props[0]).toMatchObject({ id: occupant, visibility: 'gm', positionMm: { x: 3500, y: 2500 } })
    expect(moved.props[0].roomId).toBeUndefined()
    expect(filterWorldForAudience(moved, 'player').props).toEqual([])
    roundTrip(store, beforeMove)
  })

  it('keeps the edited building and roof when joining an older neighbor, then leaves its wall and window in place', () => {
    const store = new WorldStore(createBlankWorld())
    const westPolygon = rect(1000, 1000, 5000, 9000), eastPolygon = rect(6500, 3000, 9500, 7000)
    const west = required(store.addRoom({ floorId: ground, polygonMm: westPolygon })).roomId
    const { roomId: east, buildingId } = required(store.addRoom({ floorId: ground, polygonMm: eastPolygon }))
    expect(store.updateBuildingRoof(buildingId, { style: 'hip', material: 'slate', pitchDeg: 22, ridgeAxis: 'x' })).toBe(true)
    const wall = verticalWalls(store.getSnapshot(), 5000)[0]
    const window = required(store.addOpening(wall.id, { kind: 'window', centerOffsetMm: 4500, widthMm: 850 }))
    const position = { x: 5000, y: 5500 }
    const before = store.getSnapshot()
    expect(before.buildings).toHaveLength(2)
    const editedBuilding = required(before.buildings.find(building => building.id === buildingId))
    expect(editedBuilding).toMatchObject({ roomIds: [east], roof: { style: 'hip', material: 'slate' } })
    expect(store.reshapeRoom(east, rect(5000, 3000, 9500, 7000))).toBe(true)
    const joined = store.getSnapshot()
    const pieces = verticalWalls(joined, 5000)
    expect(pieces.map(w => [Math.min(w.startMm.y, w.endMm.y), Math.max(w.startMm.y, w.endMm.y), [...w.roomIds].sort()])).toEqual([
      [1000, 3000, [west]], [3000, 7000, [west, east].sort()], [7000, 9000, [west]],
    ])
    expect(expectOpeningAt(joined, window, position).wall.id).toBe(pieces[1].id)
    expect(joined.rooms.find(room => room.id === west)?.polygonMm).toEqual(westPolygon)
    expect(joined.buildings).toHaveLength(1)
    expect(joined.buildings[0]).toMatchObject({ id: buildingId, name: editedBuilding.name, roof: editedBuilding.roof })
    expect([...joined.buildings[0].roomIds].sort()).toEqual([west, east].sort())
    expect(joined.rooms.every(room => room.buildingId === buildingId)).toBe(true)
    expect(joined.walls.every(wall => wall.buildingId === buildingId)).toBe(true)
    roundTrip(store, before)

    expect(store.reshapeRoom(east, eastPolygon)).toBe(true)
    const apart = store.getSnapshot()
    expect(apart.rooms.find(room => room.id === west)?.polygonMm).toEqual(westPolygon)
    expect(apart.rooms.find(room => room.id === east)?.polygonMm).toEqual(eastPolygon)
    expect(apart.buildings).toHaveLength(2)
    for (const room of apart.rooms) expect(apart.buildings.find(b => b.id === room.buildingId)?.roomIds).toEqual([room.id])
    for (const wall of apart.walls) {
      expect(wall.roomIds).toHaveLength(1)
      const owner = required(apart.rooms.find(room => room.id === wall.roomIds[0]))
      expect(wall.buildingId).toBe(owner.buildingId)
    }
    expect(expectOpeningAt(apart, window, position).wall.roomIds).toEqual([west])
    roundTrip(store, joined)
  })

  it('carries an exclusive window onto a new shared wall and leaves the old shared door in place', () => {
    const store = new WorldStore(createBlankWorld())
    const westPolygon = rect(1000, 1000, 5000, 7000)
    const west = required(store.addRoom({ floorId: ground, polygonMm: westPolygon })).roomId
    const east = required(store.addRoom({ floorId: ground, polygonMm: rect(5000, 1000, 9000, 7000) })).roomId
    const receivingPolygon = rect(11300, 1000, 15500, 8000)
    const receiver = required(store.addRoom({ floorId: ground, polygonMm: receivingPolygon })).roomId
    const shared = verticalWalls(store.getSnapshot(), 5000)[0], exterior = verticalWalls(store.getSnapshot(), 9000)[0]
    const door = required(store.addOpening(shared.id, { kind: 'door', centerOffsetMm: 1700, widthMm: 880, locked: true }))
    const window = required(store.addOpening(exterior.id, { kind: 'window', centerOffsetMm: 4500, widthMm: 720, sillMm: 1300 }))
    const before = store.getSnapshot()
    expect(store.moveRoom(east, { x: 2300, y: 750 })).toBe(true)
    const moved = store.getSnapshot()
    expect(moved.rooms.find(room => room.id === west)?.polygonMm).toEqual(westPolygon)
    expect(moved.rooms.find(room => room.id === east)?.polygonMm).toEqual(rect(7300, 1750, 11300, 7750))
    const stationary = expectOpeningAt(moved, door, { x: 5000, y: 2700 })
    expect(stationary.wall.roomIds).toEqual([west])
    expect(stationary.opening).toMatchObject({ kind: 'door', widthMm: 880, locked: true })
    const carried = expectOpeningAt(moved, window, { x: 11300, y: 6250 })
    expect([...carried.wall.roomIds].sort()).toEqual([east, receiver].sort())
    expect(moved.rooms.find(room => room.id === receiver)?.polygonMm).toEqual(receivingPolygon)
    expect(carried.opening).toMatchObject({ kind: 'window', widthMm: 720, sillMm: 1300 })
    expect(verticalWalls(moved, 9000)).toEqual([])
    roundTrip(store, before)
  })

  it('moves a detached room onto an occupied wall only if both openings still fit', () => {
    const store = new WorldStore(createBlankWorld())
    const fixed = required(store.addRoom({ floorId: ground, polygonMm: rect(9000, 1000, 15000, 7000) })).roomId
    const moving = required(store.addRoom({ floorId: ground, polygonMm: rect(1000, 1000, 5000, 7000) })).roomId
    const receiver = verticalWalls(store.getSnapshot(), 9000)[0], exterior = verticalWalls(store.getSnapshot(), 5000)[0]
    const door = required(store.addOpening(receiver.id, { kind: 'door', centerOffsetMm: 3000, widthMm: 5800 }))
    const window = required(store.addOpening(exterior.id, { kind: 'window', centerOffsetMm: 3100, widthMm: 800, sillMm: 1150 }))
    const delta = { x: 4000, y: 0 }
    const full = store.getSnapshot()
    expect(store.moveRoom(moving, delta)).toBe(false)
    expect(store.getSnapshot()).toBe(full)

    expect(store.updateOpening(receiver.id, door, { widthMm: 1000 })).toBe(true)
    const before = store.getSnapshot()
    expect(store.moveRoom(moving, delta)).toBe(true)
    const after = store.getSnapshot()
    const stationary = expectOpeningAt(after, door, { x: 9000, y: 4000 })
    const carried = expectOpeningAt(after, window, { x: 9000, y: 4900 })
    expect(carried.wall.id).toBe(stationary.wall.id)
    expect([...carried.wall.roomIds].sort()).toEqual([fixed, moving].sort())
    expect(stationary.opening.widthMm).toBe(1000)
    expect(carried.opening).toMatchObject({ kind: 'window', widthMm: 800, sillMm: 1150 })
    roundTrip(store, before)
  })
})

describe('room edit privacy and atomic rejection', () => {
  it('keeps private building metadata out of a public group after a reshape', () => {
    const store = new WorldStore(createBlankWorld())
    const hidden = required(store.addRoom({ floorId: ground, visibility: 'gm', polygonMm: rect(6500, 1000, 9000, 4000) }))
    const neighbor = required(store.addRoom({ floorId: ground, polygonMm: rect(0, 0, 5000, 5000) }))
    expect(store.updateBuildingRoof(hidden.buildingId, { style: 'hip', material: 'thatch', pitchDeg: 73 })).toBe(true)
    const before = store.getSnapshot()
    const publicBuildings = filterWorldForAudience(before, 'player').buildings
    expect(store.reshapeRoom(hidden.roomId, rect(5000, 1000, 9000, 4000))).toBe(true)
    const after = store.getSnapshot()
    expect(after.buildings).toHaveLength(1)
    expect(after.buildings[0].id).toBe(neighbor.buildingId)
    expect(filterWorldForAudience(after, 'player').buildings).toEqual(publicBuildings)
    roundTrip(store, before)
  })

  it('keeps assigned and positional props and lights private when a GM room shrinks', () => {
    const store = new WorldStore(createBlankWorld())
    const { roomId } = required(store.addRoom({ floorId: ground, visibility: 'gm', polygonMm: rect(1000, 1000, 8000, 7000) }))
    const upper = required(store.addFloor({ name: 'Upper' }))
    for (const [label, x, floorId, assignedRoom] of [
      ['inside', 2000, ground, roomId], ['assigned', 6200, ground, roomId], ['positional', 7100, ground, undefined],
      ['remote-assigned', 9000, ground, roomId], ['public', 9300, ground, undefined], ['upstairs', 7100, upper, undefined],
    ] as const) {
      required(store.addProp({ ...prop(floorId, { x, y: 2900 }, { roomId: assignedRoom }), id: label + '-prop' }))
      required(store.addLight({ ...light(floorId, { x, y: 3100 }, { roomId: assignedRoom }), id: label + '-light' }))
    }
    const before = store.getSnapshot()
    const playerBefore = filterWorldForAudience(before, 'player')
    expect(playerBefore.props.map(p => p.id)).toEqual(['public-prop'])
    expect(playerBefore.lights.map(l => l.id)).toEqual(['public-light'])
    expect(store.reshapeRoom(roomId, rect(1000, 1000, 4000, 7000))).toBe(true)
    const after = store.getSnapshot()
    for (const [kind, occupants] of [['prop', after.props], ['light', after.lights]] as const) {
      for (const label of ['assigned', 'positional', 'remote-assigned']) {
        const occupant = required(occupants.find(item => item.id === label + '-' + kind))
        expect(occupant.visibility).toBe('gm')
        expect(occupant.roomId).toBeUndefined()
      }
      expect(occupants.find(item => item.id === 'inside-' + kind)?.roomId).toBe(roomId)
    }
    const playerAfter = filterWorldForAudience(after, 'player')
    expect(playerAfter.props).toEqual(playerBefore.props)
    expect(playerAfter.lights).toEqual(playerBefore.lights)
    expect(filterWorldForAudience(after, 'player', upper)).toEqual(filterWorldForAudience(before, 'player', upper))
    roundTrip(store, before)
  })

  it('keeps the snapshot and pending redo for identical, degenerate, crossing or unsafe geometry', () => {
    const store = new WorldStore(createBlankWorld())
    const ring = rect(1000, 1000, 5000, 5000)
    const { roomId } = required(store.addRoom({ floorId: ground, polygonMm: ring }))
    const before = store.getSnapshot()
    expect(store.setName('Future edit')).toBe(true)
    const future = store.getSnapshot()
    expect(store.undo()).toBe(true)
    const listener = vi.fn()
    store.subscribe(listener)
    for (const polygon of [ring, [...ring.slice(1), ring[0]], ring.toReversed(), ring.slice(0, 2),
      [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 2000, y: 0 }],
      [{ x: 0, y: 0 }, { x: 5000, y: 5000 }, { x: 0, y: 5000 }, { x: 7000, y: 0 }],
      [{ x: NaN, y: 1000 }, ...ring.slice(1)]]) {
      expect(store.reshapeRoom(roomId, polygon)).toBe(false)
    }
    expect(store.reshapeRoom('missing', ring)).toBe(false)
    expect(store.moveRoom(roomId, { x: 0, y: 0 })).toBe(false)
    expect(store.moveRoom(roomId, { x: Infinity, y: 0 })).toBe(false)
    expect(store.moveRoom('missing', { x: 200, y: 300 })).toBe(false)
    expect(listener).not.toHaveBeenCalled()
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(future)
  })

  it('rejects a merge that would reassign a locked neighbor to the edited building', () => {
    const store = new WorldStore(createBlankWorld())
    const { roomId: neighbor } = required(store.addRoom({ floorId: ground, polygonMm: rect(1000, 1000, 5000, 7000) }))
    const { roomId: edited } = required(store.addRoom({ floorId: ground, polygonMm: rect(7000, 2000, 10000, 6000) }))
    const layer = required(store.addLayer('Fixed neighbor'))
    expect(store.setEntityLayer({ kind: 'room', id: neighbor }, layer)).toBe(true)
    expect(store.updateLayer(layer, { locked: true })).toBe(true)
    expect(store.reshapeRoom(edited, rect(6500, 2000, 10000, 6000))).toBe(true)
    const before = store.getSnapshot()
    expect(store.reshapeRoom(edited, rect(5000, 2000, 10000, 6000))).toBe(false)
    expect(store.moveRoom(edited, { x: -1500, y: 0 })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
  })

  it.each(['room', 'wall', 'prop', 'light'] as const)('rejects the whole room edit when it would change a locked %s', kind => {
    const store = new WorldStore(createBlankWorld())
    const room = required(store.addRoom({ floorId: ground, visibility: 'gm', polygonMm: rect(1000, 1000, 5000, 5000) })).roomId
    required(store.addRoom({ floorId: ground, polygonMm: rect(5000, 1000, 9000, 5000) }))
    const wall = verticalWalls(store.getSnapshot(), 5000)[0].id
    required(store.addOpening(wall, { kind: 'door', centerOffsetMm: 1500 }))
    const box = required(store.addProp(prop(ground, { x: 4400, y: 2000 })))
    const lamp = required(store.addLight(light(ground, { x: 4600, y: 2200 }, { roomId: room })))
    const layer = required(store.addLayer('Fixed'))
    const ids = { room, wall, prop: box, light: lamp }
    expect(store.setEntityLayer({ kind, id: ids[kind] }, layer)).toBe(true)
    expect(store.updateLayer(layer, { locked: true })).toBe(true)
    const before = store.getSnapshot()
    const narrower = rect(1000, 1000, 3500, 5000)
    expect(store.reshapeRoom(room, narrower)).toBe(false)
    expect(store.moveRoom(room, { x: 0, y: 6500 })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.updateLayer(layer, { locked: false })).toBe(true)
    expect(store.reshapeRoom(room, narrower)).toBe(true)
  })
})

describe('standalone wall geometry commands', () => {
  it('commits every directed segment of a wall chain on its floor as one edit', () => {
    const store = new WorldStore(createBlankWorld())
    const floorId = required(store.addFloor({ name: 'Upper', elevationMm: 3450 }))
    const layerId = required(store.addLayer('Dividers'))
    const locked = required(store.addLayer('Fixed'))
    expect(store.updateLayer(locked, { locked: true })).toBe(true)
    const before = store.getSnapshot()
    const listener = vi.fn()
    store.subscribe(listener)
    const points = [{ x: 1000, y: 1200 }, { x: 3200, y: 2100 }, { x: 3200, y: 4700 }, { x: 5900, y: 4700 }]
    for (const input of [{ floorId, pointsMm: [] }, { floorId, pointsMm: [points[0], points[0]] },
      { floorId, pointsMm: [...points, { x: Infinity, y: 0 }] }, { floorId: 'missing', pointsMm: points },
      { floorId, layerId: locked, pointsMm: points }]) expect(store.addWallChain(input)).toEqual([])
    expect(store.getSnapshot()).toBe(before)
    expect(listener).not.toHaveBeenCalled()

    const dimensions = { style: 'ruins-stone', thicknessMm: 185, heightMm: 1800 } as const
    const ids = store.addWallChain({ floorId, layerId, ...dimensions, pointsMm: [points[0], { x: 3200.2, y: 2100.4 }, ...points.slice(1)] })
    expect(ids).toHaveLength(3)
    expect(new Set(ids).size).toBe(3)
    expect(store.getSnapshot().walls).toEqual(points.slice(1).map((endMm, i) => ({
      id: ids[i], floorId, layerId, ...dimensions, startMm: points[i], endMm, elevationMm: 3450,
      roomIds: [], openings: [], blocksSight: true, blocksMovement: true,
    })))
    expect(listener).toHaveBeenCalledTimes(1)
    roundTrip(store, before)
  })

  it.each([['startMm', { x: 6600, y: 4700 }], ['endMm', { x: 3400, y: 4700 }]] as const)(
    'resizes from %s, scaling opening offsets along the diagonal and keeping each opening within a free span', (endpoint, position) => {
      const store = new WorldStore(createBlankWorld())
      const id = required(store.addWall({ floorId: ground, startMm: { x: 1000, y: 1500 }, endMm: { x: 9000, y: 1500 } }))
      const middle = required(store.addOpening(id, { kind: 'window', centerOffsetMm: 5200, widthMm: 600, sillMm: 1250 }))
      const far = required(store.addOpening(id, { kind: 'door', centerOffsetMm: 7460, widthMm: 800, secret: true }))
      const near = required(store.addOpening(id, { kind: 'door', centerOffsetMm: 600, widthMm: 1000, state: 'open' }))
      const next = required(store.addOpening(id, { kind: 'window', centerOffsetMm: 1800, widthMm: 800 }))
      const before = store.getSnapshot()
      expect(store.updateWallGeometry(id, { endMm: { x: 3900, y: 1500 } })).toBe(false)
      expect(store.getSnapshot()).toBe(before)
      const patch = { [endpoint]: position }
      expect(store.updateWallGeometry(id, patch)).toBe(true)
      const offsets = new Map([[near, 550], [next, 1450], [middle, 2600], [far, 3550]])
      const { openings: originalOpenings, ...original } = before.walls[0]
      const { openings, ...resized } = store.getSnapshot().walls[0]
      expect(resized).toEqual({ ...original, ...patch })
      expect(openings).toHaveLength(originalOpenings.length)
      for (const opening of originalOpenings) expect(openings).toContainEqual({ ...opening, centerOffsetMm: offsets.get(opening.id) })
      roundTrip(store, before)
    },
  )

  it('accepts an empty wall at the 200 mm resize threshold and rejects shorter walls', () => {
    const store = new WorldStore(createBlankWorld())
    const id = required(store.addWall({ floorId: ground, startMm: { x: 0, y: 0 }, endMm: { x: 1000, y: 0 } }))
    const before = store.getSnapshot()
    expect(store.updateWallGeometry(id, { endMm: { x: 199, y: 0 } })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.updateWallGeometry(id, { endMm: { x: 120, y: 160 } })).toBe(true)
    expect(wallLengthMm(store.getSnapshot().walls[0])).toBe(200)
    roundTrip(store, before)
  })

  it('translates a diagonal wall exactly, including a half-millimetre opening offset, and respects its layer lock', () => {
    const store = new WorldStore(createBlankWorld())
    const id = required(store.addWall({ floorId: ground, startMm: { x: 1000, y: 1000 }, endMm: { x: 4000, y: 5000 } }))
    required(store.addOpening(id, { kind: 'door', centerOffsetMm: 0, widthMm: 901, locked: true }))
    const layer = required(store.addLayer('Structure'))
    expect(store.setEntityLayer({ kind: 'wall', id }, layer)).toBe(true)
    const before = store.getSnapshot(), wall = before.walls[0]
    expect(wall.openings[0].centerOffsetMm).toBe(500.5)
    expect(store.updateWallGeometry('missing', { endMm: wall.endMm })).toBe(false)
    expect(store.moveWall('missing', { x: 25, y: 50 })).toBe(false)
    expect(store.updateWallGeometry(id, { endMm: wall.endMm })).toBe(false)
    expect(store.updateWallGeometry(id, { endMm: wall.startMm })).toBe(false)
    expect(store.updateWallGeometry(id, { startMm: { x: NaN, y: 0 } })).toBe(false)
    expect(store.moveWall(id, { x: 0, y: 0 })).toBe(false)
    expect(store.moveWall(id, { x: 0, y: Infinity })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    const delta = { x: -275.6, y: 410.4 }
    expect(store.moveWall(id, delta)).toBe(true)
    expect(store.getSnapshot().walls).toEqual([{ ...wall, startMm: { x: 724, y: 1410 }, endMm: { x: 3724, y: 5410 } }])
    roundTrip(store, before)
    expect(store.updateLayer(layer, { locked: true })).toBe(true)
    const locked = store.getSnapshot()
    expect(store.moveWall(id, delta)).toBe(false)
    expect(store.updateWallGeometry(id, { endMm: wall.endMm })).toBe(false)
    expect(store.getSnapshot()).toBe(locked)
  })
})

describe('floor shape translation', () => {
  function scene() {
    const store = new WorldStore(createBlankWorld())
    const floorId = required(store.addFloor({ name: 'Terrace', elevationMm: 3300 }))
    const layerId = required(store.addLayer('Landscaping'))
    const polygonMm = [{ x: 1000, y: 1000 }, { x: 5200, y: 1400 }, { x: 3100, y: 3600 }, { x: 1100, y: 2900 }]
    const centerlineMm = [{ x: 400, y: 900 }, { x: 2400, y: 1750 }, { x: 3900, y: 1300 }]
    const terrainAreas = required(store.addTerrainArea({ floorId, layerId, kind: 'water', polygonMm,
      elevationMm: 3240, material: 'water-stream', priority: 4, visibility: 'gm' }))
    const paths = required(store.addPath({ floorId, layerId, kind: 'stairs', centerlineMm, widthMm: 900, elevationMm: 3300,
      fromElevationMm: 3300, toElevationMm: 4560, stepCount: 7, railing: true, material: 'stone-floor', visibility: 'public' }))
    const privacyMasks = required(store.addPrivacyMask({ floorId, polygonMm, preservePublicRooms: false }))
    return { store, layerId, ids: { terrainAreas, paths, privacyMasks }, polygonMm, centerlineMm }
  }

  it.each([
    ['moveTerrainArea', 'terrainAreas', 'polygonMm'], ['movePath', 'paths', 'centerlineMm'], ['movePrivacyMask', 'privacyMasks', 'polygonMm'],
  ] as const)('%s translates every vertex in one history step', (move, collection, geometry) => {
    const { store, ids, polygonMm, centerlineMm } = scene()
    const before = store.getSnapshot(), id = ids[collection]
    const delta = { x: 375.6, y: -125.2 }
    expect(store[move]('missing', delta)).toBe(false)
    expect(store[move](id, { x: 0, y: 0 })).toBe(false)
    expect(store[move](id, { x: Number.MAX_SAFE_INTEGER, y: 0 })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store[move](id, delta)).toBe(true)
    const vertices = geometry === 'centerlineMm' ? centerlineMm : polygonMm
    const translated = vertices.map(({ x, y }) => ({ x: x + 376, y: y - 125 }))
    expect(store.getSnapshot()).toEqual({ ...before,
      [collection]: before[collection].map(entity => entity.id === id ? { ...entity, [geometry]: translated } : entity),
    })
    roundTrip(store, before)
  })

  it('protects layered terrain and paths while a privacy mask on the same floor can still move', () => {
    const { store, ids, layerId } = scene()
    expect(store.updateLayer(layerId, { locked: true })).toBe(true)
    const before = store.getSnapshot(), delta = { x: 125, y: 300 }
    expect(store.moveTerrainArea(ids.terrainAreas, delta)).toBe(false)
    expect(store.movePath(ids.paths, delta)).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.movePrivacyMask(ids.privacyMasks, delta)).toBe(true)
    expect(store.getSnapshot().terrainAreas).toEqual(before.terrainAreas)
    expect(store.getSnapshot().paths).toEqual(before.paths)
  })
})

describe('batch prop insertion', () => {
  it('commits only valid samples across floors, rooms, layers and offset floor bounds in one stroke', () => {
    const store = new WorldStore(createBlankWorld())
    const upper = required(store.addFloor({ name: 'Upper', boundsMm: { x: 10000, y: -4000, width: 4000, height: 3000 } }))
    const downstairs = required(store.addRoom({ floorId: ground, polygonMm: rect(1000, 1000, 4500, 4000) })).roomId
    const upstairs = required(store.addRoom({ floorId: upper, polygonMm: rect(10400, -3800, 13400, -1300) })).roomId
    const layerId = required(store.addLayer('Plants')), locked = required(store.addLayer('Fixed'))
    expect(store.updateLayer(locked, { locked: true })).toBe(true)
    const plant = prop(upper, { x: 11200, y: -2300 }, { roomId: upstairs, layerId, category: 'shrub', scale: 0.8, rotationDeg: 37 })
    const lowCorner = { ...prop(upper, { x: 10000, y: -4000 }), id: 'low-corner' }
    const highCorner = { ...prop(upper, { x: 14000, y: -1000 }), id: 'high-corner' }
    const groundProp = prop(ground, { x: 2900, y: 2500 }, { roomId: downstairs, visibility: 'gm' })
    const before = store.getSnapshot(), listener = vi.fn()
    store.subscribe(listener)
    const ids = store.addPropsBatch([
      { ...groundProp, floorId: 'absent', roomId: undefined }, plant, { ...plant, roomId: downstairs }, { ...plant, roomId: 'absent' },
      lowCorner, { ...plant, layerId: locked }, { ...plant, layerId: 'absent' },
      ...[{ x: 9999, y: -2300 }, { x: 14001, y: -2300 }, { x: 11200, y: -4001 }, { x: 11200, y: -999 }]
        .map(positionMm => ({ ...plant, roomId: undefined, positionMm })),
      groundProp, { ...plant, sizeMm: { ...plant.sizeMm, depth: 0 } }, highCorner,
    ])
    expect(ids).toHaveLength(4)
    expect(new Set(ids).size).toBe(4)
    expect(ids[1]).toBe(lowCorner.id)
    expect(ids[3]).toBe(highCorner.id)
    expect(store.getSnapshot()).toEqual({ ...before, props: [
      { ...plant, id: ids[0] }, lowCorner, { ...groundProp, id: ids[2] }, highCorner,
    ] })
    expect(listener).toHaveBeenCalledTimes(1)
    roundTrip(store, before)
  })

  it('preserves requested IDs, skips collisions and keeps accepted IDs reserved across undo branches', () => {
    const store = new WorldStore(createBlankWorld())
    const layer = required(store.addLayer('Details'))
    const wall = required(store.addWall({ floorId: ground, startMm: { x: 0, y: 0 }, endMm: { x: 4000, y: 0 } }))
    const opening = required(store.addOpening(wall, { kind: 'door', centerOffsetMm: 1600 }))
    const sample = prop(ground, { x: 2000, y: 1500 })
    const existing = required(store.addProp({ ...sample, id: 'existing' }, image))
    const before = store.getSnapshot()
    const getter = vi.fn(() => sample.positionMm)
    const unsafe = Object.defineProperty({ ...sample }, 'positionMm', { get: getter })
    expect(store.addPropsBatch([unsafe])).toEqual([])
    expect(getter).not.toHaveBeenCalled()
    expect(store.getSnapshot()).toBe(before)
    const named = { ...sample, id: 'prop-1', name: 'Named' }, retry = { ...sample, id: 'retry', name: 'Corrected' }
    const ids = store.addPropsBatch([sample, ...[ground, layer, opening, image.id, existing, ''].map(id => ({ ...sample, id })),
      named, { ...named, name: 'Duplicate' }, { ...retry, scale: 0 }, retry, sample])
    expect(ids).toHaveLength(4)
    expect(new Set(ids).size).toBe(4)
    expect(ids.slice(1, 3)).toEqual([named.id, retry.id])
    const after = store.getSnapshot()
    expect(after.props).toEqual([...before.props, { ...sample, id: ids[0] }, named, retry, { ...sample, id: ids[3] }])
    roundTrip(store, before)

    expect(store.undo()).toBe(true)
    const listener = vi.fn()
    store.subscribe(listener)
    expect(store.addPropsBatch([])).toEqual([])
    expect(store.addPropsBatch(ids.map(id => ({ ...sample, id })))).toEqual([])
    expect(listener).not.toHaveBeenCalled()
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(after)
    expect(store.undo()).toBe(true)
    const branch = store.addPropsBatch([sample, sample])
    expect(branch).toHaveLength(2)
    expect(new Set([...ids, ...branch]).size).toBe(6)
    expect(store.canRedo()).toBe(false)
  })
})

describe('floor tracing underlays', () => {
  const underlay = { assetId: image.id, boundsMm: { x: -350, y: 75, width: 8000, height: 4000 }, opacity: 0.4 }

  it('validates, updates and removes a floor underlay through undo and redo', () => {
    const doc = createBlankWorld()
    doc.assets[image.id] = image
    const store = new WorldStore(doc)
    const initial = store.getSnapshot()
    expect(store.setFloorUnderlay(ground, null)).toBe(false)
    expect(store.setFloorUnderlay('other', underlay)).toBe(false)
    expect(store.setFloorUnderlay(ground, { ...underlay, assetId: 'missing' })).toBe(false)
    expect(store.setFloorUnderlay(ground, { ...underlay, opacity: 1.1 })).toBe(false)
    expect(store.setFloorUnderlay(ground, { ...underlay, boundsMm: { ...underlay.boundsMm, width: 0 } })).toBe(false)
    expect(store.getSnapshot()).toBe(initial)
    expect(store.canUndo()).toBe(false)
    expect(store.setFloorUnderlay(ground, underlay)).toBe(true)
    const added = store.getSnapshot()
    expect(added.floors[0].underlay).toEqual(underlay)
    expect(store.setFloorUnderlay(ground, underlay)).toBe(false)
    const update = { ...underlay, opacity: 0, locked: true, visibility: 'public' as const }
    expect(store.setFloorUnderlay(ground, update)).toBe(true)
    const updated = store.getSnapshot()
    expect(parseWorldBlueprint(JSON.stringify(updated)).floors[0].underlay).toEqual(update)
    expect(store.setFloorUnderlay(ground, null)).toBe(true)
    const removed = store.getSnapshot()
    expect(removed.floors[0]).not.toHaveProperty('underlay')
    expect(removed.assets[image.id]).toEqual(image)
    for (const snapshot of [updated, added, initial]) {
      expect(store.undo()).toBe(true)
      expect(store.getSnapshot()).toBe(snapshot)
    }
    for (const snapshot of [added, updated, removed]) {
      expect(store.redo()).toBe(true)
      expect(store.getSnapshot()).toBe(snapshot)
    }
  })

  it('filters private underlay metadata, bytes and auto-bounds until the floor explicitly publishes them', () => {
    const doc = createBlankWorld()
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 0, height: 0 }
    doc.terrainAreas = []
    doc.assets[image.id] = { ...image, dataUrl: 'data:image/png;base64,AQID' }
    const store = new WorldStore(doc)
    const originalBounds = filterWorldForAudience(store.getSnapshot(), 'player').boundsMm
    for (const visibility of [undefined, 'gm', 'public'] as const) {
      const layer = visibility ? { ...underlay, visibility } : underlay
      expect(store.setFloorUnderlay(ground, layer)).toBe(true)
      const snapshot = store.getSnapshot()
      const player = filterWorldForAudience(snapshot, 'player')
      if (visibility === 'public') {
        expect(player.floor.underlay).toEqual(layer)
        expect(player.assets[image.id]).toEqual(doc.assets[image.id])
        expect(player.boundsMm).toEqual(underlay.boundsMm)
      } else {
        expect(player.floor).not.toHaveProperty('underlay')
        expect(player.assets).not.toHaveProperty(image.id)
        expect(player.boundsMm).toEqual(originalBounds)
      }
      expect(filterWorldForAudience(snapshot, 'gm').floor.underlay).toEqual(layer)
      expect(snapshot.floors[0].underlay).toEqual(layer)
    }
    const upper = required(store.addFloor({ name: 'Upper' }))
    expect(filterWorldForAudience(store.getSnapshot(), 'player', upper).assets).toEqual({})
    required(store.addProp(prop(ground, { x: 0, y: 0 }, { textureAssetId: image.id })))
    expect(store.setFloorUnderlay(ground, underlay)).toBe(true)
    expect(filterWorldForAudience(store.getSnapshot(), 'player').assets).not.toHaveProperty(image.id)
  })
})

describe('batch entity commands', () => {
  const selection: BatchEntityRef[] = [{ kind: 'note', id: 'memo' }, { kind: 'prop', id: 'box' }, { kind: 'light', id: 'lamp' }]

  function scene() {
    const store = new WorldStore(createBlankWorld())
    const secret = required(store.addRoom({ floorId: ground, visibility: 'gm', polygonMm: rect(0, 0, 2000, 2000) })).roomId
    const hall = required(store.addRoom({ floorId: ground, polygonMm: rect(2000, 0, 4000, 2000) })).roomId
    const upper = required(store.addFloor({ name: 'Upper' }))
    required(store.addRoom({ floorId: upper, polygonMm: rect(0, 0, 5000, 5000) }))
    required(store.addProp({ ...prop(ground, { x: 1700, y: 500 }, { rotationDeg: 350, roomId: secret }), id: 'box' }, image))
    required(store.addProp({ ...prop(upper, { x: 100, y: 200 }), id: 'upstairs' }))
    required(store.addLight({ ...light(ground, { x: 1900, y: 700 }), id: 'lamp' }))
    required(store.addNote({ floorId: ground, id: 'memo', positionMm: { x: 150, y: 350 }, text: 'Memo', kind: 'note', visibility: 'gm' }))
    return { store, hall }
  }

  it('moves mixed selections once, rounds millimetres and preserves privacy across room boundaries', () => {
    const { store, hall } = scene()
    const before = store.getSnapshot()
    const listener = vi.fn()
    store.subscribe(listener)
    expect(store.batchMoveEntities(ground, selection, { x: 0.3, y: -0.4 })).toBe(false)
    expect(store.batchMoveEntities('absent', selection, { x: 50, y: 50 })).toBe(false)
    expect(store.batchMoveEntities(ground, selection, { x: Infinity, y: 50 })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.batchMoveEntities(ground, [...selection, selection[1], { kind: 'prop', id: 'upstairs' }], { x: 500.6, y: -199.7 })).toBe(true)
    const moved = store.getSnapshot()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(moved.props[0]).toMatchObject({ positionMm: { x: 2201, y: 300 }, roomId: hall, visibility: 'gm' })
    expect(moved.lights[0]).toMatchObject({ positionMm: { x: 2401, y: 500 }, roomId: hall, visibility: 'gm' })
    expect(moved.notes[0].positionMm).toEqual({ x: 651, y: 150 })
    expect(moved.props[1]).toEqual(before.props[1])
    expect(filterWorldForAudience(moved, 'player').props).toEqual([])
    roundTrip(store, before)
    expect(store.batchMoveEntities(ground, selection, { x: 2500, y: 0 })).toBe(true)
    expect(store.getSnapshot().props[0]).not.toHaveProperty('roomId')
    expect(store.getSnapshot().lights[0]).not.toHaveProperty('roomId')
  })

  it('normalizes all matching rotations and deletes by entity kind in single history steps', () => {
    const { store } = scene()
    const before = store.getSnapshot()
    expect(store.batchRotateProps(['missing'], 10)).toBe(false)
    expect(store.batchRotateProps(['box'], 360)).toBe(false)
    expect(store.batchRotateProps(['box', 'upstairs', 'box'], -375)).toBe(true)
    expect(store.getSnapshot().props.map(p => p.rotationDeg)).toEqual([335, 345])
    roundTrip(store, before)
    const rotated = store.getSnapshot()
    expect(store.batchDeleteEntities([{ kind: 'light', id: 'box' }])).toBe(false)
    expect(store.batchDeleteEntities([...selection, selection[1]])).toBe(true)
    expect(store.getSnapshot().props).toEqual([rotated.props[1]])
    expect(store.getSnapshot()).toMatchObject({ lights: [], notes: [], assets: { [image.id]: image } })
    roundTrip(store, rotated)
    expect(store.updateProp('upstairs', { rotationDeg: -90 })).toBe(true)
    expect(store.batchRotateProps(['upstairs'], -270)).toBe(true)
    expect(store.getSnapshot().props[0].rotationDeg).toBe(0)
  })

  it('copies each matched source once, keeps selection order and reserves deterministic IDs across undo branches', () => {
    const { store, hall } = scene()
    const before = store.getSnapshot()
    const items: BatchEntityRef[] = [...selection, selection[0], { kind: 'prop', id: 'upstairs' }, { kind: 'note', id: 'box' }]
    expect(store.batchDuplicateEntities('absent', items)).toBeNull()
    expect(store.batchDuplicateEntities(ground, [])).toBeNull()
    const ids = required(store.batchDuplicateEntities(ground, items))
    const copied = store.getSnapshot()
    expect(ids.map(ref => ref.kind)).toEqual(selection.map(ref => ref.kind))
    expect(new Set([...ids, ...selection].map(ref => ref.id)).size).toBe(6)
    expect(copied.notes).toEqual([before.notes[0], { ...before.notes[0], id: ids[0].id, positionMm: { x: 650, y: 850 } }])
    expect(copied.props).toEqual([...before.props, { ...before.props[0], id: ids[1].id, roomId: hall, visibility: 'gm', positionMm: { x: 2200, y: 1000 } }])
    expect(copied.lights).toEqual([...before.lights, { ...before.lights[0], id: ids[2].id, roomId: hall, visibility: 'gm', positionMm: { x: 2400, y: 1200 } }])
    expect(scene().store.batchDuplicateEntities(ground, items)).toEqual(ids)
    roundTrip(store, before)
    expect(store.undo()).toBe(true)
    const branch = required(store.batchDuplicateEntities(ground, items, { x: -200, y: 0 }))
    expect(branch.every(copy => ids.every(previous => previous.id !== copy.id))).toBe(true)
    expect(store.getSnapshot().notes.at(-1)?.positionMm).toEqual({ x: -50, y: 350 })
    expect(store.canRedo()).toBe(false)
  })
})

const layerKinds = [['room', 'rooms'], ['wall', 'walls'], ['terrainArea', 'terrainAreas'], ['path', 'paths'],
  ['prop', 'props'], ['light', 'lights'], ['note', 'notes']] as const

describe('independent GM user layers', () => {
  it('assigns, clears and reorders layers and restores every reference with one undo of deletion', () => {
    const store = new WorldStore(createCyberpunkHubStarter())
    const initial = store.getSnapshot()
    const first = required(store.addLayer('Structure'))
    const added = store.getSnapshot()
    expect(added.layers).toEqual([{ id: first, name: 'Structure', order: 0, visible: true, locked: false }])
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(initial)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(added)
    const second = required(store.addLayer('Details'))
    expect(store.updateLayer(first, { name: 'Upper structure', order: 9, visible: false })).toBe(true)
    expect(store.getSnapshot().layers).toMatchObject([{ name: 'Upper structure', order: 9, visible: false }, { id: second, order: 1 }])
    for (const [kind, key] of layerKinds) expect(store.setEntityLayer({ kind, id: initial[key][0].id }, first)).toBe(true)
    const ref = { kind: 'prop', id: initial.props[0].id } as const
    expect(store.setEntityLayer(ref, 'absent')).toBe(false)
    expect(store.setEntityLayer({ ...ref, id: 'absent' }, first)).toBe(false)
    expect(store.setEntityLayer(ref, null)).toBe(true)
    expect(store.getSnapshot().props[0]).not.toHaveProperty('layerId')
    expect(store.setEntityLayer(ref, second)).toBe(true)
    const upper = required(store.addFloor({ name: 'Upper' }))
    const upstairs = required(store.addLight({ ...light(upper, { x: 100, y: 100 }), layerId: first }))
    expect(store.updateLayer(first, { locked: true })).toBe(true)
    const grouped = store.getSnapshot()
    expect(store.deleteLayer(first)).toBe(true)
    const removed = store.getSnapshot()
    for (const [, key] of layerKinds) expect(removed[key].some(item => item.layerId === first)).toBe(false)
    expect(removed.lights.find(item => item.id === upstairs)).not.toHaveProperty('layerId')
    expect(removed.props[0]).toMatchObject({ layerId: second, layer: initial.props[0].layer })
    expect(removed.layers?.map(layer => layer.id)).toEqual([second])
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(grouped)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(removed)
  })

  it('validates layer limits and reserves IDs across document loads and undo branches', () => {
    const store = new WorldStore(createBlankWorld())
    expect(store.addLayer('')).toBeNull()
    expect(store.addLayer('x'.repeat(81))).toBeNull()
    const first = required(store.addLayer('x'.repeat(80)))
    expect(store.updateLayer(first, { order: 0.5 })).toBe(false)
    expect(store.undo()).toBe(true)
    expect(store.addLayer('Replacement')).not.toBe(first)
    const doc = createBlankWorld()
    doc.layers = Array.from({ length: 64 }, (_, i) => ({ id: 'layer-' + (i + 1), order: i, name: 'L', visible: true, locked: false }))
    const full = new WorldStore(doc)
    expect(full.addLayer('Overflow')).toBeNull()
    expect(full.addProp({ ...prop(ground, { x: 0, y: 0 }), id: 'layer-2' })).toBeNull()
    expect(full.deleteLayer('layer-2')).toBe(true)
    expect(full.addLayer('Available slot')).toBe('layer-65')
  })

  it('keeps the complete player view identical when a GM hides every grouped entity', () => {
    const doc = createCyberpunkHubStarter()
    doc.props[0].sightlineSegmentsMm = [[{ x: -50, y: 0 }, { x: 50, y: 0 }]]
    const expected = filterWorldForAudience(doc, 'player')
    const id = 'gm-workspace-only'
    doc.layers = [{ id, name: 'Unannounced encounter', visible: false, locked: true, order: 0 }]
    for (const [, key] of layerKinds) for (const entity of doc[key]) entity.layerId = id
    const gm = filterWorldForAudience(doc, 'gm')
    expect(gm.layers).toEqual(doc.layers)
    for (const [, key] of layerKinds) expect(gm[key][0].layerId).toBe(id)
    expect(isLayerHidden(gm.layers, id)).toBe(true)
    expect(isLayerLocked(doc, id)).toBe(true)
    expect(isLayerHidden(undefined, id)).toBe(false)
    expect(isLayerLocked(doc, 'absent')).toBe(false)
    const player = filterWorldForAudience(doc, 'player')
    expect(player).toEqual(expected)
    expect(player).not.toHaveProperty('layers')
    expect(JSON.stringify(player)).not.toMatch(/gm-workspace-only|Unannounced encounter|layerId/)
    expect(player.props[0].sightlineSegmentsMm).toEqual(doc.props[0].sightlineSegmentsMm)
  })

  it('protects locked entities from individual edits, removals and direct layer reassignment', () => {
    const store = new WorldStore(createCyberpunkHubStarter())
    const layer = required(store.addLayer('Fixed'))
    const doc = store.getSnapshot()
    for (const [kind, key] of layerKinds) expect(store.setEntityLayer({ kind, id: doc[key][0].id }, layer)).toBe(true)
    expect(store.updateLayer(layer, { locked: true })).toBe(true)
    const before = store.getSnapshot()
    const room = doc.rooms[0].id, wall = doc.walls[0].id, area = doc.terrainAreas[0].id, road = doc.paths[0].id
    const box = doc.props[0].id, lamp = doc.lights[0].id, memo = doc.notes[0].id
    expect(store.updateRoom(room, { name: 'Changed' })).toBe(false)
    expect(store.deleteRoom(room)).toBe(false)
    expect(store.updateWall(wall, { blocksSight: false })).toBe(false)
    expect(store.deleteWall(wall)).toBe(false)
    expect(store.updateTerrainArea(area, { priority: 9 })).toBe(false)
    expect(store.deleteTerrainArea(area)).toBe(false)
    expect(store.updatePath(road, { widthMm: 1 })).toBe(false)
    expect(store.deletePath(road)).toBe(false)
    expect(store.updateProp(box, { name: 'Changed' })).toBe(false)
    expect(store.deleteProp(box)).toBe(false)
    expect(store.updateLight(lamp, { intensity: 13 })).toBe(false)
    expect(store.deleteLight(lamp)).toBe(false)
    expect(store.updateNote(memo, { text: 'Changed' })).toBe(false)
    expect(store.deleteNote(memo)).toBe(false)
    expect(store.setPropSightlines(box, [[{ x: 0, y: 0 }, { x: 10, y: 0 }]])).toBe(false)
    expect(store.setEntityLayer({ kind: 'prop', id: box }, null)).toBe(false)
    expect(store.setEntityLayer({ kind: 'prop', id: doc.props[1].id }, layer)).toBe(false)
    expect(store.updateProp(doc.props[1].id, { layerId: layer })).toBe(false)
    expect(store.updateLight(lamp, { layerId: undefined })).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.updateLayer(layer, { locked: false })).toBe(true)
    expect(store.updateProp(box, { name: 'Changed' })).toBe(true)
  })

  it('preserves a locked shared-wall boundary and its attached door throughout room edits', () => {
    const store = new WorldStore(createBlankWorld())
    const { roomId } = required(store.addRoom({ floorId: ground, polygonMm: rect(0, 0, 4000, 4000) }))
    const wall = verticalWalls(store.getSnapshot(), 4000)[0]
    const door = required(store.addOpening(wall.id, { kind: 'door', centerOffsetMm: 2000 }))
    const layer = required(store.addLayer('Fixed boundary'))
    expect(store.setEntityLayer({ kind: 'wall', id: wall.id }, layer)).toBe(true)
    expect(store.updateLayer(layer, { locked: true })).toBe(true)
    const before = store.getSnapshot()
    expect(store.toggleOpeningState(wall.id, door)).toBe(false)
    expect(store.updateOpening(wall.id, door, { secret: true })).toBe(false)
    expect(store.deleteOpening(wall.id, door)).toBe(false)
    expect(store.addRoom({ floorId: ground, polygonMm: rect(4000, 0, 6000, 1000) })).toBeNull()
    expect(store.deleteRoom(roomId)).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.updateRoom(roomId, { name: 'Renamed room' })).toBe(true)
    expect(store.getSnapshot().walls).toEqual(before.walls)
  })

  it('skips locked props, lights and notes in mixed batches and leaves all-locked batches out of history', () => {
    const doc = createBlankWorld()
    const position = { x: 1000, y: 700 }, delta = { x: 45, y: -27 }
    doc.layers = [{ id: 'fixed', name: 'Fixed', visible: true, locked: true, order: 1 }]
    const locked: BatchEntityRef[] = [], free: BatchEntityRef[] = []
    for (const group of ['fixed', 'free']) {
      const layerId = group === 'fixed' ? 'fixed' : undefined
      doc.props.push({ ...prop(ground, position), id: group + '-prop', layerId })
      doc.lights.push({ ...light(ground, position), id: group + '-light', layerId })
      doc.notes.push({ id: group + '-note', floorId: ground, positionMm: position, kind: 'note', text: group, visibility: 'public', layerId })
      for (const kind of ['prop', 'light', 'note'] as const) (layerId ? locked : free).push({ kind, id: group + '-' + kind })
    }
    const store = new WorldStore(doc), mixed = [...locked, ...free]
    expect(store.batchMoveEntities(ground, locked, delta)).toBe(false)
    expect(store.batchRotateProps([locked[0].id], 45)).toBe(false)
    expect(store.batchDeleteEntities(locked)).toBe(false)
    expect(store.canUndo()).toBe(false)
    expect(store.batchMoveEntities(ground, mixed, delta)).toBe(true)
    for (const key of ['props', 'lights', 'notes'] as const) {
      expect(store.getSnapshot()[key].map(entity => entity.positionMm)).toEqual([position, { x: 1045, y: 673 }])
    }
    expect(store.batchRotateProps([locked[0].id, free[0].id], 45)).toBe(true)
    expect(store.getSnapshot().props.map(p => p.rotationDeg)).toEqual([0, 45])
    const rotated = store.getSnapshot()
    expect(store.batchDeleteEntities(mixed)).toBe(true)
    for (const key of ['props', 'lights', 'notes'] as const) expect(store.getSnapshot()[key]).toEqual([rotated[key][0]])
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(rotated)
  })
})

describe('local prop sightlines', () => {
  it('fits integer crosses and longitudinal spines inside odd, narrow and deep footprints', () => {
    const defaults = (category: PropV2['category'], width: number, depth: number) =>
      buildDefaultPropSightlinesMm({ category, sizeMm: { width, depth, height: 0 } })
    expect(defaults('boulder', 301, 281)).toEqual([[{ x: -150, y: -140 }, { x: 150, y: 140 }], [{ x: -150, y: 140 }, { x: 150, y: -140 }]])
    expect(defaults('counter-kitchen', 1601, 301)).toEqual([[{ x: -800, y: 0 }, { x: 800, y: 0 }]])
    expect(defaults('tool-rack', 1, 7)).toEqual([[{ x: 0, y: -3 }, { x: 0, y: 3 }]])
    expect(defaults('crate', 1, 1)).toEqual([])
  })

  it('validates and clears segments atomically, and scales, rotates and rounds endpoints about the prop centre', () => {
    const store = new WorldStore(createBlankWorld())
    const id = required(store.addProp(prop(ground, { x: 1000, y: -200 }, { rotationDeg: 90, scale: 1.5 })))
    const segment: [PointMm, PointMm] = [{ x: -40, y: 20 }, { x: 20, y: -10 }]
    expect(store.setPropSightlines(id, [segment])).toBe(true)
    const saved = store.getSnapshot()
    expect(transformPropSightlinesToWorldMm(saved.props[0])).toEqual([[{ x: 970, y: -260 }, { x: 1015, y: -170 }]])
    expect(transformPropSightlinesToWorldMm({ ...saved.props[0], rotationDeg: -45, scale: undefined })).toEqual([
      [{ x: 986, y: -158 }, { x: 1007, y: -221 }],
    ])
    expect(transformPropSightlinesToWorldMm({ ...saved.props[0], scale: 0.001 })).toEqual([])
    const invalidSegments: [PointMm, PointMm][][] = [[[segment[0], segment[0]]], [[{ x: 0.5, y: 0 }, segment[1]]], Array(33).fill(segment)]
    for (const invalid of invalidSegments) {
      expect(store.setPropSightlines(id, invalid)).toBe(false)
    }
    expect(store.getSnapshot()).toBe(saved)
    expect(store.setPropSightlines(id, null)).toBe(true)
    expect(store.getSnapshot().props[0]).not.toHaveProperty('sightlineSegmentsMm')
    expect(transformPropSightlinesToWorldMm(store.getSnapshot().props[0])).toEqual([])
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(saved)
    expect(store.redo()).toBe(true)
    expect(store.setPropSightlines(id, null)).toBe(false)
  })
})

describe('floor heightfields and 3D stage modes', () => {
  const field = (): TerrainHeightfieldV2 => ({ originMm: { x: -250, y: 500 }, cellSizeMm: 250, cols: 2, rows: 3, rleMm: [2, -50000, 4, 50000] })

  it('sets, clears, undoes and redoes one floor in single snapshots independent of the input', () => {
    const store = new WorldStore(createBlankWorld())
    const upstairs = required(store.addFloor({ name: 'Upper' }))
    const initial = store.getSnapshot(), input = field(), listener = vi.fn()
    store.subscribe(listener)
    expect(store.setFloorHeightfield(ground, undefined)).toBe(false)
    expect(store.setFloorHeightfield('missing', input)).toBe(false)
    expect(store.setFloorHeightfield(upstairs, input)).toBe(true)
    const sculpted = store.getSnapshot()
    input.originMm.x++
    input.rleMm[1] = 100
    expect(sculpted.floors[0]).toBe(initial.floors[0])
    expect(sculpted.floors[1].heightfield).toEqual(field())
    expect(store.setFloorHeightfield(upstairs, field())).toBe(false)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(initial)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(sculpted)
    expect(store.setFloorHeightfield(upstairs, undefined)).toBe(true)
    const cleared = store.getSnapshot()
    expect(cleared.floors[1]).not.toHaveProperty('heightfield')
    expect(store.setFloorHeightfield(upstairs, undefined)).toBe(false)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(sculpted)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(cleared)
  })

  it('validates grid limits, signed integer elevations and complete positive RLE pairs at both boundaries', () => {
    const store = new WorldStore(createBlankWorld()), initial = store.getSnapshot()
    const invalid: Partial<TerrainHeightfieldV2>[] = [
      { originMm: { x: 0.5, y: 0 } }, { cellSizeMm: 249 }, { cellSizeMm: 10001 }, { cellSizeMm: 500.1 },
      { cols: 1 }, { cols: 258 }, { rows: 2.5 }, { rows: 258 }, { rleMm: [] }, { rleMm: [6, 0, 1] },
      { rleMm: [0, 0, 6, 2] }, { rleMm: [-1, 0, 7, 0] }, { rleMm: [2.5, 0, 3.5, 0] },
      { rleMm: [5, 0] }, { rleMm: [7, 0] }, { rleMm: [6, -50001] }, { rleMm: [6, 50001] },
      { rleMm: [6, 0.5] }, { rleMm: [6, NaN] }, { rleMm: [6, Infinity] },
    ]
    for (const patch of invalid) {
      const heightfield = { ...field(), ...patch }
      expect(store.setFloorHeightfield(ground, heightfield)).toBe(false)
      expect(() => parseWorldBlueprint({ ...initial, floors: [{ ...initial.floors[0], heightfield }] })).toThrow()
    }
    expect(store.getSnapshot()).toBe(initial)
    expect(store.undo()).toBe(false)
    expect(store.setFloorHeightfield(ground, { ...field(), cols: 257, rows: 257, cellSizeMm: 10000, rleMm: [257 * 257, 0] })).toBe(true)
  })

  it('keeps legacy blueprints sparse and round-trips explicit stage choices through undo, redo and JSON', () => {
    const initial = parseWorldBlueprint(JSON.stringify(createBlankWorld()))
    expect(initial.schemaVersion).toBe(2)
    expect(initial.environment).not.toHaveProperty('stageMode')
    expect(initial.floors[0]).not.toHaveProperty('heightfield')
    expect(() => parseWorldBlueprint({ ...initial, environment: { ...initial.environment, stageMode: 'ocean' } })).toThrow()
    const store = new WorldStore(initial)
    expect(store.setEnvironment({ stageMode: 'landscape' })).toBe(true)
    const landscape = store.getSnapshot()
    expect(store.setEnvironment({ stageMode: 'landscape' })).toBe(false)
    expect(parseWorldBlueprint(JSON.stringify(landscape)).environment.stageMode).toBe('landscape')
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().environment).not.toHaveProperty('stageMode')
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(landscape)
    expect(store.setEnvironment({ stageMode: 'plinth' })).toBe(true)
    expect(store.getSnapshot().environment.stageMode).toBe('plinth')
    expect(store.setEnvironment({ stageMode: undefined })).toBe(true)
    expect(store.getSnapshot().environment).not.toHaveProperty('stageMode')
  })

  it('gives both audiences independent height samples, origin and stage, including auto-fit floor bounds', () => {
    const doc = createBlankWorld(), floor = doc.floors[0]
    doc.terrainAreas = []
    doc.environment.stageMode = 'landscape'
    floor.heightfield = field()
    floor.boundsMm = { x: 0, y: 0, width: 0, height: 0 }
    const restored = parseWorldBlueprint(JSON.stringify(doc))
    for (const audience of ['gm', 'player'] as const) {
      const view = filterWorldForAudience(restored, audience)
      expect(view.environment.stageMode).toBe('landscape')
      expect(view.floor.heightfield).toEqual(field())
      expect(view.boundsMm).toEqual({ x: -250, y: 500, width: 250, height: 500 })
      view.environment.stageMode = 'plinth'
      view.floor.heightfield!.rleMm[0] = 100
      view.floor.heightfield!.originMm.y = 0
      expect(restored.environment.stageMode).toBe('landscape')
      expect(restored.floors[0].heightfield).toEqual(field())
    }
  })
})

describe('atmosphere mood edits', () => {
  it('sets and clears mood independently of other environment fields with undo and redo', () => {
    const doc = createBlankWorld()
    doc.environment.weathering = 'ruined'
    doc.environment.stageMode = 'plinth'
    const store = new WorldStore(doc)
    const before = store.getSnapshot()

    expect(store.setEnvironment({ mood: undefined })).toBe(false)
    expect(store.canUndo()).toBe(false)
    expect(store.setEnvironment({ mood: 'grim' })).toBe(true)
    const grim = store.getSnapshot()
    expect(grim.environment).toStrictEqual({ ...before.environment, mood: 'grim' })
    expect(parseWorldBlueprint(JSON.stringify(grim)).environment).toStrictEqual(grim.environment)
    expect(store.setEnvironment({ mood: 'grim' })).toBe(false)
    roundTrip(store, before)

    expect(store.setEnvironment({ mood: undefined })).toBe(true)
    const cleared = store.getSnapshot()
    expect(cleared.environment).toStrictEqual(before.environment)
    expect(cleared.environment).not.toHaveProperty('mood')
    expect(parseWorldBlueprint(JSON.stringify(cleared)).environment).toStrictEqual(before.environment)
    expect(store.setEnvironment({ mood: undefined })).toBe(false)
    roundTrip(store, grim)
  })
})

describe('lighting look edits', () => {
  it('sets, switches and removes only the look with one undo step each', () => {
    const doc = createBlankWorld()
    doc.environment = { ...doc.environment, mood: 'grim', weather: 'fog', timeOfDay: 'night', weathering: 'weathered' }
    const store = new WorldStore(doc)
    const before = store.getSnapshot()

    expect(store.setEnvironment({ lookStyle: undefined })).toBe(false)
    expect(store.canUndo()).toBe(false)
    expect(store.setEnvironment({ lookStyle: 'monumental' })).toBe(true)
    const monumental = store.getSnapshot()
    expect(monumental.environment).toStrictEqual({ ...before.environment, lookStyle: 'monumental' })
    expect(store.setEnvironment({ lookStyle: 'monumental' })).toBe(false)
    roundTrip(store, before)

    expect(store.setEnvironment({ lookStyle: 'miniature' })).toBe(true)
    const miniature = store.getSnapshot()
    expect(miniature.environment).toStrictEqual({ ...before.environment, lookStyle: 'miniature' })
    roundTrip(store, monumental)

    expect(store.setEnvironment({ lookStyle: undefined })).toBe(true)
    const cleared = store.getSnapshot()
    expect(cleared.environment).toStrictEqual(before.environment)
    expect(cleared.environment).not.toHaveProperty('lookStyle')
    expect(store.setEnvironment({ lookStyle: undefined })).toBe(false)
    roundTrip(store, miniature)
  })
})

describe('native starter worlds', () => {
  it.each([
    ['outdoor', 24000, 18000, 'ground-grass', 'fantasy-medieval'],
    ['indoor', 18000, 14000, 'wood-floor', 'fantasy-medieval'],
    ['cyberpunk', 24000, 18000, 'basalt-floor', 'cyberpunk-industrial'],
  ] as const)('creates a validated %s canvas with its own default ground', (theme, width, height, material, packId) => {
    const doc = parseWorldBlueprint(createBlankWorld({ theme }))
    expect(doc.packId).toBe(packId)
    expect(doc.floors[0].boundsMm).toEqual({ x: 0, y: 0, width, height })
    expect(doc.terrainAreas[0]).toMatchObject({ material, polygonMm: rect(0, 0, width, height), visibility: 'public' })
    expect(doc).toMatchObject({ buildings: [], rooms: [], walls: [], props: [], lights: [] })
    if (theme === 'cyberpunk') expect(doc.environment).toMatchObject({ timeOfDay: 'night', weather: 'rain' })
  })

  it('defaults outdoor map projects to landscape with a natural surface', () => {
    const project = createBlankMapProject({ theme: 'outdoor' })
    expect(project.environment.stageMode).toBe('landscape')
    expect(project.floors[0].nature).toEqual(createNaturalSurface())
    expect(createBlankMapProject()).toStrictEqual(project)
    expect(parseWorldBlueprint(JSON.stringify(project))).toStrictEqual(project)
    expect(createBlankWorld().environment).not.toHaveProperty('stageMode')
  })

  it.each(['indoor', 'cyberpunk'] as const)('keeps %s map projects on the default plinth', theme => {
    const project = createBlankMapProject({ theme })
    expect(project.environment).not.toHaveProperty('stageMode')
    expect(project.floors[0]).not.toHaveProperty('nature')
  })

  it('honors custom dimensions and returns independent blueprints', () => {
    const initial = createBlankWorld({ name: 'My Canvas', widthMm: 9000, heightMm: 7000 })
    const other = createBlankWorld({ name: 'My Canvas', widthMm: 9000, heightMm: 7000 })
    expect(parseWorldBlueprint(initial)).toEqual(other)
    initial.floors[0].boundsMm.width = 200
    initial.terrainAreas[0].polygonMm[0].x = 200
    expect(other.name).toBe('My Canvas')
    expect(other.floors[0].boundsMm.width).toBe(9000)
    expect(other.terrainAreas[0].polygonMm[0].x).toBe(0)
  })

  it('builds the hub with an open player route and a hidden server vault', () => {
    const doc = parseWorldBlueprint(createCyberpunkHubStarter())
    expect(doc).toEqual(createCyberpunkHubStarter())
    expect(doc.packId).toBe('cyberpunk-industrial')
    expect(doc.buildings).toHaveLength(1)
    expect(doc.rooms.map(room => room.name)).toEqual(['Cargo Dock', 'Control Room', 'Server Vault'])
    expect(doc.walls.filter(wall => wall.roomIds.length === 2)).toHaveLength(2)
    expect(doc.terrainAreas.some(area => area.kind === 'water')).toBe(true)
    expect(doc.paths.some(path => path.kind === 'bridge')).toBe(true)
    expect(doc.props.some(item => item.name.includes('Console'))).toBe(true)
    expect(doc.lights.length).toBeGreaterThan(0)
    const player = filterWorldForAudience(doc, 'player')
    expect(player.rooms.map(room => room.name)).toEqual(['Cargo Dock', 'Control Room'])
    const openings = player.walls.flatMap(wall => wall.openings)
    expect(openings.filter(opening => opening.kind === 'door' && opening.state === 'open').map(opening => opening.id).sort()).toEqual([
      'bridge-access', 'dock-control-door', 'loading-door',
    ])
    expect(openings.some(opening => opening.id === 'control-viewport' && opening.kind === 'window')).toBe(true)
    expect(player.privacyMasks).toHaveLength(1)
    expect(JSON.stringify(player)).not.toMatch(/Server Vault|server-access|vault-server|vault-light|vault-clue|vault-mask/)
  })
})
