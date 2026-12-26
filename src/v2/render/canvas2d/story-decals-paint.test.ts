import { describe, expect, it } from 'vitest'
import {
  filterWorldForAudience,
  type CartographyStyleId,
  type DecalKind,
  type DecalV2,
  type PointMm,
  type WorldDocumentV2,
} from '@sceneweave/core'
import { drawStoryDecal2D, drawStoryDecals2D } from './story-decals-paint.js'

const ALL_KINDS: DecalKind[] = [
  'bloodstain',
  'scorch',
  'floor-crack',
  'arcane-circle',
  'woven-rug',
  'footprints',
  'wagon-ruts',
  'rubble',
  'oil-puddle',
  'chalk-sigil',
]

const ALL_STYLES: CartographyStyleId[] = [
  'pen-parchment',
  'medieval-illustrated',
  'cartoon-storybook',
  'line-art',
]

interface OpTrace {
  fills: number
  strokes: number
  fillRects: number
  strokeRects: number
  arcs: number
  ellipses: number
  rotations: number[]
  translates: [number, number][]
  alphas: number[]
  dashedStrokes: number
  colors: string[]
  saveCount: number
  restoreCount: number
}

function makeCtx(): { ctx: CanvasRenderingContext2D; trace: OpTrace } {
  const trace: OpTrace = {
    fills: 0,
    strokes: 0,
    fillRects: 0,
    strokeRects: 0,
    arcs: 0,
    ellipses: 0,
    rotations: [],
    translates: [],
    alphas: [],
    dashedStrokes: 0,
    colors: [],
    saveCount: 0,
    restoreCount: 0,
  }
  const state = {
    fillStyle: '' as string | CanvasGradient | CanvasPattern,
    strokeStyle: '' as string | CanvasGradient | CanvasPattern,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    dash: [] as number[],
  }
  const stack: typeof state[] = []
  const noop = () => undefined
  const recordColor = (c: unknown) => {
    if (typeof c === 'string' && c) trace.colors.push(c)
  }
  const ctx = Object.assign(state, {
    save: () => {
      trace.saveCount++
      stack.push({ ...state, dash: [...state.dash] })
    },
    restore: () => {
      trace.restoreCount++
      const prev = stack.pop()
      if (prev) Object.assign(state, prev)
    },
    translate: (x: number, y: number) => trace.translates.push([x, y]),
    rotate: (a: number) => trace.rotations.push(a),
    scale: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    arc: () => { trace.arcs++ },
    ellipse: () => { trace.ellipses++ },
    fill: () => {
      trace.fills++
      trace.alphas.push(state.globalAlpha)
      recordColor(state.fillStyle)
    },
    stroke: () => {
      trace.strokes++
      trace.alphas.push(state.globalAlpha)
      recordColor(state.strokeStyle)
      if (state.dash.length > 0) trace.dashedStrokes++
    },
    fillRect: () => {
      trace.fillRects++
      recordColor(state.fillStyle)
    },
    strokeRect: () => {
      trace.strokeRects++
      recordColor(state.strokeStyle)
      if (state.dash.length > 0) trace.dashedStrokes++
    },
    setLineDash: (d: number[]) => { state.dash = d },
    createRadialGradient: () => ({ addColorStop: noop }),
    createLinearGradient: () => ({ addColorStop: noop }),
  })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, trace }
}

function makeDecal(kind: DecalKind, overrides: Partial<DecalV2> = {}): DecalV2 {
  return {
    id: `decal-${kind}`,
    floorId: 'ground',
    kind,
    positionMm: { x: 2000, y: 1500 },
    widthMm: 1600,
    depthMm: 1200,
    rotationDeg: 25,
    opacity: 0.85,
    seed: 42,
    visibility: 'public',
    ...overrides,
  }
}

const rect = (x0: number, y0: number, x1: number, y1: number): PointMm[] => [
  { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
]

function makeWorldWithDecals(decals: DecalV2[]): WorldDocumentV2 {
  return {
    format: 'sceneweave-world',
    schemaVersion: 2,
    id: 'decal-test',
    name: 'Decal Test',
    packId: 'fantasy-medieval',
    environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'original', sunAzimuthDeg: 135, sunElevationDeg: 60 },
    floors: [{ id: 'ground', name: 'Ground', index: 0, elevationMm: 0, boundsMm: { x: 0, y: 0, width: 10000, height: 8000 } }],
    buildings: [],
    rooms: [{
      id: 'hall', floorId: 'ground', name: 'Hall', purpose: 'hall', polygonMm: rect(0, 0, 5000, 5000),
      elevationMm: 0, floorMaterial: 'wood-floor', visibility: 'public',
    }],
    walls: [],
    props: [],
    assets: {},
    lights: [],
    notes: [],
    decals,
    paths: [],
    terrainAreas: [],
    privacyMasks: [{
      id: 'secret-mask',
      floorId: 'ground',
      polygonMm: rect(5500, 0, 9500, 5000),
      preservePublicRooms: false,
    }],
  }
}

