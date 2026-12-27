import type { BoundsMm, EnvironmentStrokeV2, EnvironmentV2, PointMm, PropV2, TerrainAreaV2, WorldViewV2 } from '@sceneweave/core'
import { CARTOGRAPHY_STYLES, cartographyHash, pointInPolygonMm, pointInResolvedMask, resolveCartographyStyleId, resolveVisuals, sameJsonValue } from '@sceneweave/core'
import { grassPhase, groundWind, isWindTree, treeBend, type LocalEnvironment } from '@sceneweave/terrain'
import { getBuildingDetails2D } from './building-appearance.js'
import type { WaterPainter } from './fluid-paint.js'
import type { grassPainter } from './grass-paint.js'
import { PlanGround2D } from './plan-ground.js'
import type { PlacementFrame2D } from './stage-motion.js'
import { PlanSurfaceCache2D } from './natural-paint.js'
import { PlanSliceCache2D } from './plan-slice-paint.js'

type Context = CanvasRenderingContext2D
type EnvironmentTime = { grass: number; water: number }
type Painter = (grass: number, water: number, target: Context) => void
type PaintProp = (prop: PropV2, dx?: number, dy?: number, target?: Context) => void
export type CrownMotion = (time: number) => { x: number; y: number }
interface TreeLayer {
  crowns: Map<PropV2, CrownMotion>
  paint: (draw: PaintProp) => void
}
const frameInterval = 1000 / 60
const SMOKE_MAX_PIXEL = 130
const SMOKE_DEDUP_MM = 260
const SMOKE_MARGIN_MM = 2600
const SMOKE_DEFAULT_WIND = { x: 0.76, y: -0.65 }

export interface SmokeOptions2D {
  readonly showBuildingRoofs?: boolean
  readonly wind?: { readonly x: number; readonly y: number }
}

interface SmokeEmitter {
  readonly x: number
  readonly y: number
  readonly scale: number
  readonly seed: number
}

function smokeHiddenForPlayer(view: WorldViewV2, pt: PointMm): boolean {
  return view.audience === 'player' && view.privacyMasks.some(mask => pointInResolvedMask(mask, pt))
}

function smokeNearBounds(pt: PointMm, bounds: BoundsMm, margin: number): boolean {
  return pt.x >= bounds.x - margin && pt.x <= bounds.x + bounds.width + margin
    && pt.y >= bounds.y - margin && pt.y <= bounds.y + bounds.height + margin
}

function collectSmokeEmitters(view: WorldViewV2, visible: BoundsMm, showBuildingRoofs: boolean): SmokeEmitter[] {
  const emitters: SmokeEmitter[] = []
  const add = (pt: PointMm | undefined, scale: number, seed: number) => {
    if (!pt || !smokeNearBounds(pt, visible, SMOKE_MARGIN_MM) || smokeHiddenForPlayer(view, pt)) return
    for (const existing of emitters) {
      if (Math.hypot(existing.x - pt.x, existing.y - pt.y) < SMOKE_DEDUP_MM) return
    }
    emitters.push({ x: pt.x, y: pt.y, scale, seed })
  }

  const roomIds = new Set(view.rooms.map(room => room.id))
  for (const building of view.buildings) {
    if (building.roof.style !== 'none' && building.roof.hasChimney !== false && building.roof.chimneyPositionMm) {
      add(building.roof.chimneyPositionMm, 1, cartographyHash(building.id))
    }
    for (const override of building.profile?.attachmentOverrides ?? []) {
      if (override.kind === 'chimney' && !override.deleted && override.positionMm) {
        add(override.positionMm, 1, cartographyHash(`${building.id}:${override.id}`))
      }
    }
    for (const [roomId, roomOv] of Object.entries(building.profile?.roomOverrides ?? {})) {
      if (!roomIds.has(roomId)) continue
      for (const override of roomOv.attachmentOverrides ?? []) {
        if (override.kind === 'chimney' && !override.deleted && override.positionMm) {
          add(override.positionMm, 1, cartographyHash(`${roomId}:${override.id}`))
        }
      }
    }
  }

  const roofedRooms: WorldViewV2['rooms'][number][] = []
  for (const room of view.rooms) {
    if (room.frontage?.roof.style !== 'none' && room.frontage?.roof.hasChimney && room.frontage.roof.chimneyPositionMm) {
      add(room.frontage.roof.chimneyPositionMm, 0.95, cartographyHash(room.id))
    }
    const showsRoof = (room.purpose === 'district-exterior' || showBuildingRoofs) && room.storeySection?.hasRoof !== false
    if (!showsRoof) continue
    const layout = getBuildingDetails2D(view, room, showBuildingRoofs)
    if (layout && layout.roof.style !== 'none') {
      roofedRooms.push(room)
      for (const piece of layout.attachments) {
        if (piece.kind === 'chimney') {
          add(piece.positionMm, 0.95, cartographyHash(`${room.id}:${piece.id}`))
        }
      }
    } else if (room.frontage && room.frontage.roof.style !== 'none') {
      roofedRooms.push(room)
    }
  }

  for (const prop of view.props) {
    if (prop.category !== 'campfire' && prop.category !== 'stove-masonry' && prop.category !== 'forge') continue
    if (prop.glow === null) continue
    if (prop.category !== 'campfire' && roofedRooms.some(room => pointInPolygonMm(prop.positionMm, room.polygonMm))) continue
    add(prop.positionMm, prop.category === 'campfire' ? 0.78 : 0.85, prop.modelSeed ?? cartographyHash(prop.id))
  }

  return emitters
}

