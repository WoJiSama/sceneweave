import { describe, expect, it, vi } from 'vitest'
import {
  buildCirclePolygonMm,
  CARTOGRAPHY_STYLES,
  createBlankWorld,
  filterWorldForAudience,
  resolveVisuals,
  type CartographyStyleId,
  type EscarpmentV2,
  type PathV2,
  type PointMm,
  type TerrainAreaV2,
} from '@sceneweave/core'
import { mapLight } from '@sceneweave/terrain'
import {
  drawCartographyCliff2D,
  drawCartographyPaperOverlay,
  drawCartographyRoad2D,
  drawFeatheredWater2D,
  drawStructureShadows2D,
} from './cartography-surface.js'
import { drawSpatialGround } from './spatial-paint.js'
import { canvasFluidField, paintFluid } from './fluid-paint.js'

const ALL_STYLES: readonly CartographyStyleId[] = [
  'pen-parchment',
  'medieval-illustrated',
  'cartoon-storybook',
  'line-art',
]

const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
]

interface RecordedFill {
  color: unknown
  alpha: number
  rule?: CanvasFillRule
  rect?: [number, number, number, number]
  pathCount: number
}

interface RecordedStroke {
  color: unknown
  width: number
  alpha: number
  path: number[][]
  dash: number[]
}

function createMockContext(withDocument = false) {
  const fills: RecordedFill[] = []
  const strokes: RecordedStroke[] = []
  const clips: (CanvasFillRule | undefined)[] = []
  const arcs: number[][] = []
  const ellipses: number[][] = []
  const gradients: { stops: [number, string][] }[] = []
  const createdCanvases: { width: number; height: number; fills: RecordedFill[]; strokes: RecordedStroke[] }[] = []
  const patterns: { source: unknown; repetition: string | null }[] = []

  let pathOps: number[][] = []
  const state = {
    fillStyle: '' as unknown,
    strokeStyle: '' as unknown,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt' as CanvasLineCap,
    lineJoin: 'miter' as CanvasLineJoin,
    dash: [] as number[],
  }
  const stack: (typeof state)[] = []

  const context: Record<string, unknown> = {
    get fillStyle() { return state.fillStyle },
    set fillStyle(v: unknown) { state.fillStyle = v },
    get strokeStyle() { return state.strokeStyle },
    set strokeStyle(v: unknown) { state.strokeStyle = v },
    get globalAlpha() { return state.globalAlpha },
    set globalAlpha(v: number) { state.globalAlpha = v },
    get lineWidth() { return state.lineWidth },
    set lineWidth(v: number) { state.lineWidth = v },
    get lineCap() { return state.lineCap },
    set lineCap(v: CanvasLineCap) { state.lineCap = v },
    get lineJoin() { return state.lineJoin },
    set lineJoin(v: CanvasLineJoin) { state.lineJoin = v },
    save: () => stack.push({ ...state, dash: state.dash.slice() }),
    restore: () => {
      const top = stack.pop()
      if (top) Object.assign(state, top)
    },
    translate: () => undefined,
    scale: () => undefined,
    rotate: () => undefined,
    beginPath: () => { pathOps = [] },
    closePath: () => undefined,
    moveTo: (x: number, y: number) => { pathOps.push([x, y]) },
    lineTo: (x: number, y: number) => { pathOps.push([x, y]) },
    quadraticCurveTo: (cx: number, cy: number, x: number, y: number) => { pathOps.push([cx, cy, x, y]) },
    rect: (x: number, y: number, w: number, h: number) => { pathOps.push([x, y, w, h]) },
    arc: (x: number, y: number, r: number, s: number, e: number) => {
      arcs.push([x, y, r, s, e])
      pathOps.push([x, y, r])
    },
    ellipse: (x: number, y: number, rx: number, ry: number, rot: number) => {
      ellipses.push([x, y, rx, ry, rot])
      pathOps.push([x, y, rx, ry])
    },
    setLineDash: (dash: number[]) => { state.dash = dash.slice() },
    clip: (rule?: CanvasFillRule) => { clips.push(rule) },
    fill: (rule?: CanvasFillRule) => {
      fills.push({ color: state.fillStyle, alpha: state.globalAlpha, rule, pathCount: pathOps.length })
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      fills.push({ color: state.fillStyle, alpha: state.globalAlpha, rect: [x, y, w, h], pathCount: 1 })
    },
    stroke: () => {
      strokes.push({
        color: state.strokeStyle,
        width: state.lineWidth,
        alpha: state.globalAlpha,
        path: pathOps.slice(),
        dash: state.dash.slice(),
      })
    },
    createRadialGradient: () => {
      const stops: [number, string][] = []
      const grad = { addColorStop: (offset: number, color: string) => stops.push([offset, color]) }
      gradients.push({ stops })
      return grad
    },
    createLinearGradient: () => {
      const stops: [number, string][] = []
      const grad = { addColorStop: (offset: number, color: string) => stops.push([offset, color]) }
      gradients.push({ stops })
      return grad
    },
  }

  let ownerDocument: { createElement: ReturnType<typeof vi.fn> } | undefined
  if (withDocument) {
    ownerDocument = {
      createElement: vi.fn(() => {
        const tile = createMockContext(false)
        const rec = { width: 0, height: 0, fills: tile.fills, strokes: tile.strokes }
        createdCanvases.push(rec)
        return {
          get width() { return rec.width },
          set width(w: number) { rec.width = w },
          get height() { return rec.height },
          set height(h: number) { rec.height = h },
          getContext: () => tile.ctx,
        }
      }),
    }
    context.canvas = { width: 800, height: 600, ownerDocument }
    context.createPattern = vi.fn((source: unknown, repetition: string | null) => {
      const pat = { source, repetition }
      patterns.push(pat)
      return pat
    })
  }

  return {
    ctx: context as unknown as CanvasRenderingContext2D,
    fills,
    strokes,
    clips,
    arcs,
    ellipses,
    gradients,
    stack,
    createdCanvases,
    patterns,
    ownerDocument,
  }
}

