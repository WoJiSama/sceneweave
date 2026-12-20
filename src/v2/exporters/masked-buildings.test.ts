import { describe, expect, it } from 'vitest'
import { createBlankWorld, filterWorldForAudience, layoutBuildingDetails, WorldStore } from '@sceneweave/core'
import { buildUvttDocument } from './uvtt-exporter.js'

const rect = (x: number, y: number, w: number, h: number) => [
  { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
]

function fixture() {
  const base = createBlankWorld({ theme: 'indoor', widthMm: 16_000, heightMm: 9000 })
  const floorId = base.floors[0].id
  const store = new WorldStore(base)
  const room = store.addRoom({ floorId, polygonMm: rect(2000, 2000, 5000, 4000) })!
  const wall = store.getSnapshot().walls[0]
  function opening() {
    const id = store.addOpening(wall.id, { kind: 'door', centerOffsetMm: 1000, widthMm: 850 })!
    store.updateBuildingProfile(room.buildingId, { attachments: { doorLantern: true } })
    return id
  }
  const player = () => filterWorldForAudience(store.getSnapshot(), 'player')
  return { store, floorId, room, opening, wall, player }
}

describe('masking building details and stairs for player delivery', () => {
  it('keeps the first cover effective when an unrelated room-preserving cover is added or redone', () => {
    const { store, floorId, opening, room, player } = fixture()
    opening()
    const id = store.addProp({ floorId, roomId: room.roomId, name: 'private box', category: 'crate',
      positionMm: { x: 3000, y: 2600 }, elevationMm: 0, rotationDeg: 0, sizeMm: { width: 500, depth: 500, height: 400 },
      layer: 'object', visibility: 'public' })
    expect(id).toBeTruthy()
    store.addPrivacyMask({ floorId, polygonMm: rect(2300, 1500, 1600, 1500), preservePublicRooms: false })
    const closed = () => {
      const view = player()
      expect(view.props).toEqual([])
      expect(buildUvttDocument(view).portals).toEqual([])
      expect(layoutBuildingDetails(view, view.rooms[0], view.buildings[0]).attachments).toEqual([])
    }
    closed()
    store.addPrivacyMask({ floorId, polygonMm: rect(5100, 2200, 3000, 4400), preservePublicRooms: true })
    closed()
    expect(store.undo()).toBe(true)
    closed()
    expect(store.redo()).toBe(true)
    closed()
  })

  it.each([undefined, true])('does not regenerate a hidden entrance on an approaching road with autoDoor=%s', autoDoor => {
    const { store, floorId, wall, opening, room, player } = fixture()
    const id = opening()
    store.setWorldRelations({ enabled: true })
    if (autoDoor) store.setEntityAutoRelations({ kind: 'room', id: room.roomId }, { autoDoor })
    const road = store.addPath({ floorId, kind: 'road', centerlineMm: [{ x: 3000, y: 0 }, { x: 3000, y: 1900 }],
      widthMm: 1000, material: 'path-gravel', elevationMm: 0, visibility: 'public' })!
    expect(road).toBeTruthy()
    expect(store.updateOpening(wall.id, id, { secret: true, revealed: false, gmNote: 'sealed entrance' })).toBe(true)
    const view = player()
    expect(buildUvttDocument(view).portals).toEqual([])
    expect(layoutBuildingDetails(view, view.rooms[0], view.buildings[0]).attachments).toEqual([])
    expect(JSON.stringify(view)).not.toMatch(/sealed entrance|reservedDoorWalls|opening-1/)
    expect(view.derivedRelations?.records.some(r => r.kind === 'room-road-door')).toBe(false)
    expect(store.updateOpening(wall.id, id, { revealed: true })).toBe(true)
    expect(player().walls.flatMap(w => w.openings.map(o => o.id))).toEqual([id])
    expect(buildUvttDocument(player()).portals).toHaveLength(1)
    expect(store.undo()).toBe(true)
    expect(buildUvttDocument(player()).portals).toEqual([])
    if (autoDoor) {
      expect(store.movePath(road, { x: 0, y: 6100 })).toBe(true)
      const publicWall = player().walls.find(w => w.openings.length)
      expect(publicWall).toBeDefined()
      expect(publicWall!.id).not.toBe(wall.id)
    }
  })

  it('reserves an authored secret on a shared division or a crossed freestanding wall before fusion', () => {
    const { store, floorId, room, player } = fixture()
    store.addRoom({ floorId, polygonMm: rect(7000, 2000, 5000, 4000) })
    const shared = store.getSnapshot().walls.find(w => w.roomIds.length === 2)!
    store.setWorldRelations({ enabled: true })
    store.setRoomFusionMode(room.roomId, 'party-door')
    const wall = store.addWall({ floorId, startMm: { x: 1000, y: 7500 }, endMm: { x: 7000, y: 7500 } })!
    store.addPath({ floorId, kind: 'road', centerlineMm: [{ x: 3500, y: 6600 }, { x: 3500, y: 8800 }],
      widthMm: 1200, material: 'path-gravel', elevationMm: 0, visibility: 'public' })
    const entrances = () => player().walls.filter(w => w.id === wall || w.id === shared.id).flatMap(w => w.openings)
    expect(entrances()).toHaveLength(2)
    const ids = [wall, shared.id].map(w => {
      const id = store.addOpening(w, { kind: 'door', widthMm: 850, centerOffsetMm: 1600 })!
      expect(store.updateOpening(w, id, { secret: true, revealed: false })).toBe(true)
      return id
    })
    expect(entrances()).toEqual([])
    expect(store.updateOpening(wall, ids[0], { revealed: true })).toBe(true)
    expect(store.updateOpening(shared.id, ids[1], { revealed: true })).toBe(true)
    expect(entrances().map(o => o.id).sort()).toEqual(ids.sort())
  })

  it('closes the sightline and drops a fully masked door together with its lamp outside the mask', () => {
    const { store, floorId, room, opening, player } = fixture()
    const id = opening()
    const lamp = layoutBuildingDetails(player(), player().rooms[0], player().buildings[0]).attachments[0]
    expect(lamp.kind).toBe('door-lantern')
    expect(lamp.positionMm.x).toBeGreaterThan(3450)
    store.upsertBuildingAttachmentOverride(room.buildingId, { id: lamp.id, kind: lamp.kind, color: '#ff9900' }, room.roomId)
    store.addPrivacyMask({ floorId, polygonMm: rect(2500, 1800, 950, 400), preservePublicRooms: false })
    const view = player()
    const uvtt = buildUvttDocument(view, { gridSizeMm: 1000 })
    expect(uvtt.portals).toEqual([])
    expect(uvtt.line_of_sight).toContainEqual([{ x: 2, y: 2 }, { x: 7, y: 2 }])
    expect(JSON.stringify(view)).not.toContain(id)
    expect(layoutBuildingDetails(view, view.rooms[0], view.buildings[0]).attachments).toEqual([])
    expect(buildUvttDocument(filterWorldForAudience(store.getSnapshot(), 'gm')).portals).toHaveLength(1)
    expect(store.undo()).toBe(true)
    expect(buildUvttDocument(player()).portals).toHaveLength(1)
  })

  it('removes a generated party door from both wall data and relationship lookups', () => {
    const { store, floorId, room, player } = fixture()
    store.addRoom({ floorId, polygonMm: rect(7000, 2000, 5000, 4000) })
    store.setWorldRelations({ enabled: true })
    store.setRoomFusionMode(room.roomId, 'party-door')
    const opening = player().walls.flatMap(w => w.openings)[0]
    expect(opening).toBeDefined()
    store.addPrivacyMask({ floorId, polygonMm: rect(6000, 3000, 2000, 2000), preservePublicRooms: false })
    const view = player()
    expect(view.walls.flatMap(w => w.openings)).toEqual([])
    expect(view.derivedRelations?.byEntityId[opening.id]).toBeUndefined()
    expect(view.derivedRelations?.records.some(record => record.entityId === opening.id)).toBe(false)
    expect(buildUvttDocument(view).portals).toEqual([])
  })

  it('preserves a visible threshold even when the two ends and center of a door fall in a concave mask', () => {
    const { store, floorId, opening, player } = fixture()
    opening()
    store.addPrivacyMask({ floorId, preservePublicRooms: false, polygonMm: [
      { x: 2400, y: 1600 }, { x: 3700, y: 1600 }, { x: 3700, y: 2400 }, { x: 2800, y: 2400 },
      { x: 2800, y: 1900 }, { x: 2700, y: 1900 }, { x: 2700, y: 2400 }, { x: 2400, y: 2400 },
    ] })
    expect(buildUvttDocument(player()).portals).toHaveLength(1)
    store.undo()
    store.addPrivacyMask({ floorId, preservePublicRooms: true, polygonMm: rect(1000, 1000, 8000, 7000) })
    expect(buildUvttDocument(player()).portals).toHaveLength(1)
  })

  it('checks the interior of the stair flight against masks on both floors', () => {
    const { store, floorId, room, player } = fixture()
    store.setBuildingStoreys(room.buildingId, 3)
    const upper = store.promoteStoreyToInteriorFloor(room.roomId, 2)!
    const stairs = player().paths[0]
    const a = stairs.centerlineMm[0], b = stairs.centerlineMm.at(-1)!
    for (const id of [floorId, upper.floorId]) {
      store.addPrivacyMask({ floorId: id, preservePublicRooms: false,
        polygonMm: rect(Math.round((a.x + b.x) / 2) - 70, Math.round((a.y + b.y) / 2) - 70, 140, 140) })
      expect(player().paths).toHaveLength(0)
      expect(filterWorldForAudience(store.getSnapshot(), 'gm').paths).toHaveLength(1)
      store.undo()
    }
  })
})
