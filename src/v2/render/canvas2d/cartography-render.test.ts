import { describe, expect, it, vi } from 'vitest'
import {
  CARTOGRAPHY_STYLES,
  filterWorldForAudience,
  resolveCartographyStyleId,
  resolveVisuals,
} from '@sceneweave/core'
import type { ArtStyle2D, PointMm, PropV2, WorldDocumentV2 } from '@sceneweave/core'
import * as cartographySprites from './cartography-sprites.js'
import * as cartographySurface from './cartography-surface.js'
import { daylightPainter } from './daylight.js'
import {
  drawChimneySmoke2D,
  EnvironmentMotion2D,
  getIllustratedPropSprite,
  hasIllustratedPropSprite,
  registerCustomCartographySprite,
  renderWorldView2D,
} from './index.js'
import type { Viewport2D } from './index.js'

const floorId = 'ground'
const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
]

interface RecordedFill {
  color: unknown
  alpha: number
  composite: string
  rule?: CanvasFillRule
}

interface RecordedStroke {
  color: unknown
  width: number
  alpha: number
}

interface RecordedEllipse {
  x: number
  y: number
  rx: number
  ry: number
  rot: number
  alpha: number
  color: unknown
}

function makeMockDocument() {
  const createdCanvases: unknown[] = []
  const createCanvas = () => {
    const fills: RecordedFill[] = []
    const stops: [number, string][] = []
    const grad = { addColorStop: (offset: number, color: string) => stops.push([offset, color]) }
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
      save: vi.fn(),
      restore: vi.fn(),
      setTransform: vi.fn(),
      resetTransform: vi.fn(),
      transform: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      rotate: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      arc: vi.fn(),
      ellipse: vi.fn(),
      rect: vi.fn(),
      roundRect: vi.fn(),
      clip: vi.fn(),
      clearRect: vi.fn(),
      stroke: vi.fn(),
      strokeRect: vi.fn(),
      fill: () => fills.push({ color: ctx.fillStyle, alpha: ctx.globalAlpha, composite: ctx.globalCompositeOperation }),
      fillRect: () => fills.push({ color: ctx.fillStyle, alpha: ctx.globalAlpha, composite: ctx.globalCompositeOperation }),
      drawImage: vi.fn(),
      createRadialGradient: vi.fn(() => grad),
      createLinearGradient: vi.fn(() => grad),
      createPattern: vi.fn(() => ({ setTransform: vi.fn() })),
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData: vi.fn(),
      setLineDash: vi.fn(),
      measureText: (t: string) => ({ width: t.length * 6 }),
      fillText: vi.fn(),
    }
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ctx,
      _stops: stops,
      _fills: fills,
      _ctx: ctx,
    }
    createdCanvases.push(canvas)
    return canvas
  }
  const ownerDocument = {
    createElement: vi.fn(() => createCanvas()),
    defaultView: { devicePixelRatio: 1 },
  } as unknown as Document
  return { ownerDocument, createdCanvases }
}

