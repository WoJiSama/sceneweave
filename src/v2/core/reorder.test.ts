import { describe, expect, it } from 'vitest'
import { WorldStore } from './commands.js'
import { createBlankWorld } from './starter-scenes.js'
import { parseWorldBlueprint } from './validate.js'
import type { PointMm, PropV2, TerrainAreaV2, WorldDocumentV2 } from './world.js'

const ground = 'ground'
const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Expected value to be defined')
  return value
}

function roundTrip(store: WorldStore, before: WorldDocumentV2) {
  const after = store.getSnapshot()
  expect(parseWorldBlueprint(after)).toEqual(after)
  expect(store.undo()).toBe(true)
  expect(store.getSnapshot()).toBe(before)
  expect(store.redo()).toBe(true)
  expect(store.getSnapshot()).toBe(after)
}

function makeProp(floorId: string, positionMm: PointMm, patch: Partial<PropV2> = {}): Omit<PropV2, 'id'> {
  return {
    floorId,
    positionMm,
    name: 'Crate',
    category: 'crate',
    elevationMm: 0,
    rotationDeg: 0,
    sizeMm: { width: 500, depth: 500, height: 500 },
    layer: 'object',
    visibility: 'public',
    ...patch,
  }
}

function makeTerrain(floorId: string, kind: 'ground' | 'water', priority: number, y = 0, patch: Partial<TerrainAreaV2> = {}): Omit<TerrainAreaV2, 'id'> {
  return {
    floorId,
    kind,
    polygonMm: rect(0, y, 2000, y + 2000),
    elevationMm: 0,
    priority,
    material: kind === 'water' ? 'water-stream' : 'ground-grass',
    visibility: 'public',
    ...patch,
  }
}

