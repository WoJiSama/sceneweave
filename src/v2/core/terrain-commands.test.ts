import { describe, expect, it, vi } from 'vitest'
import { WorldStore } from './commands.js'
import { createBlankWorld } from './starter-scenes.js'
import { parseWorldBlueprint } from './validate.js'
import type { PathV2, TerrainAreaV2, TerrainHeightfieldV2 } from './world.js'

const field = (value: number): TerrainHeightfieldV2 => ({
  originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols: 5, rows: 4, rleMm: [20, value],
})
const road = (): Omit<PathV2, 'id'> => ({
  kind: 'road', material: 'path-cobble', floorId: 'upper', elevationMm: 4000, widthMm: 1200, visibility: 'public',
  centerlineMm: [{ x: -1000, y: 1000 }, { x: 3000, y: -2000 }, { x: 5000, y: 4000 }],
})
const graded = (): TerrainHeightfieldV2 => ({
  originMm: { x: -1000, y: -2000 }, cellSizeMm: 1000, cols: 7, rows: 7, rleMm: [14, 250, 21, 0, 14, -250],
})
function map(water: Partial<TerrainAreaV2> = {}) {
  const doc = createBlankWorld({ widthMm: 4000, heightMm: 3000 })
  doc.floors[0].heightfield = field(500)
  doc.floors.push({ ...doc.floors[0], id: 'upper', name: 'Upper', index: 1, elevationMm: 4000, heightfield: field(250) })
  doc.layers = [
    { id: 'hidden', name: 'Hidden', order: 0, visible: false, locked: false },
    { id: 'locked', name: 'Locked', order: 1, visible: true, locked: true },
  ]
  doc.terrainAreas.push({
    id: 'pool', floorId: 'upper', kind: 'water', material: 'water-stream', priority: 1, elevationMm: 3700, visibility: 'public',
    polygonMm: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }],
    fluid: { liquid: 'water', mode: 'river', bank: 'auto', bankWidthMm: 600, speedMmPerSec: 530,
      centerlineMm: [{ x: 0, y: 1000 }, { x: 4000, y: 1000 }] },
    ...water,
  })
  return doc
}

describe('WorldStore.addGradedRoad', () => {
  it('adds the path, expands only its floor and replaces the correct relief in one reversible edit', () => {
    const store = new WorldStore(map(), { expandFloorBounds: true })
    const before = store.getSnapshot(), listener = vi.fn()
    store.subscribe(listener)
    const input = road(), grid = graded()
    const id = store.addGradedRoad(input, grid)
    expect(id).toBeTruthy()
    const after = store.getSnapshot()
    input.centerlineMm[0].x = 0
    grid.rleMm[1] = 1000
    expect(after.paths).toEqual([{ ...road(), id }])
    expect(after.floors[0]).toEqual(before.floors[0])
    expect(after.floors[1]).toEqual({ ...before.floors[1], heightfield: graded(),
      boundsMm: { x: -1000, y: -2000, width: 6000, height: 6000 } })
    expect(after.terrainAreas).toEqual(before.terrainAreas)
    expect(parseWorldBlueprint(JSON.stringify(after))).toEqual(after)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.undo()).toBe(false)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(after)
  })

  it('respects the existing non-expanding store option', () => {
    const store = new WorldStore(map())
    const before = store.getSnapshot()
    expect(store.addGradedRoad(road(), graded())).toBeTruthy()
    expect(store.getSnapshot().floors[1].boundsMm).toEqual(before.floors[1].boundsMm)
  })

  it('rejects invalid paths and grids without touching any floor, including after undo', () => {
    const store = new WorldStore(map(), { expandFloorBounds: true })
    const before = store.getSnapshot()
    const id = store.addGradedRoad(road(), graded())!
    const accepted = store.getSnapshot()
    expect(store.undo()).toBe(true)
    const listener = vi.fn()
    store.subscribe(listener)
    const invalid: Partial<PathV2>[] = [
      { id }, { id: 'pool' }, { floorId: 'missing' }, { layerId: 'missing' }, { kind: 'bridge' },
      { kind: 'stairs' }, { visibility: 'gm' }, { layerId: 'locked' }, { layerId: 'hidden' },
      { widthMm: 0 }, { centerlineMm: [{ x: 0, y: 500 }] },
    ]
    for (const patch of invalid) expect(store.addGradedRoad({ ...road(), ...patch }, graded())).toBeNull()
    expect(store.addGradedRoad(road(), { ...graded(), rleMm: [48, 0] })).toBeNull()
    expect(store.addGradedRoad(road(), { ...graded(), rleMm: [49, 50001] })).toBeNull()
    expect(store.addGradedRoad(road(), undefined!)).toBeNull()
    expect(store.getSnapshot()).toBe(before)
    expect(listener).not.toHaveBeenCalled()
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(accepted)
  })
})

