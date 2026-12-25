import { describe, expect, it, vi } from 'vitest'
import {
  buildCirclePolygonMm, CARTOGRAPHY_STYLES, cartographyHash, filterWorldForAudience, HERO_SPRITE_CATEGORIES, layoutBuildingDetails,
} from '@sceneweave/core'
import type {
  BuildingV2, CartographyStyleId, FlagshipMapStyleId, PointMm, PropCategory, RoofMaterialKind, RoofStyle, RoomV2, WorldDocumentV2,
} from '@sceneweave/core'
import {
  getIllustratedPropSprite, hasIllustratedPropSprite, registerCustomCartographySprite,
} from './cartography-sprites.js'
import { drawBuildingAttachments2D, drawBuildingRoofPattern2D } from './building-appearance.js'

const FLAGSHIP_STYLES: readonly FlagshipMapStyleId[] = [
  'pen-parchment',
  'medieval-illustrated',
  'cartoon-storybook',
]

interface RecordedOps {
  fills: { style: unknown; alpha: number }[]
  strokes: { style: unknown; width: number; alpha: number }[]
  pathPoints: number[][]
  hasNaN: boolean
}

function createMockContext() {
  const ops: RecordedOps = { fills: [], strokes: [], pathPoints: [], hasNaN: false }
  const check = (...nums: number[]) => {
    for (const n of nums) if (!Number.isFinite(n)) ops.hasNaN = true
  }
  const state = {
    fillStyle: '' as unknown,
    strokeStyle: '' as unknown,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
  }
  const stack: typeof state[] = []
  const noop = () => undefined
  const ctx = Object.assign(state, {
    save: () => stack.push({ ...state }),
    restore: () => {
      const prev = stack.pop()
      if (prev) Object.assign(state, prev)
    },
    clearRect: (x: number, y: number, w: number, h: number) => check(x, y, w, h),
    translate: (x: number, y: number) => check(x, y),
    rotate: (a: number) => check(a),
    scale: (x: number, y: number) => check(x, y),
    beginPath: noop,
    closePath: noop,
    clip: noop,
    moveTo: (x: number, y: number) => { check(x, y); ops.pathPoints.push([x, y]) },
    lineTo: (x: number, y: number) => { check(x, y); ops.pathPoints.push([x, y]) },
    quadraticCurveTo: (cx: number, cy: number, x: number, y: number) => { check(cx, cy, x, y); ops.pathPoints.push([cx, cy, x, y]) },
    arc: (x: number, y: number, r: number, a0: number, a1: number) => { check(x, y, r, a0, a1); ops.pathPoints.push([x, y, r]) },
    ellipse: (x: number, y: number, rx: number, ry: number, rot: number, a0: number, a1: number) => {
      check(x, y, rx, ry, rot, a0, a1)
      ops.pathPoints.push([x, y, rx, ry])
    },
    rect: (x: number, y: number, w: number, h: number) => { check(x, y, w, h); ops.pathPoints.push([x, y, w, h]) },
    roundRect: (x: number, y: number, w: number, h: number) => { check(x, y, w, h); ops.pathPoints.push([x, y, w, h]) },
    fillRect: (x: number, y: number, w: number, h: number) => {
      check(x, y, w, h)
      ops.fills.push({ style: state.fillStyle, alpha: state.globalAlpha })
    },
    fill: () => ops.fills.push({ style: state.fillStyle, alpha: state.globalAlpha }),
    stroke: () => ops.strokes.push({ style: state.strokeStyle, width: state.lineWidth, alpha: state.globalAlpha }),
    createRadialGradient: (x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) => {
      check(x0, y0, r0, x1, y1, r1)
      return { addColorStop: noop }
    },
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
      check(x0, y0, x1, y1)
      return { addColorStop: noop }
    },
  })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, ops }
}

function createMockDocument() {
  const created: { canvas: HTMLCanvasElement; ops: RecordedOps }[] = []
  const createElement = vi.fn((tag: string) => {
    if (tag !== 'canvas') throw new Error(`Unexpected tag: ${tag}`)
    const { ctx, ops } = createMockContext()
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement
    created.push({ canvas, ops })
    return canvas
  })
  return {
    doc: { createElement } as unknown as Document,
    createElement,
    created,
  }
}

