import { describe, expect, it } from 'vitest'
import { polygonAreaMm2 } from '../drawing.js'
import type {
  PathV2,
  PointMm,
  TerrainAreaV2,
  TerrainHeightfieldV2,
  WallV2,
  WorldViewV2,
} from '../world.js'
import { createHeightSamplerMm } from './height-sample.js'
import {
  findPolylineIntervalsMm,
  solvePathAndWallRelations,
  solvePathSlopeFlightsMm,
  solvePathWaterSpansMm,
  solveRoadJunctionsMm,
  solveWallRoadOpeningsMm,
} from './path-relations.js'
import { resolveRelationsConfig } from './types.js'

const FLOOR_ID = 'ground'
const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
]

function isIntegerPoint(pt: PointMm): boolean {
  return Number.isSafeInteger(pt.x) && Number.isSafeInteger(pt.y)
}

function makeView(overrides: Partial<WorldViewV2> = {}): WorldViewV2 {
  return {
    sourceId: 'world-1',
    name: 'Path Relations Test',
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

function makeRoad(id: string, centerlineMm: PointMm[], extra: Partial<PathV2> = {}): PathV2 {
  return {
    id,
    floorId: FLOOR_ID,
    kind: 'road',
    centerlineMm,
    widthMm: 1200,
    elevationMm: 0,
    material: 'path-cobble',
    visibility: 'public',
    ...extra,
  }
}

function makeWater(id: string, polygonMm: PointMm[], extra: Partial<TerrainAreaV2> = {}): TerrainAreaV2 {
  return {
    id,
    floorId: FLOOR_ID,
    kind: 'water',
    polygonMm,
    elevationMm: -200,
    priority: 1,
    material: 'water-stream',
    visibility: 'public',
    ...extra,
  }
}

function makeWall(id: string, startMm: PointMm, endMm: PointMm, extra: Partial<WallV2> = {}): WallV2 {
  return {
    id,
    floorId: FLOOR_ID,
    startMm,
    endMm,
    thicknessMm: 260,
    heightMm: 2800,
    elevationMm: 0,
    style: 'tavern-masonry',
    roomIds: [],
    blocksSight: true,
    blocksMovement: true,
    openings: [],
    ...extra,
  }
}

function makeSlopeHeightfield(
  cols: number,
  rows: number,
  cellSizeMm: number,
  elevFn: (col: number, row: number) => number,
  originMm: PointMm = { x: 0, y: 0 },
): TerrainHeightfieldV2 {
  const rleMm: number[] = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      rleMm.push(1, Math.round(elevFn(col, row)))
    }
  }
  return { originMm, cellSizeMm, cols, rows, rleMm }
}

const ALL_ENABLED = resolveRelationsConfig({ enabled: true })

describe('findPolylineIntervalsMm', () => {
  it('refines interval boundaries within 10mm tolerance', () => {
    const intervals = findPolylineIntervalsMm(
      5000,
      s => (s >= 1234 && s <= 2876) || (s >= 4111 && s <= 4999),
      { stepMm: 100, toleranceMm: 8 },
    )
    expect(intervals).toHaveLength(2)
    expect(Math.abs(intervals[0].startMm - 1234)).toBeLessThanOrEqual(10)
    expect(Math.abs(intervals[0].endMm - 2876)).toBeLessThanOrEqual(10)
    expect(Math.abs(intervals[1].startMm - 4111)).toBeLessThanOrEqual(10)
    expect(Math.abs(intervals[1].endMm - 4999)).toBeLessThanOrEqual(10)
  })

  it('handles empty, all-false, and all-true intervals', () => {
    expect(findPolylineIntervalsMm(0, () => true)).toEqual([])
    expect(findPolylineIntervalsMm(1000, () => false)).toEqual([])
    expect(findPolylineIntervalsMm(1000, () => true)).toEqual([{ startMm: 0, endMm: 1000 }])
  })
})