function makeSun(elevationDeg = 38, azimuthDeg = 135, opacityScale = 100) {
  const env = {
    timeOfDay: 'noon' as const,
    weather: 'clear' as const,
    artStyle2D: 'handDrawn' as const,
    sunAzimuthDeg: azimuthDeg,
    sunElevationDeg: elevationDeg,
  }
  const visuals = resolveVisuals(env)
  return mapLight(env, { ...visuals.light, shadow: opacityScale })
}

describe('drawCartographyPaperOverlay', () => {
  const bounds = { x: 0, y: 0, width: 12000, height: 9000 }

  it.each(ALL_STYLES)('renders cleanly without ownerDocument in %s mode', styleId => {
    const { ctx, fills, strokes, gradients, stack } = createMockContext(false)
    drawCartographyPaperOverlay(ctx, bounds, styleId, 20)
    expect(stack).toHaveLength(0)
    expect(fills.length + strokes.length).toBeGreaterThan(10)
    if (styleId === 'line-art') {
      expect(gradients).toHaveLength(0)
    } else {
      expect(gradients.length).toBeGreaterThanOrEqual(1)
      expect(gradients.at(-1)?.stops.at(-1)?.[1]).toBe(CARTOGRAPHY_STYLES[styleId].paper.vignetteColor)
    }
  })

  it.each(ALL_STYLES)('generates and caches a 256x256 offscreen grain tile with ownerDocument in %s mode', styleId => {
    const { ctx, fills, createdCanvases, patterns, ownerDocument, stack } = createMockContext(true)
    drawCartographyPaperOverlay(ctx, bounds, styleId, 25)
    drawCartographyPaperOverlay(ctx, bounds, styleId, 12)
    expect(stack).toHaveLength(0)
    expect(ownerDocument!.createElement).toHaveBeenCalledTimes(1)
    expect(createdCanvases[0].width).toBe(256)
    expect(createdCanvases[0].height).toBe(256)
    expect(createdCanvases[0].fills.length).toBeGreaterThan(100)
    expect(createdCanvases[0].strokes.length).toBeGreaterThan(20)
    expect(patterns).toHaveLength(1)
    expect(fills.some(f => f.color === patterns[0])).toBe(true)

    // Aged variant gets its own cached tile
    drawCartographyPaperOverlay(ctx, bounds, styleId, 25, { aged: true })
    expect(ownerDocument!.createElement).toHaveBeenCalledTimes(2)
  })

  it('produces identical deterministic vector fallback draws and skips empty bounds', () => {
    const a = createMockContext(false)
    const b = createMockContext(false)
    drawCartographyPaperOverlay(a.ctx, bounds, 'pen-parchment', 20)
    drawCartographyPaperOverlay(b.ctx, bounds, 'pen-parchment', 20)
    expect(a.fills.map(f => ({ ...f, color: typeof f.color === 'string' ? f.color : 'gradient' })))
      .toEqual(b.fills.map(f => ({ ...f, color: typeof f.color === 'string' ? f.color : 'gradient' })))
    expect(a.gradients).toEqual(b.gradients)
    expect(a.strokes).toEqual(b.strokes)

    const empty = createMockContext(false)
    drawCartographyPaperOverlay(empty.ctx, { x: 0, y: 0, width: 0, height: 1000 }, 'pen-parchment', 20)
    expect(empty.fills).toHaveLength(0)
  })
})