function findSeedsForVariants(count: number): number[] {
  const found = new Map<number, number>()
  for (let seed = 0; seed < 500 && found.size < count; seed++) {
    const v = cartographyHash(seed) % count
    if (!found.has(v)) found.set(v, seed)
  }
  return Array.from({ length: count }, (_, i) => found.get(i)!)
}

describe('cartography-sprites', () => {
  it('advertises illustrated sprite support for every HERO_SPRITE_CATEGORIES entry in flagship styles and excludes line-art', () => {
    expect(HERO_SPRITE_CATEGORIES.size).toBeGreaterThanOrEqual(40)
    for (const category of HERO_SPRITE_CATEGORIES) {
      for (const styleId of FLAGSHIP_STYLES) {
        expect(hasIllustratedPropSprite(category, styleId)).toBe(true)
      }
      expect(hasIllustratedPropSprite(category, 'line-art')).toBe(false)
    }
    expect(hasIllustratedPropSprite('generic', 'medieval-illustrated')).toBe(false)
    expect(hasIllustratedPropSprite('sarcophagus', 'pen-parchment')).toBe(false)
  })

  it('returns undefined without a Document, for line-art, or for unsupported categories', () => {
    const { doc } = createMockDocument()
    const base = { category: 'broadleaf-tree' as PropCategory, styleId: 'medieval-illustrated' as CartographyStyleId, packId: 'fantasy-medieval', seed: 7 }
    expect(getIllustratedPropSprite(undefined, base)).toBeUndefined()
    expect(getIllustratedPropSprite(null, base)).toBeUndefined()
    expect(getIllustratedPropSprite(doc, { ...base, styleId: 'line-art' })).toBeUndefined()
    expect(getIllustratedPropSprite(doc, { ...base, category: 'generic' })).toBeUndefined()
  })

  it('bakes every hero sprite category cleanly across all 3 flagship styles with valid coordinates and style ink', () => {
    const representative: readonly PropCategory[] = [
      'broadleaf-tree', 'pine-tree', 'willow-tree', 'dead-tree', 'shrub', 'fern', 'grass-tuft', 'flower-patch',
      'boulder', 'rubble-pile', 'fallen-log',
      'stone-well', 'market-stall', 'tent', 'handcart', 'wooden-fence', 'bridge-rail', 'hay-bale',
      'street-lamp', 'lantern', 'brazier', 'campfire', 'notice-board', 'trail-sign',
      'trestle-table', 'watch-table', 'counter-kitchen', 'wooden-bench', 'stone-bench', 'stool',
      'bed', 'bedroll', 'barrel', 'open-cask', 'crate', 'grain-sack',
      'stove-masonry', 'forge', 'cauldron', 'anvil', 'tool-rack', 'tableware',
    ]
    expect(new Set(representative)).toEqual(HERO_SPRITE_CATEGORIES)

    for (const styleId of FLAGSHIP_STYLES) {
      const { doc, created } = createMockDocument()
      const recipe = CARTOGRAPHY_STYLES[styleId]
      for (const category of representative) {
        const sprite = getIllustratedPropSprite(doc, {
          category,
          styleId,
          packId: styleId === 'cartoon-storybook' ? 'fairytale-riverside' : 'fantasy-medieval',
          seed: 42,
        })
        expect(sprite).toBeDefined()
        const entry = created.at(-1)!
        expect(entry.canvas).toBe(sprite)
        expect(entry.canvas.width).toBe(256)
        expect(entry.canvas.height).toBe(256)
        expect(entry.ops.hasNaN).toBe(false)
        expect(entry.ops.fills.length).toBeGreaterThan(2)
        expect(entry.ops.strokes.length).toBeGreaterThan(2)
        expect(entry.ops.strokes.some(s => s.style === recipe.ink.primary)).toBe(true)
      }
    }
  })

  it('caches deterministically by (styleId, category, variant, aspectRatio) and quantizes elongated dimensions', () => {
    const { doc, createElement } = createMockDocument()
    const [seedV0, seedV1] = findSeedsForVariants(2)

    const tableA = getIllustratedPropSprite(doc, {
      category: 'trestle-table',
      styleId: 'medieval-illustrated',
      packId: 'fantasy-medieval',
      seed: seedV0,
      aspectRatio: 2.05,
    }) as HTMLCanvasElement
    const tableB = getIllustratedPropSprite(doc, {
      category: 'trestle-table',
      styleId: 'medieval-illustrated',
      packId: 'fantasy-medieval',
      seed: seedV0,
      aspectRatio: 1.95,
    }) as HTMLCanvasElement
    expect(tableA).toBe(tableB)
    expect(tableA.width).toBe(256)
    expect(tableA.height).toBe(128)
    expect(createElement).toHaveBeenCalledTimes(1)

    // Tall elongated prop (aspect 0.5 -> 128x256)
    const bed = getIllustratedPropSprite(doc, {
      category: 'bed',
      styleId: 'cartoon-storybook',
      packId: 'fairytale-riverside',
      seed: seedV0,
      aspectRatio: 0.52,
    }) as HTMLCanvasElement
    expect(bed.width).toBe(128)
    expect(bed.height).toBe(256)

    // Different variant or style yields distinct cached sprite
    const tableV1 = getIllustratedPropSprite(doc, {
      category: 'trestle-table',
      styleId: 'medieval-illustrated',
      packId: 'fantasy-medieval',
      seed: seedV1,
      aspectRatio: 2.0,
    })
    const tablePen = getIllustratedPropSprite(doc, {
      category: 'trestle-table',
      styleId: 'pen-parchment',
      packId: 'fantasy-medieval',
      seed: seedV0,
      aspectRatio: 2.0,
    })
    expect(tableV1).not.toBe(tableA)
    expect(tablePen).not.toBe(tableA)
  })

  it('produces 4 distinct crown silhouettes for organic trees and boulders', () => {
    const seeds = findSeedsForVariants(4)
    for (const category of ['broadleaf-tree', 'pine-tree', 'willow-tree', 'boulder'] as const) {
      const { doc, created } = createMockDocument()
      const signatures = seeds.map(seed => {
        getIllustratedPropSprite(doc, {
          category,
          styleId: 'pen-parchment',
          packId: 'fantasy-medieval',
          seed,
        })
        const { ops } = created.at(-1)!
        return JSON.stringify(ops.pathPoints.slice(0, 18))
      })
      expect(new Set(signatures).size).toBe(4)
    }
  })

  it('prioritizes registered custom sprite overrides before procedural baking', () => {
    const { doc, createElement } = createMockDocument()
    const customStamp = { width: 256, height: 256, custom: true } as unknown as HTMLCanvasElement
    const seedForVariant0 = findSeedsForVariants(2)[0]
    registerCustomCartographySprite('medieval-illustrated', 'anvil', 0, customStamp)

    const result = getIllustratedPropSprite(doc, {
      category: 'anvil',
      styleId: 'medieval-illustrated',
      packId: 'fantasy-medieval',
      seed: seedForVariant0,
    })
    expect(result).toBe(customStamp)
    expect(createElement).not.toHaveBeenCalled()
  })

  it('applies optional tint gently on colored styles while preserving pen-parchment cohesion', () => {
    const { doc } = createMockDocument()
    const untinted = getIllustratedPropSprite(doc, {
      category: 'market-stall',
      styleId: 'medieval-illustrated',
      packId: 'fantasy-medieval',
      seed: 0,
    })
    const tinted = getIllustratedPropSprite(doc, {
      category: 'market-stall',
      styleId: 'medieval-illustrated',
      packId: 'fantasy-medieval',
      seed: 0,
      tint: '#2e6fa8',
    })
    expect(tinted).not.toBe(untinted)

    const penBase = getIllustratedPropSprite(doc, {
      category: 'market-stall',
      styleId: 'pen-parchment',
      packId: 'fantasy-medieval',
      seed: 0,
    })
    const penWithTint = getIllustratedPropSprite(doc, {
      category: 'market-stall',
      styleId: 'pen-parchment',
      packId: 'fantasy-medieval',
      seed: 0,
      tint: '#2e6fa8',
    })
    expect(penWithTint).toBe(penBase)
  })

  it('evicts oldest cached sprites when exceeding the per-document FIFO cap', () => {
    const { doc } = createMockDocument()
    const first = getIllustratedPropSprite(doc, {
      category: 'market-stall',
      styleId: 'medieval-illustrated',
      packId: 'fantasy-medieval',
      seed: 0,
      tint: '#100000',
    })
    // Fill > 320 unique cache keys using distinct hex tints
    for (let i = 1; i <= 330; i++) {
      const hex = `#${(0x100000 + i).toString(16).padStart(6, '0')}`
      getIllustratedPropSprite(doc, {
        category: 'market-stall',
        styleId: 'medieval-illustrated',
        packId: 'fantasy-medieval',
        seed: 0,
        tint: hex,
      })
    }
    const rebaked = getIllustratedPropSprite(doc, {
      category: 'market-stall',
      styleId: 'medieval-illustrated',
      packId: 'fantasy-medieval',
      seed: 0,
      tint: '#100000',
    })
    expect(rebaked).toBeDefined()
    expect(rebaked).not.toBe(first)
  })
})

