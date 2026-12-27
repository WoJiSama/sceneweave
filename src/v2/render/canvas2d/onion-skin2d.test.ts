import { describe, expect, it, vi } from 'vitest'
import { filterWorldForAudience } from '@sceneweave/core'
import type { PointMm, WorldDocumentV2 } from '@sceneweave/core'
import { drawOnionSkin2D, renderWorldView2D, renderWorldView2DToCanvas } from './index.js'
import type { OnionSkinConfig2D, Viewport2D } from './index.js'
import { structureSnap2D } from './snap2d.js'

const floor1 = 'floor-1'
const floor2 = 'floor-2'

const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]

function recordingContext() {
  const fills: { color: unknown; alpha: number }[] = []
  const labels: string[] = []
  const strokes: { color: string; width: number; dash: number[]; path: number[][] }[] = []
  let points: number[][] = []
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
  const state = {
    fillStyle: '', strokeStyle: '', globalAlpha: 1, globalCompositeOperation: 'source-over',
    shadowColor: 'transparent', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
    lineWidth: 1, lineCap: 'butt', lineJoin: 'round', font: '', textAlign: 'left', textBaseline: 'alphabetic',
    dash: [] as number[], matrix: identity,
  }
  const stack: typeof state[] = []
  const noop = () => undefined
  const context = Object.assign(state, {
    save: () => stack.push({ ...state, dash: [...state.dash], matrix: { ...state.matrix } }),
    restore: () => Object.assign(state, stack.pop()),
    fill: () => fills.push({ color: state.fillStyle, alpha: state.globalAlpha }),
    fillRect: () => fills.push({ color: state.fillStyle, alpha: state.globalAlpha }),
    fillText: (text: string) => labels.push(text),
    measureText: (text: string) => ({ width: text.length * 6 }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createPattern: () => null,
    setLineDash: (dash: number[]) => { state.dash = [...dash] },
    clearRect: noop,
    setTransform: noop,
    getTransform: () => ({ ...state.matrix }),
    translate: noop, scale: noop, rotate: noop,
    rect: noop, roundRect: noop, strokeRect: noop, clip: noop,
    beginPath: () => { points = [] },
    closePath: noop,
    moveTo: (x: number, y: number) => points.push([x, y]),
    lineTo: (x: number, y: number) => points.push([x, y]),
    quadraticCurveTo: (...coords: number[]) => points.push(coords),
    arc: noop, ellipse: noop,
    stroke: () => strokes.push({ color: state.strokeStyle, width: state.lineWidth, dash: [...state.dash], path: points.slice() }),
  })
  return { ctx: context as unknown as CanvasRenderingContext2D, fills, strokes, labels }
}

function multiFloorWorld(): WorldDocumentV2 {
  return {
    format: 'sceneweave-world', schemaVersion: 2, id: 'keep', name: 'Keep', packId: 'fantasy-medieval',
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 135, sunElevationDeg: 60 },
    floors: [
      { id: floor1, name: '1F', index: 0, elevationMm: 0, boundsMm: { x: 0, y: 0, width: 8000, height: 6000 } },
      { id: floor2, name: '2F', index: 1, elevationMm: 3200, boundsMm: { x: 0, y: 0, width: 8000, height: 6000 } },
    ],
    buildings: [],
    rooms: [
      { id: 'f1-hall', floorId: floor1, name: 'Lower Hall', purpose: 'hall', polygonMm: rect(1000, 1000, 5000, 4000),
        elevationMm: 0, floorMaterial: 'stone-floor', visibility: 'public' },
      { id: 'f1-secret', floorId: floor1, name: 'Secret Vault', purpose: 'vault', polygonMm: rect(5000, 1000, 7000, 4000),
        elevationMm: 0, floorMaterial: 'stone-floor', visibility: 'gm' },
      { id: 'f2-room', floorId: floor2, name: 'Upper Room', purpose: 'hall', polygonMm: rect(1000, 1000, 3000, 3000),
        elevationMm: 0, floorMaterial: 'wood-floor', visibility: 'public' },
    ],
    walls: [
      {
        id: 'f1-wall', floorId: floor1, startMm: { x: 1000, y: 1000 }, endMm: { x: 5000, y: 1000 },
        thicknessMm: 240, heightMm: 3000, elevationMm: 0, style: 'tavern-masonry', roomIds: ['f1-hall'],
        blocksSight: true, blocksMovement: true,
        openings: [{
          id: 'f1-door', wallId: 'f1-wall', kind: 'door', centerOffsetMm: 2000, widthMm: 1000,
          sillMm: 0, heightMm: 2000, state: 'closed', locked: false, secret: false, revealed: false,
        }],
      },
      {
        id: 'f2-wall', floorId: floor2, startMm: { x: 1000, y: 1000 }, endMm: { x: 3000, y: 1000 },
        thicknessMm: 240, heightMm: 2800, elevationMm: 0, style: 'tavern-masonry', roomIds: ['f2-room'],
        blocksSight: true, blocksMovement: true, openings: [],
      },
    ],
    props: [], assets: {}, lights: [], notes: [],
    paths: [
      {
        id: 'f1-stairs', floorId: floor1, kind: 'stairs', material: 'stone-floor',
        centerlineMm: [{ x: 2000, y: 2000 }, { x: 2000, y: 3800 }], widthMm: 1200,
        elevationMm: 0, visibility: 'public',
      },
    ],
    terrainAreas: [], privacyMasks: [],
  }
}