describe('Path × Water → Auto Bridge & Jetty', () => {
  const river = makeWater('river-1', rect(4000, 0, 6000, 10000), {
    elevationMm: -400,
    fluid: {
      liquid: 'water',
      mode: 'river',
      bank: 'auto',
      surfaceElevationMm: -50,
    },
  })

  it('creates an auto bridge with bank extension, railings, integer mm coords, and water clearance', () => {
    const road = makeRoad('road-1', [{ x: 1000, y: 5000 }, { x: 9000, y: 5000 }])
    const view = makeView({ paths: [road], terrainAreas: [river] })

    const res = solvePathAndWallRelations(view, ALL_ENABLED)
    const bridges = res.paths.filter(p => p.kind === 'bridge')
    expect(bridges).toHaveLength(1)

    const bridge = bridges[0]
    expect(bridge.id).toBe('derived:bridge:road-1:river-1:0')
    expect(bridge.widthMm).toBe(1500) // 1200 + DEFAULT_BRIDGE_WIDTH_DELTA_MM (300)
    expect(bridge.material).toBe('bridge-timber')
    expect(bridge.railing).toBe(true)
    expect(bridge.elevationMm).toBeGreaterThan(-50)
    expect(bridge.centerlineMm.every(isIntegerPoint)).toBe(true)

    // Bank extension ~350mm beyond [4000, 6000] + 50mm proximity -> starts ~3600, ends ~6400
    expect(bridge.centerlineMm[0].x).toBeGreaterThanOrEqual(3550)
    expect(bridge.centerlineMm[0].x).toBeLessThanOrEqual(3660)
    expect(bridge.centerlineMm[bridge.centerlineMm.length - 1].x).toBeGreaterThanOrEqual(6340)
    expect(bridge.centerlineMm[bridge.centerlineMm.length - 1].x).toBeLessThanOrEqual(6450)

    expect(res.records).toContainEqual({
      key: 'bridge:road-1:river-1:0',
      kind: 'path-water-bridge',
      entityId: bridge.id,
      sourceIds: ['road-1', 'river-1'],
      intentOwner: { kind: 'path', id: 'road-1' },
      mode: 'arch-bridge',
    })
  })

  it('creates a jetty when a road starts or ends inside water', () => {
    const roadToWater = makeRoad('road-end', [{ x: 1000, y: 5000 }, { x: 5200, y: 5000 }])
    const roadFromWater = makeRoad('road-start', [{ x: 5200, y: 7000 }, { x: 9000, y: 7000 }])
    const view = makeView({ paths: [roadToWater, roadFromWater], terrainAreas: [river] })

    const res = solvePathAndWallRelations(view, ALL_ENABLED)
    const jettyRecords = res.records.filter(r => r.kind === 'path-water-jetty')
    expect(jettyRecords).toHaveLength(2)
    for (const rec of jettyRecords) {
      expect(rec.mode).toBe('jetty')
    }
    const jettyEnd = res.paths.find(p => p.id === 'derived:bridge:road-end:river-1:0')
    expect(jettyEnd?.railing).toBe(false)
    expect(jettyEnd?.centerlineMm[jettyEnd.centerlineMm.length - 1].x).toBe(5200)
  })

  it('drops tiny water grazes < 250mm and merges spans separated by < 450mm', () => {
    // 100mm graze + 50mm proximity on each side = 200mm < 250mm -> dropped
    const grazePond = makeWater('graze', rect(3000, 5000, 3100, 6000))
    const roadGraze = makeRoad('r-graze', [{ x: 1000, y: 5000 }, { x: 6000, y: 5000 }])
    expect(solvePathWaterSpansMm(roadGraze.centerlineMm, [grazePond])).toEqual([])

    // Two channels separated by 500mm dry land; bank extensions (350mm each) overlap -> merged into 1 bridge
    const ch1 = makeWater('ch-1', rect(2000, 0, 3000, 8000))
    const ch2 = makeWater('ch-2', rect(3500, 0, 4500, 8000))
    const roadMulti = makeRoad('r-multi', [{ x: 500, y: 4000 }, { x: 6000, y: 4000 }])
    const spans = solvePathWaterSpansMm(roadMulti.centerlineMm, [ch1, ch2])
    expect(spans).toHaveLength(1)
    expect(spans[0].touchingWaterIds).toEqual(['ch-1', 'ch-2'])
  })

  it('removes bridge when moved off water and restores customized autoBridgeIntent when moved back', () => {
    const intent = {
      material: 'stone-floor' as const,
      railing: false,
      widthDeltaMm: 500,
      packId: 'modern-urban',
      surfaceAssetRef: { source: 'pack' as const, packId: 'modern-urban', surfaceKey: 'stone' },
    }
    const roadOver = makeRoad('road-1', [{ x: 1000, y: 5000 }, { x: 9000, y: 5000 }], {
      autoBridgeIntent: intent,
    })
    const res1 = solvePathAndWallRelations(makeView({ paths: [roadOver], terrainAreas: [river] }), ALL_ENABLED)
    expect(res1.paths.filter(p => p.kind === 'bridge')).toHaveLength(1)

    // Move road off water (y = 15000 is far from river y in [0, 10000])
    const roadAway = { ...roadOver, centerlineMm: [{ x: 1000, y: 15000 }, { x: 9000, y: 15000 }] }
    const res2 = solvePathAndWallRelations(makeView({ paths: [roadAway], terrainAreas: [river] }), ALL_ENABLED)
    expect(res2.paths.filter(p => p.kind === 'bridge')).toHaveLength(0)

    // Move road back over water -> intent must persist completely
    const roadBack = { ...roadAway, centerlineMm: [{ x: 1000, y: 5000 }, { x: 9000, y: 5000 }] }
    const res3 = solvePathAndWallRelations(makeView({ paths: [roadBack], terrainAreas: [river] }), ALL_ENABLED)
    const restored = res3.paths.find(p => p.kind === 'bridge')
    expect(restored).toBeDefined()
    expect(restored?.material).toBe('stone-floor')
    expect(restored?.railing).toBe(false)
    expect(restored?.widthMm).toBe(1700)
    expect(restored?.packId).toBe('modern-urban')
    expect(restored?.surfaceAssetRef).toEqual(intent.surfaceAssetRef)
  })

  it('skips derived bridge when pinned or overlapping an explicit bridge', () => {
    const pinnedRoad = makeRoad('road-1', [{ x: 1000, y: 5000 }, { x: 9000, y: 5000 }], {
      pinnedRelationKeys: ['bridge:road-1:river-1:0'],
    })
    const resPinned = solvePathAndWallRelations(makeView({ paths: [pinnedRoad], terrainAreas: [river] }), ALL_ENABLED)
    expect(resPinned.paths.filter(p => p.kind === 'bridge')).toHaveLength(0)

    const road = makeRoad('road-2', [{ x: 1000, y: 5000 }, { x: 9000, y: 5000 }])
    const explicitBridge = makeRoad('explicit-b', [{ x: 3800, y: 5000 }, { x: 6200, y: 5000 }], {
      kind: 'bridge',
      material: 'bridge-timber',
    })
    const resOverlap = solvePathAndWallRelations(
      makeView({ paths: [road, explicitBridge], terrainAreas: [river] }),
      ALL_ENABLED,
    )
    expect(resOverlap.paths.filter(p => p.kind === 'bridge')).toHaveLength(1)
    expect(resOverlap.paths.find(p => p.kind === 'bridge')?.id).toBe('explicit-b')
  })

  it('respects autoBridge: false on a road', () => {
    const road = makeRoad('road-1', [{ x: 1000, y: 5000 }, { x: 9000, y: 5000 }], { autoBridge: false })
    const res = solvePathAndWallRelations(makeView({ paths: [road], terrainAreas: [river] }), ALL_ENABLED)
    expect(res.paths.filter(p => p.kind === 'bridge')).toHaveLength(0)
  })
})

