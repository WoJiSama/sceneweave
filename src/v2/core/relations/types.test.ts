import { describe, expect, it } from 'vitest'
import { sampleHeightfieldMm } from '../../terrain/heightfield.js'
import {
  autoArchIntentSchema,
  autoBridgeIntentSchema,
  autoDoorIntentSchema,
  autoStairIntentSchema,
  parseWorldBlueprint,
  roomFusionModeSchema,
  worldRelationsConfigSchema,
} from '../validate.js'
import type { PointMm, TerrainHeightfieldV2, WorldDocumentV2 } from '../world.js'
import { createHeightSamplerMm, decodeHeightfieldSamplesMm } from './height-sample.js'
import {
  DEFAULT_BRIDGE_WIDTH_DELTA_MM,
  DEFAULT_LOW_FENCE_HEIGHT_MM,
  DEFAULT_STAIR_SLOPE_THRESHOLD,
  resolveRelationsConfig,
} from './types.js'

const floorId = 'ground'
const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]

function baseWorld(): WorldDocumentV2 {
  return {
    format: 'sceneweave-world',
    schemaVersion: 2,
    id: 'rel-test',
    name: 'Relations Test',
    packId: 'fantasy-medieval',
    environment: {
      timeOfDay: 'noon',
      weather: 'clear',
      artStyle2D: 'original',
      sunAzimuthDeg: 135,
      sunElevationDeg: 45,
    },
    floors: [
      { id: floorId, name: 'Ground', index: 0, elevationMm: 0, boundsMm: { x: 0, y: 0, width: 10000, height: 10000 } },
    ],
    buildings: [],
    rooms: [
      {
        id: 'room-1',
        floorId,
        name: 'Hall',
        purpose: 'hall',
        polygonMm: rect(1000, 1000, 5000, 4000),
        elevationMm: 0,
        floorMaterial: 'wood-floor',
        visibility: 'public',
      },
    ],
    walls: [
      {
        id: 'wall-1',
        floorId,
        startMm: { x: 1000, y: 1000 },
        endMm: { x: 5000, y: 1000 },
        thicknessMm: 260,
        heightMm: 2800,
        elevationMm: 0,
        style: 'tavern-masonry',
        roomIds: ['room-1'],
        blocksSight: true,
        blocksMovement: true,
        openings: [],
      },
    ],
    terrainAreas: [],
    paths: [
      {
        id: 'path-1',
        floorId,
        kind: 'road',
        centerlineMm: [{ x: 0, y: 2000 }, { x: 8000, y: 2000 }],
        widthMm: 1200,
        elevationMm: 0,
        material: 'path-cobble',
        visibility: 'public',
      },
    ],
    props: [],
    lights: [],
    privacyMasks: [],
    notes: [],
    assets: {
      'img-1': { id: 'img-1', mimeType: 'image/png' },
      'glb-1': { id: 'glb-1', mimeType: 'model/gltf-binary' },
    },
  }
}

describe('relations defaults & config resolution', () => {
  it('exposes the documented default thresholds', () => {
    expect(DEFAULT_LOW_FENCE_HEIGHT_MM).toBe(1300)
    expect(DEFAULT_BRIDGE_WIDTH_DELTA_MM).toBe(300)
    expect(DEFAULT_STAIR_SLOPE_THRESHOLD).toBe(0.18)
  })

  it('resolves omitted or disabled configs with every flag false', () => {
    expect(resolveRelationsConfig()).toEqual({
      enabled: false,
      autoBridge: false,
      autoArchway: false,
      autoRoadDoor: false,
      autoSlopeStairs: false,
      autoRoomFusion: false,
      autoWallClip: false,
      autoRoadMerge: false,
      autoSlopeFoundation: false,
      autoWaterMerge: false, autoWaterfront: false, autoMount: false, autoPropJoin: false, autoVegetation: false,
    })
    expect(resolveRelationsConfig({ enabled: false, autoBridge: true, autoRoomFusion: true })).toEqual({
      enabled: false,
      autoBridge: false,
      autoArchway: false,
      autoRoadDoor: false,
      autoSlopeStairs: false,
      autoRoomFusion: false,
      autoWallClip: false,
      autoRoadMerge: false,
      autoSlopeFoundation: false,
      autoWaterMerge: false, autoWaterfront: false, autoMount: false, autoPropJoin: false, autoVegetation: false,
    })
  })

  it('defaults individual flags to true when enabled and respects explicit false overrides', () => {
    expect(resolveRelationsConfig({ enabled: true, autoBridge: false, autoWallClip: false })).toEqual({
      enabled: true,
      autoBridge: false,
      autoArchway: true,
      autoRoadDoor: true,
      autoSlopeStairs: true,
      autoRoomFusion: true,
      autoWallClip: false,
      autoRoadMerge: true,
      autoSlopeFoundation: true,
      autoWaterMerge: true, autoWaterfront: true, autoMount: true, autoPropJoin: true, autoVegetation: true,
    })
  })
})

