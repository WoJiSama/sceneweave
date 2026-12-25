import type { ArtStyle2D, BoundsMm, WorldViewV2 } from '@sceneweave/core'
import { createNaturalField, mapLight, naturalChanges, rainField, rainFieldSteps, naturalNoise, sameRainField, type NaturalSample } from '@sceneweave/terrain'
import { addGrassTuft, type GrassTuft } from './grass-paint.js'

const tileCells = 24
const paddedCells = tileCells + 2
const tileLimit = 180
const sampleLimit = 65_536

interface GroundRaster {
  view: WorldViewV2
  showProtection: boolean
  field: ReturnType<typeof createNaturalField>
  paintKey: string
  tiles: Map<string, ReturnType<typeof paintTile>>
}

// Each canvas keeps its own filtered scene and a bounded set of reusable tiles for panning.
const rasters = new WeakMap<CanvasRenderingContext2D, GroundRaster>()

const styleWash: Record<ArtStyle2D, number> = { original: 0.08, handDrawn: 0.26, tea: 0.42, lineArt: 0.8 }
const storybookMeadow = [144, 202, 92] as const
const channelShifts = [16, 8, 0] as const
const protectionColor = [146, 104, 187] as const

// Keep sampled contacts separate from the pigment and blades. Changing the
// style, protection overlay or grass appearance need not sample the world again.
function sampleTile(raster: GroundRaster, left: number, top: number, step: number) {
  const cells = paddedCells ** 2
  const colors = new Uint32Array(cells), coverage = new Float64Array(cells), protection = new Float64Array(cells)
  const blocked = new Uint8Array(cells)
  let sample: NaturalSample | undefined
  for (let row = 0; row < paddedCells; row++) for (let col = 0; col < paddedCells; col++) {
    const i = row * paddedCells + col
    sample = raster.field.sample(left + (col - 0.5) * step, top + (row - 0.5) * step, sample)
    colors[i] = Number.parseInt(sample.color.slice(1), 16)
    coverage[i] = sample.grass
    protection[i] = sample.locked
    blocked[i] = Number(!!(sample.indoor || sample.water || sample.road))
  }
  return { colors, coverage, protection, blocked }
}

function paintTile(document: Document, raster: GroundRaster, left: number, top: number, step: number,
  prior?: { tile: HTMLCanvasElement; samples: ReturnType<typeof sampleTile> }) {
  const samples = prior?.samples ?? sampleTile(raster, left, top, step)
  const tile = prior?.tile ?? document.createElement('canvas')
  if (!prior) tile.width = tile.height = paddedCells
  const ctx = tile.getContext('2d', { willReadFrequently: true })!
  const image = ctx.createImageData(paddedCells, paddedCells)
  const style = raster.view.environment.artStyle2D
  const storybookLift = raster.view.packId === 'fairytale-riverside' && style === 'original' ? 0.42 : 0
  const wash = styleWash[style]
  const { grass: settings, seed } = raster.view.floor.nature!
  const tufts: GrassTuft[] = []
  const detailed = style !== 'lineArt' && !raster.showProtection && settings.density && step <= 512
  const root = Number.parseInt(settings.rootColor.slice(1), 16)
  const tip = Number.parseInt(settings.tipColor.slice(1), 16)

  for (let row = 0; row < paddedCells; row++) for (let col = 0; col < paddedCells; col++) {
    const x = left + (col - 0.5) * step
    const y = top + (row - 0.5) * step
    const index = row * paddedCells + col
    const grass = samples.coverage[index], locked = samples.protection[index]
    if (detailed && col && row && col <= tileCells && row <= tileCells && !samples.blocked[index]) {
      addGrassTuft(tufts, x, y, step, seed, grass, settings)
    }
    // Keep fine pigment anchored to the floor, with less contrast at a distance.
    const grain = step <= 256 && style !== 'lineArt' ? (naturalNoise(x / 360, y / 360, seed + 451) - 0.5) * 0.105
      + (naturalNoise(x / 119, y / 119, seed + 651) - 0.5) * (step <= 128 ? 0.094 : 0.034) : 0
    const ground = samples.colors[index]
    const protection = raster.showProtection ? locked * (Math.floor((x + y) / 260) % 3 === 0 ? 0.55 : 0.3) : 0
    const vegetation = grass * settings.density * 0.26
    const offset = (row * paddedCells + col) * 4
    for (let channel = 0; channel < channelShifts.length; channel++) {
      const shift = channelShifts[channel]
      const base = (ground >> shift) & 255
      const blade = 0.35 * ((root >> shift) & 255) + 0.65 * ((tip >> shift) & 255)
      const rawTone = (base + (blade - base) * vegetation) * (1 + grain)
      const lift = storybookLift * grass * (1 - Number(samples.blocked[index]))
      const tone = rawTone + (storybookMeadow[channel] * (1 + grain * 0.7) - rawTone) * lift
      const paper = style === 'lineArt' ? 247 : 228 - channel * 18
      const washed = tone + (paper - tone) * wash
      image.data[offset + channel] = washed + (protectionColor[channel] - washed) * protection
    }
    image.data[offset + 3] = 255
  }

  ctx.putImageData(image, 0, 0)
  return { tile, tufts, samples, paintKey: raster.paintKey, bounds: { x: left - step, y: top - step, width: paddedCells * step, height: paddedCells * step } }
}