describe('drawFeatheredWater2D', () => {
  const pond: TerrainAreaV2 = {
    id: 'pond-1',
    floorId: 'ground',
    kind: 'water',
    material: 'water-stream',
    polygonMm: rect(1000, 1000, 9000, 7000),
    elevationMm: -200,
    priority: 1,
    visibility: 'public',
  }

  it('returns false for lava, ground areas, or invalid polygons', () => {
    const { ctx } = createMockContext(false)
    expect(drawFeatheredWater2D(ctx, { ...pond, fluid: { liquid: 'lava', mode: 'still', bank: 'rock' } }, 'pen-parchment', 20, false)).toBe(false)
    expect(drawFeatheredWater2D(ctx, { ...pond, kind: 'ground' }, 'pen-parchment', 20, false)).toBe(false)
    expect(drawFeatheredWater2D(ctx, { ...pond, polygonMm: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }, 'pen-parchment', 20, false)).toBe(false)
  })

  it.each(ALL_STYLES)('paints multi-band feathered water, ripples, and coastal details in %s', styleId => {
    const recipe = CARTOGRAPHY_STYLES[styleId].water
    const { ctx, fills, strokes, ellipses, arcs, stack } = createMockContext(false)
    const handled = drawFeatheredWater2D(ctx, pond, styleId, 20, false)
    expect(handled).toBe(true)
    expect(stack).toHaveLength(0)

    const strokeColors = new Set(strokes.map(s => s.color))
    const fillColors = new Set(fills.map(f => f.color))
    expect(fillColors.has(recipe.deep)).toBe(true)
    expect(strokeColors.has(recipe.mid)).toBe(true)
    expect(strokeColors.has(recipe.shallow)).toBe(true)
    expect(strokeColors.has(recipe.shoreFeather)).toBe(true)
    expect(strokeColors.has(recipe.ripple)).toBe(true)

    // Coastal rocks (ellipses) and lily pads (arcs) appear when decorations are enabled and zoomed in
    expect(ellipses.length + arcs.length).toBeGreaterThan(0)
  })

  it('suppresses coastal details when hideDecorations is true or zoomed far out, and is deterministic', () => {
    const withDeco = createMockContext(false)
    const noDeco = createMockContext(false)
    const farZoom = createMockContext(false)
    const repeat = createMockContext(false)

    drawFeatheredWater2D(withDeco.ctx, pond, 'cartoon-storybook', 20, false)
    drawFeatheredWater2D(repeat.ctx, pond, 'cartoon-storybook', 20, false)
    drawFeatheredWater2D(noDeco.ctx, pond, 'cartoon-storybook', 20, true)
    drawFeatheredWater2D(farZoom.ctx, pond, 'cartoon-storybook', 140, false)

    expect(withDeco.fills).toEqual(repeat.fills)
    expect(withDeco.strokes).toEqual(repeat.strokes)
    expect(noDeco.arcs).toHaveLength(0)
    expect(noDeco.ellipses).toHaveLength(0)
    expect(farZoom.arcs).toHaveLength(0)
    expect(farZoom.ellipses).toHaveLength(0)
  })
})

