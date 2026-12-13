import { describe, expect, it, vi } from 'vitest'
import { WorldStore } from './commands.js'
import { ExtensionRegistry } from './extensions.js'
import { expandedBoundsMm } from './floor-bounds.js'
import { createBlankWorld } from './starter-scenes.js'
import { previewRoomBoundaryMm } from './topology.js'
import type { BoundsMm, PointMm } from './world.js'

const floorId = 'ground'
const bounds: BoundsMm = { x: 0, y: 0, width: 12000, height: 8000 }
const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]
const blank = () => createBlankWorld({ theme: 'indoor', widthMm: bounds.width, heightMm: bounds.height })
const terrain = {
  floorId, kind: 'ground', elevationMm: 0, material: 'ground-loam', priority: 2, visibility: 'public',
} as const
const path = {
  floorId, kind: 'road', widthMm: 800, elevationMm: 0, material: 'path-gravel', visibility: 'public',
} as const

describe('drawing beyond floor bounds', () => {
  it('reuses the original limits when all points are inside and expands exactly the crossed edges', () => {
    expect(expandedBoundsMm(bounds, [])).toBe(bounds)
    expect(expandedBoundsMm(bounds, rect(0, 0, 12000, 8000))).toBe(bounds)
    expect(expandedBoundsMm(bounds, [{ x: -275, y: 9000 }, { x: 15600, y: 6000 }]))
      .toEqual({ x: -275, y: 0, width: 15875, height: 9000 })
    expect(bounds).toEqual({ x: 0, y: 0, width: 12000, height: 8000 })
  })

  it('preserves fixed bounds for callers using defaults or passing a registry alone', () => {
    for (const options of [undefined, new ExtensionRegistry(), { expandFloorBounds: false }]) {
      const store = new WorldStore(blank(), options)
      expect(store.addRoom({ floorId, polygonMm: rect(11000, 1000, 16000, 4000) })).not.toBeNull()
      expect(store.getSnapshot().floors[0].boundsMm).toEqual(bounds)
    }
  })

  it('adds the stable and its new extent in one snapshot while keeping the inn, door, underlay and terrain in place', () => {
    const world = blank()
    world.assets.plan = { id: 'plan', mimeType: 'image/png', pixelWidth: 100, pixelHeight: 100 }
    world.floors[0].underlay = { assetId: 'plan', boundsMm: { ...bounds }, opacity: 0.45, visibility: 'gm' }
    world.floors[0].heightfield = { originMm: { x: 500, y: 1000 }, cellSizeMm: 1000, cols: 2, rows: 2, rleMm: [2, 0, 2, 200] }
    const store = new WorldStore(world, { extensions: new ExtensionRegistry(), expandFloorBounds: true })
    store.addFloor({ name: 'Upper' })
    const inn = store.addRoom({ floorId, name: 'Inn', polygonMm: rect(8000, 2000, 12000, 6000) })!
    const eastWall = store.getSnapshot().walls.find(wall => wall.startMm.x === 12000 && wall.endMm.x === 12000)!
    const door = store.addOpening(eastWall.id, { kind: 'door', centerOffsetMm: 2000 })!
    store.addTerrainArea({ ...terrain, polygonMm: rect(100, 250, 6500, 3500) })
    const before = store.getSnapshot()
    const notified = vi.fn()
    store.subscribe(notified)

    const stable = store.addRoom({ floorId, name: 'Stable', polygonMm: rect(12000, 2000, 16000, 6000) })!
    const after = store.getSnapshot()
    expect(notified).toHaveBeenCalledExactlyOnceWith(after)
    expect(after.floors[0]).toEqual({ ...before.floors[0], boundsMm: { ...bounds, width: 16000 } })
    expect(after.floors[1]).toEqual(before.floors[1])
    expect(after.terrainAreas).toEqual(before.terrainAreas)
    expect(after.assets).toEqual(before.assets)
    expect(after.rooms).toContainEqual(before.rooms[0])
    expect(after.walls.find(wall => wall.id === eastWall.id)).toMatchObject({
      roomIds: [inn.roomId, stable.roomId], openings: [{ id: door, centerOffsetMm: 2000 }],
    })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(after)
    expect(store.deleteRoom(stable.roomId)).toBe(true)
    expect(store.getSnapshot().floors[0].boundsMm).toEqual(after.floors[0].boundsMm)
  })

  it('uses committed room corners after snapping to a nearby shared wall', () => {
    const store = new WorldStore(blank(), { expandFloorBounds: true })
    expect(store.addWall({ floorId, startMm: { x: 12000, y: 2000 }, endMm: { x: 12000, y: 6000 } })).not.toBeNull()
    expect(store.addRoom({ floorId, polygonMm: rect(8000, 2000, 12020, 6000) })).not.toBeNull()
    const after = store.getSnapshot()
    expect(after.rooms[0].polygonMm).toEqual(rect(8000, 2000, 12000, 6000))
    expect(after.floors[0].boundsMm).toEqual(bounds)
  })

  it.each([{ wallX: 12000, draftX: 12020 }, { wallX: 12020, draftX: 11998 }])(
    'matches committed bounds for a draft edge at $draftX mm snapping to a wall at $wallX mm',
    ({ wallX, draftX }) => {
      const existing = new WorldStore(blank())
      expect(existing.addWall({ floorId, startMm: { x: wallX, y: 2000 }, endMm: { x: wallX, y: 6000 } })).not.toBeNull()
      const store = new WorldStore(existing.getSnapshot(), { expandFloorBounds: true })
      const before = store.getSnapshot()
      const draft = rect(8000, 2000, draftX, 6000)
      const preview = previewRoomBoundaryMm(draft, before.walls)
      expect(preview).toEqual(rect(8000, 2000, wallX, 6000))
      expect(store.getSnapshot()).toBe(before)

      expect(store.addRoom({ floorId, polygonMm: draft })).not.toBeNull()
      expect(store.getSnapshot().rooms[0].polygonMm).toEqual(preview)
      expect(store.getSnapshot().floors[0].boundsMm).toEqual({ ...bounds, width: wallX })
      expect(expandedBoundsMm(bounds, preview!)).toEqual(store.getSnapshot().floors[0].boundsMm)
    },
  )

  it('retains the neighboring shared edge when previewing a reshape but drops the original exclusive edge', () => {
    const store = new WorldStore(blank(), { expandFloorBounds: true })
    expect(store.addRoom({ floorId, polygonMm: rect(4000, 2000, 8000, 6000) })).not.toBeNull()
    const edited = store.addRoom({ floorId, polygonMm: rect(8000, 2000, 12000, 6000) })!
    const before = store.getSnapshot()
    const draft = rect(8020, 2000, 12020, 6000)
    const preview = previewRoomBoundaryMm(draft, before.walls, edited.roomId)
    expect(preview).toEqual(rect(8000, 2000, 12020, 6000))
    expect(store.getSnapshot()).toBe(before)
    expect(store.reshapeRoom(edited.roomId, draft)).toBe(true)
    expect(store.getSnapshot().rooms.find(room => room.id === edited.roomId)?.polygonMm).toEqual(preview)
    expect(store.getSnapshot().floors[0].boundsMm).toEqual({ ...bounds, width: 12020 })
  })

  it('rejects self-intersecting, undersized edit and collapsed snapped contours', () => {
    expect(previewRoomBoundaryMm([{ x: 0, y: 0 }, { x: 5000, y: 5000 }, { x: 5000, y: 0 }, { x: 0, y: 5000 }], [])).toBeNull()
    expect(previewRoomBoundaryMm(rect(0, 0, 20, 20), [], 'edited')).toBeNull()
    const store = new WorldStore(blank())
    expect(store.addWall({ floorId, startMm: { x: 12000, y: 2000 }, endMm: { x: 12000, y: 6000 } })).not.toBeNull()
    expect(previewRoomBoundaryMm(rect(11980, 2000, 11999, 6000), store.getSnapshot().walls)).toBeNull()
  })

  it('expands after moving or reshaping a room', () => {
    const store = new WorldStore(blank(), { expandFloorBounds: true })
    const westEdge = store.addRoom({ floorId, polygonMm: rect(0, 1000, 3000, 5000) })!
    expect(store.moveRoom(westEdge.roomId, { x: -1000, y: -2000 })).toBe(true)
    expect(store.getSnapshot().floors[0].boundsMm).toEqual({ x: -1000, y: -1000, width: 13000, height: 9000 })
    expect(store.reshapeRoom(westEdge.roomId, rect(-1800, -1000, 2000, 3000))).toBe(true)
    expect(store.getSnapshot().floors[0].boundsMm).toEqual({ x: -1800, y: -1000, width: 13800, height: 9000 })
  })

  it('expands for standalone walls and wall chains without padding for thickness', () => {
    const store = new WorldStore(blank(), { expandFloorBounds: true })
    const wall = store.addWall({ floorId, startMm: { x: -250, y: 4000 }, endMm: { x: 2000, y: 4000 }, thicknessMm: 500 })!
    expect(store.getSnapshot().floors[0].boundsMm).toEqual({ ...bounds, x: -250, width: 12250 })
    expect(store.updateWallGeometry(wall, { endMm: { x: 14800, y: 4000 } })).toBe(true)
    expect(store.getSnapshot().floors[0].boundsMm).toEqual({ ...bounds, x: -250, width: 15050 })
    expect(store.moveWall(wall, { x: 0, y: -5000 })).toBe(true)
    const before = store.getSnapshot()
    const chain = store.addWallChain({
      floorId, pointsMm: [{ x: 11000, y: 7500 }, { x: 14001.2, y: 8500.4 }, { x: 18000, y: 9000 }],
    })
    expect(chain).toHaveLength(2)
    expect(store.getSnapshot().floors[0].boundsMm).toEqual({ x: -250, y: -1000, width: 18250, height: 10000 })
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
  })

  it('expands for added, reshaped and moved terrain areas and paths on the edited floor only', () => {
    const store = new WorldStore(blank(), { expandFloorBounds: true })
    const upper = store.addFloor({ name: 'Upper' })!
    const ground = store.getSnapshot().floors[0]
    const area = store.addTerrainArea({ ...terrain, floorId: upper, polygonMm: rect(1000, 2000, 4000, 9000) })!
    expect(store.getSnapshot().floors[1].boundsMm).toEqual({ ...bounds, height: 9000 })
    expect(store.updateTerrainArea(area, { polygonMm: rect(1000, 2000, 5000, 10000) })).toBe(true)
    expect(store.getSnapshot().floors[1].boundsMm).toEqual({ ...bounds, height: 10000 })
    expect(store.moveTerrainArea(area, { x: -1500, y: 0 })).toBe(true)
    expect(store.getSnapshot().floors[1].boundsMm).toEqual({ x: -500, y: 0, width: 12500, height: 10000 })

    const road = store.addPath({ ...path, floorId: upper, centerlineMm: [{ x: 10000, y: 3000 }, { x: 13000, y: 3000 }] })!
    expect(store.getSnapshot().floors[1].boundsMm).toEqual({ x: -500, y: 0, width: 13500, height: 10000 })
    expect(store.updatePath(road, { centerlineMm: [{ x: 12500, y: 3000 }, { x: 14000, y: 3000 }] })).toBe(true)
    expect(store.movePath(road, { x: 500, y: -3500 })).toBe(true)
    expect(store.getSnapshot().floors[1].boundsMm).toEqual({ x: -500, y: -500, width: 15000, height: 10500 })
    expect(store.getSnapshot().floors[0]).toEqual(ground)
  })

  it('rejects invalid or locked edits without changing the map or leaving a history entry', () => {
    const doc = blank()
    doc.layers = [{ id: 'locked', name: 'Locked', order: 0, visible: true, locked: true }]
    const store = new WorldStore(doc, { expandFloorBounds: true })
    const before = store.getSnapshot()
    const outside = { x: 16000, y: 8000 }
    expect(store.addRoom({ floorId, polygonMm: [outside, outside, outside] })).toBeNull()
    expect(store.addWall({ floorId, startMm: outside, endMm: outside })).toBeNull()
    expect(store.addWallChain({ floorId, layerId: 'locked', pointsMm: [{ x: 0, y: 0 }, outside] })).toEqual([])
    expect(store.addTerrainArea({ ...terrain, layerId: 'locked', polygonMm: rect(14000, 0, 16000, 8000) })).toBeNull()
    expect(store.addPath({ ...path, widthMm: 0, centerlineMm: [{ x: 0, y: 0 }, outside] })).toBeNull()
    expect(store.getSnapshot()).toBe(before)
    expect(store.canUndo()).toBe(false)
  })
})