interface RainSheet {
  view: WorldViewV2
  field: ReturnType<typeof rainField>
  sheet: HTMLCanvasElement
  key: string
  pending?: Generator<void>
}
const films = new WeakMap<CanvasRenderingContext2D, RainSheet>()

function* finishFilm(cache: RainSheet) {
  cache.field = yield* rainFieldSteps(cache.view)
  cache.sheet.width = cache.field.width
  cache.sheet.height = cache.field.height
  cache.key = ''
  cache.pending = undefined
}

export function paintRainFilm(ctx: CanvasRenderingContext2D, view: WorldViewV2, progress: number, sun: ReturnType<typeof mapLight>,
  defer?: (tiles: Generator<void>) => void, owner = ctx) {
  const drying = view.environment.weather === 'rain' ? 0 : progress
  if (drying >= 100 || !ctx.canvas?.ownerDocument) return
  let cache = films.get(owner)
  if (!cache || !sameRainField(cache.view, view, drying === 0)) {
    const refine = defer && view.boundsMm.width * view.boundsMm.height > 4096 * 150 * 150
    const field = rainField(view, refine ? 2048 : undefined)
    const sheet = ctx.canvas.ownerDocument.createElement('canvas')
    sheet.width = field.width
    sheet.height = field.height
    cache = { view, field, sheet, key: '' }
    if (refine) cache.pending = finishFilm(cache)
    films.set(owner, cache)
  }
  if (cache.pending) {
    if (defer) defer(cache.pending)
    else while (!cache.pending.next().done) { /* synchronous export */ }
  }
  const { field, sheet } = cache
  const key = drying === 0 ? 'wet' : [drying, sun.x, sun.y, sun.z].join('/')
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
  // Avoid compiling a bicubic upscaler just for the one-frame coarse film.
  // The finished sheet and synchronous exports use the caller's quality.
  if (cache.pending) {
    ctx.save()
    ctx.imageSmoothingQuality = 'low'
    ctx.drawImage(sheet, x, y, width, height)
    ctx.restore()
    return
  }
  ctx.drawImage(sheet, x, y, width, height)
}

