import { describe, expect, it } from 'vitest'
import { buildCirclePolygonMm } from '../building-attributes.js'
import type {
  PathV2,
  PointMm,
  RoomV2,
  TerrainHeightfieldV2,
  WallV2,
  WorldViewV2,
} from '../world.js'
import {
  clipFreestandingWallsToRooms,
  computeSlopeFoundations,
  fuseOverlappingRooms,
  solveRoomAndWallFusion,
  solveRoomRoadAutoDoors,
} from './room-fusion.js'
import { resolveRelationsConfig } from './types.js'

const FLOOR_ID = 'ground'

function rect(x0: number, y0: number, x1: number, y1: number): PointMm[] {
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ]
}

function makeRoom(
  id: string,
  polygonMm: PointMm[],
  overrides: Partial<RoomV2> = {},
): RoomV2 {
  return {
    id,
    floorId: FLOOR_ID,
    name: id,
    purpose: 'room',
    polygonMm,
    elevationMm: 0,
    floorMaterial: 'wood-floor',
    visibility: 'public',
    ...overrides,
  }
}

function makeWall(
  id: string,
  startMm: PointMm,
  endMm: PointMm,
  roomIds: string[],
  overrides: Partial<WallV2> = {},
): WallV2 {
  return {
    id,
    floorId: FLOOR_ID,
    startMm,
    endMm,
    thicknessMm: 220,
    heightMm: 2700,
    elevationMm: 0,
    style: 'tavern-masonry',
    roomIds,
    blocksSight: true,
    blocksMovement: true,
    openings: [],
    ...overrides,
  }
}

function makeRoomWalls(room: RoomV2, prefix = room.id): WallV2[] {
  const poly = room.polygonMm
  return poly.map((start, i) =>
    makeWall(`${prefix}-w${i}`, start, poly[(i + 1) % poly.length], [room.id], {
      elevationMm: room.elevationMm,
    }),
  )
}

function makeRoad(id: string, centerlineMm: PointMm[], widthMm = 1200, overrides: Partial<PathV2> = {}): PathV2 {
  return {
    id,
    floorId: FLOOR_ID,
    kind: 'road',
    centerlineMm,
    widthMm,
    elevationMm: 0,
    material: 'path-cobble',
    visibility: 'public',
    ...overrides,
  }
}

function makeView(overrides: Partial<WorldViewV2> = {}): WorldViewV2 {
  return {
    sourceId: 'world-test',
    name: 'Fusion Test',
    packId: 'fantasy-medieval',
    audience: 'gm',
    environment: {
      timeOfDay: 'noon',
      weather: 'clear',
      artStyle2D: 'original',
      sunAzimuthDeg: 135,
      sunElevationDeg: 45,
    },
    floor: {
      id: FLOOR_ID,
      name: 'Ground',
      index: 0,
      elevationMm: 0,
      boundsMm: { x: 0, y: 0, width: 20000, height: 20000 },
    },
    boundsMm: { x: 0, y: 0, width: 20000, height: 20000 },
    buildings: [],
    rooms: [],
    walls: [],
    terrainAreas: [],
    paths: [],
    props: [],
    lights: [],
    privacyMasks: [],
    notes: [],
    assets: {},
    ...overrides,
  }
}

