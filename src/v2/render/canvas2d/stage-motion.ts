import {
  CARTOGRAPHY_STYLES, cartographyHash, resolveCartographyStyleId,
  type CartographyStyleRecipe, type PointMm, type WorldViewV2,
} from '@sceneweave/core'
import type { Viewport2D } from './renderer2d.js'

type Context = CanvasRenderingContext2D
type Wave = 1 | 2 | 3 | 4
export interface StagePart {
  xMm: number
  yMm: number
  scale: number
  heightScale: number
  baseMm?: number
  alpha: number
  progress: number
  wave: Wave
  delay: number
}

export interface StageGhost {
  center: PointMm
  kind: 'water' | 'stone' | 'leaf' | 'ink'
  radius: number
  outline?: PointMm[]
  prop?: WorldViewV2['props'][number]
  strokeMm?: number
  seed: number
  delay: number
}

export interface Stage2D {
  parts: ReadonlyMap<string, StagePart>
  elapsed: number
  ghosts: StageGhost[]
  caption: string
  ready?: (now: number) => void
}

export type PlacementFrame2D = ReadonlyMap<string, Pick<StagePart, 'xMm' | 'yMm' | 'scale'>>
  & { stage?: Stage2D }

const clamp = (v: number) => Math.min(1, Math.max(0, v))
const TAU = 2 * Math.PI
export const STAGE_END_MS = 980
export const SWEEP_MS = 420
const waves = [
  [140, 380, 42], [280, 560, 90], [420, 720, 125], [560, 980, 205],
] as const

/** A single mutable pose per building or grid cell, shared by the plan and sand table. */
export function sampleStagePart(part: StagePart, elapsed: number) {
  const [begin, end, spread] = waves[part.wave - 1]
  const t = part.progress = clamp((elapsed - begin - part.delay * spread) / (end - begin - spread))
  part.alpha = clamp(t * 3)
  if (part.wave < 3) {
    part.scale = 1
    part.heightScale = Math.max(0.001, t)
  } else {
    const u = t < 0.68 ? 1 - t / 0.68 : (t - 0.68) / 0.32
    part.scale = t < 0.68 ? 1.07 - 0.85 * u * u : 1.07 - 0.07 * u * (2 - u)
    part.heightScale = t === 1 ? 1 : Math.max(0.001, part.scale * part.alpha)
  }
}

export function collapsePose(elapsed: number, delay: number) {
  const t = clamp((elapsed - delay * 52) / 168)
  return { t, scale: 1 - 0.84 * t * t, alpha: 0.9 * (1 - t * t) }
}

function sheet(canvas: HTMLCanvasElement) {
  const copy = canvas.ownerDocument.createElement('canvas')
  copy.width = canvas.width
  copy.height = canvas.height
  return copy.getContext('2d')!
}

export function snapshot2D(canvas: HTMLCanvasElement) {
  const copy = sheet(canvas)
  copy.drawImage(canvas, 0, 0)
  return copy.canvas
}

function recipe(view: WorldViewV2) {
  return CARTOGRAPHY_STYLES[resolveCartographyStyleId(view.packId, view.environment.artStyle2D)]
}

function polyline(ctx: Context, points: PointMm[], progress = 1) {
  let length = 0
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
  let left = progress * length
  ctx.moveTo(points[0].x, points[0].y)
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], dx = b.x - a.x, dy = b.y - a.y
    const d = Math.hypot(dx, dy)
    if (left < d) {
      ctx.lineTo(a.x + dx * left / d, a.y + dy * left / d)
      break
    }
    ctx.lineTo(b.x, b.y)
    left -= d
  }
}

