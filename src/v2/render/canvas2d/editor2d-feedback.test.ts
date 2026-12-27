import { describe, expect, it, vi } from 'vitest'
import {
  filterWorldForAudience, MAX_FLUID_CENTERLINE_POINTS, resolveFluidSettings,
  type OpeningV2, type PointMm, type TerrainAreaV2, type WallV2, type WorldDocumentV2,
} from '@sceneweave/core'
import {
  SceneweaveCanvas2DEditor, screenToWorldMm, worldMmToScreen,
  type Canvas2DEditorOptions,
} from './index.js'
import { beginFluidCanvasGesture, fluidCanvasDraft } from './fluid-edit2d.js'
import { canvasFluidField } from './fluid-paint.js'

const floorId = 'ground'
const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
]

function makeCtx() {
  const labels: string[] = []
  const fillText = vi.fn((text: string, _x: number, _y: number, _maxWidth?: number) => { labels.push(text) })
  const roundRect = vi.fn()
  const ctx = new Proxy({
    canvas: { width: 900, height: 650 },
    measureText: (text: string) => ({ width: text.length * 7 }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    createPattern: () => ({ setTransform: () => {} }),
    getLineDash: () => [],
    fillText,
    roundRect,
    strokeText: (text: string) => { labels.push(String(text)) },
    save: () => {},
    restore: () => {},
    setTransform: () => {},
    transform: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => {},
    clip: () => {},
    fill: () => {},
    stroke: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    clearRect: () => {},
    setLineDash: () => {},
    drawImage: () => {},
  }, {
    get(target, prop) {
      if (prop in target) return (target as Record<PropertyKey, unknown>)[prop]
      return () => {}
    },
    set() {
      return true
    },
  })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, labels, fillText, roundRect }
}

function makeWorld(): WorldDocumentV2 {
  const door: OpeningV2 = {
    id: 'door-1', wallId: 'wall-main', kind: 'door', centerOffsetMm: 1000, widthMm: 900,
    sillMm: 0, heightMm: 2000, state: 'closed', locked: false, secret: false, revealed: true,
  }
  const walls: WallV2[] = [
    {
      id: 'wall-main', floorId, startMm: { x: 0, y: 0 }, endMm: { x: 4000, y: 0 },
      thicknessMm: 240, heightMm: 2600, elevationMm: 0, style: 'tavern-masonry', roomIds: ['room-1'],
      blocksSight: true, blocksMovement: true, openings: [door],
    },
    {
      id: 'wall-short', floorId, startMm: { x: 5000, y: 0 }, endMm: { x: 5600, y: 0 },
      thicknessMm: 240, heightMm: 2600, elevationMm: 0, style: 'tavern-masonry', roomIds: [],
      blocksSight: true, blocksMovement: true, openings: [],
    },
  ]
  const water: TerrainAreaV2 = {
    id: 'water-1', floorId, kind: 'water', polygonMm: rect(1000, 3000, 5000, 5000),
    material: 'water-stream', elevationMm: 0, priority: 1, visibility: 'public',
    fluid: { liquid: 'water', mode: 'river', bank: 'auto', centerlineMm: [{ x: 1200, y: 4000 }, { x: 4800, y: 4000 }] },
  }
  return {
    format: 'sceneweave-world', schemaVersion: 2, id: 'feedback-test', name: 'Feedback Test', packId: 'fantasy-medieval',
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 135, sunElevationDeg: 60 },
    floors: [{ id: floorId, name: 'Ground', index: 0, elevationMm: 0, boundsMm: { x: 0, y: 0, width: 8000, height: 6000 } }],
    buildings: [],
    rooms: [{
      id: 'room-1', floorId, name: 'Room 1', purpose: 'hall', polygonMm: rect(0, 0, 4000, 2000),
      elevationMm: 0, floorMaterial: 'wood-floor', visibility: 'public',
    }],
    walls,
    props: [{
      id: 'prop-1', floorId, name: 'Table', category: 'trestle-table', positionMm: { x: 2000, y: 1000 },
      sizeMm: { width: 1000, depth: 600, height: 750 }, elevationMm: 0, rotationDeg: 0, layer: 'object', visibility: 'public',
    }],
    assets: {}, lights: [], notes: [],
    paths: [{ id: 'path-1', floorId, kind: 'road', centerlineMm: [{ x: 6000, y: 1000 }, { x: 7500, y: 1000 }], widthMm: 1000, elevationMm: 0, material: 'ground-gravel', visibility: 'public' }],
    terrainAreas: [water],
    privacyMasks: [],
    layers: [],
  }
}

