import { describe, expect, it } from 'vitest'
import type { DerivedRelationsViewV2, OpeningV2, PathV2, PointMm, TerrainAreaV2, WallV2, WorldViewV2 } from '@sceneweave/core'
import { renderWorldView2D, type Viewport2D } from './index.js'

const floorId = 'ground'
const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]

interface RecordedRect {
  x: number
  y: number
  w: number
  h: number
  color: string
  op: 'fill' | 'stroke'
}

interface RecordedFill {
  color: unknown
  path: number[][]
}

interface RecordedArc {
  x: number
  y: number
  r: number
  color: string
}

function recordingContext() {
  const fills: RecordedFill[] = []
  const rects: RecordedRect[] = []
  const arcs: RecordedArc[] = []
  const strokes: { color: string; width: number; path: number[][] }[] = []
  let points: number[][] = []
  let lastArc: { x: number; y: number; r: number } | undefined
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
  const state = {
    fillStyle: '', strokeStyle: '', globalAlpha: 1, globalCompositeOperation: 'source-over',
    lineWidth: 1, lineCap: 'butt', lineJoin: 'miter', clipDepth: 0, dash: [] as number[], matrix: identity,
  }
  function transform(a: number, b: number, c: number, d: number, e: number, f: number) {
    const m = state.matrix
    state.matrix = {
      a: m.a * a + m.c * b, b: m.b * a + m.d * b,
      c: m.a * c + m.c * d, d: m.b * c + m.d * d,
      e: m.a * e + m.c * f + m.e, f: m.b * e + m.d * f + m.f,
    }
  }
  const stack: typeof state[] = []
  const noop = () => undefined
  const context = Object.assign(state, {
    save: () => stack.push({ ...state }),
    restore: () => Object.assign(state, stack.pop()),
    fill: () => {
      fills.push({ color: state.fillStyle, path: points.slice() })
      if (lastArc) arcs.push({ ...lastArc, color: state.fillStyle })
    },
    fillRect: (x: number, y: number, w: number, h: number) => rects.push({ x, y, w, h, color: state.fillStyle, op: 'fill' }),
    strokeRect: (x: number, y: number, w: number, h: number) => rects.push({ x, y, w, h, color: state.strokeStyle, op: 'stroke' }),
    fillText: noop,
    measureText: (text: string) => ({ width: text.length * 6 }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createLinearGradient: () => ({ addColorStop: noop }),
    setLineDash: (dash: number[]) => { state.dash = dash },
    clearRect: noop,
    setTransform(a: number | typeof identity, b: number, c: number, d: number, e: number, f: number) {
      state.matrix = typeof a === 'number' ? { a, b, c, d, e, f } : { ...a }
    },
    getTransform: () => ({ ...state.matrix }),
    translate: (x: number, y: number) => transform(1, 0, 0, 1, x, y),
    scale: (x: number, y: number) => transform(x, 0, 0, y, 0, 0),
    rotate: (r: number) => transform(Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0),
    rect: noop, roundRect: noop,
    beginPath: () => { points = []; lastArc = undefined },
    closePath: noop,
    moveTo: (x: number, y: number) => points.push([x, y]),
    lineTo: (x: number, y: number) => points.push([x, y]),
    quadraticCurveTo: (...coords: number[]) => points.push(coords),
    arc: (x: number, y: number, r: number) => { lastArc = { x, y, r } },
    ellipse: noop,
    clip: () => { state.clipDepth++ },
    stroke: () => strokes.push({ color: state.strokeStyle, width: state.lineWidth, path: points.slice() }),
  })
  return { ctx: context as unknown as CanvasRenderingContext2D, fills, rects, arcs, strokes }
}

const viewport: Viewport2D = {
  centerMm: { x: 6000, y: 5000 },
  zoomPxPerM: 60,
  widthPx: 960,
  heightPx: 720,
}

function baseView(artStyle2D: 'original' | 'lineArt' = 'original', derivedRelations?: DerivedRelationsViewV2): WorldViewV2 {
  const boundsMm = { x: 0, y: 0, width: 12000, height: 10000 }
  const water: TerrainAreaV2 = {
    id: 'pond', floorId, kind: 'water', polygonMm: rect(7000, 1000, 11500, 9000),
    elevationMm: -200, material: 'water-stream', priority: 1, visibility: 'public',
  }
  const roadA: PathV2 = {
    id: 'road-a', floorId, kind: 'road', centerlineMm: [{ x: 1000, y: 3000 }, { x: 6000, y: 3000 }],
    widthMm: 1400, elevationMm: 0, material: 'path-cobble', visibility: 'public',
  }
  const roadB: PathV2 = {
    id: 'road-b', floorId, kind: 'road', centerlineMm: [{ x: 3500, y: 500 }, { x: 3500, y: 5500 }],
    widthMm: 1400, elevationMm: 0, material: 'path-cobble', visibility: 'public',
  }
  const jetty: PathV2 = {
    id: 'jetty-1', floorId, kind: 'bridge', centerlineMm: [{ x: 6500, y: 6500 }, { x: 9500, y: 6500 }],
    widthMm: 1500, elevationMm: 150, material: 'bridge-timber', railing: false, visibility: 'public',
  }
  const fenceWall: WallV2 = {
    id: 'fence-1', floorId, startMm: { x: 1000, y: 8000 }, endMm: { x: 4600, y: 8000 },
    thicknessMm: 220, heightMm: 1000, elevationMm: 0, style: 'timber-cabin', roomIds: [],
    blocksSight: false, blocksMovement: true, openings: [],
  }
  const archwayOpening: OpeningV2 = {
    id: 'arch-1', wallId: 'masonry-1', kind: 'door', style: 'archway', centerOffsetMm: 1500, widthMm: 1400,
    sillMm: 0, heightMm: 2200, state: 'open', locked: false, secret: false, revealed: true,
  }
  const masonryWall: WallV2 = {
    id: 'masonry-1', floorId, startMm: { x: 5000, y: 1000 }, endMm: { x: 5000, y: 4000 },
    thicknessMm: 260, heightMm: 2600, elevationMm: 0, style: 'tavern-masonry', roomIds: [],
    blocksSight: true, blocksMovement: true, openings: [archwayOpening],
  }
  return {
    sourceId: 'rel2d', name: 'Relations 2D', packId: 'fantasy-medieval', audience: 'gm', boundsMm,
    floor: { id: floorId, name: 'Ground', index: 0, elevationMm: 0, boundsMm },
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D, sunAzimuthDeg: 135, sunElevationDeg: 55 },
    buildings: [], rooms: [], walls: [fenceWall, masonryWall], terrainAreas: [water],
    paths: [roadA, roadB, jetty], props: [], lights: [], privacyMasks: [], notes: [], assets: {},
    ...(derivedRelations ? { derivedRelations } : {}),
  }
}

