import { describe, expect, it } from 'vitest'
import { ringArea, type PlanRing } from './architecture.js'
import { finishBuild } from './build-steps.js'
import { gridCutter, rectangularGround, sampledGroundContact } from './terrain-grid.js'

describe('clipped sculpt grid', () => {
  it('conserves the area and winding of oblique and axis-aligned triangles across repeated cuts', () => {
    const xs = [-1, 0, 0.2, 1.5, 4], zs = [-2, -1.2, 0, 0.8, 3]
    const cut = gridCutter(xs, zs)
    const triangles: PlanRing[] = [
      [[-1, -2], [4, 3], [-1, 3]], [[4, 3], [4, -2], [-1, -2]], [[0.2, 0.8], [0, 0], [4, -2]],
      [[-2.1, 0.025], [4.7, -1.998], [0.01, 2.98]], [[0.2, -1.2], [1.5, -1.2], [1.5, 0.8]],
    ]
    for (const triangle of triangles) {
      const expected = ringArea(triangle)
      let area = 0
      for (const row of cut.rows(triangle)) for (const cell of cut.cells(row)) {
        const value = ringArea(cell)
        expect(value * expected).toBeGreaterThanOrEqual(0)
        area += value
        for (const [axis, lines] of [xs, zs].entries()) {
          const coordinates = cell.map(p => p[axis])
          expect(lines.some(line => line > Math.min(...coordinates) && line < Math.max(...coordinates))).toBe(false)
        }
      }
      expect(area).toBeCloseTo(expected, 10)
    }
  })

  it('keeps the final short cell, world-space UVs and upward normals on a sloped rectangle', () => {
    const x = [-5, -3, -1, -0.8], z = [-3, 0, 3, 3.4]
    const height = (x: number, z: number) => x * 2 - z + 0.1
    const geometry = finishBuild(rectangularGround(x, z, height, [2, 4]))
    try {
      const p = geometry.getAttribute('position'), uv = geometry.getAttribute('uv'), n = geometry.getAttribute('normal')
      expect(p.count).toBe(16)
      expect(geometry.index!.count).toBe(54)
      for (let i = 0; i < p.count; i++) {
        expect(p.getX(i)).toBeCloseTo(x[i % 4])
        expect(p.getZ(i)).toBeCloseTo(z[Math.floor(i / 4)])
        expect(uv.getX(i)).toBeCloseTo(p.getX(i) / 2)
        expect(uv.getY(i)).toBeCloseTo(p.getZ(i) / 4)
        expect(n.getY(i)).toBeCloseTo(1 / Math.sqrt(6))
      }
      const sample = sampledGroundContact(x, z, [geometry])
      expect(sample(-0.88, 3.3)).toBeCloseTo(height(-0.88, 3.3))
      expect(sample(-5.1, 0)).toBeUndefined()
    } finally { geometry.dispose() }
  })
})