function makeRecordingContext(ownerDocument?: Document) {
  const fills: RecordedFill[] = []
  const strokes: RecordedStroke[] = []
  const ellipses: RecordedEllipse[] = []
  const labels: string[] = []
  const drawImages: unknown[][] = []
  const gradientStops: [number, string][] = []
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
  const state = {
    fillStyle: '' as unknown,
    strokeStyle: '' as unknown,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    filter: 'none',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    matrix: identity,
  }
  const stack: typeof state[] = []
  const multiply = (a: number, b: number, c: number, d: number, e: number, f: number) => {
    const m = state.matrix
    state.matrix = {
      a: m.a * a + m.c * b,
      b: m.b * a + m.d * b,
      c: m.a * c + m.c * d,
      d: m.b * c + m.d * d,
      e: m.a * e + m.c * f + m.e,
      f: m.b * e + m.d * f + m.f,
    }
  }
  const recordFill = (rule?: CanvasFillRule) => {
    fills.push({
      color: state.fillStyle,
      alpha: state.globalAlpha,
      composite: state.globalCompositeOperation,
      rule,
    })
  }
  const grad = () => ({
    addColorStop: (offset: number, color: string) => {
      gradientStops.push([offset, color])
    },
  })
  const ctx = Object.assign(state, {
    canvas: { width: 800, height: 600, ownerDocument },
    save: () => stack.push({ ...state, matrix: { ...state.matrix } }),
    restore: () => {
      const prev = stack.pop()
      if (prev) Object.assign(state, prev)
    },
    setTransform: (a: number | typeof identity, b?: number, c?: number, d?: number, e?: number, f?: number) => {
      state.matrix = typeof a === 'number'
        ? { a, b: b ?? 0, c: c ?? 0, d: d ?? 1, e: e ?? 0, f: f ?? 0 }
        : { ...a }
    },
    resetTransform: () => { state.matrix = { ...identity } },
    getTransform: () => ({ ...state.matrix }),
    transform: multiply,
    translate: (x: number, y: number) => multiply(1, 0, 0, 1, x, y),
    scale: (x: number, y: number) => multiply(x, 0, 0, y, 0, 0),
    rotate: (r: number) => multiply(Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    arc: vi.fn(),
    ellipse: (x: number, y: number, rx: number, ry: number, rot: number) => {
      ellipses.push({ x, y, rx, ry, rot, alpha: state.globalAlpha, color: state.fillStyle })
    },
    rect: vi.fn(),
    roundRect: vi.fn(),
    clip: vi.fn(),
    clearRect: vi.fn(),
    strokeRect: vi.fn(),
    fill: recordFill,
    fillRect: () => recordFill(),
    stroke: () => strokes.push({ color: state.strokeStyle, width: state.lineWidth, alpha: state.globalAlpha }),
    drawImage: (...args: unknown[]) => drawImages.push(args),
    createRadialGradient: vi.fn(grad),
    createLinearGradient: vi.fn(grad),
    createPattern: vi.fn(() => ({ setTransform: vi.fn() })),
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    putImageData: vi.fn(),
    setLineDash: vi.fn(),
    measureText: (t: string) => ({ width: t.length * 6 }),
    fillText: (text: string) => labels.push(text),
  })
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    fills,
    strokes,
    ellipses,
    labels,
    drawImages,
    gradientStops,
  }
}

