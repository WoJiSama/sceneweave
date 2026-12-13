import { describe, expect, it } from 'vitest'
import {
  MAX_BRUSH_STROKE_POINTS, MIN_POLYGON_AREA_MM2,
  cleanPointsMm, constrainAnglePointMm, generateScatterPointsMm, isSimplePolygonMm, isSimpleRingMm,
  polygonAreaMm2, polylineLengthMm, roundPointMm, simplifyAndSmoothPolygonMm, simplifyAndSmoothPolylineMm,
  simplifyPolylineMm, smoothPolygonChaikinMm, smoothPolylineChaikinMm, strokeFootprintMm, translatePointMm,
} from './drawing.js'
import type { PointMm } from './world.js'

function pt(x: number, y: number): PointMm { return { x, y } }
const origin = pt(0, 0)
const square = [origin, pt(1000, 0), pt(1000, 1000), pt(0, 1000)]

function distance(a: PointMm, b: PointMm): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

describe('terrain brush footprint', () => {
  function footprint(points: readonly PointMm[], widthMm: number): PointMm[] {
    const result = strokeFootprintMm(points, widthMm)
    if ('reason' in result) throw new Error(`Unable to buffer stroke: ${result.reason}`)
    return result.polygonMm
  }

  it('keeps a short stroke and minor pointer jitter inside one round stamp', () => {
    const center = pt(125, -300)
    const stamp = footprint([center], 1000)
    expect(stamp).toEqual(footprint([center, pt(143, -310), pt(129, -294)], 1000))
    expect(stamp).toContainEqual(pt(625, -300))
    expect(stamp).toContainEqual(pt(125, -800))
    expect(isSimplePolygonMm(stamp)).toBe(true)
  })

  it('sweeps a constant-width strip and merges a stroke that retraces itself', () => {
    const start = pt(100, -200), end = pt(4100, -200)
    const strip = footprint([start, end], 1000)
    const backtrack = footprint([start, end, start, end], 1000)
    expect(backtrack).toEqual(strip)
    expect(isSimplePolygonMm(strip)).toBe(true)
    expect(strip).toContainEqual(pt(-400, -200))
    expect(strip).toContainEqual(pt(4600, -200))
    expect(strip).toContainEqual(pt(100, 300))
    expect(strip).toContainEqual(pt(4100, -700))
    expect(polygonAreaMm2(strip)).toBeGreaterThan(4_700_000)
  })

  it('merges a crossing without a hole and rejects a loop that leaves a hole', () => {
    const crossed = [pt(-1800, -1800), pt(1800, 1800), origin, pt(-1800, 1800), pt(1800, -1800)]
    const cross = footprint(crossed, 750)
    expect(isSimplePolygonMm(cross)).toBe(true)
    expect(cross.every(({ x, y }) => Number.isSafeInteger(x) && Number.isSafeInteger(y))).toBe(true)
    expect(strokeFootprintMm([origin, pt(3000, 0), pt(3000, 3000), pt(0, 3000), origin], 500)).toEqual({ reason: 'hole' })
  })

  it('rejects unsafe coordinates and boundedly rejects oversized strokes', () => {
    const oversized = Array.from({ length: MAX_BRUSH_STROKE_POINTS + 1 }, (_, i) => pt(i * 200, 0))
    expect(strokeFootprintMm(oversized, 500)).toEqual({ reason: 'complex' })
    expect(strokeFootprintMm([pt(Number.MAX_SAFE_INTEGER - 100, 0)], 1000)).toEqual({ reason: 'invalid' })
    expect(strokeFootprintMm([origin], -1)).toEqual({ reason: 'invalid' })
  })
})