describe('story-decals-paint', () => {
  it('draws all 10 decal kinds across every cartography style with balanced canvas state', () => {
    for (const styleId of ALL_STYLES) {
      for (const kind of ALL_KINDS) {
        const { ctx, trace } = makeCtx()
        const decal = makeDecal(kind)
        drawStoryDecal2D(ctx, decal, styleId, 16, false)
        expect(trace.saveCount).toBe(trace.restoreCount)
        expect(trace.translates[0]).toEqual([2000, 1500])
        expect(trace.rotations[0]).toBeCloseTo((25 * Math.PI) / 180)
        expect(trace.fills + trace.strokes + trace.fillRects + trace.strokeRects).toBeGreaterThan(2)
        expect(trace.alphas.every(a => a <= 0.851)).toBe(true)
      }
    }
  })

  it('draws deterministic output for identical seeds and varies styles distinctly', () => {
    const decal = makeDecal('bloodstain', { seed: 777 })
    const a = makeCtx()
    const b = makeCtx()
    drawStoryDecal2D(a.ctx, decal, 'pen-parchment', 16)
    drawStoryDecal2D(b.ctx, decal, 'pen-parchment', 16)
    expect(a.trace.colors).toEqual(b.trace.colors)
    expect(a.trace.fills).toBe(b.trace.fills)

    const c = makeCtx()
    drawStoryDecal2D(c.ctx, decal, 'cartoon-storybook', 16)
    expect(c.trace.colors).not.toEqual(a.trace.colors)
  })

  it('draws a gold dashed selection bounding frame and rotation knob when selected', () => {
    const decal = makeDecal('woven-rug', { widthMm: 2400, depthMm: 1400 })
    const { ctx, trace } = makeCtx()
    drawStoryDecal2D(ctx, decal, 'medieval-illustrated', 15, true)
    expect(trace.dashedStrokes).toBeGreaterThanOrEqual(1)
    expect(trace.colors).toContain('#d4a238')
    expect(trace.colors).toContain('#fff3cf')
  })

  it('honors custom tint override on tintable decals such as arcane-circle', () => {
    const decal = makeDecal('arcane-circle', { tint: '#8b3dff' })
    const { ctx, trace } = makeCtx()
    drawStoryDecal2D(ctx, decal, 'medieval-illustrated', 15)
    expect(trace.colors.some(c => c.includes('139, 61, 255'))).toBe(true)
  })

  it('culls out-of-bounds decals and hides masked decals from players in drawStoryDecals2D', () => {
    const doc = makeWorldWithDecals([
      makeDecal('scorch', { id: 'visible', positionMm: { x: 2000, y: 2000 } }),
      makeDecal('rubble', { id: 'culled', positionMm: { x: 25000, y: 25000 } }),
      makeDecal('bloodstain', { id: 'masked', positionMm: { x: 7000, y: 2000 } }),
    ])
    const visibleBounds = { x: 0, y: 0, width: 10000, height: 6000 }

    const playerView = { ...filterWorldForAudience(doc, 'player'), decals: doc.decals }
    const playerCtx = makeCtx()
    drawStoryDecals2D(playerCtx.ctx, playerView, 'pen-parchment', visibleBounds, 16, new Set(['visible']))
    expect(playerCtx.trace.translates.filter(([x]) => x === 2000)).toHaveLength(1)
    expect(playerCtx.trace.translates.some(([x]) => x === 7000)).toBe(false)
    expect(playerCtx.trace.translates.some(([x]) => x === 25000)).toBe(false)
    expect(playerCtx.trace.dashedStrokes).toBeGreaterThanOrEqual(1)

    const gmView = filterWorldForAudience(doc, 'gm')
    const gmCtx = makeCtx()
    drawStoryDecals2D(gmCtx.ctx, gmView, 'pen-parchment', visibleBounds, 16, new Set())
    expect(gmCtx.trace.translates.some(([x]) => x === 2000)).toBe(true)
    expect(gmCtx.trace.translates.some(([x]) => x === 7000)).toBe(true)
    expect(gmCtx.trace.translates.some(([x]) => x === 25000)).toBe(false)
  })
})
