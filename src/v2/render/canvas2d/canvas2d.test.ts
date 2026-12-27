import { describe, expect, it, vi } from 'vitest'
import { createBlankWorld, createNaturalSurface, filterSceneForAudience, filterWorldForAudience, freezeSnapshot, hexCellCornersMm, isSimplePolygonMm, layoutBuildingDetails, resolvePlanViewSlice, resolveVisuals, simplifyAndSmoothPolygonMm, simplifyAndSmoothPolylineMm,
  strokeFootprintMm, WorldStore } from '@sceneweave/core'
import type { OpeningV2, PathV2, PointMm, PropV2, TerrainHeightfieldV2, WallV2, WorldDocumentV2 } from '@sceneweave/core'
import { applyTerrainBrush, createEmptyHeightfield, encodeHeightfieldRle, localEnvironment, sampleHeightfieldMm } from '@sceneweave/terrain'
import {
  computePinchViewport, computeSelectionHandles2D, createTextureCache2D, getPlayerEntrances2D, hitTestHandle2D, hitTestStackWorldView2D, extractContourSegmentsMm, findClosestWallSnap, hitTestRectWorldView2D, hitTestWorldView2D, renderWorldView2D,
  renderWorldView2DToCanvas, samplePropLineStamps2D, SceneweaveCanvas2DEditor, screenToWorldMm, snapPointMm, worldMmToScreen,
} from './index.js'
import type { Canvas2DEditorOptions, CanvasOverlayDrawContextV2, Editor2DCallbacks, TerrainSculptConfig, TextureCache2D, Tool2D, Viewport2D } from './index.js'
import { pointBounds, spatialQuery } from './spatial-index2d.js'
import { canopyShadeLayer, daylightPainter } from './daylight.js'
import { spriteBatch } from './sprite-batch.js'
import { EnvironmentMotion2D, PlanLayerCache2D } from './environment-motion.js'
import { drawNaturalGround2D } from './natural-paint.js'
import { drawCameraMotion2D, renderWorldPositionPreview2D } from './renderer2d.js'
import { canvasFluidField, paintFluid } from './fluid-paint.js'
import { getBuildingDetails2D, previewBuildingPlan2D } from './building-appearance.js'

const floorId = 'ground'
const rectangle = (x0: number, y0: number, x1: number, y1: number): PointMm[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]

function opening(id: string, centerOffsetMm: number, secret = false): OpeningV2 {
  return { id, wallId: 'partition', kind: 'door', centerOffsetMm, widthMm: 800, sillMm: 0,
    heightMm: 2000, state: 'closed', locked: false, secret, revealed: false }
}

function prop(id: string, positionMm: PointMm, options: Partial<PropV2> = {}): PropV2 {
  return { id, floorId, name: id, category: 'trestle-table', positionMm, sizeMm: { width: 1200, depth: 400, height: 750 },
    elevationMm: 0, rotationDeg: 90, layer: 'object', visibility: 'public', ...options }
}

function world(): WorldDocumentV2 {
  return {
    format: 'sceneweave-world', schemaVersion: 2, id: 'tavern', name: 'Tavern', packId: 'fantasy-medieval',
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 135, sunElevationDeg: 60 },
    floors: [{ id: floorId, name: 'Ground', index: 0, elevationMm: 0, boundsMm: { x: -1000, y: -1000, width: 9000, height: 6500 } }],
    buildings: [],
    rooms: [
      { id: 'hall', floorId, name: 'Hall', purpose: 'hall', polygonMm: rectangle(0, 0, 4000, 4000),
        elevationMm: 0, floorMaterial: 'wood-floor', visibility: 'public' },
      { id: 'vault', floorId, name: 'Vault', purpose: 'vault', polygonMm: rectangle(4000, 0, 7000, 4000),
        elevationMm: 0, floorMaterial: 'stone-floor', visibility: 'gm' },
    ],
    walls: [{
      id: 'partition', floorId, startMm: { x: 4000, y: 0 }, endMm: { x: 4000, y: 4000 }, thicknessMm: 250, heightMm: 2600,
      elevationMm: 0, style: 'tavern-masonry', roomIds: ['hall', 'vault'], blocksSight: true, blocksMovement: true,
      openings: [opening('door', 900), opening('secret-door', 2800, true)],
    }],
    props: [
      prop('table', { x: 1800, y: 1700 }),
      prop('hidden-cache', { x: 3200, y: 1600 }, { visibility: 'gm' }),
      prop('vault-table', { x: 5300, y: 1800 }, { roomId: 'vault' }),
    ],
    assets: {}, lights: [], notes: [], paths: [], terrainAreas: [], privacyMasks: [],
  }
}

const viewport: Viewport2D = {
  centerMm: { x: -2298.375, y: 4216.625 }, zoomPxPerM: 73.29, widthPx: 1073.5, heightPx: 681.25,
}

describe('Canvas2D map coordinates', () => {
  it('round trips integer world coordinates across pan, zoom and fractional canvas dimensions', () => {
    for (const point of [{ x: 0, y: 0 }, { x: -8103, y: 9678 }, { x: 309, y: -198 }, { x: 8910, y: 283 }]) {
      expect(screenToWorldMm(worldMmToScreen(point, viewport), viewport)).toEqual(point)
    }
    const screen = { x: 247.49, y: 409.37 }
    const roundTrip = worldMmToScreen(screenToWorldMm(screen, viewport), viewport)
    const halfMmPx = viewport.zoomPxPerM / 2000
    expect(Math.abs(roundTrip.x - screen.x)).toBeLessThanOrEqual(halfMmPx)
    expect(Math.abs(roundTrip.y - screen.y)).toBeLessThanOrEqual(halfMmPx)
    const belowCenter = worldMmToScreen({ ...viewport.centerMm, y: viewport.centerMm.y + 1000 }, viewport)
    expect(belowCenter.y).toBeCloseTo(viewport.heightPx / 2 + viewport.zoomPxPerM)
  })

  it('snaps to the world grid on either side of the origin', () => {
    expect(snapPointMm({ x: -1490, y: 730 }, 500)).toEqual({ x: -1500, y: 500 })
    expect(snapPointMm({ x: -0.2, y: 2.7 }, 0)).toEqual({ x: 0, y: 3 })
  })
})

describe('Canvas2D two-finger viewport', () => {
  const start: Viewport2D = { widthPx: 800, heightPx: 600, zoomPxPerM: 80, centerMm: { x: 1200, y: -600 } }
  const a = { x: 60, y: 140 }, b = { x: 140, y: 140 }
  const anchor = screenToWorldMm({ x: 100, y: 140 }, start)

  it.each([[160, 160], [40, 40], [800, 260], [1, 8]])('zooms with separation %i while keeping the moving midpoint anchored', (span, zoom) => {
    const mid = { x: 320, y: 180 }
    const next = computePinchViewport(start, a, b, { ...mid, x: mid.x - span / 2 }, { ...mid, x: mid.x + span / 2 }, 8, 260)
    expect(next.zoomPxPerM).toBe(zoom)
    expect(screenToWorldMm(mid, next)).toEqual(anchor)
  })

  it('pans without magnification when the fingers translate together', () => {
    const next = computePinchViewport(start, a, b, { x: 110, y: 100 }, { x: 190, y: 100 }, 8, 260)
    expect(next.zoomPxPerM).toBe(80)
    expect(next.centerMm).toEqual({ x: 575, y: -100 })
    expect(start.centerMm).toEqual({ x: 1200, y: -600 })
  })

  it('keeps a finite scale and follows the midpoint when contacts coincide', () => {
    const opened = computePinchViewport(start, a, a, a, b, 8, 260)
    expect(opened.zoomPxPerM).toBe(start.zoomPxPerM)
    expect(screenToWorldMm({ x: 100, y: 140 }, opened)).toEqual(screenToWorldMm(a, start))
    expect(computePinchViewport(opened, a, b, a, a, 8, 260)).toEqual(start)
  })
})

describe('Canvas2D hit testing', () => {
  it('picks an opening before an overlapping prop and detects the wall band and room', () => {
    const doc = world()
    doc.props.push(prop('on-threshold', { x: 4000, y: 900 }))
    const view = filterWorldForAudience(doc, 'gm')
    expect(hitTestWorldView2D(view, { x: 4105, y: 1000 }, 0)).toEqual({ kind: 'opening', id: 'door', wallId: 'partition' })
    expect(hitTestWorldView2D(view, { x: 4120, y: 2200 }, 0)).toEqual({ kind: 'wall', id: 'partition' })
    expect(hitTestWorldView2D(view, { x: 4130, y: 2200 }, 0)).toEqual({ kind: 'room', id: 'vault' })
    expect(hitTestWorldView2D(view, { x: 2600, y: 3700 }, 0)).toEqual({ kind: 'room', id: 'hall' })
    expect(hitTestWorldView2D(view, { x: -400, y: 4200 }, 0)).toBeNull()
  })

  it('uses the scaled, rotated prop footprint and picks the highest visible layer', () => {
    const doc = world()
    doc.props[0] = { ...doc.props[0], scale: 1.25 }
    doc.props.push(prop('ground-detail', { x: 1800, y: 1700 }, { layer: 'ground', elevationMm: 100 }))
    const view = filterWorldForAudience(doc, 'gm')
    expect(hitTestWorldView2D(view, { x: 1800, y: 2390 }, 0)).toEqual({ kind: 'prop', id: 'table' })
    expect(hitTestWorldView2D(view, { x: 2240, y: 1700 }, 0)).toEqual({ kind: 'room', id: 'hall' })
  })

  it('picks overlapping water in the same surface order used for painting', () => {
    const doc = world()
    const polygonMm = rectangle(800, 4200, 3600, 5100)
    const base = { floorId, polygonMm, elevationMm: -300, visibility: 'public' } as const
    const river = { ...base, id: 'creek', priority: 1, kind: 'water', material: 'water-stream' } as const
    doc.terrainAreas.push({ ...base, id: 'bank', priority: 99, kind: 'ground', material: 'ground-rock' },
      { ...river, id: 'higher-private', visibility: 'gm', priority: 2 },
      { ...river, id: 'first-visible', fluid: { liquid: 'coolant', mode: 'canal', bank: 'metal', surfaceElevationMm: -80 } },
      { ...river, id: 'same-elevation', fluid: { liquid: 'lava', mode: 'still', bank: 'rock', surfaceElevationMm: -80 } }, river)
    const point = { x: 1800, y: 4600 }
    expect(hitTestWorldView2D(filterWorldForAudience(doc, 'gm'), point, 0)).toEqual({ kind: 'terrainArea', id: 'higher-private' })
    expect(hitTestWorldView2D(filterWorldForAudience(doc, 'player'), point, 0)).toEqual({ kind: 'terrainArea', id: 'first-visible' })
  })

  it('only picks players’ filtered rooms, openings and props', () => {
    const doc = world()
    const gm = filterWorldForAudience(doc, 'gm')
    const player = filterWorldForAudience(doc, 'player')
    expect(player.rooms.map(({ id }) => id)).toEqual(['hall'])
    expect(player.walls.flatMap(wall => wall.openings.map(({ id }) => id))).toEqual(['door'])
    expect(player.props.map(({ id }) => id)).toEqual(['table'])
    expect(hitTestWorldView2D(gm, { x: 4000, y: 2800 }, 0)).toEqual({ kind: 'opening', id: 'secret-door', wallId: 'partition' })
    expect(hitTestWorldView2D(player, { x: 4000, y: 2800 }, 0)).toEqual({ kind: 'wall', id: 'partition' })
    expect(hitTestWorldView2D(player, { x: 5600, y: 2900 }, 0)).toBeNull()
    expect(hitTestWorldView2D(player, { x: 5300, y: 1800 }, 0)).toBeNull()
    expect(hitTestWorldView2D(player, { x: 3200, y: 1600 }, 0)).toEqual({ kind: 'room', id: 'hall' })
    expect(hitTestWorldView2D(player, { x: 4000, y: 900 }, 0)).toEqual({ kind: 'opening', id: 'door', wallId: 'partition' })
  })

  it('picks opaque player mask coverage and keeps public holes interactive', () => {
    const doc = world()
    doc.privacyMasks.push({ id: 'cover', floorId, polygonMm: rectangle(-750, -750, 7500, 5000), preservePublicRooms: true })
    const player = filterWorldForAudience(doc, 'player')
    expect(hitTestWorldView2D(player, { x: 5100, y: 2100 }, 0)).toEqual({ kind: 'privacyMask', id: 'mask:0' })
    expect(hitTestWorldView2D(player, { x: 1800, y: 1700 }, 0)).toEqual({ kind: 'prop', id: 'table' })
    expect(findClosestWallSnap(player, { x: 4120, y: 900 }, 400)).toBeNull()
  })
})

function selectionWorld(): WorldDocumentV2 {
  const doc = world()
  doc.props = [prop('table', { x: 1000, y: 1000 }, { rotationDeg: 45, scale: 2 })]
  doc.lights = [{ id: 'lamp', floorId, positionMm: { x: 2600, y: 2000 }, elevationMm: 0, color: '#fff',
    radiusMm: 3000, intensity: 1, visibility: 'public' }]
  doc.notes = [{ id: 'memo', floorId, positionMm: { x: 3000, y: 3000 }, kind: 'note', visibility: 'public', text: 'Memo' }]
  return doc
}

const table = { kind: 'prop', id: 'table' } as const
const lamp = { kind: 'light', id: 'lamp' } as const
const memo = { kind: 'note', id: 'memo' } as const

describe('Canvas2D marquee hit testing', () => {
  it('uses the scaled, rotated prop footprint and the light and note anchors, including boundary contacts', () => {
    const view = filterWorldForAudience(selectionWorld(), 'gm')
    expect(hitTestRectWorldView2D(view, { x: 3000, y: 3000, width: -1300, height: -1300 })).toEqual([table, lamp, memo])
    expect(hitTestRectWorldView2D(view, { x: 1800, y: 100, width: 50, height: 80 })).toEqual([])
    expect(hitTestRectWorldView2D(view, { x: 2500, y: 2000, width: 100, height: 0 })).toEqual([lamp])
    expect(hitTestRectWorldView2D(view, { x: 1750, y: 1750, width: 0, height: 0 })).toEqual([table])
    const quarterTurn = { ...view, props: [prop('table', { x: 0, y: 0 })] }
    for (const x of [-200, 200]) for (const y of [-600, 600]) {
      expect(hitTestRectWorldView2D(quarterTurn, { x, y, width: 0, height: 0 })).toEqual([table])
    }
  })

  it('excludes opaque mask intersections and hidden centers while retaining visible fragments and public-room holes', () => {
    const doc = selectionWorld()
    doc.rooms = []
    doc.props = [prop('table', { x: 750, y: 1000 }, { rotationDeg: 0, sizeMm: { width: 4000, depth: 1000, height: 500 } }),
      prop('covered', { x: 1150, y: 1000 })]
    doc.lights[0].positionMm = { x: 1200, y: 1100 }
    doc.notes[0].positionMm = { x: 1100, y: 1150 }
    doc.privacyMasks = [1000, 1800].map(x => ({ id: `mask-${x}`, floorId,
      polygonMm: rectangle(x, 500, x + 400, 1500), preservePublicRooms: false }))
    const player = filterWorldForAudience(doc, 'player')
    const covered = { x: 1050, y: 1050, width: 200, height: 200 }
    expect(hitTestRectWorldView2D(filterWorldForAudience(doc, 'gm'), covered)).toEqual([table, { kind: 'prop', id: 'covered' }, lamp, memo])
    expect(hitTestRectWorldView2D(player, covered)).toEqual([])
    expect(hitTestRectWorldView2D(player, { x: 950, y: 1050, width: 100, height: 30 })).toEqual([table])
    for (const height of [0, 100]) {
      expect(hitTestRectWorldView2D(player, { x: 1100, y: 1100, width: 800, height })).toEqual([table])
    }
    doc.rooms = [world().rooms[0]]
    doc.privacyMasks[0].preservePublicRooms = true
    expect(hitTestRectWorldView2D(filterWorldForAudience(doc, 'player'), covered)).toEqual([table, { kind: 'prop', id: 'covered' }, lamp, memo])
  })
})

describe('Canvas2D resolved mask boundaries', () => {
  it('detects a public hole wholly inside the marquee and keeps a boundary-only contact covered', () => {
    const doc = world()
    doc.props = [prop('beam', { x: 0, y: 1000 }, { rotationDeg: 7, sizeMm: { width: 9000, depth: 2500, height: 100 } })]
    doc.rooms = [{ ...doc.rooms[0], polygonMm: rectangle(1400, 650, 1500, 725) }]
    const cover = { id: 'cover', floorId, polygonMm: rectangle(1100, 500, 3100, 1500), preservePublicRooms: true }
    doc.privacyMasks = [cover]
    const box = { x: 1100, y: 500, width: 2000, height: 1000 }
    const player = () => filterWorldForAudience(doc, 'player')
    expect(hitTestRectWorldView2D(player(), box)).toEqual([{ kind: 'prop', id: 'beam' }])
    expect(hitTestRectWorldView2D(player(), { x: 1400, y: 650, width: 100, height: 75 })).toEqual([{ kind: 'prop', id: 'beam' }])
    cover.preservePublicRooms = false
    expect(hitTestRectWorldView2D(player(), box)).toEqual([])
  })
})

describe('Canvas2D wall placement', () => {
  it('projects onto the wall vector and clamps to the actual segment endpoints', () => {
    const doc = world()
    const wall: WallV2 = { ...doc.walls[0], id: 'diagonal', startMm: { x: 0, y: 0 }, endMm: { x: 3000, y: 4000 }, openings: [] }
    doc.walls.push(wall)
    const view = filterWorldForAudience(doc, 'gm')
    const projected = findClosestWallSnap(view, { x: 1820, y: 1760 }, 400.01)
    expect(projected?.wallId).toBe('diagonal')
    expect(projected?.pointMm).toEqual({ x: 1500, y: 2000 })
    expect(projected?.centerOffsetMm).toBeCloseTo(2500)
    expect(projected?.angleRad).toBeCloseTo(Math.atan2(4000, 3000))
    expect(findClosestWallSnap(view, { x: 3000, y: 4100 }, 200)).toMatchObject({
      wallId: 'diagonal', centerOffsetMm: 5000, pointMm: { x: 3000, y: 4000 },
    })
    expect(findClosestWallSnap(view, { x: 1820, y: 1760 }, 399)).toBeNull()
    expect(findClosestWallSnap(view, { x: 7800, y: 3300 })).toBeNull()
  })
})

function recordingContext() {
  const fills: { color: unknown; alpha: number; composite: string; rule?: CanvasFillRule }[] = []
  const labels: string[] = []
  const strokes: { color: string; width: number; alpha: number; clipDepth: number; path: number[][]; dash: number[] }[] = []
  let points: number[][] = []
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
  const state = { fillStyle: '', strokeStyle: '', globalAlpha: 1, globalCompositeOperation: 'source-over',
    shadowColor: 'transparent', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
    lineWidth: 1, clipDepth: 0, dash: [] as number[], matrix: identity }
  function transform(a: number, b: number, c: number, d: number, e: number, f: number) {
    const m = state.matrix
    state.matrix = { a: m.a * a + m.c * b, b: m.b * a + m.d * b, c: m.a * c + m.c * d, d: m.b * c + m.d * d,
      e: m.a * e + m.c * f + m.e, f: m.b * e + m.d * f + m.f }
  }
  const stack: typeof state[] = []
  const record = (rule?: CanvasFillRule) => fills.push({ color: state.fillStyle, alpha: state.globalAlpha,
    composite: state.globalCompositeOperation, rule })
  const noop = () => undefined
  const context = Object.assign(state, {
    save: () => stack.push({ fillStyle: state.fillStyle, strokeStyle: state.strokeStyle,
      globalAlpha: state.globalAlpha, globalCompositeOperation: state.globalCompositeOperation,
      shadowColor: state.shadowColor, shadowBlur: state.shadowBlur, shadowOffsetX: state.shadowOffsetX, shadowOffsetY: state.shadowOffsetY,
      lineWidth: state.lineWidth, clipDepth: state.clipDepth, dash: state.dash, matrix: state.matrix }),
    restore: () => Object.assign(state, stack.pop()),
    fill: record, fillRect: () => record(), fillText: (text: string) => labels.push(text),
    measureText: (text: string) => ({ width: text.length * 6 }),
    createRadialGradient: () => ({ addColorStop: noop }), createLinearGradient: () => ({ addColorStop: noop }),
    setLineDash: (dash: number[]) => { state.dash = dash }, clearRect: noop,
    setTransform(a: number | typeof identity, b: number, c: number, d: number, e: number, f: number) {
      state.matrix = typeof a === 'number' ? { a, b, c, d, e, f } : { ...a }
    },
    getTransform: () => ({ ...state.matrix }), translate: (x: number, y: number) => transform(1, 0, 0, 1, x, y),
    scale: (x: number, y: number) => transform(x, 0, 0, y, 0, 0),
    rotate: (r: number) => transform(Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0),
    rect: noop, roundRect: noop, strokeRect: noop, beginPath: () => { points = [] }, closePath: noop,
    moveTo: (x: number, y: number) => points.push([x, y]), lineTo: (x: number, y: number) => points.push([x, y]),
    quadraticCurveTo: (...coords: number[]) => points.push(coords), arc: noop, ellipse: noop, clip: () => state.clipDepth++,
    stroke: () => strokes.push({ color: state.strokeStyle, width: state.lineWidth, alpha: state.globalAlpha,
      clipDepth: state.clipDepth, path: points.slice(), dash: state.dash }),
  })
  return { ctx: context as unknown as CanvasRenderingContext2D, strokes, fills, labels }
}

describe('Canvas2D surface themes', () => {
  const frame = { centerMm: { x: 3500, y: 2250 }, zoomPxPerM: 70, widthPx: 800, heightPx: 600 }

  it.each([
    { surfaceTheme: 'light', table: '#e7e1d3', board: '#efe9d8', border: '#b6a386' },
    { surfaceTheme: 'dark', table: '#192221', board: '#4a4d40', border: '#9b805a' },
    { surfaceTheme: undefined, table: '#232825', board: '#5b5943', border: '#9b805a' },
  ] as const)('paints the $surfaceTheme desk and board', ({ surfaceTheme, table, board, border }) => {
    const { ctx, fills } = recordingContext()
    const addColorStop = vi.fn()
    const gradient = { addColorStop } as unknown as CanvasGradient
    vi.spyOn(ctx, 'createLinearGradient').mockReturnValue(gradient)
    const boardFrame = vi.fn()
    vi.spyOn(ctx, 'strokeRect').mockImplementation((...rect) => boardFrame(ctx.strokeStyle, ...rect))
    const shadow = vi.fn()
    const fillRect = ctx.fillRect.bind(ctx)
    vi.spyOn(ctx, 'fillRect').mockImplementation((...rect) => {
      if (ctx.fillStyle === board) shadow(ctx.shadowColor, ctx.shadowBlur)
      fillRect(...rect)
    })

    renderWorldView2D(ctx, filterWorldForAudience(world(), 'gm'), frame, { surfaceTheme })

    if (surfaceTheme === undefined) {
      expect(fills[0].color).toBe(gradient)
      expect(addColorStop.mock.calls).toEqual([[0, '#38382f'], [0.55, table], [1, '#1b2020']])
    } else expect(fills[0].color).toBe(table)
    expect(fills[1].color).toBe(board)
    expect(boardFrame).toHaveBeenCalledWith(border, -1000, -1000, 9000, 6500)
    expect(shadow).toHaveBeenCalledWith(surfaceTheme === 'light' ? 'rgba(42, 36, 22, 0.14)' : 'transparent', surfaceTheme === 'light' ? 16 : 0)
  })

  it.each(['light', 'dark'] as const)('leaves the %s desk and board out of transparent rendering', surfaceTheme => {
    const { ctx, fills } = recordingContext()
    const doc = { ...world(), rooms: [], walls: [], props: [] }
    renderWorldView2D(ctx, filterWorldForAudience(doc, 'gm'), frame, { surfaceTheme, transparentBackground: true, showGrid: false })
    expect(fills).toEqual([])
  })

  it.each([
    { surfaceTheme: 'light', grid: '#645746', selection: '#9a411d', hover: '#24635c', halo: 'rgba(255, 250, 237, 0.9)' },
    { surfaceTheme: 'dark', grid: '#171c1b', selection: '#ffd17a', hover: '#f6e9cf', halo: 'rgba(25, 34, 33, 0.85)' },
  ] as const)('keeps the grid and highlights legible on the $surfaceTheme surface', ({ surfaceTheme, grid, selection, hover, halo }) => {
    const { ctx, strokes } = recordingContext()
    renderWorldView2D(ctx, filterWorldForAudience(world(), 'gm'), frame, {
      surfaceTheme, grid: { kind: 'square', sizeMm: 1000, originMm: { x: 0, y: 0 }, unit: 'm' }, selectedId: 'hall', hoveredId: 'table',
      previewOverlay: { guide: { kind: 'grid', pointMm: { x: 1000, y: 1000 }, fromMm: { x: 2000, y: 2000 } } },
    })
    expect(strokes).toContainEqual(expect.objectContaining({ color: grid, alpha: 0.32 }))
    for (const color of [selection, hover]) {
      const index = strokes.findIndex(stroke => stroke.color === color)
      expect(index).toBeGreaterThan(0)
      expect(strokes[index - 1]).toMatchObject({ color: halo, path: strokes[index].path })
    }
    expect(strokes).toContainEqual(expect.objectContaining({ color: surfaceTheme === 'light' ? hover : '#adf1e4', dash: [5, 4] }))
  })

  it.each(['handDrawn', 'tea', 'lineArt'] as const)('keeps the %s palette independent of the surface theme', artStyle2D => {
    const view = filterWorldForAudience(world(), 'gm')
    view.environment.artStyle2D = artStyle2D
    const paints = ([undefined, 'light', 'dark'] as const).map(surfaceTheme => {
      const { ctx, fills, strokes } = recordingContext()
      renderWorldView2D(ctx, view, frame, { surfaceTheme })
      return { surface: fills.slice(0, 2), strokes }
    })
    expect(paints[1]).toEqual(paints[0])
    expect(paints[2]).toEqual(paints[0])
  })
})

