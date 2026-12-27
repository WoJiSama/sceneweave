import { collectMapLabels, getTacticalGrid, isSolidPlanLayer, mapLengthFromMm, polygonAreaMm2, resolveVisuals, sameJsonValue,
  type BoundsMm, type LowCloudBandV2, type MapLabelMode, type PointMm, type ResolvedPlanSliceLayer, type ResolvedPlanViewSlice, type WorldViewV2 } from '@sceneweave/core'
import { cloudDensity, cloudOffset, cloudSize, mapLight, planCueFootprints, type PlanFootprint } from '@sceneweave/terrain'
import type { EnvironmentMotion2D } from './environment-motion.js'
import type { SurfaceTheme2D, Viewport2D } from './renderer2d.js'

type Context = CanvasRenderingContext2D
type Bitmap = { ctx: Context; key?: readonly unknown[] }

/** The viewport cache owns only completed sheets. Keep its memory bounded
 * when several reference storeys are visible or the editor is resized. */
export class PlanSliceCache2D {
  private readonly layers = new Map<string, Bitmap>()
  private scratch?: Bitmap
  private version = 0

  clear() {
    this.version++
    this.layers.clear()
    this.scratch = undefined
  }

  *paint(ctx: Context, id: string, inputs: readonly unknown[], draw: (target: Context) => Generator<void>) {
    const version = this.version
    const { width, height, ownerDocument } = ctx.canvas
    const { a, b, c, d, e, f } = ctx.getTransform()
    const key = [width, height, a, b, c, d, e, f, ...inputs]
    const reusable = width * height <= 4_000_000
    let sheet = reusable ? this.layers.get(id) : this.scratch
    const hit = sheet?.key && sameJsonValue(sheet.key, key)
    if (!sheet) {
      const target = ownerDocument.createElement('canvas').getContext('2d')
      if (!target) throw new Error('Canvas2D slice buffer is unavailable')
      sheet = { ctx: target }
    }
    const target = sheet.ctx
    if (!hit) {
      sheet.key = undefined
      if (target.canvas.width !== width) target.canvas.width = width
      if (target.canvas.height !== height) target.canvas.height = height
      target.setTransform(1, 0, 0, 1, 0, 0)
      target.clearRect(0, 0, width, height)
      target.setTransform(a, b, c, d, e, f)
      yield* draw(target)
      if (reusable && version === this.version) sheet.key = key
    }
    if (version === this.version) {
      if (reusable) {
        this.layers.delete(id)
        this.layers.set(id, sheet)
        const limit = Math.max(1, Math.min(8, Math.floor(12_000_000 / (width * height))))
        while (this.layers.size > limit) this.layers.delete(this.layers.keys().next().value!)
      } else this.scratch = sheet
    }
    ctx.save()
    ctx.resetTransform()
    ctx.drawImage(target.canvas, 0, 0)
    ctx.restore()
  }
}

const validSlices = new WeakSet<ResolvedPlanViewSlice>()
export function matchingPlanSlice2D(view: WorldViewV2, slice: ResolvedPlanViewSlice | undefined) {
  if (!slice || slice.activeFloorId !== view.floor.id || slice.scene.sourceId !== view.sourceId
    || slice.scene.audience !== view.audience) return
  if (validSlices.has(slice)) return slice
  const matches = (floor: WorldViewV2) => floor.sourceId === view.sourceId && floor.audience === view.audience
  if (slice.scene.floors.every(matches) && slice.layers.every(layer => slice.scene.floors.includes(layer.view))) {
    validSlices.add(slice)
    return slice
  }
}

export function basePlanBoard(slice?: ResolvedPlanViewSlice) {
  const floor = slice?.layers.find(isSolidPlanLayer)?.view.floor
  return floor && floor.terrainDomain !== 'patches' && floor.terrainDomain !== 'none' ? floor.boundsMm : undefined
}

export function tracePlanFootprints(ctx: Context, outlines: readonly (readonly (readonly PointMm[])[])[]) {
  for (const rings of outlines) for (const ring of rings) {
    if (!ring.length) continue
    ctx.moveTo(ring[0].x, ring[0].y)
    for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i].x, ring[i].y)
    ctx.closePath()
  }
}