function makeVillageWorld(packId = 'fantasy-medieval', artStyle2D: ArtStyle2D = 'original'): WorldDocumentV2 {
  return {
    format: 'sceneweave-world',
    schemaVersion: 2,
    id: 'village',
    name: 'Village',
    packId,
    environment: {
      timeOfDay: 'noon',
      weather: 'clear',
      artStyle2D,
      sunAzimuthDeg: 135,
      sunElevationDeg: 55,
    },
    floors: [{
      id: floorId,
      name: 'Ground',
      index: 0,
      elevationMm: 0,
      boundsMm: { x: 0, y: 0, width: 12000, height: 9000 },
    }],
    buildings: [{
      id: 'inn-bldg',
      name: 'Inn',
      floorId,
      roomIds: ['inn-hall'],
      wallStyle: 'tavern-masonry',
      roof: {
        style: 'gable',
        material: 'terracotta',
        overhangMm: 220,
        pitchDeg: 36,
        ridgeAxis: 'x',
        hasChimney: true,
        chimneyPositionMm: { x: 2600, y: 2400 },
      },
      visibility: 'public',
    }],
    rooms: [{
      id: 'inn-hall',
      floorId,
      buildingId: 'inn-bldg',
      name: 'Inn Hall',
      purpose: 'district-exterior',
      polygonMm: rect(1200, 1400, 5200, 4400),
      elevationMm: 0,
      floorMaterial: 'wood-floor',
      visibility: 'public',
      frontage: {
        storeys: 2,
        roofTone: 'clay',
        wallStyle: 'tavern-masonry',
        roof: {
          style: 'gable',
          material: 'terracotta',
          overhangMm: 220,
          pitchDeg: 36,
          ridgeAxis: 'x',
          hasChimney: true,
          chimneyPositionMm: { x: 2600, y: 2400 },
        },
      },
    }],
    walls: [{
      id: 'inn-south',
      floorId,
      startMm: { x: 1200, y: 4400 },
      endMm: { x: 5200, y: 4400 },
      thicknessMm: 240,
      heightMm: 2800,
      elevationMm: 0,
      style: 'tavern-masonry',
      roomIds: ['inn-hall'],
      blocksSight: true,
      blocksMovement: true,
      openings: [{
        id: 'front-window',
        wallId: 'inn-south',
        kind: 'window',
        centerOffsetMm: 2000,
        widthMm: 1000,
        sillMm: 900,
        heightMm: 1200,
        state: 'closed',
        locked: false,
        secret: false,
        revealed: true,
      }],
    }],
    props: [
      {
        id: 'oak-1',
        floorId,
        name: 'Oak',
        category: 'broadleaf-tree',
        volumeKind: 'tree',
        positionMm: { x: 8200, y: 3000 },
        sizeMm: { width: 2200, depth: 2200, height: 4200 },
        elevationMm: 0,
        rotationDeg: 15,
        layer: 'canopy',
        visibility: 'public',
        modelSeed: 101,
      },
      {
        id: 'camp-1',
        floorId,
        name: 'Campfire',
        category: 'campfire',
        positionMm: { x: 7600, y: 6200 },
        sizeMm: { width: 900, depth: 900, height: 450 },
        elevationMm: 0,
        rotationDeg: 0,
        layer: 'object',
        visibility: 'public',
      },
    ],
    assets: {},
    lights: [],
    notes: [],
    paths: [{
      id: 'main-road',
      floorId,
      kind: 'road',
      centerlineMm: [{ x: 400, y: 5800 }, { x: 11200, y: 5800 }],
      widthMm: 1600,
      elevationMm: 0,
      material: 'path-gravel',
      visibility: 'public',
    }],
    terrainAreas: [{
      id: 'cove',
      floorId,
      kind: 'water',
      polygonMm: rect(7800, 600, 11400, 2600),
      elevationMm: -400,
      priority: 1,
      material: 'water-stream',
      visibility: 'public',
    }],
    privacyMasks: [],
  }
}

const frame: Viewport2D = {
  centerMm: { x: 6000, y: 4500 },
  zoomPxPerM: 60,
  widthPx: 800,
  heightPx: 600,
}

