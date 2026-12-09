import { describe, expect, it, vi } from 'vitest'
import { filterWorldForAudience } from '../../core/audience.js'
import type { OpeningV2, PathV2, PointMm, PropV2, WallV2, WorldDocumentV2 } from '../../core/world.js'
import { computePinchViewport, findClosestWallSnap, hitTestRectWorldView2D, hitTestWorldView2D, SceneweaveCanvas2DEditor, screenToWorldMm, snapPointMm, worldMmToScreen } from './editor2d.js'
import type { Editor2DCallbacks } from './editor2d.js'
import { renderWorldView2D, renderWorldView2DToCanvas } from './renderer2d.js'
import type { TextureCache2D, Viewport2D } from './renderer2d.js'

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
  const strokes: { width: number; alpha: number; clipDepth: number; path: number[][]; dash: number[] }[] = []
  let points: number[][] = []
  const state = { fillStyle: '', globalAlpha: 1, globalCompositeOperation: 'source-over', lineWidth: 1, clipDepth: 0, dash: [] as number[] }
  const stack: typeof state[] = []
  const record = (rule?: CanvasFillRule) => fills.push({ color: state.fillStyle, alpha: state.globalAlpha,
    composite: state.globalCompositeOperation, rule })
  const noop = () => undefined
  const context = Object.assign(state, {
    save: () => stack.push({ fillStyle: state.fillStyle, globalAlpha: state.globalAlpha, globalCompositeOperation: state.globalCompositeOperation,
      lineWidth: state.lineWidth, clipDepth: state.clipDepth, dash: state.dash }),
    restore: () => Object.assign(state, stack.pop()),
    fill: record, fillRect: () => record(), fillText: (text: string) => labels.push(text),
    measureText: (text: string) => ({ width: text.length * 6 }),
    createRadialGradient: () => ({ addColorStop: noop }), createLinearGradient: () => ({ addColorStop: noop }),
    setLineDash: (dash: number[]) => { state.dash = dash }, setTransform: noop, clearRect: noop, translate: noop, scale: noop, rotate: noop,
    rect: noop, roundRect: noop, strokeRect: noop, beginPath: () => { points = [] }, closePath: noop,
    moveTo: (x: number, y: number) => points.push([x, y]), lineTo: (x: number, y: number) => points.push([x, y]),
    quadraticCurveTo: (...coords: number[]) => points.push(coords), arc: noop, ellipse: noop, clip: () => state.clipDepth++,
    stroke: () => strokes.push({ width: state.lineWidth, alpha: state.globalAlpha, clipDepth: state.clipDepth, path: points.slice(), dash: state.dash }),
  })
  return { ctx: context as unknown as CanvasRenderingContext2D, strokes, fills, labels }
}

function testEditor(callbacks: Editor2DCallbacks) {
  const { ctx, strokes } = recordingContext()
  const rect = { left: 32, top: 48, width: 900, height: 650 }
  const capture = new Set<number>()
  const canvas = Object.assign(new EventTarget(), {
    width: rect.width, height: rect.height, style: { touchAction: '', width: '', height: '' }, ownerDocument: { defaultView: null },
    getContext: () => ctx, getBoundingClientRect: () => rect, focus: vi.fn(), hasAttribute: () => true,
    setPointerCapture: (id: number) => capture.add(id), releasePointerCapture: (id: number) => capture.delete(id),
    hasPointerCapture: (id: number) => capture.has(id),
  })
  const doc = selectionWorld()
  const editor = new SceneweaveCanvas2DEditor(canvas as unknown as HTMLCanvasElement, {
    ...callbacks, view: filterWorldForAudience(doc, 'gm'), renderOptions: { showGrid: false, transparentBackground: true },
  })
  function send(type: string, worldMm: PointMm, shiftKey = false, detail = 1) {
    const px = worldMmToScreen(worldMm, editor.getViewport())
    const event = Object.assign(new Event(type, { cancelable: true }), {
      clientX: rect.left + px.x, clientY: rect.top + px.y, button: type === 'contextmenu' ? 2 : 0, pointerId: 1, shiftKey, detail,
    })
    canvas.dispatchEvent(event)
    return event
  }
  function tap(worldMm: PointMm, shiftKey = false) {
    send('pointerdown', worldMm, shiftKey)
    send('pointerup', worldMm, shiftKey)
  }
  function touch(type: string, pointerId: number, px: PointMm) {
    canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), {
      pointerType: 'touch', pointerId, button: 0, clientX: rect.left + px.x, clientY: rect.top + px.y,
    }))
  }
  return { editor, ctx, doc, strokes, send, tap, touch, capture }
}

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
    expect(shore[0].width).toBeGreaterThan(shore[1].width)
    expect(shore[0].alpha).toBeLessThan(shore[1].alpha)
    expect(shore.filter(stroke => stroke.path.some(p => p.length === 4))).toHaveLength(2)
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
    send('pointerdown', start, true)
    send('pointermove', end, true)
    expect(stroke).toHaveBeenCalledWith(end.x, end.y, 900, 1400)
    expect(onSelectionChange).toHaveBeenCalledTimes(2)
    send('pointerup', end, true)
    expect(onSelectionChange).toHaveBeenLastCalledWith([table, lamp, memo])
    send('pointerdown', start)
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
      worldMm, hit: { kind: 'privacyMask', id: 'mask:0' } })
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
    send('pointerdown', doc.props[0].positionMm)
    send('pointerup', { x: 1250, y: 1200 })
    expect(onMoveProp).toHaveBeenCalledWith(table.id, { x: 1250, y: 1200 })
    editor.dispose()
  })
})

describe('Canvas2D privacy composition', () => {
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
      renderWorldView2D(ctx, view, frame, { transparentBackground: true, showGrid: false })
      expect(labels).toEqual(audience === 'gm' ? ['S'] : [])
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
    const tint = fills.findIndex(fill => fill.color === 'rgba(30, 48, 89, 0.45)')
    expect(tint).toBeGreaterThanOrEqual(0)
    const mask = fills.findIndex(fill => fill.color === '#14161a')
    expect(mask).toBeGreaterThan(tint)
    expect(fills[mask]).toEqual({ color: '#14161a', alpha: 1, composite: 'source-over', rule: 'evenodd' })
    expect(labels).toEqual(['Hall'])
    expect(view.privacyMasks[0].holesMm).toHaveLength(1)
  })
})