describe('drawCartographyRoad2D', () => {
  const bendCenterline: PointMm[] = [
    { x: 0, y: 1000 },
    { x: 4000, y: 1000 },
    { x: 4000, y: 5000 },
    { x: 8000, y: 5000 },
  ]

  const gravelRoad: PathV2 = {
    id: 'road-dirt',
    floorId: 'ground',
    kind: 'road',
    centerlineMm: bendCenterline,
    widthMm: 1600,
    elevationMm: 0,
    material: 'path-gravel',
    visibility: 'public',
  }

  const cobbleRoad: PathV2 = {
    id: 'road-cobble',
    floorId: 'ground',
    kind: 'road',
    centerlineMm: bendCenterline,
    widthMm: 1800,
    elevationMm: 0,
    material: 'path-cobble',
    visibility: 'public',
  }

  it('returns false for bridge, stairs, ramp, and degenerate paths', () => {
    const { ctx } = createMockContext(false)
    expect(drawCartographyRoad2D(ctx, { ...gravelRoad, kind: 'bridge' }, 'pen-parchment', 'handDrawn', 20, 'fantasy-medieval')).toBe(false)
    expect(drawCartographyRoad2D(ctx, { ...gravelRoad, kind: 'stairs' }, 'pen-parchment', 'handDrawn', 20, 'fantasy-medieval')).toBe(false)
    expect(drawCartographyRoad2D(ctx, { ...gravelRoad, kind: 'ramp' }, 'pen-parchment', 'handDrawn', 20, 'fantasy-medieval')).toBe(false)
    expect(drawCartographyRoad2D(ctx, { ...gravelRoad, centerlineMm: [{ x: 0, y: 0 }] }, 'pen-parchment', 'handDrawn', 20, 'fantasy-medieval')).toBe(false)
  })

  it('handles dirt-path and paved-street kinds alongside road', () => {
    const dirtPath = { ...gravelRoad, kind: 'dirt-path' } as unknown as PathV2
    const pavedStreet = { ...gravelRoad, kind: 'paved-street' } as unknown as PathV2

    const dirtCtx = createMockContext(false)
    expect(drawCartographyRoad2D(dirtCtx.ctx, dirtPath, 'pen-parchment', 'handDrawn', 20, 'fantasy-medieval')).toBe(true)
    expect(dirtCtx.strokes.some(s => s.color === CARTOGRAPHY_STYLES['pen-parchment'].road.rutColor)).toBe(true)

    const pavedCtx = createMockContext(false)
    expect(drawCartographyRoad2D(pavedCtx.ctx, pavedStreet, 'medieval-illustrated', 'original', 20, 'fantasy-medieval')).toBe(true)
    expect(pavedCtx.fills.some(f => f.color === CARTOGRAPHY_STYLES['medieval-illustrated'].road.cobbleStone)).toBe(true)
  })

  it.each(ALL_STYLES)('draws smoothed bends, verges, double wheel ruts, and pebbles for dirt roads in %s', styleId => {
    const recipe = CARTOGRAPHY_STYLES[styleId].road
    const { ctx, strokes, fills, ellipses, stack } = createMockContext(false)
    expect(drawCartographyRoad2D(ctx, gravelRoad, styleId, 'handDrawn', 20, 'fantasy-medieval')).toBe(true)
    expect(stack).toHaveLength(0)

    const mainStroke = strokes.find(s => s.color === recipe.fill)
    expect(mainStroke).toBeDefined()
    // Smoothed corner fillets add intermediate curve samples beyond the raw 4 bend vertices
    expect(mainStroke!.path.length).toBeGreaterThan(bendCenterline.length)

    expect(strokes.some(s => s.color === recipe.verge)).toBe(true)
    const rutStrokes = strokes.filter(s => s.color === recipe.rutColor)
    expect(rutStrokes.length).toBeGreaterThanOrEqual(2)
    expect(fills.some(f => f.color === recipe.pebbleColor)).toBe(true)
    expect(ellipses.length).toBeGreaterThan(0)
  })

  it.each(ALL_STYLES)('draws mortar, curbs, and irregular cobblestones for paved streets in %s', styleId => {
    const recipe = CARTOGRAPHY_STYLES[styleId].road
    const { ctx, strokes, fills, ellipses, stack } = createMockContext(false)
    expect(drawCartographyRoad2D(ctx, cobbleRoad, styleId, 'original', 20, 'fantasy-medieval')).toBe(true)
    expect(stack).toHaveLength(0)

    expect(strokes.some(s => s.color === recipe.cobbleMortar)).toBe(true)
    expect(strokes.some(s => s.color === recipe.cobbleHighlight)).toBe(true)
    expect(fills.some(f => f.color === recipe.cobbleStone)).toBe(true)
    expect(ellipses.length).toBeGreaterThan(10)
  })
})