describe('Canvas2D town roofs and symbols', () => {
  const packs = ['fantasy-medieval', 'fairytale-riverside', 'modern-urban', 'cyberpunk-industrial', 'cthulhu-investigation', 'ocean-archipelago']
  const categories = ['street-lamp', 'stone-well', 'handcart', 'notice-board', 'wooden-fence', 'hay-bale', 'fallen-log'] as const
  const frame = { centerMm: { x: 2000, y: 2000 }, zoomPxPerM: 80, widthPx: 640, heightPx: 480 }
  const roofTones = [
    ['clay', '#9d533c'], ['ochre', '#a87444'], ['slate', '#596471'],
    ['sage', '#6d7550'], ['teal', '#516863'], ['plum', '#74504c'],
  ] as const

  function townWorld(packId = packs[0]) {
    const doc = world()
    doc.packId = packId
    doc.rooms = []
    doc.walls = []
    doc.props = []
    return doc
  }

  function addRoof(doc: WorldDocumentV2, roofTone: NonNullable<WorldDocumentV2['rooms'][number]['frontage']>['roofTone'] = 'clay') {
    doc.rooms = [{ ...world().rooms[0], purpose: 'district-exterior', frontage: {
      storeys: 1, roofTone, wallStyle: 'tavern-masonry',
      roof: { style: 'gable', material: 'terracotta', overhangMm: 200, pitchDeg: 35, ridgeAxis: 'auto' },
    } }]
  }

  it('shows a terrace lawn for the effective building theme, respecting orientation and line art', () => {
    const doc = townWorld('fairytale-riverside')
    addRoof(doc, 'slate')
    const room = doc.rooms[0]
    const frontage = room.frontage!
    room.buildingId = 'house'
    frontage.roof.style = 'flat'
    frontage.terrace = 'garden'
    doc.buildings = [{ id: 'house', name: 'House', floorId, packId: 'modern-urban', roomIds: [room.id],
      wallStyle: frontage.wallStyle, roof: frontage.roof, visibility: 'public' }]
    doc.walls = [{ ...world().walls[0], roomIds: [room.id], openings: [opening('front', 2000)] }]
    const paint = () => {
      const { ctx, strokes, fills } = recordingContext()
      renderWorldView2D(ctx, filterWorldForAudience(doc, 'player'), frame,
        { transparentBackground: true, showGrid: false, showBuildingRoofs: true })
      return { colors: fills.map(fill => fill.color), strokes }
    }
    for (const polygon of [room.polygonMm, room.polygonMm.toReversed()]) {
      room.polygonMm = polygon
      const { colors, strokes } = paint()
      expect(colors).toEqual(expect.arrayContaining(['#626e7a', '#5f783e']))
      expect(strokes.some(stroke => stroke.clipDepth && stroke.path.length === 4 &&
        stroke.path.every(([x, y]) => [570, 2890].includes(x) && [470, 3530].includes(y)))).toBe(true)
    }
    doc.environment.artStyle2D = 'lineArt'
    expect(paint().colors).not.toContain('#5f783e')
    doc.environment.artStyle2D = 'original'
    frontage.terrace = 'open'
    expect(paint().colors).not.toContain('#5f783e')
    frontage.terrace = 'garden'
    room.polygonMm[0].x += 500
    expect(paint().colors).not.toContain('#5f783e')
  })

  it('matches the light deck and red rails of a modern bridge in a mixed plan', () => {
    const doc = townWorld()
    doc.paths = [{ id: 'bridge', floorId, kind: 'bridge', packId: 'modern-urban', material: 'stone-floor', railing: true,
      centerlineMm: [{ x: 2000, y: 0 }, { x: 2000, y: 4000 }], widthMm: 1700, elevationMm: 240, visibility: 'public' }]
    const { ctx, strokes } = recordingContext()
    renderWorldView2D(ctx, filterWorldForAudience(doc, 'player'), frame, { transparentBackground: true, showGrid: false })
    expect(strokes.map(stroke => stroke.color)).toContain('#dad9d4')
    expect(strokes.filter(stroke => stroke.color === '#a94f44')).toHaveLength(2)
  })

  it('draws the modern compact car with its front lamps along local +X and preserves its shape in line art', () => {
    const doc = townWorld('modern-urban')
    doc.props = [prop('car', frame.centerMm, { category: 'fallen-log', rotationDeg: 90,
      sizeMm: { width: 3700, depth: 1600, height: 1360 } })]
    const paint = () => {
      const { ctx, fills } = recordingContext()
      const lights: { localX: number; screenY: number }[] = []
      vi.spyOn(ctx, 'roundRect').mockImplementation((x, y, width, height) => {
        if (width > 6 || height !== 13) return
        const { b, d, f } = ctx.getTransform()
        const localX = x + width / 2
        lights.push({ localX, screenY: b * localX + d * (y + height / 2) + f })
      })
      const logEnds = vi.spyOn(ctx, 'ellipse')
      renderWorldView2D(ctx, filterWorldForAudience(doc, 'player'), frame, { transparentBackground: true, showGrid: false })
      return { colors: fills.map(fill => fill.color), lights, logEnds }
    }

    const model = paint()
    expect(model.colors).toEqual(expect.arrayContaining(['#bd5140', '#344c59', '#282e32', '#f0eee4', '#9b3037']))
    expect(model.lights.filter(({ localX, screenY }) => localX > 0 && screenY > frame.heightPx / 2)).toHaveLength(2)
    expect(model.lights.filter(({ localX, screenY }) => localX < 0 && screenY < frame.heightPx / 2)).toHaveLength(2)

    doc.packId = 'fantasy-medieval'
    doc.props[0].packId = 'modern-urban'
    doc.props[0].tint = '#3779a5'
    expect(paint().colors).toContain('#3779a5')
    doc.environment.artStyle2D = 'lineArt'
    const lineArt = paint()
    expect(lineArt.colors).not.toContain('#3779a5')
    expect(lineArt.lights).toEqual(model.lights)

    doc.packId = 'modern-urban'
    doc.props[0].packId = 'fantasy-medieval'
    const log = paint()
    expect(log.logEnds).toHaveBeenCalledTimes(2)
    expect(log.lights).toHaveLength(0)
  })

  it.each(categories)('draws %s in every theme and art style without covering the full footprint', category => {
    for (const packId of packs) for (const style of ['original', 'handDrawn', 'lineArt'] as const) {
      const doc = townWorld(packId)
      doc.environment.artStyle2D = style
      doc.props = [prop(category, frame.centerMm, { category, rotationDeg: 0, glow: null })]
      const { ctx, fills, strokes } = recordingContext()
      const rectangles = vi.spyOn(ctx, 'roundRect')
      expect(() => renderWorldView2D(ctx, filterWorldForAudience(doc, 'player'), frame,
        { transparentBackground: true, showGrid: true })).not.toThrow()
      expect(fills.length).toBeGreaterThan(0)
      expect(strokes.length).toBeGreaterThan(1)
      expect(rectangles.mock.calls.every(([x, y, width, height]) =>
        Number(x) >= -50 && Number(y) >= -50 && Number(width) < 100 && Number(height) < 100)).toBe(true)
    }
  })

  it.each(roofTones)('matches the fantasy %s roof color and preserves monochrome line art', (tone, color) => {
    const doc = townWorld()
    addRoof(doc, tone)
    for (const style of ['original', 'handDrawn', 'lineArt'] as const) {
      doc.environment.artStyle2D = style
      const { ctx, fills } = recordingContext()
      renderWorldView2D(ctx, filterWorldForAudience(doc, 'player'), frame, { transparentBackground: true, showGrid: false })
      if (style === 'lineArt') expect(fills.some(fill => fill.color === color)).toBe(false)
      else expect(fills[0]).toMatchObject({ color, alpha: 1 })
    }
  })

  it('distinguishes all theme roofs and honors room overrides before the document theme', () => {
    const colors = packs.map(packId => {
      const doc = townWorld(packId)
      addRoof(doc)
      const paint = () => {
        const { ctx, fills } = recordingContext()
        renderWorldView2D(ctx, filterWorldForAudience(doc, 'player'), frame, { transparentBackground: true, showGrid: false })
        return fills[0].color
      }
      const inherited = paint()
      doc.rooms[0].packId = 'fantasy-medieval'
      expect(paint()).toBe('#9d533c')
      doc.rooms[0].packId = 'unregistered-theme'
      expect(paint()).toBe('#9d533c')
      return inherited
    })
    expect(new Set(colors).size).toBe(packs.length)
  })

  it.each(categories)('distinguishes theme colors and geometry for %s and honors prop overrides', category => {
    const signatures = packs.map(packId => {
      const doc = townWorld(packId)
      doc.props = [prop(category, frame.centerMm, { category, rotationDeg: 0, glow: null })]
      const paint = () => {
        const { ctx, fills, strokes } = recordingContext()
        const ellipses = vi.spyOn(ctx, 'ellipse'), rectangles = vi.spyOn(ctx, 'roundRect')
        renderWorldView2D(ctx, filterWorldForAudience(doc, 'player'), frame, { transparentBackground: true, showGrid: false })
        return JSON.stringify([fills, strokes, ellipses.mock.calls, rectangles.mock.calls])
      }
      const inherited = paint()
      doc.props[0].packId = 'fantasy-medieval'
      const fantasy = paint()
      doc.packId = 'modern-urban'
      expect(paint()).toBe(fantasy)
      return inherited
    })
    expect(new Set(signatures).size).toBe(packs.length)
  })

  it.each(categories)('keeps cached %s symbols separate by effective theme', category => {
    const { ctx } = recordingContext()
    const ownerDocument = { createElement: () => {
      const { ctx: brush } = recordingContext()
      const canvas = { width: 0, height: 0, getContext: () => brush }
      Object.assign(brush, { canvas, drawImage: vi.fn() })
      return canvas
    } }
    const drawImage = vi.fn()
    Object.assign(ctx, { canvas: { width: 640, height: 480, ownerDocument }, drawImage })
    const motion = new EnvironmentMotion2D({} as Window)
    const doc = townWorld()
    doc.props = [prop(category, frame.centerMm, { category, glow: null,
      sizeMm: { width: 120, depth: 120, height: 500 } })]
    const paint = () => {
      drawImage.mockClear()
      renderWorldView2D(ctx, filterWorldForAudience(doc, 'player'), frame,
        { transparentBackground: true, showGrid: false }, undefined, motion, true)
      expect(drawImage).toHaveBeenCalledOnce()
      return drawImage.mock.calls[0][0]
    }
    const fantasy = paint()
    doc.packId = 'modern-urban'
    expect(paint()).not.toBe(fantasy)
    doc.props[0].packId = 'fantasy-medieval'
    expect(paint()).toBe(fantasy)
    doc.packId = 'cyberpunk-industrial'
    expect(paint()).toBe(fantasy)
    delete doc.props[0].packId
    expect(paint()).not.toBe(fantasy)
  })

  it('gives street lamps a default warm glow and preserves explicit glow overrides', () => {
    const doc = townWorld()
    doc.environment.timeOfDay = 'night'
    doc.props = [prop('lamp', frame.centerMm, { category: 'street-lamp' })]
    for (const glow of [undefined, null, { color: '#50eeff', radiusMm: 1400, intensity: 0.4 }]) {
      doc.props[0].glow = glow
      const { ctx } = recordingContext()
      const addColorStop = vi.fn()
      const gradient = vi.spyOn(ctx, 'createRadialGradient').mockImplementation(() => ({ addColorStop }) as CanvasGradient)
      renderWorldView2D(ctx, filterWorldForAudience(doc, 'player'), frame, { transparentBackground: true, showGrid: false })
      if (glow === null) expect(gradient).not.toHaveBeenCalledWith(2000, 2000, 0, 2000, 2000, 3600)
      else {
        expect(gradient).toHaveBeenCalledWith(2000, 2000, 0, 2000, 2000, glow?.radiusMm ?? 3600)
        expect(addColorStop).toHaveBeenCalledWith(0, glow?.color ?? '#ffba73')
      }
    }
  })

  it.each(packs)('keeps player masks opaque above town roofs, symbols and lamp light in %s', packId => {
    const doc = townWorld(packId)
    addRoof(doc)
    doc.environment.timeOfDay = 'night'
    doc.props = categories.map((category, index) => prop(category, { x: 900 + index * 230, y: 2200 }, { category }))
    doc.props.push(prop('secret-board', { x: 3100, y: 2300 }, { category: 'notice-board', visibility: 'gm' }))
    doc.privacyMasks = [{ id: 'cover', floorId, polygonMm: rectangle(2500, 1800, 3700, 3200), preservePublicRooms: false }]
    const view = filterWorldForAudience(doc, 'player')
    expect(view.props.some(item => item.id === 'secret-board')).toBe(false)
    for (const tacticalContrast of [false, true]) {
      const { ctx, fills } = recordingContext()
      renderWorldView2D(ctx, view, frame, { transparentBackground: true, tacticalContrast })
      expect(fills.at(-1)).toEqual({ color: '#14161a', alpha: 1, composite: 'source-over', rule: 'evenodd' })
    }
  })
})

it('places repeated canopy sprites relative to the original scaled and rotated map', () => {
  const tile = {} as HTMLCanvasElement
  const setTransform = vi.fn(), drawImage = vi.fn()
  const paint = spriteBatch({ getTransform: () => ({ a: 2, b: 3, c: -4, d: 5, e: 6, f: -7 }),
    setTransform, drawImage } as unknown as CanvasRenderingContext2D)
  paint(tile, 2, 5, 3, 4, Math.PI / 2)
  paint(tile, 0, 1, 4, 3, 0)
  const first = setTransform.mock.calls[0]
  ;[-12, 15, -8, -12, -10, 24].forEach((v, i) => expect(first[i]).toBeCloseTo(v))
  expect(setTransform.mock.calls[1]).toEqual([8, 12, -12, 15, 2, -2])
  expect(drawImage).toHaveBeenCalledTimes(2)
  expect(drawImage).toHaveBeenCalledWith(tile, -0.56, -0.56, 1.12, 1.12)
})

it('projects small canopy shadows at pixel centres, combining overlaps and clipping the edge', () => {
  const image = { data: new Uint8ClampedArray(9 * 7 * 4) }
  const putImageData = vi.fn()
  const matrix = { a: 2, b: 0, c: 0, d: 1, e: 1.5, f: -0.5 }
  const ctx = { canvas: { width: 9, height: 7 }, createImageData: () => image, putImageData,
    getTransform: () => matrix } as unknown as CanvasRenderingContext2D
  const layer = canopyShadeLayer(ctx, 0.5)!
  const tree = { x: 1, y: 3, angle: Math.PI / 2, width: 10, depth: 2 }
  const alpha = (x: number, y: number) => image.data[(y * 9 + x) * 4 + 3]
  layer.stamp(tree)
  expect(alpha(3, 2)).toBe(Math.round(255 * 0.38 * 0.5))
  expect(alpha(3, 6)).toBeGreaterThan(0)
  expect(alpha(6, 2)).toBe(0)
  layer.stamp(tree)
  expect(Math.abs(alpha(3, 2) - 255 * (1 - (1 - 0.38 * 0.5) ** 2))).toBeLessThan(1)
  layer.stamp({ ...tree, x: -1 })
  expect(alpha(0, 2)).toBeGreaterThan(0)
  expect(alpha(8, 1)).toBe(0)
  layer.finish()
  expect(putImageData).toHaveBeenCalledWith(image, 0, 0)
  matrix.b = 1
  expect(canopyShadeLayer(ctx, 0.5)).toBeUndefined()
})

it('reuses static stamps and lamps independently, invalidating on edits, zoom, resize and scope changes', () => {
  const { ctx } = recordingContext()
  const { ctx: buffer } = recordingContext()
  const ownerDocument = { createElement: () => ({ width: 0, height: 0, getContext: () => buffer }) }
  Object.assign(ctx, { canvas: { width: 400, height: 320, ownerDocument }, drawImage: vi.fn(), resetTransform: vi.fn() })
  const motion = new EnvironmentMotion2D({} as Window)
  const paint = vi.fn(), light = vi.fn()
  const frame = (x: number, door = 'open') => {
    motion.cancel()
    motion.cache.props.draw(ctx, [[{ positionMm: { x, y: 1200 } }]], paint)
    motion.cache.lights.draw(ctx, [[{ openings: [{ state: door }] }]], light)
  }
  frame(500)
  frame(500)
  expect(paint).toHaveBeenCalledOnce()
  expect(light).toHaveBeenCalledOnce()
  frame(600)
  expect(paint).toHaveBeenCalledTimes(2)
  expect(light).toHaveBeenCalledOnce()
  frame(600, 'closed')
  expect(paint).toHaveBeenCalledTimes(2)
  expect(light).toHaveBeenCalledTimes(2)
  ctx.scale(1.2, 1.2)
  frame(600, 'closed')
  ctx.canvas.width = 540
  frame(600, 'closed')
  motion.cancel(true)
  frame(600, 'closed')
  expect(paint).toHaveBeenCalledTimes(5)
  expect(light).toHaveBeenCalledTimes(5)
})

it.each(['building', 'waterside'])('reuses %s walls until a door, lighting or audience changes and never replays a GM marker for players', scene => {
  const { ctx } = recordingContext()
  const labels: string[] = []
  const clear = vi.fn(() => { labels.length = 0 })
  const ownerDocument = { createElement: () => {
    const { ctx: target } = recordingContext()
    const canvas = { width: 0, height: 0, getContext: () => target }
    Object.assign(target, { canvas, clearRect: clear, fillText: (label: string) => labels.push(label) })
    return canvas
  } }
  Object.assign(ctx, { canvas: { width: 600, height: 400, ownerDocument }, drawImage: vi.fn(), resetTransform: vi.fn() })
  const motion = new EnvironmentMotion2D({} as Window)
  const frame = { widthPx: 600, heightPx: 400, zoomPxPerM: 55, centerMm: { x: 3400, y: 2200 } }
  const doc = world()
  doc.props = []
  doc.environment.artStyle2D = 'lineArt'
  if (scene === 'waterside') {
    doc.terrainAreas.push({ id: 'pond', kind: 'water', material: 'water-stream', visibility: 'public',
      floorId, elevationMm: 0, priority: 1, polygonMm: rectangle(5000, 4200, 6000, 5200) })
  } else doc.walls.push(...Array.from({ length: 64 }, (_, i) => ({ ...doc.walls[0], id: 'wall-' + i, openings: [] })))
  const draw = (audience: 'gm' | 'player') => renderWorldView2D(ctx, filterWorldForAudience(doc, audience), frame, {}, undefined, motion)
  draw('gm')
  expect(labels).toContain('S')
  draw('gm')
  expect(clear).toHaveBeenCalledOnce()
  doc.walls[0] = { ...doc.walls[0], openings: [{ ...doc.walls[0].openings[0], state: 'open' }, doc.walls[0].openings[1]] }
  draw('gm')
  doc.environment.timeOfDay = 'night'
  draw('gm')
  expect(clear).toHaveBeenCalledTimes(3)
  draw('player')
  expect(clear).toHaveBeenCalledTimes(4)
  expect(labels).not.toContain('S')
})

it('paints hover and selection immediately without repainting a static prop layer', () => {
  const { ctx } = recordingContext()
  const clear = vi.fn(), frame = vi.spyOn(ctx, 'roundRect')
  const ownerDocument = { createElement: () => {
    const { ctx: target } = recordingContext()
    const canvas = { width: 0, height: 0, getContext: () => target }
    Object.assign(target, { canvas, clearRect: clear })
    return canvas
  } }
  Object.assign(ctx, { canvas: { width: 600, height: 400, ownerDocument }, drawImage: vi.fn(), resetTransform: vi.fn() })
  const motion = new EnvironmentMotion2D({} as Window)
  const viewport = { widthPx: 600, heightPx: 400, zoomPxPerM: 55, centerMm: { x: 3400, y: 2200 } }
  const doc = world()
  doc.rooms = []
  doc.walls = []
  doc.environment.artStyle2D = 'lineArt'
  doc.props = Array.from({ length: 260 }, (_, i) => prop('seat-' + i, { x: i * 20, y: 800 }))
  const view = filterWorldForAudience(doc, 'gm')
  renderWorldView2D(ctx, view, viewport, {}, undefined, motion)
  expect(frame).not.toHaveBeenCalled()
  renderWorldView2D(ctx, view, viewport, { hoveredId: 'seat-32' }, undefined, motion)
  renderWorldView2D(ctx, view, viewport, { selectedId: 'seat-15', hoveredId: 'seat-32' }, undefined, motion)
  renderWorldView2D(ctx, view, viewport, {}, undefined, motion)
  expect(frame).toHaveBeenCalledTimes(3)
  expect(clear).toHaveBeenCalledOnce()
})

it('moves the full canopy and shadow bitmaps with the plan but discards them on a scope change', () => {
  const { ctx } = recordingContext()
  const draw = vi.fn()
  const ownerDocument = { createElement: () => {
    const { ctx: target } = recordingContext()
    return Object.assign(target, { canvas: { width: 0, height: 0, getContext: () => target } }).canvas
  } }
  Object.assign(ctx, { canvas: { width: 400, height: 320, ownerDocument }, drawImage: draw, resetTransform: vi.fn() })
  const motion = new EnvironmentMotion2D({} as Window)
  const bounds = { x: -200, y: 400, width: 3000, height: 2000 }
  const symbols = vi.fn(), shade = vi.fn()
  const frame = (x: number, sun = 1) => {
    ctx.setTransform(0.1, 0, 0, 0.1, x, 10)
    motion.cache.props.draw(ctx, ['map'], symbols, bounds)
    motion.cache.shadows.draw(ctx, ['map', sun], shade, bounds)
  }
  frame(60)
  frame(90)
  expect(symbols).toHaveBeenCalledOnce()
  expect(shade).toHaveBeenCalledOnce()
  expect(draw.mock.calls.map(([, x, y]) => [x, y])).toEqual([[39, 49], [39, 49], [69, 49], [69, 49]])
  frame(90, 2)
  expect(symbols).toHaveBeenCalledOnce()
  expect(shade).toHaveBeenCalledTimes(2)
  motion.cancel(true)
  frame(90, 2)
  expect(symbols).toHaveBeenCalledTimes(2)
  expect(shade).toHaveBeenCalledTimes(3)
})

it.each([60, 120, 144])('keeps the plan animation at 60 fps on a %i Hz screen and pauses cleanly', hz => {
  const { ctx } = recordingContext()
  const ownerDocument = { createElement: () => {
    const canvas = { width: 0, height: 0, getContext: () => ({ canvas, drawImage: vi.fn() }) }
    return canvas
  } }
  Object.assign(ctx, { canvas: { width: 400, height: 320, ownerDocument }, drawImage: vi.fn(), resetTransform: vi.fn() })
  let frame: FrameRequestCallback | undefined
  const host = { document: { hidden: false },
    requestAnimationFrame: (callback: FrameRequestCallback) => { frame = callback; return 1 },
    cancelAnimationFrame: () => { frame = undefined },
  }
  const motion = new EnvironmentMotion2D(host as unknown as Window)
  const draw = vi.fn()
  motion.daylight(ctx, { x: 0, y: 0, width: 4000, height: 3200 }, false, { moving: true, draw })
  motion.finish(ctx)
  for (let i = 1; i <= hz; i++) frame!(i * 1000 / hz)
  expect(draw).toHaveBeenCalledTimes(61)
  frame!(5000)
  expect(draw).toHaveBeenCalledTimes(62)
  expect(draw.mock.lastCall![0]).toBeCloseTo(1.1)
  motion.cancel()
  expect(frame).toBeUndefined()
})

it('publishes staged motion directly to the visible canvas with the completed foreground on top', () => {
  const { ctx: sheet } = recordingContext(), { ctx: live } = recordingContext()
  const background = { width: 0, height: 0, getContext: () => ({ canvas: background, drawImage: vi.fn() }) }
  const ownerDocument = { createElement: () => background }
  Object.assign(sheet, { canvas: { width: 400, height: 320, ownerDocument } })
  const drawImage = vi.fn()
  Object.assign(live, { drawImage, resetTransform: vi.fn() })
  const frames: FrameRequestCallback[] = []
  const motion = new EnvironmentMotion2D({ document: { hidden: false },
    requestAnimationFrame: (cb: FrameRequestCallback) => frames.push(cb), cancelAnimationFrame: vi.fn(),
  } as unknown as Window)
  const draw = vi.fn()
  motion.daylight(sheet, { x: 0, y: 0, width: 400, height: 320 }, false, { moving: true, draw })
  expect(drawImage).not.toHaveBeenCalled()
  motion.finish(live, sheet.canvas)
  frames.shift()!(20)
  expect(draw.mock.calls.map(([, target]) => target)).toEqual([live, live])
  expect(drawImage.mock.calls.map(([image]) => image)).toEqual([background, sheet.canvas, background, sheet.canvas])
  motion.cancel()
})

it('coalesces deferred tiles and discards old background callbacks when the view changes', () => {
  const tasks: (() => void)[] = []
  const invalidate = vi.fn()
  const motion = new EnvironmentMotion2D({
    performance: { now: () => 0 }, scheduler: { postTask: (cb: () => void) => tasks.push(cb) },
  } as unknown as Window, invalidate)
  const visits: number[] = []
  function* tiles(id: number) { visits.push(id); yield }
  motion.deferGround!(tiles(0))
  motion.cancel()
  motion.deferGround!(tiles(1))
  motion.deferGround!(tiles(2))
  expect(tasks).toHaveLength(2)
  tasks.shift()!()
  expect(visits).toEqual([])
  expect(motion.refining).toBe(true)
  tasks.shift()!()
  expect(visits).toEqual([1, 2])
  expect(motion.refining).toBe(false)
  expect(invalidate).toHaveBeenCalledOnce()
})

it('reuses natural tiles on remount and resamples both sides of edited seams within one filtered plan', () => {
  const layers = new PlanLayerCache2D()
  const doc = createBlankWorld({ widthMm: 6144, heightMm: 6144 })
  doc.floors[0].nature = createNaturalSurface()
  const gm = filterWorldForAudience(doc, 'gm')
  const first = gm.boundsMm
  const created = vi.fn(() => {
    const tile = { pixels: new Uint8ClampedArray(0), getContext: () => ({
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: (image: { data: Uint8ClampedArray<ArrayBuffer> }) => { tile.pixels = image.data },
    }) }
    return tile
  })
  function draw(view: typeof gm, cache = layers, visible = first) {
    const tiles: ReturnType<typeof created>[] = []
    const ctx = { canvas: { ownerDocument: { createElement: created } }, drawImage: (tile: ReturnType<typeof created>) => tiles.push(tile),
      save() {}, restore() {} } as unknown as CanvasRenderingContext2D
    for (const _step of drawNaturalGround2D(ctx, view, visible, 30, false, false, undefined, cache.surface)) { /* finish drawing */ }
    return tiles
  }
  const original = draw(gm)
  expect(original).toHaveLength(4)
  expect(draw(gm)[3]).toBe(original[3])
  expect(created).toHaveBeenCalledTimes(4)
  // The last tile inherits both its left and upper borders. Compare it
  // against an isolated render which must sample all four edges directly.
  const corner = { x: 3072, y: 3072, width: 3072, height: 3072 }
  const independent = draw(gm, new PlanLayerCache2D(), corner)[0].pixels
  expect(original[3].pixels.every((v, i) => v === independent[i])).toBe(true)
  doc.floors[0].nature.strokes.push({ kind: 'biome', biome: 'snow', radiusMm: 950, strength: 1, pointsMm: [{ x: 3072, y: 3072 }] })
  const changed = filterWorldForAudience(doc, 'gm')
  const repaint = draw(changed)
  const edited = draw(changed, new PlanLayerCache2D(), corner)[0].pixels
  expect(repaint[3].pixels.every((v, i) => v === edited[i])).toBe(true)
  expect(repaint[3].pixels.some((v, i) => v !== original[3].pixels[i])).toBe(true)
  const player = filterWorldForAudience(doc, 'player')
  const fresh = draw(player)[0]
  expect(fresh).not.toBe(repaint[0])
  const other = { ...player, sourceId: 'other' }
  const otherTile = draw(other)[0]
  expect(otherTile).not.toBe(fresh)
  layers.clear()
  expect(draw(other)[0]).not.toBe(otherTile)
})

it.each(['water', 'nature', 'contours', 'shading', 'queued', 'early', 'standalone'])('repaints an opening plan only for late data (%s)', mode => {
  let now = 10
  let pause = false
  const frames: FrameRequestCallback[] = []
  const fills: (() => void)[] = []
  const host = Object.assign(new EventTarget(), { performance: { now: () => pause ? now += 5 : now }, devicePixelRatio: 1,
    scheduler: { postTask: (cb: () => void) => fills.push(cb) },
    requestAnimationFrame: (cb: FrameRequestCallback) => frames.push(cb), cancelAnimationFrame: vi.fn() })
  const ownerDocument: EventTarget = Object.assign(new EventTarget(), { defaultView: host, hidden: false, createElement: makeCanvas })
  function makeCanvas() {
    const { ctx } = recordingContext()
    const attributes = new Map<string, string>()
    const canvas = Object.assign(new EventTarget(), {
      width: 960, height: 820, ownerDocument, style: { touchAction: '' }, getContext: () => ctx,
      getBoundingClientRect: () => ({ width: 960, height: 820 }),
      hasAttribute: (key: string) => attributes.has(key),
      setAttribute: (key: string, value: string) => attributes.set(key, value),
      toggleAttribute: (key: string, value: boolean) => value ? attributes.set(key, '') : attributes.delete(key),
      removeAttribute: (key: string) => attributes.delete(key), attributes,
    })
    Object.assign(ctx, { canvas, drawImage: vi.fn(), resetTransform: vi.fn(), putImageData: vi.fn(),
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }) })
    return canvas
  }
  const canvas = makeCanvas()
  const doc = createBlankWorld({ widthMm: 32000, heightMm: 24000 })
  const standalone = mode === 'standalone'
  if (mode === 'nature' || standalone) doc.floors[0].nature = createNaturalSurface()
  doc.environment.artStyle2D = 'lineArt'
  if (!standalone) doc.environment.globalWaterLevelMm = 0
  const slopes = mode === 'contours' || mode === 'shading'
  doc.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols: 64, rows: 64,
    rleMm: slopes ? [2048, 1500, 2048, 0] : [4096, 0] }
  const scene = filterSceneForAudience(doc, 'gm')
  if (standalone) {
    Object.assign(host, { navigator: { hardwareConcurrency: 8 } })
    freezeSnapshot(scene)
  }
  const posted = vi.fn()
  let worker!: { onmessage: (event: unknown) => void }
  vi.stubGlobal('Worker', class {
    onmessage!: (event: unknown) => void
    postMessage(data: unknown) { worker = this; posted(data) }
    terminate() {}
  })
  let resize!: () => void
  const cssSized = mode === 'queued'
  if (cssSized) vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe() {}
    disconnect() {}
  })
  const editor = new SceneweaveCanvas2DEditor(canvas as unknown as HTMLCanvasElement, {
    cssSized, renderOptions: mode === 'shading' ? { terrainAnalysis: 'off' } : undefined,
  })
  try {
    editor.setView(scene.floors[0], undefined, standalone ? undefined : scene)
    now = 25
    if (mode === 'early') {
      pause = true
      frames.shift()!(now)
      pause = false
      expect(canvas.hasAttribute('data-first-plan-ms')).toBe(false)
      expect(fills).toHaveLength(1)
      worker.onmessage({ data: { walls: [], ocean: [] } })
      fills.shift()!()
      expect(canvas.attributes.get('data-first-plan-ms')).toBeDefined()
      expect(canvas.attributes.get('data-first-plan-ms')).toBe(canvas.attributes.get('data-complete-plan-ms'))
      expect(canvas.getContext().drawImage).toHaveBeenCalledOnce()
      expect(frames).toHaveLength(0)
      expect(fills).toHaveLength(0)
      return
    }
    if (cssSized) {
      expect(fills).toHaveLength(0)
      resize()
      resize()
      expect(frames).toHaveLength(0)
      expect(fills).toHaveLength(1)
      fills.shift()!()
    } else frames.shift()!(now)
    expect(canvas.attributes.get('data-first-plan-ms')).toBe('15.00')
    expect(canvas.hasAttribute('data-refining')).toBe(true)
    expect(canvas.hasAttribute('data-complete-plan-ms')).toBe(false)
    expect(frames).toHaveLength(0)
    if (standalone) {
      expect(posted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ step: expect.any(Number),
        view: expect.objectContaining({ audience: 'gm', assets: {}, notes: [] }) }))
    }
    worker.onmessage({ data: standalone ? null : { walls: [], ocean: [] } })
    if (mode === 'nature' || standalone || slopes) {
      expect(frames).toHaveLength(0)
      expect(fills).toHaveLength(1)
      expect(canvas.hasAttribute('data-refining')).toBe(true)
      fills.shift()!()
    }
    now = 75
    frames.shift()!(now)
    expect(canvas.attributes.get('data-first-plan-ms')).toBe('15.00')
    expect(canvas.attributes.get('data-complete-plan-ms')).toBe('65.00')
    expect(canvas.hasAttribute('data-refining')).toBe(false)
    expect(canvas.getContext().drawImage).toHaveBeenCalledTimes(2)
    expect(frames).toHaveLength(0)
  } finally {
    editor.dispose()
    vi.unstubAllGlobals()
  }
  expect(canvas.hasAttribute('data-first-plan-ms')).toBe(false)
  expect(canvas.hasAttribute('data-complete-plan-ms')).toBe(false)
})

it('reuses the board during a short camera gesture and redraws newly exposed areas', () => {
  const { ctx } = recordingContext()
  const { ctx: buffer } = recordingContext()
  const draw = vi.fn(), clear = vi.fn()
  const canvas = { width: 0, height: 0, getContext: () => buffer }
  const ownerDocument = { createElement: () => canvas }
  Object.assign(ctx, { canvas: { width: 400, height: 320, ownerDocument }, drawImage: draw })
  Object.assign(buffer, { canvas, clearRect: clear })
  const view = filterWorldForAudience(world(), 'gm')
  view.environment.artStyle2D = 'lineArt'
  const motion = new EnvironmentMotion2D({} as Window)
  const textures = createTextureCache2D()
  const frame = { widthPx: 400, heightPx: 320, zoomPxPerM: 115, centerMm: { x: 2400, y: 1600 } }
  const board = drawCameraMotion2D(ctx, view, frame, {}, textures, motion)
  expect(clear).toHaveBeenCalledTimes(1)
  const pan = { ...frame, centerMm: { x: 2600, y: 1800 } }
  expect(drawCameraMotion2D(ctx, view, pan, {}, textures, motion, board)).toBe(board)
  expect(drawCameraMotion2D(ctx, view, { ...pan, zoomPxPerM: 120 }, {}, textures, motion, board)).toBe(board)
  expect(clear).toHaveBeenCalledTimes(1)
  expect(draw).toHaveBeenCalledTimes(3)
  expect(draw.mock.calls[0][1] - draw.mock.calls[1][1]).toBeCloseTo(23)
  const far = { ...pan, centerMm: { x: 5800, y: 2600 } }
  expect(drawCameraMotion2D(ctx, view, far, {}, textures, motion, board)).not.toBe(board)
  expect(clear).toHaveBeenCalledTimes(2)
})

