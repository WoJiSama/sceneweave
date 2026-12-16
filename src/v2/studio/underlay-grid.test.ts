import { describe, expect, it } from 'vitest'
import { detectSquareGrid } from './underlay-grid.js'

function raster(width: number, height: number, pixel: (x: number, y: number) => number) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      data[i] = data[i + 1] = data[i + 2] = pixel(x, y)
      data[i + 3] = 255
    }
  }
  return { width, height, data }
}

describe('underlay square-grid suggestions', () => {
  it.each([[40, 235], [235, 40]])('finds an offset square grid with line luminance %i', (ink, background) => {
    const grid = raster(280, 210, (x, y) => (x - 7) % 23 === 0 || (y - 13) % 23 === 0 ? ink : background)
    const suggestion = detectSquareGrid(grid)!
    expect(suggestion.pixelsPerCell).toBeCloseTo(23)
    expect(suggestion.columns).toBeCloseTo(280 / 23)
    expect(suggestion.originPx.x).toBeCloseTo(7.5)
    expect(suggestion.originPx.y).toBeCloseTo(13.5)
    expect(suggestion.edgeAlignment).toEqual({ columns: null, rows: null })
  })

  it('detects an almost edge-aligned grid even when the fitted phase wraps to the previous cell', () => {
    const grid = raster(360, 239, (x, y) => x % 30 === 0 || (y + 1) % 30 === 0 ? 40 : 235)
    expect(detectSquareGrid(grid)).toMatchObject({
      originPx: { x: 0.5, y: 29.5 },
      edgeAlignment: { columns: 12, rows: 8 },
    })
  })

  it('offers alignment only for axes with a grid line close to both edges', () => {
    const yOffset = raster(360, 240, (x, y) => x % 30 === 0 || (y - 9) % 30 === 0 ? 40 : 235)
    expect(detectSquareGrid(yOffset)?.edgeAlignment).toEqual({ columns: 12, rows: null })
    const xCropped = raster(342, 240, (x, y) => x % 30 === 0 || y % 30 === 0 ? 40 : 235)
    expect(detectSquareGrid(xCropped)?.edgeAlignment).toEqual({ columns: null, rows: 8 })
  })

  it('finds the square grid with a covered row and a covered column', () => {
    const grid = raster(360, 300, (x, y) => {
      if (x >= 190 && x <= 200 || y >= 158 && y <= 170) return 120
      return (x - 3) % 32 === 0 || (y - 4) % 32 === 0 ? 55 : 238
    })
    expect(detectSquareGrid(grid)).toMatchObject({ pixelsPerCell: 32, originPx: { x: 3.5, y: 4.5 } })
  })

  it('declines a flat image, rectangular rulings, staggered boards and isolated room boundaries', () => {
    expect(detectSquareGrid(raster(320, 240, () => 197))).toBeNull()
    expect(detectSquareGrid(raster(320, 240, (x, y) => x % 27 === 0 || y % 22 === 0 ? 65 : 234))).toBeNull()
    const boards = raster(350, 280, (x, y) => {
      const offset = Math.floor(y / 20) % 2 === 0 ? 0 : 42
      return y % 20 === 0 || (x + offset) % 84 === 0 ? 135 : 224
    })
    expect(detectSquareGrid(boards)).toBeNull()
    const rooms = raster(340, 270, (x, y) => {
      const wall = (x >= 65 && x < 77) || (x >= 149 && x < 162 && y < 170) || (y >= 161 && y < 173)
      return wall ? 56 : 237
    })
    expect(detectSquareGrid(rooms)).toBeNull()
  })
})