describe('fuseOverlappingRooms', () => {
  it('suppresses interior walls for overlapping open-merge rooms while preserving outer walls and openings', () => {
    // Staggered overlap:
    // Room A: [0,0] - [4000,4000]
    // Room B: [2000,1000] - [6000,5000]
    // Overlap: [2000,1000] - [4000,4000] (area 6,000,000 mm²)
    const roomA = makeRoom('room-a', rect(0, 0, 4000, 4000))
    const roomB = makeRoom('room-b', rect(2000, 1000, 6000, 5000))
    const wallsA = makeRoomWalls(roomA)
    // Add an outer window on room-a right wall (4000,0)->(4000,4000) in surviving [0,1000]
    // AND an interior window in suppressed [1000,4000].
    wallsA[1] = {
      ...wallsA[1],
      openings: [
        {
          id: 'win-outer',
          wallId: wallsA[1].id,
          kind: 'window',
          centerOffsetMm: 500,
          widthMm: 600,
          sillMm: 900,
          heightMm: 1000,
          state: 'closed',
          locked: false,
          secret: false,
          revealed: true,
        },
        {
          id: 'win-inner',
          wallId: wallsA[1].id,
          kind: 'window',
          centerOffsetMm: 2500,
          widthMm: 800,
          sillMm: 900,
          heightMm: 1000,
          state: 'closed',
          locked: false,
          secret: false,
          revealed: true,
        },
      ],
    }
    const wallsB = makeRoomWalls(roomB)

    const result = fuseOverlappingRooms([roomA, roomB], [...wallsA, ...wallsB])

    // Non-destructive: both source rooms remain intact.
    expect(result.rooms.map(r => r.id)).toEqual(['room-a', 'room-b'])
    expect(result.records).toEqual([
      {
        key: 'fusion:room-a+room-b',
        kind: 'room-room-fusion',
        entityId: 'room-a',
        sourceIds: ['room-a', 'room-b'],
        intentOwner: { kind: 'room', id: 'room-a' },
        mode: 'open-merge',
      },
    ])

    // Surviving clipped segment of room-a-w1: (4000,0)->(4000,1000)
    const clippedA1 = result.walls.find(w => w.id === 'derived:fusion-wall:room-a-w1:0')
    expect(clippedA1).toBeDefined()
    expect(clippedA1?.startMm).toEqual({ x: 4000, y: 0 })
    expect(clippedA1?.endMm).toEqual({ x: 4000, y: 1000 })
    expect(clippedA1?.roomIds).toEqual(['room-a'])
    expect(clippedA1?.openings.map(o => o.id)).toEqual(['win-outer'])
    expect(clippedA1?.openings[0].wallId).toBe(clippedA1?.id)
    expect(clippedA1?.openings[0].centerOffsetMm).toBe(500)
    expect(result.wallSourceIds.get('derived:fusion-wall:room-a-w1:0')).toBe('room-a-w1')
    expect(result.wallSourceIds.get('derived:fusion-wall:room-a-w2:0')).toBe('room-a-w2')
    expect(result.wallSourceIds.get('derived:fusion-wall:room-b-w0:0')).toBe('room-b-w0')

    // Surviving clipped segment of room-a-w2: (2000,4000)->(0,4000)
    const clippedA2 = result.walls.find(w => w.id === 'derived:fusion-wall:room-a-w2:0')
    expect(clippedA2).toBeDefined()
    expect(clippedA2?.startMm).toEqual({ x: 2000, y: 4000 })
    expect(clippedA2?.endMm).toEqual({ x: 0, y: 4000 })

    // Untouched outer walls remain original.
    expect(result.walls.some(w => w.id === 'room-a-w0')).toBe(true)
    expect(result.walls.some(w => w.id === 'room-a-w3')).toBe(true)
    expect(result.walls.some(w => w.id === 'room-b-w1')).toBe(true)
    expect(result.walls.some(w => w.id === 'room-b-w2')).toBe(true)

    // Clipped segment of room-b-w0: (4000,1000)->(6000,1000)
    const clippedB0 = result.walls.find(w => w.id === 'derived:fusion-wall:room-b-w0:0')
    expect(clippedB0).toBeDefined()
    expect(clippedB0?.startMm).toEqual({ x: 4000, y: 1000 })
    expect(clippedB0?.endMm).toEqual({ x: 6000, y: 1000 })
  })

  it('fully suppresses walls completely inside an open-merge overlap zone', () => {
    const roomA = makeRoom('a', rect(0, 0, 4000, 4000))
    const roomB = makeRoom('b', rect(2000, 0, 6000, 4000))
    const result = fuseOverlappingRooms([roomA, roomB], [...makeRoomWalls(roomA), ...makeRoomWalls(roomB)])

    // a's right wall (x=4000) and b's left wall (x=2000) are entirely inside [0,0]-[6000,4000]
    expect(result.walls.find(w => w.id.includes('a-w1'))).toBeUndefined()
    expect(result.walls.find(w => w.id.includes('b-w3'))).toBeUndefined()
    // Outer perimeter walls stay
    expect(result.walls.some(w => w.id === 'a-w3')).toBe(true)
    expect(result.walls.some(w => w.id === 'b-w1')).toBe(true)
  })

  it('keeps shared walls intact between non-overlapping adjacent open-merge rooms', () => {
    const roomA = makeRoom('a', rect(0, 0, 4000, 4000))
    const roomB = makeRoom('b', rect(4000, 0, 8000, 4000))
    const shared = makeWall('shared-ab', { x: 4000, y: 0 }, { x: 4000, y: 4000 }, ['a', 'b'])

    const result = fuseOverlappingRooms([roomA, roomB], [shared])
    expect(result.records).toEqual([])
    expect(result.walls).toHaveLength(1)
    expect(result.walls[0]).toEqual(shared)
  })

  it('opens a connecting archway/door on a shared wall in party-door mode and respects existing doors & pins', () => {
    const roomA = makeRoom('a', rect(0, 0, 4000, 4000), {
      fusionMode: 'party-door',
      autoDoorIntent: { style: 'double', widthMm: 1200 },
    })
    const roomB = makeRoom('b', rect(4000, 0, 8000, 4000))
    const shared = makeWall('shared-ab', { x: 4000, y: 0 }, { x: 4000, y: 4000 }, ['a', 'b'])

    const result = fuseOverlappingRooms([roomA, roomB], [shared])
    expect(result.walls[0].openings).toHaveLength(1)
    expect(result.walls[0].openings[0]).toMatchObject({
      id: 'derived:fusion-door:a+b',
      wallId: 'shared-ab',
      kind: 'door',
      centerOffsetMm: 2000,
      widthMm: 1200,
      style: 'double',
      state: 'closed',
      secret: false,
      revealed: true,
    })
    expect(result.records).toEqual([
      {
        key: 'fusion-door:a+b',
        kind: 'room-room-fusion',
        entityId: 'derived:fusion-door:a+b',
        wallId: 'shared-ab',
        sourceIds: ['a', 'b'],
        intentOwner: { kind: 'room', id: 'a' },
        mode: 'party-door',
      },
    ])

    // Default style is 'archway' when no autoDoorIntent.style is provided.
    const defaultParty = fuseOverlappingRooms(
      [makeRoom('a', rect(0, 0, 4000, 4000), { fusionMode: 'party-door' }), roomB],
      [shared],
    )
    expect(defaultParty.walls[0].openings[0].style).toBe('archway')

    // Existing authored door skips adding a second door.
    const withExistingDoor: WallV2 = {
      ...shared,
      openings: [
        {
          id: 'authored-door',
          wallId: 'shared-ab',
          kind: 'door',
          centerOffsetMm: 1000,
          widthMm: 900,
          sillMm: 0,
          heightMm: 2100,
          state: 'closed',
          locked: false,
          secret: false,
          revealed: true,
        },
      ],
    }
    const skippedExisting = fuseOverlappingRooms([roomA, roomB], [withExistingDoor])
    expect(skippedExisting.walls[0].openings.map(o => o.id)).toEqual(['authored-door'])

    // Pinned relation key skips auto door.
    const pinnedShared: WallV2 = { ...shared, pinnedRelationKeys: ['fusion-door:a+b'] }
    const skippedPinned = fuseOverlappingRooms([roomA, roomB], [pinnedShared])
    expect(skippedPinned.walls[0].openings).toHaveLength(0)
  })

  it('opens only the intersecting part of an offset tower and removes the second barrier', () => {
    const tower = { centerMm: { x: 0, y: 0 }, radiusMm: 2200, segments: 16 }
    const a = makeRoom('tower', buildCirclePolygonMm(tower.centerMm, tower.radiusMm), { footprintKind: 'circle', tower })
    const b = makeRoom('house', rect(800, -1000, 6000, 1000), { fusionMode: 'party-door' })
    const walls = [...makeRoomWalls(a), ...makeRoomWalls(b)]
    const result = fuseOverlappingRooms([a, b], walls)
    const divider = result.walls.find(w => w.openings.length)!
    expect(divider.id).toBe('house-w3')
    expect(divider.openings[0]).toMatchObject({ centerOffsetMm: 1000, widthMm: 1000 })
    expect(result.walls.some(wall => wall.id === 'tower-w0')).toBe(false)
    expect(result.wallSourceIds.size).toBeGreaterThan(0)
    expect(fuseOverlappingRooms([b, a], walls).walls).toEqual(result.walls)
    expect(walls.every(w => !w.openings.length)).toBe(true)
  })

  it('keeps a connecting opening inside the actual overlap on a long offset wall', () => {
    const a = makeRoom('a', rect(0, 0, 12000, 4000), { fusionMode: 'party-door' })
    const b = makeRoom('b', rect(8500, 3300, 10500, 6500))
    const wall = makeRoomWalls(a)[2]
    const result = fuseOverlappingRooms([a, b], [wall])
    expect(result.walls[0].openings[0]).toMatchObject({ centerOffsetMm: 2500, widthMm: 1000 })
  })

  it('never alters walls when either room is exterior-only, yet still records the relation', () => {
    const roomA = makeRoom('a', rect(0, 0, 4000, 4000), { fusionMode: 'exterior-only' })
    const roomB = makeRoom('b', rect(2000, 0, 6000, 4000))
    const walls = [...makeRoomWalls(roomA), ...makeRoomWalls(roomB)]

    const result = fuseOverlappingRooms([roomA, roomB], walls)
    expect(result.walls).toHaveLength(walls.length)
    expect(result.walls.every((w, i) => w === walls[i])).toBe(true)
    expect(result.records).toEqual([
      {
        key: 'fusion:a+b',
        kind: 'room-room-fusion',
        entityId: 'a',
        sourceIds: ['a', 'b'],
        intentOwner: { kind: 'room', id: 'a' },
        mode: 'exterior-only',
      },
    ])
  })

  it('does not fuse rooms on incompatible elevations (> 150mm apart)', () => {
    const roomA = makeRoom('a', rect(0, 0, 4000, 4000), { elevationMm: 0 })
    const roomB = makeRoom('b', rect(2000, 0, 6000, 4000), { elevationMm: 3000 })
    const walls = [...makeRoomWalls(roomA), ...makeRoomWalls(roomB)]

    const result = fuseOverlappingRooms([roomA, roomB], walls)
    expect(result.records).toEqual([])
    expect(result.walls).toHaveLength(walls.length)
  })
})

