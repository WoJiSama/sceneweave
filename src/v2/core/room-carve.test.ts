import { describe, expect, it } from 'vitest'
import { filterWorldForAudience } from './audience.js'
import { WorldStore } from './commands.js'
import { polygonAreaMm2 } from './drawing.js'
import { carveRoomSpace, defaultCarveDefaults, pointInRoomFootprintMm } from './room-carve.js'
import { createBlankWorld } from './starter-scenes.js'
import { parseWorldBlueprint } from './validate.js'
import type { PointMm, WorldDocumentV2 } from './world.js'

const FLOOR = 'ground'
const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
]

function expectValidAndReversible(store: WorldStore, before: WorldDocumentV2) {
  const after = store.getSnapshot()
  expect(parseWorldBlueprint(after)).toEqual(after)
  expect(store.undo()).toBe(true)
  expect(store.getSnapshot()).toBe(before)
  expect(store.redo()).toBe(true)
  expect(store.getSnapshot()).toBe(after)
}

describe('defaultCarveDefaults', () => {
  it('returns distinct defaults for room, dungeon, and cavern', () => {
    expect(defaultCarveDefaults('room')).toMatchObject({
      floorMaterial: 'wood-floor',
      wallStyle: 'tavern-masonry',
      wallThicknessMm: 220,
      wallHeightMm: 2700,
    })
    expect(defaultCarveDefaults('dungeon')).toMatchObject({
      floorMaterial: 'stone-floor',
      wallStyle: 'dungeon-stone',
      wallThicknessMm: 320,
      wallHeightMm: 3000,
    })
    expect(defaultCarveDefaults('cavern')).toMatchObject({
      floorMaterial: 'dirt-floor',
      wallStyle: 'cavern-rock',
      wallThicknessMm: 380,
      wallHeightMm: 3200,
    })
  })
})

describe('pointInRoomFootprintMm', () => {
  it('excludes points inside holesMm and on polygon boundaries', () => {
    const room = {
      polygonMm: rect(0, 0, 10000, 10000),
      holesMm: [rect(3000, 3000, 5000, 5000)],
    }
    expect(pointInRoomFootprintMm({ x: 1000, y: 1000 }, room)).toBe(true)
    expect(pointInRoomFootprintMm({ x: 4000, y: 4000 }, room)).toBe(false)
    expect(pointInRoomFootprintMm({ x: 0, y: 5000 }, room)).toBe(false)
    expect(pointInRoomFootprintMm({ x: 3000, y: 4000 }, room)).toBe(true)
    expect(pointInRoomFootprintMm({ x: 12000, y: 5000 }, room)).toBe(false)
  })
})

