import { describe, expect, it } from 'vitest'
import { sampleLinearStrokeFrames } from './linear-prop-stroke.js'
import type { PointMm } from './world.js'

describe('sampleLinearStrokeFrames', () => {
  it('samples a straight horizontal polyline at exact arc-length intervals', () => {
    const line: PointMm[] = [{ x: 0, y: 0 }, { x: 4000, y: 0 }]
    const frames = sampleLinearStrokeFrames(line, 1000)

    expect(frames).toEqual([
      { positionMm: { x: 0, y: 0 }, rotationDeg: 0, index: 0 },
      { positionMm: { x: 1000, y: 0 }, rotationDeg: 0, index: 1 },
      { positionMm: { x: 2000, y: 0 }, rotationDeg: 0, index: 2 },
      { positionMm: { x: 3000, y: 0 }, rotationDeg: 0, index: 3 },
      { positionMm: { x: 4000, y: 0 }, rotationDeg: 0, index: 4 },
    ])
  })

  it('tracks tangent rotation across multi-segment corners', () => {
    const line: PointMm[] = [
      { x: 0, y: 0 },
      { x: 2000, y: 0 },
      { x: 2000, y: 2000 },
    ]
    const frames = sampleLinearStrokeFrames(line, 1000)

    expect(frames).toHaveLength(5)
    expect(frames[0]).toEqual({ positionMm: { x: 0, y: 0 }, rotationDeg: 0, index: 0 })
    expect(frames[1]).toEqual({ positionMm: { x: 1000, y: 0 }, rotationDeg: 0, index: 1 })
    expect(frames[2]).toEqual({ positionMm: { x: 2000, y: 0 }, rotationDeg: 0, index: 2 })
    expect(frames[3]).toEqual({ positionMm: { x: 2000, y: 1000 }, rotationDeg: 90, index: 3 })
    expect(frames[4]).toEqual({ positionMm: { x: 2000, y: 2000 }, rotationDeg: 90, index: 4 })
  })

  it('computes diagonal tangent angles and integer millimetre coordinates', () => {
    const frames = sampleLinearStrokeFrames([{ x: 0, y: 0 }, { x: 3000, y: 3000 }], 1000)
    expect(frames.length).toBeGreaterThanOrEqual(4)
    for (const frame of frames) {
      expect(Number.isSafeInteger(frame.positionMm.x)).toBe(true)
      expect(Number.isSafeInteger(frame.positionMm.y)).toBe(true)
      expect(frame.rotationDeg).toBeCloseTo(45, 2)
    }
  })

  it('applies deterministic seeded lateral and angular jitter', () => {
    const line: PointMm[] = [{ x: 0, y: 0 }, { x: 5000, y: 0 }]
    const opts = { jitterMm: 150, angleJitterDeg: 18, seed: 42 }
    const a = sampleLinearStrokeFrames(line, 1000, opts)
    const b = sampleLinearStrokeFrames(line, 1000, opts)
    const c = sampleLinearStrokeFrames(line, 1000, { ...opts, seed: 99 })

    expect(a).toEqual(b)
    expect(a).not.toEqual(c)
    for (const frame of a) {
      expect(Math.abs(frame.positionMm.y)).toBeLessThanOrEqual(150)
      const angleDiff = Math.min(frame.rotationDeg, 360 - frame.rotationDeg)
      expect(angleDiff).toBeLessThanOrEqual(18.001)
    }
  })

  it('handles empty, single-point, duplicate-point, and maxCount boundaries', () => {
    expect(sampleLinearStrokeFrames([], 500)).toEqual([])
    expect(sampleLinearStrokeFrames([{ x: 100, y: 200 }], 500)).toEqual([
      { positionMm: { x: 100, y: 200 }, rotationDeg: 0, index: 0 },
    ])
    expect(sampleLinearStrokeFrames([{ x: 100, y: 200 }, { x: 100, y: 200 }], 500)).toEqual([
      { positionMm: { x: 100, y: 200 }, rotationDeg: 0, index: 0 },
    ])
    expect(sampleLinearStrokeFrames([{ x: 0, y: 0 }, { x: 10000, y: 0 }], 500, { maxCount: 4 })).toHaveLength(4)
    expect(sampleLinearStrokeFrames([{ x: 0, y: 0 }, { x: 10000, y: 0 }], 500, { maxCount: 0 })).toEqual([])
  })

  it('rejects invalid spacing or jitter parameters', () => {
    const line: PointMm[] = [{ x: 0, y: 0 }, { x: 1000, y: 0 }]
    expect(() => sampleLinearStrokeFrames(line, 0)).toThrow(RangeError)
    expect(() => sampleLinearStrokeFrames(line, -100)).toThrow(RangeError)
    expect(() => sampleLinearStrokeFrames(line, Number.NaN)).toThrow(RangeError)
    expect(() => sampleLinearStrokeFrames(line, 500, { jitterMm: -1 })).toThrow(RangeError)
    expect(() => sampleLinearStrokeFrames(line, 500, { angleJitterDeg: -1 })).toThrow(RangeError)
    expect(() => sampleLinearStrokeFrames(line, 500, { maxCount: -1 })).toThrow(RangeError)
  })
})
