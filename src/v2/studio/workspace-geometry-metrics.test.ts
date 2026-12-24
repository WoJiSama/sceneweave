import { describe, expect, it } from 'vitest'
import {
  checkSingleRowNoOverflow, clipRect, computeUnobstructedCanvasMetrics, hasRectOverlap, unionRectArea,
} from './workspace-geometry-metrics'

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })

describe('workspace rectangle geometry', () => {
  it('adds disjoint and edge-adjacent rectangles', () => {
    expect(unionRectArea([box(0, 0, 10, 10), box(10, 0, 5, 10), box(20, 15, 4, 4)])).toBe(166)
  })

  it('counts shared coverage once, including a triple intersection and fractional edges', () => {
    const rects = [box(-2.5, -1, 8, 5), box(0.5, 1, 8, 5), box(2.5, -3, 3, 6)]
    expect(unionRectArea(rects)).toBe(71)
    expect(unionRectArea([...rects].reverse())).toBe(71)
  })

  it('handles identical and fully contained rectangles', () => {
    const outer = box(1, 2, 12, 8)
    expect(unionRectArea([box(5, 3, 3, 2), outer, outer])).toBe(96)
  })

  it('ignores empty rectangles without affecting adjacent coverage', () => {
    expect(unionRectArea([])).toBe(0)
    expect(unionRectArea([box(0, 0, 0, 4), box(0, 1, 4, -1), box(2, 3, 4, 5)])).toBe(20)
  })

  it('clips boxes on both axes and discards boxes outside or touching the viewport', () => {
    const viewport = box(10, 20, 100, 80)
    expect(clipRect(box(-5, 35, 200, 100), viewport)).toEqual(box(10, 35, 100, 65))
    expect(clipRect(box(90, 10, 40, 25), viewport)).toEqual(box(90, 20, 20, 15))
    expect(clipRect(box(110, 25, 20, 20), viewport)).toBeNull()
    expect(clipRect(box(5, 5, 4, 4), viewport)).toBeNull()
  })

  it('distinguishes sidebar edge contact from overlap, with an optional per-axis tolerance', () => {
    const canvas = box(200, 50, 900, 600)
    expect(hasRectOverlap(box(0, 50, 200, 600), canvas)).toBe(false)
    expect(hasRectOverlap(canvas, box(1100, 50, 180, 600))).toBe(false)
    expect(hasRectOverlap(canvas, box(1099.5, 50, 180, 600))).toBe(true)
    expect(hasRectOverlap(canvas, box(1099.5, 50, 180, 600), 0.5)).toBe(false)
    expect(hasRectOverlap(canvas, box(500, 649.5, 180, 20), 0.5)).toBe(false)
    expect(hasRectOverlap(canvas, box(1099, 50, 180, 600), 0.5)).toBe(true)
  })
})

describe('unobstructed workspace canvas', () => {
  it('deducts clipped topbar and drawer coverage without double-counting their intersection', () => {
    const canvas = box(10, 20, 100, 80)
    expect(computeUnobstructedCanvasMetrics(canvas, [
      box(0, 15, 120, 25), box(90, 30, 30, 80), box(120, 20, 50, 50),
    ])).toEqual({ canvasArea: 8000, occludedArea: 3200, unobstructedArea: 4800, unobstructedRatio: 0.6 })
  })

  it('reports full available area with no blockers and zero available area when covered', () => {
    const canvas = box(30, 40, 10, 20)
    expect(computeUnobstructedCanvasMetrics(canvas, [])).toEqual({
      canvasArea: 200, occludedArea: 0, unobstructedArea: 200, unobstructedRatio: 1,
    })
    expect(computeUnobstructedCanvasMetrics(canvas, [box(0, 0, 100, 100), canvas])).toEqual({
      canvasArea: 200, occludedArea: 200, unobstructedArea: 0, unobstructedRatio: 0,
    })
  })

  it('returns zero for every metric on a zero-area canvas', () => {
    expect(computeUnobstructedCanvasMetrics(box(0, 0, 0, 20), [box(0, 0, 100, 100)])).toEqual({
      canvasArea: 0, occludedArea: 0, unobstructedArea: 0, unobstructedRatio: 0,
    })
  })
})

describe('single-row workspace topbar', () => {
  it.each([1280, 1440, 1512])('accepts aligned controls with different heights at %ipx', width => {
    const left = 12
    const topbar = box(left, 8, width - 2 * left, 48)
    expect(checkSingleRowNoOverflow(topbar, [
      box(left, 16, 72, 32), box(left + 80, 19, 120, 24), box(width - left - 48, 16, 48, 34),
    ])).toBe(true)
  })

  it('rejects overflow on either horizontal edge even when aligned', () => {
    const topbar = box(12, 8, 1256, 48)
    expect(checkSingleRowNoOverflow(topbar, [box(11.5, 16, 64, 32)])).toBe(false)
    expect(checkSingleRowNoOverflow(topbar, [box(1220.5, 16, 48, 32)])).toBe(false)
  })

  it('rejects a wrapped row even if every control is inside the container', () => {
    const topbar = box(12, 8, 1256, 72)
    expect(checkSingleRowNoOverflow(topbar, [box(12, 12, 72, 28), box(12, 44, 72, 28)])).toBe(false)
  })

  it('applies the row drift tolerance across all controls', () => {
    const topbar = box(12, 8, 1256, 48)
    const controls = [box(12, 12, 72, 28), box(90, 16, 72, 28), box(168, 20, 72, 28)]
    expect(checkSingleRowNoOverflow(topbar, controls, 8)).toBe(true)
    expect(checkSingleRowNoOverflow(topbar, controls, 4)).toBe(false)
  })
})
