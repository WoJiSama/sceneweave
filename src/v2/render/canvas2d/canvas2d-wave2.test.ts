import { describe, expect, it, vi } from 'vitest'
import {
  filterWorldForAudience,
  type ArtStyle2D,
  type EmbeddedAssetV2,
  type OpeningStyleKind,
  type OpeningV2,
  type PointMm,
  type WallV2,
  type WorldDocumentV2,
} from '@sceneweave/core'
import {
  renderWorldView2D,
  SceneweaveCanvas2DEditor,
  worldMmToScreen,
  type TextureCache2D,
  type Viewport2D,
} from './index.js'

const floorId = 'ground'
const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
]

interface DrawTrace {
  labels: string[]
  arcs: { x: number; y: number; r: number; start: number; end: number }[]
  rotations: number[]
  drawImages: number
  patternTransforms: { a?: number; d?: number }[]
  fillRects: number
  strokeRects: number
}

function makeRecordingCtx() {
  const trace: DrawTrace = {
    labels: [],
    arcs: [],
    rotations: [],
    drawImages: 0,
    patternTransforms: [],
    fillRects: 0,
    strokeRects: 0,
  }
  const patternObj = {
    setTransform: (matrix: DOMMatrix2DInit) => {
      trace.patternTransforms.push({ a: matrix.a, d: matrix.d })
    },
  }
  const ctx = new Proxy({
    canvas: { width: 900, height: 650 },
    measureText: (text: string) => ({ width: text.length * 7 }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    createPattern: () => patternObj,
    getLineDash: () => [],
    fillText: (text: string) => { trace.labels.push(String(text)) },
    strokeText: (text: string) => { trace.labels.push(String(text)) },
    arc: (x: number, y: number, r: number, start: number, end: number) => {
      trace.arcs.push({ x, y, r, start, end })
    },
    rotate: (angle: number) => { trace.rotations.push(angle) },
    drawImage: () => { trace.drawImages++ },
    fillRect: () => { trace.fillRects++ },
    strokeRect: () => { trace.strokeRects++ },
    save: () => {},
    restore: () => {},
    setTransform: () => {},
    transform: () => {},
    translate: () => {},
    scale: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    ellipse: () => {},
    rect: () => {},
    clip: () => {},
    fill: () => {},
    stroke: () => {},
    clearRect: () => {},
    setLineDash: () => {},
  }, {
    get(target, prop) {
      if (prop in target) return (target as Record<PropertyKey, unknown>)[prop]
      return () => {}
    },
    set() {
      return true
    },
  })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, trace }
}

function makeBaseWorld(openings: OpeningV2[] = []): WorldDocumentV2 {
  const walls: WallV2[] = [
    {
      id: 'wall-1', floorId, startMm: { x: 1000, y: 2000 }, endMm: { x: 7000, y: 2000 },
      thicknessMm: 240, heightMm: 2600, elevationMm: 0, style: 'tavern-masonry', roomIds: ['room-a'],
      blocksSight: true, blocksMovement: true, openings,
    },
  ]
  return {
    format: 'sceneweave-world', schemaVersion: 2, id: 'wave2-test', name: 'Wave 2 Test', packId: 'fantasy-medieval',
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 135, sunElevationDeg: 60 },
    floors: [{ id: floorId, name: 'Ground', index: 0, elevationMm: 0, boundsMm: { x: 0, y: 0, width: 10000, height: 8000 } }],
    buildings: [],
    rooms: [{
      id: 'room-a', floorId, name: 'Room A', purpose: 'hall', polygonMm: rect(1000, 2000, 7000, 6000),
      elevationMm: 0, floorMaterial: 'wood-floor', visibility: 'public',
    }],
    walls,
    props: [],
    assets: {},
    lights: [],
    notes: [],
    paths: [],
    terrainAreas: [],
    privacyMasks: [],
    layers: [],
  }
}