function createHarness(options: Canvas2DEditorOptions = {}, doc = makeWorld()) {
  const { ctx, labels, fillText, roundRect } = makeCtx()
  const host = Object.assign(new EventTarget(), { devicePixelRatio: 1 })
  const ownerDocument: { defaultView: typeof host; activeElement?: EventTarget } = { defaultView: host }
  const bounds = { left: 0, top: 0, width: 900, height: 650 }
  const capture = new Set<number>()
  const canvas = Object.assign(new EventTarget(), {
    width: bounds.width, height: bounds.height, style: { touchAction: '', width: '', height: '' }, ownerDocument,
    getContext: () => ctx, getBoundingClientRect: () => bounds,
    focus: vi.fn(() => { ownerDocument.activeElement = canvas }), hasAttribute: () => true,
    setPointerCapture: (id: number) => capture.add(id), releasePointerCapture: (id: number) => capture.delete(id),
    hasPointerCapture: (id: number) => capture.has(id),
  })
  const onDrawingError = vi.fn()
  const onCreate = vi.fn()
  const editor = new SceneweaveCanvas2DEditor(canvas as unknown as HTMLCanvasElement, {
    onDrawingError, onCreate, ...options,
    view: filterWorldForAudience(doc, 'gm'),
    renderOptions: { showGrid: false, transparentBackground: true },
  })

  function send(type: string, worldMm: PointMm, extra: { shiftKey?: boolean; altKey?: boolean; detail?: number; button?: number } = {}) {
    const px = worldMmToScreen(worldMm, editor.getViewport())
    const event = Object.assign(new Event(type, { cancelable: true }), {
      clientX: bounds.left + px.x, clientY: bounds.top + px.y, button: extra.button ?? (type === 'contextmenu' ? 2 : 0),
      pointerId: 1, shiftKey: !!extra.shiftKey, altKey: !!extra.altKey, detail: extra.detail ?? 1,
    })
    canvas.dispatchEvent(event)
    return event
  }

  function drag(from: PointMm, to: PointMm, altKey = false) {
    send('pointerdown', from, { altKey })
    send('pointermove', to, { altKey })
    send('pointerup', to, { altKey })
  }

  function click(point: PointMm, detail = 1) {
    send('pointerdown', point)
    send('pointerup', point)
    send('click', point, { detail })
  }

  function key(k: string) {
    host.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: k }))
  }

  return { editor, doc, labels, fillText, roundRect, onDrawingError, onCreate, send, drag, click, key }
}