function makeRoofTestFixture(roofStyle: RoofStyle, material: RoofMaterialKind, isTower = false) {
  const floorId = 'ground'
  const polygonMm: PointMm[] = isTower
    ? buildCirclePolygonMm({ x: 2000, y: 2000 }, 1800, 12)
    : [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 3600 }, { x: 0, y: 3600 }]
  const roof = { style: roofStyle, material, overhangMm: 220, pitchDeg: 36, ridgeAxis: 'auto' as const }
  const room: RoomV2 = {
    id: `room-${roofStyle}-${material}-${isTower ? 'tower' : 'rect'}`,
    floorId,
    buildingId: 'b1',
    name: 'House',
    purpose: 'district-exterior',
    polygonMm,
    ...(isTower && { footprintKind: 'circle' as const, tower: { centerMm: { x: 2000, y: 2000 }, radiusMm: 1800, segments: 12 } }),
    elevationMm: 0,
    floorMaterial: 'wood-floor',
    visibility: 'public',
    frontage: { storeys: 2, roofTone: 'clay', wallStyle: 'tavern-masonry', roof },
  }
  const building: BuildingV2 = {
    id: 'b1',
    name: 'House',
    floorId,
    roomIds: [room.id],
    wallStyle: 'tavern-masonry',
    roof,
    visibility: 'public',
    profile: {
      attachments: { chimney: true, dormers: roofStyle === 'gable' || roofStyle === 'hip' ? 'auto' : 'none', towerPennant: isTower },
      attachmentOverrides: [
        { id: 'ch-1', kind: 'chimney', edgeIndex: 0, alongRatio: 0.35, positionMm: { x: 1800, y: 1200 } },
        { id: 'dm-1', kind: 'dormer', edgeIndex: 0, alongRatio: 0.65, positionMm: { x: 3200, y: 1200 } },
        { id: 'pn-1', kind: 'pennant', edgeIndex: 1, alongRatio: 0.5, positionMm: { x: 2000, y: 2000 } },
      ],
    },
  }
  const doc: WorldDocumentV2 = {
    format: 'sceneweave-world',
    schemaVersion: 2,
    id: 'roof-test',
    name: 'Roof Test',
    packId: 'fantasy-medieval',
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 135, sunElevationDeg: 55 },
    floors: [{ id: floorId, name: 'Ground', index: 0, elevationMm: 0, boundsMm: { x: -1000, y: -1000, width: 8000, height: 8000 } }],
    buildings: [building],
    rooms: [room],
    walls: [],
    props: [],
    assets: {},
    lights: [],
    notes: [],
    paths: [],
    terrainAreas: [],
    privacyMasks: [],
  }
  const view = filterWorldForAudience(doc, 'gm')
  const layout = layoutBuildingDetails(view, view.rooms[0], view.buildings[0])
  return { room: view.rooms[0], layout }
}