function createEditorHarness(doc: WorldDocumentV2) {
  const { ctx, trace } = makeRecordingCtx()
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
    onDrawingError,
    onCreate,
    view: filterWorldForAudience(doc, 'gm'),
    renderOptions: { showGrid: false, transparentBackground: true },
  })
  const send = (type: string, worldMm: PointMm) => {
    const px = worldMmToScreen(worldMm, editor.getViewport())
    canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), {
      clientX: bounds.left + px.x, clientY: bounds.top + px.y, button: 0, pointerId: 1,
    }))
  }
  const click = (pt: PointMm) => {
    send('pointerdown', pt)
    send('pointerup', pt)
    send('click', pt)
  }
  return { editor, trace, onDrawingError, onCreate, send, click }
}

const defaultViewport: Viewport2D = {
  centerMm: { x: 4000, y: 3000 }, zoomPxPerM: 80, widthPx: 900, heightPx: 650,
}

function makeFakeImage(size = 256): HTMLImageElement {
  return { naturalWidth: size, naturalHeight: size, width: size, height: size } as unknown as HTMLImageElement
}

function makeMockTextureCache(options: {
  assets?: Map<EmbeddedAssetV2, HTMLImageElement>
  urls?: Map<string, HTMLImageElement>
} = {}) {
  const requestedUrls: string[] = []
  const cache: TextureCache2D = {
    get: asset => asset ? options.assets?.get(asset) : undefined,
    getUrl: url => {
      if (url) requestedUrls.push(url)
      return url ? options.urls?.get(url) : undefined
    },
    preload: async () => {},
  }
  return { cache, requestedUrls }
}

describe('wave 2B: diagnoseRoomBoundaryFailureMm integration in editor2d', () => {
  it('shows exact Chinese reason for collapsed small room box on HUD and toast', () => {
    const doc = makeBaseWorld()
    doc.rooms = []
    doc.walls = []
    const { editor, trace, onDrawingError, send } = createEditorHarness(doc)
    editor.setTool('room', { shapeMode: 'rect', snapMode: 'free' })

    trace.labels.length = 0
    send('pointerdown', { x: 2000, y: 2000 })
    send('pointermove', { x: 2060, y: 2060 })
    expect(trace.labels).toContain('面积过小或轮廓坍缩，请画大一些')

    send('pointerup', { x: 2060, y: 2060 })
    expect(onDrawingError).toHaveBeenLastCalledWith('面积过小或轮廓坍缩，请画大一些')
    editor.dispose()
  })

  it('shows exact Chinese reason for double-shared wall conflict on HUD and toast', () => {
    const doc = makeBaseWorld()
    doc.rooms = [
      { id: 'room-a', floorId, name: 'A', purpose: 'hall', polygonMm: rect(1000, 1000, 4000, 4000), elevationMm: 0, floorMaterial: 'wood-floor', visibility: 'public' },
      { id: 'room-b', floorId, name: 'B', purpose: 'hall', polygonMm: rect(4000, 1000, 7000, 4000), elevationMm: 0, floorMaterial: 'wood-floor', visibility: 'public' },
    ]
    doc.walls = [{
      id: 'shared', floorId, startMm: { x: 4000, y: 1000 }, endMm: { x: 4000, y: 4000 },
      thicknessMm: 240, heightMm: 2600, elevationMm: 0, style: 'tavern-masonry', roomIds: ['room-a', 'room-b'],
      blocksSight: true, blocksMovement: true, openings: [],
    }]
    const { editor, trace, onDrawingError, send } = createEditorHarness(doc)
    editor.setTool('room', { shapeMode: 'rect', snapMode: 'free' })

    trace.labels.length = 0
    send('pointerdown', { x: 4000, y: 1000 })
    send('pointermove', { x: 6500, y: 3500 })
    expect(trace.labels).toContain('边界与已有两间房的共墙重合，请错开位置')

    send('pointerup', { x: 6500, y: 3500 })
    expect(onDrawingError).toHaveBeenLastCalledWith('边界与已有两间房的共墙重合，请错开位置')
    editor.dispose()
  })

  it('shows exact Chinese reason for cutting through an existing opening on HUD and toast', () => {
    const doc = makeBaseWorld([{
      id: 'door-1', wallId: 'wall-1', kind: 'door', centerOffsetMm: 1500, widthMm: 900,
      sillMm: 0, heightMm: 2000, state: 'closed', locked: false, secret: false, revealed: true,
    }])
    const { editor, trace, onDrawingError, send } = createEditorHarness(doc)
    editor.setTool('room', { shapeMode: 'rect', snapMode: 'free' })

    trace.labels.length = 0
    send('pointerdown', { x: 2500, y: 2000 })
    send('pointermove', { x: 5000, y: 4500 })
    expect(trace.labels).toContain('边界穿过现有门窗，请避开门窗位置')

    send('pointerup', { x: 5000, y: 4500 })
    expect(onDrawingError).toHaveBeenLastCalledWith('边界穿过现有门窗，请避开门窗位置')
    editor.dispose()
  })

  it('shows exact Chinese reason for self-intersecting room polygon draft', () => {
    const doc = makeBaseWorld()
    doc.rooms = []
    doc.walls = []
    const { editor, trace, onDrawingError, click } = createEditorHarness(doc)
    editor.setTool('room', { shapeMode: 'polygon', snapMode: 'free' })

    trace.labels.length = 0
    for (const pt of [{ x: 1000, y: 1000 }, { x: 4000, y: 4000 }, { x: 4000, y: 1000 }, { x: 1000, y: 4000 }]) {
      click(pt)
    }
    expect(trace.labels).toContain('轮廓存在自交或重叠边，请调整顶点')
    expect(editor.finishDraft()).toBe(false)
    expect(onDrawingError).toHaveBeenLastCalledWith('轮廓存在自交或重叠边，请调整顶点')
    editor.dispose()
  })
})