describe('drawCartographyCliff2D & spatial-paint integration', () => {
  const cliff: EscarpmentV2 = {
    id: 'cliff-1',
    floorId: 'ground',
    visibility: 'public',
    highSide: 'left',
    guideMm: [{ x: 1000, y: 2000 }, { x: 5000, y: 2000 }, { x: 8000, y: 4000 }],
    stations: [
      { distanceMm: 0, bottomElevationMm: 0, topElevationMm: 3200, offsetMm: 0, overhangMm: 0 },
      { distanceMm: 7600, bottomElevationMm: 0, topElevationMm: 3600, offsetMm: 0, overhangMm: -500 },
    ],
    seed: 42,
  }

  it.each(['pen-parchment', 'medieval-illustrated', 'cartoon-storybook'] as const)(
    'draws rock face, hachures, scree, rim, and directional shadow in %s',
    styleId => {
      const recipe = CARTOGRAPHY_STYLES[styleId].cliff
      const { ctx, fills, strokes, stack } = createMockContext(false)
      drawCartographyCliff2D(ctx, cliff, styleId, 20, makeSun(), true)
      expect(stack).toHaveLength(0)

      expect(fills.some(f => f.color === recipe.shadowColor)).toBe(true)
      expect(fills.some(f => f.color === recipe.faceDark)).toBe(true)
      expect(strokes.some(s => s.color === recipe.faceLight)).toBe(true)
      expect(strokes.some(s => s.color === recipe.hachure)).toBe(true)
      expect(strokes.some(s => s.color === recipe.rimInk)).toBe(true)
      expect(strokes.some(s => s.color === recipe.lipAccent)).toBe(true)
      expect(fills.some(f => f.color === recipe.screeLight || f.color === recipe.screeDark)).toBe(true)
    },
  )

  it('omits cast shadow in line-art mode and supports closed cliffs', () => {
    const closedCliff: EscarpmentV2 = {
      ...cliff,
      id: 'mesa-1',
      closed: true,
      guideMm: rect(2000, 2000, 6000, 5000),
      stations: [{ distanceMm: 0, bottomElevationMm: 0, topElevationMm: 3000 }],
    }
    const { ctx, fills, clips, stack } = createMockContext(false)
    drawCartographyCliff2D(ctx, closedCliff, 'line-art', 20, makeSun(), true)
    expect(stack).toHaveLength(0)
    expect(clips).toContain('evenodd')
    expect(fills.some(f => f.color === CARTOGRAPHY_STYLES['line-art'].cliff.shadowColor)).toBe(false)
  })

  it('wires drawSpatialGround to illustrated cliffs and muted pen-parchment ocean while keeping legacy fallback', () => {
    const doc = createBlankWorld({ widthMm: 12000, heightMm: 10000 })
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 12000, height: 10000 }
    doc.terrainAreas = []
    doc.escarpments = [cliff]
    doc.environment.globalWaterLevelMm = 1500
    const view = filterWorldForAudience(doc, 'gm')

    const illustrated = createMockContext(false)
    drawSpatialGround(illustrated.ctx, view, view.boundsMm, 20, true, undefined, {
      styleId: 'pen-parchment',
      sun: makeSun(),
      illustrated: true,
    })
    expect(illustrated.stack).toHaveLength(0)
    expect(illustrated.fills.some(f => f.color === CARTOGRAPHY_STYLES['pen-parchment'].water.mid)).toBe(true)
    expect(illustrated.fills.some(f => f.color === CARTOGRAPHY_STYLES['pen-parchment'].cliff.faceDark)).toBe(true)

    const legacy = createMockContext(false)
    drawSpatialGround(legacy.ctx, view, view.boundsMm, 20, true, undefined, undefined)
    expect(legacy.stack).toHaveLength(0)
    expect(legacy.fills.some(f => f.color === '#63d8da')).toBe(true)
    expect(legacy.strokes.some(s => s.color === '#634635')).toBe(true)
  })
})

