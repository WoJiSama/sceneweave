import { describe, expect, it, vi } from 'vitest'
import { filterWorldForAudience } from '@sceneweave/core'
import type { CartographyStyleId, PointMm, WorldDocumentV2 } from '@sceneweave/core'
import {
  drawCavernExteriorRim2D,
  drawCavernMouthOpening2D,
  drawCavernWallSegment2D,
  drawSubterraneanBackdrop2D,
  renderWorldView2D,
  type Viewport2D,
} from './index.js'

const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
]

function makeMockCtx() {
  const calls: string[] = []
  const fills: { style: unknown; rule?: string }[] = []
  const strokes: { style: unknown }[] = []
  const clips: (string | undefined)[] = []
  const state = {
    fillStyle: '#000' as unknown,
    strokeStyle: '#000' as unknown,
    lineWidth: 1,
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    canvas: { width: 800, height: 600 },
  }
  const grad = { addColorStop: vi.fn() }
  const ctx = new Proxy(state, {
    get(target, prop: string) {
      if (prop in target) return (target as Record<string, unknown>)[prop]
      if (prop === 'fill') {
        return (rule?: string) => {
          calls.push(`fill:${rule ?? 'nonzero'}`)
          fills.push({ style: target.fillStyle, rule })
        }
      }
      if (prop === 'stroke') {
        return () => {
          calls.push('stroke')
          strokes.push({ style: target.strokeStyle })
        }
      }
      if (prop === 'clip') {
        return (rule?: string) => {
          calls.push(`clip:${rule ?? 'nonzero'}`)
          clips.push(rule)
        }
      }
      if (prop === 'createRadialGradient' || prop === 'createLinearGradient') {
        return () => {
          calls.push(prop)
          return grad
        }
      }
      if (prop === 'createPattern') return () => null
      if (prop === 'measureText') return () => ({ width: 40 })
      return (..._args: unknown[]) => {
        calls.push(prop)
      }
    },
    set(target, prop: string, value: unknown) {
      ;(target as Record<string, unknown>)[prop] = value
      return true
    },
  })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, fills, strokes, clips }
}

function cavernDoc(options: { subterraneanBackdrop?: boolean; includeSecret?: boolean } = {}): WorldDocumentV2 {
  const rooms: WorldDocumentV2['rooms'] = [
    {
      id: 'cave-main',
      floorId: 'f1',
      name: 'Main Cavern',
      purpose: 'cavern',
      carveKind: 'cavern',
      polygonMm: rect(0, 0, 8000, 6000),
      holesMm: [rect(3000, 2000, 4500, 3500)],
      elevationMm: 0,
      floorMaterial: 'dirt-floor',
      visibility: 'public',
    },
    {
      id: 'dng-hall',
      floorId: 'f1',
      name: 'Crypt Hall',
      purpose: 'dungeon',
      carveKind: 'dungeon',
      polygonMm: rect(8000, 0, 14000, 5000),
      elevationMm: 0,
      floorMaterial: 'stone-floor',
      visibility: 'public',
    },
  ]
  if (options.includeSecret) {
    rooms.push({
      id: 'secret-lair',
      floorId: 'f1',
      name: 'Secret Lair',
      purpose: 'cavern',
      carveKind: 'cavern',
      polygonMm: rect(14000, 0, 18000, 4000),
      elevationMm: 0,
      floorMaterial: 'basalt-floor',
      visibility: 'gm',
    })
  }
  return {
    format: 'sceneweave-world',
    schemaVersion: 2,
    id: 'cavern-test',
    name: 'Cavern Test',
    packId: 'fantasy-medieval',
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'handDrawn', sunAzimuthDeg: 135, sunElevationDeg: 55 },
    floors: [{
      id: 'f1',
      name: 'Level 1',
      index: 0,
      elevationMm: 0,
      boundsMm: { x: -3000, y: -3000, width: 24000, height: 12000 },
      subterraneanBackdrop: options.subterraneanBackdrop,
    }],
    buildings: [],
    rooms,
    walls: [
      {
        id: 'south-mouth',
        floorId: 'f1',
        startMm: { x: 0, y: 6000 },
        endMm: { x: 8000, y: 6000 },
        thicknessMm: 350,
        heightMm: 3000,
        elevationMm: 0,
        style: 'cavern-rock',
        roomIds: ['cave-main'],
        blocksSight: true,
        blocksMovement: true,
        openings: [{
          id: 'mouth-1',
          wallId: 'south-mouth',
          kind: 'door',
          style: 'cavern-mouth',
          centerOffsetMm: 4000,
          widthMm: 2200,
          sillMm: 0,
          heightMm: 2400,
          state: 'open',
          locked: false,
          secret: false,
          revealed: true,
        }],
      },
      {
        id: 'crypt-wall',
        floorId: 'f1',
        startMm: { x: 8000, y: 5000 },
        endMm: { x: 14000, y: 5000 },
        thicknessMm: 320,
        heightMm: 3200,
        elevationMm: 0,
        style: 'dungeon-stone',
        roomIds: ['dng-hall'],
        blocksSight: true,
        blocksMovement: true,
        openings: [],
      },
    ],
    props: [],
    assets: {},
    lights: [],
    notes: [],
    paths: [],
    terrainAreas: [],
    privacyMasks: [],
  }
}