describe('clipFreestandingWallsToRooms', () => {
  it('clips a freestanding wall cleanly at both exterior faces with 30mm inset and remaps surviving openings', () => {
    const room = makeRoom('house', rect(3000, 1000, 6000, 5000))
    const wall = makeWall('fence', { x: 0, y: 3000 }, { x: 10000, y: 3000 }, [], {
      openings: [
        {
          id: 'gate-left',
          wallId: 'fence',
          kind: 'door',
          centerOffsetMm: 1000,
          widthMm: 900,
          sillMm: 0,
          heightMm: 2100,
          state: 'open',
          locked: false,
          secret: false,
          revealed: true,
        },
        {
          id: 'gate-inside',
          wallId: 'fence',
          kind: 'door',
          centerOffsetMm: 4500,
          widthMm: 900,
          sillMm: 0,
          heightMm: 2100,
          state: 'open',
          locked: false,
          secret: false,
          revealed: true,
        },
      ],
    })

    const result = clipFreestandingWallsToRooms([wall], [room])
    expect(result.walls).toHaveLength(2)
    expect(result.walls[0]).toMatchObject({
      id: 'derived:wall-clip:fence:0',
      startMm: { x: 0, y: 3000 },
      endMm: { x: 2970, y: 3000 },
      roomIds: [],
    })
    expect(result.walls[0].openings.map(o => o.id)).toEqual(['gate-left'])
    expect(result.walls[0].openings[0].centerOffsetMm).toBe(1000)

    expect(result.walls[1]).toMatchObject({
      id: 'derived:wall-clip:fence:1',
      startMm: { x: 6030, y: 3000 },
      endMm: { x: 10000, y: 3000 },
      roomIds: [],
    })
    expect(result.walls[1].openings).toEqual([])
    expect(result.records).toHaveLength(2)
    expect(result.records[0]).toMatchObject({
      kind: 'wall-room-clip',
      entityId: 'derived:wall-clip:fence:0',
      sourceIds: ['fence', 'house'],
      intentOwner: { kind: 'wall', id: 'fence' },
    })
    expect(result.wallSourceIds.get('derived:wall-clip:fence:0')).toBe('fence')
    expect(result.wallSourceIds.get('derived:wall-clip:fence:1')).toBe('fence')
  })

  it('omits freestanding walls buried inside a room and discards stubs shorter than 200mm', () => {
    const room = makeRoom('house', rect(1000, 1000, 5000, 5000))
    const buried = makeWall('buried', { x: 1500, y: 3000 }, { x: 4500, y: 3000 }, [])
    const tinyStub = makeWall('stub', { x: 850, y: 3000 }, { x: 4000, y: 3000 }, []) // outside 850..970 = 120mm < 200mm

    const result = clipFreestandingWallsToRooms([buried, tinyStub], [room])
    expect(result.walls).toEqual([])
    expect(result.records.map(r => r.mode)).toEqual(['suppressed', 'suppressed'])
  })

  it('respects autoWallClip: false and leaves room-owned walls untouched', () => {
    const room = makeRoom('house', rect(1000, 1000, 5000, 5000))
    const optedOut = makeWall('opted-out', { x: 0, y: 3000 }, { x: 6000, y: 3000 }, [], { autoWallClip: false })
    const owned = makeWall('owned', { x: 0, y: 3000 }, { x: 6000, y: 3000 }, ['other-room'])

    const result = clipFreestandingWallsToRooms([optedOut, owned], [room])
    expect(result.walls).toEqual([optedOut, owned])
    expect(result.records).toEqual([])
  })
})