function testEditor(options: Canvas2DEditorOptions, devicePixelRatio?: number, size = { width: 900, height: 650 }) {
  const { ctx, fills, strokes, labels } = recordingContext()
  const host = devicePixelRatio === undefined ? null : Object.assign(new EventTarget(), { devicePixelRatio })
  const ownerDocument: { defaultView: typeof host; activeElement?: EventTarget } = { defaultView: host }
  const rect = { left: 32, top: 48, ...size }
  const capture = new Set<number>()
  const canvas = Object.assign(new EventTarget(), {
    width: rect.width, height: rect.height, style: { touchAction: '', cursor: '', width: '', height: '' }, ownerDocument,
    getContext: () => ctx, getBoundingClientRect: () => rect,
    focus: vi.fn(() => { ownerDocument.activeElement = canvas }), hasAttribute: () => true,
    setPointerCapture: (id: number) => capture.add(id), releasePointerCapture: (id: number) => capture.delete(id),
    hasPointerCapture: (id: number) => capture.has(id),
  })
  const doc = selectionWorld()
  const editor = new SceneweaveCanvas2DEditor(canvas as unknown as HTMLCanvasElement, {
    ...options, view: filterWorldForAudience(doc, 'gm'), renderOptions: { showGrid: false, transparentBackground: true, ...options.renderOptions },
  })
  function send(type: string, worldMm: PointMm, shiftKey = false, detail = 1, altKey = false, ctrlKey = false) {
    const px = worldMmToScreen(worldMm, editor.getViewport())
    const event = Object.assign(new Event(type, { cancelable: true }), {
      clientX: rect.left + px.x, clientY: rect.top + px.y, button: type === 'contextmenu' ? 2 : 0, pointerId: 1, shiftKey, altKey, ctrlKey, detail,
    })
    canvas.dispatchEvent(event)
    return event
  }
  function tap(worldMm: PointMm, shiftKey = false, altKey = false) {
    send('pointerdown', worldMm, shiftKey, 1, altKey)
    send('pointerup', worldMm, shiftKey, 1, altKey)
  }
  function touch(type: string, pointerId: number, px: PointMm) {
    canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), {
      pointerType: 'touch', pointerId, button: 0, clientX: rect.left + px.x, clientY: rect.top + px.y,
    }))
  }
  function wheel(deltaY: number, px: PointMm) {
    canvas.dispatchEvent(Object.assign(new Event('wheel', { cancelable: true }), {
      deltaMode: 0, deltaY, clientX: rect.left + px.x, clientY: rect.top + px.y,
    }))
  }
  function click(point: PointMm, shiftKey = false, detail = 1) {
    tap(point, shiftKey)
    send('click', point, shiftKey, detail)
  }
  function key(key: string, phase = 'keydown') {
    if (!host) throw new Error('Keyboard gestures require a window')
    host.dispatchEvent(Object.assign(new Event(phase, { cancelable: true }), { key }))
  }
  function drag(from: PointMm, to: PointMm, shiftKey = false) {
    send('pointerdown', from, shiftKey)
    send('pointermove', to, shiftKey)
    send('pointerup', to, shiftKey)
  }
  function resize(width: number, height: number) {
    if (!host) throw new Error('Resize requires a window')
    Object.assign(rect, { width, height })
    host.dispatchEvent(new Event('resize'))
  }
  return { editor, canvas, ctx, doc, host, fills, strokes, labels, send, tap, click, key, drag, touch, wheel, capture, resize, rect }
}

describe('Canvas2D elevation slices', () => {
  const frame: Viewport2D = { centerMm: { x: 3500, y: 2250 }, zoomPxPerM: 70, widthPx: 800, heightPx: 600 }
  const skyId = 'sky'
  function addSky(doc: WorldDocumentV2) {
    doc.floors.push({ ...doc.floors[0], id: skyId, name: 'Sky', index: 1, elevationMm: 22000, terrainDomain: 'patches' })
    doc.terrainAreas.push({ id: 'island', floorId: skyId, kind: 'ground', polygonMm: rectangle(-500, -500, 2400, 2600),
      elevationMm: 22000, priority: 1, material: 'ground-loam', visibility: 'public' })
    return doc
  }

  function sliceFor(doc: WorldDocumentV2, id: string, elevationMm: number | 'auto',
    belowMode: 'depth-fade' | 'none' = 'depth-fade', aboveCue: 'none' | 'outline' = 'none') {
    return resolvePlanViewSlice(filterSceneForAudience(doc, 'gm'), id, { elevationMm, belowMode, aboveCue })
  }

  function canvasDocument() {
    const sheets: ReturnType<typeof recordingContext>[] = []
    const canvases: { width: number; height: number }[] = []
    function createElement() {
      const records = recordingContext()
      sheets.push(records)
      const { ctx } = records
      const canvas = { ownerDocument, width: 800, height: 600, getContext: () => ctx }
      canvases.push(canvas)
      return Object.assign(ctx, { canvas, drawImage: vi.fn(), resetTransform: () => ctx.setTransform(1, 0, 0, 1, 0, 0),
        createPattern: vi.fn((_source?: unknown) => ({ setTransform: vi.fn() })), createImageData: (w: number, h: number) =>
          ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: vi.fn() })
    }
    const ownerDocument = { createElement: () => createElement().canvas }
    const layerSheets = () => sheets.filter((_, i) => canvases[i].width === frame.widthPx && canvases[i].height === frame.heightPx)
    return { main: createElement(), sheets, layerSheets }
  }

  it('keeps the patchy foreground open and reuses a depth-faded lower bitmap after an active-layer edit', () => {
    const doc = addSky(selectionWorld())
    const { main, sheets, layerSheets } = canvasDocument()
    const slice = sliceFor(doc, skyId, 'auto')
    const view = slice.layers.find(layer => layer.floorId === skyId)!.view
    const motion = new EnvironmentMotion2D({ performance: { now: () => 10 }, document: { hidden: false } } as unknown as Window)
    const options = { planSlice: slice, showGrid: false, surfaceTheme: 'dark' as const }
    renderWorldView2D(main, view, frame, options, undefined, motion, true)
    expect(layerSheets()).toHaveLength(2)
    const lower = layerSheets()[1]
    expect(sheets[0].fills.some(fill => fill.color === '#4a4d40')).toBe(false)
    expect(lower.fills.some(fill => fill.color === '#4a4d40')).toBe(true)
    expect(lower.fills.some(fill => fill.composite === 'source-atop' && fill.color === '#95aebc')).toBe(true)
    const count = lower.fills.length
    renderWorldView2D(main, { ...view, notes: [] }, frame, options, undefined, motion, true)
    expect(layerSheets()).toHaveLength(2)
    expect(lower.fills).toHaveLength(count)
    const isolated = sliceFor(doc, skyId, 'auto', 'none')
    renderWorldView2D(main, view, frame, { ...options, planSlice: isolated }, undefined, motion, true)
    expect(lower.fills).toHaveLength(count)
    expect(sheets[0].fills.some(fill => fill.color === '#4a4d40')).toBe(false)
  })

  it.each(['vector', 'transparent-overlay'] as const)('uses true footprints for the same restrained outline in %s mode', backdropMode => {
    const doc = addSky(selectionWorld())
    const { main, sheets, layerSheets } = canvasDocument()
    const slice = sliceFor(doc, floorId, 12000, 'depth-fade', 'outline')
    const view = slice.layers[0].view
    renderWorldView2D(main, view, frame, { backdropMode, planSlice: slice, showGrid: false, surfaceTheme: 'light' })
    expect(sheets[0].labels).toContain('↑ Sky · +22 m')
    expect(sheets[0].strokes).toEqual(expect.arrayContaining([expect.objectContaining({
      color: 'rgba(39, 62, 80, .92)', path: expect.arrayContaining([[-500, -500], [2400, 2600]]),
    })]))
    expect(layerSheets()[1].fills).toContainEqual(expect.objectContaining({ composite: 'destination-in', color: 'rgba(0, 0, 0, .145)' }))
    expect(hitTestWorldView2D(view, { x: 1000, y: 1000 }, 0, slice)).toEqual(table)
  })

  it('clips lower overlays to actual upper coverage for a player-safe compositing order', () => {
    const doc = addSky(selectionWorld())
    doc.privacyMasks.push({ id: 'hidden-floor', floorId, polygonMm: rectangle(250, 0, 2200, 1800), preservePublicRooms: false })
    const scene = filterSceneForAudience(doc, 'player')
    const slice = resolvePlanViewSlice(scene, floorId, { elevationMm: 35000, aboveCue: 'outline', belowMode: 'depth-fade' })
    const { main, sheets } = canvasDocument()
    const clips = vi.spyOn(main, 'clip')
    renderWorldView2D(main, scene.floors[0], frame, { backdropMode: 'transparent-overlay', planSlice: slice, showGrid: false })
    expect(clips).toHaveBeenCalledWith('evenodd')
    expect(sheets[0].fills.some(fill => fill.alpha === 1 && fill.rule === 'evenodd')).toBe(true)
    expect(sheets[0].labels.some(label => label.startsWith('↑'))).toBe(false)
  })

  it('draws only the ocean and low cloud bands below the observation height', () => {
    const doc = selectionWorld()
    doc.environment.globalWaterLevelMm = 6000
    doc.environment.underwater = { shallowColor: '#11aabb' }
    doc.environment.sky = { lowClouds: [{ baseElevationMm: 7000, thicknessMm: 1300, scaleMm: 9000 }] }
    const sea = (height: number) => {
      const { main, sheets } = canvasDocument()
      const slice = sliceFor(doc, floorId, height)
      renderWorldView2D(main, slice.layers[0].view, frame, { planSlice: slice, showGrid: false })
      const clouds = main.createPattern.mock.calls.filter(([tile]) =>
        (tile as { getContext: () => { putImageData: ReturnType<typeof vi.fn> } }).getContext().putImageData.mock.calls.length > 0).length
      return { ocean: sheets[0].fills.some(fill => fill.color === '#11aabb'), clouds }
    }
    expect(sea(2999)).toEqual({ ocean: false, clouds: 0 })
    expect(sea(6000)).toEqual({ ocean: true, clouds: 0 })
    // At the cloud base no volume lies under the eye yet.
    expect(sea(7000)).toEqual({ ocean: true, clouds: 0 })
    expect(sea(7001)).toEqual({ ocean: true, clouds: 1 })
    expect(sea(8300)).toEqual({ ocean: true, clouds: 1 })
  })

  it('allows pan and zoom while observing a hidden editing floor and blocks commands', () => {
    const onSelect = vi.fn(), onCreate = vi.fn(), onContextMenu = vi.fn(), onBatchMove = vi.fn()
    const { editor, doc, drag, send, tap, wheel } = testEditor({ onSelect, onCreate, onContextMenu, onBatchMove })
    addSky(doc)
    const slice = sliceFor(doc, skyId, 10000)
    const view = slice.layers.find(layer => layer.floorId === skyId)!.view
    editor.setView(view, undefined, slice.scene, slice)
    editor.setTool('prop')
    const point = { x: 1000, y: 1000 }
    tap(point)
    send('contextmenu', point)
    send('pointerdown', point, false, 1, false, true)
    send('pointermove', { x: 1500, y: 1600 })
    send('pointerup', { x: 1500, y: 1600 })
    const beforePan = editor.getViewport()
    drag(point, { x: 1800, y: 1800 })
    expect(editor.getViewport().centerMm).not.toEqual(beforePan.centerMm)
    wheel(-50, { x: 340, y: 220 })
    expect(editor.getViewport().zoomPxPerM).toBeGreaterThan(beforePan.zoomPxPerM)
    expect(onSelect).not.toHaveBeenCalled()
    expect(onContextMenu).not.toHaveBeenCalled()
    expect(onCreate).not.toHaveBeenCalled()
    expect(onBatchMove).not.toHaveBeenCalled()
    editor.dispose()
  })

  it('blocks covered hits, drawing and context menus and still selects uncovered marquee candidates', () => {
    const onSelect = vi.fn(), onCreate = vi.fn(), onContextMenu = vi.fn(), onSelectionChange = vi.fn()
    const { editor, doc, send, tap, drag } = testEditor({ onSelect, onCreate, onContextMenu, onSelectionChange })
    addSky(doc)
    const slice = sliceFor(doc, floorId, 35000)
    editor.setView(slice.layers[0].view, undefined, slice.scene, slice)
    const covered = { x: 1000, y: 1000 }, visible = { x: 3000, y: 3000 }
    expect(hitTestWorldView2D(slice.layers[0].view, covered, 0, slice)).toBeNull()
    tap(covered)
    send('contextmenu', covered)
    expect(onSelect).not.toHaveBeenCalled()
    expect(onContextMenu).not.toHaveBeenCalled()
    tap(visible)
    expect(onSelect).toHaveBeenLastCalledWith(memo)
    send('pointerdown', { x: -650, y: -650 }, false, 1, false, true)
    send('pointermove', { x: 3500, y: 3500 })
    send('pointerup', { x: 3500, y: 3500 })
    expect(onSelectionChange).toHaveBeenLastCalledWith([lamp, memo])
    editor.setTool('room', { snapMode: 'free' })
    drag({ x: -700, y: -700 }, { x: 2800, y: 3000 })
    expect(onCreate).not.toHaveBeenCalled()
    editor.setTool('note', { snapMode: 'free' })
    tap(visible)
    expect(onCreate).toHaveBeenLastCalledWith({ tool: 'note', positionMm: visible })
    send('contextmenu', visible)
    expect(onContextMenu).toHaveBeenCalledOnce()
    editor.dispose()
  })
})

it('skips a full redraw while the selection pointer stays over the same entity', () => {
  const { editor, ctx, send } = testEditor({})
  const draw = vi.spyOn(ctx, 'setTransform')
  try {
    send('pointermove', { x: 1700, y: 1700 })
    expect(draw).toHaveBeenCalledOnce()
    send('pointermove', { x: 1701, y: 1701 })
    expect(draw).toHaveBeenCalledOnce()
    send('pointermove', { x: 2800, y: 2800 })
    expect(draw).toHaveBeenCalledTimes(2)
  } finally { editor.dispose() }
})

it.each([
  { surfaceTheme: undefined, desk: '#192221' },
  { surfaceTheme: 'light', desk: '#e7e1d3' },
] as const)('redraws the editor when the surface theme changes from $surfaceTheme', ({ surfaceTheme, desk }) => {
  const { editor, fills } = testEditor({ surfaceTheme, renderOptions: { transparentBackground: false } })
  try {
    expect(fills[0].color).toBe(desk)
    for (const theme of [surfaceTheme === 'light' ? 'dark' : 'light', surfaceTheme ?? 'dark'] as const) {
      fills.length = 0
      editor.setSurfaceTheme(theme)
      expect(fills.slice(0, 2).map(fill => fill.color)).toEqual(theme === 'light' ? ['#e7e1d3', '#efe9d8'] : ['#192221', '#4a4d40'])
    }
  } finally {
    editor.dispose()
  }
})

describe('Canvas2D overview zoom', () => {
  it.each([{ width: 1500, height: 980 }, { width: 320, height: 240 }])(
    'fits a 200 m floor and leaves room to zoom out on a $width × $height canvas', size => {
      const { editor, doc, touch, wheel } = testEditor({}, 1, size)
      const bounds = { x: -50000, y: 8000, width: 200000, height: 200000 }
      doc.floors[0].boundsMm = bounds
      editor.setView(filterWorldForAudience(doc, 'gm'))
      editor.fitToView()
      const fit = editor.getViewport()
      expect(fit.zoomPxPerM).toBeLessThan(8)
      expect(worldMmToScreen(bounds, fit).y).toBeCloseTo(28)
      expect(worldMmToScreen({ x: bounds.x + bounds.width, y: bounds.y + bounds.height }, fit).y).toBeCloseTo(size.height - 28)

      const center = { x: size.width / 2, y: size.height / 2 }
      wheel(1500, center)
      expect(editor.getViewport().zoomPxPerM).toBeCloseTo(fit.zoomPxPerM / 2)
      expect(worldMmToScreen({ x: bounds.x, y: bounds.y - 20000 }, editor.getViewport()).y).toBeGreaterThan(28)

      editor.fitToView()
      touch('pointerdown', 1, { x: center.x - 50, y: center.y })
      touch('pointerdown', 2, { x: center.x + 50, y: center.y })
      touch('pointermove', 2, { x: center.x - 40, y: center.y })
      const pinched = editor.getViewport()
      expect(pinched.zoomPxPerM).toBeCloseTo(fit.zoomPxPerM / 2)
      expect(worldMmToScreen(fit.centerMm, pinched).x).toBeCloseTo(center.x - 45)
      touch('pointerup', 1, { x: center.x - 50, y: center.y })
      touch('pointerup', 2, { x: center.x - 40, y: center.y })

      doc.floors[0].boundsMm = { ...bounds, width: 210000 }
      editor.setView(filterWorldForAudience(doc, 'gm'))
      expect(editor.getViewport()).toEqual(pinched)
      editor.dispose()
    },
  )

  it('keeps the usual minimum zoom on a small map and compact canvas', () => {
    const { editor, doc } = testEditor({}, 1, { width: 390, height: 280 })
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 18000, height: 14000 }
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.fitToView()
    expect(editor.getViewport().zoomPxPerM).toBeCloseTo(16)
    editor.zoomBy(0.001)
    expect(editor.getViewport().zoomPxPerM).toBe(8)
    editor.dispose()
  })

  it('updates picking immediately and keeps the old bitmap until a single repaint after docking', () => {
    const { editor, canvas, host, resize } = testEditor({}, 1)
    let repaint: FrameRequestCallback
    const request = vi.fn((cb: FrameRequestCallback) => { repaint = cb; return 1 })
    Object.assign(host!, { requestAnimationFrame: request, cancelAnimationFrame: vi.fn() })
    try {
      resize(760, 650)
      resize(620, 650)
      expect(editor.getViewport().widthPx).toBe(620)
      expect(canvas.width).toBe(900)
      expect(request).toHaveBeenCalledOnce()
      repaint!(16)
      expect(canvas.width).toBe(620)
      resize(900, 650)
      resize(620, 650)
      repaint!(32)
      expect(canvas.width).toBe(620)
    } finally { editor.dispose() }
  })

  it('ignores a repeated resize but repaints on a pixel ratio change', () => {
    const { editor, resize, host, ctx } = testEditor({}, 1)
    const draw = vi.spyOn(ctx, 'setTransform')
    resize(900, 650)
    expect(draw).not.toHaveBeenCalled()
    host!.devicePixelRatio = 2
    resize(900, 650)
    expect(draw).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0)
    editor.dispose()
  })

  it('tracks fit mode and preserves a manual center and zoom through resize and editor recreation', () => {
    const { editor, resize } = testEditor({}, 1)
    const initial = editor.getViewport()
    expect(editor.isViewFitted()).toBe(true)
    resize(630, 475)
    const fitted = editor.getViewport()
    expect(fitted.zoomPxPerM).toBeLessThan(initial.zoomPxPerM)
    expect(fitted.centerMm).toEqual(initial.centerMm)

    editor.centerOn({ x: 1234, y: 2345 })
    editor.zoomBy(1.45)
    const manual = editor.getViewport()
    expect(editor.isViewFitted()).toBe(false)
    resize(540, 440)
    expect(editor.getViewport()).toEqual({ ...manual, widthPx: 540, heightPx: 440 })
    editor.dispose()

    const remount = testEditor({}, 1, { width: 375, height: 485 })
    expect(remount.editor.restoreViewport(manual)).toBe(true)
    expect(remount.editor.isViewFitted()).toBe(false)
    expect(remount.editor.getViewport()).toEqual({ ...manual, widthPx: 375, heightPx: 485 })
    remount.resize(345, 450)
    expect(remount.editor.getViewport()).toEqual({ ...manual, widthPx: 345, heightPx: 450 })
    remount.editor.fitToView()
    expect(remount.editor.isViewFitted()).toBe(true)
    remount.editor.dispose()
  })

  it('uses the new layout for a touch before a pending resize notification', () => {
    const current = testEditor({}, 1, { width: 390, height: 150 })
    const resized = testEditor({}, 1, { width: 390, height: 195 })
    current.rect.height = 195
    current.touch('pointerdown', 1, { x: 76, y: 74 })
    expect(current.editor.getViewport()).toEqual(resized.editor.getViewport())
    current.editor.dispose()
    resized.editor.dispose()
  })

  it('keeps an explicitly restored view even when its center and zoom equal the current fit', () => {
    const { editor, resize } = testEditor({}, 1)
    const fitted = editor.getViewport()
    expect(editor.restoreViewport(fitted)).toBe(true)
    resize(460, 375)
    expect(editor.getViewport()).toEqual({ ...fitted, widthPx: 460, heightPx: 375 })
    editor.dispose()
  })

  it('keeps grid drawing proportional to canvas size when looking far out', () => {
    const { editor, doc, strokes } = testEditor({}, 1, { width: 320, height: 240 })
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 100_000_000, height: 100_000_000 }
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.fitToView()
    editor.setOptions({ showGrid: true, gridSizeMm: 250 })
    strokes.length = 0
    editor.zoomBy(0.001)
    const gridLines = strokes.filter(stroke => stroke.color === '#171c1b').reduce((sum, stroke) => sum + stroke.path.length / 2, 0)
    expect(gridLines).toBeGreaterThan(0)
    expect(gridLines).toBeLessThan((320 + 240) / 5)
    editor.dispose()
  })
})