describe('Path × Wall → Auto Archway & Low-Wall Fence', () => {
  it('creates an open archway when a road crosses a tall freestanding wall and skips room walls', () => {
    const freeWall = makeWall('w-free', { x: 5000, y: 1000 }, { x: 5000, y: 9000 })
    const roomWall = makeWall('w-room', { x: 7000, y: 1000 }, { x: 7000, y: 9000 }, { roomIds: ['room-1'] })
    const road = makeRoad('r-1', [{ x: 1000, y: 5000 }, { x: 10000, y: 5000 }])

    const res = solvePathAndWallRelations(makeView({ walls: [freeWall, roomWall], paths: [road] }), ALL_ENABLED)
    const updatedFree = res.walls.find(w => w.id === 'w-free')!
    const updatedRoom = res.walls.find(w => w.id === 'w-room')!

    expect(updatedRoom.openings).toHaveLength(0)
    expect(updatedFree.openings).toHaveLength(1)
    const arch = updatedFree.openings[0]
    expect(arch.id).toBe('derived:arch:w-free:r-1:0')
    expect(arch.kind).toBe('door')
    expect(arch.style).toBe('archway')
    expect(arch.state).toBe('open')
    expect(arch.locked).toBe(false)
    expect(arch.secret).toBe(false)
    expect(arch.revealed).toBe(true)
    expect(arch.blocksSight).toBe(false)
    expect(arch.blocksMovement).toBe(false)
    expect(Math.abs(arch.centerOffsetMm - 4000)).toBeLessThanOrEqual(10)
    expect(arch.heightMm).toBe(2400)
  })

  it('morphs a low freestanding wall into a fence with no archway', () => {
    const lowWall = makeWall('w-low', { x: 5000, y: 1000 }, { x: 5000, y: 9000 }, { heightMm: 1000 })
    const road = makeRoad('r-1', [{ x: 1000, y: 5000 }, { x: 10000, y: 5000 }])

    const res = solvePathAndWallRelations(makeView({ walls: [lowWall], paths: [road] }), ALL_ENABLED)
    expect(res.fenceWallIds).toEqual(['w-low'])
    expect(res.walls[0].openings).toHaveLength(0)
    expect(res.records).toContainEqual({
      key: 'fence:w-low',
      kind: 'wall-low-fence',
      entityId: 'w-low',
      sourceIds: ['w-low'],
      intentOwner: { kind: 'wall', id: 'w-low' },
    })
  })

  it('moves archway when road moves and preserves custom autoArchIntent across disappear/reappear', () => {
    const wall = makeWall('w-1', { x: 5000, y: 1000 }, { x: 5000, y: 9000 }, {
      autoArchIntent: {
        style: 'gate',
        widthMm: 1600,
        heightMm: 2100,
        packId: 'ruins-pack',
        assetRef: { source: 'pack', packId: 'ruins-pack', frameFile: 'gate.glb' },
      },
    })
    const roadAt3 = makeRoad('r-1', [{ x: 1000, y: 3000 }, { x: 9000, y: 3000 }])
    const res1 = solvePathAndWallRelations(makeView({ walls: [wall], paths: [roadAt3] }), ALL_ENABLED)
    expect(Math.abs(res1.walls[0].openings[0].centerOffsetMm - 2000)).toBeLessThanOrEqual(10)

    // Move road off wall -> archway disappears
    const roadOff = makeRoad('r-1', [{ x: 1000, y: 15000 }, { x: 9000, y: 15000 }])
    const res2 = solvePathAndWallRelations(makeView({ walls: [wall], paths: [roadOff] }), ALL_ENABLED)
    expect(res2.walls[0].openings).toHaveLength(0)

    // Move road back at y = 7000 -> archway reappears at offset 6000 with full custom intent
    const roadAt7 = makeRoad('r-1', [{ x: 1000, y: 7000 }, { x: 9000, y: 7000 }])
    const res3 = solvePathAndWallRelations(makeView({ walls: [wall], paths: [roadAt7] }), ALL_ENABLED)
    const arch = res3.walls[0].openings[0]
    expect(Math.abs(arch.centerOffsetMm - 6000)).toBeLessThanOrEqual(10)
    expect(arch.style).toBe('gate')
    expect(arch.widthMm).toBe(1600)
    expect(arch.heightMm).toBe(2100)
    expect(arch.packId).toBe('ruins-pack')
    expect(arch.assetRef).toEqual(wall.autoArchIntent?.assetRef)
  })

  it('splits wide crossings into multiple bays and avoids overlapping explicit openings or pinned keys', () => {
    const wall = makeWall('w-wide', { x: 5000, y: 0 }, { x: 5000, y: 12000 })
    const wideRoad = makeRoad('r-wide', [{ x: 1000, y: 6000 }, { x: 9000, y: 6000 }], { widthMm: 3600 })
    const plans = solveWallRoadOpeningsMm(wall, [wideRoad])
    expect(plans.length).toBeGreaterThanOrEqual(2)
    expect(plans[0].opening.widthMm).toBeGreaterThanOrEqual(700)
    expect(plans[0].opening.widthMm).toBeLessThanOrEqual(2600)

    // Ensure no overlap with an explicit door placed right inside the crossing
    const existingDoor = {
      id: 'door-auth',
      wallId: 'w-overlap',
      kind: 'door' as const,
      centerOffsetMm: 4000,
      widthMm: 1000,
      sillMm: 0,
      heightMm: 2100,
      state: 'closed' as const,
      locked: false,
      secret: false,
      revealed: true,
    }
    const wallWithDoor = makeWall('w-overlap', { x: 5000, y: 1000 }, { x: 5000, y: 9000 }, {
      openings: [existingDoor],
    })
    const road = makeRoad('r-1', [{ x: 1000, y: 5000 }, { x: 9000, y: 5000 }])
    const res = solvePathAndWallRelations(makeView({ walls: [wallWithDoor], paths: [road] }), ALL_ENABLED)
    const openings = res.walls[0].openings
    expect(openings.some(o => o.id === 'door-auth')).toBe(true)
    const derived = openings.find(o => o.id !== 'door-auth')
    if (derived) {
      const gap = Math.abs(derived.centerOffsetMm - existingDoor.centerOffsetMm)
      expect(gap).toBeGreaterThanOrEqual((derived.widthMm + existingDoor.widthMm) / 2)
    }

    // Pinned arch key suppresses derived arch
    const wallPinned = makeWall('w-pin', { x: 5000, y: 1000 }, { x: 5000, y: 9000 }, {
      pinnedRelationKeys: ['arch:w-pin:r-1:0'],
    })
    expect(solveWallRoadOpeningsMm(wallPinned, [road])).toEqual([])

    // Road too close to wall end (< 350mm pier) skips archway
    const roadEdge = makeRoad('r-edge', [{ x: 1000, y: 1500 }, { x: 9000, y: 1500 }])
    expect(solveWallRoadOpeningsMm(makeWall('w-short', { x: 5000, y: 1000 }, { x: 5000, y: 9000 }), [roadEdge])).toEqual([])
  })

  it('assigns unique sequential archway keys when a U-shaped road crosses the same wall twice', () => {
    const wall = makeWall('w-u', { x: 5000, y: 0 }, { x: 5000, y: 12000 })
    const uRoad = makeRoad('r-u', [
      { x: 1000, y: 3000 },
      { x: 9000, y: 3000 },
      { x: 9000, y: 9000 },
      { x: 1000, y: 9000 },
    ])

    const res = solvePathAndWallRelations(makeView({ walls: [wall], paths: [uRoad] }), ALL_ENABLED)
    const archRecords = res.records.filter(r => r.kind === 'path-wall-archway')
    expect(archRecords).toHaveLength(2)
    expect(archRecords.map(r => r.key)).toEqual(['arch:w-u:r-u:0', 'arch:w-u:r-u:1'])
    expect(res.walls[0].openings.map(o => o.id)).toEqual([
      'derived:arch:w-u:r-u:0',
      'derived:arch:w-u:r-u:1',
    ])
  })

  it('maps room-clipped freestanding wall segments to their source wall ID via wallSourceIds', () => {
    const seg0 = makeWall('derived:wall-clip:w-orig:0', { x: 5000, y: 0 }, { x: 5000, y: 5000 })
    const seg1 = makeWall('derived:wall-clip:w-orig:1', { x: 5000, y: 7000 }, { x: 5000, y: 12000 })
    const fenceSeg = makeWall('derived:wall-clip:w-fence:0', { x: 8000, y: 0 }, { x: 8000, y: 5000 }, {
      heightMm: 900,
    })
    const road = makeRoad('r-1', [
      { x: 1000, y: 2500 },
      { x: 9000, y: 2500 },
      { x: 9000, y: 9500 },
      { x: 1000, y: 9500 },
    ])
    const wallSourceIds = new Map([
      ['derived:wall-clip:w-orig:0', 'w-orig'],
      ['derived:wall-clip:w-orig:1', 'w-orig'],
      ['derived:wall-clip:w-fence:0', 'w-fence'],
    ])

    const res = solvePathAndWallRelations(
      makeView({ walls: [seg0, seg1, fenceSeg], paths: [road] }),
      ALL_ENABLED,
      { wallSourceIds },
    )

    const archRecords = res.records.filter(r => r.kind === 'path-wall-archway')
    expect(archRecords).toHaveLength(2)
    expect(archRecords.map(r => r.key)).toEqual(['arch:w-orig:r-1:0', 'arch:w-orig:r-1:1'])
    expect(archRecords.map(r => r.wallId)).toEqual(['derived:wall-clip:w-orig:0', 'derived:wall-clip:w-orig:1'])
    expect(archRecords.every(r => r.intentOwner.kind === 'wall' && r.intentOwner.id === 'w-orig')).toBe(true)
    expect(archRecords.every(r => r.sourceIds[0] === 'w-orig')).toBe(true)

    const fenceRecord = res.records.find(r => r.kind === 'wall-low-fence')
    expect(fenceRecord).toEqual({
      key: 'fence:derived:wall-clip:w-fence:0',
      kind: 'wall-low-fence',
      entityId: 'derived:wall-clip:w-fence:0',
      sourceIds: ['w-fence'],
      intentOwner: { kind: 'wall', id: 'w-fence' },
    })
    expect(res.fenceWallIds).toEqual(['derived:wall-clip:w-fence:0'])

    // Pinning against the source wall key suppresses the matching clipped segment archway
    const seg0Pinned = { ...seg0, pinnedRelationKeys: ['arch:w-orig:r-1:0'] }
    const resPinned = solvePathAndWallRelations(
      makeView({ walls: [seg0Pinned, seg1], paths: [road] }),
      ALL_ENABLED,
      { wallSourceIds },
    )
    const remaining = resPinned.records.filter(r => r.kind === 'path-wall-archway')
    expect(remaining.map(r => r.key)).toEqual(['arch:w-orig:r-1:1'])
  })
})