describe('relations Zod schemas & world validation', () => {
  it('keeps legacy blueprints omitting relations and entity fields 100% valid', () => {
    const legacy = baseWorld()
    const parsed = parseWorldBlueprint(legacy)
    expect(parsed.relations).toBeUndefined()
    expect(parsed.rooms[0].fusionMode).toBeUndefined()
    expect(parsed.walls[0].pinnedRelationKeys).toBeUndefined()
    expect(parsed.paths[0].autoBridgeIntent).toBeUndefined()
  })

  it('accepts valid relations config, room fusion modes, intents, pinned keys, and embedded asset refs', () => {
    const doc = baseWorld()
    doc.relations = {
      enabled: true,
      autoBridge: true,
      autoArchway: true,
      autoRoadDoor: false,
      autoSlopeStairs: true,
      autoRoomFusion: true,
      autoWallClip: true,
      autoRoadMerge: true,
      autoSlopeFoundation: true,
    }
    doc.rooms[0] = {
      ...doc.rooms[0],
      fusionMode: 'party-door',
      autoDoor: true,
      pinnedAutoDoor: true,
      autoDoorIntent: {
        style: 'double',
        packId: 'fantasy-medieval',
        assetRef: { source: 'embedded', modelAssetId: 'glb-1', textureAssetId: 'img-1' },
        widthMm: 1200,
        heightMm: 2200,
        sillMm: 0,
        hingeSide: 'left',
        swingDirection: 'inward',
      },
    }
    doc.walls[0] = {
      ...doc.walls[0],
      autoArchway: true,
      autoWallClip: false,
      autoArchIntent: {
        style: 'archway',
        packId: 'fantasy-medieval',
        assetRef: { source: 'embedded', modelAssetId: 'glb-1', textureAssetId: 'img-1' },
        widthMm: 1800,
        heightMm: 2400,
        lowFenceHeightMm: 1300,
      },
      pinnedRelationKeys: ['arch:wall-1:path-1', 'clip:wall-1:room-1'],
    }
    doc.paths[0] = {
      ...doc.paths[0],
      autoBridge: true,
      autoStairs: true,
      autoBridgeIntent: {
        material: 'bridge-timber',
        surfaceAssetRef: { source: 'embedded', assetId: 'img-1', tileSizeMm: 1000 },
        packId: 'fantasy-medieval',
        railing: true,
        widthDeltaMm: 300,
      },
      autoStairIntent: {
        material: 'path-cobble',
        surfaceAssetRef: { source: 'embedded', assetId: 'img-1' },
        packId: 'fantasy-medieval',
        railing: false,
        slopeThreshold: 0.18,
      },
      pinnedRelationKeys: ['bridge:path-1:water-1'],
    }

    const parsed = parseWorldBlueprint(doc)
    expect(parsed.relations).toEqual(doc.relations)
    expect(parsed.rooms[0].fusionMode).toBe('party-door')
    expect(parsed.walls[0].autoArchIntent?.lowFenceHeightMm).toBe(1300)
    expect(parsed.paths[0].autoBridgeIntent?.widthDeltaMm).toBe(300)
    expect(parsed.paths[0].autoStairIntent?.slopeThreshold).toBe(0.18)
  })

  it('validates standalone exported schemas strictly', () => {
    expect(roomFusionModeSchema.safeParse('open-merge').success).toBe(true)
    expect(roomFusionModeSchema.safeParse('invalid').success).toBe(false)
    expect(worldRelationsConfigSchema.safeParse({ enabled: true, extra: true }).success).toBe(false)

    expect(autoDoorIntentSchema.safeParse({ widthMm: 0 }).success).toBe(false)
    expect(autoDoorIntentSchema.safeParse({ widthMm: 20001 }).success).toBe(false)
    expect(autoDoorIntentSchema.safeParse({ heightMm: 20001 }).success).toBe(false)
    expect(autoDoorIntentSchema.safeParse({ sillMm: -1 }).success).toBe(false)
    expect(autoDoorIntentSchema.safeParse({ sillMm: 5001 }).success).toBe(false)
    expect(autoDoorIntentSchema.safeParse({ unknown: 1 }).success).toBe(false)

    expect(autoArchIntentSchema.safeParse({ lowFenceHeightMm: 199 }).success).toBe(false)
    expect(autoArchIntentSchema.safeParse({ lowFenceHeightMm: 3001 }).success).toBe(false)
    expect(autoArchIntentSchema.safeParse({ lowFenceHeightMm: 1200.5 }).success).toBe(false)
    expect(autoArchIntentSchema.safeParse({ lowFenceHeightMm: 200 }).success).toBe(true)
    expect(autoArchIntentSchema.safeParse({ lowFenceHeightMm: 3000 }).success).toBe(true)

    expect(autoBridgeIntentSchema.safeParse({ widthDeltaMm: -501 }).success).toBe(false)
    expect(autoBridgeIntentSchema.safeParse({ widthDeltaMm: 2001 }).success).toBe(false)
    expect(autoBridgeIntentSchema.safeParse({ widthDeltaMm: 100.5 }).success).toBe(false)
    expect(autoBridgeIntentSchema.safeParse({ widthDeltaMm: -500 }).success).toBe(true)
    expect(autoBridgeIntentSchema.safeParse({ widthDeltaMm: 2000 }).success).toBe(true)

    expect(autoStairIntentSchema.safeParse({ slopeThreshold: 0.04 }).success).toBe(false)
    expect(autoStairIntentSchema.safeParse({ slopeThreshold: 2.01 }).success).toBe(false)
    expect(autoStairIntentSchema.safeParse({ slopeThreshold: 0.05 }).success).toBe(true)
    expect(autoStairIntentSchema.safeParse({ slopeThreshold: 2.0 }).success).toBe(true)
  })

  it('rejects invalid pinnedRelationKeys bounds', () => {
    const empty = baseWorld()
    empty.walls[0].pinnedRelationKeys = ['']
    expect(() => parseWorldBlueprint(empty)).toThrow()

    const tooLong = baseWorld()
    tooLong.paths[0].pinnedRelationKeys = ['k'.repeat(161)]
    expect(() => parseWorldBlueprint(tooLong)).toThrow()

    const tooMany = baseWorld()
    tooMany.walls[0].pinnedRelationKeys = Array.from({ length: 129 }, (_, i) => `rel-${i}`)
    expect(() => parseWorldBlueprint(tooMany)).toThrow()
  })

  it('rejects missing or wrong-MIME embedded assets inside relation intents', () => {
    const badDoorModel = baseWorld()
    badDoorModel.rooms[0].autoDoorIntent = { assetRef: { source: 'embedded', modelAssetId: 'img-1' } }
    expect(() => parseWorldBlueprint(badDoorModel)).toThrow()

    const badDoorTex = baseWorld()
    badDoorTex.rooms[0].autoDoorIntent = { assetRef: { source: 'embedded', textureAssetId: 'glb-1' } }
    expect(() => parseWorldBlueprint(badDoorTex)).toThrow()

    const badArchModel = baseWorld()
    badArchModel.walls[0].autoArchIntent = { assetRef: { source: 'embedded', modelAssetId: 'missing' } }
    expect(() => parseWorldBlueprint(badArchModel)).toThrow()

    const badArchTex = baseWorld()
    badArchTex.walls[0].autoArchIntent = { assetRef: { source: 'embedded', textureAssetId: 'missing' } }
    expect(() => parseWorldBlueprint(badArchTex)).toThrow()

    const badBridgeSurface = baseWorld()
    badBridgeSurface.paths[0].autoBridgeIntent = { surfaceAssetRef: { source: 'embedded', assetId: 'glb-1' } }
    expect(() => parseWorldBlueprint(badBridgeSurface)).toThrow()

    const badStairSurface = baseWorld()
    badStairSurface.paths[0].autoStairIntent = { surfaceAssetRef: { source: 'embedded', assetId: 'missing' } }
    expect(() => parseWorldBlueprint(badStairSurface)).toThrow()
  })
})