describe('integer millimetre drawing geometry', () => {
  it('rounds to safe millimetres, canonicalizes zero and rejects invalid coordinates on either axis', () => {
    expect(roundPointMm(pt(-0.5, -0))).toEqual(origin)
    expect(roundPointMm(pt(-2.5, 2.5))).toEqual(pt(-2, 3))
    expect(roundPointMm(pt(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER))).toEqual(pt(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER))
    for (const bad of [NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, Number.MIN_SAFE_INTEGER - 1]) {
      expect(() => roundPointMm(pt(bad, 0))).toThrow(RangeError)
      expect(() => cleanPointsMm([pt(0, bad)], false)).toThrow(RangeError)
      expect(isSimplePolygonMm([...square, pt(bad, 0)])).toBe(false)
    }
  })

  it('rejects malformed JSON vertices before numeric coercion', () => {
    const malformed: unknown[] = [null, { x: null, y: '10' }, { x: null, y: 0 }, { x: 0, y: '10' }, { x: false, y: 0 }, {}]
    for (const value of malformed) {
      const vertex = value as PointMm
      const polygon = [vertex, ...square.slice(1)]
      expect(() => roundPointMm(vertex)).toThrow(RangeError)
      expect(() => cleanPointsMm(polygon, true)).toThrow(RangeError)
      expect(isSimplePolygonMm(polygon)).toBe(false)
    }
  })

  it('translates by an integer offset and validates the rounded sum', () => {
    const point = Object.freeze(pt(-1.4, 0.5)), offset = Object.freeze(pt(1, -2))
    expect(translatePointMm(point, offset)).toEqual(pt(0, -1))
    expect(translatePointMm(point, origin)).toEqual(pt(-1, 1))
    expect(() => translatePointMm(pt(Number.MAX_SAFE_INTEGER, 0), pt(1, 0))).toThrow(RangeError)
    expect(() => translatePointMm(origin, pt(0, -Infinity))).toThrow(RangeError)
  })

  it('cleans consecutive rounded samples and only removes the closing duplicate for a ring', () => {
    const a = Object.freeze(pt(-0.2, 0.3)), b = Object.freeze(pt(1000.1, 0))
    const samples = Object.freeze([a, origin, b, pt(1000.2, 0), a, square[2], a, a])
    expect(cleanPointsMm(samples, false)).toEqual([origin, square[1], origin, square[2], origin])
    expect(cleanPointsMm(samples, true)).toEqual([origin, square[1], origin, square[2]])
    expect(cleanPointsMm([a, a], true)).toEqual([origin])
    expect(a).toEqual(pt(-0.2, 0.3))
  })

  it('measures unsigned shoelace area and open length, including fractional metric results', () => {
    const triangle = [origin, pt(3, 4), pt(3, 0)]
    expect(polygonAreaMm2(triangle)).toBe(6)
    expect(polygonAreaMm2([...triangle, origin].reverse())).toBe(6)
    expect(polygonAreaMm2([origin, pt(1, 0), pt(0, 1)])).toBe(0.5)
    expect(polygonAreaMm2([])).toBe(0)
    expect(polylineLengthMm(triangle)).toBe(9)
    expect(polylineLengthMm([...triangle, origin])).toBe(12)
    expect(polylineLengthMm([origin, origin, pt(1, 1)])).toBeCloseTo(Math.SQRT2)
    expect(polylineLengthMm([])).toBe(0)
    expect(polylineLengthMm([origin])).toBe(0)
  })

  it('accepts cleaned concave and subdivided rings in either winding and applies the inclusive area floor', () => {
    const lShape = [origin, pt(400, 0), pt(800, 0), pt(800, 300), pt(300, 300), pt(300, 800), pt(0, 800)]
    expect(isSimplePolygonMm([pt(0.1, 0), ...lShape, origin])).toBe(true)
    expect(isSimplePolygonMm([...lShape].reverse())).toBe(true)
    expect(MIN_POLYGON_AREA_MM2).toBe(10_000)
    expect(isSimplePolygonMm([origin, pt(200, 0), pt(0, 100)])).toBe(true)
    expect(isSimplePolygonMm([origin, pt(199, 0), pt(0, 100)])).toBe(false)
    const high = Number.MAX_SAFE_INTEGER
    const tiny = [pt(high - 1, high - 1), pt(high, high - 1), pt(high, high)]
    expect(polygonAreaMm2(tiny)).toBe(0.5)
    expect(isSimpleRingMm(tiny, 0)).toBe(true)
    expect(isSimplePolygonMm(tiny)).toBe(false)
    expect(isSimpleRingMm([origin, pt(50, 50), pt(100, 100)], 0)).toBe(false)
  })

  it('compares the exact doubled area for a half-square-millimetre difference at a large threshold', () => {
    const n = 2 ** 27, ring = [origin, pt(n, 1), pt(1, n)] // twice the area is n squared minus one
    expect(isSimpleRingMm(ring, n * n / 2)).toBe(false)
    expect(isSimpleRingMm(ring, n * n / 2 - 1)).toBe(true)
  })

  it('rejects crossings, non-adjacent touches, repeated vertices and retraced edges even with nonzero area', () => {
    const crossing = [origin, pt(800, 600), pt(0, 600), pt(600, 0)]
    const touch = [origin, pt(1000, 0), pt(1000, 1000), pt(500, 0), pt(0, 1000)]
    const repeated = [...square, square[1], pt(-500, 700)]
    const backtrack = [origin, pt(1000, 0), pt(500, 0), pt(500, 1000), pt(0, 1000)]
    const overlap = [origin, pt(1000, 0), pt(1000, 500), pt(300, 500), pt(300, 0), pt(700, 0), pt(700, 900), pt(0, 900)]
    for (const ring of [crossing, touch, repeated, backtrack, overlap]) {
      expect(polygonAreaMm2(ring)).toBeGreaterThan(10_000)
      expect(isSimplePolygonMm(ring)).toBe(false)
    }
    expect(isSimplePolygonMm([])).toBe(false)
    expect(isSimplePolygonMm([origin, pt(1000, 0), origin])).toBe(false)
  })

  it('projects the raw vector onto the nearest angular direction before rounding', () => {
    const a = pt(10, -20)
    expect(() => constrainAnglePointMm(a, { x: 250, y: null } as unknown as PointMm)).toThrow(RangeError)
    expect(constrainAnglePointMm(a, pt(1010, 380))).toEqual(pt(1010, -20))
    expect(constrainAnglePointMm(a, pt(1010, 580))).toEqual(pt(810, 780))
    expect(constrainAnglePointMm(a, pt(-990, 580))).toEqual(pt(-790, 780))
    expect(constrainAnglePointMm(a, pt(310, -1020), 90)).toEqual(pt(10, -1020))
    expect(constrainAnglePointMm(a, a)).toEqual(a)
    const far = Number.MAX_SAFE_INTEGER
    expect(constrainAnglePointMm(pt(far, 0), pt(1 - far, 5))).toEqual(pt(1 - far, 0))
    expect(constrainAnglePointMm(origin, pt(2, 1))).toEqual(pt(2, 2))
    expect(constrainAnglePointMm(origin, pt(-2, 1))).toEqual(pt(-2, 2))
    expect(constrainAnglePointMm(origin, pt(2, -1))).toEqual(pt(2, -2))
    expect(constrainAnglePointMm(origin, pt(1.6, 0.7))).toEqual(pt(1, 1))
    expect(constrainAnglePointMm(origin, pt(1000, 500), 30)).toEqual(pt(967, 558))
  })
})

