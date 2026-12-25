import { describe, expect, it, vi } from 'vitest'
import type { PointMm, WorldViewV2 } from '@sceneweave/core'
import { districtEditHud, drawDistrictEdit2D, type DistrictEditOverlay } from './district-edit2d.js'

const viewport = { widthPx: 300, heightPx: 200, zoomPxPerM: 20, centerMm: { x: 5000, y: 0 } }
const world = { audience: 'gm' } as WorldViewV2
const cursor = { x: 1000, y: 0 }
const rect = (x: number, y: number, w: number, h: number): PointMm[] =>
  [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]

function drawing() {
  const calls = {
    save: vi.fn(), restore: vi.fn(), arc: vi.fn(), roundRect: vi.fn(), fillText: vi.fn(),
    rotate: vi.fn(), translate: vi.fn(), clip: vi.fn(), setLineDash: vi.fn(), measureText: (text: string) => ({ width: text.length * 6 }),
  }
  const context = new Proxy(calls, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) })
  return { ...calls, context: context as unknown as CanvasRenderingContext2D }
}

describe('district edit overlay', () => {
  it('skips all rendering for the player audience even with GM draft data', () => {
    const { context, save } = drawing()
    drawDistrictEdit2D(context, viewport, { audience: 'player' } as WorldViewV2, {
      mode: 'insert', reason: '主持人冲突', cavityMm: rect(0, 0, 4000, 3000),
    }, cursor)
    expect(save).not.toHaveBeenCalled()
  })

  it('draws cut intersections and anchors invalid feedback in the shared cursor HUD', () => {
    const { context, arc, setLineDash } = drawing()
    const curve = [{ x: 0, y: 0 }, { x: 2500, y: 0 }]
    const edit: DistrictEditOverlay = { mode: 'split', curveMm: curve, intersections: curve, reason: '切口必须贯穿' }
    drawDistrictEdit2D(context, viewport, world, edit)
    expect(arc).toHaveBeenCalledTimes(4)
    expect(setLineDash).toHaveBeenCalledWith([6, 4])
    expect(districtEditHud(edit, cursor)).toMatchObject({ hud: { pointMm: cursor, text: edit.reason }, sketch: { invalid: true } })
  })

  it('distinguishes void, shear edges, expansion and directional ports', () => {
    const { context, fillText, rotate, clip, setLineDash } = drawing()
    drawDistrictEdit2D(context, viewport, world, {
      mode: 'insert', scopeMm: rect(0, 0, 12000, 12000), axis: 'y', cavityMm: rect(0, 0, 12000, 4000),
      metrics: {
        newCavityAreaMm2: 48_000_000n, floorAreaDeltaMm2: 96_000_000n, unassignedMarginAreaMm2: 48_000_000n,
        negativeShiftMm: 0, positiveShiftMm: 4000, movedEntityCount: 8,
      },
      expandedBoundsMm: { x: -12000, y: 0, width: 24000, height: 16000 },
      ports: [{ kind: 'road', side: 'negative', pointMm: cursor, directionMm: { x: 0, y: 1000 }, elevationMm: 0, sourceId: 'r1' }],
    })
    expect(clip).toHaveBeenCalledOnce()
    expect(setLineDash).toHaveBeenCalledWith([3, 6])
    expect(setLineDash).toHaveBeenCalledWith([2, 4])
    expect(rotate).toHaveBeenCalledWith(Math.PI / 2)
    expect(fillText.mock.calls.map(([label]) => label)).toEqual(['新空腔 48 ㎡', '道路'])
  })

  it('moves only wide ground markers along the contact edge and keeps labels behind arrows', () => {
    const { context, fillText, translate } = drawing()
    const pointMm = { x: 5000, y: 0 }
    const directionMm = { x: 0, y: -1000 }
    drawDistrictEdit2D(context, viewport, world, {
      mode: 'insert',
      ports: [
        { kind: 'road', side: 'positive', pointMm, directionMm, elevationMm: 0, sourceId: 'road' },
        { kind: 'ground', side: 'positive', pointMm, directionMm, elevationMm: 0, widthMm: 8000, sourceId: 'field' },
      ],
    })
    expect(translate.mock.calls).toEqual([[204, 100], [150, 100]])
    expect(fillText.mock.calls).toEqual([['地表', 204, 124], ['道路', 150, 124]])
  })

  it('draws a scale-correct brush ring and explicit external conflict markers', () => {
    const { context, arc, roundRect } = drawing()
    const edit: DistrictEditOverlay = { mode: 'restore', radiusMm: 1250, conflictBoundsMm: [{ ...cursor, width: 0, height: 0 }] }
    drawDistrictEdit2D(context, viewport, world, edit, cursor)
    expect(arc).toHaveBeenCalledWith(70, 100, 25, 0, 2 * Math.PI)
    expect(roundRect).toHaveBeenCalledWith(61, 91, 18, 18, 4)
    expect(districtEditHud(edit, cursor)?.hud?.text).toBe('半径 1.25 m')
  })
})