const TEST_PALETTE = {
  ink: '#352b22',
  softInk: '#665441',
  paper: '#f0dfaf',
  wood: '#a37347',
  lightWood: '#c79a62',
  stone: '#8b8a7b',
  metal: '#535857',
  cloth: '#a55d48',
  leaf: '#526c45',
  glass: '#99d6df',
  fire: '#f8af53',
}

describe('building-appearance illustrated roofs and attachments', () => {
  it.each([
    ['gable', 'thatch', false],
    ['gable', 'wood-shingle', false],
    ['hip', 'terracotta', false],
    ['saltbox', 'slate', false],
    ['gambrel', 'stone', false],
    ['spire', 'wood-shingle', true],
    ['spire', 'thatch', true],
    ['spire', 'slate', false],
    ['battlement', 'stone', false],
    ['battlement', 'stone', true],
  ] as const)('draws %s (%s, tower=%s) across all 3 flagship styles with recipe tokens and zero NaNs', (roofStyle, material, isTower) => {
    const { room, layout } = makeRoofTestFixture(roofStyle, material, isTower)
    for (const styleId of FLAGSHIP_STYLES) {
      const recipe = CARTOGRAPHY_STYLES[styleId]
      const { ctx, ops } = createMockContext()
      expect(() => drawBuildingRoofPattern2D(ctx, room, layout, TEST_PALETTE, 24, false, styleId)).not.toThrow()
      expect(ops.hasNaN).toBe(false)
      expect(ops.fills.length).toBeGreaterThan(0)
      expect(ops.strokes.length).toBeGreaterThan(0)

      const fillColors = ops.fills.map(f => f.style)
      if (roofStyle === 'battlement') {
        expect(fillColors).toContain(recipe.roof.chimneyStone)
        expect(fillColors).toContain(recipe.roof.shadeSlopeTint)
      } else {
        expect(fillColors).toContain(recipe.roof.litSlopeTint)
        expect(fillColors).toContain(recipe.roof.shadeSlopeTint)
        expect(fillColors).toContain(recipe.roof.ridgeBeam)
      }
    }
  })

  it('draws illustrated chimneys, dormers, and pennants with masonry caps, shadows, and dark flues', () => {
    const { layout } = makeRoofTestFixture('gable', 'terracotta', false)
    for (const styleId of FLAGSHIP_STYLES) {
      const recipe = CARTOGRAPHY_STYLES[styleId]
      const { ctx, ops } = createMockContext()
      expect(() => drawBuildingAttachments2D(ctx, layout, TEST_PALETTE, 24, false, true, styleId)).not.toThrow()
      expect(ops.hasNaN).toBe(false)
      const fillColors = ops.fills.map(f => f.style)
      expect(fillColors).toContain(recipe.roof.chimneyStone)
      expect(fillColors).toContain(recipe.roof.shadeSlopeTint)
      expect(fillColors).toContain(recipe.roof.ridgeBeam)
      expect(fillColors).toContain('#1b1612')
    }
  })

  it('preserves monochrome and line-art drafting compatibility when styleId is omitted or line-art', () => {
    const { room, layout } = makeRoofTestFixture('gable', 'terracotta', false)
    for (const [monochrome, styleId] of [[true, 'medieval-illustrated'], [false, 'line-art'], [false, undefined]] as const) {
      const { ctx, ops } = createMockContext()
      drawBuildingRoofPattern2D(ctx, room, layout, TEST_PALETTE, 24, monochrome, styleId)
      drawBuildingAttachments2D(ctx, layout, TEST_PALETTE, 24, monochrome, true, styleId)
      expect(ops.hasNaN).toBe(false)
      const fillColors = ops.fills.map(f => f.style)
      expect(fillColors).not.toContain(CARTOGRAPHY_STYLES['medieval-illustrated'].roof.ridgeBeam)
      expect(fillColors).not.toContain('#1b1612')
    }
  })
})