describe('wave 2B: 2D door & window rendering upgrades', () => {
  const doorStyles: OpeningStyleKind[] = ['single', 'double', 'archway', 'gate', 'iron-bars', 'sliding', 'glass']
  const windowStyles: OpeningStyleKind[] = ['mullion', 'arched', 'barred', 'shuttered', 'modern']
  const artStyles: ArtStyle2D[] = ['original', 'handDrawn', 'tea', 'lineArt']

  it('renders every door style across all 4 art styles without errors', () => {
    for (const artStyle2D of artStyles) {
      for (const style of doorStyles) {
        for (const state of ['open', 'closed'] as const) {
          const doc = makeBaseWorld([{
            id: `door-${style}-${state}`, wallId: 'wall-1', kind: 'door', style,
            centerOffsetMm: 3000, widthMm: 1200, sillMm: 0, heightMm: 2100,
            state, locked: false, secret: false, revealed: true,
          }])
          doc.environment.artStyle2D = artStyle2D
          const { ctx } = makeRecordingCtx()
          expect(() => renderWorldView2D(ctx, filterWorldForAudience(doc, 'gm'), defaultViewport)).not.toThrow()
        }
      }
    }
  })

  it('honors hingeSide and swingDirection when drawing open single doors', () => {
    const renderAngles = (hingeSide: 'left' | 'right', swingDirection: 'inward' | 'outward') => {
      const doc = makeBaseWorld([{
        id: 'door-hinge', wallId: 'wall-1', kind: 'door', style: 'single',
        centerOffsetMm: 3000, widthMm: 1000, sillMm: 0, heightMm: 2100,
        state: 'open', locked: false, secret: false, revealed: true,
        hingeSide, swingDirection,
      }])
      const { ctx, trace } = makeRecordingCtx()
      renderWorldView2D(ctx, filterWorldForAudience(doc, 'gm'), defaultViewport)
      return { arcs: trace.arcs, rotations: trace.rotations }
    }

    const leftOut = renderAngles('left', 'outward')
    const leftIn = renderAngles('left', 'inward')
    const rightOut = renderAngles('right', 'outward')
    const rightIn = renderAngles('right', 'inward')

    const deg72 = 72 * (Math.PI / 180)
    expect(leftOut.rotations.some(r => Math.abs(r - deg72) < 1e-4)).toBe(true)
    expect(leftIn.rotations.some(r => Math.abs(r + deg72) < 1e-4)).toBe(true)
    expect(rightOut.rotations.some(r => Math.abs(r + deg72) < 1e-4)).toBe(true)
    expect(rightIn.rotations.some(r => Math.abs(r - deg72) < 1e-4)).toBe(true)
    // Pivot X differs between left and right hinges
    expect(leftOut.arcs[0]?.x).not.toBeCloseTo(rightOut.arcs[0]?.x ?? 0, 1)
  })

  it('draws the GM locked padlock badge only in gm audience, never in player audience', () => {
    const doc = makeBaseWorld([{
      id: 'door-locked', wallId: 'wall-1', kind: 'door', style: 'single',
      centerOffsetMm: 3000, widthMm: 1000, sillMm: 0, heightMm: 2100,
      state: 'closed', locked: true, secret: false, revealed: true,
    }])
    const gm = makeRecordingCtx()
    renderWorldView2D(gm.ctx, filterWorldForAudience(doc, 'gm'), defaultViewport)
    const player = makeRecordingCtx()
    renderWorldView2D(player.ctx, filterWorldForAudience(doc, 'player'), defaultViewport)

    // GM includes padlock circle + shackle arc + keyhole circle beyond player draw calls
    expect(gm.trace.arcs.length).toBeGreaterThan(player.trace.arcs.length)
  })

  it('renders every window style and differentiates open vs closed states', () => {
    for (const style of windowStyles) {
      const renderWin = (state: 'open' | 'closed') => {
        const doc = makeBaseWorld([{
          id: `win-${style}-${state}`, wallId: 'wall-1', kind: 'window', style,
          centerOffsetMm: 3000, widthMm: 1200, sillMm: 900, heightMm: 1200,
          state, locked: false, secret: false, revealed: true,
        }])
        const { ctx, trace } = makeRecordingCtx()
        renderWorldView2D(ctx, filterWorldForAudience(doc, 'gm'), defaultViewport)
        return trace
      }
      const openTrace = renderWin('open')
      const closedTrace = renderWin('closed')
      if (style === 'shuttered') {
        expect(openTrace.rotations.length).toBeGreaterThan(closedTrace.rotations.length)
      } else {
        expect(openTrace.arcs.length).toBeGreaterThan(closedTrace.arcs.length)
      }
    }
  })

  it('draws embedded door and window textures when loaded in view.assets', () => {
    const asset: EmbeddedAssetV2 = {
      id: 'tex-door', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    }
    const doc = makeBaseWorld([
      {
        id: 'door-tex', wallId: 'wall-1', kind: 'door', style: 'single',
        centerOffsetMm: 2000, widthMm: 1000, sillMm: 0, heightMm: 2100,
        state: 'closed', locked: false, secret: false, revealed: true,
        assetRef: { source: 'embedded', textureAssetId: 'tex-door' },
      },
      {
        id: 'win-tex', wallId: 'wall-1', kind: 'window', style: 'mullion',
        centerOffsetMm: 4500, widthMm: 1200, sillMm: 900, heightMm: 1200,
        state: 'closed', locked: false, secret: false, revealed: true,
        assetRef: { source: 'embedded', textureAssetId: 'tex-door' },
      },
    ])
    doc.assets = { 'tex-door': asset }
    const { cache } = makeMockTextureCache({ assets: new Map([[asset, makeFakeImage(128)]]) })
    const { ctx, trace } = makeRecordingCtx()
    renderWorldView2D(ctx, filterWorldForAudience(doc, 'gm'), defaultViewport, {}, cache)
    expect(trace.drawImages).toBeGreaterThanOrEqual(2)
  })
})