function resolveSmokeWind(view: WorldViewV2, override?: { readonly x: number; readonly y: number }) {
  const vector = override ?? groundWind(
    view.floor.nature?.enabled === false ? undefined : view.floor.nature?.grass,
    resolveVisuals(view.environment).wind,
  )
  const len = Math.hypot(vector.x, vector.y)
  if (len > 1e-4) return { x: vector.x / len, y: vector.y / len }
  return SMOKE_DEFAULT_WIND
}

function paintSmokeEmitters(ctx: Context, emitters: readonly SmokeEmitter[], view: WorldViewV2, pixel: number,
  timeSec: number, wind: { readonly x: number; readonly y: number }): void {
  if (!emitters.length) return
  const styleId = resolveCartographyStyleId(view.packId, view.environment.artStyle2D)
  const style = CARTOGRAPHY_STYLES[styleId]
  const smokeColor = style.roof.smokeColor
  const inkColor = style.ink.soft
  const penInk = styleId === 'pen-parchment'
  const px = -wind.y, py = wind.x
  const windAngle = Math.atan2(wind.y, wind.x)
  const puffCount = 5

  ctx.save()
  ctx.lineCap = 'round'
  for (const emitter of emitters) {
    const basePhase = (emitter.seed % 997) / 997
    const drift = (1350 + (emitter.seed % 450)) * emitter.scale
    const swayPhase = (emitter.seed % 61) * 0.1
    for (let i = 0; i < puffCount; i++) {
      const raw = (timeSec * 0.22 + basePhase + i / puffCount) % 1
      const phase = raw < 0 ? raw + 1 : raw
      const curl = Math.sin(phase * Math.PI * 2.4 + swayPhase) * (120 + 210 * phase) * emitter.scale
      const cx = emitter.x + wind.x * drift * phase + px * curl
      const cy = emitter.y + wind.y * drift * phase + py * curl
      const radius = (90 + 240 * phase) * emitter.scale
      const alpha = Math.sin(phase * Math.PI) * (1 - phase * 0.35) * (penInk ? 0.34 : 0.28)
      if (alpha <= 0.01) continue
      const angle = windAngle + Math.sin(phase * Math.PI * 2 + swayPhase) * 0.35
      ctx.globalAlpha = alpha
      ctx.fillStyle = smokeColor
      ctx.beginPath()
      ctx.ellipse(cx, cy, radius, radius * 0.74, angle, 0, Math.PI * 2)
      ctx.fill()
      if (penInk) {
        ctx.globalAlpha = alpha * 0.45
        ctx.strokeStyle = inkColor
        ctx.lineWidth = Math.max(12, pixel * 0.72)
        ctx.beginPath()
        ctx.arc(cx, cy, radius * 0.86, windAngle - 0.85, windAngle + 0.75)
        ctx.stroke()
      }
    }
  }
  ctx.restore()
}

/** Draw subtle curling downwind smoke wisps from visible roof chimneys and active hearths/campfires. */
export function drawChimneySmoke2D(ctx: Context, view: WorldViewV2, visible: BoundsMm, pixel: number,
  timeSec = 0, options: SmokeOptions2D = {}): number {
  if (view.environment.artStyle2D === 'lineArt' || pixel >= SMOKE_MAX_PIXEL) return 0
  const emitters = collectSmokeEmitters(view, visible, !!options.showBuildingRoofs)
  if (!emitters.length) return 0
  const wind = resolveSmokeWind(view, options.wind)
  paintSmokeEmitters(ctx, emitters, view, pixel, timeSec, wind)
  return emitters.length
}

