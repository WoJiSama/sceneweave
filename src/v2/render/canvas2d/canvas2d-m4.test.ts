import { describe, expect, it, vi } from 'vitest'
import { filterWorldForAudience } from '@sceneweave/core'
import type { DecalV2, NoteV2, PointMm, PropV2, WorldDocumentV2 } from '@sceneweave/core'
import {
  hitTestRectWorldView2D,
  hitTestStackWorldView2D,
  hitTestWorldView2D,
  renderWorldView2D,
  visibleLayerView2D,
} from './index.js'
import type { Viewport2D } from './index.js'
import * as storyDecals from './story-decals-paint.js'
import * as curvedLettering from './curved-lettering.js'

const floorId = 'ground'
const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] =>
  [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]

function makeWorld(extra: Partial<WorldDocumentV2> = {}): WorldDocumentV2 {
  return {
    format: 'sceneweave-world',
    schemaVersion: 2,
    id: 'm4-test',
    name: 'M4 Test',
    packId: 'fantasy-medieval',
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 135, sunElevationDeg: 60 },
    floors: [{ id: floorId, name: 'Ground', index: 0, elevationMm: 0, boundsMm: { x: 0, y: 0, width: 10000, height: 8000 } }],
    buildings: [],
    rooms: [
      { id: 'hall', floorId, name: 'Hall', purpose: 'hall', polygonMm: rect(0, 0, 8000, 6000),
        elevationMm: 0, floorMaterial: 'wood-floor', visibility: 'public' },
    ],
    walls: [
      { id: 'north-wall', floorId, startMm: { x: 0, y: 0 }, endMm: { x: 8000, y: 0 }, thicknessMm: 240, heightMm: 2600,
        elevationMm: 0, style: 'tavern-masonry', roomIds: ['hall'], blocksSight: true, blocksMovement: true, openings: [] },
    ],
    props: [],
    assets: {},
    lights: [],
    notes: [],
    decals: [],
    paths: [],
    terrainAreas: [],
    privacyMasks: [],
    ...extra,
  }
}

function makeDecal(id: string, positionMm: PointMm, overrides: Partial<DecalV2> = {}): DecalV2 {
  return {
    id,
    floorId,
    kind: 'woven-rug',
    positionMm,
    widthMm: 2000,
    depthMm: 1000,
    rotationDeg: 0,
    opacity: 0.9,
    seed: 1,
    visibility: 'public',
    ...overrides,
  }
}

function makeProp(id: string, positionMm: PointMm, overrides: Partial<PropV2> = {}): PropV2 {
  return {
    id,
    floorId,
    name: id,
    category: 'trestle-table',
    positionMm,
    sizeMm: { width: 1000, depth: 500, height: 750 },
    elevationMm: 0,
    rotationDeg: 0,
    layer: 'object',
    visibility: 'public',
    ...overrides,
  }
}

function makeMockCtx() {
  const noop = () => {}
  const target: Record<string, unknown> = {
    canvas: { width: 800, height: 600, ownerDocument: undefined },
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    arcTo: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    transform: noop,
    setTransform: noop,
    resetTransform: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    setLineDash: noop,
    getLineDash: () => [],
    fillText: noop,
    strokeText: noop,
    measureText: (text: string) => ({ width: text.length * 7 }),
    createPattern: () => null,
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    drawImage: noop,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
  }
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop as string]
      return noop
    },
    set(obj, prop, value) {
      obj[prop as string] = value
      return true
    },
  }) as unknown as CanvasRenderingContext2D
}

const viewport: Viewport2D = {
  centerMm: { x: 4000, y: 3000 },
  zoomPxPerM: 60,
  widthPx: 800,
  heightPx: 600,
}