describe('Canvas2D tactical grid', () => {
  it('follows hex centers only on request, respects Alt, and stops rounding on a gridless board', () => {
    const onCreate = vi.fn()
    const { editor, doc, tap } = testEditor({ onCreate })
    doc.grid = { kind: 'hex', sizeMm: 1000, unit: 'm', originMm: { x: 2000, y: 2200 } }
    editor.setView(filterWorldForAudience(doc, 'gm'))
    const point = { x: 2400, y: 1400 }
    const check = (positionMm: PointMm) => expect(onCreate).toHaveBeenLastCalledWith({ tool: 'note', positionMm })
    editor.setTool('note', { snapMode: 'grid', followGrid: true })
    tap(point)
    check({ x: 2500, y: 1334 })
    tap(point, false, true)
    check(point)
    editor.setTool('note', { snapMode: 'grid', snapMm: 1000 })
    tap(point)
    check({ x: 2000, y: 1200 })
    doc.grid.kind = 'none'
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setTool('note', { snapMode: 'grid', followGrid: true })
    tap(point)
    check(point)
    editor.dispose()
  })

  it('centers odd and even token footprints on the correct squares', () => {
    const onCreate = vi.fn()
    const { editor, doc, tap } = testEditor({ onCreate })
    doc.grid = { kind: 'square', sizeMm: 1524, unit: 'ft', originMm: { x: 400, y: -250 } }
    editor.setView(filterWorldForAudience(doc, 'gm'))
    for (const columns of [1, 2]) {
      editor.setTool('prop', { snapMode: 'grid', followGrid: true, prop: {
        category: 'generic', sizeMm: { width: 200, height: 1000, depth: 250 },
        token: { footprint: { mode: 'cells', columns, rows: 1 } },
      } })
      tap({ x: 1490, y: 600 })
      expect(onCreate).toHaveBeenLastCalledWith(expect.objectContaining({
        tool: 'prop', positionMm: { x: columns === 1 ? 1162 : 1924, y: 512 },
      }))
    }
    editor.dispose()
  })

  it('draws the map grid from its own origin and applies a custom editing step separately', () => {
    const onCreate = vi.fn()
    const { editor, doc, strokes, tap } = testEditor({ onCreate })
    const originMm = { x: 400, y: -250 }
    doc.grid = { kind: 'square', sizeMm: 1524, originMm, unit: 'ft' }
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setTool('note', { snapMode: 'grid', snapMm: 250 })
    strokes.length = 0
    editor.setOptions({ showGrid: true })
    const columns = strokes.filter(stroke => stroke.color === '#171c1b').flatMap(({ path }) => path.filter((point, i) =>
      i % 2 === 0 && point[0] === path[i + 1][0]).map(([x]) => x))
    expect(columns).toContain(originMm.x)
    expect(columns).toContain(originMm.x + 1524)
    expect(columns).not.toContain(originMm.x + 250)
    tap({ x: 642, y: 1100 })
    expect(onCreate).toHaveBeenLastCalledWith({ tool: 'note', positionMm: { x: 650, y: 1000 } })

    editor.setTool('note', { snapMode: 'grid', snapMm: 1524 })
    tap({ x: 1840, y: 1230 })
    expect(onCreate).toHaveBeenLastCalledWith({ tool: 'note', positionMm: { x: 1924, y: 1274 } })
    editor.dispose()
  })

  it('draws pointy-top hexes around the persisted origin and supports a gridless map', () => {
    const { editor, strokes, doc } = testEditor({})
    const centerMm = { x: 2300, y: 2100 }
    doc.grid = { kind: 'hex', sizeMm: 1500, originMm: centerMm, unit: 'm' }
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setOptions({ showGrid: true })
    const corners = hexCellCornersMm(centerMm, 1500).slice(0, 4).map(({ x, y }) => [x, y])
    expect(strokes.find(stroke => stroke.color === '#171c1b')?.path).toEqual(expect.arrayContaining(corners))
    const zoom = editor.getViewport().zoomPxPerM
    editor.centerOn(centerMm)
    expect(editor.getViewport()).toMatchObject({ centerMm, zoomPxPerM: zoom })
    expect(worldMmToScreen(centerMm, editor.getViewport())).toEqual({ x: 450, y: 325 })

    strokes.length = 0
    doc.grid = { ...doc.grid, kind: 'none' }
    editor.setView(filterWorldForAudience(doc, 'gm'))
    expect(strokes.some(stroke => stroke.color === '#171c1b')).toBe(false)
    editor.dispose()
  })

  it('uses the requested export bounds and grid while clipping source content to the original board', async () => {
    const { ctx, strokes } = recordingContext()
    const canvas = { width: 0, height: 0, getContext: () => ctx }
    vi.stubGlobal('document', { createElement: () => canvas })
    class ImageStub {
      naturalWidth = 64
      naturalHeight = 64
      onload?: () => void
      set src(_: string) { this.onload?.() }
    }
    vi.stubGlobal('Image', ImageStub)
    const clipRect = vi.spyOn(ctx, 'rect')
    const clip = vi.spyOn(ctx, 'clip')
    const drawImage = vi.fn()
    ctx.drawImage = drawImage
    const doc = world()
    doc.walls = []
    doc.rooms = []
    doc.props = []
    const boundsMm = { x: -2000, y: -1500, width: 6000, height: 4500 }
    doc.assets.reference = { id: 'reference', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AQID' }
    doc.floors[0].underlay = { assetId: 'reference', boundsMm, opacity: 0.5 }
    const view = filterWorldForAudience(doc, 'gm')
    const grid = { kind: 'square', sizeMm: 1500, originMm: { x: 410, y: 300 }, unit: 'm' } as const
    try {
      const result = await renderWorldView2DToCanvas(view, { boundsMm, grid, pixelPerMeter: 100, transparentBackground: true })
      expect([result.width, result.height]).toEqual([600, 450])
      expect(clipRect).toHaveBeenCalledWith(-1000, -1000, 9000, 6500)
      expect(drawImage).toHaveBeenCalledWith(expect.any(ImageStub), -2000, -1500, 6000, 4500)
      expect(clip.mock.invocationCallOrder[0]).toBeLessThan(drawImage.mock.invocationCallOrder[0])
      const lines = strokes.filter(stroke => stroke.color === '#171c1b').flatMap(stroke => stroke.path)
      expect(lines).toContainEqual([1910, -1000])
      expect(lines).toContainEqual([410, 3000])
      const gridLines = strokes.filter(stroke => stroke.color === '#171c1b')
      expect(gridLines.every(stroke => stroke.width > 10)).toBe(true)
      expect(gridLines[1].alpha).toBeGreaterThan(gridLines[0].alpha)
      expect(lines.every(([x, y]) => x >= -1000 && x <= 4000 && y >= -1000 && y <= 3000)).toBe(true)
      expect(view.boundsMm).toEqual(doc.floors[0].boundsMm)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('Canvas2D viewport partitioning', () => {
  it('reuses a large snapshot index and keeps original order, negative cells and spanning geometry', () => {
    const boundsFor = vi.fn((p: { position: PointMm; radius: number }) => pointBounds(p.position, p.radius))
    const query = spatialQuery(boundsFor)
    const objects = Array.from({ length: 5000 }, (_, i) => ({ position: { x: (i + 1) * 9000, y: 400000 }, radius: 25 }))
    objects[47] = { position: { x: -5100, y: -8100 }, radius: 800 }
    objects[381] = { position: { x: 0, y: 0 }, radius: 100000 }
    objects[3901] = { position: { x: -5990, y: -7800 }, radius: 30 }
    const queryBounds = { x: -6000, y: -8000, width: 650, height: 300 }
    expect(query(objects, { x: -200000, y: -200000, width: 46000000, height: 800000 })).toEqual(objects)
    expect(boundsFor).toHaveBeenCalledTimes(objects.length)
    expect(query(objects, queryBounds)).toEqual([objects[47], objects[381], objects[3901]])
    expect(boundsFor).toHaveBeenCalledTimes(objects.length)
    expect(query(objects, { x: -5400, y: -7950, width: 1, height: 1 })).toEqual([objects[47], objects[381]])
    expect(boundsFor).toHaveBeenCalledTimes(objects.length)
  })

  it('keeps bank reflections and pier wakes in a still plan only for visible sources', () => {
    const doc = world()
    doc.rooms = []
    doc.walls = []
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 12000, height: 10000 }
    doc.terrainAreas = [{ id: 'stream', floorId, kind: 'water', material: 'water-stream', elevationMm: -380,
      polygonMm: rectangle(1000, 3000, 9500, 6000), priority: 2, visibility: 'public',
      fluid: { liquid: 'water', mode: 'river', bank: 'auto', centerlineMm: [{ x: 1000, y: 4500 }, { x: 9500, y: 4500 }] } }]
    doc.paths = [{ id: 'bridge', floorId, kind: 'bridge', widthMm: 1100, elevationMm: 1000, material: 'bridge-timber',
      centerlineMm: [{ x: 6500, y: 2300 }, { x: 6500, y: 6700 }], visibility: 'public' }]
    doc.props = [prop('willow', { x: 3000, y: 2650 }, { volumeKind: 'tree', sizeMm: { width: 1900, depth: 1600, height: 3000 } })]
    const draw = (animated = false) => {
      const view = filterWorldForAudience(doc, 'player')
      const { ctx, strokes } = recordingContext()
      const profile = canvasFluidField(view).profile(view.terrainAreas[0])!
      paintFluid(ctx, view, profile, 'original', 18, false, view.props, animated)
      return strokes
    }
    const still = draw()
    expect(still.length).toBeGreaterThan(draw(true).length)
    expect(still.some(s => s.color === '#153f39')).toBe(true)
    doc.props[0].visibility = 'gm'
    doc.paths[0].visibility = 'gm'
    const hidden = draw()
    expect(hidden).toEqual(draw(true))
    expect(hidden.some(s => s.color === '#153f39')).toBe(false)
    doc.props = []
    doc.paths = []
    expect(hidden).toEqual(draw())
  })

  it('uses the shared clock at the dragged position without scheduling another animation loop', () => {
    const doc = world()
    doc.props = [prop('willow', { x: 1200, y: 2400 }, { volumeKind: 'tree' })]
    doc.environment.visuals3D = { wind: { strength: 110, sway: 85 }, light: { canopy: 72 } }
    const view = filterWorldForAudience(doc, 'gm')
    const motion = new EnvironmentMotion2D({ performance: { now: () => 900 } } as Window)
    const clock = motion.clock = vi.fn(() => ({ grass: 23, water: 7 }))
    const prepare = vi.spyOn(motion, 'prepare')
    const old = view.props[0], next = { ...old, positionMm: { x: 2500, y: 2000 } }
    renderWorldPositionPreview2D(recordingContext().ctx, view, viewport, {}, createTextureCache2D(),
      { props: new Map([[old, next]]), lights: new Map(), notes: new Map() }, motion)
    expect(clock).toHaveBeenCalledTimes(1)
    expect(prepare.mock.calls[0][6]).toBe(true)
    expect([...prepare.mock.results[0].value.crowns.keys()]).toEqual([next])
    expect(view.props[0].positionMm).toEqual({ x: 1200, y: 2400 })
  })

  it('joins a long crown shadow to the fixed trunk, while its branch tips move with the wind', () => {
    const { ctx } = recordingContext()
    const view = filterWorldForAudience(world(), 'gm')
    const tree = prop('elm', { x: 2800, y: 2300 }, { volumeKind: 'tree', sizeMm: { width: 1450, depth: 1200, height: 4400 } })
    const settings = resolveVisuals({ weather: 'clear', visuals3D: { light: { canopy: 100, elevation: -30 } } })
    const wind = new Map([[tree, (t: number) => ({ x: 130 * t, y: -20 * t })]])
    const line = vi.spyOn(ctx, 'lineTo')
    const cast = daylightPainter(ctx, view, [tree], view.boundsMm, settings, 30, wind)!
    cast.draw(0)
    const before = line.mock.calls.slice()
    line.mockClear()
    cast.draw(1)
    expect(line.mock.calls.at(-1)).toEqual(before.at(-1))
    expect(line.mock.calls[1][0] - before[1][0]).toBeCloseTo(130)
    expect(line.mock.calls[1][1] - before[1][1]).toBeCloseTo(-20)
    line.mockClear()
    daylightPainter(ctx, view, [tree], view.boundsMm, settings, 180)!.drawStill()
    expect(line).not.toHaveBeenCalled()
  })

  it('projects exactly the moving crowns and leaves sheltered and distant shadows on the static layer', () => {
    const { ctx } = recordingContext()
    const view = filterWorldForAudience(world(), 'gm')
    const tree = (x: number) => prop(String(x), { x, y: 1000 }, { volumeKind: 'tree',
      sizeMm: { width: 1000, depth: 1000, height: 2600 } })
    const props = [tree(500), tree(2000), tree(5000)]
    const settings = resolveVisuals({ weather: 'clear', visuals3D: { wind: { sway: 90 }, light: { canopy: 60 } } })
    const host = { performance: { now: () => 0 } } as Window
    const motion = new EnvironmentMotion2D(host)
    const local = localEnvironment(view, { channel: 'shelter', radiusMm: 450, softness: 0.5, erase: false,
      strength: 1, visibility: 'public', pointsMm: [{ x: 2000, y: 1000 }] })
    const trees = motion.prepare(ctx, view, view.boundsMm, 30, undefined, undefined, true, props, settings, local)!
    expect([...trees.crowns.keys()]).toEqual([props[0], props[2]])
    const light = daylightPainter(ctx, view, props, view.boundsMm, settings, 30, trees.crowns)!
    const translate = vi.spyOn(ctx, 'translate')
    light.drawStill()
    expect(translate).toHaveBeenCalledTimes(1)
    translate.mockClear()
    light.draw(0)
    light.draw(1)
    expect(translate).toHaveBeenCalledTimes(4)
    const a = trees.crowns.get(props[0])!(0).x
    const b = trees.crowns.get(props[0])!(1).x
    expect(a).not.toBeCloseTo(b)
    expect(translate.mock.calls[2][0] - translate.mock.calls[0][0]).toBeCloseTo(b - a)
    expect(motion.prepare(ctx, view, view.boundsMm, 150, undefined, undefined, true, props, settings)).toBeUndefined()
    const overview = daylightPainter(ctx, view, props, view.boundsMm, settings, 150)!
    translate.mockClear()
    overview.draw(2)
    expect(translate).not.toHaveBeenCalled()
    overview.drawStill()
    expect(translate).toHaveBeenCalledTimes(3)
  })

  it('shades only existing pixels on a transparent crop while keeping the object itself opaque', () => {
    const doc = world()
    doc.props = [prop('crate', { x: 1000, y: 1100 }, { category: 'crate' })]
    doc.rooms = []
    doc.walls = []
    const view = filterWorldForAudience(doc, 'gm')
    for (const transparentBackground of [true, false]) {
      const { ctx, fills } = recordingContext()
      const shadow = { addColorStop: () => {} } as CanvasGradient
      vi.spyOn(ctx, 'createRadialGradient').mockReturnValue(shadow)
      renderWorldView2D(ctx, view, viewport, { transparentBackground, showGrid: false })
      const index = fills.findIndex(f => f.color === shadow)
      expect(index).toBeGreaterThanOrEqual(0)
      expect(fills[index].composite).toBe(transparentBackground ? 'source-atop' : 'source-over')
      expect(fills[index + 1].composite).toBe('source-over')
    }
  })

  it('retains rotated token footprints, nearby labels, lights, shadows and far-reaching sightlines', () => {
    const doc = world()
    doc.rooms = []
    doc.walls = []
    doc.floors[0].boundsMm = { x: -20000, y: -20000, width: 160000, height: 160000 }
    doc.props = Array.from({ length: 256 }, (_, i) => prop(`prop-${i}`, { x: 30000 + i * 2000, y: 20000 }))
    const frame = { centerMm: { x: 4500, y: 4000 }, widthPx: 400, heightPx: 400, zoomPxPerM: 100 }
    const token = prop('token', { x: 7350, y: 4400 }, {
      token: { footprint: { mode: 'cells', columns: 2, rows: 1 } }, rotationDeg: 45,
      sizeMm: { width: 240, depth: 240, height: 400 }, scale: 1,
    })
    const glow = prop('offscreen glow', { x: 9300, y: 4000 }, { category: 'campfire', glow: { color: '#f33', radiusMm: 4800, intensity: 1 } })
    const shadow = prop('offscreen shadow', { x: 7250, y: 4200 }, { elevationMm: 2300, rotationDeg: 0 })
    const line = prop('remote sightline', { x: 11000, y: 3800 }, { rotationDeg: 0,
      sightlineSegmentsMm: [[{ x: -6100, y: 0 }, { x: -4800, y: 0 }]] })
    doc.props.push(token, glow, shadow, line)
    doc.notes.push({ id: 'outside label', floorId, kind: 'label', text: 'A note wide enough to cross the edge of the crop',
      positionMm: { x: 7000, y: 5000 }, visibility: 'public' })
    doc.lights.push({ id: 'outside light', floorId, color: '#ff66bb', elevationMm: 0, radiusMm: 2100, intensity: 2,
      positionMm: { x: 8200, y: 3600 }, visibility: 'public' })
    const { ctx, labels, strokes } = recordingContext()
    const outline = vi.spyOn(ctx, 'roundRect')
    const radial = vi.spyOn(ctx, 'createRadialGradient')
    const translate = vi.spyOn(ctx, 'translate')
    const view = filterWorldForAudience(doc, 'gm')
    renderWorldView2D(ctx, view, frame, { showGrid: false, transparentBackground: true, showSightlines: true, grid: {
      kind: 'square', originMm: { x: 0, y: 0 }, sizeMm: 1500, unit: 'm',
    } })
    expect(outline).toHaveBeenCalledWith(-1500, -750, 3000, 1500, 30)
    expect(radial).toHaveBeenCalledWith(9300, 4000, 0, 9300, 4000, 4800)
    expect(radial).toHaveBeenCalledWith(8200, 3600, 0, 8200, 3600, 2100)
    expect(translate.mock.calls.some(([x, y]) => x < 6850 && y < 4200 && y > 3500)).toBe(true)
    expect(labels).toContain(doc.notes[0].text)
    expect(strokes).toContainEqual(expect.objectContaining({ color: '#ffbc42', path: [[4900, 3800], [6200, 3800]] }))
  })

  it('reuses the static index when an edited prop moves across a viewport edge', () => {
    const onMoveProp = vi.fn()
    const { editor, doc, send, ctx } = testEditor({ onMoveProp })
    const crate = prop('crate', { x: 6000, y: 1500 }, { rotationDeg: 0 })
    doc.rooms = []
    doc.walls = []
    doc.props = [crate, ...Array.from({ length: 150 }, (_, i) => prop(`elsewhere-${i}`, { x: 30000 + i * 2200, y: 10000 }))]
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 400000, height: 400000 }
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.zoomBy(1000)
    editor.centerOn({ x: 6500, y: 1500 })
    editor.setTool('select', { snapMode: 'free' })
    editor.setSelected({ kind: 'prop', id: crate.id })
    send('pointerdown', crate.positionMm)
    const translate = vi.spyOn(ctx, 'translate')
    const positionMm = { x: 7900, y: 1600 }
    send('pointermove', positionMm)
    expect(translate).toHaveBeenCalledWith(positionMm.x, positionMm.y)
    expect(translate).not.toHaveBeenCalledWith(crate.positionMm.x, crate.positionMm.y)
    expect(onMoveProp).not.toHaveBeenCalled()
    send('pointerup', positionMm)
    expect(onMoveProp).toHaveBeenCalledWith(crate.id, positionMm)
    editor.dispose()
  })

  it('cancels pending image loads when the editing view is released', async () => {
    const loads: ImageStub[] = []
    class ImageStub {
      onload: (() => Promise<void>) | null = null
      onerror: (() => void) | null = null
      naturalWidth = 8
      naturalHeight = 8
      removeAttribute = vi.fn()
      set src(_: string) { loads.push(this) }
    }
    vi.stubGlobal('Image', ImageStub)
    try {
      const loaded = vi.fn()
      const cache = createTextureCache2D(loaded)
      const asset = { id: 'reference', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AQID' } as const
      const pending = cache.preload([asset])
      expect(cache.pending).toBe(true)
      const staleOnLoad = loads[0].onload!
      cache.clear()
      await pending
      await staleOnLoad()
      expect(cache.pending).toBe(false)
      expect(loaded).not.toHaveBeenCalled()
      expect(loads[0].removeAttribute).toHaveBeenCalledWith('src')
      expect(cache.get(asset)).toBeUndefined()
      await loads[1].onload!()
      expect(loaded).toHaveBeenCalledOnce()
      expect(cache.get(asset)).toBe(loads[1])
      cache.getUrl!('missing.webp')
      expect(cache.pending).toBe(true)
      loads[2].onerror!()
      expect(cache.pending).toBe(false)
      expect(loaded).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('Canvas2D token footprint', () => {
  it.each(['cells', 'physical'] as const)('renders and picks a %s footprint independently of the token art', mode => {
    const doc = world()
    doc.environment.artStyle2D = 'lineArt'
    const texture = { id: 'token-art', mimeType: 'image/png' as const, dataUrl: 'data:image/png;base64,AQID' }
    doc.assets[texture.id] = texture
    doc.props = [prop('token', { x: 2400, y: 2100 }, {
      sizeMm: { width: 400, depth: 320, height: 1200 }, textureAssetId: texture.id, scale: 1.25,
      token: { footprint: mode === 'cells' ? { mode, columns: 1, rows: 2 } : { mode, widthMm: 1000, depthMm: 2000 } },
    })]
    const { ctx } = recordingContext()
    const outline = vi.spyOn(ctx, 'roundRect')
    const draw = vi.fn()
    ctx.drawImage = draw
    const image = { complete: true, naturalWidth: 256 } as HTMLImageElement
    const cache: TextureCache2D = { get: asset => asset?.id === texture.id ? image : undefined, preload: vi.fn() }
    const frame = { centerMm: { x: 3500, y: 2500 }, zoomPxPerM: 100, widthPx: 900, heightPx: 650 }
    const point = { x: 3650, y: 2100 }
    for (const sizeMm of [1000, 1500]) {
      outline.mockClear()
      draw.mockClear()
      doc.grid = { kind: 'square', sizeMm, originMm: { x: 0, y: 0 }, unit: 'm' }
      const view = filterWorldForAudience(doc, 'player')
      renderWorldView2D(ctx, view, frame, { showGrid: false }, cache)
      const extent = mode === 'cells' ? sizeMm : 1000
      expect(outline).toHaveBeenCalledWith(-extent / 2, -extent, extent, extent * 2, expect.any(Number))
      expect(draw).toHaveBeenCalledWith(image, -250, -200, 500, 400)
      const box = { ...point, width: 1, height: 1 }
      const fromFootprint = mode === 'cells' && sizeMm === 1500
      expect(hitTestWorldView2D(view, point, 0)?.kind === 'prop').toBe(fromFootprint)
      expect(hitTestRectWorldView2D(view, box)).toEqual(fromFootprint ? [{ kind: 'prop', id: 'token' }] : [])
    }
  })
})

describe('Canvas2D extension overlays', () => {
  it('projects millimetres into canvas-local CSS pixels at the current pan and zoom and isolates each drawer', () => {
    const { ctx, editor, doc, touch } = testEditor({}, 2)
    doc.extensions = { 'gm-hints': { route: 'private' } }
    doc.layers = [{ id: 'prep', name: 'Prep', visible: false, locked: false, order: 0 }]
    doc.props[0].layerId = 'prep'
    editor.setView(filterWorldForAudience(doc, 'gm'))
    const marker = { x: 4500, y: 1250 } // One metre right and up from the fitted board centre.
    const inspect = vi.fn((context: CanvasOverlayDrawContextV2) => ({
      ctx: context.ctx, view: context.view, point: context.worldToScreen(marker), zoom: context.zoomPxPerM,
      matrix: context.ctx.getTransform(), alpha: context.ctx.globalAlpha,
    }))
    const draw = vi.fn(({ ctx }: CanvasOverlayDrawContextV2) => {
      ctx.translate(13, 29)
      ctx.scale(3, 4)
      ctx.globalAlpha = 0.25
    })
    try {
      editor.setOverlayDrawers([draw, inspect])
      expect(inspect).toHaveBeenCalledOnce()
      const initial = inspect.mock.results[0].value!
      expect(initial.ctx).toBe(ctx)
      expect(initial.view.audience).toBe('gm')
      expect(initial.view.extensions).toEqual(doc.extensions)
      expect(initial.view.props).toEqual([])
      expect(initial.matrix).toMatchObject({ a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 })
      expect(initial.alpha).toBe(1)
      expect(initial.zoom).toBe(editor.getViewport().zoomPxPerM)
      expect(initial.point).toEqual({ x: 450 + initial.zoom, y: 325 - initial.zoom })

      editor.setOverlayDrawers([inspect])
      expect(inspect).toHaveBeenCalledTimes(2)
      editor.zoomBy(1.25)
      touch('pointerdown', 1, { x: 100, y: 100 })
      touch('pointerdown', 2, { x: 200, y: 100 })
      touch('pointermove', 1, { x: 130, y: 120 })
      touch('pointermove', 2, { x: 230, y: 120 })
      const moved = inspect.mock.results.at(-1)!.value!
      expect(moved.zoom).toBeCloseTo(initial.zoom * 1.25)
      expect(moved.point.x).toBeCloseTo(450 + moved.zoom + 30)
      expect(moved.point.y).toBeCloseTo(325 - moved.zoom + 20)
      expect(inspect.mock.calls[0][0].worldToScreen(marker)).toEqual(initial.point)
      expect(draw).toHaveBeenCalledOnce()

      const player = filterWorldForAudience(doc, 'player')
      editor.setView(player)
      expect(inspect.mock.results.at(-1)!.value!.view).toBe(player)
      expect(player.rooms.map(room => room.id)).toEqual(['hall'])
      expect(player.extensions).toBeUndefined()
      expect(player.props.map(prop => prop.id)).toEqual(['table'])
      const clear = vi.spyOn(ctx, 'clearRect')
      inspect.mockClear()
      editor.setOverlayDrawers([])
      expect(clear).toHaveBeenCalledOnce()
      editor.zoomBy(0.5)
      expect(inspect).not.toHaveBeenCalled()
    } finally {
      editor.dispose()
    }
  })

  it('paints opaque player masks over overlays even when a drawer changes compositing and throws', () => {
    const doc = world()
    doc.privacyMasks.push({ id: 'cover', floorId, polygonMm: rectangle(-750, -750, 7500, 5000), preservePublicRooms: true })
    const player = filterWorldForAudience(doc, 'player')
    const { ctx, fills } = recordingContext()
    const failure = new Error('overlay failed')
    const report = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      renderWorldView2D(ctx, player, viewport, { showGrid: false, overlayDrawers: [
        ({ ctx }) => { ctx.globalCompositeOperation = 'destination-out'; ctx.globalAlpha = 0; throw failure },
        ({ ctx }) => { ctx.fillStyle = '#ff00ff'; ctx.fillRect(0, 0, 500, 500) },
      ] })
      expect(report).toHaveBeenCalledWith(expect.any(String), failure)
      const overlay = fills.findIndex(fill => fill.color === '#ff00ff')
      const mask = fills.findIndex(fill => fill.color === '#14161a')
      expect(overlay).toBeGreaterThanOrEqual(0)
      expect(fills[overlay]).toMatchObject({ alpha: 1, composite: 'source-over' })
      expect(mask).toBeGreaterThan(overlay)
      expect(fills[mask]).toMatchObject({ alpha: 1, composite: 'source-over', rule: 'evenodd' })
    } finally {
      report.mockRestore()
    }
  })
})

describe('Canvas2D terrain and inclined paths', () => {
  const frame = { centerMm: { x: 3500, y: 2200 }, widthPx: 900, heightPx: 650, zoomPxPerM: 100 }
  const options = { transparentBackground: true, showGrid: false }
  const base = { floorId, centerlineMm: [{ x: 0, y: 0 }, { x: 2400, y: 0 }], widthMm: 600,
    elevationMm: 0, material: 'stone-floor', visibility: 'public' } satisfies Omit<PathV2, 'kind' | 'id'>
  const empty = () => ({ ...filterWorldForAudience(world(), 'gm'), rooms: [], walls: [], props: [] })

  it.each(['original', 'handDrawn', 'tea', 'lineArt'] as const)('draws the ground contour and clips both shallow bands and ripples in %s', style => {
    const view = empty()
    view.environment = { ...view.environment, artStyle2D: style }
    view.terrainAreas.push({ id: 'moss', floorId, kind: 'ground', polygonMm: rectangle(0, 0, 3200, 2800),
      elevationMm: 0, priority: 2, material: 'ground-moss', visibility: 'public' })
    const ground = recordingContext()
    renderWorldView2D(ground.ctx, view, frame, options)
    if (style === 'lineArt') expect(ground.strokes).toHaveLength(1)
    else {
      expect(ground.strokes).toHaveLength(3)
      expect(ground.strokes[0].width).toBeGreaterThan(ground.strokes[2].width)
      expect(ground.strokes[0].alpha).toBeLessThan(ground.strokes[2].alpha)
    }
    view.terrainAreas[0] = { ...view.terrainAreas[0], kind: 'water', material: 'water-stream' }
    const water = recordingContext()
    renderWorldView2D(water.ctx, view, frame, options)
    const shore = water.strokes.filter(stroke => stroke.clipDepth === 2)
    // Erosion varies the width along the shore. Compare passes over the same group of segments.
    const nextBand = shore.find(stroke => stroke.alpha > shore[0].alpha)!
    expect(nextBand.path).toEqual(shore[0].path)
    expect(shore[0].width).toBeGreaterThan(nextBand.width)
    expect(shore[0].alpha).toBeLessThan(nextBand.alpha)
    expect(shore.filter(stroke => stroke.path.some(p => p.length === 4))).toHaveLength(2)
  })

  it('batches long straight banks at overview scale without closing the river outlets', () => {
    const view = empty()
    view.floor = { ...view.floor, boundsMm: { x: 0, y: 0, width: 190000, height: 84000 } }
    view.boundsMm = view.floor.boundsMm
    view.terrainAreas = [{ id: 'long-river', floorId, kind: 'water', elevationMm: -320, priority: 1, material: 'water-stream',
      polygonMm: rectangle(0, 39500, 190000, 44500), visibility: 'public',
      fluid: { mode: 'river', liquid: 'water', bank: 'soil', centerlineMm: [{ x: 0, y: 42000 }, { x: 190000, y: 42000 }] } }]
    const output = recordingContext()
    renderWorldView2D(output.ctx, view, { ...frame, centerMm: { x: 95000, y: 42000 }, zoomPxPerM: 4 }, options)
    const shore = output.strokes.filter(stroke => stroke.clipDepth === 2)
    expect(shore).toHaveLength(4)
    for (const stroke of shore) {
      expect(stroke.path).toHaveLength(4)
      expect(stroke.path[0][1]).toBe(stroke.path[1][1])
      expect(stroke.path[2][1]).toBe(stroke.path[3][1])
    }
  })

  it('omits open banks and internal joins, and keeps fluid details anchored to world coordinates on crop', () => {
    const view = empty()
    const region = { floorId, kind: 'water', elevationMm: -400, priority: 4, material: 'water-stream', visibility: 'public',
      fluid: { mode: 'still', liquid: 'water', bank: 'soil', seed: 44, decorationDensity: 1 } } as const
    view.terrainAreas = [{ ...region, id: 'a', polygonMm: rectangle(0, 0, 3000, 3600) },
      { ...region, id: 'b', polygonMm: rectangle(3000, 0, 6500, 3600) }]
    const draw = (source = view, viewport = frame, hideFluidDecorations = false) => {
      const output = recordingContext()
      renderWorldView2D(output.ctx, source, viewport, { ...options, hideFluidDecorations })
      return output
    }
    const full = draw(), crop = draw(view, { ...frame, widthPx: 150, heightPx: 128 })
    expect(crop.strokes).toEqual(full.strokes)
    expect(full.strokes.some(s => s.path.some(p => p.length === 4))).toBe(true)
    // Each two-command subpath is an independent shallow-band segment. Its endpoints must not join across the seam.
    const seam = full.strokes.some(s => s.width > 100 && s.path.some(([x, y], i) =>
      i % 2 === 1 && x === 3000 && s.path[i - 1][0] === x && s.path[i - 1][1] !== y))
    expect(seam).toBe(false)
    const bare = draw(view, frame, true)
    expect(bare.fills.length).toBeLessThan(full.fills.length)
    expect(bare.strokes).toEqual(full.strokes)
    const player = { ...view, audience: 'player' as const }
    expect(draw(player, frame, true).fills).toEqual(draw(player).fills)
    const open = draw({ ...view, terrainAreas: view.terrainAreas.map(area =>
      ({ ...area, fluid: { ...region.fluid, bank: 'open', ripple: 0 } })) })
    expect(open.strokes.every(s => !s.path.length)).toBe(true)
  })

  it('draws perpendicular stair treads, alternating shading, a graded ramp and uphill arrows', () => {
    const stairs: PathV2 = { ...base, kind: 'stairs', id: 'stairs', stepCount: 4, railing: false }
    const stair = recordingContext()
    const ascending = vi.spyOn(stair.ctx, 'rotate')
    renderWorldView2D(stair.ctx, { ...empty(), paths: [stairs] }, frame, options)
    expect(stair.strokes.filter(stroke => stroke.path.length === 2).map(stroke => stroke.path)).toEqual(
      [600, 1200, 1800].map(x => [[x, 300], [x, -300]]))
    expect(stair.fills.filter(fill => fill.alpha === 0.20)).toHaveLength(2)
    expect(ascending).toHaveBeenCalledWith(0)
    const ramp = recordingContext()
    const descending = vi.spyOn(ramp.ctx, 'rotate')
    const gradient = vi.spyOn(ramp.ctx, 'createLinearGradient')
    renderWorldView2D(ramp.ctx, { ...empty(), paths: [{ ...stairs, kind: 'ramp', railing: undefined, fromElevationMm: 800, toElevationMm: 0 }] }, frame, options)
    expect(gradient).toHaveBeenCalledWith(0, 0, 2400, 0)
    expect(descending).toHaveBeenCalledWith(Math.PI)
    expect(ramp.strokes.filter(stroke => stroke.path.length === 2)).toHaveLength(4)
  })

  it.each(['stairs', 'ramp'] as const)('commits a snapped %s polyline and picks the visible deck through its bend', kind => {
    const onCreate = vi.fn()
    const { editor, tap, send } = testEditor({ onCreate })
    const centerlineMm = [{ x: 0, y: 0 }, { x: 2500, y: 0 }, { x: 2500, y: 2000 }]
    editor.setTool(kind, { pathWidthMm: 600, snapMm: 250 })
    for (const point of centerlineMm) { tap(point); send('click', point) }
    tap(centerlineMm[2])
    send('click', centerlineMm[2], false, 2)
    expect(onCreate.mock.calls).toEqual([[{ tool: kind, kind: 'path', pathKind: kind, centerlineMm, widthMm: 600 }]])
    editor.dispose()
    const view = { ...empty(), paths: [{ ...base, centerlineMm, id: kind, kind }, { ...base, id: 'road', kind: 'road' as const }] }
    for (const point of [{ x: 500, y: 275 }, { x: 2750, y: -250 }, { x: 2500, y: 1800 }]) {
      expect(hitTestWorldView2D(view, point, 0)).toEqual({ kind: 'path', id: kind })
    }
    expect(hitTestWorldView2D(view, { x: 2500, y: 2020 }, 0)).toBeNull()
    expect(hitTestWorldView2D(view, { x: 2500, y: 2020 }, 20)).toEqual({ kind: 'path', id: kind })
  })
})

describe('Canvas2D heightfield contours', () => {
  const bounds = world().floors[0].boundsMm
  const flat = createEmptyHeightfield(bounds)
  const hill = applyTerrainBrush(flat, { mode: 'raise', centerMm: { x: 3000, y: 3000 }, radiusMm: 2200, strengthMm: 2600 })
  const frame = { centerMm: { x: 3500, y: 2250 }, widthPx: 900, heightPx: 650, zoomPxPerM: 100 }
  const options = { transparentBackground: true, showGrid: false }

  it.each(['slope', 'elevation', 'off'] as const)('keeps GM analysis mode %s out of player drawings', terrainAnalysis => {
    const doc = { ...world(), rooms: [], walls: [], props: [] }
    doc.floors[0].heightfield = hill
    const view = filterWorldForAudience(doc, 'player')
    const baseline = recordingContext(), player = recordingContext(), gm = recordingContext()
    renderWorldView2D(baseline.ctx, view, frame, options)
    renderWorldView2D(player.ctx, view, frame, { ...options, terrainAnalysis, previewOverlay: { terrainDraft: flat } })
    expect(player.fills).toEqual(baseline.fills)
    expect(player.strokes).toEqual(baseline.strokes)
    renderWorldView2D(gm.ctx, filterWorldForAudience(doc, 'gm'), frame, { ...options, terrainAnalysis })
    if (terrainAnalysis === 'off') expect(gm.strokes.length).toBeLessThan(baseline.strokes.length)
    else expect(gm.fills.some(item => item.alpha === 0.68)).toBe(true)
  })

  it('produces no contours for level terrain and keeps zero terrain on the flat rendering path', () => {
    expect(extractContourSegmentsMm(flat)).toEqual([])
    expect(extractContourSegmentsMm({ ...flat, rleMm: [flat.rows * flat.cols, 2000] })).toEqual([])
    const view = { ...filterWorldForAudience(world(), 'gm'), rooms: [], walls: [], props: [] }
    const withoutHeightfield = recordingContext(), withHeightfield = recordingContext()
    renderWorldView2D(withoutHeightfield.ctx, view, frame, options)
    renderWorldView2D(withHeightfield.ctx, { ...view, floor: { ...view.floor, heightfield: flat } }, frame, options)
    expect(withHeightfield.strokes).toEqual(withoutHeightfield.strokes)
    expect(withHeightfield.fills).toEqual(withoutHeightfield.fills)
  })

  it('extracts a single closed loop at each 500 mm interval and marks the 2000 mm index contour', () => {
    const contours = extractContourSegmentsMm(hill)
    expect(extractContourSegmentsMm(hill)).toEqual(contours)
    const levels = [500, 1000, 1500, 2000, 2500]
    expect([...new Set(contours.map(segment => segment.elevationMm))].sort((a, b) => a - b)).toEqual(levels)
    for (const elevationMm of levels) {
      const neighbors = new Map<string, string[]>()
      for (const { a, b, major } of contours.filter(segment => segment.elevationMm === elevationMm)) {
        expect(major).toBe(elevationMm === 2000)
        expect([a.x, a.y, b.x, b.y].every(Number.isInteger)).toBe(true)
        const from = `${a.x},${a.y}`, to = `${b.x},${b.y}`
        expect(from).not.toBe(to)
        neighbors.set(from, [...(neighbors.get(from) ?? []), to])
        neighbors.set(to, [...(neighbors.get(to) ?? []), from])
      }
      expect([...neighbors.values()].every(links => links.length === 2 && links[0] !== links[1])).toBe(true)
      const [start] = neighbors.keys()
      const visited = new Set<string>()
      let current = start, previous: string | undefined
      while (!visited.has(current)) {
        visited.add(current)
        const [a, b] = neighbors.get(current)!
        const next = a === previous ? b : a
        previous = current
        current = next
      }
      expect(current).toBe(start)
      expect(visited.size).toBe(neighbors.size)
    }
  })

  it('resolves a bilinear saddle on opposite sides of its crossing below the floor datum', () => {
    const saddle = { originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols: 2, rows: 2,
      rleMm: encodeHeightfieldRle([-600, -2600, -2600, -600]) }
    expect(extractContourSegmentsMm(saddle, 1000)).toEqual([
      { elevationMm: -2000, major: true, a: { x: 700, y: 0 }, b: { x: 1000, y: 300 } },
      { elevationMm: -2000, major: true, a: { x: 300, y: 1000 }, b: { x: 0, y: 700 } },
      { elevationMm: -1000, major: false, a: { x: 200, y: 0 }, b: { x: 0, y: 200 } },
      { elevationMm: -1000, major: false, a: { x: 1000, y: 800 }, b: { x: 800, y: 1000 } },
    ])
  })

  it.each([
    ['original', '#352b22', '#352b22'], ['handDrawn', '#806b54', '#44362a'],
    ['tea', '#8a6d4d', '#513c2a'], ['lineArt', '#6e685e', '#302e2a'],
  ] as const)('draws tinted relief and contours beneath the room floors in %s', (style, minorInk, majorInk) => {
    const doc = world()
    doc.floors[0].heightfield = hill
    doc.environment.artStyle2D = style
    const { ctx, fills, strokes } = recordingContext()
    const fill = vi.spyOn(ctx, 'fill'), stroke = vi.spyOn(ctx, 'stroke')
    renderWorldView2D(ctx, filterWorldForAudience(doc, 'gm'), frame, options)
    const [minor, major] = strokes
    expect(minor.color).toBe(minorInk)
    expect(major.color).toBe(majorInk)
    expect(major.width).toBeGreaterThan(minor.width)
    expect(major.alpha).toBeGreaterThan(minor.alpha)
    expect(minor.path.length).toBeGreaterThan(4)
    expect(major.path.length).toBeGreaterThan(4)
    expect(fills.some(({ alpha }) => alpha > 0 && alpha <= 0.15)).toBe(true)
    expect(stroke.mock.invocationCallOrder[1]).toBeLessThan(fill.mock.invocationCallOrder[0])
  })
})

describe('Canvas2D terrain sculpting', () => {
  const tool: Tool2D = 'terrain-sculpt'
  const start = { x: 0, y: 0 }, end = { x: 2000, y: 0 }
  const brush: TerrainSculptConfig = { mode: 'raise', radiusMm: 1600, strengthMm: 1000 }

  it('draws a translucent mode-colored brush at the cursor with a world-space radius', () => {
    const { editor, ctx, fills, strokes, send } = testEditor({})
    const arc = vi.spyOn(ctx, 'arc')
    editor.setTool(tool)
    for (const [mode, color] of [['raise', '#dd9735'], ['lower', '#698ebd'], ['smooth', '#77a981'], ['flatten', '#9e7ac4']] as const) {
      editor.setTerrainSculptConfig({ ...brush, mode })
      send('pointermove', start)
      expect(arc).toHaveBeenLastCalledWith(start.x, start.y, brush.radiusMm, 0, Math.PI * 2)
      expect(strokes.at(-1)).toMatchObject({ color, dash: [] })
      expect(strokes.at(-1)?.width).toBeCloseTo(1500 / editor.getViewport().zoomPxPerM)
      expect(fills.at(-1)).toMatchObject({ color, alpha: 0.18 })
    }
    editor.dispose()
  })

  it('mirrors the 3D brush and the slope axis even on a level draft with analysis off', () => {
    const onTerrainPreview = vi.fn()
    const { editor, ctx, doc, strokes, send } = testEditor({ onTerrainPreview })
    const arc = vi.spyOn(ctx, 'arc')
    const draft = createEmptyHeightfield(doc.floors[0].boundsMm)
    editor.setTool(tool)
    editor.setTerrainSculptConfig({ ...brush, mode: 'slope', hardness: 0.5 }, 'off')
    const axis = () => strokes.filter(s => s.color === '#68d9bd' && s.path.length === 2).at(-1)?.path
    editor.setTerrainPreview({ draft, pointMm: end, startMm: start })
    expect(axis()).toEqual([[0, 0], [2000, 0]])
    expect(arc).toHaveBeenCalledWith(2000, 0, 800, 0, Math.PI * 2)
    editor.setTerrainPreview({ draft, pointMm: { x: 1500, y: 500 }, startMm: start })
    expect(axis()).toEqual([[0, 0], [1500, 500]])
    expect(onTerrainPreview).not.toHaveBeenCalled()
    strokes.length = 0
    editor.setTerrainPreview()
    expect(strokes.some(s => s.color === '#68d9bd')).toBe(false)
    send('pointerdown', start)
    send('pointermove', end)
    expect(onTerrainPreview).toHaveBeenLastCalledWith(expect.objectContaining({ startMm: start, pointMm: end }))
    send('pointerup', end)
    editor.setView(filterWorldForAudience(doc, 'player'))
    strokes.length = 0
    editor.setTerrainPreview({ draft, pointMm: end, startMm: start })
    expect(strokes.some(s => s.color === '#68d9bd')).toBe(false)
    editor.dispose()
  })

  it('previews spaced dabs immediately and commits the entire drag as one undo step', () => {
    const onCommitHeightfield = vi.fn<(heightfield: TerrainHeightfieldV2) => void>()
    const { editor, doc, send } = testEditor({ onCommitHeightfield })
    const store = new WorldStore(doc)
    const unsubscribe = store.subscribe(next => editor.setView(filterWorldForAudience(next, 'gm')))
    onCommitHeightfield.mockImplementation(heightfield => { expect(store.setFloorHeightfield(floorId, heightfield)).toBe(true) })
    let preview: TerrainHeightfieldV2 | undefined
    editor.setOverlayDrawers([({ view }) => { preview = view.floor.heightfield }])
    editor.setTool(tool)
    editor.setTerrainSculptConfig(brush)

    send('pointerdown', start)
    const firstDab = preview!
    expect(sampleHeightfieldMm(firstDab, start.x, start.y)).toBe(brush.strengthMm)
    send('pointermove', { x: 200, y: 0 })
    expect(preview).toBe(firstDab)
    send('pointermove', { x: 1000, y: 0 })
    expect(sampleHeightfieldMm(preview!, 1000, 0)).toBeGreaterThan(brush.strengthMm)
    send('pointermove', end)
    const draft = preview!
    expect(sampleHeightfieldMm(draft, end.x, end.y)).toBeGreaterThan(brush.strengthMm)
    expect(store.getSnapshot().floors[0].heightfield).toBeUndefined()
    expect(onCommitHeightfield).not.toHaveBeenCalled()

    send('pointerup', end)
    send('pointerup', end)
    expect(onCommitHeightfield).toHaveBeenCalledExactlyOnceWith(draft)
    expect(store.getSnapshot().floors[0].heightfield).toEqual(draft)
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().floors[0].heightfield).toBeUndefined()
    expect(store.undo()).toBe(false)
    expect(store.redo()).toBe(true)
    expect(store.getSnapshot().floors[0].heightfield).toEqual(draft)
    unsubscribe()
    editor.dispose()
  })

  it.each([undefined, 1200])('flattens the whole drag to its initial brush target (%s)', targetElevationMm => {
    const onCommitHeightfield = vi.fn<(heightfield: TerrainHeightfieldV2) => void>()
    const { editor, doc, send } = testEditor({ onCommitHeightfield })
    const grid = createEmptyHeightfield(doc.floors[0].boundsMm)
    const ramp = Float64Array.from({ length: grid.cols * grid.rows }, (_, i) => (i % grid.cols) * 300)
    const heightfield = { ...grid, rleMm: encodeHeightfieldRle(ramp) }
    doc.floors[0].heightfield = heightfield
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setTool(tool)
    editor.setTerrainSculptConfig({ mode: 'flatten', radiusMm: 1100, strengthMm: 2000, targetElevationMm })
    send('pointerdown', start)
    send('pointermove', end)
    send('pointerup', end)
    expect(onCommitHeightfield).toHaveBeenCalledOnce()
    expect(sampleHeightfieldMm(onCommitHeightfield.mock.calls[0][0], end.x, end.y)).toBe(
      targetElevationMm ?? sampleHeightfieldMm(heightfield, start.x, start.y))
    editor.dispose()
  })

  it('discards an active draft on Escape and disables sculpting in player view', () => {
    const onCommitHeightfield = vi.fn()
    const { editor, doc, host, strokes, send, tap, capture } = testEditor({ onCommitHeightfield }, 1)
    let preview: TerrainHeightfieldV2 | undefined
    editor.setOverlayDrawers([({ view }) => { preview = view.floor.heightfield }])
    editor.setTool(tool)
    editor.setTerrainSculptConfig(brush)
    send('pointerdown', start)
    expect(preview).toBeDefined()
    host!.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }))
    expect(preview).toBeUndefined()
    expect(capture.size).toBe(0)
    send('pointerup', end)
    send('pointerdown', start)
    editor.setView(filterWorldForAudience(doc, 'player'))
    send('pointerup', end)
    strokes.length = 0
    tap(start)
    expect(strokes.some(stroke => stroke.color === '#dd9735')).toBe(false)
    expect(onCommitHeightfield).not.toHaveBeenCalled()
    editor.dispose()
  })

  it('cancels the sculpt draft when a second finger starts a pinch', () => {
    const onCommitHeightfield = vi.fn()
    const { editor, strokes, touch, capture } = testEditor({ onCommitHeightfield })
    let preview: TerrainHeightfieldV2 | undefined
    editor.setOverlayDrawers([({ view }) => { preview = view.floor.heightfield }])
    editor.setTool(tool)
    editor.setTerrainSculptConfig(brush)
    const a = worldMmToScreen(start, editor.getViewport()), b = worldMmToScreen(end, editor.getViewport())
    touch('pointerdown', 7, a)
    expect(preview).toBeDefined()
    strokes.length = 0
    touch('pointerdown', 8, b)
    expect(preview).toBeUndefined()
    expect(strokes.some(stroke => stroke.color === '#dd9735')).toBe(false)
    touch('pointerup', 8, b)
    touch('pointermove', 7, b)
    touch('pointerup', 7, b)
    expect(onCommitHeightfield).not.toHaveBeenCalled()
    expect(capture.size).toBe(0)
    touch('pointerdown', 9, a)
    touch('pointerup', 9, a)
    expect(onCommitHeightfield).toHaveBeenCalledOnce()
    editor.dispose()
  })
})

describe('Canvas2D selection gestures', () => {
  it.each(['pointerup', 'pointercancel', 'lostpointercapture'])('cancels the single-finger draft and waits for all contacts after %s', end => {
    const onCreate = vi.fn()
    const { editor, touch, capture } = testEditor({ onCreate })
    editor.setTool('wall')
    const a = { x: 240, y: 200 }, b = { x: 360, y: 220 }, moved = { x: 430, y: 250 }
    touch('pointerdown', 7, { x: 100, y: 180 })
    touch('pointermove', 7, a)
    const start = editor.getViewport()
    touch('pointerdown', 8, b)
    expect([...capture]).toEqual([7, 8])
    touch('pointermove', 8, moved)
    expect(editor.getViewport()).toEqual(computePinchViewport(start, a, b, a, moved, 8, 260))
    touch(end, 7, a)
    const released = editor.getViewport()
    touch('pointermove', 8, a)
    touch('pointerdown', 9, b)
    touch('pointermove', 9, moved)
    touch('pointerup', 8, a)
    touch('pointerup', 9, moved)
    expect(editor.getViewport()).toEqual(released)
    expect(capture.size).toBe(0)
    expect(onCreate).not.toHaveBeenCalled()
    touch('pointerdown', 10, a)
    touch('pointerup', 10, b)
    expect(onCreate).toHaveBeenCalledOnce()
    editor.dispose()
  })

  it('pans from an unselected prop without changing the selection or placing a stamp', () => {
    const onSelect = vi.fn(), onMoveProp = vi.fn(), onCreate = vi.fn()
    const { editor, doc, send, tap } = testEditor({ onSelect, onMoveProp, onCreate })
    const start = doc.props[0].positionMm
    const end = { x: start.x + 800, y: start.y + 600 }
    editor.setSelected(lamp)
    for (const tool of ['select', 'prop'] as const) {
      editor.setTool(tool)
      const before = editor.getViewport().centerMm
      send('pointerdown', start)
      send('pointermove', end)
      send('pointerup', start)
      expect(editor.getViewport().centerMm).not.toEqual(before)
      expect(onSelect).not.toHaveBeenCalled()
      expect(onMoveProp).not.toHaveBeenCalled()
      expect(onCreate).not.toHaveBeenCalled()
    }
    editor.setTool('select')
    tap(start)
    expect(onSelect).toHaveBeenCalledWith(table)
    editor.dispose()
  })

  it('toggles individual hits and unions a reverse marquee dragged from room background', () => {
    const onSelectionChange = vi.fn()
    const { editor, ctx, doc, send, tap } = testEditor({ onSelectionChange })
    editor.setSelected(table)
    tap(doc.lights[0].positionMm, true)
    expect(onSelectionChange).toHaveBeenLastCalledWith([table, lamp])
    editor.setOptions({ selectedId: lamp.id })
    tap(doc.lights[0].positionMm, true)
    expect(onSelectionChange).toHaveBeenLastCalledWith([table])
    const start = { x: 3350, y: 3250 }, end = { x: 2450, y: 1850 }
    const stroke = vi.spyOn(ctx, 'strokeRect')
    send('pointerdown', start, true, 1, false, true)
    send('pointermove', end, true)
    expect(stroke).toHaveBeenCalledWith(end.x, end.y, 900, 1400)
    expect(onSelectionChange).toHaveBeenCalledTimes(2)
    send('pointerup', end, true)
    expect(onSelectionChange).toHaveBeenLastCalledWith([table, lamp, memo])
    send('pointerdown', start, false, 1, false, true)
    send('pointerup', end)
    expect(onSelectionChange).toHaveBeenLastCalledWith([lamp, memo])
    tap(start)
    expect(onSelectionChange).toHaveBeenLastCalledWith([{ kind: 'room', id: 'hall' }])
    editor.dispose()
  })

  it('previews all three kinds from a selected light and commits one delta, preserving single-prop dragging', () => {
    const onBatchMove = vi.fn(), onMoveProp = vi.fn()
    const { editor, ctx, doc, send } = testEditor({ onBatchMove, onMoveProp })
    editor.setSelectedItems([table, lamp, memo, lamp])
    const start = doc.lights[0].positionMm, end = { x: 2850, y: 2350 }
    send('pointerdown', start)
    const translates = vi.spyOn(ctx, 'translate'), arcs = vi.spyOn(ctx, 'arc'), text = vi.spyOn(ctx, 'fillText')
    send('pointermove', end)
    expect(translates).toHaveBeenCalledWith(1250, 1350)
    expect(arcs.mock.calls.some(([x, y]) => x === end.x && y === end.y)).toBe(true)
    expect(text.mock.calls.some(([label, x]) => label === 'Memo' && x === 3250)).toBe(true)
    expect(doc.props[0].positionMm).toEqual({ x: 1000, y: 1000 })
    expect(onBatchMove).not.toHaveBeenCalled()
    send('pointerup', end)
    expect(onBatchMove.mock.calls).toEqual([[[table, lamp, memo], { x: 250, y: 350 }]])
    expect(onMoveProp).not.toHaveBeenCalled()
    editor.setSelectedId(table.id)
    send('pointerdown', doc.props[0].positionMm)
    send('pointerup', { x: 1300, y: 1200 })
    expect(onMoveProp.mock.calls).toEqual([[table.id, { x: 1300, y: 1200 }]])
    editor.setSelected(memo)
    send('pointerdown', doc.notes[0].positionMm)
    send('pointerup', { x: 3100, y: 3200 })
    expect(onBatchMove).toHaveBeenLastCalledWith([memo], { x: 100, y: 200 })
    editor.dispose()
  })

  it('cancels an in-flight group on audience change and disposes the context-menu listener', () => {
    const onBatchMove = vi.fn(), onContextMenu = vi.fn(), onSelectionChange = vi.fn()
    const { editor, doc, send } = testEditor({ onBatchMove, onContextMenu, onSelectionChange })
    const worldMm = doc.props[0].positionMm
    editor.setSelectedItems([table, memo])
    send('pointerdown', worldMm)
    send('pointermove', { x: 1400, y: 1500 })
    doc.privacyMasks.push({ id: 'cover', floorId, polygonMm: rectangle(500, 500, 1800, 1800), preservePublicRooms: false })
    editor.setView(filterWorldForAudience(doc, 'player'))
    send('pointerup', { x: 1400, y: 1500 })
    expect(onBatchMove).not.toHaveBeenCalled()
    expect(onSelectionChange).toHaveBeenLastCalledWith([])
    const event = send('contextmenu', worldMm)
    expect(event.defaultPrevented).toBe(true)
    expect(onContextMenu).toHaveBeenCalledWith({ clientX: event.clientX, clientY: event.clientY,
      worldMm, hit: { kind: 'privacyMask', id: 'mask:0' }, hits: [{ kind: 'privacyMask', id: 'mask:0' }] })
    editor.dispose()
    expect(send('contextmenu', worldMm).defaultPrevented).toBe(false)
    expect(onContextMenu).toHaveBeenCalledTimes(1)
  })
})

describe('Canvas2D GM workspace layers and sightlines', () => {
  const frame = { centerMm: { x: 3500, y: 2200 }, widthPx: 900, heightPx: 650, zoomPxPerM: 100 }
  const options = { transparentBackground: true, showGrid: false }

  it('omits every hidden layer member from GM drawing, picking, snapping and marquees while players retain public hits', () => {
    const doc = selectionWorld()
    doc.layers = [{ id: 'prep', name: 'Prep', visible: false, locked: false, order: 0 }]
    doc.terrainAreas = [{ id: 'mud', floorId, kind: 'ground', polygonMm: rectangle(-900, -900, -100, -100),
      elevationMm: 0, priority: 1, material: 'ground-loam', visibility: 'public' }]
    doc.paths = [{ id: 'trail', floorId, kind: 'road', centerlineMm: [{ x: -700, y: 4500 }, { x: 1000, y: 4500 }],
      elevationMm: 0, widthMm: 120, material: 'path-gravel', visibility: 'public' }]
    doc.props[0].sightlineSegmentsMm = [[{ x: 0, y: 0 }, { x: 100, y: 0 }]]
    for (const key of ['rooms', 'walls', 'terrainAreas', 'paths', 'props', 'lights', 'notes'] as const) {
      for (const entity of doc[key]) entity.layerId = 'prep'
    }
    const gm = filterWorldForAudience(doc, 'gm'), player = filterWorldForAudience(doc, 'player')
    const points = [
      [doc.props[0].positionMm, table], [doc.lights[0].positionMm, lamp], [doc.notes[0].positionMm, memo],
      [{ x: 600, y: 3500 }, { kind: 'room', id: 'hall' }], [{ x: 4000, y: 2100 }, { kind: 'wall', id: 'partition' }],
      [{ x: 4000, y: 900 }, { kind: 'opening', id: 'door', wallId: 'partition' }],
      [{ x: -500, y: -500 }, { kind: 'terrainArea', id: 'mud' }], [{ x: 0, y: 4500 }, { kind: 'path', id: 'trail' }],
    ] as const
    for (const [point, expected] of points) {
      expect(hitTestWorldView2D(gm, point, 0)).toBeNull()
      expect(hitTestWorldView2D(player, point, 0)).toEqual(expected)
    }
    expect(findClosestWallSnap(gm, { x: 4000, y: 900 })).toBeNull()
    expect(hitTestRectWorldView2D(gm, gm.boundsMm)).toEqual([])
    expect(hitTestRectWorldView2D(player, player.boundsMm)).toEqual([table, lamp, memo])
    const hidden = recordingContext(), empty = recordingContext()
    renderWorldView2D(hidden.ctx, gm, frame, { ...options, showSightlines: true, selectedItems: [table, lamp, memo] })
    renderWorldView2D(empty.ctx, { ...gm, rooms: [], walls: [], terrainAreas: [], paths: [], props: [], lights: [], notes: [] }, frame, options)
    expect(hidden.strokes).toEqual(empty.strokes)
    expect(hidden.fills).toEqual(empty.fills)
    expect(hidden.labels).toEqual([])
  })

  it('includes public members of a hidden workspace layer in raster exports for either audience', async () => {
    const doc = selectionWorld()
    doc.layers = [{ id: 'prep', name: 'Prep', visible: false, locked: false, order: 0 }]
    doc.notes[0].layerId = 'prep'
    doc.rooms = []
    doc.walls = []
    doc.props = []
    doc.lights = []
    const { ctx, labels } = recordingContext()
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) })
    try {
      for (const audience of ['gm', 'player'] as const) {
        labels.length = 0
        await renderWorldView2DToCanvas(filterWorldForAudience(doc, audience), { ...options, pixelPerMeter: 100 })
        expect(labels).toEqual(['Memo'])
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps locked anchors selectable and previews and moves only unlocked members of a group', () => {
    const onBatchMove = vi.fn(), onMoveProp = vi.fn(), onSelect = vi.fn()
    const { editor, ctx, doc, send } = testEditor({ onBatchMove, onMoveProp, onSelect })
    doc.layers = [{ id: 'fixed', name: 'Fixed', visible: true, locked: true, order: 1 }]
    doc.props[0].layerId = 'fixed'
    editor.setView(filterWorldForAudience(doc, 'gm'))
    send('pointerdown', doc.props[0].positionMm)
    send('pointerup', { x: 1400, y: 1100 })
    expect(onSelect).not.toHaveBeenCalled()
    send('pointerdown', doc.props[0].positionMm)
    send('pointerup', doc.props[0].positionMm)
    expect(onSelect).toHaveBeenCalledWith(table)
    expect(onMoveProp).not.toHaveBeenCalled()
    expect(onBatchMove).not.toHaveBeenCalled()
    editor.setSelectedItems([table, lamp, memo])
    send('pointerdown', doc.lights[0].positionMm)
    const translate = vi.spyOn(ctx, 'translate')
    send('pointermove', { x: 2850, y: 2350 })
    expect(translate).toHaveBeenCalledWith(1000, 1000)
    expect(translate).not.toHaveBeenCalledWith(1250, 1350)
    send('pointerup', { x: 2850, y: 2350 })
    expect(onBatchMove.mock.calls).toEqual([[[lamp, memo], { x: 250, y: 350 }]])
    send('pointerdown', doc.lights[0].positionMm)
    doc.lights[0].layerId = 'fixed'
    editor.setView(filterWorldForAudience(doc, 'gm'))
    send('pointerup', { x: 2850, y: 2350 })
    expect(onBatchMove).toHaveBeenCalledTimes(1)
    editor.dispose()
  })

  it('draws dashed world-space blockers and both endpoint handles for a selected prop or a GM overlay', () => {
    const doc = selectionWorld()
    Object.assign(doc.props[0], { rotationDeg: 90, sightlineSegmentsMm: [[{ x: -100, y: 50 }, { x: 150, y: -25 }]] })
    doc.props.push(prop('screen', { x: 3000, y: 1000 }, { rotationDeg: 0,
      sightlineSegmentsMm: [[{ x: -50, y: 0 }, { x: 50, y: 0 }]] }))
    const paths = [[[900, 800], [1050, 1300]], [[2950, 1000], [3050, 1000]]]
    const gm = filterWorldForAudience(doc, 'gm'), player = filterWorldForAudience(doc, 'player')
    for (const [view, selectedId, showSightlines, expected] of [
      [gm, null, false, false], [gm, table.id, false, true], [gm, null, true, true], [player, table.id, true, false],
    ] as const) {
      const { ctx, strokes } = recordingContext()
      const arc = vi.spyOn(ctx, 'arc')
      renderWorldView2D(ctx, view, frame, { ...options, selectedId, showSightlines })
      for (const path of paths) {
        const blocker = expect.objectContaining({ path, dash: [60, 40] })
        if (expected) {
          expect(strokes).toContainEqual(blocker)
          for (const [x, y] of path) expect(arc).toHaveBeenCalledWith(x, y, 30, 0, 2 * Math.PI)
        } else expect(strokes).not.toContainEqual(blocker)
      }
    }
  })

  it('previews the dragged segment, inverts position, rotation and scale, and cancels stale or locked edits', () => {
    const onAddPropSightline = vi.fn(), onMoveProp = vi.fn()
    const { editor, doc, strokes, send, tap } = testEditor({ onAddPropSightline, onMoveProp })
    const start = { x: 900, y: 800 }, end = { x: 1050, y: 1300 }
    doc.props[0].rotationDeg = 90
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setSightlineEditPropId(table.id)
    tap(start)
    send('pointerdown', start)
    strokes.length = 0
    send('pointermove', end)
    expect(strokes).toContainEqual(expect.objectContaining({ path: [[900, 800], [1050, 1300]], dash: [expect.any(Number), expect.any(Number)] }))
    expect(onAddPropSightline).not.toHaveBeenCalled()
    send('pointerup', end)
    expect(onAddPropSightline.mock.calls).toEqual([[table.id, [{ x: -100, y: 50 }, { x: 150, y: -25 }]]])
    send('pointerdown', start)
    doc.props[0].rotationDeg = 45
    editor.setView(filterWorldForAudience(doc, 'gm'))
    send('pointerup', end)
    send('pointerdown', start)
    doc.layers = [{ id: 'fixed', name: 'Fixed', visible: true, locked: true, order: 1 }]
    doc.props[0].layerId = 'fixed'
    editor.setView(filterWorldForAudience(doc, 'gm'))
    send('pointerup', end)
    editor.setSightlineEditPropId(table.id)
    send('pointerdown', start)
    send('pointerup', end)
    editor.setView(filterWorldForAudience(doc, 'player'))
    editor.setSightlineEditPropId(table.id)
    send('pointerdown', start)
    send('pointerup', end)
    expect(onAddPropSightline).toHaveBeenCalledTimes(1)
    expect(onMoveProp).not.toHaveBeenCalled()
    doc.layers[0].locked = false
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setSightlineEditPropId(table.id)
    editor.setSightlineEditPropId(null)
    editor.setSelected(table)
    send('pointerdown', doc.props[0].positionMm)
    send('pointerup', { x: 1250, y: 1200 })
    expect(onMoveProp).toHaveBeenCalledWith(table.id, { x: 1250, y: 1200 })
    editor.dispose()
  })

  it('uses mirrored local coordinates and cancels a drag when its mirror changes', () => {
    const onAddPropSightline = vi.fn()
    const { editor, doc, send, strokes } = testEditor({ onAddPropSightline })
    const start = { x: 900, y: 800 }, end = { x: 1050, y: 1300 }
    const item = doc.props[0]
    item.rotationDeg = 90
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setSightlineEditPropId(table.id)
    send('pointerdown', start)
    item.mirrored = true
    editor.setView(filterWorldForAudience(doc, 'gm'))
    send('pointerup', end)
    expect(onAddPropSightline).not.toHaveBeenCalled()

    send('pointerdown', start)
    send('pointerup', end)
    const local = [{ x: -100, y: -50 }, { x: 150, y: 25 }]
    expect(onAddPropSightline).toHaveBeenCalledExactlyOnceWith(table.id, local)
    item.sightlineSegmentsMm = [[local[0], local[1]]]
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setSelected(table)
    expect(strokes).toContainEqual(expect.objectContaining({ path: [[900, 800], [1050, 1300]] }))
    editor.dispose()
  })
})

describe('Canvas2D building details', () => {
  const frame = { centerMm: { x: 4300, y: 4000 }, zoomPxPerM: 100, widthPx: 860, heightPx: 800 }
  const options = { showGrid: false, transparentBackground: true }
  function decoratedTower() {
    const initial = world()
    const store = new WorldStore({ ...initial, buildings: [], rooms: [], walls: [], props: [], lights: [], notes: [], paths: [], privacyMasks: [] })
    const tower = store.addRoundTower({ floorId, centerMm: { x: 4100, y: 3900 }, radiusMm: 2480 })!
    store.updateRoom(tower.roomId, { purpose: 'district-exterior' })
    store.updateBuildingProfile(tower.buildingId, { attachments: { towerPennant: true, pennantColor: '#ac8426' } })
    store.setBuildingFaceOverride(tower.buildingId, 0, { tint: '#2b5e88', facadeStyle: 'half-timber' }, tower.roomId)
    store.upsertBuildingAttachmentOverride(tower.buildingId, { id: 'ivy-test', kind: 'ivy', edgeIndex: 5, alongRatio: .5, color: '#928f15' }, tower.roomId)
    return { store, tower }
  }

  it('draws round roof courses, per-face overrides and the shared attachment layout after both transforms', () => {
    const { store, tower } = decoratedTower()
    expect(store.rotateRooms([tower.roomId], 31)).toBe(true)
    expect(store.flipRooms([tower.roomId], 'x')).toBe(true)
    const view = filterWorldForAudience(store.getSnapshot(), 'gm', floorId)
    const plan = layoutBuildingDetails(view, view.rooms[0], view.buildings[0])
    expect(plan.faces.find(face => face.override?.tint === '#2b5e88')?.edgeIndex).toBe(14)
    const roofFlag = plan.attachments.find(item => item.kind === 'pennant')!
    const { ctx, fills, strokes } = recordingContext()
    const arc = vi.spyOn(ctx, 'arc')
    renderWorldView2D(ctx, view, frame, options)
    expect(fills.map(fill => fill.color)).toEqual(expect.arrayContaining(['#ac8426', '#928f15']))
    expect(strokes.some(stroke => stroke.color === '#2b5e88')).toBe(true)
    expect(arc).toHaveBeenCalledWith(roofFlag.positionMm.x, roofFlag.positionMm.y, 66, 0, 2 * Math.PI)
    expect(arc.mock.calls.filter(([x, y]) => x === 4100 && y === 3900).length).toBeGreaterThan(12)

    const tactical = recordingContext()
    renderWorldView2D(tactical.ctx, view, frame, { ...options, showBuildingRoofs: true, tacticalContrast: true })
    expect(tactical.fills.some(fill => ['#ac8426', '#928f15'].includes(String(fill.color)))).toBe(false)
    expect(tactical.strokes.some(stroke => stroke.color === '#2b5e88')).toBe(false)
  })

  it('translates the circular roof, wall spans and pinned pieces in a plan draft', () => {
    const { store, tower } = decoratedTower()
    store.upsertBuildingAttachmentOverride(tower.buildingId, { id: 'auto:pennant', kind: 'pennant', positionMm: { x: 3980, y: 4050 } })
    const view = filterWorldForAudience(store.getSnapshot(), 'gm', floorId)
    const room = view.rooms[0]
    const delta = { x: 1250, y: -750 }
    const move = ({ x, y }: PointMm) => ({ x: x + delta.x, y: y + delta.y })
    const preview = previewBuildingPlan2D(view, room, room.polygonMm.map(move), delta)
    const plan = getBuildingDetails2D(preview, preview.rooms[0])!
    expect(preview.rooms[0].tower?.centerMm).toEqual(move(room.tower!.centerMm))
    expect(plan.faces[0].spans[0].wallId).toBe(view.walls[0].id)
    expect(plan.attachments.find(item => item.id === 'auto:pennant')?.positionMm).toEqual(move({ x: 3980, y: 4050 }))
    expect(view.rooms[0].tower?.centerMm).toEqual({ x: 4100, y: 3900 })
  })

  it('keeps hidden and removed detailing out of player rasters and matches the plan render', async () => {
    const { store, tower } = decoratedTower()
    const privateRoom = store.addRoom({ floorId, polygonMm: rectangle(600, 600, 2600, 2800), visibility: 'gm' })!
    store.updateRoom(privateRoom.roomId, { purpose: 'district-exterior' })
    store.setBuildingFaceOverride(privateRoom.buildingId, 0, { tint: '#998322' })
    const view = filterWorldForAudience(store.getSnapshot(), 'player', floorId)
    const output = recordingContext()
    let firstCanvas = true
    vi.stubGlobal('document', { createElement: () => {
      const ctx = firstCanvas ? output.ctx : null
      firstCanvas = false
      return { getContext: () => ctx }
    } })
    try {
      await renderWorldView2DToCanvas(view, { ...options, boundsMm: { x: 0, y: 0, width: 8600, height: 8000 }, pixelPerMeter: 100 })
      const preview = recordingContext()
      renderWorldView2D(preview.ctx, view, frame, options)
      expect(output.fills).toEqual(preview.fills)
      expect(output.strokes).toEqual(preview.strokes)
      expect(output.strokes.some(stroke => stroke.color === '#998322')).toBe(false)
      expect(output.fills.some(fill => fill.color === '#928f15')).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
    expect(store.deleteBuildingAttachmentOverride(tower.buildingId, 'ivy-test')).toBe(true)
    const removed = recordingContext()
    renderWorldView2D(removed.ctx, filterWorldForAudience(store.getSnapshot(), 'player'), frame, options)
    expect(removed.fills.some(fill => fill.color === '#928f15')).toBe(false)
  })
})

describe('Canvas2D privacy composition', () => {
  it('raises the reference above room floors for the host only, then restores its saved placement', () => {
    const doc = world()
    const asset = { id: 'trace', mimeType: 'image/png' as const, dataUrl: 'data:image/png;base64,AQID' }
    doc.assets[asset.id] = asset
    doc.floors[0].underlay = { assetId: asset.id, boundsMm: doc.floors[0].boundsMm, opacity: 0.2, visibility: 'gm' }
    const image = {} as HTMLImageElement
    const cache: TextureCache2D = { get: vi.fn(a => a?.id === asset.id ? image : undefined), preload: vi.fn() }
    const frame = { centerMm: { x: 3500, y: 2200 }, widthPx: 900, heightPx: 650, zoomPxPerM: 100 }
    const saved = structuredClone(doc.floors[0].underlay)
    for (const [audience, traceOverlay] of [['gm', true], ['gm', false], ['player', true]] as const) {
      const { ctx, fills } = recordingContext()
      const draws: { opacity: number; priorFills: number }[] = []
      ctx.drawImage = () => { draws.push({ opacity: ctx.globalAlpha, priorFills: fills.length }) }
      renderWorldView2D(ctx, filterWorldForAudience(doc, audience), frame,
        { transparentBackground: true, showGrid: false, traceOverlay }, cache)
      expect(draws).toEqual(audience === 'player' ? [] : traceOverlay
        ? [{ opacity: 0.65, priorFills: doc.rooms.length }] : [{ opacity: 0.2, priorFills: 0 }])
    }
    expect(doc.floors[0].underlay).toEqual(saved)
  })

  it('draws published signs only on the filtered floor and respects wordless mode and cropping', () => {
    const doc = world()
    doc.rooms[0].mapLabel = { name: '余烬酒馆' }
    doc.rooms[1].mapLabel = { name: '密室招牌' }
    const view = filterWorldForAudience(doc, 'player')
    const frame = { centerMm: { x: 3500, y: 2200 }, widthPx: 900, heightPx: 650, zoomPxPerM: 100 }
    for (const labelMode of ['auto', 'full', 'none'] as const) {
      const { ctx, labels } = recordingContext()
      renderWorldView2D(ctx, view, frame, { labelMode })
      expect(labels).toEqual(labelMode === 'none' ? [] : ['余烬酒馆'])
    }
    const crop = recordingContext()
    renderWorldView2D(crop.ctx, { ...view, boundsMm: { x: 2500, y: 0, width: 4000, height: 4000 } }, frame, { labelMode: 'full' })
    expect(crop.labels).toEqual([])
  })

  it('uses opaque cover, solid floors and distinct visible door and grid symbols in tactical images', () => {
    const doc = world()
    doc.environment.timeOfDay = 'night'
    doc.walls[0].openings = doc.walls[0].openings.filter(item => item.secret)
    doc.walls.push({ ...doc.walls[0], id: 'exterior', startMm: { x: 0, y: 0 }, endMm: { x: 4000, y: 0 }, roomIds: ['hall'],
      openings: [{ ...opening('door', 900), wallId: 'exterior' }, { ...opening('window', 1900), wallId: 'exterior', kind: 'window' }] })
    doc.privacyMasks = [{ id: 'cover', floorId, polygonMm: rectangle(4300, 300, 6500, 3200), preservePublicRooms: false }]
    const player = filterWorldForAudience(doc, 'player')
    expect(getPlayerEntrances2D(player)).toEqual([{ id: 'door', positionMm: { x: 900, y: 0 } }])
    const frame = { centerMm: { x: 3500, y: 2200 }, widthPx: 900, heightPx: 650, zoomPxPerM: 100 }
    const { ctx, fills, labels, strokes } = recordingContext()
    renderWorldView2D(ctx, player, frame, { tacticalContrast: true, entranceOpeningId: 'door' })
    expect(labels).toEqual(['入口'])
    expect(fills).toContainEqual({ color: '#14161a', alpha: 1, composite: 'source-over', rule: 'evenodd' })
    expect(fills.map(fill => fill.color)).toEqual(expect.arrayContaining(['#ffda76', '#a7dce9', '#27363e']))
    expect(fills.map(fill => fill.color)).not.toContain('rgba(23, 40, 82, 0.34)')
    expect(strokes.some(stroke => stroke.color === '#526778' && stroke.width > 10 && stroke.alpha > 0.4)).toBe(true)
    const hidden = recordingContext()
    renderWorldView2D(hidden.ctx, player, frame, { tacticalContrast: true, entranceOpeningId: 'secret-door', selectedId: 'vault' })
    expect(hidden.labels).toEqual([])
  })

  it.each(['original', 'lineArt'] as const)('draws the tracing image behind the map at the given opacity in %s', style => {
    const doc = world()
    doc.environment.artStyle2D = style
    const asset = { id: 'tracing', mimeType: 'image/png' as const, dataUrl: 'data:image/png;base64,AQID' }
    doc.assets[asset.id] = asset
    const underlay = { assetId: asset.id, opacity: 0.37, boundsMm: { x: 100, y: 220, width: 5000, height: 3000 } }
    const image = {} as HTMLImageElement
    const cache: TextureCache2D = { get: vi.fn(a => a?.dataUrl === asset.dataUrl ? image : undefined), preload: vi.fn() }
    for (const [audience, visibility] of [['gm', undefined], ['player', undefined], ['player', 'gm'], ['player', 'public']] as const) {
      doc.floors[0].underlay = { ...underlay, visibility }
      const view = filterWorldForAudience(doc, audience)
      const { ctx, fills } = recordingContext()
      const draw = vi.fn(() => {
        expect(ctx.globalAlpha).toBe(underlay.opacity)
        expect(fills).toHaveLength(0)
      })
      ctx.drawImage = draw
      vi.mocked(cache.get).mockClear()
      renderWorldView2D(ctx, view, { centerMm: { x: 3500, y: 2200 }, widthPx: 900, heightPx: 650, zoomPxPerM: 100 },
        { transparentBackground: true, showGrid: false }, cache)
      if (audience === 'gm' || visibility === 'public') {
        expect(cache.get).toHaveBeenCalledWith(asset)
        expect(draw.mock.calls).toEqual([[image, 100, 220, 5000, 3000]])
      } else {
        expect(cache.get).not.toHaveBeenCalledWith(asset)
        expect(draw).not.toHaveBeenCalled()
      }
      expect(fills.length).toBeGreaterThan(0)
      expect(fills[0].alpha).toBe(1)
    }
  })

  it('renders the secret marker only for GMs, including after a secret door is revealed', () => {
    const doc = world()
    doc.walls[0].openings[1].revealed = true
    for (const audience of ['gm', 'player'] as const) {
      const view = filterWorldForAudience(doc, audience)
      const { ctx, labels } = recordingContext()
      const frame = { centerMm: { x: 3500, y: 2250 }, widthPx: 900, heightPx: 650, zoomPxPerM: 100 }
      renderWorldView2D(ctx, view, frame, { transparentBackground: true, showGrid: false, selectedId: 'vault' })
      expect(labels).toEqual(audience === 'gm' ? ['S', '秘密房间'] : [])
    }
  })

  it('lays down solid even-odd player masks after lighting and hides annotations anchored under them', () => {
    const doc = world()
    doc.environment.timeOfDay = 'night'
    doc.privacyMasks = [{ id: 'cover', floorId, polygonMm: rectangle(-750, -750, 7500, 5000), preservePublicRooms: true }]
    doc.lights = [{ id: 'lamp', floorId, positionMm: { x: 1000, y: 1000 }, elevationMm: 0, color: '#e8b266',
      radiusMm: 1800, intensity: 1, visibility: 'public' }]
    doc.notes = [
      { id: 'visible-note', floorId, positionMm: { x: 1000, y: 1000 }, text: 'Hall', kind: 'note', visibility: 'public' },
      { id: 'masked-note', floorId, positionMm: { x: 5000, y: 1000 }, text: 'Vault', kind: 'note', visibility: 'public' },
      { id: 'gm-note', floorId, positionMm: { x: 1000, y: 1000 }, text: 'Secret', kind: 'note', visibility: 'gm' },
    ]
    const view = filterWorldForAudience(doc, 'player')
    const { ctx, fills, labels } = recordingContext()
    const frame = { centerMm: { x: 3500, y: 2250 }, widthPx: 900, heightPx: 650, zoomPxPerM: 100 }
    renderWorldView2D(ctx, view, frame, { transparentBackground: true, showGrid: false, showClearanceHints: true,
      clearanceWarnings: [{ positionMm: { x: 5000, y: 1000 }, measuredMm: 250, requiredMm: 950, reason: 'Hidden passage' }] })
    const tint = fills.findIndex(fill => fill.color === 'rgba(23, 40, 82, 0.34)' && fill.composite === 'source-atop')
    expect(tint).toBeGreaterThanOrEqual(0)
    const mask = fills.findIndex(fill => fill.color === '#14161a')
    expect(mask).toBeGreaterThan(tint)
    expect(fills[mask]).toEqual({ color: '#14161a', alpha: 1, composite: 'source-over', rule: 'evenodd' })
    expect(labels).toEqual(['Hall'])
    expect(view.privacyMasks[0].holesMm).toHaveLength(1)
  })
})

describe('Canvas2D drawing gestures', () => {
  const corners = rectangle(500, 500, 3500, 2500)

  it.each(['start', 'double-click', 'Enter'] as const)('finishes a room polygon with %s after removing a misplaced vertex', finish => {
    const onCreate = vi.fn()
    const { editor, click, key } = testEditor({ onCreate }, 1)
    editor.setTool('room', { shapeMode: 'polygon', snapMm: 0 })
    click(corners[0])
    click({ x: 800, y: 1800 })
    key('Backspace')
    for (const p of corners.slice(1)) click(p)
    expect(onCreate).not.toHaveBeenCalled()
    if (finish === 'start') click(corners[0])
    else if (finish === 'double-click') click(corners[3], false, 2)
    else key('Enter')
    expect(onCreate.mock.calls).toEqual([[{ tool: 'room', polygonMm: corners }]])
    editor.dispose()
  })

  it('rejects a crossed room outline and starts a fresh polygon after Escape', () => {
    const onCreate = vi.fn()
    const { editor, click, key } = testEditor({ onCreate }, 1)
    editor.setTool('room', { shapeMode: 'polygon' })
    for (const i of [0, 2, 1, 3]) click(corners[i])
    key('Enter')
    expect(onCreate).not.toHaveBeenCalled()
    key('Escape')
    for (const p of corners) click(p)
    key('Escape')
    key('Enter')
    expect(onCreate).not.toHaveBeenCalled()
    for (const p of corners.slice(1)) click(p)
    key('Enter')
    expect(onCreate.mock.calls).toEqual([[{ tool: 'room', polygonMm: corners.slice(1) }]])
    editor.dispose()
  })

  it('keeps placed vertices when switching the snap mode and when pinching', () => {
    const onPointDraftChange = vi.fn(), onCreate = vi.fn()
    const { editor, click, touch } = testEditor({ onPointDraftChange, onCreate }, 1)
    editor.setTool('room', { shapeMode: 'polygon', snapMode: 'free' })
    click(corners[0])
    click(corners[1])
    editor.setTool('room', { shapeMode: 'polygon', snapMode: 'grid', snapMm: 500 })
    touch('pointerdown', 1, { x: 420, y: 320 })
    touch('pointerdown', 2, { x: 480, y: 380 })
    touch('pointermove', 2, { x: 500, y: 390 })
    touch('pointerup', 1, { x: 420, y: 320 })
    touch('pointerup', 2, { x: 500, y: 390 })
    expect(onPointDraftChange).toHaveBeenLastCalledWith({ pointCount: 2, canFinish: false, canRedo: false })
    click(corners[2])
    expect(onPointDraftChange).toHaveBeenLastCalledWith({ pointCount: 3, canFinish: true, canRedo: false })
    expect(editor.undoDraftPoint()).toBe(true)
    expect(onPointDraftChange).toHaveBeenLastCalledWith({ pointCount: 2, canFinish: false, canRedo: true })
    click(corners[2])
    click(corners[3])
    expect(editor.finishDraft()).toBe(true)
    expect(onPointDraftChange).toHaveBeenLastCalledWith(null)
    expect(onCreate.mock.calls).toEqual([[{ tool: 'room', polygonMm: corners }]])
    editor.dispose()
  })

  it('restores draft points and redo history across GM canvas instances', () => {
    const original = testEditor({})
    original.editor.setTool('road', { snapMode: 'free' })
    const points = corners.slice(0, 3)
    for (const point of points) original.click(point)
    expect(original.editor.undoDraftPoint()).toBe(true)
    const partial = original.editor.getDraftSnapshot()!
    expect(partial.pointsMm).toEqual(points.slice(0, 2))
    expect(partial.redoPointsMm).toEqual(points.slice(2))
    expect(original.editor.undoDraftPoint()).toBe(true)
    expect(original.editor.undoDraftPoint()).toBe(true)
    const empty = original.editor.getDraftSnapshot()!
    expect(empty.pointsMm).toEqual([])
    expect(empty.redoPointsMm).toEqual([...points].reverse())
    original.editor.dispose()

    const onCreate = vi.fn(), onPointDraftChange = vi.fn()
    const { editor, doc } = testEditor({ onCreate, onPointDraftChange })
    expect(editor.restoreDraft(partial)).toBe(false)
    editor.setTool('road', { shapeMode: 'freehand' })
    expect(editor.restoreDraft(partial)).toBe(false)
    editor.setTool('road', { snapMode: 'free' })
    editor.setView(filterWorldForAudience(doc, 'player'))
    expect(editor.restoreDraft(partial)).toBe(false)
    editor.setView(filterWorldForAudience(doc, 'gm'))
    expect(editor.restoreDraft({ ...partial, sourceId: 'another-map' })).toBe(false)
    expect(editor.restoreDraft({ ...partial, floorId: 'upstairs' })).toBe(false)
    expect(editor.restoreDraft({ ...partial, tool: 'bridge' })).toBe(false)
    expect(editor.restoreDraft(partial)).toBe(true)
    expect(onPointDraftChange).toHaveBeenLastCalledWith({ pointCount: 2, canFinish: true, canRedo: true })
    expect(editor.getDraftSnapshot()).toEqual(partial)
    expect(editor.getDraftSnapshot()!.pointsMm[0]).not.toBe(partial.pointsMm[0])
    expect(editor.restoreDraft(empty)).toBe(true)
    expect(onPointDraftChange).toHaveBeenLastCalledWith({ pointCount: 0, canFinish: false, canRedo: true })
    expect(onCreate).not.toHaveBeenCalled()
    expect(editor.undoDraftPoint()).toBe(false)
    expect(editor.redoDraftPoint()).toBe(true)
    expect(editor.redoDraftPoint()).toBe(true)
    expect(editor.redoDraftPoint()).toBe(true)
    expect(editor.redoDraftPoint()).toBe(false)
    expect(editor.finishDraft()).toBe(true)
    expect(onCreate).toHaveBeenCalledExactlyOnceWith({ tool: 'road', centerlineMm: points, widthMm: 1550 })
    expect(onPointDraftChange).toHaveBeenLastCalledWith(null)
    expect(editor.getDraftSnapshot()).toBeNull()
    editor.dispose()
  })

  it('clears redo history when adding a new point, finishing or canceling the draft', () => {
    const onPointDraftChange = vi.fn()
    const { editor, click } = testEditor({ onPointDraftChange })
    editor.setTool('bridge', { snapMode: 'free' })
    click(corners[0])
    click(corners[1])
    expect(editor.undoDraftPoint()).toBe(true)
    click(corners[0])
    expect(editor.redoDraftPoint()).toBe(true)
    expect(editor.undoDraftPoint()).toBe(true)
    click(corners[2])
    expect(editor.redoDraftPoint()).toBe(false)
    click(corners[3])
    expect(editor.undoDraftPoint()).toBe(true)
    expect(editor.finishDraft()).toBe(true)
    expect(editor.redoDraftPoint()).toBe(false)

    click(corners[0])
    expect(editor.undoDraftPoint()).toBe(true)
    expect(onPointDraftChange).toHaveBeenLastCalledWith({ pointCount: 0, canFinish: false, canRedo: true })
    expect(editor.cancelDraft()).toBe(true)
    expect(onPointDraftChange).toHaveBeenLastCalledWith(null)
    expect(editor.redoDraftPoint()).toBe(false)
    expect(editor.cancelDraft()).toBe(false)
    editor.dispose()
  })

  it.each(['road', 'bridge'] as const)('drags a straight %s between the previewed snap points from an empty draft', tool => {
    const onCreate = vi.fn()
    const { editor, click, send, labels, strokes } = testEditor({ onCreate })
    const from = { x: 740, y: 640 }, to = { x: 2260, y: 1170 }
    const start = { x: 500, y: 500 }, end = { x: 2500, y: 1000 }
    editor.setTool(tool, { snapMode: 'grid', snapMm: 500, pathWidthMm: 700 })
    send('pointermove', from)
    expect(labels).toContain('点击定起点 · 拖动可画直线')
    send('pointerdown', from)
    send('pointermove', to)
    expect(labels).toContain('松开确定终点')
    expect(labels).toContain('2.06 m · 累计 2.06 m')
    expect(strokes).toContainEqual(expect.objectContaining({ color: '#ffd993', path: [[start.x, start.y], [end.x, end.y]] }))
    expect(onCreate).not.toHaveBeenCalled()
    send('pointerup', to)
    send('click', to)
    expect(onCreate).toHaveBeenCalledExactlyOnceWith({ tool, centerlineMm: [start, end], widthMm: 700 })
    expect(editor.getDraftSnapshot()).toBeNull()

    click(start)
    send('pointerdown', start)
    send('pointermove', to)
    send('pointerup', to)
    send('click', to)
    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(editor.getDraftSnapshot()?.pointsMm).toEqual([start])
    click(to)
    click(to, false, 2)
    expect(onCreate).toHaveBeenCalledTimes(2)
    expect(editor.getDraftSnapshot()).toBeNull()
    editor.dispose()
  })

  it('shows solid placed segments, filled vertices and a dashed tentative segment with the next action and lengths', () => {
    const { editor, click, send, strokes, fills, labels } = testEditor({})
    const first = { x: 500, y: 500 }, last = { x: 2500, y: 500 }, next = { x: 2500, y: 2000 }
    editor.setTool('road', { snapMode: 'free' })
    click(first)
    expect(labels).toContain('点击添加节点')
    click(last)
    expect(labels).toContain('可完成 · 双击终点或按 Enter')
    strokes.length = fills.length = labels.length = 0
    send('pointermove', next)
    expect(strokes).toContainEqual(expect.objectContaining({ color: '#adf1e4', dash: [],
      path: [[first.x, first.y], [last.x, last.y]] }))
    expect(strokes).toContainEqual(expect.objectContaining({ color: '#ffd993', dash: expect.any(Array),
      path: [[last.x, last.y], [next.x, next.y]] }))
    expect(strokes.find(stroke => stroke.color === '#ffd993')?.dash).toHaveLength(2)
    expect(fills.filter(fill => fill.color === '#adf1e4')).toHaveLength(2)
    expect(labels).toContain('可完成 · 点击继续加点')
    expect(labels).toContain('1.50 m · 累计 3.50 m')
    expect(editor.getDraftSnapshot()?.pointsMm).toEqual([first, last])
    editor.dispose()
  })

  it('keeps the path instructions and measurements inside a compact viewport at its edges', () => {
    const { editor, ctx, click, labels, send } = testEditor({ autoExpandBounds: true }, 1, { width: 116, height: 180 })
    const roundRect = vi.spyOn(ctx, 'roundRect')
    const frame = editor.getViewport()
    editor.setTool('road', { snapMode: 'free' })
    click(corners[0])
    click(corners[1])
    for (const cursor of [{ x: 1, y: 1 }, { x: frame.widthPx - 1, y: frame.heightPx - 1 }]) {
      roundRect.mockClear()
      labels.length = 0
      send('pointermove', screenToWorldMm(cursor, frame))
      expect(labels).toContain('可完成 · 点击继续加点')
      expect(labels.some(text => text.startsWith('扩图至'))).toBe(true)
      const bounds = roundRect.mock.calls.slice(-3)
      expect(bounds).toHaveLength(3)
      for (const [x, y, width, height] of bounds) {
        expect(x).toBeGreaterThanOrEqual(0)
        expect(y).toBeGreaterThanOrEqual(0)
        expect(x + width).toBeLessThanOrEqual(frame.widthPx)
        expect(y + height).toBeLessThanOrEqual(frame.heightPx)
      }
    }
    editor.dispose()
  })

  it('keeps the pointer release position when the browser rounds the click event across a snap boundary', () => {
    const onCreate = vi.fn()
    const { editor, tap, send, click } = testEditor({ onCreate })
    editor.setTool('wall', { wallMode: 'chain', snapMode: 'grid', snapMm: 250 })
    tap({ x: 1624.9, y: 500 })
    send('click', { x: 1635, y: 500 })
    click({ x: 2500, y: 1500 })
    expect(editor.finishDraft()).toBe(true)
    expect(onCreate.mock.calls).toEqual([[{ tool: 'wall', thicknessMm: 240,
      startMm: { x: 1500, y: 500 }, endMm: { x: 2500, y: 1500 } }]])
    editor.dispose()
  })

  it('takes another vertex at overview zoom when the pointer is too far from the starting point to close', () => {
    const onPointDraftChange = vi.fn(), onCreate = vi.fn()
    const { editor, click } = testEditor({ onPointDraftChange, onCreate })
    editor.setTool('room', { shapeMode: 'polygon', snapMode: 'free' })
    editor.zoomBy(0.001)
    const points = [...corners.slice(0, 3), { x: corners[0].x, y: corners[0].y + 600 }]
    for (const point of points) click(point)
    expect(onCreate).not.toHaveBeenCalled()
    expect(onPointDraftChange).toHaveBeenLastCalledWith({ pointCount: 4, canFinish: true, canRedo: false })
    expect(editor.finishDraft()).toBe(true)
    expect(onCreate).toHaveBeenCalledWith({ tool: 'room', polygonMm: points })
    editor.dispose()
  })

  it('keeps a room draft editable when its shared edge would split an existing door', () => {
    const onPointDraftChange = vi.fn(), onCreate = vi.fn()
    const { editor, doc, click, labels } = testEditor({ onPointDraftChange, onCreate })
    doc.rooms = doc.rooms.slice(0, 1)
    doc.walls[0].roomIds = ['hall']
    doc.walls[0].openings = [opening('door', 900)]
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setTool('room', { shapeMode: 'polygon', snapMode: 'free' })
    for (const point of rectangle(4000, 900, 6500, 4000)) click(point)
    expect(labels).toContain('边界穿过现有门窗，请避开门窗位置')
    expect(onPointDraftChange).toHaveBeenLastCalledWith({ pointCount: 4, canFinish: false, canRedo: false })
    expect(editor.finishDraft()).toBe(false)
    expect(editor.cancelDraft()).toBe(true)
    expect(onCreate).not.toHaveBeenCalled()

    const polygonMm = rectangle(4000, 0, 6500, 4000)
    for (const point of polygonMm) click(point)
    expect(editor.finishDraft()).toBe(true)
    expect(onCreate.mock.calls).toEqual([[{ tool: 'room', polygonMm }]])
    const store = new WorldStore(doc)
    const added = store.addRoom({ floorId, polygonMm })!
    expect(store.getSnapshot().walls.find(wall => wall.id === 'partition')).toMatchObject({
      roomIds: ['hall', added.roomId], openings: [opening('door', 900)],
    })
    editor.dispose()
  })

  it.each(['water', 'terrain', 'room', 'mask', 'road', 'stairs', 'ramp', 'bridge'] as const)(
    'smooths a freehand %s stroke and commits only on release', tool => {
      const onCreate = vi.fn()
      const { editor, send } = testEditor({ onCreate })
      const area = ['water', 'terrain', 'room', 'mask'].includes(tool)
      const stroke = [corners[0], { x: 1500, y: 500 }, corners[1], corners[2], corners[3]]
      editor.setTool(tool, { shapeMode: 'freehand', snapMm: 0, pathWidthMm: 700 })
      send('pointerdown', stroke[0])
      for (const p of stroke.slice(1)) send('pointermove', p)
      expect(onCreate).not.toHaveBeenCalled()
      send('pointerup', stroke[stroke.length - 1])
      expect(onCreate).toHaveBeenCalledTimes(1)
      if (area) {
        const polygonMm = simplifyAndSmoothPolygonMm(stroke)
        expect(onCreate).toHaveBeenCalledWith({ tool, polygonMm })
        expect(isSimplePolygonMm(polygonMm)).toBe(true)
      } else {
        expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ tool, widthMm: 700,
          centerlineMm: simplifyAndSmoothPolylineMm(stroke) }))
      }
      editor.dispose()
    })

  it.each([
    [0, 1361, 2833], [250, 1250, 2750], [500, 1500, 3000], [1000, 1000, 3000],
  ] as const)('uses a %i mm grid for the chain and commits all segments together', (snapMm, x, y) => {
    const onCreateWallChain = vi.fn(), onCreate = vi.fn()
    const { editor, click, key } = testEditor({ onCreateWallChain, onCreate }, 1)
    editor.setTool('wall', { wallMode: 'chain', snapMm, wallThicknessMm: 180 })
    click({ x: 2000, y: 0 })
    click({ x: 1361, y: 2833 })
    click({ x: 0, y: 4000 })
    expect(onCreateWallChain).not.toHaveBeenCalled()
    key('Enter')
    expect(onCreateWallChain.mock.calls).toEqual([[{ thicknessMm: 180,
      pointsMm: [{ x: 2000, y: 0 }, { x, y }, { x: 0, y: 4000 }] }]])
    expect(onCreate).not.toHaveBeenCalled()
    editor.dispose()
  })

  it('magnetically starts a wall chain on an endpoint and locks the next segment to 45 degrees', () => {
    const onCreateWallChain = vi.fn<NonNullable<Editor2DCallbacks['onCreateWallChain']>>()
    const { editor, click, key, doc } = testEditor({ onCreateWallChain }, 1)
    editor.setTool('wall', { wallMode: 'chain', snapMm: 0 })
    click({ x: 4022, y: 11 })
    click({ x: 5300, y: 1050 }, true)
    key('Enter')
    expect(onCreateWallChain).toHaveBeenCalledTimes(1)
    const { pointsMm } = onCreateWallChain.mock.calls[0][0]
    expect(pointsMm).toHaveLength(2)
    const [a, b] = pointsMm
    expect(a).toEqual(doc.walls[0].startMm)
    expect(b.x - a.x).toBeGreaterThan(0)
    expect(b.x - a.x).toBe(b.y - a.y)
    editor.dispose()
  })

  it('snaps a single wall drag to an existing endpoint and constrains its free end with Shift', () => {
    const onCreate = vi.fn()
    const { editor, doc, send } = testEditor({ onCreate })
    const { startMm } = doc.walls[0]
    editor.setTool('wall', { wallMode: 'single', snapMm: 0, wallThicknessMm: 180 })
    send('pointerdown', { x: startMm.x + 20, y: startMm.y + 15 })
    const cursor = { x: startMm.x + 1400, y: startMm.y + 1000 }
    send('pointermove', cursor, true)
    expect(onCreate).not.toHaveBeenCalled()
    send('pointerup', cursor, true)
    expect(onCreate.mock.calls).toEqual([[{ tool: 'wall', thicknessMm: 180, startMm,
      endMm: { x: startMm.x + 1200, y: startMm.y + 1200 } }]])
    editor.dispose()
  })

  it('falls back to ordered onCreate segments after Backspace removes a wall-chain point', () => {
    const onCreate = vi.fn()
    const { editor, click, key } = testEditor({ onCreate }, 1)
    const [a, b, c, discarded] = corners
    editor.setTool('wall', { wallMode: 'chain', snapMm: 0, wallThicknessMm: 175 })
    click(a)
    click(b)
    click(discarded)
    key('Backspace')
    click(c)
    expect(onCreate).not.toHaveBeenCalled()
    key('Enter')
    key('Enter')
    expect(onCreate.mock.calls).toEqual([
      [{ tool: 'wall', startMm: a, endMm: b, thicknessMm: 175 }],
      [{ tool: 'wall', startMm: b, endMm: c, thicknessMm: 175 }],
    ])
    editor.dispose()
  })

  it('shows live rectangle dimensions and area in metres and clears them after release', () => {
    const { editor, send, labels } = testEditor({})
    editor.setTool('room', { shapeMode: 'rect', snapMm: 500 })
    send('pointerdown', corners[0])
    labels.length = 0
    send('pointermove', corners[2])
    const dimensions = /3(?:\.0+)?\s*(?:m\s*)?×\s*2(?:\.0+)?\s*m/
    expect(labels.join(' ')).toMatch(dimensions)
    expect(labels.join(' ')).toMatch(/6(?:\.0+)?\s*m²/)
    labels.length = 0
    send('pointerup', corners[2])
    expect(labels.join(' ')).not.toMatch(dimensions)
    editor.dispose()
  })
})

describe('Canvas2D terrain paint', () => {
  it.each(['terrain', 'water'] as const)('previews the exact buffered polygon, then commits one %s stroke on release', tool => {
    const onCreate = vi.fn()
    const { editor, labels, send, strokes } = testEditor({ onCreate })
    const widthMm = 1250
    const samples = [{ x: 1310, y: 1570 }, { x: 4200, y: 1660 }, { x: 5700, y: 2810 }]
    editor.setTool(tool, { shapeMode: 'brush', brushWidthMm: widthMm, snapMode: 'grid', snapMm: 1000 })
    send('pointerdown', samples[0])
    send('pointermove', samples[1])
    send('pointermove', samples[2])
    expect(onCreate).not.toHaveBeenCalled()
    expect(labels).toContain('直径 1.25 m')
    const footprint = strokeFootprintMm(samples, widthMm)
    if ('reason' in footprint) throw new Error(footprint.reason)
    expect(strokes).toContainEqual(expect.objectContaining({ color: '#adf1e4', dash: [],
      path: footprint.polygonMm.map(({ x, y }) => [x, y]) }))
    send('pointerup', { x: samples[2].x + 4, y: samples[2].y - 3 })
    expect(onCreate.mock.calls).toEqual([[{ tool, polygonMm: footprint.polygonMm }]])
    editor.dispose()
  })

  it('explains a hole, leaves the map untouched, and accepts the next stamp', () => {
    const onCreate = vi.fn(), onDrawingError = vi.fn()
    const { editor, labels, send, tap } = testEditor({ onCreate, onDrawingError })
    const loop = rectangle(1000, 1500, 4300, 4500)
    editor.setTool('terrain', { shapeMode: 'brush', brushWidthMm: 500 })
    send('pointerdown', loop[0])
    for (const point of [...loop.slice(1), loop[0]]) send('pointermove', point)
    expect(labels).toContain('笔划围成孔洞，可分段绘制')
    send('pointerup', loop[0])
    expect(onCreate).not.toHaveBeenCalled()
    expect(onDrawingError).toHaveBeenCalledOnce()
    expect(onDrawingError).toHaveBeenCalledWith('笔划围成孔洞，可分段绘制')
    labels.length = 0
    tap(loop[0])
    expect(onCreate.mock.calls).toEqual([[{ tool: 'terrain', ...strokeFootprintMm([loop[0]], 500) }]])
    expect(labels).not.toContain('笔划围成孔洞，可分段绘制')
    editor.dispose()
  })
})

describe('Canvas2D automatic placement guides', () => {
  it('lets a much closer wall edge win over a nearby endpoint within the magnet radius', () => {
    const onCreate = vi.fn()
    const { editor, doc, labels, drag } = testEditor({ onCreate })
    doc.walls = [{ ...doc.walls[0], startMm: { x: 4000, y: 500 }, endMm: { x: 4000, y: 4000 }, openings: [] }]
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.zoomBy(100)
    editor.setTool('wall', { snapMode: 'smart', snapMm: 250 })
    drag({ x: 3400, y: 1000 }, { x: 4002, y: 529 })
    expect(labels).toContain('贴边')
    expect(onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ endMm: { x: 4000, y: 529 } }))
    editor.dispose()
  })

  it('intersects the wall along the chosen Shift direction even when a nearby endpoint is on a different ray', () => {
    const onCreate = vi.fn()
    const { editor, doc, labels, drag } = testEditor({ onCreate })
    doc.walls = [{ ...doc.walls[0], startMm: { x: 2300, y: 2000 }, endMm: { x: 2300, y: 4000 }, openings: [] }]
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.zoomBy(0.1)
    editor.setTool('wall', { snapMode: 'smart', snapMm: 0 })
    drag({ x: 1800, y: 1500 }, { x: 2280, y: 1660 }, true)
    expect(onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ endMm: { x: 2280, y: 1500 } }))
    drag({ x: 1800, y: 2000 }, { x: 2250, y: 2195 }, true)
    expect(labels).toContain('贴边')
    expect(onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ endMm: { x: 2300, y: 2500 } }))
    editor.dispose()
  })

  it('prefers a wall endpoint over the editing grid and previews the point used by each mode', () => {
    const onCreate = vi.fn()
    const { editor, doc, labels, send } = testEditor({ onCreate })
    const startMm = { x: 3795, y: 150 }
    doc.walls = [{ ...doc.walls[0], startMm, endMm: { x: startMm.x, y: 1800 }, openings: [] }]
    editor.setView(filterWorldForAudience(doc, 'gm'))
    const from = { x: 2000, y: 1000 }, cursor = { x: 3825, y: 190 }
    for (const [config, preview, endMm] of [
      [{ snapMode: 'smart' }, '端点', startMm],
      [{ snapMode: 'smart', snapToEndpoints: false }, '贴边', { x: startMm.x, y: cursor.y }],
      [{ snapMode: 'smart', snapToEndpoints: false, snapToEdges: false }, undefined, { x: 3750, y: 250 }],
      [{ snapMode: 'grid' }, undefined, { x: 3750, y: 250 }],
      [{ snapMode: 'free' }, undefined, cursor],
    ] as const) {
      editor.setTool('wall', { ...config, snapMm: 250 })
      send('pointerdown', from)
      labels.length = 0
      send('pointermove', cursor)
      expect(labels.find(label => label === '端点' || label === '贴边')).toBe(preview)
      send('pointerup', cursor)
      expect(onCreate).toHaveBeenLastCalledWith({ tool: 'wall', startMm: from, endMm, thicknessMm: 240 })
    }
    editor.dispose()
  })

  it('limits a geometric snap in CSS pixels at close zoom and in millimetres at overview zoom', () => {
    const onCreate = vi.fn()
    const { editor, doc, drag } = testEditor({ onCreate })
    const startMm = { x: 4100, y: 1000 }
    doc.walls = [{ ...doc.walls[0], startMm, endMm: { x: startMm.x, y: 4000 }, openings: [] }]
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setTool('wall', { snapMode: 'smart', snapMm: 0, snapToEdges: false })
    const from = { x: 2000, y: 2500 }, near = { x: 4020, y: 1000 }, far = { x: 3500, y: 1000 }
    editor.zoomBy(100)
    drag(from, near)
    expect(onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ endMm: near }))
    editor.zoomBy(0.001)
    drag(from, near)
    expect(onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ endMm: startMm }))
    drag(from, far)
    expect(onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ endMm: far }))
    editor.dispose()
  })

  it('updates the hover guide when Alt is pressed and still projects a bypassed opening onto the wall', () => {
    const onCreate = vi.fn()
    const { editor, doc, ctx, labels, send, tap, key } = testEditor({ onCreate }, 1)
    const wall = doc.walls[0]
    wall.openings = []
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setTool('door', { snapMode: 'smart' })
    const center = { x: 4030, y: 1950 }
    const translate = vi.spyOn(ctx, 'translate')
    send('pointermove', center)
    expect(labels).toContain('中点')
    expect(translate).toHaveBeenCalledWith(4000, 2000)
    tap(center)
    expect(onCreate).toHaveBeenLastCalledWith({ tool: 'door', wallId: wall.id, centerOffsetMm: 2000, widthMm: 900 })
    labels.length = 0
    translate.mockClear()
    key('Alt')
    expect(labels).toContain('附墙')
    expect(translate).toHaveBeenCalledWith(4000, 1950)
    tap(center, false, true)
    expect(onCreate).toHaveBeenLastCalledWith({ tool: 'door', wallId: wall.id, centerOffsetMm: 1950, widthMm: 900 })
    labels.length = 0
    key('Alt', 'keyup')
    expect(labels).toContain('中点')
    editor.dispose()
  })

  it.each(['locked', 'short'] as const)('places an opening on the nearby usable wall when the closest wall is %s', obstruction => {
    const onCreate = vi.fn()
    const { editor, doc, tap, ctx, send } = testEditor({ onCreate })
    const original = doc.walls[0]
    original.openings = []
    doc.layers = [{ id: 'locked', name: 'Locked', locked: true, visible: true, order: 0 }]
    doc.walls.push({ ...original, id: obstruction, roomIds: [],
      layerId: obstruction === 'locked' ? 'locked' : undefined,
      startMm: { x: 4030, y: obstruction === 'short' ? 1700 : 0 },
      endMm: { x: 4030, y: obstruction === 'short' ? 2300 : 4000 } })
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setTool('door', { snapMode: 'smart' })
    const translate = vi.spyOn(ctx, 'translate')
    const cursor = { x: 4035, y: 2025 }
    send('pointermove', cursor)
    expect(translate).toHaveBeenCalledWith(4000, 2000)
    tap(cursor)
    expect(onCreate).toHaveBeenLastCalledWith({ tool: 'door', wallId: original.id, centerOffsetMm: 2000, widthMm: 900 })
    editor.dispose()
  })

  it('previews every prop in a group around its snapped and rotated origin', () => {
    const onCreate = vi.fn()
    const { editor, ctx, send, tap } = testEditor({ onCreate })
    const sizeMm = { width: 600, depth: 400, height: 500 }
    editor.setTool('prop', { snapMode: 'grid', snapMm: 250, prop: { category: 'trestle-table', sizeMm, rotationDeg: 90 },
      propGroup: [
        { category: 'trestle-table', sizeMm, offsetMm: { x: 0, y: 0 }, rotationDeg: 0 },
        { category: 'crate', sizeMm, offsetMm: { x: 900, y: 600 }, rotationDeg: 180 },
      ] })
    const translate = vi.spyOn(ctx, 'translate'), rotate = vi.spyOn(ctx, 'rotate')
    const cursor = { x: 2390, y: 3255 }
    send('pointermove', cursor)
    expect(translate).toHaveBeenCalledWith(2500, 3250)
    expect(translate).toHaveBeenCalledWith(1900, 4150)
    expect(rotate).toHaveBeenCalledWith(Math.PI * 1.5)
    tap(cursor)
    expect(onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ positionMm: { x: 2500, y: 3250 }, rotationDeg: 90 }))
    editor.dispose()
  })

  it('previews equal gaps, midpoints and alignments for furniture and applies them with guides hidden', () => {
    const onCreate = vi.fn()
    const { editor, doc, labels, send, tap } = testEditor({ onCreate })
    const sizeMm = { width: 400, depth: 400, height: 1000 }
    doc.props = [prop('seat-a', { x: 1500, y: 4000 }, { sizeMm }), prop('seat-b', { x: 3000, y: 4000 }, { sizeMm })]
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setTool('prop', { snapMode: 'smart', snapMm: 0, prop: { category: 'crate', sizeMm } })
    for (const [cursor, label, positionMm] of [
      [{ x: 4435, y: 4040 }, '等距', { x: 4500, y: 4000 }],
      [{ x: 2310, y: 4030 }, '中点', { x: 2250, y: 4000 }],
      [{ x: 3650, y: 4070 }, '对齐', { x: 3650, y: 4000 }],
    ] as const) {
      editor.setOptions({ showGuides: true })
      labels.length = 0
      send('pointermove', cursor)
      expect(labels).toContain(label)
      labels.length = 0
      editor.setOptions({ showGuides: false })
      expect(labels).not.toContain(label)
      tap(cursor)
      expect(onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ tool: 'prop', positionMm }))
    }
    editor.dispose()
  })
})

