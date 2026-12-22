import { describe, expect, it } from 'vitest'
import { createEmptyHeightfield, encodeHeightfieldRle, inspectTerrain, terrainBandRaster, terrainColor, terrainRange } from './index.js'

describe('terrain analysis maps', () => {
  const field = {
    originMm: { x: -3500, y: 1320 }, cellSizeMm: 800, cols: 4, rows: 3,
    rleMm: encodeHeightfieldRle([-1500, -240, 350, 180, -700, 100, 0, 150, 400, 210, -70, 225]),
  }

  it('keeps cached ranges independent of consumers and mutable sculpt drafts', () => {
    const copy = { ...field, rleMm: field.rleMm.slice() }
    expect(terrainRange(copy).min).toBe(-1500)
    copy.rleMm[1] = -2400
    Object.freeze(copy.rleMm)
    const range = terrainRange(copy)
    expect(range.min).toBe(-2400)
    range.max = 4000
    expect(terrainRange({ ...copy })).toEqual({ min: -2400, max: 400 })
  })

  it.each(['elevation', 'slope'] as const)('matches the %s readout inside cells, including a saddle and an offset origin', mode => {
    const { data, width, height } = terrainBandRaster(field, mode)
    const { max, min } = terrainRange(field)
    const colors = new Set<string>()
    for (let y = 1; y < height; y += 3) {
      for (let x = 1; x < width; x += 3) {
        const point = {
          x: field.originMm.x + (x + 0.5) * field.cellSizeMm * (field.cols - 1) / width,
          y: field.originMm.y + (y + 0.5) * field.cellSizeMm * (field.rows - 1) / height,
        }
        const { heightMm, slope } = inspectTerrain(field, point)
        const expected = terrainColor(mode, min, max, heightMm, slope)
        const i = 4 * (y * width + x)
        const actual = '#' + Array.from(data.subarray(i, i + 3), channel => channel.toString(16).padStart(2, '0')).join('')
        expect(actual).toBe(expected)
        expect(data[i + 3]).toBe(255)
        colors.add(actual)
      }
    }
    expect(colors.size).toBe(5)
  })

  it('keeps large map overlays bounded and assigns a single band on flat ground', () => {
    const hf = createEmptyHeightfield({ x: 0, y: 0, width: 2560000, height: 2560000 }, 10000)
    const { data, width, height } = terrainBandRaster(hf, 'elevation')
    expect(width).toBeLessThanOrEqual(768)
    expect(width).toBe(height)
    expect(data.length).toBe(width * height * 4)
    expect(new Set(new Uint32Array(data.buffer)).size).toBe(1)
  })
})
