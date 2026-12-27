import type { BoundsMm, WorldViewV2 } from '@sceneweave/core'
import { createNaturalField, type NaturalSample } from '@sceneweave/terrain'

export const tileCells = 24
export const paddedCells = tileCells + 2
export const tileLimit = 180
const sampleLimit = 65_536

export function naturalStep(visible: BoundsMm, mmPerPixel: number) {
  return 2 ** Math.ceil(Math.log2(Math.max(8, mmPerPixel * 3.5, Math.sqrt(visible.width * visible.height / sampleLimit))))
}

export function tileRange(visible: BoundsMm, step: number) {
  const span = tileCells * step
  return {
    firstCol: Math.floor(visible.x / span), firstRow: Math.floor(visible.y / span),
    endCol: Math.ceil((visible.x + visible.width) / span), endRow: Math.ceil((visible.y + visible.height) / span),
  }
}

export interface TileSamples {
  colors: Uint32Array<ArrayBuffer>
  coverage: Float64Array<ArrayBuffer>
  protection: Float64Array<ArrayBuffer>
  blocked: Uint8Array<ArrayBuffer>
}

// Keep sampled contacts separate from the pigment and blades. Changing the
// style, protection overlay or grass appearance need not sample the world again.
export function sampleTile(raster: { field: ReturnType<typeof createNaturalField>; tiles: ReadonlyMap<string, { samples: TileSamples }> },
  left: number, top: number, step: number, bottomRows?: TileSamples): TileSamples {
  const cells = paddedCells ** 2
  const colors = new Uint32Array(cells), coverage = new Float64Array(cells), protection = new Float64Array(cells)
  const blocked = new Uint8Array(cells)
  // Neighbouring tiles overlap by one cell on each side. Their contact
  // samples have the same coordinates and are invalidated with the padding.
  const x = left / (tileCells * step), y = top / (tileCells * step)
  const above = raster.tiles.get(`${step}/${x}/${y - 1}`)?.samples
  const before = raster.tiles.get(`${step}/${x - 1}/${y}`)?.samples
  if (above) {
    const start = tileCells * paddedCells
    colors.set(above.colors.subarray(start))
    coverage.set(above.coverage.subarray(start))
    protection.set(above.protection.subarray(start))
    blocked.set(above.blocked.subarray(start))
  }
  if (bottomRows) {
    const start = tileCells * paddedCells
    colors.set(bottomRows.colors, start)
    coverage.set(bottomRows.coverage, start)
    protection.set(bottomRows.protection, start)
    blocked.set(bottomRows.blocked, start)
  }
  let sample: NaturalSample<number> | undefined
  const stop = bottomRows ? tileCells : paddedCells
  for (let row = above ? 2 : 0; row < stop; row++) {
    const offset = row * paddedCells
    if (before) for (let i = offset; i < offset + 2; i++) {
      colors[i] = before.colors[i + tileCells]
      coverage[i] = before.coverage[i + tileCells]
      protection[i] = before.protection[i + tileCells]
      blocked[i] = before.blocked[i + tileCells]
    }
    for (let col = before ? 2 : 0; col < paddedCells; col++) {
      const i = offset + col
      sample = raster.field.samplePacked(left + (col - 0.5) * step, top + (row - 0.5) * step, sample)
      colors[i] = sample.color
      coverage[i] = sample.grass
      protection[i] = sample.locked
      blocked[i] = Number(!!(sample.indoor || sample.water || sample.road))
    }
  }
  return { colors, coverage, protection, blocked }
}

export interface SampleRequest { view: WorldViewV2; step: number }
export type SampleBatch = Map<string, { samples: TileSamples }>

/** Prepare the coarse opening and then the far end of the full raster.
 * The foreground fills from the near end and never waits on a worker. */
export function* openingSamples({ view, step }: SampleRequest) {
  const field = createNaturalField(view)
  for (const size of [step * 4, step]) {
    const { firstCol, firstRow, endCol, endRow } = tileRange(view.boundsMm, size)
    const rows = Math.max(1, Math.floor(16 / (endCol - firstCol)))
    const edge = paddedCells * 2
    let below: TileSamples[] = []
    for (let end = endRow; end > firstRow; end -= rows) {
      const tiles: SampleBatch = new Map()
      const next: TileSamples[] = []
      const span = size * tileCells
      const start = Math.max(firstRow, end - rows)
      for (let y = start; y < end; y++) for (let x = firstCol; x < endCol; x++) {
        const samples = sampleTile({ field, tiles }, x * span, y * span, size, y === end - 1 ? below[x - firstCol] : undefined)
        tiles.set(`${size}/${x}/${y}`, { samples })
        // Transferring a batch detaches its buffers. Retain only the two
        // shared rows for the next batch advancing up the screen.
        if (y === start && y > firstRow) next.push({
          colors: samples.colors.slice(0, edge), coverage: samples.coverage.slice(0, edge),
          protection: samples.protection.slice(0, edge), blocked: samples.blocked.slice(0, edge),
        })
      }
      below = next
      yield tiles
    }
  }
}