function buffer(ctx: Context, previous?: Context, width = ctx.canvas.width, height = ctx.canvas.height, cpu = false) {
  const { ownerDocument } = ctx.canvas
  const canvas = previous?.canvas ?? ownerDocument.createElement('canvas')
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  return previous ?? canvas.getContext('2d', cpu ? { willReadFrequently: true } : undefined)!
}

/** Single editor viewport, at its actual device resolution. Only use for
 * source-over or screen compositing onto the same underlying map. */
class StaticLayer {
  private image?: Context
  private inputs?: unknown[]

  constructor(private readonly cpu = false) {}

  draw(ctx: Context, inputs: unknown[], paint: (target: Context) => void, board?: BoundsMm) {
    for (const _step of this.steps(ctx, inputs, paint, board)) { /* synchronous layer */ }
  }

  *steps(ctx: Context, inputs: unknown[], paint: (target: Context) => Generator<void> | void, board?: BoundsMm,
    defer?: (work: Generator<void>) => void) {
    let { width, height } = ctx.canvas
    const { a, b, c, d, e: x, f: y } = ctx.getTransform()
    let e = x, f = y
    // At fit zoom the board is smaller than the canvas. Anchor its cache in
    // world space so a pan, or a camera buffer with a margin, can reuse it.
    // At close zoom keep the cache clipped to the viewport as usual.
    if (board && !b && !c && a > 0 && d > 0 && board.width * a <= width && board.height * d <= height) {
      width = Math.ceil(board.width * a) + 2
      height = Math.ceil(board.height * d) + 2
      e = 1 - board.x * a
      f = 1 - board.y * d
    }
    if (width * height > 4_000_000) {
      const drawing = paint(ctx)
      if (drawing) yield* drawing
      return
    }
    const key = [width, height, a, b, c, d, e, f, ctx.globalCompositeOperation, ...inputs]
    if (!this.image || !sameJsonValue(this.inputs, key)) {
      // Record the transform and style before the foreground moves on.
      // Publish a deferred layer only when all of its contour paths exist.
      const { globalCompositeOperation, imageSmoothingQuality, lineJoin } = ctx
      function* build(layer: StaticLayer) {
        const next = buffer(ctx, defer ? undefined : layer.image, width, height, layer.cpu)
        if (!defer) layer.inputs = undefined
        next.clearRect(0, 0, width, height)
        next.save()
        try {
          next.setTransform(a, b, c, d, e, f)
          next.globalCompositeOperation = globalCompositeOperation
          next.imageSmoothingQuality = imageSmoothingQuality
          next.lineJoin = lineJoin
          const drawing = paint(next)
          if (drawing) yield* drawing
          layer.image = next
          layer.inputs = key
        } finally { next.restore() }
      }
      if (defer) return defer(build(this))
      yield* build(this)
    }
    ctx.save()
    ctx.resetTransform()
    ctx.drawImage(this.image!.canvas, x - e, y - f)
    ctx.restore()
  }

  clear() {
    this.image = this.inputs = undefined
  }
}

/** Retain only expensive static drawings across a short trip to the sand
 * table. No editor callbacks, gesture state or animation frames are kept. */
export class PlanLayerCache2D {
  readonly slices = new PlanSliceCache2D()
  readonly surface = new PlanSurfaceCache2D()
  readonly relief = new StaticLayer()
  readonly props = new StaticLayer()
  readonly shadows = new StaticLayer()
  readonly lights = new StaticLayer()
  // Wall patterns use CPU tiles. Keep their repeated fills off the animated
  // canvas, which can otherwise synchronously read back a whole GPU frame.
  readonly walls = new StaticLayer(true)

  clear() {
    this.slices.clear()
    this.surface.clear()
    this.relief.clear()
    this.props.clear()
    this.shadows.clear()
    this.lights.clear()
    this.walls.clear()
  }
}

/** Cache the static layers around the ground and/or tree crowns. Two bitmaps
 * for a single moving layer and one more per additional layer. Frames never
 * re-run hit tests, overlay callbacks, tile sampling or edits. */
export class EnvironmentMotion2D {
  enabled = true
  placement?: PlacementFrame2D
  coarseGround = false
  waterPaused = false
  draft?: EnvironmentStrokeV2
  shelterOverlay = false
  clock?: () => EnvironmentTime
  preview: EnvironmentV2['visuals3D'] | null = null
  private readonly buffers: Context[] = []
  private readonly layers: Painter[] = []
  private paint?: () => void
  private frame?: number
  private groundFrame?: number
  private fillGround?: () => void
  private readonly pending: Generator<void>[] = []
  readonly deferGround?: (tiles: Generator<void>) => void
  private last = 0
  private nextPaint = 0
  private time = { grass: 0, water: 0 }