export function clipOutsidePlanFootprints(ctx: Context, bounds: BoundsMm, footprints: readonly PlanFootprint[]) {
  if (!footprints.length) return
  // Include the full viewport in the outside ring, even for a large roof
  // crossing the current floor edge.
  ctx.beginPath()
  ctx.rect(bounds.x, bounds.y, bounds.width, bounds.height)
  tracePlanFootprints(ctx, footprints)
  ctx.clip('evenodd')
}

function transformPlan(ctx: Context, viewport: Viewport2D) {
  const { widthPx, heightPx, centerMm, zoomPxPerM } = viewport
  ctx.translate(widthPx / 2, heightPx / 2)
  ctx.scale(zoomPxPerM / 1000, zoomPxPerM / 1000)
  ctx.translate(-centerMm.x, -centerMm.y)
}

const cueOutlines = new WeakMap<WorldViewV2, readonly PlanFootprint[]>()
function cueFootprints(view: WorldViewV2) {
  let footprints = cueOutlines.get(view)
  if (!footprints) {
    const shapes = planCueFootprints(view)
    const areas = shapes.map(([outer]) => Math.abs(polygonAreaMm2(outer)))
    const largest = areas.reduce((size, area) => Math.max(size, area), 0)
    // Surface silhouettes get first read. Tiny detached items are below
    // the projected penumbra on a floor with a substantial landmass.
    footprints = shapes.filter((_, i) => areas[i] >= largest * .012)
    cueOutlines.set(view, footprints)
  }
  return footprints
}

