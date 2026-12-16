import type { BoundsMm, EnvironmentStrokeV2, WorldViewV2 } from '@sceneweave/core'
import { decodeHeightfieldRle, sampleHeightfieldMm } from './heightfield.js'
import { prepareStroke } from './natural-strokes.js'

export type LocalEnvironment = ReturnType<typeof localEnvironment>
const components = { fog: 0, shelter: 1, light: 2 }
export const paintTileCells = 32
const side = paintTileCells + 2, tileBytes = side * side * 4
const maxTiles = 384

// Reserve one neighbouring sample on each edge so the CPU and the GPU can
// interpolate across a tile seam without bleeding into an unrelated tile.
function layout(b: BoundsMm, strokes: EnvironmentStrokeV2[], step: number) {
  const span = step * paintTileCells
  const cols = Math.ceil(b.width / span), rows = Math.ceil(b.height / span)
  if (Math.max(cols, rows) > 512) return
  const tiles = new Map<number, { col: number; row: number; offset: number }>()
  const jobs = []
  for (const stroke of strokes) {
    const padding = Math.max(0, step * 0.72 - stroke.radiusMm * 0.5)
    const brush = prepareStroke(stroke, 0, padding)
    const { bounds } = brush
    const near = prepareStroke(stroke, 0, padding + span * Math.SQRT1_2 + step)
    const col = (x: number) => Math.floor((x - b.x) / span)
    const row = (y: number) => Math.floor((y - b.y) / span)
    const endX = Math.min(cols - 1, col(bounds.x + bounds.width + step))
    const endY = Math.min(rows - 1, row(bounds.y + bounds.height + step))
    const touched = []
    for (let j = Math.max(0, row(bounds.y - step)); j <= endY; j++) {
      for (let i = Math.max(0, col(bounds.x - step)); i <= endX; i++) {
        const key = j * cols + i
        let tile = tiles.get(key)
        if (!tile && stroke.erase) continue
        if (!near.weight({ x: b.x + (i + 0.5) * span, y: b.y + (j + 0.5) * span })) continue
        if (!tile) {
          if (tiles.size >= maxTiles) return
          tile = { col: i, row: j, offset: tiles.size * tileBytes }
          tiles.set(key, tile)
        }
        touched.push(tile)
      }
    }
    if (touched.length) jobs.push({ brush, touched })
  }
  return { cols, rows, tiles, jobs, step, span }
}

/** Resolve each channel independently. Spend the resolution budget on painted
 * areas, even when two small patches are hundreds of metres apart. */
export function localEnvironment(view: WorldViewV2, draft?: EnvironmentStrokeV2) {
  const paint = view.floor.environmentPaint ?? []
  const strokes = (draft && view.audience === 'gm' ? [...paint, draft] : paint).filter(stroke => {
    const module = stroke.channel === 'fog' ? 'air' : stroke.channel === 'light' ? 'light' : 'wind'
    return stroke.strength > 0 && view.environment.visuals3D?.[module]?.enabled !== false
  })
  if (!strokes.length) return
  const b = view.boundsMm
  let stepMm = 64
  let grid = layout(b, strokes, stepMm)
  while (!grid) grid = layout(b, strokes, stepMm *= 2)
  const { cols, rows, tiles, jobs, step, span } = grid
  if (!tiles.size) return
  const pixels = new Uint8Array(tiles.size * tileBytes)
  const hf = view.floor.heightfield
  const heights = hf && decodeHeightfieldRle(hf)
  let low = 0, high = 0
  if (heights) for (const h of heights) { low = Math.min(low, h); high = Math.max(high, h) }
  const relief = high - low
  for (const { brush: { stroke, bounds, weight }, touched } of jobs) {
    const channel = components[stroke.channel]
    for (const { col, row, offset } of touched) {
      const left = b.x + col * span - step, top = b.y + row * span - step
      const endX = Math.min(side - 1, Math.floor((bounds.x + bounds.width - left) / step))
      const endY = Math.min(side - 1, Math.floor((bounds.y + bounds.height - top) / step))
      for (let j = Math.max(0, Math.floor((bounds.y - top) / step)); j <= endY; j++) {
        for (let i = Math.max(0, Math.floor((bounds.x - left) / step)); i <= endX; i++) {
          const x = left + (i + 0.5) * step, y = top + (j + 0.5) * step
          if (x < b.x || y < b.y || x > b.x + b.width || y > b.y + b.height) continue
          const factor = weight({ x, y })
          if (!factor) continue
          const k = offset + (j * side + i) * 4 + channel
          pixels[k] = Math.round(stroke.erase ? pixels[k] * (1 - factor) : Math.max(pixels[k], 255 * factor))
        }
      }
    }
  }
  let fog = false, sheltering = false, light = false
  for (let i = 0; i < pixels.length; i += 4) {
    fog ||= pixels[i] !== 0
    sheltering ||= pixels[i + 1] !== 0
    light ||= pixels[i + 2] !== 0
  }
  if (!fog && !sheltering && !light) return
  const fogBox = fog ? { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity, low: Infinity, high: -Infinity } : undefined
  if (fogBox || (light && relief)) for (const { col, row, offset } of tiles.values()) {
    for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
      const x = b.x + col * span + (i - 0.5) * step, y = b.y + row * span + (j - 0.5) * step
      const elevation = hf && relief ? sampleHeightfieldMm(hf, x, y, heights) : 0
      const k = offset + (j * side + i) * 4
      if (relief) pixels[k + 3] = Math.round(255 * (elevation - low) / relief)
      if (fogBox && pixels[k]) {
        fogBox.left = Math.min(fogBox.left, x - step)
        fogBox.right = Math.max(fogBox.right, x + step)
        fogBox.top = Math.min(fogBox.top, y - step)
        fogBox.bottom = Math.max(fogBox.bottom, y + step)
        fogBox.low = Math.min(fogBox.low, elevation)
        fogBox.high = Math.max(fogBox.high, elevation)
      }
    }
  }
  const shelter = (x: number, y: number) => {
    if (!sheltering || x < b.x || y < b.y || x > b.x + b.width || y > b.y + b.height) return 0
    const u = (x - b.x) / step, v = (y - b.y) / step
    const col = Math.floor(u / paintTileCells), row = Math.floor(v / paintTileCells)
    if (col >= cols || row >= rows) return 0
    const tile = tiles.get(row * cols + col)
    if (!tile) return 0
    const a = u - col * paintTileCells + 0.5, c = v - row * paintTileCells + 0.5
    const i = Math.floor(a), j = Math.floor(c)
    const k = tile.offset + (j * side + i) * 4 + 1
    const sample = (p: number) => pixels[p] * (1 - (a - i)) + pixels[p + 4] * (a - i)
    return (sample(k) * (1 - (c - j)) + sample(k + side * 4) * (c - j)) / 255
  }
  return { pixels, tiles, cols, rows, span, bounds: b, shelter, fog: fogBox, light, sheltering, low, relief }
}