function dust(ctx: Context, ghost: StageGhost, t: number, px: number, style: CartographyStyleRecipe) {
  const { x, y } = ghost.center
  const color = ghost.kind === 'water' ? style.water.mid : ghost.kind === 'leaf' ? style.foliage.shrub[1]
    : ghost.kind === 'stone' ? style.cliff.screeDark : style.ink.soft
  const highlight = ghost.kind === 'water' ? style.water.ripple : ghost.kind === 'leaf' ? style.foliage.shrub[2] : style.paper.base
  const size = clamp(ghost.radius / (px * 45))
  const distance = Math.min(ghost.radius, px * 80) * (0.42 + t) + px * (ghost.kind === 'leaf' ? 46 : 22) * t
  ctx.globalAlpha = Math.sin(Math.PI * Math.sqrt(t)) * 0.92
  for (let i = 0; i < 10 + size * 8; i++) {
    const theta = ghost.seed + i * 2.4
    const r = distance * (0.68 + Math.sin(theta * 41) * 0.31)
    const w = (1.45 + size * 2 + Math.cos(theta * 5)) * px
    ctx.fillStyle = ghost.kind === 'leaf' && i % 4 === 0 ? style.ink.soft : i % 3 ? color : highlight
    ctx.beginPath()
    ctx.ellipse(x + Math.cos(theta) * r, y + Math.sin(theta) * r * 0.78 - 9 * px * Math.sin(t * Math.PI),
      w, w * (ghost.kind === 'leaf' ? 0.42 : 0.68), theta + t * 5, 0, TAU)
    ctx.fill()
  }
}

function collapse(ctx: Context, stage: Stage2D, px: number, style: CartographyStyleRecipe,
  drawSheet: (ghost: StageGhost) => void) {
  for (const ghost of stage.ghosts) {
    const { t, scale, alpha } = collapsePose(stage.elapsed, ghost.delay)
    if (!alpha) continue
    const { x, y } = ghost.center
    ctx.save()
    ctx.translate(x + Math.sin(ghost.seed + t * 29) * t * px * 5, y + t * t * px * 6)
    ctx.scale(scale, scale)
    ctx.translate(-x, -y)
    ctx.globalAlpha = alpha
    ctx.beginPath()
    if (ghost.outline?.length) polyline(ctx, ghost.outline)
    else ctx.arc(x, y, ghost.radius, 0, TAU)
    if (ghost.strokeMm) {
      ctx.strokeStyle = ghost.kind === 'stone' ? style.cliff.faceDark : style.road.verge
      ctx.lineWidth = ghost.strokeMm
      ctx.stroke()
    } else {
      if (!ghost.prop) ctx.clip()
      drawSheet(ghost)
    }
    ctx.restore()
    if (t > 0) dust(ctx, ghost, t, px, style)
    ctx.globalAlpha = 1
  }
}

function bloom(ctx: Context, part: StagePart, radius: number, px: number, style: CartographyStyleRecipe, draw: () => void) {
  const t = part.progress
  if (t <= 0) return
  if (t >= 1) return draw()
  // Overlapping translucent washes soften the moving cut across the river.
  // Scale the feather down near both ends so a tiny pond never flashes in.
  const step = Math.min(6 * px, radius * t * (1 - t) * 0.18)
  ctx.save()
  for (let band = 5; band > 0; band--) {
    ctx.beginPath()
    for (let i = 0; i <= 96; i++) {
      const a = i * TAU / 96
      const r = radius * t * (1.08 + 0.045 * Math.sin(a * 5 + t * 3) + 0.024 * Math.cos(a * 11 - t))
        + (band - 3) * step
      ctx.lineTo(part.xMm + r * Math.cos(a), part.yMm + r * Math.sin(a))
    }
    ctx.closePath()
    ctx.save()
    ctx.clip()
    ctx.globalAlpha = 1 / band
    draw()
    ctx.restore()
    if (band === 3) {
      ctx.globalAlpha = 0.065 * Math.sin(Math.PI * t)
      ctx.strokeStyle = style.ink.soft
      ctx.lineWidth = 12 * px
      ctx.stroke()
      ctx.strokeStyle = style.water.ripple
      ctx.globalAlpha *= 3.2
      ctx.lineWidth = 3 * px
      ctx.stroke()
    }
  }
  ctx.restore()
}