describe('Path × Slope → DP Curved Hillside Stairs', () => {
  it('emits DP slope stairs with bounded riser height and symmetric results when reversed', () => {
    // 11x5 grid, 1000mm cell size: climbs linearly 0 -> 1500mm from x=2000 to x=6000 (slope = 0.375)
    const hf = makeSlopeHeightfield(11, 5, 1000, col => {
      if (col <= 2) return 0
      if (col >= 6) return 1500
      return ((col - 2) / 4) * 1500
    })

    const fwdRoad = makeRoad('r-slope', [{ x: 0, y: 2000 }, { x: 10000, y: 2000 }])
    const revRoad = makeRoad('r-slope', [{ x: 10000, y: 2000 }, { x: 0, y: 2000 }])

    const viewFwd = makeView({
      floor: {
        id: FLOOR_ID,
        name: 'Hill',
        index: 0,
        elevationMm: 0,
        boundsMm: { x: 0, y: 0, width: 10000, height: 4000 },
        heightfield: hf,
      },
      paths: [fwdRoad],
    })
    const viewRev = makeView({ ...viewFwd, paths: [revRoad] })

    const resFwd = solvePathAndWallRelations(viewFwd, ALL_ENABLED)
    const resRev = solvePathAndWallRelations(viewRev, ALL_ENABLED)

    const stairsFwd = resFwd.paths.filter(p => p.kind === 'stairs')
    const stairsRev = resRev.paths.filter(p => p.kind === 'stairs')
    expect(stairsFwd).toHaveLength(1)
    expect(stairsRev).toHaveLength(1)

    const f = stairsFwd[0]
    const r = stairsRev[0]
    expect(f.stepCount).toBeGreaterThanOrEqual(2)
    expect(f.stepCount).toBeLessThanOrEqual(64)
    const riserMm = Math.abs((f.toElevationMm ?? 0) - (f.fromElevationMm ?? 0)) / (f.stepCount ?? 1)
    expect(riserMm).toBeLessThanOrEqual(185)
    expect(f.centerlineMm.every(isIntegerPoint)).toBe(true)

    // Exact reversal symmetry
    expect(r.stepCount).toBe(f.stepCount)
    expect(r.fromElevationMm).toBe(f.toElevationMm)
    expect(r.toElevationMm).toBe(f.fromElevationMm)
    expect(r.centerlineMm).toEqual(f.centerlineMm.slice().reverse())
  })

  it('skips stairs when flat, wide (>4500mm), pinned, or covered by water/bridge', () => {
    const hf = makeSlopeHeightfield(11, 5, 1000, col => col * 300)
    const floor = {
      id: FLOOR_ID,
      name: 'Hill',
      index: 0,
      elevationMm: 0,
      boundsMm: { x: 0, y: 0, width: 10000, height: 4000 },
      heightfield: hf,
    }
    const flatSampler = createHeightSamplerMm({ elevationMm: 0 })
    const road = makeRoad('r-1', [{ x: 1000, y: 2000 }, { x: 9000, y: 2000 }])
    expect(solvePathSlopeFlightsMm(road, flatSampler)).toEqual([])

    const wideRoad = makeRoad('r-wide', [{ x: 1000, y: 2000 }, { x: 9000, y: 2000 }], { widthMm: 5000 })
    expect(solvePathSlopeFlightsMm(wideRoad, createHeightSamplerMm(floor))).toEqual([])

    const pinnedRoad = makeRoad('r-pin', [{ x: 1000, y: 2000 }, { x: 9000, y: 2000 }], {
      pinnedRelationKeys: ['stairs:r-pin:0'],
    })
    const resPinned = solvePathAndWallRelations(makeView({ floor, paths: [pinnedRoad] }), ALL_ENABLED)
    expect(resPinned.paths.filter(p => p.kind === 'stairs')).toHaveLength(0)

    const river = makeWater('water-all', rect(0, 0, 10000, 4000))
    const resWet = solvePathAndWallRelations(makeView({ floor, paths: [road], terrainAreas: [river] }), ALL_ENABLED)
    expect(resWet.paths.filter(p => p.kind === 'stairs')).toHaveLength(0)
  })
})