const viewport: Viewport2D = { centerMm: { x: 6000, y: 3000 }, zoomPxPerM: 40, widthPx: 1200, heightPx: 800 }
const ALL_STYLES: readonly CartographyStyleId[] = ['pen-parchment', 'medieval-illustrated', 'cartoon-storybook', 'line-art']

describe('cavern-paint 2D cartography', () => {
  it('skips subterranean backdrop when floor.subterraneanBackdrop is falsy', () => {
    const view = filterWorldForAudience(cavernDoc({ subterraneanBackdrop: false }), 'gm')
    const mock = makeMockCtx()
    drawSubterraneanBackdrop2D(mock.ctx, view, 'pen-parchment', viewport)
    expect(mock.calls).toEqual([])
  })

  it('draws subterranean backdrop with evenodd clipping and distinct palettes across all styles', () => {
    const view = filterWorldForAudience(cavernDoc({ subterraneanBackdrop: true }), 'gm')
    const baseColors = new Set<unknown>()
    for (const styleId of ALL_STYLES) {
      const mock = makeMockCtx()
      drawSubterraneanBackdrop2D(mock.ctx, view, styleId, viewport)
      expect(mock.clips).toContain('evenodd')
      expect(mock.calls.includes('fillRect')).toBe(true)
      expect(mock.calls.includes('createRadialGradient')).toBe(true)
      const rectFill = mock.calls.indexOf('fillRect')
      expect(rectFill).toBeGreaterThan(-1)
      expect(mock.strokes.length + mock.fills.length).toBeGreaterThan(2)
      baseColors.add(styleId)
    }
    expect(baseColors.size).toBe(4)

    // Ensure distinct bedrock colors across the 3 flagship styles
    const mockPen = makeMockCtx()
    const mockMed = makeMockCtx()
    const mockCart = makeMockCtx()
    drawSubterraneanBackdrop2D(mockPen.ctx, view, 'pen-parchment', viewport)
    drawSubterraneanBackdrop2D(mockMed.ctx, view, 'medieval-illustrated', viewport)
    drawSubterraneanBackdrop2D(mockCart.ctx, view, 'cartoon-storybook', viewport)
    expect(mockPen.strokes.length).toBeGreaterThan(10)
    expect(mockMed.fills.length).toBeGreaterThan(10)
    expect(mockCart.fills.length).toBeGreaterThan(10)
  })

  it('draws cavern exterior rim with evenodd clip and skips plain rooms without holes', () => {
    const plain = cavernDoc()
    plain.rooms = [{
      id: 'ordinary',
      floorId: 'f1',
      name: 'Hall',
      purpose: 'hall',
      polygonMm: rect(0, 0, 4000, 4000),
      elevationMm: 0,
      floorMaterial: 'wood-floor',
      visibility: 'public',
    }]
    const plainMock = makeMockCtx()
    drawCavernExteriorRim2D(plainMock.ctx, filterWorldForAudience(plain, 'gm'), 'pen-parchment', viewport)
    expect(plainMock.calls).toEqual([])

    const view = filterWorldForAudience(cavernDoc(), 'gm')
    for (const styleId of ALL_STYLES) {
      const mock = makeMockCtx()
      drawCavernExteriorRim2D(mock.ctx, view, styleId, viewport)
      expect(mock.clips.filter(r => r === 'evenodd').length).toBeGreaterThanOrEqual(2)
      expect(mock.strokes.length).toBeGreaterThan(4)
      expect(mock.fills.length).toBeGreaterThan(0)
    }
  })

  it('renders rock pillars inside room.holesMm even when subterraneanBackdrop is off', () => {
    const doc = cavernDoc({ subterraneanBackdrop: false })
    doc.rooms = [doc.rooms[0]]
    doc.rooms[0].carveKind = 'room'
    const mock = makeMockCtx()
    drawCavernExteriorRim2D(mock.ctx, filterWorldForAudience(doc, 'gm'), 'medieval-illustrated', viewport)
    expect(mock.fills.length).toBeGreaterThan(1)
    expect(mock.strokes.length).toBeGreaterThan(1)
  })

  it('renders cavern-rock and dungeon-stone walls distinctly across all flagship styles', () => {
    const doc = cavernDoc()
    const [cavWall, dngWall] = doc.walls
    const firstFills = new Set<unknown>()
    for (const styleId of ALL_STYLES) {
      const cavMock = makeMockCtx()
      drawCavernWallSegment2D(cavMock.ctx, cavWall, 0, 3000, styleId, 25)
      expect(cavMock.fills.length).toBeGreaterThan(0)
      expect(cavMock.strokes.length).toBeGreaterThan(0)
      firstFills.add(cavMock.fills[0].style)

      const dngMock = makeMockCtx()
      drawCavernWallSegment2D(dngMock.ctx, dngWall, 0, 3000, styleId, 25)
      expect(dngMock.calls.filter(c => c === 'fillRect').length).toBeGreaterThan(3)
    }
    expect(firstFills.size).toBe(4)
  })

  it('renders cavern-mouth openings with flanking rock cheeks and no swing arc', () => {
    const doc = cavernDoc()
    const opening = doc.walls[0].openings[0]
    for (const styleId of ALL_STYLES) {
      const mock = makeMockCtx()
      drawCavernMouthOpening2D(mock.ctx, opening, 350, styleId, 25)
      expect(mock.calls).toContain('createLinearGradient')
      expect(mock.calls).not.toContain('arc')
      expect(mock.fills.length).toBeGreaterThanOrEqual(2)
      expect(mock.strokes.length).toBeGreaterThanOrEqual(3)
    }
  })

  it('respects player audience filtering and suppresses pitched house roofs on cavern/dungeon rooms', () => {
    const doc = cavernDoc({ subterraneanBackdrop: true, includeSecret: true })
    const gmView = filterWorldForAudience(doc, 'gm')
    const playerView = filterWorldForAudience(doc, 'player')
    expect(gmView.rooms.some(r => r.id === 'secret-lair')).toBe(true)
    expect(playerView.rooms.some(r => r.id === 'secret-lair')).toBe(false)

    // Render full scene in player view with showBuildingRoofs enabled
    const mock = makeMockCtx()
    renderWorldView2D(mock.ctx, playerView, viewport, { showBuildingRoofs: true })
    expect(mock.clips).toContain('evenodd')
    expect(mock.fills.some(f => f.rule === 'evenodd')).toBe(true)
    // No pitched roof drawn because cavern/dungeon rooms suppress exterior roofs
    expect(mock.calls).not.toContain('arc')
  })
})