describe('freehand simplification and corner cutting', () => {
  it('uses RDP distance to a finite segment and retains rounded endpoints', () => {
    const line = [pt(-0.2, 0), pt(500, 120), pt(1000.2, 0)]
    expect(simplifyPolylineMm(line)).toEqual([origin, pt(1000, 0)])
    expect(simplifyPolylineMm(line, 119)).toEqual([origin, pt(500, 120), pt(1000, 0)])
    const hairpin = [origin, pt(1600, 0), pt(1000, 0)]
    expect(simplifyPolylineMm(hairpin)).toEqual(hairpin)
    const n = 2 ** 27, almostStraight = [origin, pt(n - 1, n - 2), pt(n, n - 1)]
    expect(simplifyPolylineMm(almostStraight, 0)).toEqual(almostStraight)
    expect(simplifyPolylineMm([origin, pt(10, 0), origin])).toEqual([origin])
    expect(simplifyPolylineMm([])).toEqual([])
  })

  it('uses quarter and three-quarter cuts, closes polygon edges, and pins open endpoints on every pass', () => {
    expect(smoothPolygonChaikinMm([...square, origin])).toEqual([
      pt(250, 0), pt(750, 0), pt(1000, 250), pt(1000, 750), pt(750, 1000), pt(250, 1000), pt(0, 750), pt(0, 250),
    ])
    const corner = square.slice(0, 3)
    expect(smoothPolylineChaikinMm(corner)).toEqual([origin, pt(250, 0), pt(750, 0), pt(1000, 250), pt(1000, 750), corner[2]])
    const twice = smoothPolylineChaikinMm(corner, 2)
    expect(twice).toHaveLength(12)
    expect([twice[0], twice.at(-1)]).toEqual([corner[0], corner[2]])
    expect(smoothPolylineChaikinMm([pt(-0.4, 0), pt(1, 0)], 3)).toEqual([origin, pt(1, 0)])
    expect(smoothPolygonChaikinMm([...square, origin], 0)).toEqual(square)
  })

  it('falls back to the simplified ring when the cut across a corner crosses a narrow notch', () => {
    const notch = [origin, pt(4000, 0), pt(4000, 200), pt(200, 200), pt(200, 300), pt(4000, 300), pt(4000, 4000), pt(0, 4000)]
    // Cut all edges as an open stroke to inspect the actual candidate including the two crossing edges.
    const cuts = smoothPolylineChaikinMm([...notch, origin]).slice(1, -1)
    expect([cuts.at(-1), cuts[0]]).toEqual([pt(0, 1000), pt(1000, 0)])
    expect(cuts.slice(5, 7)).toEqual([pt(1150, 200), pt(200, 225)]) // straddles x + y = 1000
    expect(polygonAreaMm2(cuts)).toBeGreaterThan(10_000)
    expect(isSimplePolygonMm(notch)).toBe(true)
    expect(isSimplePolygonMm(cuts)).toBe(false)
    expect(smoothPolygonChaikinMm(notch)).toEqual(notch)
    const stroke = [origin, pt(1500, 0), ...notch.slice(1), origin]
    expect(simplifyAndSmoothPolygonMm(stroke, { toleranceMm: 0, smoothIterations: 2 })).toEqual(notch)
  })

  it('simplifies both arcs of a closed stroke before smoothing and rejects an invalid or undersized result', () => {
    const noisy = [origin, pt(500, 8), square[1], square[2], square[3], pt(-8, 500), origin]
    expect(simplifyAndSmoothPolygonMm(noisy, { smoothIterations: 0 })).toEqual(square)
    expect(simplifyAndSmoothPolygonMm(noisy)).toEqual(smoothPolygonChaikinMm(square))
    const crossed = [origin, square[2], square[1], square[3], origin]
    expect(simplifyAndSmoothPolygonMm(crossed, { toleranceMm: 0 })).toEqual([])
    expect(simplifyAndSmoothPolygonMm([origin, pt(500, 0), origin])).toEqual([])
    const threshold = [origin, pt(200, 0), pt(0, 100)]
    expect(simplifyAndSmoothPolygonMm(threshold, { toleranceMm: 0 })).toEqual(threshold)
    expect(simplifyAndSmoothPolygonMm([origin, pt(199, 0), pt(0, 100)], { toleranceMm: 0 })).toEqual([])
  })

  it('keeps a simple fallback when imposing the vertex cap would cut across a notch', () => {
    const ring = [origin, pt(4000, 0), pt(4000, 1100), pt(100, 1100), pt(100, 1200), pt(4000, 1200), pt(4000, 4000), pt(0, 4000)]
    const smoothed = smoothPolygonChaikinMm(ring)
    expect(smoothed).toHaveLength(16)
    expect(isSimplePolygonMm(smoothed)).toBe(true)
    expect(isSimplePolygonMm(smoothed.filter((_, i) => i % 2 === 0))).toBe(false)
    const capped = simplifyAndSmoothPolygonMm(ring, { toleranceMm: 0, maxPoints: 8 })
    expect(capped.length).toBeLessThanOrEqual(8)
    expect(isSimplePolygonMm(capped)).toBe(true)
  })

  it('enforces explicit and default point budgets, preserving ring order and open endpoints', () => {
    const circle = Array.from({ length: 90 }, (_, i) => {
      const angle = i * 2 * Math.PI / 90
      return roundPointMm(pt(5000 * Math.cos(angle), 5000 * Math.sin(angle)))
    })
    const caps = { toleranceMm: 0, smoothIterations: 1, maxPoints: 9 }
    const polygon = simplifyAndSmoothPolygonMm(circle, caps)
    expect(polygon).toHaveLength(9)
    expect(isSimplePolygonMm(polygon)).toBe(true)
    expect(polygon[0]).not.toEqual(polygon.at(-1))
    const line = simplifyAndSmoothPolylineMm(circle, caps)
    expect(line).toHaveLength(9)
    expect([line[0], line.at(-1)]).toEqual([circle[0], circle.at(-1)])
    expect(simplifyAndSmoothPolygonMm(circle, { toleranceMm: 0 })).toHaveLength(64)
    expect(simplifyAndSmoothPolylineMm(circle, { toleranceMm: 0 })).toHaveLength(64)
    expect(simplifyAndSmoothPolygonMm(circle, { maxPoints: 2 })).toEqual([])
    expect(simplifyAndSmoothPolylineMm(circle, { maxPoints: 1 })).toEqual([])
    expect(simplifyAndSmoothPolylineMm([...square, origin], { maxPoints: 2 })).toEqual([])
  })
})