describe('height-sample', () => {
  it('handles flat floors without a heightfield', () => {
    const sampler = createHeightSamplerMm({ elevationMm: 350 })
    expect(sampler.hasHeightfield).toBe(false)
    expect(sampler.cellSizeMm).toBe(1000)
    expect(sampler.sampleMm(123, -456)).toBe(350)
    expect(sampler.sampleCrossSectionMaxMm(0, 0, 1, 0, 5000)).toBe(350)
    expect(() => sampler.sampleMm(Number.NaN, 0)).toThrow(RangeError)
  })

  it('decodes valid RLE heightfields and rejects malformed ones', () => {
    const hf: TerrainHeightfieldV2 = {
      originMm: { x: 0, y: 0 },
      cellSizeMm: 1000,
      cols: 3,
      rows: 2,
      rleMm: [2, -100, 1, 0, 3, 500],
    }
    expect(Array.from(decodeHeightfieldSamplesMm(hf))).toEqual([-100, -100, 0, 500, 500, 500])

    expect(() => decodeHeightfieldSamplesMm({ ...hf, cellSizeMm: 100 })).toThrow(RangeError)
    expect(() => decodeHeightfieldSamplesMm({ ...hf, cols: 1 })).toThrow(RangeError)
    expect(() => decodeHeightfieldSamplesMm({ ...hf, rleMm: [6] })).toThrow(RangeError)
    expect(() => decodeHeightfieldSamplesMm({ ...hf, rleMm: [5, 0] })).toThrow(RangeError)
    expect(() => decodeHeightfieldSamplesMm({ ...hf, rleMm: [0, 0, 6, 0] })).toThrow(RangeError)
    expect(() => decodeHeightfieldSamplesMm({ ...hf, rleMm: [6, 50001] })).toThrow(RangeError)
  })

  it('isolates frozen height samples from mutable callers and rechecks grid metadata on every projection', () => {
    const hf = { originMm: { x: 0, y: 0 }, cellSizeMm: 500, cols: 3, rows: 2, rleMm: [2, 25, 4, 800] }
    Object.freeze(hf.rleMm)
    const sample = (heightfield: TerrainHeightfieldV2) => createHeightSamplerMm({ elevationMm: 100, heightfield })
    const original = sample(hf)
    decodeHeightfieldSamplesMm(hf).fill(300)
    expect(original.sampleMm(500, 0)).toBe(125)
    expect(sample({ ...hf, originMm: { x: -500, y: 0 } }).sampleMm(500, 0)).toBe(900)
    expect(() => sample({ ...hf, cellSizeMm: 10 })).toThrow(RangeError)
    expect(() => sample({ ...hf, cols: 4 })).toThrow(RangeError)
    const draft = { ...hf, rleMm: hf.rleMm.slice() }
    expect(sample(draft).sampleMm(500, 0)).toBe(125)
    draft.rleMm[1] = 50
    expect(sample(draft).sampleMm(500, 0)).toBe(150)
  })

  it('matches terrain/heightfield.ts sampleHeightfieldMm exactly across corners, edges, interiors, diagonals, and bounds', () => {
    const hf: TerrainHeightfieldV2 = {
      originMm: { x: -1000, y: 500 },
      cellSizeMm: 1000,
      cols: 4,
      rows: 4,
      rleMm: [
        1, 0, 1, 400, 1, 100, 1, 800,
        1, 200, 1, 1500, 1, 300, 1, 600,
        1, -100, 1, 500, 1, 1200, 1, -200,
        1, 0, 1, 300, 1, 400, 1, 900,
      ],
    }
    const floor = { elevationMm: 250, heightfield: hf }
    const sampler = createHeightSamplerMm(floor)
    expect(sampler.hasHeightfield).toBe(true)
    expect(sampler.cellSizeMm).toBe(1000)

    const queries: [number, number][] = [
      // Corners & clamped out-of-bounds
      [-2000, -500], [-1000, 500], [2000, 3500], [5000, 9000],
      // Edges
      [-500, 500], [2000, 1250], [0, 3500],
      // Diagonals & cell interiors
      [-750, 750], [-500, 1000], [-250, 1250],
      [0, 1500], [250, 1750], [500, 2000], [750, 2250],
      [1000, 1200], [333, 2777], [-123, 1890],
    ]
    for (const [x, y] of queries) {
      expect(sampler.sampleMm(x, y)).toBeCloseTo(floor.elevationMm + sampleHeightfieldMm(hf, x, y), 9)
    }
  })

  it('catches ridge peaks between endpoints and center in sampleCrossSectionMaxMm', () => {
    // 5x3 grid, cellSize 1000: ridge along col 1 (x = 1000) at 1200 mm, rest 0.
    // Cross-section from x = 0 to x = 4000 has endpoints (0, 1000) -> 0, (4000, 1000) -> 0,
    // and center (2000, 1000) -> 0, yet crosses the vertical grid line x = 1000 at 1200 mm!
    const ridgeVertical: TerrainHeightfieldV2 = {
      originMm: { x: 0, y: 0 },
      cellSizeMm: 1000,
      cols: 5,
      rows: 3,
      rleMm: [
        1, 0, 1, 1200, 3, 0,
        1, 0, 1, 1200, 3, 0,
        1, 0, 1, 1200, 3, 0,
      ],
    }
    const vSampler = createHeightSamplerMm({ elevationMm: 100, heightfield: ridgeVertical })
    expect(vSampler.sampleMm(0, 1000)).toBe(100)
    expect(vSampler.sampleMm(2000, 1000)).toBe(100)
    expect(vSampler.sampleMm(4000, 1000)).toBe(100)
    expect(vSampler.sampleCrossSectionMaxMm(2000, 1000, 1, 0, 4000)).toBe(1300)

    // Horizontal ridge along row 1 (y = 1000) at 900 mm, missed by endpoints & center (y = 2000).
    const ridgeHorizontal: TerrainHeightfieldV2 = {
      originMm: { x: 0, y: 0 },
      cellSizeMm: 1000,
      cols: 3,
      rows: 5,
      rleMm: [3, 0, 3, 900, 9, 0],
    }
    const hSampler = createHeightSamplerMm({ elevationMm: 0, heightfield: ridgeHorizontal })
    expect(hSampler.sampleCrossSectionMaxMm(1000, 2000, 0, 1, 4000)).toBe(900)

    // Diagonal ridge across a cell: (0,0)=1000, (1,1)=1000, other corners 0.
    // Cross-section from (0,1000) to (1000,0) offset asymmetrically crosses gx - gy = 0.
    const ridgeDiagonal: TerrainHeightfieldV2 = {
      originMm: { x: 0, y: 0 },
      cellSizeMm: 1000,
      cols: 2,
      rows: 2,
      rleMm: [1, 1000, 2, 0, 1, 1000],
    }
    const dSampler = createHeightSamplerMm({ elevationMm: 0, heightfield: ridgeDiagonal })
    expect(dSampler.sampleMm(0, 1000)).toBe(0)
    expect(dSampler.sampleMm(1000, 0)).toBe(0)
    expect(dSampler.sampleCrossSectionMaxMm(500, 500, 1, -1, 1000 * Math.SQRT2)).toBeCloseTo(500, 9)

    // Zero width or zero across vector degenerates to sampleMm(x, y).
    expect(vSampler.sampleCrossSectionMaxMm(2000, 1000, 1, 0, 0)).toBe(100)
    expect(vSampler.sampleCrossSectionMaxMm(2000, 1000, 0, 0, 4000)).toBe(100)
  })
})
