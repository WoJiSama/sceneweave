import { describe, expect, it, vi } from 'vitest'
import { overlapBounds, pointBounds, spatialQuery } from './spatial-index2d.js'

type Item = { id: number; x: number }

const all = { x: -100, y: -100, width: 1000, height: 1000 }

describe('spatial index prefix reuse', () => {
  it('keeps paint order without omissions or duplicates while indexing large snapshots', () => {
    const bounds = ({ x, id }: Item) => id % 53 === 0 ? undefined
      : pointBounds({ x, y: -500 }, id % 37 === 0 ? 45_000 : 900)
    const query = spatialQuery(bounds)
    const items = Array.from({ length: 4_900 }, (_, id) => ({ id, x: id % 7 * 4_000 - 12_000 }))
    const next = [...items, { id: 6000, x: -5000 }]
    for (let i = 0; i < 32; i++) {
      const snapshot = i % 2 ? items : next
      const box = pointBounds({ x: i % 3 * 4000 - 6000, y: -100 }, 2000)
      const expected = snapshot.filter(item => {
        const b = bounds(item)
        return b && overlapBounds(b, box, 200)
      })
      const result = query(snapshot, box, 200)
      expect(result.length).toBe(expected.length)
      expect(result.every((item, j) => item === expected[j])).toBe(true)
    }
  })

  it('extends an appended snapshot without rebuilding the shared prefix', () => {
    const boundsFor = vi.fn((item: Item) => pointBounds({ x: item.x, y: 0 }, 1))
    const query = spatialQuery(boundsFor)
    const previous = Array.from({ length: 64 }, (_, id) => ({ id, x: id * 5 }))
    expect(query(previous, all)).toHaveLength(previous.length)
    expect(boundsFor).toHaveBeenCalledTimes(previous.length)

    const next = [...previous, { id: previous.length, x: 500 }]
    expect(query(next, all)).toHaveLength(next.length)
    expect(boundsFor).toHaveBeenCalledTimes(previous.length + 1)
    expect(query(previous, all)).toEqual(previous)
    expect(boundsFor).toHaveBeenCalledTimes(previous.length + 1)
  })

  it('does not reuse a prefix across variants or changed items', () => {
    const boundsFor = vi.fn((item: Item, variant: number) => pointBounds({ x: item.x + variant, y: 0 }, 1))
    const query = spatialQuery(boundsFor)
    const previous = Array.from({ length: 64 }, (_, id) => ({ id, x: id * 5 }))
    query(previous, all, 0, 0)
    const next = [...previous, { id: previous.length, x: 500 }]
    query(next, all, 0, 1)
    expect(boundsFor).toHaveBeenCalledTimes(previous.length + next.length)

    const changed = [{ id: -1, x: 5 }, ...previous.slice(1), { id: previous.length, x: 500 }]
    query(changed, all)
    expect(boundsFor).toHaveBeenCalledTimes(previous.length + next.length + changed.length)
  })

  it('does not borrow a prefix after an unrelated document snapshot', () => {
    const boundsFor = vi.fn((item: Item) => pointBounds({ x: item.x, y: 0 }, 1))
    const query = spatialQuery(boundsFor)
    const previous = Array.from({ length: 64 }, (_, id) => ({ id, x: id * 5 }))
    const other = previous.map(item => ({ ...item }))
    query(previous, all)
    query(other, all)
    query([...previous, { id: previous.length, x: 500 }], all)
    expect(boundsFor).toHaveBeenCalledTimes(previous.length + other.length + previous.length + 1)
  })

  it('rebuilds after an in-place append invalidates a cached prefix', () => {
    const query = spatialQuery((item: Item) => pointBounds({ x: item.x, y: 0 }, 1))
    const previous = Array.from({ length: 64 }, (_, id) => ({ id, x: id * 5 }))
    query(previous, all)
    previous.push({ id: 64, x: 400 })
    const next = [...previous, { id: 65, x: 500 }]
    expect(query(next, all)).toEqual(next)
  })
})