describe('Canvas2D floor expansion', () => {
  it('previews a snapped rectangle outside the old board, then keeps its viewport after commit', () => {
    const onCreate = vi.fn()
    const { editor, doc, labels, fills, send } = testEditor({ onCreate, autoExpandBounds: true })
    const viewport = editor.getViewport()
    const original = { ...doc.floors[0].boundsMm }
    const start = { x: 6500, y: 4500 }, cursor = { x: 8480, y: 5830 }
    editor.setTool('room', { shapeMode: 'rect', snapMm: 250 })
    send('pointerdown', start)
    labels.length = 0
    fills.length = 0
    send('pointermove', cursor)
    expect(labels).toContain('扩图至 9.5 × 6.75 m')
    expect(fills).toContainEqual(expect.objectContaining({ color: 'rgba(101, 214, 192, 0.24)', rule: 'evenodd' }))
    expect(onCreate).not.toHaveBeenCalled()
    expect(doc.floors[0].boundsMm).toEqual(original)
    labels.length = 0
    send('pointerup', cursor)
    expect(onCreate.mock.calls).toEqual([[{ tool: 'room', polygonMm: rectangle(6500, 4500, 8500, 5750) }]])
    expect(labels).not.toContain('扩图至 9.5 × 6.75 m')
    doc.floors[0].boundsMm = { ...original, width: 9500, height: 6750 }
    editor.setView(filterWorldForAudience(doc, 'gm'))
    expect(editor.getViewport()).toEqual(viewport)
    editor.dispose()
  })

  it('only expands a freehand outline as far as its smoothed geometry', () => {
    const onCreate = vi.fn()
    const { editor, labels, send } = testEditor({ onCreate, autoExpandBounds: true })
    const stroke = [{ x: 7000, y: 500 }, { x: 8500, y: 2000 }, { x: 7000, y: 3500 }]
    editor.setTool('terrain', { shapeMode: 'freehand' })
    send('pointerdown', stroke[0])
    send('pointermove', stroke[1])
    expect(labels.some(text => text.startsWith('扩图至'))).toBe(false)
    send('pointermove', stroke[2])
    expect(labels).toContain('扩图至 9.125 × 6.5 m')
    send('pointerup', stroke[2])
    expect(onCreate.mock.calls).toEqual([[{ tool: 'terrain', polygonMm: simplifyAndSmoothPolygonMm(stroke) }]])
    editor.dispose()
  })

  it.each([
    { wallX: 8020, drawnX: 7990, width: 9020, label: '扩图至 9.02 × 6.5 m' },
    { wallX: 7990, drawnX: 8020, width: 9000, label: undefined },
  ])('matches the committed room when a hidden layer wall at $wallX mm shifts the boundary', ({ wallX, drawnX, width, label }) => {
    let store: WorldStore
    const onCreate: Editor2DCallbacks['onCreate'] = draft => {
      if ('tool' in draft && draft.tool === 'room') expect(store.addRoom({ floorId, polygonMm: draft.polygonMm })).not.toBeNull()
    }
    const { editor, doc, labels, send } = testEditor({ onCreate, autoExpandBounds: true })
    doc.layers = [{ id: 'hidden', name: 'Hidden layer', visible: false, locked: false, order: 0 }]
    doc.walls.push({ ...doc.walls[0], id: 'on-boundary', roomIds: [], openings: [], layerId: 'hidden',
      startMm: { x: wallX, y: 4500 }, endMm: { x: wallX, y: 5300 } })
    store = new WorldStore(doc, { expandFloorBounds: true })
    editor.setView(filterWorldForAudience(store.getSnapshot(), 'gm'))
    editor.setTool('room', { shapeMode: 'rect', snapMm: 0 })
    const cursor = { x: drawnX, y: 5300 }
    send('pointerdown', { x: 6400, y: 4500 })
    labels.length = 0
    send('pointermove', cursor)
    expect(labels.find(text => text.startsWith('扩图至'))).toBe(label)
    send('pointerup', cursor)
    expect(store.getSnapshot().floors[0].boundsMm.width).toBe(width)
    editor.dispose()
  })

  it('ignores the old walls removed by a room move when previewing its expansion', () => {
    let store: WorldStore
    const { editor, doc, labels, send } = testEditor({
      autoExpandBounds: true,
      onMoveRoom: (id, delta) => { expect(store.moveRoom(id, delta)).toBe(true) },
    })
    store = new WorldStore(doc, { expandFloorBounds: true })
    const room = store.addRoom({ floorId, polygonMm: rectangle(6200, 4500, 8000, 5300) })!
    editor.setView(filterWorldForAudience(store.getSnapshot(), 'gm'))
    editor.setTool('select', { snapMm: 0 })
    editor.setSelected({ id: room.roomId, kind: 'room' })
    const start = { x: 7100, y: 4900 }, cursor = { x: 7130, y: 4900 }
    send('pointerdown', start)
    labels.length = 0
    send('pointermove', cursor)
    expect(labels).toContain('扩图至 9.03 × 6.5 m')
    send('pointerup', cursor)
    expect(store.getSnapshot().floors[0].boundsMm.width).toBe(9030)
    editor.dispose()
  })

  it('clears the wall-chain and its preview on Escape without a drawing command', () => {
    const onCreateWallChain = vi.fn()
    const { editor, click, key, labels } = testEditor({ onCreateWallChain, autoExpandBounds: true }, 1)
    editor.setTool('wall', { wallMode: 'chain' })
    click({ x: 500, y: 1000 })
    click({ x: -1500, y: 1000 })
    expect(labels).toContain('扩图至 9.5 × 6.5 m')
    labels.length = 0
    key('Escape')
    key('Enter')
    expect(labels.some(text => text.startsWith('扩图至'))).toBe(false)
    expect(onCreateWallChain).not.toHaveBeenCalled()
    editor.dispose()
  })

  it('previews a clicked path through the last placed vertex before Enter commits it', () => {
    const onCreate = vi.fn()
    const { editor, click, key, labels, send } = testEditor({ onCreate, autoExpandBounds: true }, 1)
    const first = { x: 7000, y: 4900 }, last = { x: 8100, y: 5800 }
    editor.setTool('road', { snapMm: 0, pathWidthMm: 500 })
    click(first)
    click(last)
    labels.length = 0
    send('pointerleave', last)
    expect(labels).toContain('扩图至 9.1 × 6.8 m')
    expect(onCreate).not.toHaveBeenCalled()
    key('Enter')
    expect(onCreate.mock.calls).toEqual([[{ tool: 'road', centerlineMm: [first, last], widthMm: 500 }]])
    editor.dispose()
  })

  it('previews an existing wall endpoint dragged past the boundary', () => {
    const onUpdateWallGeometry = vi.fn()
    const { editor, doc, labels, send } = testEditor({ onUpdateWallGeometry, autoExpandBounds: true })
    const wall = doc.walls[0]
    const endMm = { x: 4000, y: 6000 }
    editor.setSelected({ kind: 'wall', id: wall.id })
    send('pointerdown', wall.endMm)
    send('pointermove', endMm)
    expect(labels).toContain('扩图至 9 × 7 m')
    expect(onUpdateWallGeometry).not.toHaveBeenCalled()
    send('pointerup', endMm)
    expect(onUpdateWallGeometry.mock.calls).toEqual([[wall.id, { endMm }]])
    editor.dispose()
  })

  it('does not show expansion in player rendering even if an editor preview is supplied', () => {
    const { ctx, fills, labels } = recordingContext()
    renderWorldView2D(ctx, filterWorldForAudience(world(), 'player'), viewport, {
      previewOverlay: { expansion: { boundsMm: { x: -1000, y: -1000, width: 9500, height: 6500 }, pointMm: { x: 8500, y: 1000 } } },
    })
    expect(fills.some(fill => fill.color === 'rgba(101, 214, 192, 0.24)')).toBe(false)
    expect(labels.some(text => text.startsWith('扩图至'))).toBe(false)
  })
})