/** Reveal only the travelled length, with a feathered rounded advancing front and light construction dust. */
function traceBand(ctx: Context, points: PointMm[], width: number, t: number, px: number, style: CartographyStyleRecipe, draw: () => void) {
  if (!points.length || t <= 0) return
  if (t >= 1) return draw()
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y))
  const total = lengths.reduce((a, b) => a + b, 0)
  if (!total) return
  const stepMm = Math.min(width * 0.55, 8 * px, total * t * (1 - t) * 0.36)
  let headX = points[0].x, headY = points[0].y, headTx = 1, headTy = 0
  ctx.save()
  for (let band = 4; band > 0; band--) {
    const reach = Math.max(0, Math.min(total, t * total + (band - 2.5) * stepMm))
    let left = reach
    ctx.beginPath()
    for (let i = 0; i < lengths.length && left > 0; i++) {
      const a = points[i], b = points[i + 1], d = lengths[i]
      if (!d) continue
      const u = Math.min(left / d, 1), x = a.x + u * (b.x - a.x), y = a.y + u * (b.y - a.y)
      const nx = (a.y - b.y) * width / d, ny = (b.x - a.x) * width / d
      ctx.moveTo(a.x + nx, a.y + ny)
      ctx.lineTo(a.x - nx, a.y - ny)
      ctx.lineTo(x - nx, y - ny)
      ctx.lineTo(x + nx, y + ny)
      ctx.closePath()
      ctx.moveTo(a.x + width, a.y)
      ctx.arc(a.x, a.y, width, 0, TAU)
      if (left <= d) {
        const capR = Math.max(width * 0.45, Math.min(width, reach * 0.9))
        ctx.moveTo(x + capR, y)
        ctx.arc(x, y, capR, 0, TAU)
        if (band === 2) {
          headX = x
          headY = y
          headTx = (b.x - a.x) / d
          headTy = (b.y - a.y) / d
        }
      }
      left -= d
    }
    ctx.save()
    ctx.clip()
    ctx.globalAlpha = 1 / band
    draw()
    ctx.restore()
  }
  const puffAlpha = 0.36 * Math.sin(Math.PI * t)
  if (puffAlpha > 0.02) {
    const nx = -headTy, ny = headTx
    ctx.globalAlpha = puffAlpha
    for (let i = 0; i < 7; i++) {
      const side = (i - 3) / 3.2
      const jitter = Math.sin(i * 19.3 + t * 14)
      const dx = headTx * (stepMm * (0.4 + 0.6 * Math.abs(jitter))) + nx * (side * width * 0.68)
      const dy = headTy * (stepMm * (0.4 + 0.6 * Math.abs(jitter))) + ny * (side * width * 0.68)
      const r = (1.6 + (i % 3) * 0.9) * px
      ctx.fillStyle = i % 2 ? style.road.pebbleColor : style.paper.grainLight
      ctx.beginPath()
      ctx.arc(headX + dx, headY + dy, r, 0, TAU)
      ctx.fill()
    }
  }
  ctx.restore()
}

function caption(ctx: Context, stage: Stage2D, viewport: Viewport2D) {
  ctx.save()
  ctx.font = '500 13px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const w = Math.min(viewport.widthPx - 20, ctx.measureText(stage.caption).width + 32)
  const x = viewport.widthPx / 2
  ctx.globalAlpha = 0.9 * clamp(stage.elapsed / 75) * clamp((STAGE_END_MS - stage.elapsed) / 150)
  ctx.fillStyle = '#243a36'
  ctx.beginPath()
  ctx.roundRect(x - w / 2, 19, w, 31, 16)
  ctx.fill()
  ctx.fillStyle = '#fff3d6'
  ctx.fillText(stage.caption, x, 35, Math.max(1, w - 20))
  ctx.restore()
}