describe('M1 2D cartography rendering integration', () => {
  it('re-exports custom cartography sprite registry and smoke helpers from canvas2d index', () => {
    expect(typeof registerCustomCartographySprite).toBe('function')
    expect(typeof hasIllustratedPropSprite).toBe('function')
    expect(typeof getIllustratedPropSprite).toBe('function')
    expect(typeof drawChimneySmoke2D).toBe('function')
  })

  it('skips illustrated paper overlay, structure shadows, and hero sprite lookup in sketch detailMode', () => {
    const doc = makeVillageWorld('fantasy-medieval', 'handDrawn')
    const view = filterWorldForAudience(doc, 'gm')
    const { ownerDocument } = makeMockDocument()
    const { ctx } = makeRecordingContext(ownerDocument)

    const paperSpy = vi.spyOn(cartographySurface, 'drawCartographyPaperOverlay')
    const shadowSpy = vi.spyOn(cartographySurface, 'drawStructureShadows2D')
    const spriteSpy = vi.spyOn(cartographySprites, 'getIllustratedPropSprite')
    try {
      renderWorldView2D(ctx, view, frame, { detailMode: 'sketch', showGrid: false })
      expect(paperSpy).not.toHaveBeenCalled()
      expect(shadowSpy).not.toHaveBeenCalled()
      expect(spriteSpy).not.toHaveBeenCalled()
    } finally {
      paperSpy.mockRestore()
      shadowSpy.mockRestore()
      spriteSpy.mockRestore()
    }
  })

  it.each([
    {
      label: 'pen-parchment',
      packId: 'fantasy-medieval',
      artStyle2D: 'handDrawn' as const,
      expectedStyleId: 'pen-parchment' as const,
      expectedNightWash: 'rgba(22, 50, 92, 0.54)',
      expectedWindowGlow: '#ffbf54',
    },
    {
      label: 'medieval-illustrated',
      packId: 'fantasy-medieval',
      artStyle2D: 'original' as const,
      expectedStyleId: 'medieval-illustrated' as const,
      expectedNightWash: 'rgba(18, 36, 74, 0.48)',
      expectedWindowGlow: '#ffb248',
    },
    {
      label: 'cartoon-storybook',
      packId: 'fairytale-riverside',
      artStyle2D: 'original' as const,
      expectedStyleId: 'cartoon-storybook' as const,
      expectedNightWash: 'rgba(34, 48, 96, 0.44)',
      expectedWindowGlow: '#ffd466',
    },
  ])('invokes paper overlay, structure shadows, and style-resolved night atmosphere for $label', ({
    packId,
    artStyle2D,
    expectedStyleId,
    expectedNightWash,
    expectedWindowGlow,
  }) => {
    const doc = makeVillageWorld(packId, artStyle2D)
    doc.environment.timeOfDay = 'night'
    // Keep sun elevation positive so daytime/directional shadow pipeline is exercised when noon is tested below
    const nightView = filterWorldForAudience(doc, 'gm')
    const { ownerDocument } = makeMockDocument()
    const nightRec = makeRecordingContext(ownerDocument)

    const paperSpy = vi.spyOn(cartographySurface, 'drawCartographyPaperOverlay')
    const shadowSpy = vi.spyOn(cartographySurface, 'drawStructureShadows2D')
    try {
      renderWorldView2D(nightRec.ctx, nightView, frame, { detailMode: 'illustrated', showGrid: false })
      expect(paperSpy).toHaveBeenCalledWith(
        nightRec.ctx,
        nightView.boundsMm,
        expectedStyleId,
        expect.any(Number),
        { aged: false },
      )
      expect(nightRec.fills.some(fill => fill.color === expectedNightWash)).toBe(true)
      expect(nightRec.gradientStops.some(([offset, color]) => offset === 0 && color === expectedWindowGlow)).toBe(true)

      // Noon render invokes unified structure shadows with the matching styleId
      doc.environment.timeOfDay = 'noon'
      const noonView = filterWorldForAudience(doc, 'gm')
      const noonRec = makeRecordingContext(ownerDocument)
      shadowSpy.mockClear()
      renderWorldView2D(noonRec.ctx, noonView, frame, { showGrid: false })
      expect(shadowSpy).toHaveBeenCalledWith(
        noonRec.ctx,
        noonView,
        expect.any(Object),
        expectedStyleId,
        expect.any(Number),
        expect.any(Object),
        undefined,
      )
    } finally {
      paperSpy.mockRestore()
      shadowSpy.mockRestore()
    }
  })

  it('never leaks hidden rooms, secret openings, GM notes, or GM-only chimney/campfire smoke to players', () => {
    const doc = makeVillageWorld('fantasy-medieval', 'handDrawn')
    // Hide the public chimney/campfire so the ONLY smoke sources belong to GM-only or masked areas
    doc.buildings[0].visibility = 'gm'
    doc.rooms[0].visibility = 'gm'
    doc.rooms[0].mapLabel = { name: 'Secret Cult Hall' }
    doc.walls[0].openings.push({
      id: 'secret-hatch',
      wallId: 'inn-south',
      kind: 'door',
      centerOffsetMm: 800,
      widthMm: 800,
      sillMm: 0,
      heightMm: 2000,
      state: 'closed',
      locked: false,
      secret: true,
      revealed: false,
    })
    doc.props = [
      {
        id: 'gm-forge',
        floorId,
        name: 'Hidden Forge',
        category: 'forge',
        positionMm: { x: 2600, y: 2600 },
        sizeMm: { width: 1200, depth: 900, height: 1000 },
        elevationMm: 0,
        rotationDeg: 0,
        layer: 'object',
        visibility: 'gm',
      },
      {
        id: 'masked-campfire',
        floorId,
        name: 'Masked Campfire',
        category: 'campfire',
        positionMm: { x: 9200, y: 6200 },
        sizeMm: { width: 900, depth: 900, height: 400 },
        elevationMm: 0,
        rotationDeg: 0,
        layer: 'object',
        visibility: 'public',
      },
    ]
    doc.notes = [{
      id: 'gm-secret-note',
      floorId,
      kind: 'note',
      visibility: 'gm',
      positionMm: { x: 3000, y: 3000 },
      text: 'Trap Trigger',
    }]
    doc.privacyMasks = [{
      id: 'fog-east',
      floorId,
      polygonMm: rect(8000, 5000, 11000, 7500),
      preservePublicRooms: false,
    }]

    const gmView = filterWorldForAudience(doc, 'gm')
    const playerView = filterWorldForAudience(doc, 'player')

    const gmRec = makeRecordingContext()
    const gmSmokeCount = drawChimneySmoke2D(gmRec.ctx, gmView, gmView.boundsMm, 20, 0, { showBuildingRoofs: true })
    expect(gmSmokeCount).toBeGreaterThanOrEqual(2)

    const playerSmokeRec = makeRecordingContext()
    const playerSmokeCount = drawChimneySmoke2D(playerSmokeRec.ctx, playerView, playerView.boundsMm, 20, 0, { showBuildingRoofs: true })
    expect(playerSmokeCount).toBe(0)
    expect(playerSmokeRec.ellipses).toHaveLength(0)

    const playerFullRec = makeRecordingContext()
    renderWorldView2D(playerFullRec.ctx, playerView, frame, { showGrid: false, showBuildingRoofs: true })
    expect(playerFullRec.labels).not.toContain('Secret Cult Hall')
    expect(playerFullRec.labels).not.toContain('Trap Trigger')
    expect(playerFullRec.labels).not.toContain('S')
    // Final player privacy mask is opaque even-odd cover
    expect(playerFullRec.fills.at(-1)).toEqual({
      color: '#14161a',
      alpha: 1,
      composite: 'source-over',
      rule: 'evenodd',
    })
  })

  it('daylightPainter uses style-specific shadow tint and avoids stale cached shade tiles across style switches', () => {
    const { ownerDocument } = makeMockDocument()
    const doc = makeVillageWorld('fantasy-medieval', 'handDrawn')
    const tree: PropV2 = {
      id: 'small-pine',
      floorId,
      name: 'Pine',
      category: 'pine-tree',
      volumeKind: 'tree',
      positionMm: { x: 4000, y: 4000 },
      sizeMm: { width: 1200, depth: 1200, height: 2600 },
      elevationMm: 0,
      rotationDeg: 0,
      layer: 'canopy',
      visibility: 'public',
    }
    const settings = resolveVisuals({ weather: 'clear', visuals3D: { light: { canopy: 80, sun: 100 } } })

    const paintSmallTreeTile = (packId: string, artStyle2D: ArtStyle2D) => {
      doc.packId = packId
      doc.environment.artStyle2D = artStyle2D
      const view = filterWorldForAudience(doc, 'gm')
      const { ctx, drawImages } = makeRecordingContext(ownerDocument)
      // pixel = 80 => 1200 <= 80 * 22 = 1760, so daylightPainter uses cached shadeTile(doc, shadowHex)
      const painter = daylightPainter(ctx, view, [tree], view.boundsMm, settings, 80)!
      painter.drawStill()
      expect(drawImages).toHaveLength(1)
      return drawImages[0][0] as { _stops: [number, string][] }
    }

    const parchmentTile = paintSmallTreeTile('fantasy-medieval', 'handDrawn')
    const medievalTile = paintSmallTreeTile('fantasy-medieval', 'original')
    const cartoonTile = paintSmallTreeTile('fairytale-riverside', 'original')

    expect(parchmentTile).not.toBe(medievalTile)
    expect(medievalTile).not.toBe(cartoonTile)
    expect(parchmentTile).not.toBe(cartoonTile)

    // Verify each cached tile baked the exact RGB from CARTOGRAPHY_STYLES[styleId].shadow.color
    // pen-parchment: #254a6f -> (37, 74, 111)
    expect(parchmentTile._stops[0][1]).toBe('rgba(37,74,111,0.38)')
    // medieval-illustrated: #1b314f -> (27, 49, 79)
    expect(medievalTile._stops[0][1]).toBe('rgba(27,49,79,0.38)')
    // cartoon-storybook: #2d467d -> (45, 70, 125)
    expect(cartoonTile._stops[0][1]).toBe('rgba(45,70,125,0.38)')

    // Switching back reuses the cached tile for that style rather than rebuilding
    expect(paintSmallTreeTile('fantasy-medieval', 'handDrawn')).toBe(parchmentTile)

    // Verify resolveCartographyStyleId agrees with all 3 styles
    expect(resolveCartographyStyleId('fantasy-medieval', 'handDrawn')).toBe('pen-parchment')
    expect(resolveCartographyStyleId('fantasy-medieval', 'original')).toBe('medieval-illustrated')
    expect(resolveCartographyStyleId('fairytale-riverside', 'original')).toBe('cartoon-storybook')
  })

  it('drawChimneySmoke2D renders deterministically for chimneys & campfires, skips lineArt, and pauses cleanly in EnvironmentMotion2D', () => {
    const doc = makeVillageWorld('fantasy-medieval', 'handDrawn')
    const view = filterWorldForAudience(doc, 'gm')

    const first = makeRecordingContext()
    const second = makeRecordingContext()
    const countA = drawChimneySmoke2D(first.ctx, view, view.boundsMm, 20, 0, { showBuildingRoofs: true })
    const countB = drawChimneySmoke2D(second.ctx, view, view.boundsMm, 20, 0, { showBuildingRoofs: true })
    expect(countA).toBe(2) // roof chimney + campfire
    expect(countB).toBe(2)
    expect(first.ellipses).toEqual(second.ellipses)
    expect(first.ellipses.every(e => e.color === CARTOGRAPHY_STYLES['pen-parchment'].roof.smokeColor)).toBe(true)

    // Advancing time shifts puff positions downwind
    const later = makeRecordingContext()
    drawChimneySmoke2D(later.ctx, view, view.boundsMm, 20, 1.5, { showBuildingRoofs: true })
    expect(later.ellipses).not.toEqual(first.ellipses)

    // Skips lineArt completely
    doc.environment.artStyle2D = 'lineArt'
    const lineArtView = filterWorldForAudience(doc, 'gm')
    const lineArtRec = makeRecordingContext()
    expect(drawChimneySmoke2D(lineArtRec.ctx, lineArtView, lineArtView.boundsMm, 20, 0, { showBuildingRoofs: true })).toBe(0)
    expect(lineArtRec.ellipses).toHaveLength(0)

    // EnvironmentMotion2D respects enabled = false (renders static t=0 curl with zero rAF)
    const raf = vi.fn()
    const host = {
      performance: { now: () => 500 },
      document: { hidden: false },
      requestAnimationFrame: raf,
      cancelAnimationFrame: vi.fn(),
    } as unknown as Window
    const motion = new EnvironmentMotion2D(host)
    motion.enabled = false
    const pausedRec = makeRecordingContext()
    const drawn = motion.smoke(pausedRec.ctx, view, view.boundsMm, 20, false, resolveVisuals(view.environment), { showBuildingRoofs: true })
    motion.finish(pausedRec.ctx)
    expect(drawn).toBe(2)
    expect(pausedRec.ellipses).toEqual(first.ellipses)
    expect(raf).not.toHaveBeenCalled()
  })
})