const sampleRelations: DerivedRelationsViewV2 = {
  records: [
    { key: 'jetty:1', kind: 'path-water-jetty', entityId: 'jetty-1', sourceIds: ['road-a', 'pond'], intentOwner: { kind: 'path', id: 'road-a' }, mode: 'jetty' },
    { key: 'fence:1', kind: 'wall-low-fence', entityId: 'fence-1', sourceIds: ['fence-1'], intentOwner: { kind: 'wall', id: 'fence-1' } },
    { key: 'arch:1', kind: 'path-wall-archway', entityId: 'arch-1', wallId: 'masonry-1', sourceIds: ['road-a', 'masonry-1'], intentOwner: { kind: 'wall', id: 'masonry-1' } },
  ],
  byEntityId: {
    'jetty-1': { key: 'jetty:1', kind: 'path-water-jetty', entityId: 'jetty-1', sourceIds: ['road-a', 'pond'], intentOwner: { kind: 'path', id: 'road-a' }, mode: 'jetty' },
    'fence-1': { key: 'fence:1', kind: 'wall-low-fence', entityId: 'fence-1', sourceIds: ['fence-1'], intentOwner: { kind: 'wall', id: 'fence-1' } },
    'arch-1': { key: 'arch:1', kind: 'path-wall-archway', entityId: 'arch-1', wallId: 'masonry-1', sourceIds: ['road-a', 'masonry-1'], intentOwner: { kind: 'wall', id: 'masonry-1' } },
  },
  fenceWallIds: ['fence-1'],
  junctions: [
    {
      id: 'junc-1', floorId, polygonMm: rect(2700, 2200, 4300, 3800),
      elevationMm: 0, material: 'path-cobble', sourcePathIds: ['road-a', 'road-b'],
    },
  ],
  foundations: [],
}