  readonly ground = new PlanGround2D()
  get fillingGround() { return this.pending.length !== 0 }
  get refining() { return this.fillingGround || this.ground.pending }

  constructor(private readonly host: Window, invalidate?: () => void, readonly cache = new PlanLayerCache2D()) {
    if (invalidate) this.deferGround = tiles => {
      this.pending.push(tiles)
      if (this.fillGround) return
      const scheduler = (host as Window & { scheduler?: {
        postTask(callback: () => void, options: { priority: 'background' }): Promise<void>
      } }).scheduler
      // Fill the gaps between input and paint tasks. Tying each batch to a
      // display refresh both wastes idle time and competes with the next paint.
      const schedule = () => {
        if (scheduler?.postTask) void scheduler.postTask(fill, { priority: 'background' })
        else this.groundFrame = host.requestAnimationFrame(fill)
      }
      const fill = () => {
        if (this.fillGround !== fill) return
        const deadline = host.performance.now() + 4
        do {
          if (this.pending[0].next().done) this.pending.shift()
          if (!this.pending.length) {
            this.fillGround = undefined
            this.groundFrame = undefined
            invalidate()
            return
          }
        } while (host.performance.now() < deadline)
        schedule()
      }
      this.fillGround = fill
      schedule()
    }
  }

  cancel(release = false) {
    if (this.groundFrame !== undefined) this.host.cancelAnimationFrame(this.groundFrame)
    this.groundFrame = undefined
    this.fillGround = undefined
    this.pending.length = 0
    if (this.frame !== undefined) this.host.cancelAnimationFrame(this.frame)
    this.frame = undefined
    this.paint = undefined
    this.layers.length = 0
    if (release) {
      this.buffers.length = 0
      this.cache.clear()
      this.preview = null
    }
  }

  private advance(now: number) {
    const dt = Math.min(0.10, Math.max(0, now - this.last) / 1000)
    this.last = now
    if (!this.enabled) return
    const synced = this.clock?.()
    this.time.grass = synced?.grass ?? this.time.grass + dt
    if (!this.waterPaused) this.time.water = synced?.water ?? this.time.water + dt
  }

  prepare(ctx: Context, view: WorldViewV2, visible: BoundsMm, pixel: number, water: WaterPainter | undefined,
    grass: ReturnType<typeof grassPainter> | undefined, interactive: boolean, props: readonly PropV2[],
    settings: ReturnType<typeof resolveVisuals>, local?: LocalEnvironment): TreeLayer | undefined {
    const sway = settings.wind.strength && settings.wind.sway / 100
    if (!grass && !water && !sway && !settings.air.clouds) return
    const nature = view.floor.nature
    const blades = nature?.enabled === false ? undefined : nature?.grass
    const wind = groundWind(blades, settings.wind)
    const speed = settings.motion.water / 100
    this.advance(this.host.performance.now())
    const playing = !interactive && this.enabled && !this.host.document.hidden
    if (grass || water) {
      const moving = (grass && blades?.windStrength && settings.wind.strength) || (water && speed && !this.waterPaused)
      this.layer(ctx, view.boundsMm, playing && !!moving, (t, f, target) => {
        grass?.(target, wind, t)
        water?.(target, f * speed, wind)
      })
    }
    if (!sway) return
    // Use the same visible subset, shelter and gust for the crown and its shadow.
    // Bound the whole animated span, including props interleaved with trees.
    const crowns = new Map<PropV2, CrownMotion>()
    let first = -1, last = -1
    for (let i = 0; i < props.length; i++) {
      const prop = props[i]
      if (!isWindTree(prop)) continue
      const { x, y } = prop.positionMm
      const scale = prop.scale ?? 1
      const radius = Math.hypot(prop.sizeMm.width, prop.sizeMm.depth) * scale * 0.6
      if (radius < pixel * 10 || x + radius < visible.x || x - radius > visible.x + visible.width
        || y + radius < visible.y || y - radius > visible.y + visible.height) continue
      const height = prop.sizeMm.height * scale
      const reach = Math.min(height * 0.75, Math.min(prop.sizeMm.width, prop.sizeMm.depth) * scale) * sway * (1 - (local?.shelter(x, y) ?? 0))
      if (!reach) continue
      if (first < 0) first = i
      if (i - first >= 256) break
      last = i
      const phase = grassPhase(x, y, wind)
      const offset = { x: 0, y: 0 }
      let previous = NaN
      crowns.set(prop, time => {
        if (previous !== time) {
          const bend = treeBend(phase, time, height, blades?.gust) * reach
          offset.x = wind.x * bend
          offset.y = wind.y * bend
          previous = time
        }
        return offset
      })
    }
    if (first < 0) return
    const paint = (draw: PaintProp) => {
      for (let i = 0; i < first; i++) draw(props[i])
      this.layer(ctx, view.boundsMm, playing, (t, _, target) => {
        for (let i = first; i <= last; i++) {
          const prop = props[i]
          const offset = crowns.get(prop)?.(t)
          draw(prop, offset?.x, offset?.y, target)
        }
      })
      for (let i = last + 1; i < props.length; i++) draw(props[i])
    }
    return { crowns, paint }
  }