describe('solveRoomRoadAutoDoors', () => {
  it('spawns road-facing door, migrates across faces when moved, disappears far away, and preserves custom autoDoorIntent', () => {
    const road = makeRoad('main-road', [{ x: 0, y: 5000 }, { x: 12000, y: 5000 }], 1200)
    const intent = { style: 'arched' as const, widthMm: 1100, heightMm: 2200, hingeSide: 'right' as const }

    // 1. Placed north of the road -> south wall (y=4000) gets the door.
    const northRoom = makeRoom('cottage', rect(2000, 1000, 6000, 4000), { autoDoorIntent: intent })
    const resNorth = solveRoomRoadAutoDoors([northRoom], makeRoomWalls(northRoom), [road])
    const northDoorWall = resNorth.walls.find(w => w.openings.length > 0)!
    expect(northDoorWall.id).toBe('cottage-w2')
    expect(northDoorWall.openings[0]).toMatchObject({
      id: 'derived:room-door:cottage',
      kind: 'door',
      style: 'arched',
      widthMm: 1100,
      heightMm: 2200,
      hingeSide: 'right',
      centerOffsetMm: 2000,
      state: 'closed',
      locked: false,
      secret: false,
      revealed: true,
    })

    // 2. Moved far from the road -> auto-door disappears cleanly.
    const farRoom = makeRoom('cottage', rect(2000, 12000, 6000, 15000), { autoDoorIntent: intent })
    const resFar = solveRoomRoadAutoDoors([farRoom], makeRoomWalls(farRoom), [road])
    expect(resFar.walls.every(w => w.openings.length === 0)).toBe(true)
    expect(resFar.records).toEqual([])

    // 3. Moved to the south side of the road -> door reappears on the NORTH face STILL with style 'arched' & width 1100!
    const southRoom = makeRoom('cottage', rect(2000, 6000, 6000, 9000), { autoDoorIntent: intent })
    const resSouth = solveRoomRoadAutoDoors([southRoom], makeRoomWalls(southRoom), [road])
    const southDoorWall = resSouth.walls.find(w => w.openings.length > 0)!
    expect(southDoorWall.id).toBe('cottage-w0')
    expect(southDoorWall.openings[0]).toMatchObject({
      id: 'derived:room-door:cottage',
      kind: 'door',
      style: 'arched',
      widthMm: 1100,
      heightMm: 2200,
      hingeSide: 'right',
      centerOffsetMm: 2000,
    })
  })

  it('produces identical door placement when a road centerline is reversed', () => {
    const room = makeRoom('inn', rect(2000, 1000, 6000, 4000))
    const walls = makeRoomWalls(room)
    const forward = makeRoad('r', [{ x: 3200, y: 7000 }, { x: 3200, y: 4200 }], 1000)
    const reversed = makeRoad('r', [{ x: 3200, y: 4200 }, { x: 3200, y: 7000 }], 1000)

    const a = solveRoomRoadAutoDoors([room], walls, [forward])
    const b = solveRoomRoadAutoDoors([room], walls, [reversed])
    expect(a.walls).toEqual(b.walls)
    expect(a.records).toEqual(b.records)
  })

  it('prevents auto-door from spawning into a blocking neighbor room and honors pinnedAutoDoor', () => {
    const room = makeRoom('shop', rect(2000, 1000, 6000, 4000))
    const blocker = makeRoom('neighbor', rect(2000, 4050, 6000, 6500))
    const road = makeRoad('road', [{ x: 0, y: 5000 }, { x: 10000, y: 5000 }], 1200)

    const blockedRes = solveRoomRoadAutoDoors(
      [room, blocker],
      [...makeRoomWalls(room), ...makeRoomWalls(blocker)],
      [road],
    )
    // South wall of `shop` is blocked by `neighbor` (350mm probe lands inside blocker).
    const shopSouth = blockedRes.walls.find(w => w.id === 'shop-w2')!
    expect(shopSouth.openings).toHaveLength(0)

    // pinnedAutoDoor: true prevents auto-door even when unblocked.
    const pinnedRoom = makeRoom('shop', rect(2000, 1000, 6000, 4000), { pinnedAutoDoor: true })
    const pinnedRes = solveRoomRoadAutoDoors([pinnedRoom], makeRoomWalls(pinnedRoom), [road])
    expect(pinnedRes.walls.every(w => w.openings.length === 0)).toBe(true)

    // Existing explicit non-derived exterior door skips auto-door when autoDoor is undefined.
    const wallsWithDoor = makeRoomWalls(room)
    wallsWithDoor[0] = {
      ...wallsWithDoor[0],
      openings: [
        {
          id: 'manual-door',
          wallId: wallsWithDoor[0].id,
          kind: 'door',
          centerOffsetMm: 2000,
          widthMm: 900,
          sillMm: 0,
          heightMm: 2100,
          state: 'closed',
          locked: false,
          secret: false,
          revealed: true,
        },
      ],
    }
    const existingRes = solveRoomRoadAutoDoors([room], wallsWithDoor, [road])
    expect(existingRes.records).toEqual([])
  })
})