describe('Canvas2D derived relations rendering', () => {
  it.each(['original', 'lineArt'] as const)('renders junctions, low fences, jetties and archways cleanly in %s style', style => {
    const { ctx, fills, rects, arcs, strokes } = recordingContext()
    const view = baseView(style, sampleRelations)
    expect(() => renderWorldView2D(ctx, view, viewport, { showGrid: false })).not.toThrow()

    // Junction polygon was traced and filled with road surface paint.
    const junctionFill = fills.find(f =>
      f.path.length >= 4 &&
      f.path.some(([x, y]) => x === 2700 && y === 2200) &&
      f.path.some(([x, y]) => x === 4300 && y === 3800),
    )
    expect(junctionFill).toBeDefined()

    // Fence posts: 3600mm / 1200mm = 3 spans -> 4 square posts drawn at x = 0, 1200, 2400, 3600 centered on y = 0.
    const fencePosts = rects.filter(r => r.op === 'fill' && Math.abs(r.y + r.h / 2) < 0.01 && Math.abs(r.w - r.h) < 0.01)
    expect(fencePosts.length).toBeGreaterThanOrEqual(4)
    expect(fencePosts.some(p => Math.abs(p.x + p.w / 2 - 0) < 1)).toBe(true)
    expect(fencePosts.some(p => Math.abs(p.x + p.w / 2 - 3600) < 1)).toBe(true)

    // Jetty bollards drawn as circles near waterward tip (x = 9500, y = 6500 +/- 600).
    const tipBollards = arcs.filter(a => Math.abs(a.x - 9500) < 150 && Math.abs(Math.abs(a.y - 6500) - 600) < 120)
    expect(tipBollards.length).toBeGreaterThanOrEqual(2)

    // Fence rail centerline stroke exists from (0, 0) to (3600, 0).
    expect(strokes.some(s => s.path.length === 2 && s.path[0][0] === 0 && s.path[1][0] === 3600 && s.path[0][1] === 0 && s.path[1][1] === 0)).toBe(true)
  })

  it('preserves exact legacy rendering when derivedRelations is omitted', () => {
    const legacy = recordingContext()
    const view = baseView('original')
    expect(() => renderWorldView2D(legacy.ctx, view, viewport, { showGrid: false })).not.toThrow()

    // No junction polygon fill when derivedRelations is undefined.
    const junctionFill = legacy.fills.find(f =>
      f.path.length >= 4 &&
      f.path.some(([x, y]) => x === 2700 && y === 2200) &&
      f.path.some(([x, y]) => x === 4300 && y === 3800),
    )
    expect(junctionFill).toBeUndefined()

    // No jetty bollards when jetty relation is absent.
    const tipBollards = legacy.arcs.filter(a => Math.abs(a.x - 9500) < 150 && Math.abs(Math.abs(a.y - 6500) - 600) < 120)
    expect(tipBollards.length).toBe(0)

    // Fence wall is rendered as a thick masonry wall bar (0..3600 x -110..110) instead of square fence posts.
    const masonryBar = legacy.rects.find(r => r.op === 'fill' && r.x === 0 && r.w === 3600 && r.h === 220)
    expect(masonryBar).toBeDefined()
  })

  it('renders derived junctions before player privacy masks', () => {
    const { ctx, fills } = recordingContext()
    const view: WorldViewV2 = {
      ...baseView('original', sampleRelations),
      audience: 'player',
      privacyMasks: [{
        id: 'mask-1',
        floorId,
        outerMm: rect(2500, 2000, 4500, 4000),
        holesMm: [],
      }],
    }
    renderWorldView2D(ctx, view, viewport, { showGrid: false })
    const junctionIndex = fills.findIndex(f =>
      f.path.length >= 4 && f.path.some(([x, y]) => x === 2700 && y === 2200),
    )
    const maskIndex = fills.findIndex(f =>
      f.path.length >= 4 && f.path.some(([x, y]) => x === 2500 && y === 2000),
    )
    expect(junctionIndex).toBeGreaterThanOrEqual(0)
    expect(maskIndex).toBeGreaterThan(junctionIndex)
  })
})