describe('Canvas2D path extension', () => {
  const endpoint = { x: 3750, y: 4500 }
  const first = { x: 5500, y: 4600 }, second = { x: 6450, y: 4050 }

  function originalPath(kind: 'road' | 'bridge' = 'road'): PathV2 {
    return {
      id: 'trail', floorId, kind, centerlineMm: [{ x: 1400, y: 4100 }, { x: 2600, y: 4100 }, endpoint],
      widthMm: 870, elevationMm: 100, material: 'stone-floor', visibility: 'public',
    }
  }

  it.each(['road', 'bridge'] as const)('extends a %s at its exact endpoint and commits in one undo step', kind => {
    let store: WorldStore
    const onCreate = vi.fn(), onPointDraftChange = vi.fn()
    const onUpdatePathPoints = vi.fn((id: string, points: PointMm[]) => store.updatePath(id, { centerlineMm: points }))
    const { editor, doc, click, send, strokes } = testEditor({ onCreate, onPointDraftChange, onUpdatePathPoints })
    const path = originalPath(kind)
    store = new WorldStore({ ...doc, paths: [path] })
    editor.setView(filterWorldForAudience(store.getSnapshot(), 'gm'))
    editor.setTool(kind, { shapeMode: 'polygon', snapMode: 'free', pathWidthMm: 2400 })

    expect(editor.beginPathExtension(path.id)).toBe(true)
    expect(onPointDraftChange).toHaveBeenLastCalledWith({ pointCount: 0, canFinish: false, canRedo: false, extendingPathId: path.id })
    expect(editor.getDraftSnapshot()).toMatchObject({ extendingPathId: path.id, pointsMm: [endpoint] })
    expect(editor.finishDraft()).toBe(false)
    expect(editor.undoDraftPoint()).toBe(false)
    click(first)
    expect(editor.cancelDraft()).toBe(true)
    expect(store.getSnapshot().paths).toEqual([path])
    expect(store.canUndo()).toBe(false)
    expect(onUpdatePathPoints).not.toHaveBeenCalled()
    expect(onPointDraftChange).toHaveBeenLastCalledWith(null)

    expect(editor.beginPathExtension(path.id)).toBe(true)
    click(first)
    expect(onPointDraftChange).toHaveBeenLastCalledWith({ pointCount: 1, canFinish: true, canRedo: false, extendingPathId: path.id })
    expect(editor.undoDraftPoint()).toBe(true)
    expect(editor.undoDraftPoint()).toBe(false)
    expect(onPointDraftChange).toHaveBeenLastCalledWith({ pointCount: 0, canFinish: false, canRedo: true, extendingPathId: path.id })
    expect(editor.redoDraftPoint()).toBe(true)
    strokes.length = 0
    send('pointermove', second)
    expect(strokes).toContainEqual(expect.objectContaining({ color: 'rgba(101, 214, 192, 0.28)', width: path.widthMm,
      path: [[endpoint.x, endpoint.y], [first.x, first.y]] }))
    expect(strokes).toContainEqual(expect.objectContaining({ color: 'rgba(255, 217, 147, 0.16)', width: path.widthMm,
      path: [[first.x, first.y], [second.x, second.y]] }))
    click(second)
    expect(editor.finishDraft()).toBe(true)
    const fullLine = [...path.centerlineMm, first, second]
    expect(onUpdatePathPoints).toHaveBeenCalledExactlyOnceWith(path.id, fullLine)
    expect(onCreate).not.toHaveBeenCalled()
    expect(store.getSnapshot().paths).toEqual([{ ...path, centerlineMm: fullLine }])
    expect(store.undo()).toBe(true)
    expect(store.getSnapshot().paths).toEqual([path])
    expect(store.canUndo()).toBe(false)
    expect(editor.getDraftSnapshot()).toBeNull()
    editor.dispose()
  })

  it('starts only on an editable path matching the current GM tool, with no other draft', () => {
    const path = originalPath()
    const { editor, doc, click } = testEditor({ onUpdatePathPoints: vi.fn() })
    doc.paths = [path]
    editor.setView(filterWorldForAudience(doc, 'gm'))
    expect(editor.beginPathExtension(path.id)).toBe(false)
    editor.setTool('bridge')
    expect(editor.beginPathExtension(path.id)).toBe(false)
    editor.setTool('road', { shapeMode: 'freehand' })
    expect(editor.beginPathExtension(path.id)).toBe(false)
    editor.setTool('road', { snapMode: 'free' })
    expect(editor.beginPathExtension('missing')).toBe(false)
    editor.setView(filterWorldForAudience(doc, 'player'))
    expect(editor.beginPathExtension(path.id)).toBe(false)
    doc.floors.push({ ...doc.floors[0], id: 'upper', index: 1 })
    editor.setView(filterWorldForAudience(doc, 'gm', 'upper'))
    expect(editor.beginPathExtension(path.id)).toBe(false)
    doc.paths[0] = { ...path, layerId: 'paths' }
    doc.layers = [{ id: 'paths', name: 'Paths', visible: true, locked: true, order: 0 }]
    editor.setView(filterWorldForAudience(doc, 'gm'))
    expect(editor.beginPathExtension(path.id)).toBe(false)
    doc.paths[0] = path
    editor.setView(filterWorldForAudience(doc, 'gm'))
    click(first)
    expect(editor.beginPathExtension(path.id)).toBe(false)
    expect(editor.undoDraftPoint()).toBe(true)
    expect(editor.beginPathExtension(path.id)).toBe(false)
    editor.cancelDraft()
    expect(editor.beginPathExtension(path.id)).toBe(true)
    expect(editor.beginPathExtension(path.id)).toBe(false)
    editor.dispose()

    const readOnly = testEditor({})
    readOnly.editor.setView(filterWorldForAudience(doc, 'gm'))
    readOnly.editor.setTool('road')
    expect(readOnly.editor.beginPathExtension(path.id)).toBe(false)
    readOnly.editor.dispose()
  })

  it.each(['moved', 'removed', 'hidden', 'locked'] as const)('keeps the extension draft when the source path was %s', change => {
    const onUpdatePathPoints = vi.fn(), onDrawingError = vi.fn()
    const { editor, doc, click, labels } = testEditor({ onUpdatePathPoints, onDrawingError })
    const path = { ...originalPath(), layerId: 'paths' }
    doc.paths = [path]
    doc.layers = [{ id: 'paths', name: 'Paths', visible: true, locked: false, order: 0 }]
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setTool('road', { snapMode: 'free' })
    expect(editor.beginPathExtension(path.id)).toBe(true)
    click(first)
    const draft = editor.getDraftSnapshot()
    if (change === 'moved') doc.paths[0] = { ...path, centerlineMm: [...path.centerlineMm.slice(0, -1), { x: 3800, y: 4550 }] }
    else if (change === 'removed') doc.paths = []
    else doc.layers[0] = { ...doc.layers[0], visible: change !== 'hidden', locked: change === 'locked' }
    editor.setView(filterWorldForAudience(doc, 'gm'))
    expect(editor.finishDraft()).toBe(false)
    const message = change === 'moved' ? '原路径末端已移动，无法完成续画' : '原路径已移除或无法编辑，无法完成续画'
    expect(onDrawingError).toHaveBeenCalledExactlyOnceWith(message)
    expect(labels).toContain(message)
    expect(onUpdatePathPoints).not.toHaveBeenCalled()
    expect(editor.getDraftSnapshot()).toEqual(draft)
    editor.dispose()
  })

  it('restores the original anchor and redo points after switching tools and preserves the draft after a rejected update', () => {
    const path = originalPath()
    const original = testEditor({ onUpdatePathPoints: vi.fn() })
    original.doc.paths = [path]
    original.editor.setView(filterWorldForAudience(original.doc, 'gm'))
    original.editor.setTool('road', { snapMode: 'free' })
    expect(original.editor.beginPathExtension(path.id)).toBe(true)
    original.click(first)
    original.click(second)
    expect(original.editor.undoDraftPoint()).toBe(true)
    const draft = original.editor.getDraftSnapshot()!
    original.editor.setTool('select')
    expect(original.editor.getDraftSnapshot()).toBeNull()
    original.editor.dispose()

    const onUpdatePathPoints = vi.fn().mockReturnValueOnce(false)
    const onPointDraftChange = vi.fn(), onDrawingError = vi.fn()
    const { editor } = testEditor({ onUpdatePathPoints, onPointDraftChange, onDrawingError })
    const centerlineMm = [{ x: 1600, y: 4000 }, ...path.centerlineMm.slice(1)]
    original.doc.paths[0] = { ...path, centerlineMm }
    editor.setView(filterWorldForAudience(original.doc, 'gm'))
    editor.setTool('road', { snapMode: 'free' })
    expect(editor.restoreDraft(draft)).toBe(true)
    expect(onPointDraftChange).toHaveBeenLastCalledWith({ pointCount: 1, canFinish: true, canRedo: true, extendingPathId: path.id })
    expect(editor.finishDraft()).toBe(false)
    expect(onUpdatePathPoints).toHaveBeenLastCalledWith(path.id, [...centerlineMm, first])
    expect(onDrawingError).toHaveBeenCalledExactlyOnceWith('未能保存续画，请检查原路径后再试')
    expect(editor.getDraftSnapshot()).toEqual(draft)
    expect(editor.redoDraftPoint()).toBe(true)
    expect(editor.finishDraft()).toBe(true)
    expect(onUpdatePathPoints).toHaveBeenLastCalledWith(path.id, [...centerlineMm, first, second])
    expect(onUpdatePathPoints).toHaveBeenCalledTimes(2)
    expect(editor.getDraftSnapshot()).toBeNull()
    editor.dispose()
  })
})