describe('reorderEntityZ', () => {
  it('reorders terrainArea priority relative to same-floor, same-kind peers with undo/redo and no-ops at extremes', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 20000, heightMm: 20000 }))
    const upper = required(store.addFloor({ name: 'Upper' }))
    const g1 = required(store.addTerrainArea(makeTerrain(ground, 'ground', 1, 0)))
    const g2 = required(store.addTerrainArea(makeTerrain(ground, 'ground', 5, 1000)))
    const w1 = required(store.addTerrainArea(makeTerrain(ground, 'water', 50, 2000)))
    const u1 = required(store.addTerrainArea(makeTerrain(upper, 'ground', 100, 0)))

    // Base ground exists with priority 0 (check dynamically)
    const getPriority = (id: string) => store.getSnapshot().terrainAreas.find(a => a.id === id)!.priority

    // g2 already strictly above g1 (5 > 1) and ignores water (50) and upper floor (100)
    expect(store.reorderEntityZ(ground, { kind: 'terrainArea', id: g2 }, 'front')).toBe(false)
    // w1 is the only water on ground floor -> no-op both ways
    expect(store.reorderEntityZ(ground, { kind: 'terrainArea', id: w1 }, 'front')).toBe(false)
    expect(store.reorderEntityZ(ground, { kind: 'terrainArea', id: w1 }, 'back')).toBe(false)
    // Wrong floor
    expect(store.reorderEntityZ(upper, { kind: 'terrainArea', id: g1 }, 'front')).toBe(false)
    expect(store.reorderEntityZ(ground, { kind: 'terrainArea', id: u1 }, 'front')).toBe(false)

    const beforeFront = store.getSnapshot()
    expect(store.reorderEntityZ(ground, { kind: 'terrainArea', id: g1 }, 'front')).toBe(true)
    expect(getPriority(g1)).toBe(6)
    expect(getPriority(w1)).toBe(50)
    expect(getPriority(u1)).toBe(100)
    roundTrip(store, beforeFront)

    const beforeBack = store.getSnapshot()
    expect(store.reorderEntityZ(ground, { kind: 'terrainArea', id: g1 }, 'back')).toBe(true)
    const otherGroundMin = Math.min(
      ...beforeBack.terrainAreas.filter(a => a.floorId === ground && a.kind === 'ground' && a.id !== g1).map(a => a.priority),
    )
    expect(getPriority(g1)).toBe(otherGroundMin - 1)
    expect(store.reorderEntityZ(ground, { kind: 'terrainArea', id: g1 }, 'back')).toBe(false)
    roundTrip(store, beforeBack)
  })

  it('reorders props within the same floor and layer array order while preserving other layers and floors', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 20000, heightMm: 20000 }))
    const upper = required(store.addFloor({ name: 'Upper' }))
    const p1 = required(store.addProp(makeProp(ground, { x: 1000, y: 1000 }, { layer: 'object' })))
    const pg = required(store.addProp(makeProp(ground, { x: 1500, y: 1000 }, { layer: 'ground' })))
    const p2 = required(store.addProp(makeProp(ground, { x: 2000, y: 1000 }, { layer: 'object' })))
    const pu = required(store.addProp(makeProp(upper, { x: 2000, y: 1000 }, { layer: 'object' })))
    const p3 = required(store.addProp(makeProp(ground, { x: 3000, y: 1000 }, { layer: 'object' })))

    const peerOrder = () =>
      store.getSnapshot().props.filter(p => p.floorId === ground && p.layer === 'object').map(p => p.id)

    expect(peerOrder()).toEqual([p1, p2, p3])
    expect(store.reorderEntityZ(ground, { kind: 'prop', id: p1 }, 'back')).toBe(false)
    expect(store.reorderEntityZ(ground, { kind: 'prop', id: p3 }, 'front')).toBe(false)
    expect(store.reorderEntityZ(ground, { kind: 'prop', id: pg }, 'front')).toBe(false)
    expect(store.reorderEntityZ(ground, { kind: 'prop', id: pu }, 'front')).toBe(false)
    expect(store.reorderEntityZ(ground, { kind: 'prop', id: 'missing' }, 'front')).toBe(false)

    const beforeFront = store.getSnapshot()
    expect(store.reorderEntityZ(ground, { kind: 'prop', id: p1 }, 'front')).toBe(true)
    expect(peerOrder()).toEqual([p2, p3, p1])
    expect(store.getSnapshot().props.find(p => p.id === p1)!.layer).toBe('object')
    expect(store.getSnapshot().props.find(p => p.id === pg)!.layer).toBe('ground')
    roundTrip(store, beforeFront)

    const beforeBack = store.getSnapshot()
    expect(store.reorderEntityZ(ground, { kind: 'prop', id: p1 }, 'back')).toBe(true)
    expect(peerOrder()).toEqual([p1, p2, p3])
    roundTrip(store, beforeBack)
  })

  it('respects locked layers on the target while allowing unlocked props to reorder past locked peers', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 20000, heightMm: 20000 }))
    const lockedLayer = required(store.addLayer('Locked'))
    const a = required(store.addProp(makeProp(ground, { x: 1000, y: 1000 }, { layerId: lockedLayer })))
    const b = required(store.addProp(makeProp(ground, { x: 2000, y: 1000 })))
    const t1 = required(store.addTerrainArea(makeTerrain(ground, 'ground', 2, 0, { layerId: lockedLayer })))
    required(store.addTerrainArea(makeTerrain(ground, 'ground', 5, 1000)))
    expect(store.updateLayer(lockedLayer, { locked: true })).toBe(true)

    const before = store.getSnapshot()
    expect(store.reorderEntityZ(ground, { kind: 'prop', id: a }, 'front')).toBe(false)
    expect(store.reorderEntityZ(ground, { kind: 'terrainArea', id: t1 }, 'front')).toBe(false)
    expect(store.getSnapshot()).toBe(before)

    expect(store.reorderEntityZ(ground, { kind: 'prop', id: b }, 'back')).toBe(true)
    expect(store.getSnapshot().props.map(p => p.id)).toEqual([b, a])
    roundTrip(store, before)
  })

  it('breaks priority ties cleanly for terrainArea front and back', () => {
    const store = new WorldStore(createBlankWorld({ widthMm: 20000, heightMm: 20000 }))
    const w1 = required(store.addTerrainArea(makeTerrain(ground, 'water', 3, 0)))
    const w2 = required(store.addTerrainArea(makeTerrain(ground, 'water', 3, 3000)))

    const before = store.getSnapshot()
    expect(store.reorderEntityZ(ground, { kind: 'terrainArea', id: w1 }, 'front')).toBe(true)
    expect(store.getSnapshot().terrainAreas.find(a => a.id === w1)!.priority).toBe(4)
    expect(store.getSnapshot().terrainAreas.find(a => a.id === w2)!.priority).toBe(3)
    roundTrip(store, before)

    const beforeBack = store.getSnapshot()
    expect(store.reorderEntityZ(ground, { kind: 'terrainArea', id: w1 }, 'back')).toBe(true)
    expect(store.getSnapshot().terrainAreas.find(a => a.id === w1)!.priority).toBe(2)
    roundTrip(store, beforeBack)
  })
})