describe('wave 2B: surfaceAssetRef rendering on rooms, terrain areas, and paths', () => {
  it('scales embedded surfaceAssetRef patterns in world mm using tileSizeMm', () => {
    const asset: EmbeddedAssetV2 = {
      id: 'tex-floor', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    }
    const doc = makeBaseWorld()
    doc.assets = { 'tex-floor': asset }
    doc.rooms[0].surfaceAssetRef = { source: 'embedded', assetId: 'tex-floor', tileSizeMm: 1500 }
    doc.terrainAreas = [{
      id: 'area-1', floorId, kind: 'ground', polygonMm: rect(500, 500, 3000, 1800),
      elevationMm: 0, priority: 1, material: 'ground-grass', visibility: 'public',
      surfaceAssetRef: { source: 'embedded', assetId: 'tex-floor', tileSizeMm: 3000 },
    }]
    doc.paths = [
      {
        id: 'road-1', floorId, kind: 'road', centerlineMm: [{ x: 1000, y: 7000 }, { x: 6000, y: 7000 }],
        widthMm: 1000, elevationMm: 0, material: 'ground-gravel', visibility: 'public',
        surfaceAssetRef: { source: 'embedded', assetId: 'tex-floor', tileSizeMm: 1000 },
      },
      {
        id: 'stairs-1', floorId, kind: 'stairs', centerlineMm: [{ x: 7500, y: 2000 }, { x: 7500, y: 4500 }],
        widthMm: 1200, elevationMm: 0, material: 'stone-floor', visibility: 'public',
        surfaceAssetRef: { source: 'embedded', assetId: 'tex-floor', tileSizeMm: 2000 },
      },
    ]
    const { cache } = makeMockTextureCache({ assets: new Map([[asset, makeFakeImage(200)]]) })
    const { ctx, trace } = makeRecordingCtx()
    renderWorldView2D(ctx, filterWorldForAudience(doc, 'gm'), defaultViewport, {}, cache)

    const scales = trace.patternTransforms.map(m => m.a)
    // 1500 / 200 = 7.5, 3000 / 200 = 15, 1000 / 200 = 5, 2000 / 200 = 10
    expect(scales).toContain(7.5)
    expect(scales).toContain(15)
    expect(scales).toContain(5)
    expect(scales).toContain(10)
  })

  it('resolves pack surfaceAssetRef URLs safely and falls back gracefully when unloaded or invalid', () => {
    const doc = makeBaseWorld()
    doc.rooms[0].surfaceAssetRef = { source: 'pack', packId: 'fantasy-medieval', surfaceKey: 'cobble', tileSizeMm: 1600 }
    doc.terrainAreas = [{
      id: 'area-bad', floorId, kind: 'ground', polygonMm: rect(500, 500, 2500, 1500),
      elevationMm: 0, priority: 1, material: 'ground-gravel', visibility: 'public',
      surfaceAssetRef: { source: 'pack', packId: '../secret', surfaceKey: 'cobble' },
    }]
    const expectedUrl = '/assets/packs/fantasy-medieval/textures/surfaces/cobble-color.webp'
    const fallbackCache = makeMockTextureCache()
    const fallbackCtx = makeRecordingCtx()
    expect(() => renderWorldView2D(fallbackCtx.ctx, filterWorldForAudience(doc, 'gm'), defaultViewport, {}, fallbackCache.cache)).not.toThrow()
    expect(fallbackCache.requestedUrls).toEqual([expectedUrl])

    const loadedCache = makeMockTextureCache({ urls: new Map([[expectedUrl, makeFakeImage(256)]]) })
    const loadedCtx = makeRecordingCtx()
    renderWorldView2D(loadedCtx.ctx, filterWorldForAudience(doc, 'gm'), defaultViewport, {}, loadedCache.cache)
    // 1600 / 256 = 6.25
    expect(loadedCtx.trace.patternTransforms.map(m => m.a)).toContain(6.25)
  })
})