describe('Canvas2D selection handles', () => {
  const hall = { kind: 'room', id: 'hall' } as const
  const wall = { kind: 'wall', id: 'partition' } as const
  const door = { kind: 'opening', wallId: wall.id, id: 'door' } as const

  it.each([40, 160])('projects and picks handles in canvas pixels at %i px/m', zoomPxPerM => {
    const frame = { ...viewport, zoomPxPerM }
    const view = filterWorldForAudience(world(), 'gm')
    const handles = computeSelectionHandles2D(view, hall, frame)
    const ring = view.rooms[0].polygonMm
    expect(handles).toHaveLength(2 * ring.length)
    ring.forEach((point, index) => {
      const next = ring[(index + 1) % ring.length]
      const midpoint = { x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 }
      for (const [kind, pointMm] of [['vertex', point], ['midpoint', midpoint]] as const) {
        const screenPx = worldMmToScreen(pointMm, frame)
        expect(hitTestHandle2D(handles, { x: screenPx.x + 2, y: screenPx.y - 1 }))
          .toMatchObject({ kind, index, pointMm, screenPx })
      }
    })
    expect(hitTestHandle2D(handles, worldMmToScreen({ x: 2000, y: 2000 }, frame))).toBeNull()
    const wallHandles = computeSelectionHandles2D(view, wall, frame)
    expect(wallHandles).toHaveLength(2)
    for (const [kind, point] of [['start', view.walls[0].startMm], ['end', view.walls[0].endMm]] as const) {
      expect(hitTestHandle2D(wallHandles, worldMmToScreen(point, frame))).toMatchObject({ kind, pointMm: point })
    }
    const edges = computeSelectionHandles2D(view, door, frame)
    expect(edges).toHaveLength(2)
    for (const y of [500, 1300]) {
      const pointMm = { x: 4000, y }
      expect(hitTestHandle2D(edges, worldMmToScreen(pointMm, frame))).toMatchObject({ kind: 'opening-edge', pointMm })
    }
  })

  it.each([
    ['room', 'onReshapeRoom', 'onMoveRoom'],
    ['terrainArea', 'onUpdateTerrainPolygon', 'onMoveTerrainArea'],
    ['privacyMask', 'onUpdatePrivacyMaskPolygon', 'onMovePrivacyMask'],
    ['path', 'onUpdatePathPoints', 'onMovePath'],
  ] as const)('drags vertices, inserts at an edge, deletes a vertex, and moves the %s body',
    (kind, editCallback, moveCallback) => {
      const edit = vi.fn(), move = vi.fn()
      const { editor, doc, send, click, key, drag } = testEditor({
        [editCallback]: edit, [moveCallback]: move,
      }, 1)
      const points = rectangle(0, 0, 4000, 3000)
      doc.rooms = kind === 'room' ? [{ ...doc.rooms[0], polygonMm: points }] : []
      doc.walls = []; doc.props = []; doc.lights = []; doc.notes = []
      if (kind === 'terrainArea') doc.terrainAreas.push({ id: 'grass', floorId, kind: 'ground', polygonMm: points,
        elevationMm: 0, priority: 1, material: 'ground-moss', visibility: 'public' })
      if (kind === 'privacyMask') doc.privacyMasks.push({ id: 'cover', floorId, polygonMm: points, preservePublicRooms: false })
      if (kind === 'path') doc.paths.push({ id: 'trail', floorId, kind: 'road', centerlineMm: points, widthMm: 600,
        elevationMm: 0, material: 'stone-floor', visibility: 'public' })
      const view = filterWorldForAudience(doc, 'gm')
      const id = kind === 'room' ? hall.id : kind === 'path' ? 'trail' : kind === 'terrainArea' ? 'grass' : view.privacyMasks[0].id
      const selection = { kind, id }
      editor.setView(view)
      editor.setTool('select', { snapMm: 0 })
      editor.setSelected(selection)
      const handles = computeSelectionHandles2D(view, selection, editor.getViewport())
      expect(handles.filter(h => h.kind === 'vertex')).toHaveLength(points.length)
      expect(handles.filter(h => h.kind === 'midpoint')).toHaveLength(kind === 'path' ? points.length - 1 : points.length)
      const replacement = { x: 3500, y: 600 }
      send('pointerdown', points[1])
      send('pointermove', replacement)
      expect(edit).not.toHaveBeenCalled()
      send('pointerup', replacement)
      expect(edit.mock.calls.map(call => call[1])).toEqual([[points[0], replacement, points[2], points[3]]])

      // The parent owns the document. Each subsequent gesture starts from the original view.
      drag({ x: 2000, y: 0 }, { x: 2250, y: -500 })
      expect(edit.mock.calls[1][1]).toEqual([points[0], { x: 2250, y: -500 }, ...points.slice(1)])
      if (kind === 'path') send('contextmenu', points[1])
      else { click(points[1]); key('Delete') }
      expect(edit.mock.calls[2][1]).toEqual([points[0], points[2], points[3]])
      const body = { x: 750, y: kind === 'path' ? 0 : 1000 }
      drag(body, { x: body.x + 500, y: body.y + 750 })
      const sourceId = kind === 'privacyMask' ? doc.privacyMasks[0].id : id
      expect(move.mock.calls).toEqual([[sourceId, { x: 500, y: 750 }]])
      expect(edit).toHaveBeenCalledTimes(3)
      expect(edit.mock.calls.map(call => call[0])).toEqual([sourceId, sourceId, sourceId])
      editor.dispose()
    })

  it('right-clicks a source vertex when public-room clipping splits the selected mask', () => {
    const onUpdatePrivacyMaskPolygon = vi.fn()
    const { editor, doc, send } = testEditor({ onUpdatePrivacyMaskPolygon })
    const polygonMm = rectangle(0, -500, 5000, 3500)
    doc.rooms = [{ ...doc.rooms[0], polygonMm: rectangle(1800, -1000, 2600, 4000) }]
    doc.privacyMasks = [{ id: 'cover', floorId, polygonMm, preservePublicRooms: true }]
    const gmView = filterWorldForAudience(doc, 'gm')
    expect(gmView.privacyMasks).toHaveLength(2)
    const fragment = gmView.privacyMasks.find(mask => mask.outerMm.some(p => p.x === 1800))!
    editor.setView(gmView, doc.privacyMasks)
    editor.setSelected({ kind: 'privacyMask', id: fragment.id })
    send('contextmenu', { x: 1800, y: -500 })
    expect(onUpdatePrivacyMaskPolygon).not.toHaveBeenCalled()
    send('contextmenu', polygonMm[1])
    expect(onUpdatePrivacyMaskPolygon.mock.calls).toEqual([['cover', [polygonMm[0], polygonMm[2], polygonMm[3]]]])
    editor.dispose()
  })

  it('preserves the minimum vertex count of a triangle and a two-point path', () => {
    const onReshapeRoom = vi.fn(), onUpdatePathPoints = vi.fn()
    const { editor, doc, send } = testEditor({ onReshapeRoom, onUpdatePathPoints })
    doc.rooms[0].polygonMm = doc.rooms[0].polygonMm.slice(0, 3)
    const centerlineMm = [{ x: 1000, y: 4800 }, { x: 3500, y: 4800 }]
    doc.paths.push({ id: 'trail', floorId, kind: 'road', centerlineMm, widthMm: 400,
      elevationMm: 0, material: 'stone-floor', visibility: 'public' })
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setSelected(hall)
    send('contextmenu', doc.rooms[0].polygonMm[0])
    editor.setSelected({ kind: 'path', id: 'trail' })
    send('contextmenu', centerlineMm[0])
    expect(onReshapeRoom).not.toHaveBeenCalled()
    expect(onUpdatePathPoints).not.toHaveBeenCalled()
    editor.dispose()
  })

  it('moves an independent wall endpoint and translates the wall by dragging its body', () => {
    const onUpdateWallGeometry = vi.fn(), onMoveWall = vi.fn()
    const { editor, doc, drag } = testEditor({ onUpdateWallGeometry, onMoveWall })
    doc.walls[0].roomIds = []
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setSelected(wall)
    const endMm = { x: 4500, y: 4250 }
    drag(doc.walls[0].endMm, endMm)
    expect(onUpdateWallGeometry.mock.calls).toEqual([[wall.id, expect.objectContaining({ endMm })]])
    drag({ x: 4000, y: 1900 }, { x: 4500, y: 2650 })
    expect(onMoveWall.mock.calls).toEqual([[wall.id, { x: 500, y: 750 }]])
    editor.dispose()
  })

  it('drags an independent wall endpoint onto another wall or along a Shift-locked diagonal', () => {
    const onUpdateWallGeometry = vi.fn()
    const { editor, doc, drag } = testEditor({ onUpdateWallGeometry })
    const target = doc.walls[0].endMm
    const independent = { ...doc.walls[0], id: 'freestanding', roomIds: [], openings: [],
      startMm: { x: 1000, y: 2000 }, endMm: { x: 1000, y: 3500 } }
    doc.walls.push(independent)
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setTool('select', { snapMm: 0 })
    editor.setSelected({ kind: 'wall', id: independent.id })
    drag(independent.endMm, { x: target.x - 20, y: target.y + 15 })
    drag(independent.endMm, { x: 2400, y: 3000 }, true)
    expect(onUpdateWallGeometry.mock.calls).toEqual([
      [independent.id, expect.objectContaining({ endMm: target })],
      [independent.id, expect.objectContaining({ endMm: { x: 2200, y: 3200 } })],
    ])
    editor.dispose()
  })

  it.each(['door', 'window'] as const)('slides a %s along its wall and resizes it using an edge', kind => {
    const onUpdateOpeningGeometry = vi.fn<NonNullable<Editor2DCallbacks['onUpdateOpeningGeometry']>>()
    const { editor, doc, drag } = testEditor({ onUpdateOpeningGeometry })
    doc.walls[0].openings = [{ ...doc.walls[0].openings[0], kind }]
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setTool('select', { snapMm: 0 })
    editor.setSelected(door)
    drag({ x: 4000, y: 900 }, { x: 4600, y: 1650 })
    expect(onUpdateOpeningGeometry.mock.calls).toEqual([[wall.id, door.id, expect.objectContaining({ centerOffsetMm: 1650 })]])
    drag({ x: 4000, y: 1300 }, { x: 4150, y: 1600 })
    expect(onUpdateOpeningGeometry).toHaveBeenCalledTimes(2)
    const [wallId, openingId, patch] = onUpdateOpeningGeometry.mock.calls[1]
    expect([wallId, openingId]).toEqual([wall.id, door.id])
    expect(patch.widthMm).toBeGreaterThan(800)
    expect((patch.centerOffsetMm ?? 900) + patch.widthMm! / 2).toBe(1600)
    editor.dispose()
  })

  it('rotates a prop with Shift and scales it uniformly from a corner within both limits', () => {
    const onTransformProp = vi.fn<NonNullable<Editor2DCallbacks['onTransformProp']>>()
    const { editor, doc, drag } = testEditor({ onTransformProp })
    const center = { x: 2000, y: 2000 }
    doc.props = [prop(table.id, center, { rotationDeg: 0, scale: 1, sizeMm: { width: 2000, depth: 1000, height: 750 } })]
    const view = filterWorldForAudience(doc, 'gm')
    editor.setView(view)
    editor.setTool('select', { snapMm: 0 })
    editor.setSelected(table)
    const handles = computeSelectionHandles2D(view, table, editor.getViewport())
    const rotation = handles.find(h => h.kind === 'rotation')!
    expect(rotation.pointMm.x).toBe(center.x)
    expect(rotation.pointMm.y).toBeLessThan(center.y - 500)
    drag(rotation.pointMm, { x: center.x + 1000, y: center.y - 850 }, true)
    expect(onTransformProp.mock.calls[0]).toEqual([table.id, expect.objectContaining({ rotationDeg: 45 })])
    const corners = rectangle(1000, 1500, 3000, 2500)
    expect(handles.filter(h => h.kind === 'scale').map(h => h.pointMm)).toEqual(expect.arrayContaining(corners))
    expect(handles).toHaveLength(5)
    for (const [factor, expected] of [[1.5, 1.5], [0.1, 0.25], [5, 4]]) {
      drag(corners[2], { x: center.x + factor * 1000, y: center.y + factor * 500 })
      expect(onTransformProp).toHaveBeenLastCalledWith(table.id, expect.objectContaining({ scale: expected }))
    }
    expect(onTransformProp).toHaveBeenCalledTimes(4)
    editor.dispose()
  })

  it('cancels an active vertex drag when setView locks its layer before release', () => {
    const onReshapeRoom = vi.fn()
    const { editor, doc, send, capture } = testEditor({ onReshapeRoom })
    const layer = { id: 'architecture', name: 'Architecture', visible: true, locked: false, order: 0 }
    doc.rooms[0].layerId = layer.id
    doc.layers = [layer]
    editor.setView(filterWorldForAudience(doc, 'gm'))
    editor.setSelected(hall)
    const original = rectangle(0, 0, 4000, 4000)
    const moved = { x: 750, y: 500 }
    let rendered: PointMm[] = []
    editor.setOverlayDrawers([({ view }) => { rendered = view.rooms.find(room => room.id === hall.id)!.polygonMm }])
    send('pointerdown', original[0])
    send('pointermove', moved)
    expect(rendered).toEqual([moved, ...original.slice(1)])
    expect(capture.has(1)).toBe(true)
    doc.layers = [{ ...layer, locked: true }]
    editor.setView(filterWorldForAudience(doc, 'gm'))
    expect(rendered).toEqual(original)
    expect(capture.has(1)).toBe(false)
    send('pointermove', { x: 1000, y: 500 })
    send('pointerup', { x: 1000, y: 500 })
    expect(onReshapeRoom).not.toHaveBeenCalled()
    expect(doc.rooms[0].polygonMm).toEqual(original)
    editor.dispose()
  })

  it('previews a crossing vertex drag with a dashed warning and discards it on release', () => {
    const onReshapeRoom = vi.fn()
    const { editor, doc, send, drag, strokes } = testEditor({ onReshapeRoom })
    const original = rectangle(0, 0, 4000, 4000)
    const valid = { x: 500, y: 500 }, crossing = { x: 4500, y: 2000 }
    const warningPath = [crossing, ...original.slice(1)].map(p => [p.x, p.y])
    editor.setSelected(hall)
    send('pointerdown', original[0])
    send('pointermove', valid)
    strokes.length = 0
    send('pointermove', crossing)
    expect(strokes).toContainEqual(expect.objectContaining({
      color: '#ff7775', path: warningPath, dash: expect.arrayContaining([expect.any(Number)]),
    }))
    expect(onReshapeRoom).not.toHaveBeenCalled()
    strokes.length = 0
    send('pointerup', crossing)
    expect(strokes.some(stroke => stroke.color === '#ff7775')).toBe(false)
    expect(onReshapeRoom).not.toHaveBeenCalled()
    expect(doc.rooms[0].polygonMm).toEqual(original)
    drag(original[0], valid)
    expect(onReshapeRoom.mock.calls).toEqual([[hall.id, [valid, ...original.slice(1)]]])
    editor.dispose()
  })

  it.each(['locked', 'player'] as const)('refuses handles and geometry edits in the %s view', mode => {
    const onReshapeRoom = vi.fn(), onMoveRoom = vi.fn()
    const { editor, doc, drag, send } = testEditor({ onReshapeRoom, onMoveRoom })
    if (mode === 'locked') {
      doc.layers = [{ id: 'fixed', name: 'Fixed', visible: true, locked: true, order: 0 }]
      doc.rooms[0].layerId = 'fixed'
    }
    const view = filterWorldForAudience(doc, mode === 'locked' ? 'gm' : 'player')
    editor.setView(view)
    editor.setSelected(hall)
    expect(computeSelectionHandles2D(view, hall, editor.getViewport())).toEqual([])
    const vertex = doc.rooms[0].polygonMm[0]
    drag(vertex, { x: 500, y: 250 })
    send('contextmenu', vertex)
    drag({ x: 500, y: 2500 }, { x: 750, y: 2750 })
    expect(onReshapeRoom).not.toHaveBeenCalled()
    expect(onMoveRoom).not.toHaveBeenCalled()
    editor.dispose()
  })
})