export function* drawNaturalGround2D(ctx: CanvasRenderingContext2D, view: WorldViewV2, visible: BoundsMm,
  mmPerPixel: number, showProtection: boolean, coarse = false, defer?: (tiles: Generator<void>) => void, owner = ctx): Generator<void, GrassTuft[]> {
  const tufts: GrassTuft[] = []
  if (visible.width <= 0 || visible.height <= 0) return tufts
  let raster = rasters.get(owner)
  if (raster?.view !== view || raster.showProtection !== showProtection) {
    const { grass } = view.floor.nature!
    const prior = raster?.view.floor.nature
    // Clumping participates in the natural field. Other blade settings only
    // change how the cached samples are drawn.
    const next = prior && prior.grass.clumping === grass.clumping && prior.grass !== grass
      ? { ...view, floor: { ...view.floor, nature: { ...view.floor.nature!, grass: prior.grass } } } : view
    const changes = raster && raster.view.environment.stageMode === view.environment.stageMode
      ? naturalChanges(raster.view, next) : undefined
    const tiles = changes && raster ? raster.tiles : new Map()
    if (changes) for (const [key, { bounds: b }] of tiles) {
      if (changes.some(r => r.x <= b.x + b.width && r.y <= b.y + b.height && r.x + r.width >= b.x && r.y + r.height >= b.y)) tiles.delete(key)
    }
    const field = changes?.length === 0 && raster ? raster.field : createNaturalField(view)
    const paintKey = [view.packId, view.environment.artStyle2D, showProtection, grass.rootColor, grass.tipColor, grass.density, grass.heightMm].join('/')
    raster = { view, showProtection, field, tiles, paintKey }
    rasters.set(owner, raster)
    yield
  }
  let step = 2 ** Math.ceil(Math.log2(Math.max(8, mmPerPixel * 3.5, Math.sqrt(visible.width * visible.height / sampleLimit))))
    * (coarse ? 2 : 1)
  const document = ctx.canvas.ownerDocument
  const { tiles } = raster
  function getTile(step: number, col: number, row: number) {
    const key = `${step}/${col}/${row}`
    const span = tileCells * step
    const cached = tiles.get(key)
    const tile = cached?.paintKey === raster!.paintKey ? cached : paintTile(document, raster!, col * span, row * span, step, cached)
    if (cached) tiles.delete(key)
    else if (tiles.size >= tileLimit) tiles.delete(tiles.keys().next().value!)
    tiles.set(key, tile)
    return tile
  }
  function range(step: number) {
    const span = tileCells * step
    return {
      firstCol: Math.floor(visible.x / span), firstRow: Math.floor(visible.y / span),
      endCol: Math.ceil((visible.x + visible.width) / span), endRow: Math.ceil((visible.y + visible.height) / span),
    }
  }
  // A new editor or zoom level may need the entire raster. Keep small edits
  // at full detail, and fill a large miss offscreen before one final repaint.
  if (defer && !coarse) {
    const target = step
    const { firstRow, firstCol, endRow, endCol } = range(target)
    let missing = 0
    for (let row = firstRow; row < endRow; row++) for (let col = firstCol; col < endCol; col++) {
      if (!tiles.has(`${target}/${col}/${row}`)) missing++
    }
    if (missing > 12 && (endRow - firstRow) * (endCol - firstCol) <= tileLimit) {
      step *= 4
      defer((function* () {
        for (let row = firstRow; row < endRow; row++) for (let col = firstCol; col < endCol; col++) {
          getTile(target, col, row)
          yield
        }
      })())
    }
  }
  const span = tileCells * step
  const { firstRow, firstCol, endRow, endCol } = range(step)

  ctx.save()
  ctx.imageSmoothingQuality = 'low'
  for (let row = firstRow; row < endRow; row++) for (let col = firstCol; col < endCol; col++) {
    const left = col * span, top = row * span
    const tile = getTile(step, col, row)
    yield
    // Adjacent tiles share their padded samples and overlap below the visible scale.
    ctx.drawImage(tile.tile, 0.75, 0.75, tileCells + 0.5, tileCells + 0.5,
      left - step / 4, top - step / 4, span + step / 2, span + step / 2)
    for (const tuft of tile.tufts) if (tuft.x >= visible.x - 700 && tuft.y >= visible.y - 700 &&
      tuft.x <= visible.x + visible.width + 700 && tuft.y <= visible.y + visible.height + 700) tufts.push(tuft)
  }
  ctx.restore()
  return tufts
}