describe('carveRoomSpace add & shared-wall vs merge rules', () => {
  it('delegates non-overlapping rect/polygon to shared-wall creation and keeps roof none for dungeon/cavern', () => {
    const store = new WorldStore(createBlankWorld())
    const before = store.getSnapshot()
    const first = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'add',
      mode: 'rect',
      polygonMm: rect(0, 0, 4000, 4000),
    })
    expect(first?.primaryRoomId).toBeTruthy()
    expectValidAndReversible(store, before)

    const doc1 = store.getSnapshot()
    const room1 = doc1.rooms.find(r => r.id === first!.primaryRoomId)!
    expect(room1.carveKind).toBe('dungeon')
    expect(room1.floorMaterial).toBe('stone-floor')
    expect(doc1.buildings.find(b => b.id === room1.buildingId)?.roof.style).toBe('none')

    // Edge-touching rect without mergeExplicit creates an independent room sharing the dividing wall.
    const second = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'add',
      mode: 'rect',
      mergeExplicit: false,
      polygonMm: rect(4000, 0, 8000, 4000),
    })
    expect(second?.primaryRoomId).toBeTruthy()
    const doc2 = store.getSnapshot()
    expect(doc2.rooms).toHaveLength(2)
    expect(doc2.walls.some(w => w.roomIds.length === 2)).toBe(true)
    expect(parseWorldBlueprint(doc2)).toEqual(doc2)
  })

  it('merges overlapping rect or explicit merge rect into one room and preserves surviving exterior doors', () => {
    const store = new WorldStore(createBlankWorld())
    const created = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'add',
      mode: 'rect',
      polygonMm: rect(0, 0, 4000, 4000),
    })!
    const northWall = store.getSnapshot().walls.find(w =>
      w.startMm.y === 0 && w.endMm.y === 0)!
    const doorId = store.addOpening(northWall.id, { kind: 'door', centerOffsetMm: 2000, widthMm: 900 })!

    const before = store.getSnapshot()
    const merged = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'add',
      mode: 'rect',
      mergeExplicit: true,
      polygonMm: rect(4000, 0, 8000, 4000),
    })
    expect(merged?.primaryRoomId).toBe(created.primaryRoomId)
    expectValidAndReversible(store, before)

    const doc = store.getSnapshot()
    expect(doc.rooms).toHaveLength(1)
    expect(polygonAreaMm2(doc.rooms[0].polygonMm)).toBe(32_000_000)
    // Interior wall at x=4000 must be gone.
    expect(doc.walls.some(w => w.startMm.x === 4000 && w.endMm.x === 4000)).toBe(false)
    // North door must survive.
    const survivingDoor = doc.walls.flatMap(w => w.openings).find(o => o.id === doorId)
    expect(survivingDoor).toBeDefined()
  })

  it('drops openings on internal walls removed when merging two same-kind rooms', () => {
    const store = new WorldStore(createBlankWorld())
    store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'add',
      mode: 'rect',
      polygonMm: rect(0, 0, 4000, 4000),
    })
    store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'add',
      mode: 'rect',
      polygonMm: rect(4000, 0, 8000, 4000),
    })
    const sharedWall = store.getSnapshot().walls.find(w => w.roomIds.length === 2)!
    store.addOpening(sharedWall.id, { kind: 'door', centerOffsetMm: 2000, widthMm: 900 })

    const before = store.getSnapshot()
    const merged = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'add',
      mode: 'rect',
      mergeExplicit: true,
      polygonMm: rect(3000, 1000, 5000, 3000),
    })
    expect(merged?.affectedRoomIds).toHaveLength(1)
    expectValidAndReversible(store, before)
    expect(store.getSnapshot().rooms).toHaveLength(1)
    expect(store.getSnapshot().walls.flatMap(w => w.openings)).toHaveLength(0)
  })

  it('deterministically roughens cavern brush edges while keeping vertices bounded and simple', () => {
    const doc = createBlankWorld()
    const input = {
      floorId: FLOOR,
      carveKind: 'cavern' as const,
      operation: 'add' as const,
      mode: 'brush' as const,
      polygonMm: rect(0, 0, 6000, 6000),
      seed: 2026,
    }
    const a = carveRoomSpace(doc, input)
    const b = carveRoomSpace(doc, input)
    expect(a).not.toBeNull()
    expect(b).not.toBeNull()
    expect(a!.doc.rooms[0].polygonMm).toEqual(b!.doc.rooms[0].polygonMm)
    expect(a!.doc.rooms[0].polygonMm.length).toBeGreaterThan(4)
    expect(a!.doc.rooms[0].polygonMm.length).toBeLessThanOrEqual(160)
    expect(a!.doc.buildings[0].roof.style).toBe('none')
    expect(parseWorldBlueprint(a!.doc)).toEqual(a!.doc)
  })
})