describe('editor2d tiered feedback & silent failure elimination', () => {
  it('distinguishes rectangle tap vs snapped-to-zero drag vs room boundary conflict', () => {
    const { editor, labels, onDrawingError, drag, send } = createHarness()
    editor.setTool('room', { shapeMode: 'rect', snapMm: 1000 })

    // Short tap
    send('pointerdown', { x: 6000, y: 3000 })
    send('pointerup', { x: 6000, y: 3000 })
    expect(onDrawingError).toHaveBeenLastCalledWith('请按住拖动拉出矩形范围')

    // Small drag collapsed by 1 m snap
    labels.length = 0
    send('pointerdown', { x: 6000, y: 3000 })
    send('pointermove', { x: 6200, y: 3200 })
    expect(labels.some(text => text.includes('宽或高被吸附为 0（当前步长 1 m）'))).toBe(true)
    send('pointerup', { x: 6200, y: 3200 })
    expect(onDrawingError).toHaveBeenLastCalledWith(
      '矩形太小，宽或高被当前吸附步长（1 m）归零。请拖大一些，或按住 Alt 临时关闭吸附自由绘制。',
    )

    // Room splitting existing door opening
    editor.setTool('room', { shapeMode: 'rect', snapMode: 'free' })
    labels.length = 0
    send('pointerdown', { x: 1000, y: 0 })
    send('pointermove', { x: 3000, y: 1500 })
    expect(labels.some(text => text.includes('边界穿过现有门窗，请避开门窗位置'))).toBe(true)
    send('pointerup', { x: 3000, y: 1500 })
    expect(onDrawingError).toHaveBeenLastCalledWith('边界穿过现有门窗，请避开门窗位置')

    void drag
    editor.dispose()
  })

  it('reports specific errors for short freehand area/path strokes', () => {
    const { editor, onDrawingError, drag } = createHarness()

    editor.setTool('terrain', { shapeMode: 'freehand', snapMode: 'free' })
    drag({ x: 6000, y: 3000 }, { x: 6010, y: 3010 })
    expect(onDrawingError).toHaveBeenLastCalledWith(expect.stringContaining('绘制轮廓过短'))

    editor.setTool('road', { shapeMode: 'freehand', snapMode: 'free' })
    drag({ x: 6000, y: 3000 }, { x: 6000, y: 3000 })
    expect(onDrawingError).toHaveBeenLastCalledWith('绘制路径过短，请拖出更长线段后再松手。')

    editor.dispose()
  })

  it('allows straight-line drag for stairs & ramp and reports snapped zero-length segment', () => {
    const { editor, onCreate, onDrawingError, drag } = createHarness()

    for (const tool of ['stairs', 'ramp'] as const) {
      onCreate.mockClear()
      editor.setTool(tool, { shapeMode: 'polygon', snapMm: 250, pathWidthMm: 900 })
      drag({ x: 6000, y: 3000 }, { x: 7500, y: 3000 })
      expect(onCreate).toHaveBeenCalledWith({
        tool, kind: 'path', pathKind: tool, centerlineMm: [{ x: 6000, y: 3000 }, { x: 7500, y: 3000 }], widthMm: 900,
      })
    }

    editor.setTool('stairs', { shapeMode: 'polygon', snapMm: 1000 })
    drag({ x: 6000, y: 3000 }, { x: 6200, y: 3200 })
    expect(onDrawingError).toHaveBeenLastCalledWith('线段过短，起终点被吸附到同一位置。请拖长一些或按住 Alt 自由绘制。')

    editor.dispose()
  })

  it('reports duplicate vertex clicks, incomplete Enter finish, and drift on light/note placement', () => {
    const { editor, onDrawingError, click, key, drag } = createHarness()

    editor.setTool('room', { shapeMode: 'polygon', snapMm: 1000 })
    click({ x: 6000, y: 3000 })
    click({ x: 6100, y: 3100 })
    expect(onDrawingError).toHaveBeenLastCalledWith('与上一点位置重合，请移动光标到新位置或按住 Alt 关闭吸附。')

    key('Enter')
    expect(onDrawingError).toHaveBeenLastCalledWith('还需至少 2 个顶点才能完成')

    editor.setTool('light', { snapMode: 'free' })
    drag({ x: 6000, y: 3000 }, { x: 6400, y: 3000 })
    expect(onDrawingError).toHaveBeenLastCalledWith('点击时鼠标移动过大未落点，请原地轻点放置。')

    editor.dispose()
  })

  it('differentiates door/window placement failures: drift, no wall, locked, too-short, overlap', () => {
    const doc = makeWorld()
    doc.layers = [{ id: 'locked-wall-layer', name: 'Locked', visible: true, locked: true, order: 0 }]
    doc.walls.push({
      id: 'wall-locked', floorId, layerId: 'locked-wall-layer',
      startMm: { x: 0, y: 5500 }, endMm: { x: 4000, y: 5500 },
      thicknessMm: 240, heightMm: 2600, elevationMm: 0, style: 'tavern-masonry', roomIds: [],
      blocksSight: true, blocksMovement: true, openings: [],
    })
    const { editor, onDrawingError, click, drag } = createHarness({}, doc)
    editor.setTool('door', { openingWidthMm: 900 })

    // Drift
    drag({ x: 2500, y: 0 }, { x: 2900, y: 0 })
    expect(onDrawingError).toHaveBeenLastCalledWith('点击时鼠标移动过大，请原地轻点墙体放置门窗。')

    // No wall
    click({ x: 7000, y: 5000 })
    expect(onDrawingError).toHaveBeenLastCalledWith('请点击在墙体上放置门窗。')

    // Locked wall
    click({ x: 2000, y: 5500 })
    expect(onDrawingError).toHaveBeenLastCalledWith('所在墙体或图层已锁定，解锁后才能添加门窗。')

    // Too-short wall (600mm < 900mm + 100mm)
    click({ x: 5300, y: 0 })
    expect(onDrawingError).toHaveBeenLastCalledWith('该段墙体过短，无法放下当前宽度的门窗（两端各需留 5 cm 墙垛）。')

    // Overlap existing door at offset 1000
    click({ x: 1100, y: 0 })
    expect(onDrawingError).toHaveBeenLastCalledWith('此处与已有门窗重叠，请挪到墙体空余位置。')

    editor.dispose()
  })

  it('reports wall endpoint resize failures during drag HUD and on release', () => {
    const { editor, labels, onDrawingError, send } = createHarness({ onUpdateWallGeometry: vi.fn() })
    editor.setTool('select', { snapMode: 'free' })
    editor.setSelected({ kind: 'wall', id: 'wall-short' })

    // Shorter than 200mm
    labels.length = 0
    send('pointerdown', { x: 5600, y: 0 })
    send('pointermove', { x: 5050, y: 0 })
    expect(labels.some(text => text.includes('墙长不能小于 0.2 米'))).toBe(true)
    send('pointerup', { x: 5050, y: 0 })
    expect(onDrawingError).toHaveBeenLastCalledWith('墙长不能小于 0.2 米。')

    // Too short for existing opening on wall-main
    editor.setSelected({ kind: 'wall', id: 'wall-main' })
    labels.length = 0
    send('pointerdown', { x: 4000, y: 0 })
    send('pointermove', { x: 600, y: 0 })
    expect(labels.some(text => text.includes('墙体过短，放不下已有门窗'))).toBe(true)
    send('pointerup', { x: 600, y: 0 })
    expect(onDrawingError).toHaveBeenLastCalledWith('墙体过短，无法容纳已有门窗，请保留足够长度或先移除门窗。')

    editor.dispose()
  })

  it('reports locked drag warning once per drag gesture without warning on click', () => {
    const isSelectionLocked = vi.fn(() => true)
    const { editor, onDrawingError, send } = createHarness({ isSelectionLocked })
    editor.setTool('select')

    // Click should stay silent
    send('pointerdown', { x: 2000, y: 1000 })
    send('pointerup', { x: 2000, y: 1000 })
    expect(onDrawingError).not.toHaveBeenCalled()

    // Drag emits warning once per gesture
    send('pointerdown', { x: 2000, y: 1000 })
    send('pointermove', { x: 2400, y: 1000 })
    send('pointermove', { x: 2800, y: 1000 })
    send('pointerup', { x: 2800, y: 1000 })
    expect(onDrawingError).toHaveBeenCalledTimes(1)
    expect(onDrawingError).toHaveBeenCalledWith('所选对象所在图层或类别已锁定，无法移动或改形。')

    editor.dispose()
  })

  it('reports terrain-sculpt and nature-brush out-of-bounds and slope/cliff zero-drag taps', () => {
    const { editor, onDrawingError, send } = createHarness()

    editor.setTool('terrain-sculpt')
    editor.setTerrainSculptConfig({ mode: 'slope', radiusMm: 1000, strengthMm: 400 })
    send('pointerdown', { x: -500, y: -500 })
    expect(onDrawingError).toHaveBeenLastCalledWith('请从地图范围内的地面起笔雕塑地形。')

    send('pointerdown', { x: 2000, y: 2000 })
    send('pointerup', { x: 2000, y: 2000 })
    expect(onDrawingError).toHaveBeenLastCalledWith('斜坡与悬崖笔刷需要按住拖出起止方向。')

    editor.setTool('nature-brush', { environmentBrush: { channel: 'shelter', radiusMm: 600, strength: 0.5, softness: 0.5, erase: false, visibility: 'public' } })
    send('pointerdown', { x: -500, y: -500 })
    expect(onDrawingError).toHaveBeenLastCalledWith('请从地图范围内的地面起笔绘制。')

    editor.dispose()
  })

  it('reports vertex deletion failure on minimum polygon and path counts', () => {
    const doc = makeWorld()
    doc.terrainAreas.push({
      id: 'tri-1', floorId, kind: 'ground', polygonMm: [{ x: 6000, y: 3000 }, { x: 7000, y: 3000 }, { x: 6500, y: 4000 }],
      material: 'ground-grass', elevationMm: 0, priority: 1, visibility: 'public',
    })
    const { editor, onDrawingError, send } = createHarness({
      onUpdateTerrainPolygon: vi.fn(),
      onUpdatePathPoints: vi.fn(),
    }, doc)
    editor.setTool('select')
    editor.setSelected({ kind: 'terrainArea', id: 'tri-1' })

    send('contextmenu', { x: 6000, y: 3000 })
    expect(onDrawingError).toHaveBeenLastCalledWith('多边形至少需要保留 3 个顶点，无法继续删除。')

    editor.setSelected({ kind: 'path', id: 'path-1' })
    send('contextmenu', { x: 6000, y: 1000 })
    expect(onDrawingError).toHaveBeenLastCalledWith('路径至少需要保留 2 个顶点，无法继续删除。')

    editor.dispose()
  })

  it('reports fluid-edit2d gesture errors for outside draw-guide, short guide, far bank, miss handle, and 96-point cap', () => {
    const doc = makeWorld()
    const view = filterWorldForAudience(doc, 'gm')
    const area = doc.terrainAreas[0]
    const settings = resolveFluidSettings(area)
    const onError = vi.fn()

    // draw-guide outside polygon
    expect(beginFluidCanvasGesture(area, settings, { areaId: area.id, mode: 'draw-guide' }, { x: 0, y: 0 }, 1, 100, undefined, onError)).toBeNull()
    expect(onError).toHaveBeenLastCalledWith('请在水域内部起笔绘制水流引导线。')

    // draw-guide short stroke on release
    const shortGesture = beginFluidCanvasGesture(area, settings, { areaId: area.id, mode: 'draw-guide' }, { x: 2000, y: 4000 }, 1, 100, undefined, onError)!
    expect(fluidCanvasDraft(shortGesture, true).invalid).toBe('水流引导线过短（至少 0.1 米），请拖长一点。')

    // bank far from shoreline
    const profile = canvasFluidField(view).profile(area)
    expect(beginFluidCanvasGesture(
      area, settings,
      { areaId: area.id, mode: 'bank', bankPatch: { bank: 'rock' }, bankRadiusMm: 200 },
      { x: 3000, y: 4000 }, 1, 100, profile, onError,
    )).toBeNull()
    expect(onError).toHaveBeenLastCalledWith('请贴近水岸边缘起笔刷岸。')

    // edit-guide miss handle
    expect(beginFluidCanvasGesture(area, settings, { areaId: area.id, mode: 'edit-guide' }, { x: 3000, y: 3100 }, 1, 100, undefined, onError)).toBeNull()
    expect(onError).toHaveBeenLastCalledWith('请点击引导线控制点或中心线进行调整。')

    // edit-guide 96-point cap (first segment is 400mm so its midpoint is well outside toleranceMm=55mm at zoom=200)
    const denseLine = [
      { x: 1200, y: 4000 },
      ...Array.from({ length: MAX_FLUID_CENTERLINE_POINTS - 1 }, (_, i) => ({ x: 1600 + i * 20, y: 4000 })),
    ]
    const denseSettings = { ...settings, centerlineMm: denseLine }
    expect(beginFluidCanvasGesture(
      area, denseSettings, { areaId: area.id, mode: 'edit-guide' },
      { x: 1400, y: 4000 }, 1, 200, undefined, onError,
    )).toBeNull()
    expect(onError).toHaveBeenLastCalledWith('引导线节点已达上限（96 个）。')

    // width mode on stroke water missing centerline
    const strokeSettings = { ...settings, footprint: 'stroke' as const }
    expect(beginFluidCanvasGesture(area, strokeSettings, { areaId: area.id, mode: 'width' }, { x: 3000, y: 3100 }, 1, 100, undefined, onError)).toBeNull()
    expect(onError).toHaveBeenLastCalledWith('请点击引导线控制点或中心线进行调整。')
  })
})


