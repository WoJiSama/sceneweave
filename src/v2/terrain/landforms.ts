import { type FloorV2, type PointMm, type TerrainLandformEditV2, type TerrainLandformV2 } from '@sceneweave/core'
import { decodeHeightfieldRle, heightfieldDraft, sampleHeightfieldMm } from './heightfield.js'
import { terrainContribution, unpackTerrainContribution } from './landform-delta.js'
import { beginTerrainStroke, terrainElevation, terrainGrid } from './sculpt.js'

export interface TerrainLandformChange {
  centerMm: PointMm
  radiusMm: number
  verticalMm: number
}

function clamp(value: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, Math.round(value)))
}

/** Prepare once per drag so each preview starts from the same terrain with the selected stamp removed. */
export function beginTerrainLandformEdit(floor: FloorV2, original: TerrainLandformV2) {
  const originalField = floor.heightfield
  if (!originalField) return
  const grid = terrainGrid(floor)
  const samples = decodeHeightfieldRle(grid)
  const patch = original.contribution
  const owned = unpackTerrainContribution(patch)
  const { originMm, cellSizeMm: cell, cols, rows } = grid
  const minX = patch.originMm.x, maxX = minX + (patch.cols - 1) * patch.cellSizeMm
  const minY = patch.originMm.y, maxY = minY + (patch.rows - 1) * patch.cellSizeMm
  const left = Math.max(0, Math.ceil((minX - originMm.x) / cell)), right = Math.min(cols - 1, Math.floor((maxX - originMm.x) / cell))
  const top = Math.max(0, Math.ceil((minY - originMm.y) / cell)), bottom = Math.min(rows - 1, Math.floor((maxY - originMm.y) / cell))
  for (let row = top; row <= bottom; row++) for (let col = left; col <= right; col++) {
    const i = row * cols + col
    const change = sampleHeightfieldMm(patch, originMm.x + col * cell, originMm.y + row * cell, owned)
    samples[i] = terrainElevation(samples[i] - change)
  }
  const baseline = heightfieldDraft(grid, samples)
  const { id, ...stamp } = original
  const { boundsMm } = floor

  return (change: TerrainLandformChange): TerrainLandformEditV2 | undefined => {
    if (![change.centerMm.x, change.centerMm.y, change.radiusMm, change.verticalMm].every(Number.isFinite)) return
    const centerMm = {
      x: clamp(change.centerMm.x, boundsMm.x, boundsMm.x + boundsMm.width),
      y: clamp(change.centerMm.y, boundsMm.y, boundsMm.y + boundsMm.height),
    }
    const radiusMm = clamp(change.radiusMm, Math.min(500, original.radiusMm), 100_000)
    const heightMm = original.kind === 'hill' ? clamp(original.heightMm + change.verticalMm, 0, 100_000) : 0
    const targetElevationMm = original.kind === 'plateau' ? terrainElevation(original.targetElevationMm + change.verticalMm) : undefined
    if (centerMm.x === original.centerMm.x && centerMm.y === original.centerMm.y && radiusMm === original.radiusMm
      && (original.kind === 'hill' ? heightMm === original.heightMm : targetElevationMm === original.targetElevationMm)) return
    const fill = beginTerrainStroke({ boundsMm, heightfield: baseline }, centerMm, {
      mode: original.kind === 'hill' ? 'raise' : 'plateau', radiusMm,
      strengthMm: heightMm, targetElevationMm, hardness: original.hardness, falloff: original.falloff,
      softPlateau: original.kind === 'plateau' ? original.softCore : undefined,
    })
    const updated = { ...stamp, centerMm, radiusMm, contribution: terrainContribution(baseline, fill.draft) }
    const landform = updated.kind === 'hill' ? { ...updated, heightMm } : { ...updated, targetElevationMm: targetElevationMm! }
    return { id, baseHeightfield: originalField, heightfield: fill.draft, landform }
  }
}
