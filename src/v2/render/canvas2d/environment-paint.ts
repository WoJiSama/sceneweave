import { compileEnclosures, type WorldViewV2 } from '@sceneweave/core'
import { geologyForView, paintTileCells, type LocalEnvironment } from '@sceneweave/terrain'

type PlanEnvironment = (NonNullable<LocalEnvironment> & { sealed?: (x: number, y: number) => boolean }) | undefined

/** A dry plan has the same wind shelter as an underwater one. Clip just the
 * outdoor fog channel, leaving indoor lamps and authored paint untouched. */
export function planEnvironment(view: WorldViewV2, local: LocalEnvironment): PlanEnvironment {
  if (!view.enclosures?.some(item => item.sealMedium)) return local
  const field = compileEnclosures(view.enclosures)
  const { id, elevationMm: datum } = view.floor
  const terrain = view.floor.heightfield || view.floor.surfaceHostFloorId
  let geology: ReturnType<typeof geologyForView> | undefined
  const sealed = (x: number, y: number) => {
    const height = terrain ? (geology ??= geologyForView(view)).groundAt(id, { x, y }) : undefined
    return field.contains({ x, y, elevationMm: height ?? datum })
  }
  const base = local ?? { pixels: new Uint8Array(), tiles: new Map(), cols: 0, rows: 0, span: 0, bounds: view.boundsMm,
    fog: undefined, light: false, low: 0, relief: 0 }
  return { ...base, sealed, sheltering: true, shelter: (x, y) => sealed(x, y) ? 1 : local?.shelter(x, y) ?? 0 }
}

/** Keep tactical lines, masks, handles and tokens above the atmosphere. */
export function paintEnvironment(ctx: CanvasRenderingContext2D, local: PlanEnvironment, shelterOverlay: boolean, lamps: number) {
  if (!local || !ctx.canvas?.ownerDocument || (!local.fog && !local.light && !shelterOverlay)) return
  const { tiles, span, pixels, bounds, low, relief, sealed } = local
  if (!tiles.size) return
  const step = span / paintTileCells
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
      const internal = pixels[k] && sealed && sealed(bounds.x + col * span + (i / 4 % side - .5) * step,
        bounds.y + row * span + (Math.floor(i / 4 / side) - .5) * step)
      const fog = internal ? 0 : pixels[k] * Math.min(0.60, Math.max(0.19, 0.45 - ground * 0.13))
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