describe('viewport controls and support previews', () => {
  it('labels air objects above their floor datum and keeps support warnings GM-only in both rendering modes', () => {
    const doc = makeWorld()
    doc.floors[0].elevationMm = 22_000
    doc.props[0].elevationMm = 36_300
    doc.props[0].airborne = true
    doc.lights.push({ id: 'unsupported', floorId, positionMm: { x: 6700, y: 1100 },
      elevationMm: 22_000, color: '#ffccaa', radiusMm: 1500, intensity: 1, visibility: 'public' })
    const { editor, labels } = createHarness({}, doc)
    for (const backdropMode of ['vector', 'transparent-overlay'] as const) {
      editor.setView(filterWorldForAudience(doc, 'gm'))
      labels.length = 0
      editor.setOptions({ backdropMode, supportWarnings: ['unsupported'] })
      expect(labels).toContain('↑ 14.3 m')
      expect(labels).toContain('失去支撑')
      labels.length = 0
      editor.setView(filterWorldForAudience(doc, 'player'))
      expect(labels).toContain('↑ 14.3 m')
      expect(labels).not.toContain('失去支撑')
    }
    editor.dispose()
  })

  it.each([
    [-1200, '↓ 1.2 m'],
    [-1, '0.0 m'],
    [0, '0.0 m'],
  ])('formats an air object at %i mm relative to its floor datum', (height, badge) => {
    const doc = makeWorld()
    doc.floors[0].elevationMm = 22_000
    doc.props[0].elevationMm = 22_000 + height
    doc.props[0].airborne = true
    const { editor, labels } = createHarness({}, doc)
    expect(labels).toContain(badge)
    expect(labels.some(text => text.startsWith('↑') || text.includes('-0.0'))).toBe(false)
    editor.dispose()
  })

  it('reserves right-click for context in standard controls and pans with right drag in classic controls', () => {
    const context = vi.fn()
    const { editor, send } = createHarness({ onContextMenu: context })
    const from = { x: 6000, y: 3000 }, to = { x: 6500, y: 3600 }
    const right = { button: 2 }
    const initial = editor.getViewport().centerMm
    send('pointerdown', from, right)
    send('pointerup', from, right)
    expect(context).toHaveBeenCalledOnce()
    send('pointerdown', from, right)
    send('pointermove', to, right)
    send('pointerup', to, right)
    expect(editor.getViewport().centerMm).toEqual(initial)
    editor.setOptions({ controlPreset: 'classic' })
    send('pointerdown', from, right)
    send('pointermove', to, right)
    send('pointerup', from, right)
    expect(editor.getViewport().centerMm).not.toEqual(initial)
    expect(context).toHaveBeenCalledOnce()
    editor.dispose()
  })

  it('shows an uncompressed placement label inside the canvas edges and reports the full error on click', () => {
    const reason = '此处无支撑平面。请移至地面、楼板或台面，或为道具与灯光勾选「允许悬空」。'
    const badge = '此处无支撑平面'
    const { editor, send, click, fillText, roundRect, onCreate, onDrawingError } = createHarness({
      onCheckPlacement: draft => 'tool' in draft && draft.tool === 'light' ? reason : undefined,
    })
    editor.setTool('light', { snapMode: 'free' })
    const { widthPx, heightPx } = editor.getViewport()
    for (const point of [{ x: 1, y: 1 }, { x: widthPx - 1, y: heightPx - 1 }]) {
      fillText.mockClear()
      roundRect.mockClear()
      send('pointermove', screenToWorldMm(point, editor.getViewport()))
      const textCall = fillText.mock.calls.find(([text]) => text === badge)
      expect(textCall).toHaveLength(3)
      const width = badge.length * 7 + 14
      const rectCall = roundRect.mock.calls.find(([, , w, h]) => w === width && h === 18)
      expect(rectCall).toBeDefined()
      const [left, top] = rectCall!
      expect(left).toBeGreaterThanOrEqual(2)
      expect(top).toBeGreaterThanOrEqual(2)
      expect(left + width).toBeLessThanOrEqual(widthPx - 2)
      expect(top + 18).toBeLessThanOrEqual(heightPx - 2)
    }
    click({ x: 6100, y: 2700 })
    expect(onCreate).not.toHaveBeenCalled()
    expect(onDrawingError).toHaveBeenCalledWith(reason)
    editor.dispose()
  })
})