describe('Canvas2D M4 story decals hit testing', () => {
  it('hits decals respecting rotation and layers them below props & notes and above rooms', () => {
    const doc = makeWorld({
      decals: [makeDecal('rug-1', { x: 3000, y: 3000 }, { widthMm: 2000, depthMm: 800, rotationDeg: 90 })],
      props: [makeProp('table-1', { x: 3000, y: 3000 }, { sizeMm: { width: 400, depth: 400, height: 750 } })],
    })
    const view = filterWorldForAudience(doc, 'gm')

    // Center overlaps prop + decal + room -> prop wins, stack has prop -> decal -> room
    expect(hitTestWorldView2D(view, { x: 3000, y: 3000 }, 0)).toEqual({ kind: 'prop', id: 'table-1' })
    expect(hitTestStackWorldView2D(view, { x: 3000, y: 3000 }, 0)).toEqual([
      { kind: 'prop', id: 'table-1' },
      { kind: 'decal', id: 'rug-1' },
      { kind: 'room', id: 'hall' },
    ])

    // Along rotated long axis (Y) at y=3800 is inside the rotated 2000mm decal (half=1000)
    expect(hitTestWorldView2D(view, { x: 3000, y: 3800 }, 0)).toEqual({ kind: 'decal', id: 'rug-1' })
    // Along rotated short axis (X) at x=3800 is outside the rotated 800mm decal (half=400) -> falls through to room
    expect(hitTestWorldView2D(view, { x: 3800, y: 3000 }, 0)).toEqual({ kind: 'room', id: 'hall' })
  })

  it('never hits GM decals or masked decals in player view', () => {
    const doc = makeWorld({
      decals: [
        makeDecal('gm-sigil', { x: 2000, y: 2000 }, { kind: 'chalk-sigil', visibility: 'gm' }),
        makeDecal('masked-blood', { x: 6000, y: 2000 }, { kind: 'bloodstain', visibility: 'public' }),
        makeDecal('public-rug', { x: 2000, y: 4500 }, { visibility: 'public' }),
      ],
      privacyMasks: [
        { id: 'fog-1', floorId, polygonMm: rect(5000, 1000, 7500, 3500), preservePublicRooms: false },
      ],
    })
    const basePlayerView = filterWorldForAudience(doc, 'player')
    // Inject decals directly to test canvas2d defense-in-depth regardless of core spatialDocument projection.
    const playerView = { ...basePlayerView, decals: doc.decals }

    expect(hitTestWorldView2D(playerView, { x: 2000, y: 2000 }, 0)).toEqual({ kind: 'room', id: 'hall' })
    expect(hitTestStackWorldView2D(playerView, { x: 2000, y: 2000 }, 0).some(h => h.id === 'gm-sigil')).toBe(false)
    expect(hitTestRectWorldView2D(playerView, { x: 0, y: 0, width: 8000, height: 6000 })).toEqual([
      { kind: 'decal', id: 'public-rug' },
    ])

    // Masked decal hits privacy mask, not decal (player view anonymizes mask ids to mask:<index>)
    expect(hitTestWorldView2D(playerView, { x: 6000, y: 2000 }, 0)?.kind).toBe('privacyMask')
    expect(hitTestStackWorldView2D(playerView, { x: 6000, y: 2000 }, 0).some(h => h.id === 'masked-blood')).toBe(false)

    // Public unmasked decal is selectable
    expect(hitTestWorldView2D(playerView, { x: 2000, y: 4500 }, 0)).toEqual({ kind: 'decal', id: 'public-rug' })
  })

  it('filters decals belonging to hidden user layers', () => {
    const doc = makeWorld({
      layers: [{ id: 'layer-hidden', name: 'Hidden', visible: false, locked: false, order: 0 }],
      decals: [makeDecal('hidden-decal', { x: 3000, y: 3000 }, { layerId: 'layer-hidden' })],
    })
    const gmView = filterWorldForAudience(doc, 'gm')
    expect(visibleLayerView2D(gmView).decals).toEqual([])
    expect(hitTestWorldView2D(gmView, { x: 3000, y: 3000 }, 0)).toEqual({ kind: 'room', id: 'hall' })
  })
})

describe('Canvas2D M4 curved labels hit testing', () => {
  it('hits curved map label along any segment far from its anchor midpoint', () => {
    const curvedNote: NoteV2 = {
      id: 'river-label',
      floorId,
      kind: 'label',
      positionMm: { x: 4000, y: 3000 },
      title: '银溪河',
      text: '银溪河',
      visibility: 'public',
      labelStyle: 'river',
      fontScale: 1.2,
      curvePointsMm: [
        { x: 1000, y: 1500 },
        { x: 4000, y: 3000 },
        { x: 7000, y: 4500 },
      ],
    }
    const view = filterWorldForAudience(makeWorld({ notes: [curvedNote] }), 'gm')

    expect(hitTestWorldView2D(view, { x: 1400, y: 1700 }, 0)).toEqual({ kind: 'note', id: 'river-label' })
    expect(hitTestWorldView2D(view, { x: 6600, y: 4300 }, 0)).toEqual({ kind: 'note', id: 'river-label' })
    expect(hitTestStackWorldView2D(view, { x: 1400, y: 1700 }, 0)[0]).toEqual({ kind: 'note', id: 'river-label' })
    expect(hitTestWorldView2D(view, { x: 1000, y: 5000 }, 0)).toEqual({ kind: 'room', id: 'hall' })
  })
})

