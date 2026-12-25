import type { BoundsMm, EnvironmentStrokeV2, EnvironmentV2, PropV2, resolveVisuals, TerrainAreaV2, WorldViewV2 } from '@sceneweave/core'
import { sameJsonValue } from '@sceneweave/core'
import { grassPhase, groundWind, isWindTree, treeBend, type LocalEnvironment } from '@sceneweave/terrain'
import { waterPainter } from './fluid-paint.js'
import type { grassPainter } from './grass-paint.js'
import { PlanGround2D } from './plan-ground.js'

type Context = CanvasRenderingContext2D
type EnvironmentTime = { grass: number; water: number }
type Painter = (grass: number, water: number) => void
type PaintProp = (prop: PropV2, dx?: number, dy?: number) => void
export type CrownMotion = (time: number) => { x: number; y: number }
interface TreeLayer {
  crowns: Map<PropV2, CrownMotion>
  paint: (draw: PaintProp) => void
}
const frameInterval = 1000 / 60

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

  *steps(ctx: Context, inputs: unknown[], paint: (target: Context) => Generator<void> | void, board?: BoundsMm) {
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
      this.inputs = undefined
      const next = this.image = buffer(ctx, this.image, width, height, this.cpu)
      next.clearRect(0, 0, width, height)
      next.save()
      try {
        next.setTransform(a, b, c, d, e, f)
        next.globalCompositeOperation = ctx.globalCompositeOperation
        next.imageSmoothingQuality = ctx.imageSmoothingQuality
        next.lineJoin = ctx.lineJoin
        const drawing = paint(next)
        if (drawing) yield* drawing
        this.inputs = key
      } finally { next.restore() }
    }
    ctx.save()
    ctx.resetTransform()
    ctx.drawImage(this.image.canvas, x - e, y - f)
    ctx.restore()
  }

  clear() {
    this.image = this.inputs = undefined
  }
}

/** Retain only expensive static drawings across a short trip to the sand
 * table. No editor callbacks, gesture state or animation frames are kept. */
export class PlanLayerCache2D {
  readonly relief = new StaticLayer()
  readonly props = new StaticLayer()
  readonly shadows = new StaticLayer()
  readonly lights = new StaticLayer()
  // Wall patterns use CPU tiles. Keep their repeated fills off the animated
  // canvas, which can otherwise synchronously read back a whole GPU frame.
  readonly walls = new StaticLayer(true)

  clear() {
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
  placement?: ReadonlyMap<string, { xMm: number; yMm: number; scale: number }>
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
  private readonly pending: Generator<void>[] = []
  readonly deferGround?: (tiles: Generator<void>) => void
  private last = 0
  private nextPaint = 0
  private time = { grass: 0, water: 0 }

  readonly ground = new PlanGround2D()
  get refining() { return this.pending.length !== 0 || this.ground.pending }

  constructor(private readonly host: Window, invalidate?: () => void, readonly cache = new PlanLayerCache2D()) {
    if (invalidate) this.deferGround = tiles => {
      this.pending.push(tiles)
      if (this.groundFrame !== undefined) return
      const fill = () => {
        const deadline = host.performance.now() + 8
        do {
          if (this.pending[0].next().done) this.pending.shift()
          if (!this.pending.length) {
            this.groundFrame = undefined
            invalidate()
            return
          }
        } while (host.performance.now() < deadline)
        this.groundFrame = host.requestAnimationFrame(fill)
      }
      this.groundFrame = host.requestAnimationFrame(fill)
    }
  }

  cancel(release = false) {
    if (this.groundFrame !== undefined) this.host.cancelAnimationFrame(this.groundFrame)
    this.groundFrame = undefined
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

  prepare(ctx: Context, view: WorldViewV2, visible: BoundsMm, pixel: number, areas: TerrainAreaV2[],
    grass: ReturnType<typeof grassPainter> | undefined, interactive: boolean, props: readonly PropV2[],
    settings: ReturnType<typeof resolveVisuals>, local?: LocalEnvironment): TreeLayer | undefined {
    const water = waterPainter(view, areas, visible, pixel, local)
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
      this.layer(ctx, view.boundsMm, playing && !!moving, (t, f) => {
        grass?.(ctx, wind, t)
        water?.(ctx, f * speed, wind)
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
      this.layer(ctx, view.boundsMm, playing, t => {
        for (let i = first; i <= last; i++) {
          const prop = props[i]
          const offset = crowns.get(prop)?.(t)
          draw(prop, offset?.x, offset?.y)
        }
      })
      for (let i = last + 1; i < props.length; i++) draw(props[i])
    }
    return { crowns, paint }
  }

  daylight(ctx: Context, bounds: BoundsMm, interactive: boolean, light: { moving: boolean; draw: (t: number) => void }) {
    this.layer(ctx, bounds, !interactive && this.enabled && light.moving && !this.host.document.hidden, light.draw)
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
      draw(this.time.grass, this.time.water)
      return
    }
    const transform = ctx.getTransform()
    const { x, y, width, height } = bounds
    const below = this.capture(ctx)
    ctx.clearRect(x, y, width, height)
    this.layers.push((t, f) => {
      ctx.drawImage(below, 0, 0)
      ctx.save()
      ctx.setTransform(transform)
      ctx.lineJoin = 'round'
      ctx.imageSmoothingQuality = 'high'
      ctx.beginPath()
      ctx.rect(x, y, width, height)
      ctx.clip()
      draw(t, f)
      ctx.restore()
    })
  }

  finish(ctx: Context) {
    if (!this.layers.length) return
    const foreground = this.capture(ctx)
    this.buffers.length = this.layers.length + 1
    this.paint = () => {
      ctx.save()
      ctx.resetTransform()
      for (const layer of this.layers) layer(this.time.grass, this.time.water)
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
