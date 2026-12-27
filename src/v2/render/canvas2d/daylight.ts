import { CARTOGRAPHY_STYLES, resolveCartographyStyleId } from '@sceneweave/core'
import type { BoundsMm, DetailMode2D, PropV2, resolveVisuals, WorldViewV2 } from '@sceneweave/core'
import { cloudDensity, cloudOffset, cloudSize, cloudSpanMm, isWindTree, mapLight } from '@sceneweave/terrain'
import type { CrownMotion, PlanLayerCache2D } from './environment-motion.js'
import { spriteBatch } from './sprite-batch.js'

type Context = CanvasRenderingContext2D
type Rgb = readonly [number, number, number]
const DEFAULT_SHADE_RGB: Rgb = [12, 26, 39]
const skies = new WeakMap<Document, HTMLCanvasElement>()
const shadeTiles = new WeakMap<Document, Map<string, HTMLCanvasElement>>()

function hexToRgb(hex: string): Rgb {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return DEFAULT_SHADE_RGB
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

// A distant canopy can cover just a handful of pixels. Project the same
// radial stops into a transparent layer once, avoiding two canvas commands
// and a texture resample for every tree. Only an isolated layer may be filled
// this way since putImageData ignores the current clip and transform.
export function canopyShadeLayer(ctx: Context, opacity: number, rgb: Rgb = DEFAULT_SHADE_RGB) {
  const { a, b, c, d, e, f } = ctx.getTransform()
  if (b || c || a <= 0 || d <= 0) return
  const { width, height } = ctx.canvas
  const image = ctx.createImageData(width, height)
  const pixels = image.data
  const stamp = (tree: { x: number; y: number; width: number; depth: number; angle: number }) => {
    const cx = a * tree.x + e - 0.5, cy = d * tree.y + f - 0.5
    const radius = Math.max(tree.width, tree.depth) * 0.55
    const firstX = Math.max(0, Math.ceil(cx - radius * a)), lastX = Math.min(width - 1, Math.floor(cx + radius * a))
    const firstY = Math.max(0, Math.ceil(cy - radius * d)), lastY = Math.min(height - 1, Math.floor(cy + radius * d))
    const cos = Math.cos(tree.angle), sin = Math.sin(tree.angle)
    const ux = cos / (a * tree.width), uy = sin / (d * tree.width)
    const vx = -sin / (a * tree.depth), vy = cos / (d * tree.depth)
    for (let y = firstY; y <= lastY; y++) for (let x = firstX; x <= lastX; x++) {
      const u = ux * (x - cx) + uy * (y - cy), v = vx * (x - cx) + vy * (y - cy)
      const distance = Math.sqrt(u * u + v * v)
      if (distance >= 0.55) continue
      const t = Math.max(0, (distance - 0.12) / 0.43)
      const alpha = t <= 0.72 ? 0.38 - 0.11 * t / 0.72 : 0.27 * (1 - t) / 0.28
      const i = (y * width + x) * 4
      pixels[i] = rgb[0]
      pixels[i + 1] = rgb[1]
      pixels[i + 2] = rgb[2]
      pixels[i + 3] += (255 - pixels[i + 3]) * opacity * alpha
    }
  }
  return { stamp, finish: () => ctx.putImageData(image, 0, 0) }
}

function shade(ctx: Context, rgb: Rgb) {
  const [r, g, b] = rgb
  const base = ctx.createRadialGradient(0, 0, 0.12, 0, 0, 0.55)
  base.addColorStop(0, `rgba(${r},${g},${b},0.38)`)
  base.addColorStop(0.72, `rgba(${r},${g},${b},0.27)`)
  base.addColorStop(1, `rgba(${r},${g},${b},0)`)
  ctx.fillStyle = base
  ctx.fillRect(-0.56, -0.56, 1.12, 1.12)
}

function shadeTile(doc: Document, shadowHex: string, rgb: Rgb) {
  let byColor = shadeTiles.get(doc)
  if (!byColor) {
    byColor = new Map()
    shadeTiles.set(doc, byColor)
  }
  let tile = byColor.get(shadowHex)
  if (!tile) {
    tile = doc.createElement('canvas')
    tile.width = tile.height = 56
    // This small, one-off gradient is only ever a source bitmap. Avoid a
    // separate GPU raster pass when first zooming in from a dense overview.
    const ctx = tile.getContext('2d', { willReadFrequently: true })!
    ctx.setTransform(50, 0, 0, 50, 28, 28)
    shade(ctx, rgb)
    byColor.set(shadowHex, tile)
  }
  return tile
}

export function hasCloudTile(doc: Document) { return skies.has(doc) }

export function prepareCloudTile(doc: Document, samples?: Uint8Array) {
  const previous = skies.get(doc)
  if (previous) return previous
  const tile = doc.createElement('canvas')
  tile.width = tile.height = cloudSize
  // This tile is written once and then sampled on every animated frame.
  // A CPU-backed repeat pattern can force the entire destination off the GPU.
  const ctx = tile.getContext('2d')!
  const pixels = ctx.createImageData(cloudSize, cloudSize)
  const density = samples ?? cloudDensity()
  for (let i = 0; i < density.length; i++) {
    const k = i * 4
    pixels.data[k] = 29
    pixels.data[k + 1] = 45
    pixels.data[k + 2] = 75
    pixels.data[k + 3] = density[i]
  }
  ctx.putImageData(pixels, 0, 0)
  skies.set(doc, tile)
  return tile
}

/** Outdoor light is cast before room floors, grid, objects, masks and handles. */
export function daylightPainter(ctx: Context, view: WorldViewV2, props: readonly PropV2[], visible: BoundsMm,
  settings: ReturnType<typeof resolveVisuals>, pixel: number, crowns?: ReadonlyMap<PropV2, CrownMotion>, preparing = false,
  detailMode?: DetailMode2D) {
  const sun = mapLight(view.environment, settings.light)
  const styleId = resolveCartographyStyleId(view.packId, view.environment.artStyle2D)
  const shadowHex = CARTOGRAPHY_STYLES[styleId].shadow.color
  const shadowRgb = hexToRgb(shadowHex)
  const trunkFill = `rgba(${shadowRgb[0]},${shadowRgb[1]},${shadowRgb[2]},0.26)`
  const grass = view.floor.nature?.enabled === false ? undefined : view.floor.nature?.grass
  const density = settings.light.canopy / 100
  const canopyOpacity = Math.min(1, sun.opacity * density) * 0.68
  const trees = density && sun.opacity ? props.filter(isWindTree) : []
  const doc = ctx.canvas?.ownerDocument
  const cloud = settings.air.clouds && settings.light.sun && doc && (!preparing || hasCloudTile(doc))
    ? ctx.createPattern(prepareCloudTile(doc), 'repeat') : undefined
  if (!cloud && !trees.length) return
  const overview = !crowns?.size && trees.length >= 256 && trees.every(p =>
    Math.max(p.sizeMm.width, p.sizeMm.depth) * (p.scale ?? 1) <= pixel * 18)
  function shadow(prop: PropV2) {
    const { x, y } = prop.positionMm
    const scale = prop.scale ?? 1
    const height = prop.sizeMm.height * scale
    const travel = Math.min(3500, sun.length * height * 0.41)
    const width = prop.sizeMm.width * scale
    const depth = prop.sizeMm.depth * scale
    const trunk = travel > Math.max(pixel * 5, Math.min(width, depth) * 0.36) && Math.max(width, depth) > pixel * 22
      ? Math.min(width, depth, height * 0.55) : 0
    return { x: x + travel * sun.shadowX, y: y + travel * sun.shadowY, width, depth, trunk, base: prop.positionMm,
      angle: prop.rotationDeg * Math.PI / 180, phase: (prop.modelSeed ?? 0) + x * 0.0013 + y * 0.0007,
      offset: crowns?.get(prop) }
  }
  const shadows = overview ? [] : trees.map(shadow)
  // Moving clouds must not rebuild a whole forest of radial gradients every frame.
  const live = shadows.filter(s => s.offset)
  const still = shadows.filter(s => !s.offset)
  const moving = !!(cloud && settings.air.drift) || live.length > 0
  const draw = (time: number, target = ctx) => {
    target.save()
    if (cloud) {
      const shift = cloudOffset(grass?.windAngleDeg, settings, time)
      const span = cloudSpanMm
      const ox = shift.x + span * Math.floor((visible.x - shift.x) / span)
      const oy = shift.y + span * Math.floor((visible.y - shift.y) / span)
      target.globalAlpha = settings.air.clouds * 0.0032 * Math.min(1, settings.light.sun / 100)
      target.translate(ox, oy)
      target.scale(span / cloudSize, span / cloudSize)
      target.fillStyle = cloud
      target.fillRect(0, 0, (visible.width / span + 1) * cloudSize, (visible.height / span + 1) * cloudSize)
    }
    target.restore()
    project(target, live, time)
  }
  function project(ctx: Context, trees: typeof shadows, time: number) {
    for (const tree of trees) {
      const { x, y, width, depth, phase, trunk, base } = tree
      const shift = tree.offset?.(time)
      const cx = x + (shift?.x ?? 0), cy = y + (shift?.y ?? 0)
      ctx.save()
      ctx.globalAlpha = canopyOpacity
      if (trunk) {
        // The trunk stays rooted as wind displaces the crown and the ends of the branches.
        const dx = cx - base.x, dy = cy - base.y
        const nx = -sun.shadowY * trunk, ny = sun.shadowX * trunk
        const fork = 0.40 + Math.sin(phase) * 0.09
        ctx.fillStyle = trunkFill
        ctx.beginPath()
        ctx.moveTo(base.x + nx * 0.055, base.y + ny * 0.055)
        ctx.lineTo(base.x + dx * fork + nx * 0.04, base.y + dy * fork + ny * 0.04)
        ctx.lineTo(cx + nx * 0.25, cy + ny * 0.25)
        ctx.lineTo(base.x + dx * (fork + 0.13), base.y + dy * (fork + 0.13))
        ctx.lineTo(cx - nx * 0.25, cy - ny * 0.25)
        ctx.lineTo(base.x + dx * fork - nx * 0.04, base.y + dy * fork - ny * 0.04)
        ctx.lineTo(base.x - nx * 0.055, base.y - ny * 0.055)
        ctx.closePath()
        ctx.fill()
      }
      ctx.translate(cx, cy)
      ctx.rotate(tree.angle)
      ctx.scale(width, depth)
      if (Math.max(width, depth) <= pixel * 22 && ctx.canvas?.ownerDocument) {
        ctx.drawImage(shadeTile(ctx.canvas.ownerDocument, shadowHex, shadowRgb), -0.56, -0.56, 1.12, 1.12)
      } else shade(ctx, shadowRgb)
      if (detailMode !== 'sketch' && density < 1 && width > pixel * 18) {
        ctx.globalAlpha *= (1 - density) * 0.65
        ctx.fillStyle = '#efefb4'
        ctx.beginPath()
        for (let j = 0; j < 23; j++) {
          const a = j * 2.4 + phase * 0.31
          const radius = 0.066 + Math.sqrt(j / 24) * 0.33
          const flutter = shift ? Math.cos(a * 3) / width : 0
          const px = Math.cos(a) * radius + flutter * (shift?.x ?? 0)
          const py = Math.sin(a) * radius + flutter * (shift?.y ?? 0)
          ctx.moveTo(px, py)
          ctx.ellipse(px, py, 0.021 + 0.015 * Math.sin(a * 5), 0.017, a, 0, 2 * Math.PI)
        }
        ctx.fill()
      }
      ctx.restore()
    }
  }
  return { moving, draw, drawStill: (cache?: PlanLayerCache2D['shadows']) => {
    if (!overview) return project(ctx, still, 0)
    if (!cache || !ctx.canvas.ownerDocument) return project(ctx, trees.map(shadow), 0)
    cache.draw(ctx, [view.audience, trees, sun, density, shadowHex], target => {
      const opacity = canopyOpacity
      const layer = target !== ctx && trees.length >= 2048 && pixel * Math.max(target.getTransform().a, target.getTransform().d) <= 2
        ? canopyShadeLayer(target, opacity, shadowRgb) : undefined
      if (layer) {
        for (const tree of trees) layer.stamp(shadow(tree))
        layer.finish()
        return
      }
      const tile = shadeTile(ctx.canvas.ownerDocument, shadowHex, shadowRgb)
      target.save()
      target.globalAlpha = opacity
      const paint = spriteBatch(target)
      for (const prop of trees) {
        const s = shadow(prop)
        paint(tile, s.x, s.y, s.width, s.depth, s.angle)
      }
      target.restore()
    }, view.boundsMm)
  } }
}