describe('computeSlopeFoundations', () => {
  it('emits foundation segments only on downhill exposed edges when heightfield is present', () => {
    // 3x3 heightfield over [0..4000, 0..4000], cellSize 2000mm.
    // y=0 row is at 0mm (level with room), y=2000 row is at -300mm, y=4000 row is at -600mm.
    const hf: TerrainHeightfieldV2 = {
      originMm: { x: 0, y: 0 },
      cellSizeMm: 2000,
      cols: 3,
      rows: 3,
      rleMm: [3, 0, 3, -300, 3, -600],
    }
    const room = makeRoom('cliff-hall', rect(1000, 0, 3000, 4000), { elevationMm: 0, packId: 'fantasy-medieval' })

    // No heightfield -> no foundations.
    expect(computeSlopeFoundations({ elevationMm: 0 }, [room]).foundations).toEqual([])

    const result = computeSlopeFoundations({ elevationMm: 0, heightfield: hf }, [room])
    expect(result.foundations).toHaveLength(1)
    const foundation = result.foundations[0]
    expect(foundation.id).toBe('derived:foundation:cliff-hall')
    expect(foundation.roomId).toBe('cliff-hall')
    expect(foundation.packId).toBe('fantasy-medieval')

    // Uphill edge y=0 must NOT have any segments (drop is 0 < 40mm).
    expect(foundation.segments.some(s => s.startMm.y === 0 && s.endMm.y === 0)).toBe(false)
    // Downhill edge y=4000 MUST have segments down to -600mm, each <= 600mm long.
    const downhill = foundation.segments.filter(s => s.startMm.y === 4000 && s.endMm.y === 4000)
    expect(downhill.length).toBeGreaterThanOrEqual(4)
    for (const seg of downhill) {
      expect(seg.topElevationMm).toBe(0)
      expect(seg.bottomElevationMm).toBe(-600)
      expect(Math.hypot(seg.endMm.x - seg.startMm.x, seg.endMm.y - seg.startMm.y)).toBeLessThanOrEqual(600)
    }
    expect(result.records).toEqual([
      {
        key: 'foundation:cliff-hall',
        kind: 'slope-foundation',
        entityId: 'derived:foundation:cliff-hall',
        sourceIds: ['cliff-hall'],
        intentOwner: { kind: 'room', id: 'cliff-hall' },
      },
    ])
  })
})