describe('carveRoomSpace erase, rock pillars, and splitting', () => {
  it('carves an inner rock pillar hole with solid blocking walls and can fill it back in', () => {
    const store = new WorldStore(createBlankWorld())
    const created = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'cavern',
      operation: 'add',
      mode: 'rect',
      polygonMm: rect(0, 0, 10000, 10000),
    })!
    const propId = store.addProp({
      floorId: FLOOR,
      roomId: created.primaryRoomId!,
      name: 'Column Stone',
      category: 'boulder',
      positionMm: { x: 4000, y: 4000 },
      elevationMm: 0,
      rotationDeg: 0,
      sizeMm: { width: 500, depth: 500, height: 500 },
      layer: 'object',
      visibility: 'public',
    })!

    const beforeErase = store.getSnapshot()
    const erased = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'cavern',
      operation: 'erase',
      mode: 'rect',
      polygonMm: rect(3000, 3000, 5000, 5000),
    })
    expect(erased?.primaryRoomId).toBe(created.primaryRoomId)
    expectValidAndReversible(store, beforeErase)

    const docAfterErase = store.getSnapshot()
    const room = docAfterErase.rooms[0]
    expect(room.holesMm).toHaveLength(1)
    expect(pointInRoomFootprintMm({ x: 4000, y: 4000 }, room)).toBe(false)
    expect(pointInRoomFootprintMm({ x: 1000, y: 1000 }, room)).toBe(true)
    // Solid walls around the 4 sides of the pillar hole.
    const holeWalls = docAfterErase.walls.filter(w =>
      w.roomIds.includes(room.id)
      && w.startMm.x >= 3000 && w.startMm.x <= 5000
      && w.endMm.x >= 3000 && w.endMm.x <= 5000
      && w.startMm.y >= 3000 && w.startMm.y <= 5000
      && w.endMm.y >= 3000 && w.endMm.y <= 5000)
    expect(holeWalls).toHaveLength(4)
    for (const wall of holeWalls) {
      expect(wall.blocksSight).toBe(true)
      expect(wall.blocksMovement).toBe(true)
      expect(wall.style).toBe('cavern-rock')
    }
    // Prop inside the carved pillar hole is detached from the room.
    expect(docAfterErase.props.find(p => p.id === propId)?.roomId).toBeUndefined()

    // Filling back over the hole removes holesMm and the 4 pillar walls.
    const filled = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'cavern',
      operation: 'add',
      mode: 'brush',
      polygonMm: rect(2500, 2500, 5500, 5500),
      seed: 1,
    })
    expect(filled?.primaryRoomId).toBe(room.id)
    expect(store.getSnapshot().rooms[0].holesMm).toBeUndefined()
    expect(parseWorldBlueprint(store.getSnapshot())).toEqual(store.getSnapshot())
  })

  it('splits a corridor in half on erase and keeps the largest piece under the original room ID', () => {
    const store = new WorldStore(createBlankWorld())
    const created = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'add',
      mode: 'rect',
      polygonMm: rect(0, 0, 12000, 4000),
    })!

    const before = store.getSnapshot()
    const split = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'erase',
      mode: 'rect',
      polygonMm: rect(3000, -500, 5000, 4500),
    })
    expect(split?.affectedRoomIds).toHaveLength(2)
    expect(split?.primaryRoomId).toBe(created.primaryRoomId)
    expectValidAndReversible(store, before)

    const doc = store.getSnapshot()
    expect(doc.rooms).toHaveLength(2)
    const primary = doc.rooms.find(r => r.id === created.primaryRoomId)!
    const secondary = doc.rooms.find(r => r.id !== created.primaryRoomId)!
    expect(polygonAreaMm2(primary.polygonMm)).toBeGreaterThan(polygonAreaMm2(secondary.polygonMm))
    expect(primary.carveKind).toBe('dungeon')
    expect(secondary.carveKind).toBe('dungeon')
  })

  it('deletes a room completely when erased entirely', () => {
    const store = new WorldStore(createBlankWorld())
    const created = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'add',
      mode: 'rect',
      polygonMm: rect(0, 0, 4000, 4000),
    })!
    const before = store.getSnapshot()
    const erased = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'erase',
      mode: 'rect',
      polygonMm: rect(-1000, -1000, 5000, 5000),
    })
    expect(erased?.primaryRoomId).toBeNull()
    expect(erased?.affectedRoomIds).toEqual([created.primaryRoomId])
    expectValidAndReversible(store, before)
    expect(store.getSnapshot().rooms).toHaveLength(0)
    expect(store.getSnapshot().walls).toHaveLength(0)
    expect(store.getSnapshot().buildings).toHaveLength(0)
  })
})

