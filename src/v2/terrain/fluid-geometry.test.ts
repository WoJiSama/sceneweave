import { describe, expect, it } from 'vitest'
import type { BoundsMm } from '@sceneweave/core'
import { overlaps, pointBounds, ringBounds, spatialIndex } from './fluid-geometry.js'

describe('repeated terrain probes', () => {
  it('contains every polygon vertex across negative origins, fractional upper edges and reversed rings', () => {
    const ring = [{ x: -400000.75, y: -125000.125 }, { x: .000000001, y: -430 },
      { x: -20, y: .000000000001 }, { x: -20, y: .000000000001 }]
    const b = ringBounds(ring)
    expect(ringBounds(ring.toReversed())).toEqual(b)
    for (const p of ring) expect(overlaps(b, pointBounds(p))).toBe(true)
  })

  const boxes = Array.from({ length: 128 }, (_, i) => ({
    x: (i * 13 % 16 - 8) * 100, y: ((i * 7 >> 4) % 8 - 4) * 100, width: 100, height: i % 3 ? 100 : 0,
  }))
  const indexOf = (entries: BoundsMm[]) => spatialIndex(entries.map((_, i) => i), i => entries[i])
  function visit(index: ReturnType<typeof indexOf>, bounds: BoundsMm, limit = Infinity) {
    const order: number[] = []
    const stopped = index.search(bounds, i => order.push(i) === limit)
    return { order, stopped }
  }

  it('keeps tree order, inclusive edges, ties and early exits for hot cells and spanning queries', () => {
    const queries = [pointBounds({ x: 0, y: 0 }), pointBounds({ x: -800, y: -400 }), pointBounds({ x: 800, y: 400 }),
      pointBounds({ x: 301, y: -99 }, 1), pointBounds({ x: 501, y: -120 }, 110),
      pointBounds({ x: -700, y: -200 }, 5000), pointBounds({ x: -800.001, y: -300 })]
    const warm = indexOf(boxes)
    const nearest = () => warm.nearest({ x: 0, y: 0 }, i => ({ i, separationMm: 0 }))
    const tie = nearest()
    for (let i = 0; i < 300; i++) visit(warm, queries[i % queries.length])
    expect(nearest()).toEqual(tie)
    for (const query of queries) {
      const cold = indexOf(boxes)
      for (const limit of [1, 2, Infinity]) expect(visit(warm, query, limit)).toEqual(visit(cold, query, limit))
      expect(visit(warm, query).order.sort((a, b) => a - b)).toEqual(boxes.flatMap((b, i) => overlaps(query, b) ? [i] : []))
    }
    const seen: number[] = []
    warm.search(queries[0], i => {
      seen.push(i)
      expect(visit(warm, queries[3])).toEqual(visit(indexOf(boxes), queries[3]))
    })
    expect(seen).toEqual(visit(indexOf(boxes), queries[0]).order)
  })

  it('does not lose fractional outer edges or duplicate large overlapping entries', () => {
    for (const items of [
      [...boxes, { x: 1234.12345, y: 3, width: 0, height: 0 }],
      boxes.map(() => ({ x: -5555, y: -900, width: 10000, height: 1520 })),
    ]) {
      const index = indexOf(items)
      const query = pointBounds({ x: 1234.12345, y: 3 })
      const expected = items.flatMap((b, i) => overlaps(query, b) ? [i] : [])
      expect(visit(index, query).order).toEqual(expected)
      for (let i = 0; i < 300; i++) visit(index, query, 1)
      expect(visit(index, query).order).toEqual(expected)
    }
  })
})