describe('solveRoomAndWallFusion', () => {
  it('returns unmodified view slices when disabled and runs all enabled sub-solvers when enabled', () => {
    const roomA = makeRoom('a', rect(0, 0, 4000, 4000))
    const roomB = makeRoom('b', rect(2000, 0, 6000, 4000))
    const freestanding = makeWall('fw', { x: 0, y: 2000 }, { x: 8000, y: 2000 }, [])
    const road = makeRoad('road', [{ x: 0, y: 5000 }, { x: 8000, y: 5000 }], 1200)
    const hf: TerrainHeightfieldV2 = {
      originMm: { x: 0, y: 0 },
      cellSizeMm: 4000,
      cols: 3,
      rows: 2,
      rleMm: [3, 0, 3, -500],
    }
    const view = makeView({
      floor: { id: FLOOR_ID, name: 'Ground', index: 0, elevationMm: 0, boundsMm: { x: 0, y: 0, width: 10000, height: 10000 }, heightfield: hf },
      rooms: [roomA, roomB],
      walls: [...makeRoomWalls(roomA), ...makeRoomWalls(roomB), freestanding],
      paths: [road],
    })

    const disabled = solveRoomAndWallFusion(view, resolveRelationsConfig({ enabled: false }))
    expect(disabled.records).toEqual([])
    expect(disabled.foundations).toEqual([])
    expect(disabled.walls).toHaveLength(view.walls.length)

    const enabled = solveRoomAndWallFusion(view, resolveRelationsConfig({ enabled: true }))
    expect(enabled.records.some(r => r.kind === 'room-room-fusion')).toBe(true)
    expect(enabled.records.some(r => r.kind === 'wall-room-clip')).toBe(true)
    expect(enabled.records.some(r => r.kind === 'room-road-door')).toBe(true)
    expect(enabled.records.some(r => r.kind === 'slope-foundation')).toBe(true)
    expect(enabled.foundations.length).toBeGreaterThan(0)
    expect(enabled.wallSourceIds.get('derived:wall-clip:fw:0')).toBe('fw')
  })
})
