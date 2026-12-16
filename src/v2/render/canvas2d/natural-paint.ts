import { sameJsonValue, type ArtStyle2D, type BoundsMm, type WorldViewV2 } from '@sceneweave/core'
import { createNaturalField, mapLight, naturalChanges, rainField, naturalNoise, sameGroundFloor, type NaturalSample } from '@sceneweave/terrain'
import { addGrassTuft, type GrassTuft } from './grass-paint.js'

const tileCells = 24
const paddedCells = tileCells + 2
const tileLimit = 180
const sampleLimit = 65_536

interface GroundRaster {
  view: WorldViewV2
  showProtection: boolean
  field: ReturnType<typeof createNaturalField>
  tiles: Map<string, { bounds: BoundsMm; tile: HTMLCanvasElement; tufts: GrassTuft[] }>
}

// Each canvas keeps its own filtered scene and a bounded set of reusable tiles for panning.
const rasters = new WeakMap<CanvasRenderingContext2D, GroundRaster>()

const styleWash: Record<ArtStyle2D, number> = { original: 0.08, handDrawn: 0.26, tea: 0.42, lineArt: 0.8 }
const channelShifts = [16, 8, 0] as const
const protectionColor = [146, 104, 187] as const

function paintTile(document: Document, raster: GroundRaster, left: number, top: number, step: number) {
  const tile = document.createElement('canvas')
  tile.width = paddedCells
  tile.height = paddedCells
  const ctx = tile.getContext('2d')!
  const image = ctx.createImageData(paddedCells, paddedCells)
  const style = raster.view.environment.artStyle2D
  const wash = styleWash[style]
  const { grass: settings, seed } = raster.view.floor.nature!
  const tufts: GrassTuft[] = []
  const detailed = style !== 'lineArt' && !raster.showProtection && settings.density && step <= 512
  const root = Number.parseInt(settings.rootColor.slice(1), 16)
  const tip = Number.parseInt(settings.tipColor.slice(1), 16)
  let sample: NaturalSample | undefined

  for (let row = 0; row < paddedCells; row++) for (let col = 0; col < paddedCells; col++) {
    const x = left + (col - 0.5) * step
    const y = top + (row - 0.5) * step
    sample = raster.field.sample(x, y, sample)
    const { color, grass, locked } = sample
    if (detailed && col && row && col <= tileCells && row <= tileCells && !sample.indoor && !sample.water && !sample.road) {
      addGrassTuft(tufts, x, y, step, seed, grass, settings)
    }
    // Keep fine pigment anchored to the floor, with less contrast at a distance.
    const grain = step <= 256 && style !== 'lineArt' ? (naturalNoise(x / 360, y / 360, seed + 451) - 0.5) * 0.105
      + (naturalNoise(x / 119, y / 119, seed + 651) - 0.5) * (step <= 128 ? 0.094 : 0.034) : 0
    const ground = Number.parseInt(color.slice(1), 16)
    const protection = raster.showProtection ? locked * (Math.floor((x + y) / 260) % 3 === 0 ? 0.55 : 0.3) : 0
    const vegetation = grass * settings.density * 0.26
    const offset = (row * paddedCells + col) * 4
    for (let channel = 0; channel < channelShifts.length; channel++) {
      const shift = channelShifts[channel]
      const base = (ground >> shift) & 255
      const blade = 0.35 * ((root >> shift) & 255) + 0.65 * ((tip >> shift) & 255)
      const tone = (base + (blade - base) * vegetation) * (1 + grain)
      const paper = style === 'lineArt' ? 247 : 228 - channel * 18
      const washed = tone + (paper - tone) * wash
      image.data[offset + channel] = washed + (protectionColor[channel] - washed) * protection
    }
    image.data[offset + 3] = 255
  }

  ctx.putImageData(image, 0, 0)
  return { tile, tufts, bounds: { x: left - step, y: top - step, width: paddedCells * step, height: paddedCells * step } }
}

const films = new WeakMap<CanvasRenderingContext2D, { view: WorldViewV2; field: ReturnType<typeof rainField>; sheet: HTMLCanvasElement; key: string }>()

