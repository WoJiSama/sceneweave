import type { ArtStyle2D, BoundsMm, WorldViewV2 } from '@sceneweave/core'
import { createNaturalField, type NaturalSample } from '@sceneweave/terrain'

const tileCells = 32
const paddedCells = tileCells + 2
const tileLimit = 96
const sampleLimit = 65_536

interface GroundRaster {
  view: WorldViewV2
  showProtection: boolean
  field: ReturnType<typeof createNaturalField>
  tiles: Map<string, HTMLCanvasElement>
}

// Each canvas keeps its own filtered scene and a bounded set of reusable tiles for panning.
const rasters = new WeakMap<CanvasRenderingContext2D, GroundRaster>()

const styleWash: Record<ArtStyle2D, number> = { original: 0.08, handDrawn: 0.26, tea: 0.42, lineArt: 0.8 }
const channelShifts = [16, 8, 0] as const
const protectionColor = [146, 104, 187] as const

function paintTile(document: Document, raster: GroundRaster, left: number, top: number, step: number): HTMLCanvasElement {
  const tile = document.createElement('canvas')
  tile.width = paddedCells
  tile.height = paddedCells
  const ctx = tile.getContext('2d')!
  const image = ctx.createImageData(paddedCells, paddedCells)
  const style = raster.view.environment.artStyle2D
  const wash = styleWash[style]
  const settings = raster.view.floor.nature!.grass
  const root = Number.parseInt(settings.rootColor.slice(1), 16)
  const tip = Number.parseInt(settings.tipColor.slice(1), 16)
  let sample: NaturalSample | undefined

  for (let row = 0; row < paddedCells; row++) for (let col = 0; col < paddedCells; col++) {
    const x = left + (col - 0.5) * step
    const y = top + (row - 0.5) * step
    sample = raster.field.sample(x, y, sample)
    const { color, grass, locked } = sample
    const ground = Number.parseInt(color.slice(1), 16)
    const protection = raster.showProtection ? locked * (Math.floor((x + y) / 260) % 3 === 0 ? 0.55 : 0.3) : 0
    const vegetation = grass * settings.density * 0.26
    const offset = (row * paddedCells + col) * 4
    for (let channel = 0; channel < channelShifts.length; channel++) {
      const shift = channelShifts[channel]
      const base = (ground >> shift) & 255
      const blade = 0.35 * ((root >> shift) & 255) + 0.65 * ((tip >> shift) & 255)
      const tone = base + (blade - base) * vegetation
      const paper = style === 'lineArt' ? 247 : 228 - channel * 18
      const washed = tone + (paper - tone) * wash
      image.data[offset + channel] = washed + (protectionColor[channel] - washed) * protection
    }
    image.data[offset + 3] = 255
  }

  ctx.putImageData(image, 0, 0)
  return tile
}

export function drawNaturalGround2D(ctx: CanvasRenderingContext2D, view: WorldViewV2, visible: BoundsMm,
  mmPerPixel: number, showProtection: boolean): void {
  if (visible.width <= 0 || visible.height <= 0) return
  let raster = rasters.get(ctx)
  if (raster?.view !== view || raster.showProtection !== showProtection) {
    raster = { view, showProtection, field: createNaturalField(view), tiles: new Map() }
    rasters.set(ctx, raster)
  }
  const step = 2 ** Math.ceil(Math.log2(Math.max(8, mmPerPixel * 3.5, Math.sqrt(visible.width * visible.height / sampleLimit))))
  const span = tileCells * step
  const firstCol = Math.floor(visible.x / span), firstRow = Math.floor(visible.y / span)
  const endCol = Math.ceil((visible.x + visible.width) / span), endRow = Math.ceil((visible.y + visible.height) / span)
  const document = ctx.canvas.ownerDocument

  ctx.save()
  ctx.imageSmoothingQuality = 'low'
  for (let row = firstRow; row < endRow; row++) for (let col = firstCol; col < endCol; col++) {
    const key = `${step}/${col}/${row}`
    const left = col * span, top = row * span
    let tile = raster.tiles.get(key)
    if (!tile) {
      tile = paintTile(document, raster, left, top, step)
      if (raster.tiles.size >= tileLimit) raster.tiles.delete(raster.tiles.keys().next().value!)
      raster.tiles.set(key, tile)
    }
    // Adjacent tiles share their padded samples and overlap below the visible scale.
    ctx.drawImage(tile, 0.75, 0.75, tileCells + 0.5, tileCells + 0.5,
      left - step / 4, top - step / 4, span + step / 2, span + step / 2)
  }
  ctx.restore()
}