describe('Canvas2D M4 render integration', () => {
  it('draws decals after rooms/floors and before props/walls, and renders encounter pins & curved labels cleanly', () => {
    const callOrder: string[] = []
    const decalSpy = vi.spyOn(storyDecals, 'drawStoryDecals2D').mockImplementation(() => {
      callOrder.push('decals')
    })
    const decalStampSpy = vi.spyOn(storyDecals, 'drawStoryDecal2D').mockImplementation(() => {
      callOrder.push('decalStamp')
    })
    const pinSpy = vi.spyOn(curvedLettering, 'drawEncounterPin2D').mockImplementation(() => {
      callOrder.push('pin')
    })
    const styledLabelSpy = vi.spyOn(curvedLettering, 'drawStyledFreeLabel2D').mockImplementation(() => {
      callOrder.push('styledLabel')
    })
    const curvedDraftSpy = vi.spyOn(curvedLettering, 'drawCurvedMapText2D').mockImplementation(() => {
      callOrder.push('curvedDraft')
      return true
    })

    const doc = makeWorld({
      decals: [makeDecal('scorch-1', { x: 3000, y: 3000 }, { kind: 'scorch' })],
      props: [makeProp('crate-1', { x: 3000, y: 3000 }, { category: 'crate' })],
      notes: [
        { id: 'pin-1', floorId, kind: 'note', positionMm: { x: 2000, y: 2000 }, text: 'Encounter', visibility: 'public', pinNumber: 7, pinTone: 'crimson' },
        { id: 'label-1', floorId, kind: 'label', positionMm: { x: 4000, y: 4000 }, text: '王道', visibility: 'public', labelStyle: 'road', curvePointsMm: [{ x: 2500, y: 4000 }, { x: 5500, y: 4200 }] },
        { id: 'classic-1', floorId, kind: 'note', positionMm: { x: 6000, y: 2000 }, title: 'Old note', text: 'Classic', visibility: 'public' },
      ],
    })
    const view = filterWorldForAudience(doc, 'gm')
    const ctx = makeMockCtx()

    // Track floor/room fill and prop draw relative to decals call
    const origFill = ctx.fill.bind(ctx)
    const origTranslate = ctx.translate.bind(ctx)
    let roomFilledBeforeDecal = false
    let propDrawnAfterDecal = false
    ctx.fill = ((...args: unknown[]) => {
      if (!callOrder.includes('decals')) roomFilledBeforeDecal = true
      return (origFill as (...a: unknown[]) => unknown)(...args)
    }) as typeof ctx.fill
    ctx.translate = ((x: number, y: number) => {
      if (x === 3000 && y === 3000 && callOrder.includes('decals')) propDrawnAfterDecal = true
      return origTranslate(x, y)
    }) as typeof ctx.translate

    try {
      expect(() => renderWorldView2D(ctx, view, viewport, {
        selectedId: 'scorch-1',
        previewOverlay: {
          decalStamp: {
            kind: 'arcane-circle',
            positionMm: { x: 4500, y: 2500 },
            widthMm: 1800,
            depthMm: 1800,
            rotationDeg: 15,
            opacity: 0.85,
            seed: 42,
          },
          curvedLabelDraft: {
            pointsMm: [{ x: 1000, y: 1000 }, { x: 3000, y: 1200 }],
            text: '黑松林',
            labelStyle: 'region',
            fontScale: 1.1,
          },
        },
      })).not.toThrow()

      expect(roomFilledBeforeDecal).toBe(true)
      expect(propDrawnAfterDecal).toBe(true)
      expect(decalSpy).toHaveBeenCalledTimes(1)
      expect(pinSpy).toHaveBeenCalledTimes(1)
      expect(styledLabelSpy).toHaveBeenCalledTimes(1)
      expect(decalStampSpy).toHaveBeenCalledTimes(1)
      expect(curvedDraftSpy).toHaveBeenCalledTimes(1)
    } finally {
      decalSpy.mockRestore()
      decalStampSpy.mockRestore()
      pinSpy.mockRestore()
      styledLabelSpy.mockRestore()
      curvedDraftSpy.mockRestore()
    }
  })
})