const viewport: Viewport2D = { centerMm: { x: 4000, y: 3000 }, zoomPxPerM: 80, widthPx: 800, heightPx: 600 }

describe('Canvas2D cross-floor onion skin', () => {
  it('draws below guides in cool teal and above guides in warm dashed amber with opening gaps and stairs badge', () => {
    const doc = multiFloorWorld()
    const belowView = filterWorldForAudience(doc, 'player', floor1)

    const below = recordingContext()
    drawOnionSkin2D(below.ctx, { view: belowView, label: '1F', direction: 'below' }, viewport)
    expect(below.strokes.some(s => s.color === 'rgba(42, 118, 134, 0.34)')).toBe(true)
    expect(below.labels).toContain('1F')
    // Wall from x=1000..5000 split around door at centerOffsetMm=2000, widthMm=1000 (gap x=2500..3500)
    expect(below.strokes.some(s => s.path.length === 2 && s.path[0][0] === 1000 && s.path[1][0] === 2500)).toBe(true)
    expect(below.strokes.some(s => s.path.length === 2 && s.path[0][0] === 3500 && s.path[1][0] === 5000)).toBe(true)
    // Secret room must not appear in player-filtered reference view
    expect(below.strokes.some(s => s.path.some(([x]) => x === 7000))).toBe(false)

    const above = recordingContext()
    drawOnionSkin2D(above.ctx, { view: belowView, label: 'B1', direction: 'above' }, viewport)
    expect(above.strokes.some(s => s.color === 'rgba(176, 112, 42, 0.34)' && s.dash.length > 0)).toBe(true)
    expect(above.labels).toContain('B1')
  })

  it('respects hidden GM layers on the reference floor', () => {
    const doc = multiFloorWorld()
    doc.layers = [{ id: 'hidden-layer', name: 'Hidden', visible: false, locked: false, order: 0 }]
    doc.walls[0].layerId = 'hidden-layer'
    const gmRef = filterWorldForAudience(doc, 'gm', floor1)
    const rec = recordingContext()
    drawOnionSkin2D(rec.ctx, { view: gmRef, label: '1F', direction: 'below' }, viewport)
    expect(rec.strokes.some(s => s.path.length === 2 && s.path[0][0] === 1000 && s.path[1][0] === 1500)).toBe(false)
  })

  it('renders onion skin between ground/floor fills and current-floor walls in renderWorldView2D, and omits it in static exports', async () => {
    const doc = multiFloorWorld()
    const currentView = filterWorldForAudience(doc, 'gm', floor2)
    const refView = filterWorldForAudience(doc, 'gm', floor1)
    const skin: OnionSkinConfig2D = { view: refView, label: '1F', direction: 'below' }

    const withSkin = recordingContext()
    renderWorldView2D(withSkin.ctx, currentView, viewport, { onionSkin: skin, showGrid: false, transparentBackground: true })
    expect(withSkin.strokes.some(s => s.color === 'rgba(42, 118, 134, 0.34)')).toBe(true)
    expect(withSkin.labels).toContain('1F')

    // Safety guard: never leak a GM reference skin on a player view
    const playerCurrent = filterWorldForAudience(doc, 'player', floor2)
    const blocked = recordingContext()
    renderWorldView2D(blocked.ctx, playerCurrent, viewport, { onionSkin: skin, showGrid: false, transparentBackground: true })
    expect(blocked.strokes.some(s => s.color === 'rgba(42, 118, 134, 0.34)')).toBe(false)

    // Static export never draws onion skin
    const exported = recordingContext()
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => exported.ctx, width: 0, height: 0 }) })
    try {
      await renderWorldView2DToCanvas(currentView, { pixelPerMeter: 20, showGrid: false, transparentBackground: true })
      expect(exported.strokes.some(s => s.color === 'rgba(42, 118, 134, 0.34)')).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('renders a cyan snap guide pill when preview guide has referenceLabel', () => {
    const doc = multiFloorWorld()
    const currentView = filterWorldForAudience(doc, 'gm', floor2)
    const rec = recordingContext()
    renderWorldView2D(rec.ctx, currentView, viewport, {
      showGrid: false,
      transparentBackground: true,
      previewOverlay: {
        guide: { kind: 'endpoint', pointMm: { x: 5000, y: 1000 }, referenceLabel: '1F' },
      },
    })
    expect(rec.strokes.some(s => s.color === '#5fe3ff')).toBe(true)
    expect(rec.labels).toContain('1F 端点')
  })

  it('snaps to reference floor walls, rooms, and stairs while preferring current floor on ties', () => {
    const doc = multiFloorWorld()
    const currentView = filterWorldForAudience(doc, 'gm', floor2)
    const refView = filterWorldForAudience(doc, 'gm', floor1)
    const skin: OnionSkinConfig2D = { view: refView, label: '1F', direction: 'below' }

    // Reference-only wall endpoint (5000, 1000)
    const refWallSnap = structureSnap2D(currentView, { x: 5030, y: 1020 }, { x: 5000, y: 1000 },
      { kind: 'wall' }, 200, true, true, undefined, skin)
    expect(refWallSnap).toMatchObject({ kind: 'endpoint', pointMm: { x: 5000, y: 1000 }, referenceLabel: '1F' })

    // Reference-only stairs corner near (1400, 2000) or (2600, 3800)
    const refStairSnap = structureSnap2D(currentView, { x: 2590, y: 3790 }, { x: 2500, y: 3750 },
      { kind: 'wall' }, 200, true, true, undefined, skin)
    expect(refStairSnap?.referenceLabel).toBe('1F')

    // Tied endpoint (1000, 1000) exists on both floors: current floor wins (no referenceLabel)
    const tiedSnap = structureSnap2D(currentView, { x: 1000, y: 1000 }, { x: 1000, y: 1000 },
      { kind: 'wall' }, 200, true, true, undefined, skin)
    expect(tiedSnap?.pointMm).toEqual({ x: 1000, y: 1000 })
    expect(tiedSnap?.referenceLabel).toBeUndefined()

    // Hidden layer on reference floor is ignored during snapping
    doc.layers = [{ id: 'h', name: 'H', visible: false, locked: false, order: 0 }]
    doc.walls[0].layerId = 'h'
    doc.rooms[0].layerId = 'h'
    doc.rooms[1].layerId = 'h'
    const hiddenRefSkin: OnionSkinConfig2D = { view: filterWorldForAudience(doc, 'gm', floor1), label: '1F', direction: 'below' }
    const missed = structureSnap2D(currentView, { x: 5030, y: 1020 }, { x: 5000, y: 1000 },
      { kind: 'wall' }, 200, true, true, undefined, hiddenRefSkin)
    expect(missed).toBeUndefined()
  })
})
