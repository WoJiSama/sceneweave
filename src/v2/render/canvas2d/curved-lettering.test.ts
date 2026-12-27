import { describe, expect, it } from 'vitest'
import type { MapLetteringStyle, NoteV2, PointMm, WorldDocumentV2 } from '@sceneweave/core'
import { filterWorldForAudience } from '@sceneweave/core'
import {
  drawCurvedMapText2D,
  drawEncounterPin2D,
  drawStyledFreeLabel2D,
} from './curved-lettering.js'
import { drawMapLabels } from './map-labels.js'

interface TextTrace {
  fillTexts: string[]
  strokeTexts: string[]
  rotations: number[]
  translates: [number, number][]
  dashedStrokes: number
  fills: number
  strokes: number
  colors: string[]
  saveCount: number
  restoreCount: number
  fonts: string[]
}

function makeCtx(withStrokeText = true): { ctx: CanvasRenderingContext2D; trace: TextTrace } {
  const trace: TextTrace = {
    fillTexts: [],
    strokeTexts: [],
    rotations: [],
    translates: [],
    dashedStrokes: 0,
    fills: 0,
    strokes: 0,
    colors: [],
    saveCount: 0,
    restoreCount: 0,
    fonts: [],
  }
  const state = {
    fillStyle: '',
    strokeStyle: '',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    dash: [] as number[],
  }
  const stack: typeof state[] = []
  const noop = () => undefined
  const ctx: Record<string, unknown> = Object.assign(state, {
    save: () => {
      trace.saveCount++
      stack.push({ ...state, dash: [...state.dash] })
    },
    restore: () => {
      trace.restoreCount++
      const prev = stack.pop()
      if (prev) Object.assign(state, prev)
    },
    scale: noop,
    translate: (x: number, y: number) => trace.translates.push([x, y]),
    rotate: (a: number) => trace.rotations.push(a),
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    roundRect: noop,
    strokeRect: () => {
      trace.strokes++
      trace.colors.push(state.strokeStyle)
      if (state.dash.length > 0) trace.dashedStrokes++
    },
    fill: () => {
      trace.fills++
      trace.colors.push(state.fillStyle)
    },
    stroke: () => {
      trace.strokes++
      trace.colors.push(state.strokeStyle)
      if (state.dash.length > 0) trace.dashedStrokes++
    },
    setLineDash: (d: number[]) => { state.dash = d },
    createRadialGradient: () => ({ addColorStop: noop }),
    measureText: (t: string) => ({ width: Array.from(t).length * 7 }),
    fillText: (t: string) => {
      trace.fonts.push(state.font)
      trace.fillTexts.push(t)
      trace.colors.push(state.fillStyle)
    },
  })
  if (withStrokeText) {
    ctx.strokeText = (t: string) => {
      trace.strokeTexts.push(t)
    }
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, trace }
}