describe('drawStructureShadows2D', () => {
  function makeShadowView() {
    const doc = createBlankWorld({ widthMm: 20000, heightMm: 16000 })
    const floorId = doc.floors[0].id
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 20000, height: 16000 }
    doc.buildings = [{
      id: 'b-keep',
      name: 'Keep',
      floorId,
      roomIds: ['hall'],
      wallStyle: 'tavern-masonry',
      roof: { style: 'gable', material: 'slate', overhangMm: 200, pitchDeg: 35, ridgeAxis: 'auto' },
      profile: { storeys: 2 },
      visibility: 'public',
    }]
    doc.rooms = [
      {
        id: 'hall',
        floorId,
        buildingId: 'b-keep',
        name: 'Hall',
        purpose: 'hall',
        polygonMm: rect(1000, 1000, 5000, 4500),
        elevationMm: 0,
        floorMaterial: 'stone-floor',
        visibility: 'public',
      },
      {
        id: 'tower',
        floorId,
        name: 'Watch Tower',
        purpose: 'tower',
        footprintKind: 'circle',
        tower: { centerMm: { x: 9000, y: 3000 }, radiusMm: 1800, segments: 16 },
        polygonMm: buildCirclePolygonMm({ x: 9000, y: 3000 }, 1800, 16),
        elevationMm: 0,
        floorMaterial: 'stone-floor',
        visibility: 'public',
      },
    ]
    doc.walls = [
      {
        id: 'standalone-wall',
        floorId,
        startMm: { x: 12000, y: 2000 },
        endMm: { x: 16000, y: 2000 },
        thicknessMm: 300,
        heightMm: 3000,
        elevationMm: 0,
        style: 'tavern-masonry',
        roomIds: [],
        blocksSight: true,
        blocksMovement: true,
        openings: [],
      },
      {
        id: 'room-wall',
        floorId,
        startMm: { x: 1000, y: 1000 },
        endMm: { x: 5000, y: 1000 },
        thicknessMm: 250,
        heightMm: 3000,
        elevationMm: 0,
        style: 'tavern-masonry',
        roomIds: ['hall'],
        blocksSight: true,
        blocksMovement: true,
        openings: [],
      },
    ]
    doc.terrainAreas = [
      {
        id: 'plateau',
        floorId,
        kind: 'ground',
        material: 'ground-rock',
        polygonMm: rect(2000, 8000, 8000, 12000),
        elevationMm: 1200,
        priority: 1,
        visibility: 'public',
      },
      {
        id: 'flat-grass',
        floorId,
        kind: 'ground',
        material: 'ground-grass',
        polygonMm: rect(10000, 8000, 14000, 12000),
        elevationMm: 0,
        priority: 0,
        visibility: 'public',
      },
    ]
    return filterWorldForAudience(doc, 'gm')
  }

  it('projects unified nonzero shadows for rooms, round towers, standalone walls, and elevated plateaus', () => {
    const view = makeShadowView()
    const { ctx, fills, arcs, clips, stack } = createMockContext(false)
    drawStructureShadows2D(ctx, view, view.boundsMm, 'pen-parchment', 20, makeSun())
    expect(stack).toHaveLength(0)

    const shadowColor = CARTOGRAPHY_STYLES['pen-parchment'].shadow.color
    // 1 fill for elevated plateau (clipped outside plateau top) + 1 unified single-pass fill for rooms + tower + standalone wall
    const shadowFills = fills.filter(f => f.color === shadowColor)
    expect(shadowFills).toHaveLength(2)
    expect(shadowFills.every(f => f.rule === 'nonzero')).toBe(true)
    expect(clips).toContain('evenodd')
    // Round tower extrudes base + shifted circles
    expect(arcs.length).toBe(2)
  })

  it('skips completely in line-art mode or when sun opacity is zero', () => {
    const view = makeShadowView()
    const lineArt = createMockContext(false)
    drawStructureShadows2D(lineArt.ctx, view, view.boundsMm, 'line-art', 20, makeSun())
    expect(lineArt.fills).toHaveLength(0)

    const noSun = createMockContext(false)
    drawStructureShadows2D(noSun.ctx, view, view.boundsMm, 'pen-parchment', 20, makeSun(38, 135, 0))
    expect(noSun.fills).toHaveLength(0)
  })

  it('respects scalePlacement filter to skip animating items', () => {
    const view = makeShadowView()
    const skippedAll = createMockContext(false)
    drawStructureShadows2D(skippedAll.ctx, view, view.boundsMm, 'cartoon-storybook', 20, makeSun(), () => false)
    expect(skippedAll.fills).toHaveLength(0)

    const skippedTower = createMockContext(false)
    drawStructureShadows2D(skippedTower.ctx, view, view.boundsMm, 'pen-parchment', 20, makeSun(), id => id !== 'tower')
    expect(skippedTower.arcs).toHaveLength(0)
    expect(skippedTower.fills.length).toBeGreaterThan(0)
  })

  it('renders soft-tip layered shadow pass for medieval-illustrated style', () => {
    const view = makeShadowView()
    const { ctx, fills, stack } = createMockContext(false)
    drawStructureShadows2D(ctx, view, view.boundsMm, 'medieval-illustrated', 20, makeSun())
    expect(stack).toHaveLength(0)
    const shadowColor = CARTOGRAPHY_STYLES['medieval-illustrated'].shadow.color
    // 1 plateau fill + 2 soft-edge structure shadow passes
    expect(fills.filter(f => f.color === shadowColor)).toHaveLength(3)
  })
})

