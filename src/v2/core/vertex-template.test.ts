import { describe, expect, it } from 'vitest'
import { prepareVertexDeformation } from './vertex-template.js'

describe('point-dependent mesh attributes', () => {
  it('computes repeated XYZ points once and preserves order, float bits and independent outputs', () => {
    const values = new Float32Array([7, 1, -0, 0, 1, 0, 0, 1, -0, 0, 1.0000002, 0, 0, 1, 0, 0, 1, -0])
    const source = values.subarray(3)
    const deform = prepareVertexDeformation(source)
    const run = (scale: number) => {
      const points = new Float32Array(source.length), colors = new Float32Array(source.length)
      const calls: number[] = []
      deform(points, colors, (i, x, y, z) => {
        calls.push(i)
        points.set([x, y * scale, z], i)
        colors.set([y, z, scale], i)
      })
      expect(calls).toEqual([0, 3, 6])
      expect(points).toEqual(source.map((v, i) => i % 3 === 1 ? v * scale : v))
      expect(colors).toEqual(source.map((_, i) => i % 3 === 2 ? scale : source[i + 1]))
      return points
    }
    run(2).fill(123)
    run(3)
    expect(source[0]).toBe(0)
    expect(() => prepareVertexDeformation(new Float32Array(4))).toThrow(RangeError)
  })
})