describe('Path × Path → Seamless Road Junctions', () => {
  it('merges two intersecting roads into a clean integer-mm junction polygon', () => {
    const rA = makeRoad('road-b', [{ x: 1000, y: 5000 }, { x: 9000, y: 5000 }], { widthMm: 1200 })
    const rB = makeRoad('road-a', [{ x: 5000, y: 1000 }, { x: 5000, y: 9000 }], { widthMm: 1000 })

    const res = solvePathAndWallRelations(makeView({ paths: [rA, rB] }), ALL_ENABLED)
    expect(res.junctions).toHaveLength(1)

    const j = res.junctions[0]
    expect(j.id).toBe('derived:junction:road-a+road-b:0')
    expect(j.sourcePathIds).toEqual(['road-a', 'road-b'])
    expect(j.polygonMm.length).toBeGreaterThanOrEqual(4)
    expect(j.polygonMm.every(isIntegerPoint)).toBe(true)
    expect(polygonAreaMm2(j.polygonMm)).toBeGreaterThan(1_000_000)

    expect(res.records).toContainEqual({
      key: 'junction:road-a+road-b:0',
      kind: 'path-path-junction',
      entityId: j.id,
      sourceIds: ['road-a', 'road-b'],
      intentOwner: { kind: 'path', id: 'road-a' },
      mode: 'merged-junction',
    })
  })

  it('merges 3-way T-junctions and skips grade-separated roads (> 200mm apart)', () => {
    const r1 = makeRoad('r1', [{ x: 1000, y: 5000 }, { x: 9000, y: 5000 }])
    const r2 = makeRoad('r2', [{ x: 5000, y: 5000 }, { x: 5000, y: 9000 }])
    const r3 = makeRoad('r3', [{ x: 5000, y: 1000 }, { x: 5000, y: 4900 }])
    const plans = solveRoadJunctionsMm([r1, r2, r3], FLOOR_ID)
    expect(plans).toHaveLength(1)
    expect(plans[0].sourcePathIds).toEqual(['r1', 'r2', 'r3'])

    const highRoad = makeRoad('r-high', [{ x: 5000, y: 1000 }, { x: 5000, y: 9000 }], { elevationMm: 500 })
    expect(solveRoadJunctionsMm([r1, highRoad], FLOOR_ID)).toEqual([])
  })
})