  daylight(ctx: Context, bounds: BoundsMm, interactive: boolean, light: { moving: boolean; draw: (t: number, target: Context) => void }) {
    this.layer(ctx, bounds, !interactive && this.enabled && light.moving && !this.host.document?.hidden, (t, _, target) => light.draw(t, target))
  }

  smoke(ctx: Context, view: WorldViewV2, visible: BoundsMm, pixel: number, interactive: boolean,
    settings: ReturnType<typeof resolveVisuals>, options: SmokeOptions2D = {}): number {
    if (view.environment.artStyle2D === 'lineArt' || pixel >= SMOKE_MAX_PIXEL) return 0
    const emitters = collectSmokeEmitters(view, visible, !!options.showBuildingRoofs)
    if (!emitters.length) return 0
    const blades = view.floor.nature?.enabled === false ? undefined : view.floor.nature?.grass
    const wind = resolveSmokeWind(view, options.wind ?? groundWind(blades, settings.wind))
    const now = this.host.performance?.now?.()
    if (now !== undefined) this.advance(now)
    const moving = !interactive && this.enabled && !this.host.document?.hidden
    const time = this.enabled ? this.time.grass : 0
    if (!moving) {
      paintSmokeEmitters(ctx, emitters, view, pixel, time, wind)
      return emitters.length
    }
    this.layer(ctx, view.boundsMm, true, (t, _, target) => {
      paintSmokeEmitters(target, emitters, view, pixel, t, wind)
    })
    return emitters.length
  }

  private capture(ctx: Context) {
    const i = this.layers.length
    const target = this.buffers[i] = buffer(ctx, this.buffers[i])
    target.globalCompositeOperation = 'copy'
    target.drawImage(ctx.canvas, 0, 0)
    return target.canvas
  }

  private layer(ctx: Context, bounds: BoundsMm, moving: boolean, draw: Painter) {
    if (!moving) {
      draw(this.time.grass, this.time.water, ctx)
      return
    }
    const transform = ctx.getTransform()
    const { x, y, width, height } = bounds
    const below = this.capture(ctx)
    ctx.clearRect(x, y, width, height)
    this.layers.push((t, f, target) => {
      target.drawImage(below, 0, 0)
      target.save()
      target.setTransform(transform)
      target.lineJoin = 'round'
      target.imageSmoothingQuality = 'high'
      target.beginPath()
      target.rect(x, y, width, height)
      target.clip()
      draw(t, f, target)
      target.restore()
    })
  }

  finish(ctx: Context, sheet?: HTMLCanvasElement) {
    // A staged drawing already owns an immutable foreground, including the
    // final privacy mask. Compose straight onto the editor on every frame.
    if (!this.layers.length) {
      if (sheet) ctx.drawImage(sheet, 0, 0)
      return
    }
    const foreground = sheet ?? this.capture(ctx)
    this.buffers.length = this.layers.length + (sheet ? 0 : 1)
    this.paint = () => {
      ctx.save()
      ctx.resetTransform()
      ctx.clearRect(0, 0, foreground.width, foreground.height)
      for (const layer of this.layers) layer(this.time.grass, this.time.water, ctx)
      ctx.drawImage(foreground, 0, 0)
      ctx.restore()
    }
    this.paint()
    this.nextPaint = this.last + frameInterval
    this.frame = this.host.requestAnimationFrame(this.tick)
  }

  private tick = (now: number) => {
    if (!this.paint) return
    if (now >= this.nextPaint - 0.5) {
      // Carry fractional refresh intervals on e.g. 144 Hz displays. Resume
      // from the current frame after a missed deadline, without a catch-up loop.
      this.nextPaint = Math.max(this.nextPaint + frameInterval, now + frameInterval * 0.5)
      this.advance(now)
      this.paint()
    }
    this.frame = this.host.requestAnimationFrame(this.tick)
  }
}