describe('seeded scatter brush', () => {
  it('replays placements and metadata for the same seed, and honors the variant, rotation, scale and count options', () => {
    const stroke = [pt(-2000, 0), pt(10_000, 0)]
    const opts = { radiusMm: 1000, spacingMm: 180, seed: 0, variantCount: 4, maxCount: 32, scaleMin: 0.843, scaleMax: 1.017 }
    const batch = generateScatterPointsMm(stroke, opts)
    expect(batch).toHaveLength(32)
    expect(generateScatterPointsMm(stroke, opts)).toEqual(batch)
    expect(generateScatterPointsMm(stroke, { ...opts, maxCount: 3 })).toEqual(batch.slice(0, 3))
    expect(generateScatterPointsMm(stroke, { ...opts, seed: 1 }).map(p => p.positionMm)).not.toEqual(batch.map(p => p.positionMm))
    for (const p of batch) {
      expect(Number.isInteger(p.rotationDeg) && p.rotationDeg >= 0 && p.rotationDeg < 360).toBe(true)
      expect(Number.isInteger(p.variantIndex) && p.variantIndex >= 0 && p.variantIndex < 4).toBe(true)
      expect(Math.round(p.scale * 100) / 100).toBe(p.scale)
      expect(p.scale).toBeGreaterThanOrEqual(opts.scaleMin)
      expect(p.scale).toBeLessThanOrEqual(opts.scaleMax)
    }
    expect(new Set(batch.map(p => p.variantIndex)).size).toBe(4)
    expect(new Set(batch.map(p => p.scale)).size).toBeGreaterThan(1)
    expect(batch.some(p => p.rotationDeg !== 0)).toBe(true)
    const fixed = generateScatterPointsMm(stroke, { ...opts, randomRotation: false, variantCount: 1, scaleMin: 1.15, scaleMax: 1.15 })
    expect(fixed.every(p => p.rotationDeg === 0 && p.scale === 1.15 && p.variantIndex === 0)).toBe(true)
  })

  it('supports either scale bound on its own outside the default interval', () => {
    const opts = { radiusMm: 500, spacingMm: 100, seed: 6, maxCount: 4 }
    const enlarged = generateScatterPointsMm([origin], { ...opts, scaleMin: 1.231 })
    const reduced = generateScatterPointsMm([origin], { ...opts, scaleMax: 0.647 })
    expect(enlarged.map(p => p.scale)).toEqual([1.24, 1.24, 1.24, 1.24])
    expect(reduced.map(p => p.scale)).toEqual([0.64, 0.64, 0.64, 0.64])
  })

  it('checks tap radius, new spacing and existing clearance on the final integer positions', () => {
    const tap = pt(-3, 4), existing = [pt(-1, 5)]
    const opts = { radiusMm: 5.8, spacingMm: 2.35, minClearanceMm: 3.4, existingPointsMm: existing }
    for (const seed of [0, 1, 7, 15, 23]) {
      const placements = generateScatterPointsMm([tap, tap], { ...opts, seed })
      expect(placements.length).toBeGreaterThan(3)
      for (const [i, { positionMm }] of placements.entries()) {
        expect(Number.isSafeInteger(positionMm.x) && Number.isSafeInteger(positionMm.y)).toBe(true)
        expect(distance(tap, positionMm)).toBeLessThanOrEqual(opts.radiusMm)
        expect(distance(existing[0], positionMm)).toBeGreaterThanOrEqual(opts.minClearanceMm)
        for (const prior of placements.slice(0, i)) expect(distance(prior.positionMm, positionMm)).toBeGreaterThanOrEqual(opts.spacingMm)
      }
    }
  })

  it('covers both legs of a bent stroke within its swept radius and uses the default limit of 80', () => {
    const bend = pt(4000, 3000), tip = pt(4000, 7000)
    const batch = generateScatterPointsMm([origin, bend, tip], { radiusMm: 450, spacingMm: 240, seed: 41 })
    expect(batch).toHaveLength(80)
    expect(batch.some(p => p.positionMm.x < 1500)).toBe(true)
    expect(batch.some(p => p.positionMm.y > 5500)).toBe(true)
    for (const { positionMm: p } of batch) {
      const along = Math.max(0, Math.min(5000, 0.8 * p.x + 0.6 * p.y))
      const first = pt(0.8 * along, 0.6 * along)
      const second = pt(4000, Math.max(bend.y, Math.min(tip.y, p.y)))
      expect(Math.min(distance(p, first), distance(p, second))).toBeLessThanOrEqual(450)
    }
  })

  it('uses 75 percent of spacing for existing clearance and accepts points exactly on its boundary', () => {
    const opts = { radiusMm: 0, spacingMm: 4, seed: 9, existingPointsMm: [origin] }
    expect(generateScatterPointsMm([pt(2, 0)], opts)).toEqual([])
    expect(generateScatterPointsMm([origin], { ...opts, minClearanceMm: Number.MIN_VALUE })).toEqual([])
    expect(generateScatterPointsMm([pt(3, 0)], opts).map(p => p.positionMm)).toEqual([pt(3, 0)])
    expect(generateScatterPointsMm([pt(3, 0)], { ...opts, minClearanceMm: 4 })).toEqual([])
    expect(generateScatterPointsMm([origin], { ...opts, minClearanceMm: 0 }).map(p => p.positionMm)).toEqual([origin])
  })

  it('keeps the usable side of a brush straddling the safe coordinate boundary', () => {
    const edge = pt(Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER)
    const batch = generateScatterPointsMm([edge], { radiusMm: 10, spacingMm: 1, maxCount: 8, seed: 2 })
    expect(batch).toHaveLength(8)
    for (const { positionMm } of batch) {
      expect(Number.isSafeInteger(positionMm.x) && Number.isSafeInteger(positionMm.y)).toBe(true)
      expect(distance(edge, positionMm)).toBeLessThanOrEqual(10)
    }
  })

  it('handles an empty stroke, zero budget, a fully blocked brush and a zero-radius oblique stroke', () => {
    const opts = { radiusMm: 0, spacingMm: 1, seed: -17 }
    expect(generateScatterPointsMm([], opts)).toEqual([])
    expect(generateScatterPointsMm([origin], { ...opts, maxCount: 0 })).toEqual([])
    expect(generateScatterPointsMm([origin], { ...opts, radiusMm: 10, existingPointsMm: [origin], minClearanceMm: 11 })).toEqual([])
    const tip = pt(3000, 1001) // coprime deltas leave only the two endpoints on the lattice
    const placements = generateScatterPointsMm([origin, tip], opts)
    expect(placements.map(p => p.positionMm).sort((a, b) => a.x - b.x)).toEqual([origin, tip])
  })
})