describe('Canvas2D prop scatter brush', () => {
  const scatter = { radiusMm: 600, spacingMm: 400, maxCount: 12, variantCount: 3,
    scaleMin: 0.85, scaleMax: 1.15, randomRotation: false }

  function paintStroke() {
    const onScatterProps = vi.fn<NonNullable<Editor2DCallbacks['onScatterProps']>>()
    const onCreate = vi.fn()
    const { editor, doc, send } = testEditor({ onScatterProps, onCreate })
    const existing = doc.props[0].positionMm
    const end = { x: existing.x + 4000, y: existing.y }
    editor.setTool('prop-scatter', { scatter, snapMm: 0 })
    send('pointerdown', existing)
    send('pointermove', { x: existing.x + 1500, y: existing.y })
    send('pointermove', end)
    expect(onScatterProps).not.toHaveBeenCalled()
    send('pointerup', end)
    expect(onScatterProps).toHaveBeenCalledTimes(1)
    expect(onCreate).not.toHaveBeenCalled()
    const [placements] = onScatterProps.mock.calls[0]
    expect(placements.length).toBeGreaterThan(1)
    expect(placements.length).toBeLessThanOrEqual(scatter.maxCount)
    for (const [i, p] of placements.entries()) {
      const { x, y } = p.positionMm
      expect(Number.isInteger(x) && Number.isInteger(y)).toBe(true)
      const nearestX = Math.max(existing.x, Math.min(end.x, x))
      expect(Math.hypot(x - nearestX, y - existing.y)).toBeLessThanOrEqual(scatter.radiusMm)
      expect(Math.hypot(x - existing.x, y - existing.y)).toBeGreaterThanOrEqual(scatter.spacingMm * 0.75)
      for (const other of placements.slice(0, i)) {
        expect(Math.hypot(x - other.positionMm.x, y - other.positionMm.y)).toBeGreaterThanOrEqual(scatter.spacingMm)
      }
      expect(p.rotationDeg).toBe(0)
      expect([0, 1, 2]).toContain(p.variantIndex)
      expect(p.scale).toBeGreaterThanOrEqual(scatter.scaleMin)
      expect(p.scale).toBeLessThanOrEqual(scatter.scaleMax)
    }
    editor.dispose()
    return placements
  }

  it('replays the same stroke deterministically and commits one spaced batch on release', () => {
    const first = paintStroke()
    expect(paintStroke()).toEqual(first)
  })

  it('paints translucent scatter stamps during the stroke and commits the previewed variants', () => {
    const onScatterProps = vi.fn<NonNullable<Editor2DCallbacks['onScatterProps']>>()
    const { editor, send, fills } = testEditor({ onScatterProps })
    const tints = ['#dd3377', '#338855']
    const previewStamps = tints.map(tint => ({ category: 'bed' as const, tint,
      sizeMm: { width: 600, depth: 900, height: 300 } }))
    editor.setTool('prop-scatter', { scatter: { ...scatter, variantCount: tints.length, previewStamps } })
    const end = { x: 3500, y: 2400 }
    send('pointerdown', { x: 500, y: 2400 })
    fills.length = 0
    send('pointermove', end)
    const stamps = fills.filter(fill => tints.some(tint => tint === fill.color))
    expect(stamps.length).toBeGreaterThan(0)
    expect(stamps.every(fill => fill.alpha > 0 && fill.alpha < 1)).toBe(true)
    expect(onScatterProps).not.toHaveBeenCalled()
    fills.length = 0
    send('pointerup', end)
    expect(onScatterProps).toHaveBeenCalledTimes(1)
    const [placements] = onScatterProps.mock.calls[0]
    for (const [variant, tint] of tints.entries()) {
      expect(stamps.filter(fill => fill.color === tint)).toHaveLength(placements.filter(p => p.variantIndex === variant).length)
    }
    expect(fills.some(fill => tints.some(tint => tint === fill.color))).toBe(false)
    editor.dispose()
  })

  it('discards a cancelled stroke and commits a subsequent single tap', () => {
    const onScatterProps = vi.fn<NonNullable<Editor2DCallbacks['onScatterProps']>>()
    const { editor, send, tap } = testEditor({ onScatterProps })
    editor.setTool('prop-scatter', { scatter })
    const start = { x: 2000, y: 2400 }, end = { x: 3300, y: 2400 }
    send('pointerdown', start)
    send('pointermove', end)
    send('pointercancel', end)
    send('pointerup', end)
    expect(onScatterProps).not.toHaveBeenCalled()
    tap(start)
    expect(onScatterProps).toHaveBeenCalledTimes(1)
    expect(onScatterProps.mock.calls[0][0].length).toBeGreaterThan(0)
    editor.dispose()
  })
})

describe('patches floor relief clipping, raster surfaceTheme, and airborne badge zoom clamping', () => {
  it('clips heightfield contours and hillshade to patch outlines on patches floors', () => {
    const doc = createBlankWorld()
    doc.floors[0].terrainDomain = 'patches'
    const cols = 10, rows = 10
    const samples = Array.from({ length: cols * rows }, (_, i) => (i % cols) * 1000)
    doc.floors[0].heightfield = { originMm: { x: 0, y: 0 }, cellSizeMm: 1000, cols, rows, rleMm: encodeHeightfieldRle(samples) }
    doc.rooms = []
    doc.walls = []
    doc.props = []
    doc.paths = []
    doc.lights = []
    doc.notes = []
    doc.enclosures = []
    doc.terrainAreas = [{
      id: 'island', floorId: doc.floors[0].id, kind: 'ground', material: 'ground-grass',
      polygonMm: rectangle(2000, 2000, 7000, 7000), elevationMm: 0, priority: 1, visibility: 'public',
    }]
    const viewport = { centerMm: { x: 4500, y: 4500 }, zoomPxPerM: 40, widthPx: 400, heightPx: 400 }

    const clipped = recordingContext()
    const clipRules: (CanvasFillRule | undefined)[] = []
    const clipSpy = vi.spyOn(clipped.ctx, 'clip').mockImplementation((...args) => {
      clipRules.push(typeof args[0] === 'string' ? args[0] : undefined)
    })
    renderWorldView2D(clipped.ctx, filterWorldForAudience(doc, 'player'), viewport, { showGrid: false, transparentBackground: true })
    expect(clipSpy).toHaveBeenCalledTimes(2) // board clip + patches evenodd clip
    expect(clipRules).toContain('evenodd')

    // Verify the evenodd clip path traces the exact painted island polygon instead of the full heightfield.
    const moved = { ...doc, terrainAreas: [{ ...doc.terrainAreas[0], polygonMm: rectangle(0, 0, 500, 500) }] }
    const outside = recordingContext()
    const clippedPoints: PointMm[] = []
    const moveTo = outside.ctx.moveTo.bind(outside.ctx)
    const lineTo = outside.ctx.lineTo.bind(outside.ctx)
    let recordingPatch = false
    let currentPath: PointMm[] = []
    vi.spyOn(outside.ctx, 'beginPath').mockImplementation(() => { currentPath = [] })
    vi.spyOn(outside.ctx, 'moveTo').mockImplementation((x, y) => { currentPath.push({ x, y }); moveTo(x, y) })
    vi.spyOn(outside.ctx, 'lineTo').mockImplementation((x, y) => { currentPath.push({ x, y }); lineTo(x, y) })
    vi.spyOn(outside.ctx, 'clip').mockImplementation((...args: unknown[]) => {
      if (args[0] === 'evenodd') {
        recordingPatch = true
        clippedPoints.push(...currentPath)
      }
    })
    renderWorldView2D(outside.ctx, filterWorldForAudience(moved, 'player'), viewport, { showGrid: false, transparentBackground: true })
    expect(recordingPatch).toBe(true)
    expect(clippedPoints.length).toBeGreaterThanOrEqual(4)
    expect(Math.max(...clippedPoints.map(p => p.x))).toBeLessThanOrEqual(500)
    expect(Math.max(...clippedPoints.map(p => p.y))).toBeLessThanOrEqual(500)
  })

  it('forwards surfaceTheme in renderWorldView2DToCanvas so exports use cream paper instead of olive board', async () => {
    const doc = createBlankWorld()
    doc.floors[0].nature = undefined
    doc.rooms = []
    doc.walls = []
    doc.terrainAreas = []
    const { ctx, fills } = recordingContext()
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) })
    try {
      await renderWorldView2DToCanvas(filterWorldForAudience(doc, 'player'), { pixelPerMeter: 20, showGrid: false, surfaceTheme: 'light' })
      expect(fills.some(fill => fill.color === '#efe9d8')).toBe(true)
      expect(fills.some(fill => fill.color === '#5b5943')).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('scales airborne altitude badges down smoothly when zoomed far out on mobile', () => {
    const doc = createBlankWorld()
    doc.floors[0].boundsMm = { x: 0, y: 0, width: 104000, height: 88000 }
    doc.rooms = []
    doc.walls = []
    doc.props = [{
      id: 'ferry', floorId: doc.floors[0].id, name: '浮空渡船', category: 'generic',
      positionMm: { x: 25000, y: 26000 }, elevationMm: 14300, rotationDeg: 0,
      sizeMm: { width: 2000, depth: 2000, height: 1500 }, layer: 'object', visibility: 'public', airborne: true,
    }]
    const measureBadgeFont = (zoomPxPerM: number) => {
      const { ctx } = recordingContext()
      let capturedFont = ''
      const fillText = ctx.fillText.bind(ctx)
      vi.spyOn(ctx, 'fillText').mockImplementation((text, ...rest) => {
        if (String(text).includes('14.3')) capturedFont = ctx.font
        return fillText(text, ...rest)
      })
      renderWorldView2D(ctx, filterWorldForAudience(doc, 'player'),
        { centerMm: { x: 25000, y: 26000 }, zoomPxPerM, widthPx: 390, heightPx: 844 },
        { showGrid: false, transparentBackground: true })
      const match = /([\d.]+)px/.exec(capturedFont)
      return match ? Number(match[1]) : 0
    }
    const desktopPx = measureBadgeFont(14)
    const mobilePx = measureBadgeFont(3.2)
    expect(desktopPx).toBeCloseTo(11 * 1000 / 14, 1)
    expect(mobilePx).toBeCloseTo(11 * (1000 / 3.2) * 0.55, 1)
    // Screen-space font size: 11px on desktop, compact 6.05px on zoomed-out mobile.
    expect(desktopPx * 14 / 1000).toBeCloseTo(11, 1)
    expect(mobilePx * 3.2 / 1000).toBeLessThan(7)
    expect(mobilePx * 3.2 / 1000).toBeGreaterThanOrEqual(5.5)
  })
})

describe('Canvas2D hit-stack, Alt+Click overlap cycling, and eyedropper', () => {
  it('orders hitTestStackWorldView2D top-to-bottom matching hitTestWorldView2D[0] across all entity kinds', () => {
    const doc = world()
    const pt = { x: 4000, y: 900 }
    doc.props.push(
      prop('top-prop', pt, { layer: 'canopy', elevationMm: 100 }),
      prop('mid-prop', pt, { layer: 'object', elevationMm: 0 }),
    )
    doc.notes = [{ id: 'note-1', floorId, positionMm: pt, kind: 'note', visibility: 'public', text: 'N' }]
    doc.lights = [{ id: 'light-1', floorId, positionMm: pt, elevationMm: 0, color: '#fff', radiusMm: 2000, intensity: 1, visibility: 'public' }]
    doc.paths = [{
      id: 'stairs-1', floorId, kind: 'stairs', material: 'stone-floor',
      centerlineMm: [{ x: 3500, y: 900 }, { x: 4500, y: 900 }], widthMm: 1000, elevationMm: 0, visibility: 'public',
    }]
    doc.terrainAreas = [
      { id: 'water-1', floorId, kind: 'water', material: 'water-stream', polygonMm: rectangle(3000, 0, 5000, 2000), elevationMm: -200, priority: 1, visibility: 'public' },
      { id: 'ground-1', floorId, kind: 'ground', material: 'ground-grass', polygonMm: rectangle(0, 0, 6000, 4000), elevationMm: 0, priority: 0, visibility: 'public' },
    ]
    doc.privacyMasks = [{ id: 'gm-mask', floorId, polygonMm: rectangle(3000, 0, 5000, 2000), preservePublicRooms: false }]

    const gm = filterWorldForAudience(doc, 'gm')
    const stack = hitTestStackWorldView2D(gm, pt, 0)
    expect(stack[0]).toEqual(hitTestWorldView2D(gm, pt, 0))
    expect(stack).toEqual([
      { kind: 'opening', id: 'door', wallId: 'partition' },
      { kind: 'prop', id: 'top-prop' },
      { kind: 'prop', id: 'mid-prop' },
      { kind: 'note', id: 'note-1' },
      { kind: 'light', id: 'light-1' },
      { kind: 'wall', id: 'partition' },
      { kind: 'path', id: 'stairs-1' },
      { kind: 'terrainArea', id: 'water-1' },
      { kind: 'terrainArea', id: 'ground-1' },
      { kind: 'privacyMask', id: 'gm-mask:0' },
    ])

    // Empty spot returns [] matching null from hitTestWorldView2D
    expect(hitTestStackWorldView2D(gm, { x: -5000, y: -5000 }, 0)).toEqual([])
    expect(hitTestWorldView2D(gm, { x: -5000, y: -5000 }, 0)).toBeNull()

    // Player privacy mask blocks entities underneath
    const player = filterWorldForAudience(doc, 'player')
    expect(hitTestStackWorldView2D(player, pt, 0)).toEqual([hitTestWorldView2D(player, pt, 0)])
    expect(hitTestStackWorldView2D(player, pt, 0)).toEqual([{ kind: 'privacyMask', id: 'mask:0' }])
  })

  it('cycles overlapping hits on Alt+LeftClick without starting a drag and includes hits in contextmenu', () => {
    const onOverlapCycle = vi.fn()
    const onBatchMove = vi.fn()
    const onContextMenu = vi.fn()
    const { editor, doc, send, tap } = testEditor({ onOverlapCycle, onBatchMove, onContextMenu })
    const pt = { x: 1000, y: 1000 }
    doc.props.push(prop('lower-table', pt, { layer: 'ground', elevationMm: 0 }))
    editor.setView(filterWorldForAudience(doc, 'gm'))

    const expected = hitTestStackWorldView2D(filterWorldForAudience(doc, 'gm'), pt, Math.min(420, 6500 / editor.getViewport().zoomPxPerM))
    expect(expected.length).toBeGreaterThanOrEqual(2)

    tap(pt, false, true)
    expect(onOverlapCycle).toHaveBeenLastCalledWith({ hit: expected[0], index: 0, total: expected.length })

    tap(pt, false, true)
    expect(onOverlapCycle).toHaveBeenLastCalledWith({ hit: expected[1], index: 1, total: expected.length })
    expect(onBatchMove).not.toHaveBeenCalled()

    send('contextmenu', pt)
    expect(onContextMenu).toHaveBeenCalledWith(expect.objectContaining({
      hit: expected[0],
      hits: expected,
    }))
    editor.dispose()
  })

  it('tracks last pointer world coordinate and handles eyedropper hover, pick, right-click and Escape cleanly', () => {
    const onEyedropperHover = vi.fn()
    const onEyedropperPick = vi.fn()
    const onSelect = vi.fn()
    const onContextMenu = vi.fn()
    const { editor, canvas, doc, send, key } = testEditor(
      { onEyedropperHover, onEyedropperPick, onSelect, onContextMenu },
      1,
    )
    const pt = doc.props[0].positionMm

    expect(editor.getLastPointerWorldMm()).toBeNull()
    send('pointermove', pt)
    expect(editor.getLastPointerWorldMm()).toEqual(pt)

    editor.setEyedropperActive(true)
    expect(canvas.style.cursor).toBe('crosshair')

    send('pointermove', pt)
    expect(onEyedropperHover).toHaveBeenLastCalledWith(expect.objectContaining({ worldMm: pt, hit: { kind: 'prop', id: 'table' } }))

    send('pointerdown', pt)
    expect(onEyedropperPick).toHaveBeenCalledWith({ worldMm: pt, hit: { kind: 'prop', id: 'table' } })
    expect(onSelect).not.toHaveBeenCalled()

    canvas.dispatchEvent(new Event('pointerleave'))
    expect(onEyedropperHover).toHaveBeenLastCalledWith(null)

    // Right click cancels eyedropper without opening context menu
    send('contextmenu', pt)
    expect(onContextMenu).not.toHaveBeenCalled()
    expect(canvas.style.cursor).toBe('')

    // Escape cancels eyedropper cleanly
    editor.setEyedropperActive(true)
    expect(canvas.style.cursor).toBe('crosshair')
    key('Escape')
    expect(canvas.style.cursor).toBe('')
    editor.dispose()
  })

  it('stores and applies setOnionSkin to rendering and restores cursor on dispose', () => {
    const { editor, canvas, doc, strokes } = testEditor({}, 1)
    const refView = filterWorldForAudience(doc, 'gm')
    editor.setOnionSkin({ view: refView, label: 'B1', direction: 'below' })
    expect(strokes.some(s => s.color === 'rgba(42, 118, 134, 0.34)')).toBe(true)

    editor.setEyedropperActive(true)
    expect(canvas.style.cursor).toBe('crosshair')
    editor.dispose()
    expect(canvas.style.cursor).toBe('')
  })
})

describe('Canvas2D M3-B cavern holes, carve brush, and prop-line interactions', () => {
  it('excludes room.holesMm pillar cutouts from room floor hit testing', () => {
    const doc = world()
    doc.rooms = [{
      id: 'cavern-1',
      floorId,
      name: 'Cavern',
      purpose: 'cavern',
      carveKind: 'cavern',
      polygonMm: rectangle(0, 0, 6000, 6000),
      holesMm: [rectangle(2000, 2000, 4000, 4000)],
      elevationMm: 0,
      floorMaterial: 'dirt-floor',
      visibility: 'public',
    }]
    doc.walls = []
    doc.props = []
    const view = filterWorldForAudience(doc, 'gm')

    expect(hitTestWorldView2D(view, { x: 1000, y: 1000 }, 0)).toEqual({ kind: 'room', id: 'cavern-1' })
    expect(hitTestWorldView2D(view, { x: 3000, y: 3000 }, 0)).toBeNull()
    expect(hitTestStackWorldView2D(view, { x: 1000, y: 1000 }, 0)).toEqual([{ kind: 'room', id: 'cavern-1' }])
    expect(hitTestStackWorldView2D(view, { x: 3000, y: 3000 }, 0)).toEqual([])
  })

  it('samples evenly spaced tangent-aligned ghost stamps along a prop-line polyline', () => {
    const stamp = {
      category: 'wooden-fence' as const,
      sizeMm: { width: 800, depth: 180, height: 1000 },
      positionMm: { x: 0, y: 0 },
      rotationDeg: 0,
    }
    const stamps = samplePropLineStamps2D(
      [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 2000 }],
      { spacingMm: 1000, stamp },
    )
    expect(stamps.length).toBeGreaterThanOrEqual(4)
    expect(stamps[0].positionMm).toEqual({ x: 0, y: 0 })
    expect(stamps[0].rotationDeg).toBeCloseTo(0)
    const vertical = stamps.find(s => s.positionMm.y > 500)
    expect(vertical?.rotationDeg).toBeCloseTo(90)
  })

  it('emits room-carve drafts for brush, Alt-erase flip, rect erase, polygon add, and preserves plain room', () => {
    const onCreate = vi.fn()
    const { editor, send, key } = testEditor({ onCreate }, 1)

    // 1. Plain room (no roomCarve) keeps backward-compatible { tool: 'room', polygonMm }
    editor.setTool('room', { shapeMode: 'rect', snapMm: 0 })
    send('pointerdown', { x: 100, y: 4500 })
    send('pointermove', { x: 1600, y: 5500 })
    send('pointerup', { x: 1600, y: 5500 })
    expect(onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ tool: 'room', polygonMm: expect.any(Array) }))

    // 2. Room carve brush add
    editor.setTool('room', {
      shapeMode: 'brush',
      roomCarve: { carveKind: 'cavern', operation: 'add', brushWidthMm: 1200 },
    })
    send('pointerdown', { x: 1000, y: 1000 })
    send('pointermove', { x: 2400, y: 1000 })
    send('pointerup', { x: 2400, y: 1000 })
    expect(onCreate).toHaveBeenLastCalledWith({
      kind: 'room-carve',
      operation: 'add',
      mode: 'brush',
      polygonMm: expect.any(Array),
    })

    // 3. Holding Alt during brush drag temporarily flips add -> erase
    send('pointerdown', { x: 1000, y: 1500 })
    key('Alt')
    send('pointermove', { x: 2200, y: 1500 }, false, 1, true)
    send('pointerup', { x: 2200, y: 1500 }, false, 1, true)
    expect(onCreate).toHaveBeenLastCalledWith({
      kind: 'room-carve',
      operation: 'erase',
      mode: 'brush',
      polygonMm: expect.any(Array),
    })

    // 4. Rect erase mode
    editor.setTool('room', {
      shapeMode: 'rect',
      snapMm: 0,
      roomCarve: { carveKind: 'dungeon', operation: 'erase', brushWidthMm: 1200 },
    })
    send('pointerdown', { x: 500, y: 500 })
    send('pointermove', { x: 1500, y: 1500 })
    send('pointerup', { x: 1500, y: 1500 })
    expect(onCreate).toHaveBeenLastCalledWith({
      kind: 'room-carve',
      operation: 'erase',
      mode: 'rect',
      polygonMm: expect.any(Array),
    })

    // 5. Polygon explicit merge add mode
    editor.setTool('room', {
      shapeMode: 'polygon',
      snapMm: 0,
      roomCarve: { carveKind: 'cavern', operation: 'add', brushWidthMm: 1200, mergeExplicit: true },
    })
    for (const pt of [{ x: 0, y: 0 }, { x: 1800, y: 0 }, { x: 1800, y: 1400 }]) {
      send('pointerdown', pt)
      send('pointerup', pt)
      send('click', pt)
    }
    expect(editor.finishDraft()).toBe(true)
    expect(onCreate).toHaveBeenLastCalledWith({
      kind: 'room-carve',
      operation: 'add',
      mode: 'polygon',
      polygonMm: [{ x: 0, y: 0 }, { x: 1800, y: 0 }, { x: 1800, y: 1400 }],
    })
    editor.dispose()
  })

  it('emits prop-line drafts when dragging with the prop-line tool', () => {
    const onCreate = vi.fn()
    const { editor, send } = testEditor({ onCreate })
    editor.setTool('prop-line', {
      propLine: {
        spacingMm: 800,
        stamp: {
          category: 'wooden-fence',
          sizeMm: { width: 700, depth: 160, height: 1000 },
          positionMm: { x: 0, y: 0 },
          rotationDeg: 0,
        },
      },
    })
    send('pointerdown', { x: 500, y: 500 })
    send('pointermove', { x: 1800, y: 500 })
    send('pointermove', { x: 2600, y: 1200 })
    send('pointerup', { x: 2600, y: 1200 })
    expect(onCreate).toHaveBeenLastCalledWith({
      kind: 'prop-line',
      pointsMm: expect.arrayContaining([expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) })]),
    })
    const last = onCreate.mock.calls.at(-1)?.[0]
    expect(last.pointsMm.length).toBeGreaterThanOrEqual(2)
    editor.dispose()
  })
})