/** Bake the expensive world passes once. The live loop only composites map sheets
 * and bounded, transparent prop clusters, never resampling terrain or rebuilding roofs. */
export function prepareStage2D(canvas: HTMLCanvasElement, stage: Stage2D, view: WorldViewV2, vp: Viewport2D,
  scene: (target: Context, through: number) => void,
  paintProps: (target: Context, props: WorldViewV2['props']) => void) {
  const px = 1000 / vp.zoomPxPerM
  const dpr = Math.min(canvas.width / vp.widthPx, canvas.height / vp.heightPx)
  const unit = dpr / px
  const ox = vp.widthPx * px / 2 - vp.centerMm.x, oy = vp.heightPx * px / 2 - vp.centerMm.y
  const paper = recipe(view)
  const { parts } = stage
  const old = stage.ghosts.some(g => !g.prop && !g.strokeMm) ? snapshot2D(canvas) : undefined
  const layers: HTMLCanvasElement[] = []
  const waves = new Set(Array.from(parts.values(), p => p.wave))
  for (let i = 0; i <= 3; i++) {
    if (i && !waves.has(i as Wave)) {
      layers.push(layers[i - 1])
      continue
    }
    const layer = sheet(canvas)
    layer.scale(canvas.width / vp.widthPx, canvas.height / vp.heightPx)
    scene(layer, i)
    layers.push(layer.canvas)
  }
  const crops = view.terrainAreas.some(a => parts.has(a.id) && a.furrowAngleDeg !== undefined) ? sheet(canvas) : undefined
  if (crops) {
    crops.scale(canvas.width / vp.widthPx, canvas.height / vp.heightPx)
    scene(crops, 4)
  }
  const terrain = view.terrainAreas.flatMap(area => {
    const part = parts.get(area.id)
    if (!part) return []
    let radius = 0
    for (const p of area.polygonMm) radius = Math.max(radius, Math.hypot(p.x - part.xMm, p.y - part.yMm))
    return [{ part, radius: radius + 450 }]
  })
  const runs = [
    ...view.paths.map(p => ({ part: parts.get(p.id), points: p.centerlineMm, width: p.widthMm / 2 + 520 })),
    ...(view.escarpments ?? []).map(c => ({ part: parts.get(c.id), points: c.closed ? [...c.guideMm, c.guideMm[0]] : c.guideMm,
      width: Math.max(1600, ...c.stations.map(s => (s.topElevationMm - s.bottomElevationMm) * 1.3)) })),
  ].filter(r => r.part)
  const houses = view.rooms.filter(r => parts.has(r.id))
  const clusters = new Map<StagePart, WorldViewV2['props']>()
  for (const prop of view.props) {
    const part = parts.get(prop.id)
    if (!part || part.wave === 3) continue
    const list = clusters.get(part)
    if (list) list.push(prop)
    else clusters.set(part, [prop])
  }
  // Transparent object tiles let the old crown and its cast shadow shrink together,
  // without picking up background paper, selection outlines or adjacent trees.
  function propTile(props: WorldViewV2['props'], limit: number) {
    let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
    for (const prop of props) {
      const at = prop.positionMm
      const reach = Math.hypot(prop.sizeMm.width, prop.sizeMm.depth) * (prop.scale ?? 1) * 0.76 + px * 3
        + (prop.layer === 'canopy' ? 3500 : 0)
      x = Math.min(x, at.x - reach)
      y = Math.min(y, at.y - reach)
      right = Math.max(right, at.x + reach)
      bottom = Math.max(bottom, at.y + reach)
    }
    x = Math.max(x, -ox - 500)
    y = Math.max(y, -oy - 500)
    const w = Math.min(right, vp.widthPx * px - ox + 500) - x, h = Math.min(bottom, vp.heightPx * px - oy + 500) - y
    if (w <= 0 || h <= 0) return
    const tile = canvas.ownerDocument.createElement('canvas')
    const resolution = Math.min(unit, limit / Math.max(w, h))
    tile.width = Math.ceil(w * resolution)
    tile.height = Math.ceil(h * resolution)
    const target = tile.getContext('2d')!
    target.scale(resolution, resolution)
    target.translate(-x, -y)
    paintProps(target, props)
    return { x, y, w, h, tile }
  }
  const remnants = new Map(stage.ghosts.filter(g => g.prop).map(g => [g, propTile([g.prop!], 320)]))
  const stamps = [...clusters].flatMap(([part, props]) => {
    const tile = propTile(props, 1536)
    return tile ? [{ part, ...tile, fence: props[0].category === 'wooden-fence' ? props[0] : undefined }] : []
  })
  return (ctx: Context) => {
    const { elapsed } = stage
    ctx.save()
    ctx.setTransform(canvas.width / vp.widthPx, 0, 0, canvas.height / vp.heightPx, 0, 0)
    ctx.save()
    ctx.scale(1 / px, 1 / px)
    ctx.translate(ox, oy)
    const draw = (image: HTMLCanvasElement) => ctx.drawImage(image, -ox, -oy, vp.widthPx * px, vp.heightPx * px)
    draw(layers[elapsed >= 720 ? 3 : elapsed >= 560 ? 2 : elapsed >= 380 ? 1 : 0])
    ctx.beginPath()
    const b = view.boundsMm
    ctx.rect(b.x, b.y, b.width, b.height)
    ctx.clip()
    if (elapsed < 220) collapse(ctx, stage, px, paper, ghost => {
      const stamp = remnants.get(ghost)
      if (stamp) return ctx.drawImage(stamp.tile, stamp.x, stamp.y, stamp.w, stamp.h)
      if (!old || ghost.prop) return
      const image = old
      // Crop rooms, water and custom symbols from their last visible frame.
      const x = ghost.center.x - ghost.radius, y = ghost.center.y - ghost.radius
      const span = ghost.radius * 2
      const sx = image.width / (vp.widthPx * px), sy = image.height / (vp.heightPx * px)
      ctx.drawImage(image, (x + ox) * sx, (y + oy) * sy, span * sx, span * sy, x, y, span, span)
    })
    if (elapsed < 380) for (const { part, radius } of terrain) bloom(ctx, part, radius, px, paper, () => draw(layers[1]))
    if (elapsed < 560) for (const r of runs) {
      traceBand(ctx, r.points, r.width, r.part!.progress, px, paper, () => draw(layers[2]))
    }
    if (elapsed >= 420 && elapsed < 720) for (const room of houses) {
      const p = parts.get(room.id)!
      if (!p.progress) continue
      ctx.save()
      ctx.globalAlpha = p.alpha
      ctx.translate(p.xMm, p.yMm)
      ctx.scale(p.scale, p.scale)
      ctx.translate(-p.xMm, -p.yMm)
      ctx.beginPath()
      const ring = room.polygonMm.map(pt => {
        const dx = pt.x - p.xMm, dy = pt.y - p.yMm
        const margin = 480 / Math.max(1, Math.hypot(dx, dy))
        return { x: pt.x + margin * dx, y: pt.y + margin * dy }
      })
      polyline(ctx, ring)
      ctx.clip()
      draw(layers[3])
      ctx.restore()
      const puff = clamp((p.progress - 0.50) / 0.5)
      if (puff > 0 && puff < 1) {
        ctx.save()
        ctx.globalAlpha = 0.34 * Math.sin(puff * Math.PI)
        ctx.strokeStyle = paper.ink.soft
        ctx.lineWidth = (5 - puff * 4) * px
        ctx.beginPath()
        ctx.ellipse(p.xMm, p.yMm, Math.abs(ring[0].x - p.xMm) + puff * 920, Math.abs(ring[0].y - p.yMm) + puff * 820, 0, 0, TAU)
        ctx.stroke()
        ctx.restore()
      }
    }
    if (crops && elapsed > 560) {
      const progress = clamp((elapsed - 560) / 360)
      for (const { part, radius } of terrain) bloom(ctx, { ...part, progress }, radius, px, paper, () => draw(crops.canvas))
    }
    for (const { part, x, y, w, h, tile, fence } of stamps) {
      if (!part.alpha) continue
      ctx.save()
      ctx.globalAlpha = part.alpha
      ctx.translate(part.xMm, part.yMm)
      if (fence && part.progress < 1) {
        const a = fence.rotationDeg * Math.PI / 180
        ctx.rotate(a)
        const width = fence.sizeMm.width * (fence.scale ?? 1)
        ctx.beginPath()
        ctx.rect(-width * 0.6, -h, width * 1.2 * part.progress, h * 2)
        ctx.clip()
        ctx.rotate(-a)
      }
      ctx.scale(part.scale, part.scale)
      ctx.drawImage(tile, x - part.xMm, y - part.yMm, w, h)
      ctx.restore()
    }
    ctx.restore()
    caption(ctx, stage, vp)
    ctx.restore()
  }
}