export function* paintPlanCues(ctx: Context, viewport: Viewport2D, receiver: WorldViewV2,
  slice: ResolvedPlanViewSlice, theme: SurfaceTheme2D | undefined, cache: PlanSliceCache2D,
  environment = receiver.environment, labelMode: MapLabelMode = 'auto') {
  if (receiver.audience !== 'gm' || slice.config.aboveCue === 'none') return
  const cues = slice.layers.filter(layer => layer.role === 'above-cue').map(layer => ({ layer, outlines: cueFootprints(layer.view) }))
    .filter(cue => cue.outlines.length)
  if (!cues.length) return
  const sun = mapLight(environment, resolveVisuals(environment).light)
  const paper = theme === 'light' || receiver.environment.artStyle2D === 'lineArt'
  const { a, b } = ctx.getTransform()
  const density = Math.hypot(a, b)
  const pixel = 1000 / viewport.zoomPxPerM
  const datum = slice.layers.find(layer => layer.floorId === receiver.floor.id)?.elevationMm ?? receiver.floor.elevationMm
  const { x, y, width, height } = receiver.boundsMm
  ctx.save()
  try {
    ctx.beginPath()
    ctx.rect(viewport.widthPx / 2 + (x - viewport.centerMm.x) / pixel, viewport.heightPx / 2 + (y - viewport.centerMm.y) / pixel,
      width / pixel, height / pixel)
    ctx.clip()
    yield* cache.paint(ctx, 'projection', [viewport, paper, datum, sun, cues.map(cue => [cue.layer.elevationMm, cue.outlines])], function* (target) {
      target.save()
      try {
        transformPlan(target, viewport)
        for (const { layer, outlines } of cues) {
          const delta = Math.max(0, layer.elevationMm - datum)
          const travel = Math.min(2500, 9 * pixel + 1200, delta * sun.length * .33)
          const blur = Math.min(18, Math.max(2.5, (320 + delta * .047) / pixel))
          target.save()
          target.translate(sun.shadowX * travel, sun.shadowY * travel)
          target.beginPath()
          tracePlanFootprints(target, outlines)
          target.fillStyle = paper ? '#1e354d' : '#101f37'
          target.filter = `blur(${blur * density}px)`
          target.fill('evenodd')
          target.globalAlpha = .4
          target.filter = `blur(${Math.max(1.5, blur * .44) * density}px)`
          target.fill('evenodd')
          target.restore()
        }
        // Composite the overlapping penumbras once so several cast shadows
        // cannot blacken the same lake or courtyard.
        target.resetTransform()
        target.globalCompositeOperation = 'destination-in'
        target.fillStyle = paper ? 'rgba(0, 0, 0, .145)' : 'rgba(0, 0, 0, .15)'
        target.fillRect(0, 0, target.canvas.width, target.canvas.height)
      } finally { target.restore() }
    })
    if (slice.config.aboveCue !== 'outline') return
    ctx.save()
    transformPlan(ctx, viewport)
    ctx.lineJoin = 'round'
    ctx.setLineDash([4 * pixel, 4 * pixel])
    ctx.beginPath()
    for (const { outlines } of cues) tracePlanFootprints(ctx, outlines)
    ctx.lineWidth = 2.15 * pixel
    ctx.strokeStyle = paper ? 'rgba(250, 250, 227, .51)' : 'rgba(22, 38, 50, .68)'
    ctx.stroke()
    ctx.lineWidth = 1.05 * pixel
    ctx.strokeStyle = paper ? 'rgba(39, 62, 80, .92)' : 'rgba(193, 224, 226, .82)'
    ctx.stroke()
    ctx.restore()
    const placed: BoundsMm[] = labelMode === 'none' ? [] : [
      ...collectMapLabels(receiver, { x: viewport.centerMm.x - viewport.widthPx * pixel / 2,
        y: viewport.centerMm.y - viewport.heightPx * pixel / 2, width: viewport.widthPx * pixel, height: viewport.heightPx * pixel })
        .map(label => ({ position: label.positionMm, text: label.name || label.address, tall: !!(label.name && label.address) })),
      ...receiver.notes.map(note => ({ position: note.positionMm, text: note.text, tall: false })),
    ].map(({ position, text, tall }) => {
      const width = Math.min(210, Math.max(36, text.length * 8 + 18))
      const height = tall ? 43 : 26
      return { x: viewport.widthPx / 2 + (position.x - viewport.centerMm.x) / pixel - width / 2,
        y: viewport.heightPx / 2 + (position.y - viewport.centerMm.y) / pixel - height / 2, width, height }
    })
    for (const { layer, outlines } of cues) paintCueElevation(ctx, layer, outlines, viewport, paper, placed)
  } finally { ctx.restore() }
}

function paintCueElevation(ctx: Context, layer: ResolvedPlanSliceLayer, footprints: readonly PlanFootprint[], viewport: Viewport2D,
  paper: boolean, placed: BoundsMm[]) {
  const { widthPx, heightPx, zoomPxPerM, centerMm } = viewport
  const scale = zoomPxPerM / 1000
  const unit = getTacticalGrid(layer.view).unit
  const value = mapLengthFromMm(layer.elevationMm, unit)
  const elevation = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, signDisplay: 'exceptZero' }).format(value)
  ctx.save()
  try {
    ctx.font = '600 10px system-ui, sans-serif'
    const suffix = ` · ${elevation} ${unit}`
    const name = Array.from(layer.view.floor.name)
    const limit = Math.max(84, Math.min(230, widthPx - 22))
    let label = `↑ ${name.join('')}${suffix}`
    while (name.length && ctx.measureText(label).width + 14 > limit) {
      name.pop()
      label = `↑ ${name.join('')}…${suffix}`
    }
    const width = Math.ceil(ctx.measureText(label).width) + 14
    if (width > widthPx - 8) return
    let anchor: { x: number; y: number; left: number; top: number } | undefined
    for (const [ring] of footprints) for (const point of ring) {
      const x = widthPx / 2 + (point.x - centerMm.x) * scale
      const y = heightPx / 2 + (point.y - centerMm.y) * scale
      if (x < 12 || x > widthPx - 12 || y < 31 || y > heightPx - 12 || anchor && (y > anchor.y || y === anchor.y && x >= anchor.x)) continue
      const left = Math.max(4, Math.min(widthPx - width - 4, x - 9))
      const top = y - 25
      if (!placed.some(item => left < item.x + item.width && left + width > item.x && top < item.y + item.height + 4 && top + 19 > item.y)) {
        anchor = { x, y, left, top }
      }
    }
    if (!anchor) return
    const { left, top } = anchor
    placed.push({ x: left, y: top, width, height: 17 })
    ctx.strokeStyle = paper ? 'rgba(55, 80, 93, .54)' : 'rgba(180, 214, 221, .54)'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(anchor.x, anchor.y - 1)
    ctx.lineTo(anchor.x, top + 17)
    ctx.stroke()
    ctx.beginPath()
    ctx.roundRect(left + .5, top + .5, width, 17, 4)
    ctx.fillStyle = paper ? 'rgba(250, 248, 234, .96)' : 'rgba(29, 46, 57, .96)'
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = paper ? '#334b5a' : '#d6e8e8'
    ctx.textBaseline = 'middle'
    ctx.fillText(label, left + 7, top + 9)
  } finally { ctx.restore() }
}

