import type { TerrainHeightfieldV2 } from '@sceneweave/core'
import { decodeHeightfieldRle } from './heightfield.js'

/** Only store the rectangle changed by this stamp, with a bilinear support edge. */
export function terrainContribution(base: TerrainHeightfieldV2, draft: TerrainHeightfieldV2): TerrainHeightfieldV2 {
  const source = decodeHeightfieldRle(base), target = decodeHeightfieldRle(draft)
  let left = base.cols - 1, right = 0, top = base.rows - 1, bottom = 0
  for (let i = 0; i < target.length; i++) {
    if (source[i] === target[i]) continue
    const col = i % base.cols, row = Math.floor(i / base.cols)
    left = Math.min(left, col)
    right = Math.max(right, col)
    top = Math.min(top, row)
    bottom = Math.max(bottom, row)
  }
  if (right < left || bottom < top || base === draft) {
    return { originMm: base.originMm, cellSizeMm: base.cellSizeMm, cols: 2, rows: 2, rleMm: [4, 0] }
  }
  left = Math.max(0, left - 1)
  top = Math.max(0, top - 1)
  right = Math.min(base.cols - 1, right + 1)
  bottom = Math.min(base.rows - 1, bottom + 1)
  const cell = base.cellSizeMm, rleMm: number[] = []
  for (let row = top; row <= bottom; row++) for (let col = left; col <= right; col++) {
    const index = row * base.cols + col
    const value = target[index] - source[index]
    if (rleMm.length && rleMm.at(-1) === value) rleMm[rleMm.length - 2]++
    else rleMm.push(1, value)
  }
  return { originMm: { x: base.originMm.x + left * cell, y: base.originMm.y + top * cell }, cellSizeMm: cell,
    cols: right - left + 1, rows: bottom - top + 1, rleMm }
}

export function unpackTerrainContribution(contribution: TerrainHeightfieldV2) {
  const data = new Int32Array(contribution.cols * contribution.rows)
  let offset = 0
  for (let i = 0; i < contribution.rleMm.length; i += 2) {
    const end = offset + contribution.rleMm[i]
    data.fill(contribution.rleMm[i + 1], offset, end)
    offset = end
  }
  return data
}