/** A masked copy of the preceding frame stays above the completed new paint.
 * Begin on the first composited frame, after the new style has been drawn. */
export class InkSweep2D {
  private start?: number
  private next?: HTMLCanvasElement
  constructor(private readonly previous: HTMLCanvasElement) {}

  get started() { return !!this.next }

  draw(ctx: Context, view: WorldViewV2, now: number) {
    const { width, height } = ctx.canvas
    if (width !== this.previous.width || height !== this.previous.height) return false
    this.next ??= snapshot2D(ctx.canvas)
    this.start ??= now
    const t = clamp((now - this.start) / SWEEP_MS)
    if (t === 1) return false
    const style = recipe(view)
    const span = Math.min(width, height)
    const head = -0.18 + 2.36 * t
    const x = (v: number) => width * (head - v)
      + span * (0.036 * Math.sin(13 * v + t * 3) + 0.018 * Math.sin(37 * v - t * 5) + 0.006 * Math.sin(93 * v))
    ctx.save()
    ctx.resetTransform()
    ctx.drawImage(this.next, 0, 0)
    const front = (offset: number) => {
      ctx.beginPath()
      for (let i = -1; i <= 129; i++) ctx.lineTo(x(i / 128) + offset, height * i / 128)
    }
    for (let i = 0; i < 6; i++) {
      ctx.save()
      front((2.5 - i) * span * 0.009)
      ctx.lineTo(width * 3, height * 1.1)
      ctx.lineTo(width * 3, -height * 0.1)
      ctx.clip()
      ctx.globalAlpha = 1 / (i + 1)
      ctx.drawImage(this.previous, 0, 0)
      ctx.restore()
    }
    for (const [offset, weight, alpha] of [[-0.008, 0.021, 0.28], [0, 0.005, 0.72], [0.009, 0.0015, 0.55]]) {
      front(offset * span)
      ctx.globalAlpha = alpha
      ctx.strokeStyle = offset > 0 ? style.ink.soft : style.ink.highlight
      ctx.lineWidth = span * weight
      ctx.stroke()
    }
    for (let i = 0; i < 220; i++) {
      const seed = cartographyHash(i) / 4294967296
      const v = i / 220
      const drift = Math.sin(seed * 23 + t * 5) * span * 0.038 * seed
      ctx.globalAlpha = 0.25 + seed * 0.55
      ctx.fillStyle = i % 3 ? style.ink.highlight : style.ink.soft
      ctx.beginPath()
      ctx.ellipse(x(v) + drift, height * v, span * (0.001 + seed * 0.004), span * 0.0011, 0.45 + seed, 0, TAU)
      ctx.fill()
    }
    ctx.restore()
    return true
  }
}
