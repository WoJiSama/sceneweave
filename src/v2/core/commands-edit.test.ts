import { describe, expect, it, vi } from 'vitest'
import { filterWorldForAudience, pointInPolygonMm } from './audience.js'
import { buildDefaultPropSightlinesMm, isLayerHidden, isLayerLocked, transformPropSightlinesToWorldMm, WorldStore } from './commands.js'
import type { BatchEntityRef } from './commands.js'
import { createBlankWorld, createCyberpunkHubStarter } from './starter-scenes.js'
import { addRoomWithSharedWalls, clampOpeningOnWall, computeClearanceWarnings, distancePointToSegmentMm, wallLengthMm } from './topology.js'
import { parseWorldBlueprint } from './validate.js'
import type { EmbeddedAssetV2, LightV2, PointMm, PropV2, TerrainHeightfieldV2, WorldDocumentV2 } from './world.js'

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

const image: EmbeddedAssetV2 = { id: 'cargo-image', mimeType: 'image/png', pixelWidth: 2, pixelHeight: 2 }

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

  function roundTrip(store: WorldStore, before: WorldDocumentV2) {
    const after = store.getSnapshot()
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(after)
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