describe('carveRoomSpace privacy firewall & locks', () => {
  it('never modifies, merges into, or erases GM secret rooms from public operations', () => {
    const store = new WorldStore(createBlankWorld())
    const secret = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'add',
      mode: 'rect',
      visibility: 'gm',
      polygonMm: rect(0, 0, 4000, 4000),
    })!
    const secretBefore = store.getSnapshot().rooms.find(r => r.id === secret.primaryRoomId)!
    const secretWallsBefore = store.getSnapshot().walls.filter(w => w.roomIds.includes(secret.primaryRoomId!))

    // Public brush fully inside secret room is a no-op.
    expect(store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'add',
      mode: 'brush',
      visibility: 'public',
      polygonMm: rect(1000, 1000, 3000, 3000),
    })).toBeNull()

    // Public erase sweeping across secret room leaves secret room completely intact.
    expect(store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'erase',
      mode: 'rect',
      visibility: 'public',
      polygonMm: rect(-500, -500, 4500, 4500),
    })).toBeNull()

    // Public add overlapping secret room clips away from secret room without touching it or its walls.
    const pub = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'add',
      mode: 'rect',
      visibility: 'public',
      polygonMm: rect(2000, 0, 8000, 4000),
    })
    expect(pub?.primaryRoomId).toBeTruthy()
    const after = store.getSnapshot()
    expect(after.rooms.find(r => r.id === secret.primaryRoomId)).toEqual(secretBefore)
    const secretWallsAfter = after.walls.filter(w => w.roomIds.includes(secret.primaryRoomId!))
    expect(secretWallsAfter).toEqual(secretWallsBefore)

    // Player view sees only the clipped public room ([4000..8000]).
    const playerView = filterWorldForAudience(after, 'player', FLOOR)
    expect(playerView.rooms).toHaveLength(1)
    expect(polygonAreaMm2(playerView.rooms[0].polygonMm)).toBe(16_000_000)
    expect(parseWorldBlueprint(after)).toEqual(after)
  })

  it('never alters locked rooms or merges across different carveKinds', () => {
    const store = new WorldStore(createBlankWorld())
    const lockedLayer = store.addLayer('Locked')!
    const lockedRoom = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'add',
      mode: 'rect',
      layerId: lockedLayer,
      polygonMm: rect(0, 0, 4000, 4000),
    })!
    store.updateLayer(lockedLayer, { locked: true })

    expect(store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'dungeon',
      operation: 'erase',
      mode: 'rect',
      polygonMm: rect(-500, -500, 4500, 4500),
    })).toBeNull()

    // Tavern room keeps its terracotta roof when dungeon is carved next to it.
    const tavern = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'room',
      operation: 'add',
      mode: 'rect',
      polygonMm: rect(6000, 0, 10000, 4000),
    })!
    const cavern = store.carveRoomSpace({
      floorId: FLOOR,
      carveKind: 'cavern',
      operation: 'add',
      mode: 'rect',
      mergeExplicit: true,
      polygonMm: rect(10000, 0, 14000, 4000),
    })!
    const doc = store.getSnapshot()
    expect(doc.rooms.find(r => r.id === lockedRoom.primaryRoomId)).toBeDefined()
    const tavernRoom = doc.rooms.find(r => r.id === tavern.primaryRoomId)!
    const cavernRoom = doc.rooms.find(r => r.id === cavern.primaryRoomId)!
    expect(tavernRoom.id).not.toBe(cavernRoom.id)
    expect(doc.buildings.find(b => b.id === tavernRoom.buildingId)?.roof.style).toBe('gable')
    expect(doc.buildings.find(b => b.id === cavernRoom.buildingId)?.roof.style).toBe('none')
    expect(parseWorldBlueprint(doc)).toEqual(doc)
  })
})

describe('WorldStore subterranean backdrop & addPropsBatch', () => {
  it('toggles floor subterraneanBackdrop atomically with undo/redo', () => {
    const store = new WorldStore(createBlankWorld())
    const before = store.getSnapshot()
    expect(store.setFloorSubterraneanBackdrop(FLOOR, false)).toBe(false)
    expect(store.setFloorSubterraneanBackdrop(FLOOR, true)).toBe(true)
    expect(store.getSnapshot().floors[0].subterraneanBackdrop).toBe(true)
    expectValidAndReversible(store, before)
    expect(store.setFloorSubterraneanBackdrop(FLOOR, true)).toBe(false)
    expect(store.setFloorSubterraneanBackdrop(FLOOR, false)).toBe(true)
    expect(store.getSnapshot().floors[0].subterraneanBackdrop).toBeUndefined()
  })

  it('adds props in a single atomic undo step via addPropsBatch', () => {
    const store = new WorldStore(createBlankWorld())
    const before = store.getSnapshot()
    const ids = store.addPropsBatch([
      {
        floorId: FLOOR,
        name: 'Torch 1',
        category: 'candle-cluster',
        positionMm: { x: 1000, y: 1000 },
        elevationMm: 0,
        rotationDeg: 0,
        sizeMm: { width: 300, depth: 300, height: 400 },
        layer: 'object',
        visibility: 'public',
      },
      {
        floorId: FLOOR,
        name: 'Torch 2',
        category: 'candle-cluster',
        positionMm: { x: 2000, y: 1000 },
        elevationMm: 0,
        rotationDeg: 90,
        sizeMm: { width: 300, depth: 300, height: 400 },
        layer: 'object',
        visibility: 'public',
      },
    ])
    expect(ids).toHaveLength(2)
    expectValidAndReversible(store, before)
  })
})
