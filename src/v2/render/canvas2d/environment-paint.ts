import { paintTileCells, type LocalEnvironment } from '@sceneweave/terrain'

/** Keep tactical lines, masks, handles and tokens above the atmosphere. */
export function paintEnvironment(ctx: CanvasRenderingContext2D, local: LocalEnvironment, shelterOverlay: boolean, lamps: number) {
  if (!local || !ctx.canvas?.ownerDocument || (!local.fog && !local.light && !shelterOverlay)) return
  const { tiles, span, pixels, bounds, low, relief } = local
  const side = paintTileCells + 2
  const tile = ctx.canvas.ownerDocument.createElement('canvas')
  tile.width = tile.height = side
  const brush = tile.getContext('2d')!
  const image = brush.createImageData(side, side), data = image.data
  for (const { col, row, offset } of tiles.values()) {
    data.fill(0)
    for (let i = 0; i < data.length; i += 4) {
      const k = offset + i
      const ground = (low + pixels[k + 3] / 255 * relief) / 1000
      const fog = pixels[k] * Math.min(0.60, Math.max(0.19, 0.45 - ground * 0.13))
      const wind = shelterOverlay ? pixels[k + 1] * 0.37 : 0
      const light = pixels[k + 2] * Math.min(0.74, lamps * 0.0055)
      const sum = fog + wind + light
      if (!sum) continue
      data[i] = (196 * fog + 43 * wind + 255 * light) / sum
      data[i + 1] = (218 * fog + 203 * wind + 172 * light) / sum
      data[i + 2] = (233 * fog + 179 * wind + 66 * light) / sum
      data[i + 3] = Math.min(190, sum)
    }
    brush.putImageData(image, 0, 0)
    ctx.drawImage(tile, 1, 1, paintTileCells, paintTileCells, bounds.x + col * span, bounds.y + row * span, span, span)
  }
}