const cloudTiles = new WeakMap<Document, Map<string, HTMLCanvasElement>>()
function cloudTile(doc: Document, coverage: number, paper: boolean) {
  let tiles = cloudTiles.get(doc)
  if (!tiles) cloudTiles.set(doc, tiles = new Map())
  const key = `${coverage}/${paper}`
  let tile = tiles.get(key)
  if (tile) return tile
  tile = doc.createElement('canvas')
  tile.width = tile.height = 256
  const ctx = tile.getContext('2d')!
  const image = ctx.createImageData(256, 256)
  const field = cloudDensity()
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const i = (y * 256 + x) * 4
    const density = field[y * 4 * cloudSize + x * 4] / 255
    const t = Math.max(0, Math.min(1, (density - (1 - coverage) * .72) / .55))
    image.data[i] = paper ? 247 : 201
    image.data[i + 1] = paper ? 249 : 223
    image.data[i + 2] = paper ? 238 : 232
    image.data[i + 3] = Math.round(t * t * (3 - 2 * t) * 255)
  }
  ctx.putImageData(image, 0, 0)
  if (tiles.size >= 12) tiles.delete(tiles.keys().next().value!)
  tiles.set(key, tile)
  return tile
}

export function paintPlanLowClouds(ctx: Context, view: WorldViewV2, viewport: Viewport2D, bands: readonly LowCloudBandV2[],
  theme: SurfaceTheme2D | undefined, motion?: EnvironmentMotion2D, interactive = false) {
  if (!bands.length || !ctx.canvas?.ownerDocument) return
  const paper = theme === 'light'
  const { x, y, width, height } = view.boundsMm
  const settings = resolveVisuals(view.environment)
  const patterns = bands.flatMap(band => {
    const opacity = (band.opacity ?? .72) * .36
    const coverage = band.coverage ?? .5
    if (opacity <= 0 || coverage <= 0) return []
    const pattern = ctx.createPattern(cloudTile(ctx.canvas.ownerDocument, coverage, paper), 'repeat')
    const span = (band.scaleMm ?? 18000) * 4
    const seed = band.seed ?? 0
    return pattern ? [{ opacity, pattern, span, seed }] : []
  })
  if (!patterns.length) return
  ctx.save()
  try {
    transformPlan(ctx, viewport)
    const draw = (time: number, target: Context) => {
      const shift = cloudOffset(view.floor.nature?.grass.windAngleDeg, settings, time)
      target.save()
      try {
        for (const { opacity, pattern, span, seed } of patterns) {
          pattern.setTransform({ a: span / 256, d: span / 256, e: (seed * 3287 + shift.x) % span, f: (seed * 1951 + shift.y) % span })
          target.globalAlpha = opacity
          target.fillStyle = pattern
          target.fillRect(x, y, width, height)
        }
      } finally { target.restore() }
    }
    if (motion) motion.daylight(ctx, view.boundsMm, interactive, { moving: settings.air.drift > 0, draw })
    else draw(0, ctx)
  } finally { ctx.restore() }
}
