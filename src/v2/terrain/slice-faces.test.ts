import clipping, { type Pair, type Polygon } from 'polygon-clipping'
import { expect, it } from 'vitest'
import { joinSliceFaces } from './slice-faces.js'

function cells(cols: number, rows: number, occupied: (x: number, y: number) => boolean) {
  const faces: Polygon[] = []
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    if (!occupied(x, y)) continue
    const a: Pair = [x, y], b: Pair = [x + 1, y], c: Pair = [x + 1, y + 1], d: Pair = [x, y + 1]
    if ((x + y) % 3) faces.push([[a, b, c]], [[a, c, d]])
    else faces.push([[a, b, c, d]])
  }
  return faces
}

it('keeps holes, inner islands and point contacts when joining cut triangles and grid runs', () => {
  const faces = cells(28, 23, (x, y) =>
    x < 2 || x > 25 || y < 3 || y > 20 || (x >= 6 && x < 10 && y >= 8 && y < 11) || x === y)
  const reference = clipping.union(faces)
  const joined = joinSliceFaces(faces)
  expect(joined.length).toBeLessThan(faces.length / 10)
  expect(clipping.union(joined)).toEqual(reference)
  expect(clipping.union(joinSliceFaces(faces.toReversed()))).toEqual(reference)
})

it('leaves overlapping fragments, partial shared edges and rounded degeneracies to polygon union', () => {
  const faces = cells(12, 12, () => true)
  faces.push(
    [[[12, 2], [17, 2.5], [12, 4]]],
    [[[11, 3], [13, 3], [13, 5], [11, 5]]],
    [[[12, 3], [12, 3], [12, 6]]],
    [[[0, 12], [1, 12], [1, 11]]],
    [[[0, 12.00001], [12, 12.00001], [5, 13]]],
    [[[17, 6], [26, 6], [26, 10], [17, 10]], [[18, 7], [18, 9], [24, 8]]],
  )
  const copy = structuredClone(faces)
  const joined = joinSliceFaces(faces)
  expect(faces).toEqual(copy)
  expect(clipping.union(joined)).toEqual(clipping.union(copy))
})

it('joins more than one batch of faces without a seam across the solid', () => {
  const faces = cells(100, 64, () => true)
  expect(faces.length).toBeGreaterThan(8192)
  expect(clipping.union(joinSliceFaces(faces))).toEqual([[[[0, 0], [100, 0], [100, 64], [0, 64], [0, 0]]]])
})