describe('paintFluid cartography palettes', () => {
  function runPaintFluid(packId: string, style: 'original' | 'handDrawn' | 'tea' | 'lineArt', liquid: 'water' | 'coolant' | 'lava' = 'water') {
    const doc = createBlankWorld({ widthMm: 10000, heightMm: 8000 })
    doc.packId = packId
    doc.environment.artStyle2D = style
    doc.terrainAreas = [{
      id: 'river-1',
      floorId: doc.floors[0].id,
      kind: 'water',
      material: 'water-stream',
      polygonMm: rect(1000, 2000, 9000, 5500),
      elevationMm: -300,
      priority: 1,
      visibility: 'public',
      fluid: { liquid, mode: 'river', bank: 'auto' },
    }]
    const view = filterWorldForAudience(doc, 'player')
    const profile = canvasFluidField(view).profile(view.terrainAreas[0])!
    const { ctx, fills, strokes } = createMockContext(false)
    paintFluid(ctx, view, profile, style, 20, false, view.props, false)
    return { fills, strokes }
  }

  it('uses pen-parchment antique teal palette for handDrawn and tea styles', () => {
    const expected = CARTOGRAPHY_STYLES['pen-parchment'].water
    for (const style of ['handDrawn', 'tea'] as const) {
      const { fills, strokes } = runPaintFluid('fantasy-medieval', style, 'water')
      expect(fills[0].color).toBe(expected.deep)
      expect(strokes.some(s => s.color === expected.shallow)).toBe(true)
      expect(strokes.some(s => s.color === expected.ripple)).toBe(true)
    }
  })

  it('uses medieval-illustrated and cartoon-storybook palettes for original style', () => {
    const med = runPaintFluid('fantasy-medieval', 'original', 'water')
    expect(med.fills[0].color).toBe(CARTOGRAPHY_STYLES['medieval-illustrated'].water.deep)
    expect(med.strokes.some(s => s.color === CARTOGRAPHY_STYLES['medieval-illustrated'].water.shallow)).toBe(true)

    const cartoon = runPaintFluid('fairytale-riverside', 'original', 'water')
    expect(cartoon.fills[0].color).toBe(CARTOGRAPHY_STYLES['cartoon-storybook'].water.deep)
    expect(cartoon.strokes.some(s => s.color === CARTOGRAPHY_STYLES['cartoon-storybook'].water.shallow)).toBe(true)
  })

  it('keeps lineArt, coolant, and lava palettes exact', () => {
    const lineArt = runPaintFluid('fantasy-medieval', 'lineArt', 'water')
    expect(lineArt.fills[0].color).toBe('#e7eceb')

    const coolant = runPaintFluid('fantasy-medieval', 'original', 'coolant')
    expect(coolant.fills[0].color).toBe('#123d63')

    const lava = runPaintFluid('fantasy-medieval', 'original', 'lava')
    expect(lava.fills[0].color).toBe('#531f26')
  })
})