export function paintRainFilm(ctx: CanvasRenderingContext2D, view: WorldViewV2, progress: number, sun: ReturnType<typeof mapLight>) {
  const drying = view.environment.weather === 'rain' ? 0 : progress
  if (drying >= 100 || !ctx.canvas?.ownerDocument) return
  let cache = films.get(ctx)
  if (!cache || (cache.view !== view && (cache.view.audience !== view.audience || cache.view.sourceId !== view.sourceId ||
    !sameGroundFloor(cache.view.floor, view.floor) || !sameJsonValue(cache.view.rooms, view.rooms) ||
    !sameJsonValue(cache.view.buildings, view.buildings) || !sameJsonValue(cache.view.paths, view.paths) ||
    !sameJsonValue(cache.view.terrainAreas, view.terrainAreas)))) {
    const field = rainField(view)
    const sheet = ctx.canvas.ownerDocument.createElement('canvas')
    sheet.width = field.width
    sheet.height = field.height
    cache = { view, field, sheet, key: '' }
    films.set(ctx, cache)
  } else cache.view = view
  const { field, sheet } = cache
  const key = [drying, sun.x, sun.y, sun.z].join('/')
  if (cache.key !== key) {
    const wet = field.update(drying, sun)
    const c = sheet.getContext('2d')!
    const image = c.createImageData(field.width, field.height)
    for (let i = 0; i < wet.length; i += 4) {
      if (!wet[i]) continue
      const cell = i / 4
      const gleam = wet[i + 1] > 84 && naturalNoise(cell % field.width * 0.38, Math.floor(cell / field.width) * 1.7, 743) > 0.91
      image.data[i] = gleam ? 191 : 5
      image.data[i + 1] = gleam ? 218 : 25
      image.data[i + 2] = gleam ? 234 : 44
      image.data[i + 3] = gleam ? wet[i + 1] * 0.12 : wet[i] * 0.36
    }
    c.putImageData(image, 0, 0)
    cache.key = key
  }
  const { x, y, width, height } = view.boundsMm
  ctx.drawImage(sheet, x, y, width, height)
}

export function drawNaturalGround2D(ctx: CanvasRenderingContext2D, view: WorldViewV2, visible: BoundsMm,
  mmPerPixel: number, showProtection: boolean, coarse = false): GrassTuft[] {
  const tufts: GrassTuft[] = []
  if (visible.width <= 0 || visible.height <= 0) return tufts
  let raster = rasters.get(ctx)
  if (raster?.view !== view || raster.showProtection !== showProtection) {
    const changes = raster && raster.showProtection === showProtection &&
      raster.view.environment.artStyle2D === view.environment.artStyle2D && raster.view.environment.weather === view.environment.weather
      ? naturalChanges(raster.view, view) : undefined
    const tiles = changes && raster ? raster.tiles : new Map()
    if (changes) for (const [key, { bounds: b }] of tiles) {
      if (changes.some(r => r.x <= b.x + b.width && r.y <= b.y + b.height && r.x + r.width >= b.x && r.y + r.height >= b.y)) tiles.delete(key)
    }
    const field = changes?.length === 0 && raster ? raster.field : createNaturalField(view)
    raster = { view, showProtection, field, tiles }
    rasters.set(ctx, raster)
  }
  const step = 2 ** Math.ceil(Math.log2(Math.max(8, mmPerPixel * 3.5, Math.sqrt(visible.width * visible.height / sampleLimit))))
    * (coarse ? 2 : 1)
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
    ctx.drawImage(tile.tile, 0.75, 0.75, tileCells + 0.5, tileCells + 0.5,
      left - step / 4, top - step / 4, span + step / 2, span + step / 2)
    for (const tuft of tile.tufts) if (tuft.x >= visible.x - 700 && tuft.y >= visible.y - 700 &&
      tuft.x <= visible.x + visible.width + 700 && tuft.y <= visible.y + visible.height + 700) tufts.push(tuft)
  }
  ctx.restore()
  return tufts
}