describe('Determinism, disabled config, and zero mutation', () => {
  it('returns input references untouched when relations are disabled', () => {
    const view = makeView({
      paths: [makeRoad('r-1', [{ x: 0, y: 5000 }, { x: 10000, y: 5000 }])],
      terrainAreas: [makeWater('w-1', rect(4000, 0, 6000, 10000))],
      walls: [makeWall('wall-1', { x: 2000, y: 1000 }, { x: 2000, y: 9000 })],
    })
    const res = solvePathAndWallRelations(view, resolveRelationsConfig({ enabled: false }))
    expect(res.paths).toBe(view.paths)
    expect(res.walls).toBe(view.walls)
    expect(res.records).toEqual([])
    expect(res.fenceWallIds).toEqual([])
    expect(res.junctions).toEqual([])
  })

  it('is strictly deterministic and never mutates input view', () => {
    const view = makeView({
      paths: [
        makeRoad('r-1', [{ x: 0, y: 5000 }, { x: 10000, y: 5000 }]),
        makeRoad('r-2', [{ x: 2500, y: 1000 }, { x: 2500, y: 9000 }]),
      ],
      terrainAreas: [makeWater('w-1', rect(4000, 0, 6000, 10000))],
      walls: [
        makeWall('wall-1', { x: 7500, y: 1000 }, { x: 7500, y: 9000 }),
        makeWall('wall-low', { x: 8500, y: 1000 }, { x: 8500, y: 9000 }, { heightMm: 900 }),
      ],
    })
    const before = JSON.stringify(view)
    const run1 = solvePathAndWallRelations(view, ALL_ENABLED)
    const run2 = solvePathAndWallRelations(view, ALL_ENABLED)
    expect(JSON.stringify(view)).toBe(before)
    expect(run1).toEqual(run2)
  })
})