describe('WorldStore.excavateWaterBed', () => {
  it('sets the physical bed and explicit water level, preserving the flow and other floors in one undo step', () => {
    const store = new WorldStore(map())
    const before = store.getSnapshot(), listener = vi.fn()
    store.subscribe(listener)
    const grid = field(-1200)
    expect(store.excavateWaterBed('pool', 4100, 1300, grid)).toBe(true)
    const after = store.getSnapshot()
    grid.rleMm[1] = -4000
    expect(after.terrainAreas[1]).toEqual({
      ...before.terrainAreas[1], elevationMm: 2800,
      fluid: { ...before.terrainAreas[1].fluid, surfaceElevationMm: 4100, depthMm: 1300 },
    })
    expect(after.terrainAreas[0]).toEqual(before.terrainAreas[0])
    expect(after.floors[0]).toEqual(before.floors[0])
    expect(after.floors[1].heightfield).toEqual(field(-1200))
    expect(parseWorldBlueprint(JSON.stringify(after))).toEqual(after)
    expect(store.excavateWaterBed('pool', 4100, 1300, field(-1200))).toBe(false)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot()).toBe(before)
    expect(store.undo()).toBe(false)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot()).toBe(after)
  })

  it('keeps an already deeper bed and the entire existing relief when no new grid is supplied', () => {
    const store = new WorldStore(map({ fluid: undefined, elevationMm: 1500 }))
    const before = store.getSnapshot()
    expect(store.excavateWaterBed('pool', 4000, 700)).toBe(true)
    expect(store.getSnapshot().floors).toEqual(before.floors)
    expect(store.getSnapshot().terrainAreas[1]).toMatchObject({
      elevationMm: 1500, fluid: { liquid: 'water', mode: 'still', bank: 'auto', surfaceElevationMm: 4000, depthMm: 700 },
    })
  })

  it.each([{ visibility: 'gm' as const }, { layerId: 'hidden' }, { layerId: 'locked' }])('refuses restricted water %j', patch => {
    const store = new WorldStore(map(patch))
    const before = store.getSnapshot()
    expect(store.excavateWaterBed('pool', 4000, 1200, field(-1200))).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(store.undo()).toBe(false)
  })

  it('keeps the old bed, water and terrain if either part of the command fails', () => {
    const store = new WorldStore(map())
    const before = store.getSnapshot(), listener = vi.fn()
    store.subscribe(listener)
    for (const id of ['base-ground', 'missing']) expect(store.excavateWaterBed(id, 4000, 800, field(-800))).toBe(false)
    for (const [surface, depth] of [[4000.5, 800], [NaN, 800], [4000, 0], [4000, 800.1], [4000, 100001], [110000, 900]]) {
      expect(store.excavateWaterBed('pool', surface, depth, field(-800))).toBe(false)
    }
    expect(store.excavateWaterBed('pool', 4000, 800, { ...field(-800), rows: 3 })).toBe(false)
    expect(store.excavateWaterBed('pool', 4000, 800, null!)).toBe(false)
    expect(store.getSnapshot()).toBe(before)
    expect(listener).not.toHaveBeenCalled()
    expect(store.undo()).toBe(false)
  })
})