describe('curved-lettering', () => {
  const riverCurve: PointMm[] = [
    { x: 0, y: 1000 },
    { x: 2000, y: 600 },
    { x: 4000, y: 1400 },
    { x: 6000, y: 1000 },
  ]

  it('rejects empty text or curves shorter than 200mm', () => {
    const { ctx, trace } = makeCtx()
    expect(drawCurvedMapText2D(ctx, '   ', riverCurve, { styleId: 'pen-parchment', pixel: 15 })).toBe(false)
    expect(drawCurvedMapText2D(ctx, '溪', [{ x: 0, y: 0 }, { x: 120, y: 0 }], { styleId: 'pen-parchment', pixel: 15 })).toBe(false)
    expect(trace.fillTexts).toHaveLength(0)
  })

  it('renders CJK and multi-byte glyphs left-to-right even when the input polyline runs right-to-left', () => {
    const reversed = [...riverCurve].reverse()
    const { ctx, trace } = makeCtx()
    const ok = drawCurvedMapText2D(ctx, '银镜之河', reversed, {
      styleId: 'medieval-illustrated',
      labelStyle: 'river',
      isWater: true,
      pixel: 16,
    })
    expect(ok).toBe(true)
    expect(trace.fillTexts).toEqual(['银', '镜', '之', '河'])
    expect(trace.strokeTexts).toEqual(['银', '镜', '之', '河'])
    // Every character rotation should stay upright (|angle| < PI/2)
    for (const angle of trace.rotations) {
      expect(Math.abs(angle)).toBeLessThan(Math.PI / 2)
    }
    expect(trace.saveCount).toBe(trace.restoreCount)
  })

  it('works cleanly when ctx.strokeText is absent (minimal mock contexts)', () => {
    const { ctx, trace } = makeCtx(false)
    const ok = drawCurvedMapText2D(ctx, 'King Road', riverCurve, {
      styleId: 'pen-parchment',
      labelStyle: 'road',
      pixel: 18,
    })
    expect(ok).toBe(true)
    expect(trace.fillTexts.join('')).toBe('King Road')
  })

  it('draws ribbon banner backdrop for banner style and dashed guide when selected', () => {
    const { ctx, trace } = makeCtx()
    const styles: MapLetteringStyle[] = ['banner', 'landmark', 'region']
    for (const labelStyle of styles) {
      drawCurvedMapText2D(ctx, '北境', riverCurve, {
        styleId: 'cartoon-storybook',
        labelStyle,
        pixel: 14,
        selected: labelStyle === 'banner',
      })
    }
    expect(trace.dashedStrokes).toBeGreaterThanOrEqual(1)
    expect(trace.fills).toBeGreaterThanOrEqual(2)
    expect(trace.saveCount).toBe(trace.restoreCount)
  })

  it('draws encounter medallion pins with number, optional title pill, and GM dashed ring', () => {
    const note: NoteV2 = {
      id: 'pin-1',
      floorId: 'ground',
      positionMm: { x: 1800, y: 2200 },
      title: '铁砧旅店',
      text: 'Meet the informant',
      kind: 'note',
      visibility: 'gm',
      pinNumber: 12,
      pinTone: 'crimson',
    }
    const { ctx, trace } = makeCtx()
    drawEncounterPin2D(ctx, note, 'medieval-illustrated', 16, true)
    expect(trace.fillTexts).toContain('12')
    expect(trace.fillTexts).toContain('铁砧旅店')
    expect(trace.dashedStrokes).toBeGreaterThanOrEqual(1)
    expect(trace.colors).toContain('#ffdf75')
    expect(trace.saveCount).toBe(trace.restoreCount)
  })

  it('routes styled free labels through curved text when curvePointsMm is present', () => {
    const curvedNote: NoteV2 = {
      id: 'lbl-curve',
      floorId: 'ground',
      positionMm: { x: 3000, y: 1000 },
      text: '翡翠河谷',
      kind: 'label',
      visibility: 'public',
      curvePointsMm: riverCurve,
      labelStyle: 'region',
      fontScale: 1.2,
    }
    const curved = makeCtx()
    drawStyledFreeLabel2D(curved.ctx, curvedNote, 'pen-parchment', 15, false)
    expect(curved.trace.fillTexts).toEqual(['翡', '翠', '河', '谷'])

    const straightNote: NoteV2 = {
      ...curvedNote,
      id: 'lbl-straight',
      curvePointsMm: undefined,
      labelStyle: 'banner',
    }
    const straight = makeCtx()
    drawStyledFreeLabel2D(straight.ctx, straightNote, 'pen-parchment', 15, true)
    expect(straight.trace.fillTexts).toEqual(['翡翠河谷'])
    expect(straight.trace.dashedStrokes).toBeGreaterThanOrEqual(1)
  })

  it('upgrades named curved roads in drawMapLabels to curved lettering instead of boxy pills', () => {
    const doc: WorldDocumentV2 = {
      format: 'sceneweave-world',
      schemaVersion: 2,
      id: 'curved-labels-world',
      name: 'Curved Labels',
      packId: 'fantasy-medieval',
      environment: { timeOfDay: 'noon', weather: 'clear', artStyle2D: 'handDrawn', sunAzimuthDeg: 135, sunElevationDeg: 60 },
      floors: [{ id: 'ground', name: 'Ground', index: 0, elevationMm: 0, boundsMm: { x: 0, y: 0, width: 10000, height: 6000 } }],
      buildings: [],
      rooms: [],
      walls: [],
      props: [],
      assets: {},
      lights: [],
      notes: [],
      paths: [{
        id: 'kings-road',
        floorId: 'ground',
        kind: 'road',
        centerlineMm: riverCurve,
        widthMm: 1200,
        elevationMm: 0,
        material: 'path-gravel',
        visibility: 'public',
        mapLabel: { name: '国王大道' },
      }],
      terrainAreas: [],
      privacyMasks: [],
    }
    const view = filterWorldForAudience(doc, 'player')
    const { ctx, trace } = makeCtx()
    drawMapLabels(ctx, view, { x: 0, y: 0, width: 10000, height: 6000 }, 16, 'auto', 1)
    expect(trace.fillTexts).toEqual(['国', '王', '大', '道'])
  })
})
