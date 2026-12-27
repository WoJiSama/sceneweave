import { CARTOGRAPHY_STYLES, cartographyHash, HERO_SPRITE_CATEGORIES } from '@sceneweave/core'
import type { CartographyStyleId, CartographyStyleRecipe, PropCategory } from '@sceneweave/core'

export interface IllustratedPropSpriteRequest {
  readonly category: PropCategory
  readonly styleId: CartographyStyleId
  readonly packId: string
  readonly seed: number
  readonly aged?: boolean
  readonly tint?: string | null
  readonly aspectRatio?: number
}

type Context = CanvasRenderingContext2D
type Rng = () => number
type Pt = readonly [number, number]

const TAU = Math.PI * 2
const MAX_SPRITE_PX = 256
const MAX_CACHE_ENTRIES = 320

const ORGANIC_VARIANT_CATEGORIES: ReadonlySet<PropCategory> = new Set([
  'broadleaf-tree',
  'pine-tree',
  'willow-tree',
  'dead-tree',
  'shrub',
  'fern',
  'grass-tuft',
  'flower-patch',
  'boulder',
  'rubble-pile',
  'fallen-log',
])

const ELONGATED_CATEGORIES: ReadonlySet<PropCategory> = new Set([
  'trestle-table',
  'watch-table',
  'counter-kitchen',
  'wooden-bench',
  'stone-bench',
  'bed',
  'bedroll',
  'tent',
  'market-stall',
  'handcart',
  'wooden-fence',
  'bridge-rail',
  'hay-bale',
  'fallen-log',
  'stove-masonry',
  'forge',
  'tool-rack',
  'notice-board',
  'trail-sign',
])

const ASPECT_BUCKETS = [0.5, 1.0, 1.5, 2.0, 3.0] as const

const customSprites = new Map<string, HTMLImageElement | HTMLCanvasElement>()
const spriteCaches = new WeakMap<Document, Map<string, HTMLCanvasElement>>()

function customSpriteKey(styleId: CartographyStyleId, category: PropCategory, variant: number): string {
  return `${styleId}:${category}:${Math.max(0, Math.trunc(variant))}`
}

function resolveVariant(category: PropCategory, seed: number): number {
  const count = ORGANIC_VARIANT_CATEGORIES.has(category) ? 4 : 2
  const normalized = Number.isFinite(seed) ? Math.trunc(seed) : 0
  return cartographyHash(normalized) % count
}

function quantizeAspectRatio(category: PropCategory, aspectRatio?: number): number {
  if (!ELONGATED_CATEGORIES.has(category) || aspectRatio === undefined || !Number.isFinite(aspectRatio) || aspectRatio <= 0) {
    return 1.0
  }
  const clamped = Math.max(0.4, Math.min(3.2, aspectRatio))
  let best: number = ASPECT_BUCKETS[0]
  let bestDist = Math.abs(clamped - best)
  for (let i = 1; i < ASPECT_BUCKETS.length; i++) {
    const dist = Math.abs(clamped - ASPECT_BUCKETS[i])
    if (dist < bestDist) {
      bestDist = dist
      best = ASPECT_BUCKETS[i]
    }
  }
  return best
}

function sanitizeHexTint(tint?: string | null): string | undefined {
  if (!tint) return undefined
  const trimmed = tint.trim()
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase()
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    const [, r, g, b] = trimmed.toLowerCase()
    return `#${r}${r}${g}${g}${b}${b}`
  }
  return undefined
}

/** Optional external raster override registry for future hand-painted PNG stamps. */
export function registerCustomCartographySprite(
  styleId: CartographyStyleId,
  category: PropCategory,
  variant: number,
  image: HTMLImageElement | HTMLCanvasElement,
): void {
  customSprites.set(customSpriteKey(styleId, category, variant), image)
}

/** Return true if a bespoke high-DPI illustrated sprite master exists for this prop & style. */
export function hasIllustratedPropSprite(category: PropCategory, styleId: CartographyStyleId): boolean {
  return styleId !== 'line-art' && HERO_SPRITE_CATEGORIES.has(category)
}

/**
 * Retrieve (and lazily bake/cache) a crisp 256×256 illustrated 2D sprite master for a hero prop.
 * Returns undefined if unavailable (e.g. headless Node without Document or unsupported category).
 */
export function getIllustratedPropSprite(
  doc: Document | undefined | null,
  req: IllustratedPropSpriteRequest,
): HTMLCanvasElement | HTMLImageElement | undefined {
  if (!doc || req.styleId === 'line-art' || !HERO_SPRITE_CATEGORIES.has(req.category)) {
    return undefined
  }
  const variant = resolveVariant(req.category, req.seed)
  const custom = customSprites.get(customSpriteKey(req.styleId, req.category, variant))
  if (custom) return custom

  const aspect = quantizeAspectRatio(req.category, req.aspectRatio)
  const effectiveTint = req.styleId === 'pen-parchment' ? undefined : sanitizeHexTint(req.tint)
  const aged = !!req.aged
  const key = `${req.styleId}|${req.category}|${variant}|${aspect.toFixed(1)}|${aged ? '1' : '0'}|${effectiveTint ?? ''}`

  let cache = spriteCaches.get(doc)
  if (!cache) {
    cache = new Map()
    spriteCaches.set(doc, cache)
  }
  const existing = cache.get(key)
  if (existing) return existing

  const width = aspect >= 1 ? MAX_SPRITE_PX : Math.max(64, Math.round(MAX_SPRITE_PX * aspect))
  const height = aspect >= 1 ? Math.max(64, Math.round(MAX_SPRITE_PX / aspect)) : MAX_SPRITE_PX
  const canvas = doc.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return undefined

  const recipe = CARTOGRAPHY_STYLES[req.styleId]
  const rng = createRng(cartographyHash(`${req.styleId}:${req.category}:${variant}:${aspect.toFixed(1)}`))
  bakeSprite(ctx, width, height, req.category, recipe, variant, aged, effectiveTint, rng)

  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, canvas)
  return canvas
}

// ---------------------------------------------------------------------------
// Deterministic RNG & Color Utilities
// ---------------------------------------------------------------------------

function createRng(initialSeed: number): Rng {
  let state = (initialSeed | 0) || 0x6d2b79f5
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function parseHex(hex: string): readonly [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex
  if (clean.length === 3) {
    return [
      Number.parseInt(clean[0] + clean[0], 16) || 0,
      Number.parseInt(clean[1] + clean[1], 16) || 0,
      Number.parseInt(clean[2] + clean[2], 16) || 0,
    ]
  }
  const value = Number.parseInt(clean.slice(0, 6), 16)
  if (!Number.isFinite(value)) return [128, 128, 128]
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`
}

function mixColor(a: string, b: string, t: number): string {
  const [ar, ag, ab] = parseHex(a)
  const [br, bg, bb] = parseHex(b)
  const w = Math.max(0, Math.min(1, t))
  return toHex(ar + (br - ar) * w, ag + (bg - ag) * w, ab + (bb - ab) * w)
}

function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = parseHex(hex)
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`
}

function darken(hex: string, amount: number): string {
  return mixColor(hex, '#18120d', amount)
}

function lighten(hex: string, amount: number): string {
  return mixColor(hex, '#fffaf0', amount)
}

interface ResolvedPalette {
  readonly recipe: CartographyStyleRecipe
  readonly isPen: boolean
  readonly isStorybook: boolean
  readonly isMedieval: boolean
  readonly ink: string
  readonly softInk: string
  readonly highlight: string
  readonly wobble: number
  readonly doublePass: number
  readonly wood: string
  readonly lightWood: string
  readonly woodShadow: string
  readonly stone: string
  readonly stoneHighlight: string
  readonly stoneShadow: string
  readonly metal: string
  readonly metalHighlight: string
  readonly fabricPrimary: string
  readonly fabricSecondary: string
  readonly ember: string
  readonly paper: string
  readonly foliage: (key: keyof CartographyStyleRecipe['foliage']) => readonly [string, string, string]
}

function buildPalette(recipe: CartographyStyleRecipe, aged: boolean, tint?: string): ResolvedPalette {
  const age = (hex: string) => aged ? mixColor(hex, recipe.paper.agedBase, 0.16) : hex
  const applyTint = (hex: string, weight = 0.56) => tint ? mixColor(hex, tint, weight) : hex
  const isPen = recipe.id === 'pen-parchment'
  const isStorybook = recipe.id === 'cartoon-storybook'
  const isMedieval = recipe.id === 'medieval-illustrated'
  const p = recipe.prop
  return {
    recipe,
    isPen,
    isStorybook,
    isMedieval,
    ink: recipe.ink.primary,
    softInk: recipe.ink.soft,
    highlight: recipe.ink.highlight,
    wobble: recipe.ink.wobbleStrength,
    doublePass: recipe.ink.doublePassAlpha,
    wood: age(p.wood),
    lightWood: age(p.lightWood),
    woodShadow: age(p.woodShadow),
    stone: age(p.stone),
    stoneHighlight: age(p.stoneHighlight),
    stoneShadow: age(darken(p.stone, isPen ? 0.24 : 0.30)),
    metal: age(p.metal),
    metalHighlight: age(lighten(p.metal, 0.34)),
    fabricPrimary: age(applyTint(p.fabricPrimary, 0.62)),
    fabricSecondary: age(p.fabricSecondary),
    ember: p.ember,
    paper: age(p.paper),
    foliage: key => {
      const [s, m, h] = recipe.foliage[key]
      if (!tint || isPen) return [age(s), age(m), age(h)]
      const w = key === 'flower-patch' ? 0.68 : 0.34
      return [age(mixColor(s, darken(tint, 0.22), w)), age(mixColor(m, tint, w)), age(mixColor(h, lighten(tint, 0.22), w))]
    },
  }
}

// ---------------------------------------------------------------------------
// Hand-Inked Vector Primitives (Quadratic-only, zero bezierCurveTo)
// ---------------------------------------------------------------------------

function tracePolygon(ctx: Context, pts: readonly Pt[], closed = true): void {
  if (!pts.length) return
  ctx.moveTo(pts[0][0], pts[0][1])
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
  if (closed) ctx.closePath()
}

function traceSmoothClosed(ctx: Context, pts: readonly Pt[]): void {
  const n = pts.length
  if (n < 3) {
    tracePolygon(ctx, pts, true)
    return
  }
  const last = pts[n - 1]
  const first = pts[0]
  ctx.moveTo((last[0] + first[0]) * 0.5, (last[1] + first[1]) * 0.5)
  for (let i = 0; i < n; i++) {
    const curr = pts[i]
    const next = pts[(i + 1) % n]
    ctx.quadraticCurveTo(curr[0], curr[1], (curr[0] + next[0]) * 0.5, (curr[1] + next[1]) * 0.5)
  }
  ctx.closePath()
}

function wobblePolyline(pts: readonly Pt[], amp: number, stepsPerEdge: number, closed: boolean, rng: Rng): Pt[] {
  if (amp <= 0.05 || pts.length < 2) return [...pts]
  const out: Pt[] = []
  const count = closed ? pts.length : pts.length - 1
  for (let i = 0; i < count; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const len = Math.hypot(dx, dy) || 1
    const nx = -dy / len
    const ny = dx / len
    out.push(a)
    for (let s = 1; s < stepsPerEdge; s++) {
      const t = s / stepsPerEdge
      const jitter = (rng() - 0.5) * 2 * amp
      out.push([a[0] + dx * t + nx * jitter, a[1] + dy * t + ny * jitter])
    }
  }
  if (!closed) out.push(pts[pts.length - 1])
  return out
}

function strokeInked(
  ctx: Context,
  trace: () => void,
  pal: ResolvedPalette,
  width: number,
  rng: Rng,
  color = pal.ink,
): void {
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.beginPath()
  trace()
  ctx.stroke()
  if (pal.doublePass > 0.02) {
    ctx.save()
    ctx.globalAlpha *= pal.doublePass
    const dx = (rng() - 0.5) * 1.9 * pal.wobble
    const dy = (rng() - 0.5) * 1.9 * pal.wobble
    ctx.translate(dx, dy)
    ctx.lineWidth = Math.max(0.8, width * 0.58)
    ctx.beginPath()
    trace()
    ctx.stroke()
    ctx.restore()
  }
}

function fillAndInk(
  ctx: Context,
  trace: () => void,
  fill: string | CanvasGradient,
  pal: ResolvedPalette,
  width: number,
  rng: Rng,
  strokeColor = pal.ink,
): void {
  ctx.beginPath()
  trace()
  ctx.fillStyle = fill
  ctx.fill()
  strokeInked(ctx, trace, pal, width, rng, strokeColor)
}

function drawLine(ctx: Context, x0: number, y0: number, x1: number, y1: number, color: string, width: number, alpha = 1): void {
  ctx.save()
  ctx.globalAlpha *= alpha
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  ctx.lineTo(x1, y1)
  ctx.stroke()
  ctx.restore()
}

function drawWobbledLine(
  ctx: Context,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  width: number,
  wobbleAmp: number,
  rng: Rng,
  alpha = 1,
): void {
  const mx = (x0 + x1) * 0.5 + (rng() - 0.5) * wobbleAmp
  const my = (y0 + y1) * 0.5 + (rng() - 0.5) * wobbleAmp
  ctx.save()
  ctx.globalAlpha *= alpha
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  ctx.quadraticCurveTo(mx, my, x1, y1)
  ctx.stroke()
  ctx.restore()
}

function fillCircle(ctx: Context, x: number, y: number, r: number, color: string, alpha = 1): void {
  ctx.save()
  ctx.globalAlpha *= alpha
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.arc(x, y, Math.max(0.5, r), 0, TAU)
  ctx.fill()
  ctx.restore()
}

function paintWash(
  ctx: Context,
  cx: number,
  cy: number,
  r: number,
  innerHex: string,
  innerAlpha: number,
  outerAlpha = 0,
): void {
  const grad = ctx.createRadialGradient(cx, cy, r * 0.08, cx, cy, Math.max(1, r))
  grad.addColorStop(0, withAlpha(innerHex, innerAlpha))
  grad.addColorStop(1, withAlpha(innerHex, outerAlpha))
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.arc(cx, cy, Math.max(1, r), 0, TAU)
  ctx.fill()
}

function drawGroundAO(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, strength = 0.14): void {
  ctx.save()
  const maxR = Math.max(rx, ry)
  ctx.scale(rx / maxR, ry / maxR)
  paintWash(ctx, maxR * 0.06, maxR * 0.07, maxR * 1.03, pal.ink, strength, 0)
  ctx.restore()
}

function drawHatchBlock(
  ctx: Context,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  angleRad: number,
  spacing: number,
  color: string,
  width: number,
  alpha: number,
  rng: Rng,
): void {
  const span = Math.hypot(rx, ry)
  const cos = Math.cos(angleRad)
  const sin = Math.sin(angleRad)
  ctx.save()
  ctx.globalAlpha *= alpha
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.lineCap = 'round'
  for (let d = -span; d <= span; d += spacing) {
    const px = cx - sin * d
    const py = cy + cos * d
    const jitter = (rng() - 0.5) * spacing * 0.32
    ctx.beginPath()
    ctx.moveTo(px - cos * span, py - sin * span)
    ctx.quadraticCurveTo(px + sin * jitter, py - cos * jitter, px + cos * span, py + sin * span)
    ctx.stroke()
  }
  ctx.restore()
}

function drawStippleArc(
  ctx: Context,
  cx: number,
  cy: number,
  rMin: number,
  rMax: number,
  startAng: number,
  endAng: number,
  count: number,
  color: string,
  alpha: number,
  dotSize: number,
  rng: Rng,
): void {
  ctx.save()
  ctx.fillStyle = color
  ctx.globalAlpha *= alpha
  for (let i = 0; i < count; i++) {
    const a = startAng + rng() * (endAng - startAng)
    const r = rMin + Math.sqrt(rng()) * (rMax - rMin)
    const size = dotSize * (0.65 + rng() * 0.75)
    ctx.beginPath()
    ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, size, 0, TAU)
    ctx.fill()
  }
  ctx.restore()
}

function makeRoundedBoxPts(x: number, y: number, w: number, h: number, pal: ResolvedPalette, rng: Rng): Pt[] {
  const raw: Pt[] = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
  return wobblePolyline(raw, 1.35 * pal.wobble, 3, true, rng)
}

function drawWoodPlanks(
  ctx: Context,
  x: number,
  y: number,
  w: number,
  h: number,
  planks: number,
  pal: ResolvedPalette,
  inkW: number,
  rng: Rng,
  horizontal = true,
): void {
  const grad = ctx.createLinearGradient(x, y, x + w * 0.5, y + h)
  grad.addColorStop(0, pal.lightWood)
  grad.addColorStop(0.55, pal.wood)
  grad.addColorStop(1, pal.isPen ? mixColor(pal.wood, pal.woodShadow, 0.45) : pal.woodShadow)

  const outline = makeRoundedBoxPts(x, y, w, h, pal, rng)
  ctx.save()
  ctx.beginPath()
  tracePolygon(ctx, outline, true)
  ctx.fillStyle = grad
  ctx.fill()
  ctx.clip()

  const step = (horizontal ? h : w) / planks
  for (let i = 0; i < planks; i++) {
    const shadeShift = (rng() - 0.5) * 0.16
    ctx.fillStyle = shadeShift >= 0 ? withAlpha(pal.lightWood, shadeShift) : withAlpha(pal.woodShadow, -shadeShift)
    if (horizontal) ctx.fillRect(x, y + i * step, w, step)
    else ctx.fillRect(x + i * step, y, step, h)

    if (i > 0) {
      if (horizontal) {
        const py = y + i * step
        drawWobbledLine(ctx, x + 2, py, x + w - 2, py, pal.ink, inkW * 0.56, 1.1 * pal.wobble, rng, 0.72)
        drawLine(ctx, x + 3, py + inkW * 0.55, x + w - 3, py + inkW * 0.55, pal.highlight, inkW * 0.35, pal.isPen ? 0.25 : 0.32)
      } else {
        const px = x + i * step
        drawWobbledLine(ctx, px, y + 2, px, y + h - 2, pal.ink, inkW * 0.56, 1.1 * pal.wobble, rng, 0.72)
        drawLine(ctx, px + inkW * 0.55, y + 3, px + inkW * 0.55, y + h - 3, pal.highlight, inkW * 0.35, pal.isPen ? 0.25 : 0.32)
      }
    }
    // Organic wood grain lines
    const grains = pal.isPen ? 2 : 3
    for (let g = 0; g < grains; g++) {
      if (horizontal) {
        const gy = y + (i + 0.22 + rng() * 0.56) * step
        const gx0 = x + w * (0.06 + rng() * 0.28)
        const gx1 = gx0 + w * (0.28 + rng() * 0.38)
        drawWobbledLine(ctx, gx0, gy, Math.min(x + w - 4, gx1), gy, pal.woodShadow, inkW * 0.38, 2.2, rng, pal.isPen ? 0.42 : 0.34)
      } else {
        const gx = x + (i + 0.22 + rng() * 0.56) * step
        const gy0 = y + h * (0.06 + rng() * 0.28)
        const gy1 = gy0 + h * (0.28 + rng() * 0.38)
        drawWobbledLine(ctx, gx, gy0, gx, Math.min(y + h - 4, gy1), pal.woodShadow, inkW * 0.38, 2.2, rng, pal.isPen ? 0.42 : 0.34)
      }
    }
  }
  // Sunlit top-left inner bevel + shaded bottom-right rim
  drawLine(ctx, x + 3, y + 3, x + w - 3, y + 3, pal.highlight, inkW * 0.75, pal.isPen ? 0.34 : 0.42)
  drawLine(ctx, x + 3, y + 3, x + 3, y + h - 3, pal.highlight, inkW * 0.65, pal.isPen ? 0.28 : 0.34)
  drawLine(ctx, x + 3, y + h - 3, x + w - 3, y + h - 3, pal.woodShadow, inkW * 0.9, 0.48)
  if (pal.isPen) {
    drawHatchBlock(ctx, x + w * 0.74, y + h * 0.78, w * 0.36, h * 0.3, -Math.PI * 0.22, 6.2, pal.softInk, 0.95, 0.24, rng)
  }
  ctx.restore()
  strokeInked(ctx, () => tracePolygon(ctx, outline, true), pal, inkW, rng)
}

// ---------------------------------------------------------------------------
// A. Trees, Foliage & Geology (4 seeded organic variants each)
// ---------------------------------------------------------------------------

function makeCauliflowerRing(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  lobeCount: number,
  crinkleDepth: number,
  rng: Rng,
  eccentricityAngle = 0,
): Pt[] {
  const pts: Pt[] = []
  const samples = lobeCount * 3
  const phase = rng() * TAU
  const lobeAmp: number[] = []
  for (let i = 0; i < lobeCount; i++) lobeAmp.push(0.84 + rng() * 0.30)
  for (let i = 0; i < samples; i++) {
    const t = i / samples
    const ang = t * TAU
    const lobePos = t * lobeCount
    const lobeIdx = Math.floor(lobePos) % lobeCount
    const frac = lobePos - Math.floor(lobePos)
    const bump = Math.sin(frac * Math.PI)
    const valley = Math.pow(bump, 0.58)
    const macro = 1 + 0.09 * Math.cos(2 * (ang - eccentricityAngle)) + 0.06 * Math.sin(3 * ang + phase)
    const rFactor = macro * lobeAmp[lobeIdx] * (1 - crinkleDepth + crinkleDepth * valley)
    pts.push([cx + Math.cos(ang) * rx * rFactor, cy + Math.sin(ang) * ry * rFactor])
  }
  return pts
}

function paintBroadleafTree(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const [shadow, mid, light] = pal.foliage('broadleaf-tree')
  const inkW = pal.isStorybook ? 3.2 : 2.8
  const r = Math.min(rx, ry) * 0.95
  drawGroundAO(ctx, r * 0.96, r * 0.96, pal, 0.16)

  // Four genuinely distinct silhouettes (sprawling oak, twin-lobe beech, gnarled elm, asymmetric orchard)
  const configs = [
    { lobes: 15, crinkle: 0.21, sx: 1.00, sy: 0.94, rot: 0.25, subCount: 4 },
    { lobes: 13, crinkle: 0.25, sx: 1.05, sy: 0.87, rot: -0.55, subCount: 5 },
    { lobes: 17, crinkle: 0.19, sx: 0.92, sy: 1.02, rot: 0.85, subCount: 4 },
    { lobes: 12, crinkle: 0.27, sx: 0.98, sy: 0.95, rot: -1.15, subCount: 3 },
  ] as const
  const cfg = configs[variant % 4]
  const outerPts = makeCauliflowerRing(0, 0, r * cfg.sx, r * cfg.sy, cfg.lobes, cfg.crinkle, rng, cfg.rot)

  ctx.save()
  ctx.beginPath()
  traceSmoothClosed(ctx, outerPts)
  ctx.fillStyle = mid
  ctx.fill()
  ctx.clip()

  // Directional sunlit top-left wash & cool lower-right crescent shade
  paintWash(ctx, -r * 0.28, -r * 0.28, r * 1.12, light, pal.isPen ? 0.82 : 0.78, 0)
  ctx.save()
  ctx.beginPath()
  ctx.arc(r * 0.26, r * 0.28, r * 0.96, 0, TAU)
  ctx.fillStyle = withAlpha(shadow, pal.isPen ? 0.45 : pal.isStorybook ? 0.50 : 0.62)
  ctx.fill()
  ctx.restore()

  // Layered interior cauliflower crown puffs for rich volumetric relief
  const subClusters: readonly [number, number, number, boolean][] = [
    [-0.30, -0.26, 0.48, true],
    [0.24, -0.30, 0.42, true],
    [-0.32, 0.22, 0.40, false],
    [0.26, 0.24, 0.44, false],
    [-0.04, -0.04, 0.46, true],
  ]
  for (let i = 0; i < cfg.subCount; i++) {
    const [ox, oy, sr, isLit] = subClusters[i]
    const cx = ox * r + (rng() - 0.5) * r * 0.12
    const cy = oy * r + (rng() - 0.5) * r * 0.12
    const subPts = makeCauliflowerRing(cx, cy, r * sr, r * sr * 0.94, 8, 0.22, rng, rng() * Math.PI)
    ctx.beginPath()
    traceSmoothClosed(ctx, subPts)
    ctx.fillStyle = isLit
      ? (pal.isPen ? mixColor(mid, light, 0.55) : mixColor(mid, light, 0.48))
      : withAlpha(shadow, pal.isPen ? 0.32 : 0.46)
    ctx.fill()
    // Inner foliage contour crease arc (shaded lower-right side of each sub-lobe)
    ctx.save()
    ctx.strokeStyle = withAlpha(pal.ink, pal.isPen ? 0.48 : pal.isStorybook ? 0.34 : 0.42)
    ctx.lineWidth = pal.isStorybook ? 1.8 : 1.5
    ctx.lineCap = 'round'
    ctx.beginPath()
    const aStart = -0.15 + rng() * 0.35
    const aEnd = aStart + Math.PI * (0.62 + rng() * 0.25)
    ctx.arc(cx, cy, r * sr * 0.78, aStart, aEnd)
    ctx.stroke()
    ctx.restore()
  }

  // Interior recessed branch twigs peeking through crown crevices
  ctx.save()
  ctx.strokeStyle = withAlpha(pal.softInk, pal.isPen ? 0.52 : 0.38)
  ctx.lineWidth = 1.6
  ctx.lineCap = 'round'
  for (let b = 0; b < 3; b++) {
    const ba = (b / 3) * TAU + rng() * 0.7
    const bx = Math.cos(ba) * r * 0.14
    const by = Math.sin(ba) * r * 0.14
    const tx = bx + Math.cos(ba + 0.2) * r * 0.26
    const ty = by + Math.sin(ba + 0.2) * r * 0.26
    ctx.beginPath()
    ctx.moveTo(bx, by)
    ctx.quadraticCurveTo((bx + tx) * 0.5 + 4, (by + ty) * 0.5 - 3, tx, ty)
    ctx.moveTo((bx + tx) * 0.55, (by + ty) * 0.55)
    ctx.lineTo(tx + Math.cos(ba - 0.65) * r * 0.12, ty + Math.sin(ba - 0.65) * r * 0.12)
    ctx.stroke()
  }
  ctx.restore()

  // Style-specific artistic finish
  if (pal.isPen) {
    // Hand-inked crescent hatching + fine cross-hatching + cartographic stipple dots on shadow side
    ctx.save()
    ctx.beginPath()
    ctx.arc(r * 0.24, r * 0.24, r * 0.86, -0.35, Math.PI * 0.88)
    ctx.lineTo(r * 0.1, r * 0.1)
    ctx.closePath()
    ctx.clip()
    drawHatchBlock(ctx, r * 0.25, r * 0.28, r * 0.75, r * 0.75, -Math.PI * 0.24, 5.4, pal.ink, 1.05, 0.42, rng)
    drawHatchBlock(ctx, r * 0.38, r * 0.38, r * 0.55, r * 0.55, Math.PI * 0.22, 7.2, pal.softInk, 0.9, 0.28, rng)
    ctx.restore()
    drawStippleArc(ctx, 0, 0, r * 0.28, r * 0.88, -0.25, Math.PI * 0.82, 46, pal.ink, 0.48, 1.35, rng)
    // Crisp top-left crown highlight arcs
    for (let h = 0; h < 4; h++) {
      const ha = Math.PI + 0.25 + h * 0.34
      ctx.save()
      ctx.strokeStyle = withAlpha(pal.highlight, 0.72)
      ctx.lineWidth = 2.0
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.arc(0, 0, r * (0.46 + (h % 2) * 0.2), ha, ha + 0.34)
      ctx.stroke()
      ctx.restore()
    }
  } else if (pal.isMedieval) {
    // Painterly leaf-cluster dabs (sunlit top-left + deep shaded lower-right)
    for (let d = 0; d < 28; d++) {
      const a = rng() * TAU
      const dist = Math.sqrt(rng()) * r * 0.82
      const dx = Math.cos(a) * dist
      const dy = Math.sin(a) * dist
      const lit = (dx + dy) < 0
      fillCircle(ctx, dx, dy, 4.5 + rng() * 6.5, lit ? light : shadow, lit ? 0.52 : 0.42)
    }
    drawStippleArc(ctx, 0, 0, r * 0.35, r * 0.88, -0.1, Math.PI * 0.78, 28, pal.ink, 0.26, 1.4, rng)
  } else {
    // Cartoon-storybook fluffy blossom/cloud highlights & playful petal speckles
    for (let h = 0; h < 6; h++) {
      const ha = Math.PI * 0.82 + h * 0.24
      const hr = r * (0.36 + (h % 3) * 0.16)
      fillCircle(ctx, Math.cos(ha) * hr, Math.sin(ha) * hr, r * (0.14 + (h % 2) * 0.05), light, 0.72)
    }
    for (let p = 0; p < 14; p++) {
      const a = rng() * TAU
      const dist = r * (0.15 + rng() * 0.68)
      fillCircle(ctx, Math.cos(a) * dist, Math.sin(a) * dist, 2.2 + rng() * 2.2, pal.highlight, 0.65)
    }
  }
  ctx.restore()

  // Bold hand-inked cauliflower outer outline
  strokeInked(ctx, () => traceSmoothClosed(ctx, outerPts), pal, inkW, rng)

  // Tiny perimeter foliage sprigs / hand-inked stipple tufts
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TAU + rng() * 0.45
    const dist = r * (0.94 + rng() * 0.08)
    const lx = Math.cos(a) * dist * cfg.sx
    const ly = Math.sin(a) * dist * cfg.sy
    fillCircle(ctx, lx, ly, 2.1 + rng() * 1.6, i % 2 === 0 ? mid : pal.ink, pal.isPen ? 0.65 : 0.75)
  }
}

function makeOrganicConiferRing(
  cx: number,
  cy: number,
  radius: number,
  boughs: number,
  phase: number,
  rng: Rng,
): Pt[] {
  // Organic feathery conifer silhouette: asymmetric clustered needle plumes rather than rigid star spikes
  const pts: Pt[] = []
  for (let i = 0; i < boughs; i++) {
    const baseA = phase + (i / boughs) * TAU + (rng() - 0.5) * 0.14
    const step = TAU / boughs
    const reach = radius * (0.82 + rng() * 0.22)
    const valley = radius * (0.58 + rng() * 0.12)
    // Left sub-tuft shoulder, main plume tip, right sub-tuft shoulder, indented bough cleft
    const subA0 = baseA - step * 0.24
    const subA1 = baseA + step * 0.24
    const cleftA = baseA + step * 0.5
    pts.push([cx + Math.cos(subA0) * reach * (0.84 + rng() * 0.08), cy + Math.sin(subA0) * reach * (0.84 + rng() * 0.08)])
    pts.push([cx + Math.cos(baseA) * reach, cy + Math.sin(baseA) * reach])
    pts.push([cx + Math.cos(subA1) * reach * (0.82 + rng() * 0.09), cy + Math.sin(subA1) * reach * (0.82 + rng() * 0.09)])
    pts.push([cx + Math.cos(cleftA) * valley, cy + Math.sin(cleftA) * valley])
  }
  return pts
}

function paintPineTree(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const [shadow, mid, light] = pal.foliage('pine-tree')
  const r = Math.min(rx, ry) * 0.96
  const inkW = pal.isStorybook ? 2.6 : 2.15
  drawGroundAO(ctx, r * 0.92, r * 0.92, pal, 0.17)

  const variants = [
    { boughs: 9, ox: 0.0, oy: 0.0 },
    { boughs: 11, ox: -0.03, oy: -0.02 },
    { boughs: 8, ox: 0.035, oy: -0.025 },
    { boughs: 10, ox: -0.02, oy: 0.03 },
  ] as const
  const cfg = variants[variant % 4]
  const tiers = [
    { scale: 0.96, shift: 0.00, fill: pal.isPen ? mid : shadow, boughs: cfg.boughs, outlineAlpha: 1 },
    { scale: 0.69, shift: -0.045, fill: mid, boughs: Math.max(7, cfg.boughs - 1), outlineAlpha: 0.82 },
    { scale: 0.40, shift: -0.08, fill: light, boughs: Math.max(6, cfg.boughs - 3), outlineAlpha: 0.72 },
  ] as const

  for (let t = 0; t < tiers.length; t++) {
    const tier = tiers[t]
    const cx = (cfg.ox + tier.shift) * r
    const cy = (cfg.oy + tier.shift) * r
    const tr = r * tier.scale
    const pts = makeOrganicConiferRing(cx, cy, tr, tier.boughs, t * 0.61 + variant * 0.83, rng)

    ctx.save()
    ctx.beginPath()
    traceSmoothClosed(ctx, pts)
    ctx.fillStyle = tier.fill
    ctx.fill()
    ctx.clip()

    // Soft sunlit top-left crown & cool-dark lower-right foliage depth
    paintWash(ctx, cx - tr * 0.32, cy - tr * 0.34, tr * 1.08, light, t === 2 ? 0.72 : 0.52, 0)
    paintWash(ctx, cx + tr * 0.36, cy + tr * 0.36, tr * 0.96, darken(shadow, pal.isPen ? 0.16 : 0.24), pal.isPen ? 0.40 : 0.46, 0)

    // Delicate organic needle-tuft branch strokes (not rigid spokes)
    for (let i = 1; i < pts.length; i += 4) {
      const tip = pts[i]
      const dx = tip[0] - cx
      const dy = tip[1] - cy
      const lit = dx + dy < 0
      const len = Math.hypot(dx, dy) || 1
      const nx = -dy / len
      const ny = dx / len
      drawLine(
        ctx,
        cx + dx * 0.26,
        cy + dy * 0.26,
        cx + dx * 0.84,
        cy + dy * 0.84,
        lit ? (pal.isPen ? pal.softInk : pal.highlight) : pal.ink,
        lit ? 1.1 : 1.25,
        lit ? (pal.isPen ? 0.26 : 0.34) : 0.36,
      )
      // Tiny feathered side needle ticks on outer tier
      if (t === 0) {
        const mx = cx + dx * 0.62
        const my = cy + dy * 0.62
        drawLine(ctx, mx, my, mx + dx * 0.16 + nx * 6, my + dy * 0.16 + ny * 6, pal.softInk, 0.9, 0.28)
        drawLine(ctx, mx, my, mx + dx * 0.16 - nx * 6, my + dy * 0.16 - ny * 6, pal.softInk, 0.9, 0.28)
      }
    }
    if (pal.isPen && t === 0) {
      drawHatchBlock(ctx, cx + tr * 0.30, cy + tr * 0.30, tr * 0.56, tr * 0.56, Math.PI * 0.24, 7.5, pal.ink, 1.05, 0.28, rng)
      drawStippleArc(ctx, cx, cy, tr * 0.38, tr * 0.92, -0.05, Math.PI * 0.78, 36, pal.ink, 0.44, 1.2, rng)
    }
    ctx.restore()

    ctx.save()
    ctx.globalAlpha = tier.outlineAlpha
    strokeInked(ctx, () => traceSmoothClosed(ctx, pts), pal, inkW * (1 - t * 0.15), rng)
    ctx.restore()
  }

  // Subtle organic crown tuft apex
  const ax = (cfg.ox - 0.08) * r
  const ay = (cfg.oy - 0.08) * r
  fillCircle(ctx, ax, ay, r * 0.065, pal.woodShadow)
  fillCircle(ctx, ax - 1.2, ay - 1.2, r * 0.028, pal.highlight, 0.75)
}

function paintWillowTree(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const [shadow, mid, light] = pal.foliage('willow-tree')
  const r = Math.min(rx, ry) * 0.95
  const inkW = pal.isStorybook ? 2.6 : 2.1
  drawGroundAO(ctx, r * 0.94, r * 0.94, pal, 0.16)

  // Lush scalloped drooping weeping-canopy outer contour (soft cloud-billow lobes instead of spiky urchin needles)
  const outerLobes = 12 + (variant % 3) * 2
  const outerPts = makeCauliflowerRing(0, 0, r * 0.95, r * 0.93, outerLobes, 0.19, rng, variant * 0.75)

  ctx.save()
  ctx.beginPath()
  traceSmoothClosed(ctx, outerPts)
  ctx.fillStyle = pal.isPen ? mid : shadow
  ctx.fill()
  ctx.clip()

  // Sunlit upper-left weeping dome & cool shadow lower-right cascade
  paintWash(ctx, -r * 0.32, -r * 0.34, r * 1.16, light, pal.isPen ? 0.56 : 0.64, 0)
  paintWash(ctx, r * 0.36, r * 0.38, r * 1.02, darken(shadow, pal.isPen ? 0.18 : 0.24), pal.isPen ? 0.42 : 0.48, 0)

  // Layered cascading weeping-frond billows inside the soft silhouette
  const cascades = 9 + (variant % 3)
  const swirl = variant % 2 === 0 ? 1 : -1
  for (let i = 0; i < cascades; i++) {
    const ang = (i / cascades) * TAU + variant * 0.4 + (rng() - 0.5) * 0.22
    const dist = r * (0.44 + rng() * 0.14)
    const lx = Math.cos(ang) * dist
    const ly = Math.sin(ang) * dist
    const lobeW = r * (0.34 + rng() * 0.10)
    const lobeH = r * (0.24 + rng() * 0.08)
    const lit = lx + ly < 0

    ctx.save()
    ctx.translate(lx, ly)
    ctx.rotate(ang + swirl * 0.18)
    ctx.beginPath()
    ctx.ellipse(0, 0, lobeW, lobeH, 0, 0, TAU)
    ctx.fillStyle = lit ? light : mid
    ctx.globalAlpha = pal.isPen ? 0.52 : 0.62
    ctx.fill()
    // Soft outer weeping rim arc only on the outer crest of each cascade
    ctx.beginPath()
    ctx.ellipse(0, 0, lobeW * 0.96, lobeH * 0.92, 0, -0.85, 0.85)
    ctx.strokeStyle = withAlpha(pal.ink, 0.46)
    ctx.lineWidth = 1.3
    ctx.stroke()
    ctx.restore()
  }

  // Flowing curved weeping leaf-strand strokes draping outward from center
  const strands = 26 + (variant % 2) * 4
  for (let i = 0; i < strands; i++) {
    const ang = (i / strands) * TAU + (rng() - 0.5) * 0.12
    const len = r * (0.58 + rng() * 0.34)
    const startR = r * (0.14 + rng() * 0.14)
    const bend = swirl * (0.16 + rng() * 0.14)
    const sx = Math.cos(ang) * startR
    const sy = Math.sin(ang) * startR
    const cx = Math.cos(ang + bend * 0.55) * (startR + len) * 0.52
    const cy = Math.sin(ang + bend * 0.55) * (startR + len) * 0.52
    const ex = Math.cos(ang + bend) * len
    const ey = Math.sin(ang + bend) * len
    const lit = ex + ey < 0
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(sx, sy)
    ctx.quadraticCurveTo(cx, cy, ex, ey)
    ctx.strokeStyle = lit ? (pal.isPen ? pal.softInk : pal.highlight) : pal.ink
    ctx.globalAlpha = lit ? (pal.isPen ? 0.28 : 0.36) : 0.34
    ctx.lineWidth = 1.05
    ctx.stroke()
    ctx.restore()
  }

  if (pal.isPen) {
    drawHatchBlock(ctx, r * 0.30, r * 0.30, r * 0.56, r * 0.56, Math.PI * 0.24, 7.5, pal.ink, 1.05, 0.28, rng)
    drawStippleArc(ctx, 0, 0, r * 0.36, r * 0.92, -0.1, Math.PI * 0.82, 42, pal.ink, 0.44, 1.2, rng)
  }
  ctx.restore()

  strokeInked(ctx, () => traceSmoothClosed(ctx, outerPts), pal, inkW, rng)

  // Soft sunlit crown rosette where weeping boughs crown & arch outward
  const heartPts = makeCauliflowerRing(-r * 0.06, -r * 0.06, r * 0.24, r * 0.22, 7, 0.18, rng, variant)
  fillAndInk(ctx, () => traceSmoothClosed(ctx, heartPts), light, pal, 1.5, rng, pal.softInk)
}

function paintDeadTree(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const [darkBark, midBark, paleBark] = pal.foliage('dead-tree')
  const r = Math.min(rx, ry) * 0.96
  drawGroundAO(ctx, r * 0.52, r * 0.52, pal, 0.14)

  const branchCount = 4 + (variant % 3)
  const drawBranch = (x0: number, y0: number, ang: number, len: number, w0: number, depth: number) => {
    const bend = (rng() - 0.5) * 0.55
    const x1 = x0 + Math.cos(ang + bend * 0.4) * len * 0.54
    const y1 = y0 + Math.sin(ang + bend * 0.4) * len * 0.54
    const x2 = x0 + Math.cos(ang + bend) * len
    const y2 = y0 + Math.sin(ang + bend) * len
    const w1 = Math.max(1.5, w0 * 0.48)
    const nx = -Math.sin(ang)
    const ny = Math.cos(ang)

    const pts: Pt[] = [
      [x0 + nx * w0 * 0.5, y0 + ny * w0 * 0.5],
      [x1 + nx * w0 * 0.34, y1 + ny * w0 * 0.34],
      [x2 + nx * w1 * 0.5, y2 + ny * w1 * 0.5],
      [x2 - nx * w1 * 0.5, y2 - ny * w1 * 0.5],
      [x1 - nx * w0 * 0.34, y1 - ny * w0 * 0.34],
      [x0 - nx * w0 * 0.5, y0 - ny * w0 * 0.5],
    ]
    fillAndInk(ctx, () => tracePolygon(ctx, pts, true), depth === 0 ? midBark : darkBark, pal, depth === 0 ? 2.2 : 1.5, rng)
    drawLine(ctx, x0, y0, x1, y1, paleBark, Math.max(0.9, w0 * 0.2), 0.55)

    if (depth < 2) {
      const forks = depth === 0 ? 2 : (rng() > 0.35 ? 2 : 1)
      for (let f = 0; f < forks; f++) {
        const side = f === 0 ? -1 : 1
        const startT = 0.52 + f * 0.30
        const fx = x0 + (x2 - x0) * startT
        const fy = y0 + (y2 - y0) * startT
        drawBranch(fx, fy, ang + bend + side * (0.42 + rng() * 0.42), len * (0.52 + rng() * 0.16), w0 * 0.52, depth + 1)
      }
    }
  }

  for (let i = 0; i < branchCount; i++) {
    const ang = (i / branchCount) * TAU + variant * 0.45 + (rng() - 0.5) * 0.38
    drawBranch(0, 0, ang, r * (0.54 + rng() * 0.20), r * 0.15, 0)
  }

  // Knotted central trunk stump with concentric rings & hollow crack
  const stumpPts = makeCauliflowerRing(0, 0, r * 0.21, r * 0.19, 7, 0.14, rng)
  fillAndInk(ctx, () => traceSmoothClosed(ctx, stumpPts), paleBark, pal, 2.5, rng)
  strokeInked(ctx, () => ctx.arc(0, 0, r * 0.11, 0, TAU), pal, 1.3, rng, pal.softInk)
  fillCircle(ctx, 2, 2, r * 0.06, darkBark)
}

function paintShrub(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const [shadow, mid, light] = pal.foliage('shrub')
  const r = Math.min(rx, ry) * 0.92
  const inkW = pal.isStorybook ? 2.8 : 2.3
  drawGroundAO(ctx, r * 0.9, r * 0.86, pal, 0.14)

  const clusters: readonly [number, number, number][] = variant % 2 === 0
    ? [[-0.22, -0.14, 0.62], [0.24, -0.06, 0.56], [-0.02, 0.22, 0.58]]
    : [[-0.24, 0.12, 0.56], [0.20, -0.18, 0.60], [0.06, 0.16, 0.58]]

  for (let i = 0; i < clusters.length; i++) {
    const [ox, oy, sr] = clusters[i]
    const cx = ox * r
    const cy = oy * r
    const pts = makeCauliflowerRing(cx, cy, r * sr, r * sr * 0.92, 9, 0.24, rng, i * 0.8)
    ctx.save()
    ctx.beginPath()
    traceSmoothClosed(ctx, pts)
    ctx.fillStyle = i === 0 ? mixColor(mid, light, 0.25) : mid
    ctx.fill()
    ctx.clip()
    paintWash(ctx, cx - r * sr * 0.3, cy - r * sr * 0.3, r * sr * 1.1, light, 0.72, 0)
    paintWash(ctx, cx + r * sr * 0.32, cy + r * sr * 0.32, r * sr * 0.95, shadow, 0.65, 0)
    if (pal.isPen) {
      drawStippleArc(ctx, cx, cy, r * sr * 0.2, r * sr * 0.88, -0.1, Math.PI * 0.8, 18, pal.ink, 0.48, 1.3, rng)
    }
    ctx.restore()
    strokeInked(ctx, () => traceSmoothClosed(ctx, pts), pal, inkW, rng)
  }

  // Tiny decorative berries/buds on painted styles
  if (!pal.isPen) {
    const berry = pal.isStorybook ? pal.recipe.foliage['flower-patch'][1] : pal.fabricPrimary
    for (let b = 0; b < 5; b++) {
      const a = rng() * TAU
      const d = r * (0.15 + rng() * 0.52)
      fillCircle(ctx, Math.cos(a) * d, Math.sin(a) * d, 3.2, berry)
      strokeInked(ctx, () => ctx.arc(Math.cos(a) * d, Math.sin(a) * d, 3.2, 0, TAU), pal, 1.0, rng)
    }
  }
}

function paintFern(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const [shadow, mid, light] = pal.foliage('shrub')
  const r = Math.min(rx, ry) * 0.94
  const fronds = 6 + (variant % 3)
  drawGroundAO(ctx, r * 0.72, r * 0.72, pal, 0.12)

  for (let f = 0; f < fronds; f++) {
    const ang = (f / fronds) * TAU + variant * 0.35 + (rng() - 0.5) * 0.24
    const len = r * (0.76 + rng() * 0.22)
    const curve = (rng() - 0.5) * 0.28
    const lit = Math.cos(ang) + Math.sin(ang) < 0
    const leafFill = lit ? mixColor(mid, light, 0.45) : mid
    ctx.save()
    ctx.rotate(ang)
    // Paired pinnae leaflets along arched stem
    const pairs = 6
    for (let p = 1; p <= pairs; p++) {
      const t = p / (pairs + 0.6)
      const y = -t * len
      const bendX = curve * len * t * t
      const size = r * 0.19 * Math.sin(t * Math.PI * 0.88 + 0.2)
      for (const side of [-1, 1]) {
        ctx.save()
        ctx.translate(bendX + side * size * 0.52, y)
        ctx.rotate(side * 0.58)
        fillAndInk(
          ctx,
          () => ctx.ellipse(0, 0, size * 0.68, size * 0.28, 0, 0, TAU),
          p > 3 ? light : leafFill,
          pal,
          1.35,
          rng,
        )
        ctx.restore()
      }
    }
    // Central rachis stem
    ctx.strokeStyle = lit ? shadow : pal.ink
    ctx.lineWidth = 2.0
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.quadraticCurveTo(curve * len * 0.35, -len * 0.52, curve * len, -len)
    ctx.stroke()
    ctx.restore()
  }
  fillCircle(ctx, 0, 0, r * 0.11, shadow)
  strokeInked(ctx, () => ctx.arc(0, 0, r * 0.11, 0, TAU), pal, 1.6, rng)
}

function paintGrassTuft(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const [shadow, mid, light] = pal.foliage('shrub')
  const r = Math.min(rx, ry) * 0.94
  drawGroundAO(ctx, r * 0.62, r * 0.36, pal, 0.12)

  // Stippled earthy tuft root base
  fillCircle(ctx, 0, r * 0.32, r * 0.24, pal.isPen ? pal.wood : shadow, 0.45)

  const blades = 9 + (variant % 3) * 2
  for (let i = 0; i < blades; i++) {
    const frac = blades > 1 ? i / (blades - 1) : 0.5
    const spread = (frac - 0.5) * 1.9 + (rng() - 0.5) * 0.18
    const len = r * (0.72 + (1 - Math.abs(frac - 0.5) * 1.4) * 0.45 + rng() * 0.14)
    const bx = (frac - 0.5) * r * 0.48
    const by = r * 0.38
    const tx = bx + Math.sin(spread) * len
    const ty = by - Math.cos(spread * 0.65) * len
    const mx = (bx + tx) * 0.5 + spread * r * 0.12
    const my = (by + ty) * 0.5 - r * 0.1
    const baseW = r * (0.065 + rng() * 0.035)
    const fill = i % 3 === 0 ? light : i % 3 === 1 ? mid : shadow

    ctx.beginPath()
    ctx.moveTo(bx - baseW, by)
    ctx.quadraticCurveTo(mx - baseW * 0.4, my, tx, ty)
    ctx.quadraticCurveTo(mx + baseW * 0.5, my, bx + baseW, by)
    ctx.closePath()
    ctx.fillStyle = fill
    ctx.fill()
    strokeInked(ctx, () => {
      ctx.moveTo(bx - baseW, by)
      ctx.quadraticCurveTo(mx - baseW * 0.4, my, tx, ty)
      ctx.quadraticCurveTo(mx + baseW * 0.5, my, bx + baseW, by)
      ctx.closePath()
    }, pal, 1.85, rng)
  }
}

function paintFlowerPatch(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const [leafShadow, leafMid, leafLight] = pal.foliage('shrub')
  const bloomTones = pal.foliage('flower-patch')
  const r = Math.min(rx, ry) * 0.94
  drawGroundAO(ctx, r * 0.85, r * 0.82, pal, 0.12)

  // Leafy foliage bed
  const leaves = 8 + (variant % 3)
  for (let i = 0; i < leaves; i++) {
    const a = (i / leaves) * TAU + variant * 0.4 + (rng() - 0.5) * 0.3
    const dist = r * (0.34 + rng() * 0.24)
    ctx.save()
    ctx.translate(Math.cos(a) * dist, Math.sin(a) * dist)
    ctx.rotate(a)
    fillAndInk(
      ctx,
      () => ctx.ellipse(0, 0, r * 0.28, r * 0.16, 0, 0, TAU),
      i % 2 === 0 ? leafMid : leafLight,
      pal,
      1.8,
      rng,
    )
    drawLine(ctx, -r * 0.18, 0, r * 0.18, 0, leafShadow, 1.1, 0.55)
    ctx.restore()
  }

  // Blooming multi-petal flowers
  const flowers = 5 + (variant % 3)
  for (let f = 0; f < flowers; f++) {
    const a = (f / flowers) * TAU + variant * 0.9
    const dist = f === 0 ? r * 0.08 : r * (0.36 + rng() * 0.28)
    const fx = Math.cos(a) * dist
    const fy = Math.sin(a) * dist
    const pr = r * (0.14 + rng() * 0.05)
    const petalColor = pal.isPen ? bloomTones[2] : bloomTones[f % bloomTones.length]
    const petals = 5 + (f % 2)
    for (let p = 0; p < petals; p++) {
      const pa = (p / petals) * TAU + f * 0.5
      const px = fx + Math.cos(pa) * pr * 0.68
      const py = fy + Math.sin(pa) * pr * 0.68
      fillAndInk(ctx, () => ctx.arc(px, py, pr * 0.55, 0, TAU), petalColor, pal, 1.5, rng)
    }
    fillAndInk(
      ctx,
      () => ctx.arc(fx, fy, pr * 0.42, 0, TAU),
      pal.isPen ? pal.wood : pal.ember,
      pal,
      1.4,
      rng,
    )
  }
}

function makeRockPolygon(cx: number, cy: number, rx: number, ry: number, sides: number, rng: Rng): Pt[] {
  const pts: Pt[] = []
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * TAU + (rng() - 0.5) * (0.35 / sides) * TAU
    const jitter = 0.74 + rng() * 0.34
    pts.push([cx + Math.cos(a) * rx * jitter, cy + Math.sin(a) * ry * jitter])
  }
  return pts
}

function paintFacetedRock(
  ctx: Context,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  sides: number,
  pal: ResolvedPalette,
  inkW: number,
  rng: Rng,
): void {
  const outer = makeRockPolygon(cx, cy, rx, ry, sides, rng)
  const ridgeX = cx - rx * (0.12 + rng() * 0.14)
  const ridgeY = cy - ry * (0.12 + rng() * 0.14)

  ctx.save()
  ctx.beginPath()
  tracePolygon(ctx, outer, true)
  ctx.fillStyle = pal.stone
  ctx.fill()
  ctx.clip()

  // Faceted planes radiating from offset peak toward perimeter vertices
  for (let i = 0; i < outer.length; i++) {
    const a = outer[i]
    const b = outer[(i + 1) % outer.length]
    const mx = (a[0] + b[0]) * 0.5 - ridgeX
    const my = (a[1] + b[1]) * 0.5 - ridgeY
    const sunDot = (-mx - my) / (Math.hypot(mx, my) || 1)
    ctx.beginPath()
    tracePolygon(ctx, [[ridgeX, ridgeY], a, b], true)
    if (sunDot > 0.18) {
      ctx.fillStyle = withAlpha(pal.stoneHighlight, pal.isPen ? 0.72 : 0.78)
    } else if (sunDot < -0.15) {
      ctx.fillStyle = withAlpha(pal.stoneShadow, pal.isPen ? 0.52 : 0.64)
    } else {
      ctx.fillStyle = withAlpha(pal.stone, 0.25)
    }
    ctx.fill()

    // Cliff-side hachure ticks along shaded facet faces
    if (sunDot < -0.1) {
      const ticks = Math.max(2, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 12))
      for (let t = 1; t < ticks; t++) {
        const f = t / ticks
        const ex = a[0] + (b[0] - a[0]) * f
        const ey = a[1] + (b[1] - a[1]) * f
        drawLine(
          ctx,
          ex,
          ey,
          ex + (ridgeX - ex) * (0.34 + rng() * 0.22),
          ey + (ridgeY - ey) * (0.34 + rng() * 0.22),
          pal.ink,
          pal.isPen ? 1.25 : 1.05,
          pal.isPen ? 0.56 : 0.36,
        )
      }
    }
  }

  // Crisp top plateau facet + internal rock crack lines
  const topFacet: Pt[] = outer.map(([px, py]) => [ridgeX + (px - ridgeX) * 0.38, ridgeY + (py - ridgeY) * 0.38])
  ctx.beginPath()
  tracePolygon(ctx, topFacet, true)
  ctx.fillStyle = withAlpha(pal.stoneHighlight, pal.isPen ? 0.62 : 0.54)
  ctx.fill()
  ctx.strokeStyle = withAlpha(pal.ink, 0.45)
  ctx.lineWidth = Math.max(1.0, inkW * 0.52)
  ctx.stroke()

  for (let c = 0; c < outer.length; c += 2) {
    drawLine(ctx, topFacet[c][0], topFacet[c][1], outer[c][0], outer[c][1], pal.softInk, inkW * 0.48, 0.58)
  }
  ctx.restore()

  strokeInked(ctx, () => tracePolygon(ctx, outer, true), pal, inkW, rng)
}

function paintBoulder(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const r = Math.min(rx, ry) * 0.94
  const inkW = pal.isStorybook ? 3.0 : 2.5
  drawGroundAO(ctx, r * 0.92, r * 0.86, pal, 0.18)

  // Main faceted boulder + 2 flanking companion stones
  const offsets: readonly [number, number, number, number][] = [
    [-0.08, -0.06, 0.78, 0.72],
    [0.44, 0.34, 0.34, 0.30],
    [-0.48, 0.38, 0.26, 0.22],
  ]
  const flip = variant % 2 === 0 ? 1 : -1
  paintFacetedRock(ctx, offsets[2][0] * r * flip, offsets[2][1] * r, offsets[2][2] * r, offsets[2][3] * r, 6, pal, inkW * 0.78, rng)
  paintFacetedRock(ctx, offsets[1][0] * r * flip, offsets[1][1] * r, offsets[1][2] * r, offsets[1][3] * r, 6, pal, inkW * 0.82, rng)
  paintFacetedRock(ctx, offsets[0][0] * r * flip, offsets[0][1] * r, offsets[0][2] * r, offsets[0][3] * r, 7 + (variant % 2), pal, inkW, rng)

  // Tiny scree pebbles around perimeter
  for (let p = 0; p < 6; p++) {
    const a = rng() * TAU
    const d = r * (0.76 + rng() * 0.16)
    fillAndInk(ctx, () => ctx.ellipse(Math.cos(a) * d, Math.sin(a) * d, 3.2, 2.2, a, 0, TAU), pal.stone, pal, 1.1, rng)
  }
}

function paintRubblePile(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const r = Math.min(rx, ry) * 0.94
  const inkW = 2.2
  drawGroundAO(ctx, r * 0.92, r * 0.86, pal, 0.16)

  const stones: readonly [number, number, number, number][] = [
    [-0.36, -0.26, 0.36, 0.32],
    [0.26, -0.32, 0.34, 0.28],
    [0.34, 0.22, 0.35, 0.26],
    [-0.28, 0.30, 0.32, 0.28],
    [0.02, -0.02, 0.38, 0.34],
    [-0.08, 0.14, 0.26, 0.22],
  ]
  const rot = variant * 0.7
  const cos = Math.cos(rot)
  const sin = Math.sin(rot)
  for (const [ox, oy, sx, sy] of stones) {
    const px = (ox * cos - oy * sin) * r
    const py = (ox * sin + oy * cos) * r
    paintFacetedRock(ctx, px, py, sx * r, sy * r, 5 + Math.floor(rng() * 3), pal, inkW, rng)
  }
  drawStippleArc(ctx, 0, 0, r * 0.55, r * 0.94, 0, TAU, 26, pal.ink, 0.42, 1.35, rng)
}

function paintFallenLog(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.8 : 2.3
  const len = rx * 0.86
  const rad = Math.min(ry * 0.54, rx * 0.34)
  drawGroundAO(ctx, len * 1.02, rad * 1.15, pal, 0.16)

  // Stubby broken branch snag
  const snagSide = variant % 2 === 0 ? -1 : 1
  const snagX = -len * 0.15 + (variant - 1.5) * len * 0.14
  const snagPts: Pt[] = [
    [snagX - rad * 0.26, snagSide * rad * 0.5],
    [snagX + rad * 0.18, snagSide * rad * 0.5],
    [snagX + rad * 0.48, snagSide * rad * 1.52],
    [snagX + rad * 0.16, snagSide * rad * 1.62],
  ]
  fillAndInk(ctx, () => tracePolygon(ctx, snagPts, true), pal.woodShadow, pal, inkW * 0.85, rng)

  // Cylindrical trunk body with slight organic bow
  const bow = (variant % 2 === 0 ? 1 : -1) * rad * 0.12
  const topPts: Pt[] = [
    [-len, -rad * 0.92],
    [0, -rad + bow],
    [len * 0.86, -rad * 0.86],
    [len * 0.86, rad * 0.86],
    [0, rad + bow],
    [-len, rad * 0.92],
  ]
  const bodyGrad = ctx.createLinearGradient(0, -rad, 0, rad)
  bodyGrad.addColorStop(0, pal.lightWood)
  bodyGrad.addColorStop(0.45, pal.wood)
  bodyGrad.addColorStop(1, pal.woodShadow)

  ctx.save()
  ctx.beginPath()
  tracePolygon(ctx, wobblePolyline(topPts, 1.4 * pal.wobble, 3, true, rng), true)
  ctx.fillStyle = bodyGrad
  ctx.fill()
  ctx.clip()

  // Bark fissure ridges & shaded underside hatching
  for (let i = -2; i <= 2; i++) {
    const by = (i / 2.6) * rad * 0.82 + bow * 0.5
    drawWobbledLine(ctx, -len + 6, by, len * 0.78, by + (rng() - 0.5) * 4, i > 0 ? pal.ink : pal.woodShadow, 1.4, 3.2, rng, 0.58)
  }
  if (pal.isPen) {
    drawHatchBlock(ctx, 0, rad * 0.58, len * 0.9, rad * 0.52, -Math.PI * 0.18, 6, pal.ink, 1.0, 0.34, rng)
  }
  ctx.restore()
  strokeInked(ctx, () => tracePolygon(ctx, wobblePolyline(topPts, 1.2 * pal.wobble, 2, true, rng), true), pal, inkW, rng)

  // Concentric growth-ring cut end on right side
  const endX = len * 0.84
  const endRx = Math.min(rad * 0.42, len * 0.18)
  fillAndInk(ctx, () => ctx.ellipse(endX, 0, endRx, rad * 0.86, 0, 0, TAU), pal.lightWood, pal, inkW, rng)
  strokeInked(ctx, () => ctx.ellipse(endX, 0, endRx * 0.62, rad * 0.52, 0, 0, TAU), pal, 1.2, rng, pal.woodShadow)
  strokeInked(ctx, () => ctx.ellipse(endX, 0, endRx * 0.28, rad * 0.22, 0, 0, TAU), pal, 1.1, rng, pal.softInk)

  // Small moss tuft clinging to bark
  const [, mossMid, mossLight] = pal.foliage('shrub')
  const mx = -len * 0.35 + variant * len * 0.15
  const mossPts = makeCauliflowerRing(mx, -rad * 0.52, rad * 0.44, rad * 0.28, 6, 0.22, rng)
  fillAndInk(ctx, () => traceSmoothClosed(ctx, mossPts), pal.isPen ? mossLight : mossMid, pal, 1.4, rng)
}

// ---------------------------------------------------------------------------
// B. Village, Harbor & Street Structures / Props
// ---------------------------------------------------------------------------

function paintStoneWell(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const r = Math.min(rx, ry) * 0.92
  const inkW = pal.isStorybook ? 2.8 : 2.3
  drawGroundAO(ctx, r * 0.98, r * 0.98, pal, 0.18)

  // Deep dark water basin interior
  const innerR = r * 0.58
  const waterGrad = ctx.createRadialGradient(-innerR * 0.22, -innerR * 0.22, innerR * 0.1, 0, 0, innerR)
  waterGrad.addColorStop(0, pal.recipe.water.mid)
  waterGrad.addColorStop(0.65, pal.recipe.water.deep)
  waterGrad.addColorStop(1, darken(pal.recipe.water.deep, 0.42))
  fillCircle(ctx, 0, 0, innerR + 4, pal.ink)
  ctx.beginPath()
  ctx.arc(0, 0, innerR, 0, TAU)
  ctx.fillStyle = waterGrad
  ctx.fill()

  // Shimmering water glint arcs
  ctx.save()
  ctx.strokeStyle = withAlpha(pal.recipe.water.ripple, 0.78)
  ctx.lineWidth = 2.2
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.arc(0, 0, innerR * 0.62, Math.PI * 0.95, Math.PI * 1.48)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(-innerR * 0.1, -innerR * 0.08, innerR * 0.32, Math.PI * 1.05, Math.PI * 1.42)
  ctx.stroke()
  ctx.restore()

  // Circular dressed masonry curb of individual wedged stones
  const stones = 10 + (variant % 2) * 2
  const outerR = r * 0.92
  for (let i = 0; i < stones; i++) {
    const a0 = (i / stones) * TAU + variant * 0.25
    const a1 = ((i + 1) / stones) * TAU + variant * 0.25
    const midA = (a0 + a1) * 0.5
    const lit = (Math.cos(midA) + Math.sin(midA)) < 0
    const stoneFill = lit
      ? mixColor(pal.stone, pal.stoneHighlight, 0.48 + rng() * 0.2)
      : mixColor(pal.stone, pal.stoneShadow, 0.25 + rng() * 0.25)
    const pts: Pt[] = [
      [Math.cos(a0) * innerR, Math.sin(a0) * innerR],
      [Math.cos(a0) * outerR, Math.sin(a0) * outerR],
      [Math.cos(midA) * (outerR + 2.2), Math.sin(midA) * (outerR + 2.2)],
      [Math.cos(a1) * outerR, Math.sin(a1) * outerR],
      [Math.cos(a1) * innerR, Math.sin(a1) * innerR],
    ]
    fillAndInk(ctx, () => tracePolygon(ctx, pts, true), stoneFill, pal, inkW * 0.85, rng)
    if (lit) {
      drawLine(ctx, Math.cos(a0 + 0.08) * (outerR - 4), Math.sin(a0 + 0.08) * (outerR - 4),
        Math.cos(a1 - 0.08) * (outerR - 4), Math.sin(a1 - 0.08) * (outerR - 4), pal.highlight, 1.5, 0.45)
    }
  }
  strokeInked(ctx, () => ctx.arc(0, 0, outerR, 0, TAU), pal, inkW, rng)
  strokeInked(ctx, () => ctx.arc(0, 0, innerR, 0, TAU), pal, inkW * 0.9, rng)

  // Wooden crossbar windlass / roof beam spanning center + coiled rope
  const beamW = outerR * 1.98
  const beamH = r * 0.24
  drawWoodPlanks(ctx, -beamW * 0.5, -beamH * 0.5, beamW, beamH, 2, pal, inkW * 0.85, rng, true)
  // Support posts at both ends
  for (const sx of [-outerR * 0.82, outerR * 0.82]) {
    const pSize = r * 0.2
    fillAndInk(ctx, () => ctx.roundRect(sx - pSize * 0.5, -pSize * 0.5, pSize, pSize, 3), pal.lightWood, pal, inkW * 0.8, rng)
  }
  // Coiled windlass rope drum at center
  const ropeW = r * 0.42
  const ropeH = r * 0.28
  fillAndInk(ctx, () => ctx.roundRect(-ropeW * 0.5, -ropeH * 0.5, ropeW, ropeH, 4), pal.paper, pal, 1.8, rng)
  for (let x = -ropeW * 0.36; x <= ropeW * 0.36; x += 5.5) {
    drawLine(ctx, x, -ropeH * 0.45, x, ropeH * 0.45, pal.woodShadow, 1.6, 0.78)
  }
  // Iron crank handle protruding on right
  drawLine(ctx, outerR * 0.96, 0, outerR * 1.07, 0, pal.metal, 4, 1)
  drawLine(ctx, outerR * 1.07, -10, outerR * 1.07, 10, pal.ink, 3.2, 1)
}

function paintMarketStall(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.9 : 2.4
  const w = rx * 1.84
  const h = ry * 1.72
  drawGroundAO(ctx, w * 0.52, h * 0.52, pal, 0.16)

  // Timber counter & goods peeking out beneath front eave
  drawWoodPlanks(ctx, -w * 0.46, h * 0.16, w * 0.92, h * 0.32, 2, pal, inkW * 0.8, rng, true)
  const crateW = Math.min(w * 0.22, h * 0.26)
  for (let i = -1; i <= 1; i++) {
    const gx = i * w * 0.27
    const gy = h * 0.33
    const goodColor = i === 0 ? pal.paper : i < 0 ? pal.foliage('shrub')[1] : pal.ember
    fillAndInk(ctx, () => ctx.roundRect(gx - crateW * 0.5, gy - crateW * 0.4, crateW, crateW * 0.78, 4), goodColor, pal, 1.6, rng)
  }

  // Pitched striped awning covering main stall body
  const awY = -h * 0.48
  const awH = h * 0.74
  const stripes = Math.max(5, Math.min(11, Math.round(w / 28)) | 1)
  const stripeW = w / stripes
  const ridgeY = awY + awH * 0.46

  ctx.save()
  ctx.beginPath()
  ctx.roundRect(-w * 0.5, awY, w, awH, 5)
  ctx.clip()
  for (let i = 0; i < stripes; i++) {
    const sx = -w * 0.5 + i * stripeW
    const isPrimary = (i + variant) % 2 === 0
    ctx.fillStyle = isPrimary ? pal.fabricPrimary : pal.fabricSecondary
    ctx.fillRect(sx, awY, stripeW + 0.5, awH)
    if (i > 0) drawLine(ctx, sx, awY, sx, awY + awH, pal.ink, 1.15, 0.42)
  }
  // Sunlit top slope vs cool shaded front slope
  ctx.fillStyle = withAlpha(pal.highlight, pal.isPen ? 0.28 : 0.22)
  ctx.fillRect(-w * 0.5, awY, w, ridgeY - awY)
  ctx.fillStyle = withAlpha(pal.recipe.roof.shadeSlopeTint, pal.isPen ? 0.20 : 0.24)
  ctx.fillRect(-w * 0.5, ridgeY, w, awY + awH - ridgeY)
  if (pal.isPen) {
    drawHatchBlock(ctx, 0, ridgeY + (awY + awH - ridgeY) * 0.5, w * 0.5, awH * 0.28, -Math.PI * 0.25, 6.2, pal.softInk, 0.95, 0.30, rng)
  }
  ctx.restore()

  // Scalloped front valance fringe along bottom awning edge
  const fringeY = awY + awH
  for (let i = 0; i < stripes; i++) {
    const fx = -w * 0.5 + (i + 0.5) * stripeW
    const isPrimary = (i + variant) % 2 === 0
    fillAndInk(
      ctx,
      () => {
        ctx.arc(fx, fringeY - 1, stripeW * 0.48, 0, Math.PI)
        ctx.closePath()
      },
      isPrimary ? darken(pal.fabricPrimary, 0.1) : darken(pal.fabricSecondary, 0.08),
      pal,
      1.6,
      rng,
    )
  }

  // Crisp awning outline & ridge pole + corner timber posts
  strokeInked(ctx, () => ctx.roundRect(-w * 0.5, awY, w, awH, 5), pal, inkW, rng)
  drawLine(ctx, -w * 0.5, ridgeY, w * 0.5, ridgeY, pal.woodShadow, inkW * 1.25, 0.92)
  drawLine(ctx, -w * 0.48, ridgeY - 1.5, w * 0.48, ridgeY - 1.5, pal.highlight, 1.3, 0.48)
  for (const cx of [-w * 0.48, w * 0.48]) {
    for (const cy of [awY + 3, fringeY - 3]) {
      fillAndInk(ctx, () => ctx.arc(cx, cy, 4.5, 0, TAU), pal.lightWood, pal, 1.6, rng)
    }
  }
}

function paintTent(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.8 : 2.3
  const w = rx * 1.62
  const h = ry * 1.58
  drawGroundAO(ctx, w * 0.56, h * 0.56, pal, 0.16)

  // Guy-line ropes & wooden stakes at corners
  const corners: readonly Pt[] = [
    [-w * 0.5, -h * 0.48],
    [w * 0.5, -h * 0.48],
    [w * 0.5, h * 0.48],
    [-w * 0.5, h * 0.48],
  ]
  for (const [cx, cy] of corners) {
    const sx = cx * 1.18
    const sy = cy * 1.18
    drawLine(ctx, cx, cy, sx, sy, pal.softInk, 1.6, 0.8)
    fillAndInk(ctx, () => ctx.arc(sx, sy, 3.4, 0, TAU), pal.wood, pal, 1.3, rng)
  }

  // Two pitched canvas roof slopes along central ridge
  const baseCanvas = variant === 0 ? pal.fabricPrimary : pal.fabricSecondary
  const litFlap = lighten(baseCanvas, pal.isPen ? 0.18 : 0.16)
  const shadeFlap = darken(baseCanvas, pal.isPen ? 0.16 : 0.22)
  const ridgeAlongX = w >= h

  const flapA: Pt[] = ridgeAlongX
    ? [[-w * 0.5, -h * 0.48], [w * 0.5, -h * 0.48], [w * 0.46, 0], [-w * 0.46, 0]]
    : [[-w * 0.5, -h * 0.48], [0, -h * 0.44], [0, h * 0.44], [-w * 0.5, h * 0.48]]
  const flapB: Pt[] = ridgeAlongX
    ? [[-w * 0.46, 0], [w * 0.46, 0], [w * 0.5, h * 0.48], [-w * 0.5, h * 0.48]]
    : [[0, -h * 0.44], [w * 0.5, -h * 0.48], [w * 0.5, h * 0.48], [0, h * 0.44]]

  fillAndInk(ctx, () => tracePolygon(ctx, wobblePolyline(flapA, 1.4 * pal.wobble, 3, true, rng), true), litFlap, pal, inkW, rng)
  ctx.save()
  ctx.beginPath()
  tracePolygon(ctx, wobblePolyline(flapB, 1.4 * pal.wobble, 3, true, rng), true)
  ctx.fillStyle = shadeFlap
  ctx.fill()
  ctx.clip()
  if (pal.isPen) {
    drawHatchBlock(ctx, 0, 0, w * 0.55, h * 0.55, -Math.PI * 0.25, 6.2, pal.softInk, 0.95, 0.34, rng)
  }
  ctx.restore()
  strokeInked(ctx, () => tracePolygon(ctx, wobblePolyline(flapB, 1.4 * pal.wobble, 3, true, rng), true), pal, inkW, rng)

  // Fabric tension folds & central ridge beam with end pole caps
  for (const frac of [-0.28, 0, 0.28]) {
    if (ridgeAlongX) {
      drawWobbledLine(ctx, w * frac, -h * 0.44, w * frac * 0.96, h * 0.44, pal.softInk, 1.2, 2.2, rng, 0.34)
    } else {
      drawWobbledLine(ctx, -w * 0.44, h * frac, w * 0.44, h * frac * 0.96, pal.softInk, 1.2, 2.2, rng, 0.34)
    }
  }
  if (ridgeAlongX) {
    drawLine(ctx, -w * 0.48, 0, w * 0.48, 0, pal.woodShadow, inkW * 1.4, 0.95)
    drawLine(ctx, -w * 0.46, -1.5, w * 0.46, -1.5, pal.highlight, 1.2, 0.55)
    for (const px of [-w * 0.47, w * 0.47]) fillAndInk(ctx, () => ctx.arc(px, 0, 4.8, 0, TAU), pal.lightWood, pal, 1.6, rng)
  } else {
    drawLine(ctx, 0, -h * 0.46, 0, h * 0.46, pal.woodShadow, inkW * 1.4, 0.95)
    drawLine(ctx, -1.5, -h * 0.44, -1.5, h * 0.44, pal.highlight, 1.2, 0.55)
    for (const py of [-h * 0.46, h * 0.46]) fillAndInk(ctx, () => ctx.arc(0, py, 4.8, 0, TAU), pal.lightWood, pal, 1.6, rng)
  }
}

function paintHandcart(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.6 : 2.2
  const boxW = rx * 1.24
  const boxH = ry * 1.22
  const boxX = -rx * 0.26
  drawGroundAO(ctx, rx * 0.85, ry * 0.78, pal, 0.15)

  // Twin pulling shafts extending toward -X (left)
  for (const sy of [-boxH * 0.32, boxH * 0.32]) {
    fillAndInk(ctx, () => ctx.roundRect(-rx * 0.92, sy - 4.5, rx * 0.72, 9, 3), pal.wood, pal, inkW * 0.8, rng)
  }
  // Crossbar handle near shaft tips
  fillAndInk(ctx, () => ctx.roundRect(-rx * 0.88, -boxH * 0.36, 8, boxH * 0.72, 3), pal.lightWood, pal, inkW * 0.75, rng)

  // Iron-rimmed side wheels protruding along top & bottom edges
  const wheelW = Math.min(boxW * 0.54, 62)
  const wheelH = Math.max(10, ry * 0.16)
  const wheelCx = boxX + boxW * 0.48
  for (const wy of [-boxH * 0.5 - wheelH * 0.7, boxH * 0.5 - wheelH * 0.3]) {
    fillAndInk(ctx, () => ctx.roundRect(wheelCx - wheelW * 0.5, wy, wheelW, wheelH, 4), pal.metal, pal, inkW * 0.85, rng)
    drawLine(ctx, wheelCx - wheelW * 0.42, wy + wheelH * 0.5, wheelCx + wheelW * 0.42, wy + wheelH * 0.5, pal.lightWood, 2.2, 0.75)
  }

  // Planked timber cart bed + raised side rails
  drawWoodPlanks(ctx, boxX, -boxH * 0.5, boxW, boxH, 4, pal, inkW, rng, true)
  const rail = Math.max(6, Math.min(11, boxH * 0.1))
  fillAndInk(ctx, () => ctx.rect(boxX, -boxH * 0.5, boxW, rail), pal.lightWood, pal, inkW * 0.72, rng)
  fillAndInk(ctx, () => ctx.rect(boxX, boxH * 0.5 - rail, boxW, rail), pal.lightWood, pal, inkW * 0.72, rng)
  fillAndInk(ctx, () => ctx.rect(boxX + boxW - rail, -boxH * 0.5, rail, boxH), pal.lightWood, pal, inkW * 0.72, rng)

  // Loaded cargo inside cart (crate + tied burlap sack)
  const cw = boxW * 0.42
  const ch = boxH * 0.48
  drawWoodPlanks(ctx, boxX + boxW * 0.08, -boxH * 0.34, cw, ch, 3, pal, inkW * 0.75, rng, false)
  drawLine(ctx, boxX + boxW * 0.08, -boxH * 0.34, boxX + boxW * 0.08 + cw, -boxH * 0.34 + ch, pal.lightWood, 3.2, 0.85)
  const sx = boxX + boxW * 0.68
  const sy = variant === 0 ? boxH * 0.06 : -boxH * 0.08
  const sr = Math.min(boxW, boxH) * 0.25
  fillAndInk(ctx, () => ctx.ellipse(sx, sy, sr * 1.05, sr * 0.88, 0.2, 0, TAU), pal.paper, pal, inkW * 0.8, rng)
  drawLine(ctx, sx - sr * 0.5, sy - sr * 0.3, sx + sr * 0.5, sy + sr * 0.3, pal.woodShadow, 2.2, 0.75)
}

function paintWoodenFence(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.5 : 2.1
  const halfW = rx * 0.94
  const railH = Math.min(ry * 0.34, 16)
  drawGroundAO(ctx, halfW, railH * 1.25, pal, 0.14)

  // Twin overlapping horizontal timber rails
  drawWoodPlanks(ctx, -halfW, -railH * 0.78, halfW * 2, railH * 0.82, 1, pal, inkW * 0.85, rng, true)
  drawWoodPlanks(ctx, -halfW, railH * 0.04, halfW * 2, railH * 0.78, 1, pal, inkW * 0.85, rng, true)

  // Square hand-inked fence posts evenly spaced
  const postCount = Math.max(3, Math.min(7, Math.round((halfW * 2) / 48) + 1))
  const postS = Math.min(ry * 0.56, 20)
  for (let i = 0; i < postCount; i++) {
    const px = -halfW + 10 + (i / (postCount - 1)) * (halfW * 2 - 20)
    const py = (variant === 1 && i % 2 === 1) ? 1.5 : 0
    fillAndInk(ctx, () => ctx.roundRect(px - postS * 0.5, py - postS * 0.5, postS, postS, 3), pal.lightWood, pal, inkW, rng)
    drawLine(ctx, px - postS * 0.3, py - postS * 0.3, px + postS * 0.25, py - postS * 0.3, pal.highlight, 1.5, 0.5)
    fillCircle(ctx, px, py, 2.2, pal.ink, 0.72)
  }
}

function paintBridgeRail(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, _variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.6 : 2.2
  const halfW = rx * 0.94
  const beamH = Math.min(ry * 0.44, 24)
  drawGroundAO(ctx, halfW, beamH * 1.1, pal, 0.15)

  drawWoodPlanks(ctx, -halfW, -beamH * 0.5, halfW * 2, beamH, 2, pal, inkW, rng, true)
  // Top chamfered handrail highlight
  drawLine(ctx, -halfW + 5, -beamH * 0.24, halfW - 5, -beamH * 0.24, pal.highlight, 2.0, 0.45)

  const posts = Math.max(3, Math.min(6, Math.round((halfW * 2) / 56) + 1))
  const postW = Math.min(20, beamH * 0.92)
  const postH = Math.min(ry * 0.86, beamH * 1.65)
  for (let i = 0; i < posts; i++) {
    const px = -halfW + 14 + (i / (posts - 1)) * (halfW * 2 - 28)
    fillAndInk(ctx, () => ctx.roundRect(px - postW * 0.5, -postH * 0.5, postW, postH, 3), pal.lightWood, pal, inkW, rng)
    // Iron bracket strap & rivets
    fillAndInk(ctx, () => ctx.rect(px - postW * 0.52, -beamH * 0.2, postW * 1.04, beamH * 0.4), pal.metal, pal, 1.3, rng)
    fillCircle(ctx, px - postW * 0.24, 0, 1.8, pal.highlight, 0.7)
    fillCircle(ctx, px + postW * 0.24, 0, 1.8, pal.highlight, 0.7)
  }
}

function paintHayBale(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.6 : 2.2
  const w = rx * 1.66
  const h = ry * 1.32
  const strawBase = pal.isPen ? pal.lightWood : mixColor(pal.lightWood, '#e6c96c', pal.isStorybook ? 0.62 : 0.46)
  const strawLight = lighten(strawBase, 0.26)
  const strawShade = darken(strawBase, 0.26)
  drawGroundAO(ctx, w * 0.54, h * 0.54, pal, 0.15)

  // Stray straw wisps poking out ends
  for (let i = 0; i < 12; i++) {
    const side = i % 2 === 0 ? -1 : 1
    const wy = (rng() - 0.5) * h * 0.82
    const wx = side * w * 0.48
    drawLine(ctx, wx, wy, wx + side * (8 + rng() * 11), wy + (rng() - 0.5) * 9, i % 3 === 0 ? strawLight : pal.woodShadow, 1.8, 0.85)
  }

  // Slightly pinched bundle contour where twine binds
  const pinch = h * 0.06
  const bx0 = -w * 0.5
  const bx1 = w * 0.5
  const by0 = -h * 0.5
  const by1 = h * 0.5
  const pts: Pt[] = [
    [bx0 + 8, by0], [-w * 0.22, by0 + pinch], [0, by0 - 2], [w * 0.22, by0 + pinch], [bx1 - 8, by0],
    [bx1, by0 + 10], [bx1, by1 - 10],
    [bx1 - 8, by1], [w * 0.22, by1 - pinch], [0, by1 + 2], [-w * 0.22, by1 - pinch], [bx0 + 8, by1],
    [bx0, by1 - 10], [bx0, by0 + 10],
  ]

  ctx.save()
  ctx.beginPath()
  traceSmoothClosed(ctx, pts)
  const grad = ctx.createLinearGradient(0, by0, 0, by1)
  grad.addColorStop(0, strawLight)
  grad.addColorStop(0.55, strawBase)
  grad.addColorStop(1, strawShade)
  ctx.fillStyle = grad
  ctx.fill()
  ctx.clip()

  // Densely textured straw strands + sunlit top-left sheen
  paintWash(ctx, -w * 0.18, -h * 0.22, Math.max(w, h) * 0.65, strawLight, pal.isPen ? 0.42 : 0.48, 0)
  for (let s = 0; s < 34; s++) {
    const sx0 = bx0 + rng() * w * 0.72
    const sy0 = by0 + rng() * h
    const len = w * (0.16 + rng() * 0.24)
    const tilt = (rng() - 0.5) * 6
    drawLine(ctx, sx0, sy0, sx0 + len, sy0 + tilt, s % 3 === 0 ? strawLight : strawShade, 1.35, 0.62)
  }
  ctx.restore()
  strokeInked(ctx, () => traceSmoothClosed(ctx, pts), pal, inkW, rng)

  // Criss-cross twine bindings & cinched knots
  for (const tx of [-w * 0.22, w * 0.22]) {
    drawWobbledLine(ctx, tx, by0 + pinch, tx, by1 - pinch, pal.woodShadow, 4.2, 1.0, rng, 0.95)
    drawWobbledLine(ctx, tx - 1, by0 + pinch, tx - 1, by1 - pinch, pal.paper, 1.4, 0.8, rng, 0.65)
    fillAndInk(ctx, () => ctx.arc(tx, 0, 3.6, 0, TAU), pal.wood, pal, 1.2, rng)
  }
  if (variant === 1) {
    drawWobbledLine(ctx, bx0 + 4, 0, bx1 - 4, 0, pal.woodShadow, 3.2, 1.2, rng, 0.85)
  }
}

function paintStreetLamp(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const r = Math.min(rx, ry) * 0.92
  const inkW = pal.isStorybook ? 2.6 : 2.2
  drawGroundAO(ctx, r * 0.84, r * 0.84, pal, 0.14)

  // Warm ambient glow halo around lantern hood
  const lx = r * 0.18
  const ly = -r * 0.14
  if (!pal.isPen) {
    paintWash(ctx, lx, ly, r * 0.78, pal.ember, 0.34, 0)
  }

  // Wrought iron post base cap + bracket arm
  const px = -r * 0.50
  const py = r * 0.40
  drawLine(ctx, px, py, lx, ly, pal.ink, 7.5, 1)
  drawLine(ctx, px, py, lx, ly, pal.metal, 4.2, 1)
  // Scroll curl accent on bracket
  ctx.save()
  ctx.strokeStyle = pal.ink
  ctx.lineWidth = 2.2
  ctx.beginPath()
  ctx.arc((px + lx) * 0.5 + 8, (py + ly) * 0.5 + 10, r * 0.12, 0.3, Math.PI * 1.4)
  ctx.stroke()
  ctx.restore()
  fillAndInk(ctx, () => ctx.arc(px, py, r * 0.17, 0, TAU), pal.metal, pal, inkW, rng)
  fillCircle(ctx, px - 2, py - 2, r * 0.06, pal.metalHighlight, 0.75)

  // Ornate hexagonal iron lantern hood & glowing warm glass panes
  const hoodR = r * 0.44
  const hex: Pt[] = Array.from({ length: 6 }, (_, i) => {
    const a = (i / 6) * TAU + variant * (Math.PI / 6)
    return [lx + Math.cos(a) * hoodR, ly + Math.sin(a) * hoodR]
  })
  fillAndInk(ctx, () => tracePolygon(ctx, hex, true), pal.metal, pal, inkW, rng)
  const glassHex: Pt[] = hex.map(([x, y]) => [lx + (x - lx) * 0.76, ly + (y - ly) * 0.76])
  const glowGrad = ctx.createRadialGradient(lx - 4, ly - 4, 2, lx, ly, hoodR * 0.78)
  glowGrad.addColorStop(0, pal.highlight)
  glowGrad.addColorStop(0.55, pal.ember)
  glowGrad.addColorStop(1, darken(pal.ember, 0.25))
  fillAndInk(ctx, () => tracePolygon(ctx, glassHex, true), glowGrad, pal, 1.6, rng)
  // Iron ribs crossing glass to central finial knob
  for (let i = 0; i < 6; i++) {
    drawLine(ctx, lx, ly, hex[i][0], hex[i][1], pal.ink, 1.8, 0.85)
  }
  fillAndInk(ctx, () => ctx.arc(lx, ly, hoodR * 0.22, 0, TAU), pal.metalHighlight, pal, 1.6, rng)
}

function paintLantern(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const r = Math.min(rx, ry) * 0.90
  const inkW = pal.isStorybook ? 2.6 : 2.2
  if (!pal.isPen) paintWash(ctx, 0, 0, r * 1.02, pal.ember, 0.34, 0)
  drawGroundAO(ctx, r * 0.76, r * 0.76, pal, 0.16)

  // Brass bail handle ring peeking to one side
  strokeInked(ctx, () => ctx.arc(-r * 0.36, -r * 0.36, r * 0.28, Math.PI * 0.65, Math.PI * 1.85), pal, 3.2, rng, pal.metal)

  // Outer riveted iron base ring
  fillAndInk(ctx, () => ctx.arc(0, 0, r * 0.74, 0, TAU), pal.metal, pal, inkW, rng)

  // Glowing octagonal warm glass core
  const sides = variant === 0 ? 8 : 6
  const glassR = r * 0.56
  const pts: Pt[] = Array.from({ length: sides }, (_, i) => {
    const a = (i / sides) * TAU + Math.PI / sides
    return [Math.cos(a) * glassR, Math.sin(a) * glassR]
  })
  const grad = ctx.createRadialGradient(-r * 0.08, -r * 0.08, 3, 0, 0, glassR)
  grad.addColorStop(0, pal.highlight)
  grad.addColorStop(0.5, pal.ember)
  grad.addColorStop(1, darken(pal.ember, 0.28))
  fillAndInk(ctx, () => tracePolygon(ctx, pts, true), grad, pal, 1.8, rng)

  // Iron cage crossbars & top cap finial
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI * 0.25
    drawLine(ctx, 0, 0, Math.cos(a) * r * 0.74, Math.sin(a) * r * 0.74, pal.ink, 2.3, 0.9)
  }
  fillAndInk(ctx, () => ctx.arc(0, 0, r * 0.20, 0, TAU), pal.metalHighlight, pal, 1.8, rng)
  fillCircle(ctx, -3, -3, r * 0.07, pal.highlight, 0.8)
}

function paintFireCore(ctx: Context, r: number, pal: ResolvedPalette, rng: Rng): void {
  if (!pal.isPen) paintWash(ctx, 0, 0, r * 1.35, pal.ember, 0.44, 0)

  // Jagged outer flame tongues
  const outer: Pt[] = []
  const spikes = 12
  for (let i = 0; i < spikes; i++) {
    const a = (i / spikes) * TAU + rng() * 0.2
    const rad = r * (i % 2 === 0 ? (0.86 + rng() * 0.26) : (0.46 + rng() * 0.14))
    outer.push([Math.cos(a) * rad, Math.sin(a) * rad])
  }
  const grad = ctx.createRadialGradient(-r * 0.1, -r * 0.1, 2, 0, 0, r)
  grad.addColorStop(0, '#fff7cc')
  grad.addColorStop(0.45, pal.ember)
  grad.addColorStop(1, pal.isPen ? pal.woodShadow : '#b83c1c')
  fillAndInk(ctx, () => traceSmoothClosed(ctx, outer), grad, pal, 1.9, rng)

  // Hot glowing white-gold center
  const inner: Pt[] = outer.map(([x, y]) => [x * 0.48 - 2, y * 0.48 - 2])
  ctx.beginPath()
  traceSmoothClosed(ctx, inner)
  ctx.fillStyle = pal.isPen ? pal.highlight : '#fff4b8'
  ctx.fill()

  // Floating ember sparks
  for (let s = 0; s < 6; s++) {
    const a = rng() * TAU
    const d = r * (0.95 + rng() * 0.45)
    fillCircle(ctx, Math.cos(a) * d, Math.sin(a) * d, 2.2 + rng() * 1.6, s % 2 === 0 ? pal.ember : pal.highlight, 0.88)
  }
}

function paintCampfire(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const r = Math.min(rx, ry) * 0.94
  const inkW = pal.isStorybook ? 2.5 : 2.1
  drawGroundAO(ctx, r * 0.96, r * 0.96, pal, 0.18)

  // Dark charred ash pit
  fillAndInk(ctx, () => ctx.arc(0, 0, r * 0.72, 0, TAU), darken(pal.stoneShadow, 0.45), pal, 1.6, rng)

  // Ring of 10 varied river stones
  const stoneCount = 9 + (variant % 2) * 2
  for (let i = 0; i < stoneCount; i++) {
    const a = (i / stoneCount) * TAU + variant * 0.3 + (rng() - 0.5) * 0.12
    const sx = Math.cos(a) * r * 0.78
    const sy = Math.sin(a) * r * 0.78
    const sr = r * (0.17 + rng() * 0.05)
    paintFacetedRock(ctx, sx, sy, sr, sr * 0.82, 5, pal, 1.7, rng)
  }

  // Crossed charred firewood logs
  const logAngles = [0.42, -0.58, 1.52]
  for (const ang of logAngles) {
    ctx.save()
    ctx.rotate(ang + variant * 0.35)
    fillAndInk(ctx, () => ctx.roundRect(-r * 0.56, -r * 0.10, r * 1.12, r * 0.20, 5), pal.woodShadow, pal, inkW * 0.85, rng)
    drawLine(ctx, -r * 0.46, -2, r * 0.46, -2, pal.wood, 2.0, 0.65)
    ctx.restore()
  }

  paintFireCore(ctx, r * 0.46, pal, rng)
}

function paintBrazier(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const r = Math.min(rx, ry) * 0.92
  const inkW = pal.isStorybook ? 2.7 : 2.3
  drawGroundAO(ctx, r * 0.94, r * 0.94, pal, 0.18)

  // 4 protruding iron scroll legs / handles
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + Math.PI * 0.25 + variant * 0.4
    ctx.save()
    ctx.rotate(a)
    fillAndInk(ctx, () => ctx.roundRect(r * 0.62, -r * 0.12, r * 0.28, r * 0.24, 5), pal.metal, pal, inkW * 0.8, rng)
    ctx.restore()
  }

  // Heavy riveted circular iron basin
  fillAndInk(ctx, () => ctx.arc(0, 0, r * 0.78, 0, TAU), pal.metal, pal, inkW, rng)
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU
    fillCircle(ctx, Math.cos(a) * r * 0.68, Math.sin(a) * r * 0.68, 2.5, pal.metalHighlight, 0.82)
  }

  // Dark coal bed + glowing embers
  fillAndInk(ctx, () => ctx.arc(0, 0, r * 0.58, 0, TAU), darken(pal.metal, 0.58), pal, 1.8, rng)
  for (let c = 0; c < 9; c++) {
    const a = rng() * TAU
    const d = r * (0.14 + rng() * 0.34)
    fillCircle(ctx, Math.cos(a) * d, Math.sin(a) * d, r * 0.085, c % 2 === 0 ? pal.ember : darken(pal.metal, 0.45), 0.92)
  }
  paintFireCore(ctx, r * 0.44, pal, rng)
}

function paintNoticeBoard(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.6 : 2.2
  const w = rx * 1.78
  const h = Math.min(ry * 0.92, rx * 0.86)
  drawGroundAO(ctx, w * 0.52, h * 0.68, pal, 0.15)

  // Side support posts
  const postR = Math.min(11, h * 0.18)
  for (const px of [-w * 0.42, w * 0.42]) {
    fillAndInk(ctx, () => ctx.arc(px, h * 0.24, postR, 0, TAU), pal.woodShadow, pal, inkW * 0.85, rng)
  }

  // Wooden backing board
  drawWoodPlanks(ctx, -w * 0.48, -h * 0.24, w * 0.96, h * 0.64, 3, pal, inkW, rng, true)

  // Miniature pitched shingle header cap along top
  drawWoodPlanks(ctx, -w * 0.52, -h * 0.48, w * 1.04, h * 0.28, 1, pal, inkW, rng, true)

  // Pinned parchment flyers with miniature text lines & red wax seals
  const flyers = 3 + (variant % 2)
  const fw = Math.min(26, (w * 0.72) / flyers)
  const fh = h * 0.42
  for (let i = 0; i < flyers; i++) {
    const fx = -w * 0.34 + (i + 0.5) * ((w * 0.68) / flyers)
    const fy = h * 0.06 + (rng() - 0.5) * 4
    ctx.save()
    ctx.translate(fx, fy)
    ctx.rotate((rng() - 0.5) * 0.18)
    fillAndInk(ctx, () => ctx.rect(-fw * 0.5, -fh * 0.5, fw, fh), pal.paper, pal, 1.35, rng)
    for (let l = -1; l <= 1; l++) {
      drawLine(ctx, -fw * 0.32, l * fh * 0.2, fw * 0.32, l * fh * 0.2, pal.softInk, 1.0, 0.7)
    }
    fillCircle(ctx, 0, -fh * 0.36, 2.2, pal.isPen ? pal.ink : pal.fabricPrimary)
    ctx.restore()
  }
}

function paintTrailSign(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.6 : 2.2
  const w = rx * 1.72
  const h = Math.min(ry * 0.94, rx * 0.76)
  drawGroundAO(ctx, w * 0.48, h * 0.52, pal, 0.14)

  // Angled directional wooden arrow plaque
  const dir = variant === 0 ? 1 : -1
  const arrow: Pt[] = [
    [-dir * w * 0.46, -h * 0.28],
    [dir * w * 0.24, -h * 0.28],
    [dir * w * 0.50, 0],
    [dir * w * 0.24, h * 0.28],
    [-dir * w * 0.46, h * 0.28],
  ]
  fillAndInk(ctx, () => tracePolygon(ctx, wobblePolyline(arrow, 1.1 * pal.wobble, 2, true, rng), true), pal.lightWood, pal, inkW, rng)
  drawWobbledLine(ctx, -dir * w * 0.34, -h * 0.08, dir * w * 0.24, -h * 0.08, pal.softInk, 1.4, 1.2, rng, 0.65)
  drawWobbledLine(ctx, -dir * w * 0.30, h * 0.09, dir * w * 0.16, h * 0.09, pal.softInk, 1.3, 1.2, rng, 0.58)

  // Central weathered square timber post cap
  const ps = Math.min(24, h * 0.52)
  fillAndInk(ctx, () => ctx.roundRect(-ps * 0.5, -ps * 0.5, ps, ps, 3), pal.wood, pal, inkW, rng)
  fillCircle(ctx, 0, 0, 2.6, pal.ink, 0.75)
}

// ---------------------------------------------------------------------------
// C. Tavern, Workshop & Interior Hero Furniture
// ---------------------------------------------------------------------------

function paintTrestleTable(
  ctx: Context,
  rx: number,
  ry: number,
  pal: ResolvedPalette,
  variant: number,
  rng: Rng,
  mode: 'trestle' | 'watch' | 'counter',
): void {
  const inkW = pal.isStorybook ? 2.7 : 2.3
  const w = rx * 1.80
  const h = ry * 1.56
  drawGroundAO(ctx, w * 0.53, h * 0.55, pal, 0.16)

  // Sturdy protruding trestle feet beneath left & right edges
  if (mode !== 'counter') {
    const footW = Math.min(18, w * 0.12)
    for (const fx of [-w * 0.38, w * 0.38]) {
      fillAndInk(ctx, () => ctx.roundRect(fx - footW * 0.5, -h * 0.55, footW, h * 1.10, 3), pal.woodShadow, pal, inkW * 0.85, rng)
    }
  }

  // Planked timber tabletop
  const planks = Math.max(3, Math.min(5, Math.round(h / 26)))
  drawWoodPlanks(ctx, -w * 0.5, -h * 0.5, w, h, planks, pal, inkW, rng, true)

  // End cleat pegs / nails
  for (const dx of [-w * 0.44, w * 0.44]) {
    for (const dy of [-h * 0.32, 0, h * 0.32]) fillCircle(ctx, dx, dy, 2.2, pal.ink, 0.65)
  }

  const propS = Math.min(w, h)
  if (mode === 'watch') {
    // Unrolled map scroll + compass lines + red wax seal + inkwell & quill
    const mw = Math.min(w * 0.46, propS * 0.84)
    const mh = Math.min(h * 0.62, propS * 0.64)
    ctx.save()
    ctx.rotate(-0.08 + variant * 0.14)
    fillAndInk(ctx, () => ctx.roundRect(-mw * 0.5, -mh * 0.5, mw, mh, 3), pal.paper, pal, 1.6, rng)
    // Rolled parchment scroll tubes at left/right
    fillAndInk(ctx, () => ctx.roundRect(-mw * 0.56, -mh * 0.52, 7, mh * 1.04, 3), pal.lightWood, pal, 1.3, rng)
    fillAndInk(ctx, () => ctx.roundRect(mw * 0.5 - 1, -mh * 0.52, 7, mh * 1.04, 3), pal.lightWood, pal, 1.3, rng)
    // Miniature hand-drawn map squiggles
    drawWobbledLine(ctx, -mw * 0.32, -mh * 0.15, mw * 0.28, -mh * 0.08, pal.softInk, 1.1, 4.5, rng, 0.72)
    drawWobbledLine(ctx, -mw * 0.25, mh * 0.16, mw * 0.25, mh * 0.12, pal.softInk, 1.0, 3.8, rng, 0.65)
    fillCircle(ctx, mw * 0.24, mh * 0.22, 3.5, pal.isPen ? pal.ink : pal.fabricPrimary)
    ctx.restore()
    // Inkwell & feather quill
    const ix = w * 0.30
    const iy = -h * 0.16
    fillAndInk(ctx, () => ctx.arc(ix, iy, 5.5, 0, TAU), pal.ink, pal, 1.4, rng)
    drawLine(ctx, ix, iy, ix + 15, iy - 13, pal.paper, 2.6, 0.9)
  } else if (mode === 'counter') {
    // Bar rail edge along front + cutting board, pitcher, mugs
    drawLine(ctx, -w * 0.46, h * 0.40, w * 0.46, h * 0.40, pal.metal, 3.4, 0.8)
    const bw = Math.min(w * 0.26, propS * 0.52)
    const bh = Math.min(h * 0.46, propS * 0.46)
    fillAndInk(ctx, () => ctx.roundRect(-w * 0.34, -bh * 0.5, bw, bh, 4), pal.lightWood, pal, 1.5, rng)
    // Cleaver/knife resting on cutting board
    drawLine(ctx, -w * 0.28, -bh * 0.2, -w * 0.14, bh * 0.18, pal.metalHighlight, 3.4, 0.95)
    // Two ale mugs & ceramic pitcher
    for (const [mx, my, mr] of [[w * 0.14, -h * 0.12, 7.5], [w * 0.28, h * 0.06, 6.5], [0, h * 0.08, 8.5]] as const) {
      fillAndInk(ctx, () => ctx.arc(mx, my, mr, 0, TAU), mr > 8 ? pal.stoneHighlight : pal.lightWood, pal, 1.5, rng)
      fillCircle(ctx, mx, my, mr * 0.58, mr > 8 ? pal.paper : pal.ember, 0.72)
    }
  } else {
    // Trestle table lived-in props (plate + mug or candle + mugs)
    if (variant === 0) {
      const pr = Math.min(14, propS * 0.18)
      fillAndInk(ctx, () => ctx.arc(-w * 0.18, -h * 0.04, pr, 0, TAU), pal.paper, pal, 1.5, rng)
      strokeInked(ctx, () => ctx.arc(-w * 0.18, -h * 0.04, pr * 0.66, 0, TAU), pal, 1.0, rng, pal.softInk)
      fillAndInk(ctx, () => ctx.arc(w * 0.20, h * 0.08, pr * 0.58, 0, TAU), pal.lightWood, pal, 1.5, rng)
      fillCircle(ctx, w * 0.20, h * 0.08, pr * 0.34, pal.ember, 0.78)
    } else {
      const cr = Math.min(9, propS * 0.12)
      fillAndInk(ctx, () => ctx.arc(0, 0, cr, 0, TAU), pal.paper, pal, 1.4, rng)
      fillCircle(ctx, 0, 0, cr * 0.45, pal.ember)
      fillAndInk(ctx, () => ctx.arc(-w * 0.26, h * 0.08, cr * 0.85, 0, TAU), pal.metal, pal, 1.4, rng)
      fillAndInk(ctx, () => ctx.arc(w * 0.25, -h * 0.10, cr * 0.85, 0, TAU), pal.lightWood, pal, 1.4, rng)
    }
  }
}

function paintBench(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, isStone: boolean, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.6 : 2.2
  const w = rx * 1.82
  const h = Math.min(ry * 1.38, rx * 0.82)
  drawGroundAO(ctx, w * 0.52, h * 0.56, pal, 0.15)

  if (isStone) {
    // Pedestal ends + carved stone bench slab with chamfer molding
    for (const sx of [-w * 0.36, w * 0.36]) {
      fillAndInk(ctx, () => ctx.roundRect(sx - 10, -h * 0.54, 20, h * 1.08, 3), pal.stoneShadow, pal, inkW * 0.8, rng)
    }
    const slab = makeRoundedBoxPts(-w * 0.5, -h * 0.48, w, h * 0.96, pal, rng)
    fillAndInk(ctx, () => tracePolygon(ctx, slab, true), pal.stone, pal, inkW, rng)
    fillAndInk(ctx, () => ctx.roundRect(-w * 0.43, -h * 0.34, w * 0.86, h * 0.68, 4), pal.stoneHighlight, pal, 1.3, rng, pal.softInk)
    // Weathering crack
    const cx = variant === 0 ? w * 0.16 : -w * 0.20
    drawWobbledLine(ctx, cx, -h * 0.46, cx + 6, h * 0.2, pal.softInk, 1.3, 3.0, rng, 0.65)
  } else {
    drawWoodPlanks(ctx, -w * 0.5, -h * 0.48, w, h * 0.96, 2, pal, inkW, rng, true)
    // Mortised leg tenon pegs
    for (const px of [-w * 0.34, w * 0.34]) {
      fillAndInk(ctx, () => ctx.roundRect(px - 4.5, -4.5, 9, 9, 2), pal.woodShadow, pal, 1.2, rng)
    }
  }
}

function paintStool(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const r = Math.min(rx, ry) * 0.86
  const inkW = pal.isStorybook ? 2.6 : 2.2
  drawGroundAO(ctx, r * 0.95, r * 0.95, pal, 0.16)

  // Three splayed wooden legs peeking around seat edge
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU - Math.PI * 0.5 + variant * 0.5
    fillAndInk(ctx, () => ctx.arc(Math.cos(a) * r * 0.72, Math.sin(a) * r * 0.72, r * 0.17, 0, TAU), pal.woodShadow, pal, 1.8, rng)
  }

  // Round turned timber seat
  const grad = ctx.createRadialGradient(-r * 0.22, -r * 0.22, r * 0.1, 0, 0, r * 0.78)
  grad.addColorStop(0, pal.lightWood)
  grad.addColorStop(0.65, pal.wood)
  grad.addColorStop(1, pal.woodShadow)
  fillAndInk(ctx, () => ctx.arc(0, 0, r * 0.74, 0, TAU), grad, pal, inkW, rng)
  strokeInked(ctx, () => ctx.arc(0, 0, r * 0.60, Math.PI * 0.95, Math.PI * 1.55), pal, 1.5, rng, pal.highlight)
  // Wood plank seam & 3 peg dowels
  drawWobbledLine(ctx, -r * 0.65, -2, r * 0.65, 2, pal.woodShadow, 1.4, 2.0, rng, 0.58)
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU - Math.PI * 0.5 + variant * 0.5
    fillCircle(ctx, Math.cos(a) * r * 0.42, Math.sin(a) * r * 0.42, 3.0, pal.ink, 0.72)
  }
}

function paintBed(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.7 : 2.3
  const w = rx * 1.72
  const h = ry * 1.76
  drawGroundAO(ctx, w * 0.53, h * 0.53, pal, 0.16)

  // Timber bedstead outer frame + heavy headboard at top (-Y)
  drawWoodPlanks(ctx, -w * 0.5, -h * 0.5, w, h, 3, pal, inkW, rng, false)
  const pad = Math.min(w, h) * 0.085
  // Crisp linen mattress sheet
  fillAndInk(ctx, () => ctx.roundRect(-w * 0.5 + pad, -h * 0.5 + pad * 1.35, w - pad * 2, h - pad * 2.35, 6), pal.paper, pal, 1.7, rng)

  // Fluffy pillow(s) with subtle indentation folds
  const pw = w - pad * 3.4
  const ph = Math.min(h * 0.22, 36)
  const py = -h * 0.5 + pad * 1.85
  if (w > h * 1.1) {
    // Double bed: twin pillows
    const singleW = pw * 0.46
    for (const sx of [-pw * 0.25, pw * 0.25]) {
      fillAndInk(ctx, () => ctx.roundRect(sx - singleW * 0.5, py, singleW, ph, 7), pal.highlight, pal, 1.6, rng)
      drawWobbledLine(ctx, sx - singleW * 0.25, py + ph * 0.5, sx + singleW * 0.25, py + ph * 0.5, pal.softInk, 1.1, 1.8, rng, 0.42)
    }
  } else {
    fillAndInk(ctx, () => ctx.roundRect(-pw * 0.5, py, pw, ph, 8), pal.highlight, pal, 1.6, rng)
    drawWobbledLine(ctx, -pw * 0.26, py + ph * 0.5, pw * 0.26, py + ph * 0.5, pal.softInk, 1.1, 2.0, rng, 0.42)
  }

  // Quilted folded blanket
  const by = py + ph + pad * 0.65
  const bh = (h * 0.5 - pad) - by
  const bx = -w * 0.5 + pad * 0.9
  const bw = w - pad * 1.8
  const quiltColor = variant === 0 ? pal.fabricPrimary : mixColor(pal.fabricPrimary, pal.fabricSecondary, 0.35)
  const quiltGrad = ctx.createLinearGradient(bx, by, bx + bw * 0.4, by + bh)
  quiltGrad.addColorStop(0, lighten(quiltColor, 0.14))
  quiltGrad.addColorStop(0.6, quiltColor)
  quiltGrad.addColorStop(1, darken(quiltColor, 0.20))
  fillAndInk(ctx, () => ctx.roundRect(bx, by, bw, bh, 7), quiltGrad, pal, inkW * 0.9, rng)

  // Folded top linen cuff + quilt stitching lines
  fillAndInk(ctx, () => ctx.roundRect(bx + 1, by - 4, bw - 2, Math.max(10, bh * 0.18), 4), pal.fabricSecondary, pal, 1.6, rng)
  for (let i = 1; i <= 3; i++) {
    const fx = bx + (bw * i) / 4
    drawWobbledLine(ctx, fx, by + bh * 0.22, fx + (rng() - 0.5) * 6, by + bh - 6, pal.ink, 1.15, 2.4, rng, 0.36)
  }
  // Corner bedpost knobs
  for (const cx of [-w * 0.47, w * 0.47]) {
    for (const cy of [-h * 0.47, h * 0.47]) fillAndInk(ctx, () => ctx.arc(cx, cy, 5.2, 0, TAU), pal.lightWood, pal, 1.6, rng)
  }
}

function paintBedroll(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.5 : 2.1
  const w = rx * 1.56
  const h = ry * 1.68
  drawGroundAO(ctx, w * 0.52, h * 0.52, pal, 0.14)

  const matFill = variant === 0 ? pal.fabricPrimary : pal.wood
  const matPts = makeRoundedBoxPts(-w * 0.5, -h * 0.46, w, h * 0.92, pal, rng)
  fillAndInk(ctx, () => tracePolygon(ctx, matPts, true), matFill, pal, inkW, rng)

  // Rolled blanket bolster at top (-Y)
  const rollH = Math.min(h * 0.28, 34)
  fillAndInk(ctx, () => ctx.roundRect(-w * 0.52, -h * 0.48, w * 1.04, rollH, 10), pal.fabricSecondary, pal, inkW, rng)
  // Leather straps & brass buckles binding the roll
  for (const sx of [-w * 0.26, w * 0.26]) {
    fillAndInk(ctx, () => ctx.rect(sx - 4, -h * 0.49, 8, rollH + 2), pal.woodShadow, pal, 1.3, rng)
    fillAndInk(ctx, () => ctx.rect(sx - 5.5, -h * 0.48 + rollH * 0.35, 11, 7), pal.ember, pal, 1.1, rng)
  }
  // Soft blanket folds
  for (let i = -1; i <= 1; i++) {
    drawWobbledLine(ctx, i * w * 0.24, -h * 0.14, i * w * 0.22, h * 0.38, pal.ink, 1.2, 3.0, rng, 0.38)
  }
}

function paintBarrel(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, isOpen: boolean, variant: number, rng: Rng): void {
  const r = Math.min(rx, ry) * 0.90
  const inkW = pal.isStorybook ? 2.8 : 2.3
  drawGroundAO(ctx, r * 0.98, r * 0.98, pal, 0.17)

  // Outer iron hoop rim with rivets
  fillAndInk(ctx, () => ctx.arc(0, 0, r * 0.92, 0, TAU), pal.metal, pal, inkW, rng)
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + variant * 0.4
    fillCircle(ctx, Math.cos(a) * r * 0.83, Math.sin(a) * r * 0.83, 2.4, pal.metalHighlight, 0.8)
  }

  // Inner coopered lid or dark amber ale interior
  const innerR = r * 0.74
  if (isOpen) {
    const aleGrad = ctx.createRadialGradient(-innerR * 0.2, -innerR * 0.2, 3, 0, 0, innerR)
    aleGrad.addColorStop(0, pal.isPen ? pal.wood : pal.ember)
    aleGrad.addColorStop(0.65, pal.woodShadow)
    aleGrad.addColorStop(1, darken(pal.woodShadow, 0.5))
    fillAndInk(ctx, () => ctx.arc(0, 0, innerR, 0, TAU), aleGrad, pal, inkW * 0.9, rng)
    // Curved meniscus highlight & foam bubbles
    ctx.save()
    ctx.strokeStyle = withAlpha(pal.highlight, 0.65)
    ctx.lineWidth = 2.2
    ctx.beginPath()
    ctx.arc(0, 0, innerR * 0.66, Math.PI * 0.95, Math.PI * 1.48)
    ctx.stroke()
    ctx.restore()
    for (const [bx, by, br] of [[-12, -16, 4.5], [14, -8, 3.2], [-4, 15, 3.8]] as const) {
      fillCircle(ctx, bx, by, br, pal.paper, 0.65)
    }
  } else {
    ctx.save()
    ctx.beginPath()
    ctx.arc(0, 0, innerR, 0, TAU)
    const lidGrad = ctx.createRadialGradient(-innerR * 0.25, -innerR * 0.25, 4, 0, 0, innerR)
    lidGrad.addColorStop(0, pal.lightWood)
    lidGrad.addColorStop(0.7, pal.wood)
    lidGrad.addColorStop(1, pal.woodShadow)
    ctx.fillStyle = lidGrad
    ctx.fill()
    ctx.clip()
    // Coopered plank staves
    for (const sx of [-innerR * 0.48, 0, innerR * 0.48]) {
      drawWobbledLine(ctx, sx, -innerR, sx, innerR, pal.ink, 1.6, 1.4, rng, 0.72)
    }
    if (pal.isPen) {
      drawHatchBlock(ctx, innerR * 0.3, innerR * 0.3, innerR * 0.65, innerR * 0.65, -Math.PI * 0.25, 5.5, pal.softInk, 0.95, 0.34, rng)
    }
    ctx.restore()
    strokeInked(ctx, () => ctx.arc(0, 0, innerR, 0, TAU), pal, inkW * 0.9, rng)
    // Wooden bung plug
    const bx = variant === 0 ? innerR * 0.26 : -innerR * 0.24
    const by = variant === 0 ? -innerR * 0.18 : innerR * 0.22
    fillAndInk(ctx, () => ctx.arc(bx, by, r * 0.12, 0, TAU), pal.woodShadow, pal, 1.7, rng)
  }
}

function paintCrate(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.7 : 2.3
  const s = Math.min(rx, ry) * 1.68
  drawGroundAO(ctx, s * 0.54, s * 0.54, pal, 0.16)

  // Inner slatted wood planks
  drawWoodPlanks(ctx, -s * 0.5, -s * 0.5, s, s, 4, pal, inkW, rng, variant === 0)

  // Diagonal cross-brace batten
  const diag = s * 0.11
  const braceA: Pt[] = [
    [-s * 0.42, -s * 0.34], [-s * 0.34, -s * 0.42],
    [s * 0.42, s * 0.34], [s * 0.34, s * 0.42],
  ]
  fillAndInk(ctx, () => tracePolygon(ctx, braceA, true), pal.lightWood, pal, inkW * 0.8, rng)
  if (variant === 1) {
    const braceB: Pt[] = [
      [s * 0.34, -s * 0.42], [s * 0.42, -s * 0.34],
      [-s * 0.34, s * 0.42], [-s * 0.42, s * 0.34],
    ]
    fillAndInk(ctx, () => tracePolygon(ctx, braceB, true), pal.lightWood, pal, inkW * 0.8, rng)
  }

  // Raised perimeter framing rails + corner iron nails
  const rail = Math.max(10, diag * 1.15)
  fillAndInk(ctx, () => ctx.rect(-s * 0.5, -s * 0.5, s, rail), pal.lightWood, pal, inkW * 0.85, rng)
  fillAndInk(ctx, () => ctx.rect(-s * 0.5, s * 0.5 - rail, s, rail), pal.lightWood, pal, inkW * 0.85, rng)
  fillAndInk(ctx, () => ctx.rect(-s * 0.5, -s * 0.5 + rail, rail, s - rail * 2), pal.lightWood, pal, inkW * 0.85, rng)
  fillAndInk(ctx, () => ctx.rect(s * 0.5 - rail, -s * 0.5 + rail, rail, s - rail * 2), pal.lightWood, pal, inkW * 0.85, rng)
  for (const nx of [-s * 0.5 + rail * 0.5, s * 0.5 - rail * 0.5]) {
    for (const ny of [-s * 0.5 + rail * 0.5, s * 0.5 - rail * 0.5]) {
      fillCircle(ctx, nx, ny, 2.8, pal.ink, 0.82)
    }
  }
}

function paintGrainSack(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const r = Math.min(rx, ry) * 0.90
  const inkW = pal.isStorybook ? 2.7 : 2.3
  const burlap = pal.isPen ? pal.paper : mixColor(pal.lightWood, pal.paper, 0.45)
  drawGroundAO(ctx, r * 0.86, r * 0.92, pal, 0.16)

  // Plump organic bulging sack body
  const tilt = variant === 0 ? -0.1 : 0.12
  ctx.save()
  ctx.rotate(tilt)
  const bodyPts: Pt[] = [
    [-r * 0.24, -r * 0.52], [r * 0.24, -r * 0.52],
    [r * 0.68, -r * 0.14], [r * 0.74, r * 0.44],
    [r * 0.48, r * 0.84], [0, r * 0.88], [-r * 0.48, r * 0.84],
    [-r * 0.74, r * 0.44], [-r * 0.68, -r * 0.14],
  ]
  ctx.save()
  ctx.beginPath()
  traceSmoothClosed(ctx, bodyPts)
  const grad = ctx.createRadialGradient(-r * 0.22, -r * 0.05, r * 0.08, 0, r * 0.15, r * 0.92)
  grad.addColorStop(0, lighten(burlap, 0.16))
  grad.addColorStop(0.65, burlap)
  grad.addColorStop(1, darken(burlap, 0.24))
  ctx.fillStyle = grad
  ctx.fill()
  ctx.clip()
  // Woven burlap crease lines & shaded weave hatching
  drawWobbledLine(ctx, -r * 0.28, -r * 0.22, -r * 0.36, r * 0.56, pal.woodShadow, 1.4, 3.0, rng, 0.48)
  drawWobbledLine(ctx, r * 0.18, -r * 0.20, r * 0.30, r * 0.60, pal.woodShadow, 1.4, 3.0, rng, 0.48)
  drawHatchBlock(ctx, r * 0.28, r * 0.42, r * 0.56, r * 0.52, -Math.PI * 0.24, 6.2, pal.softInk, 0.9, pal.isPen ? 0.36 : 0.22, rng)
  ctx.restore()
  strokeInked(ctx, () => traceSmoothClosed(ctx, bodyPts), pal, inkW, rng)

  // Ruffled gathered top fabric & braided twine tie
  const flarePts: Pt[] = [
    [-r * 0.22, -r * 0.50], [-r * 0.34, -r * 0.82], [-r * 0.06, -r * 0.76],
    [r * 0.14, -r * 0.88], [r * 0.34, -r * 0.74], [r * 0.22, -r * 0.50],
  ]
  fillAndInk(ctx, () => traceSmoothClosed(ctx, flarePts), lighten(burlap, 0.12), pal, inkW * 0.85, rng)
  fillAndInk(ctx, () => ctx.roundRect(-r * 0.28, -r * 0.56, r * 0.56, r * 0.14, 4), pal.woodShadow, pal, 1.7, rng)
  ctx.restore()
}

function paintHearthOrForge(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, isForge: boolean, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.7 : 2.3
  const w = rx * 1.82
  const h = ry * 1.66
  drawGroundAO(ctx, w * 0.53, h * 0.53, pal, 0.18)

  // Heavy dressed ashlar stone hearth base
  const outer = makeRoundedBoxPts(-w * 0.5, -h * 0.5, w, h, pal, rng)
  fillAndInk(ctx, () => tracePolygon(ctx, outer, true), isForge ? darken(pal.stone, 0.14) : pal.stone, pal, inkW, rng)

  // Individual stone masonry joints around perimeter
  for (let i = -1; i <= 1; i++) {
    const jx = i * w * 0.26
    drawLine(ctx, jx, -h * 0.48, jx, -h * 0.28, pal.ink, 1.5, 0.65)
    drawLine(ctx, jx, h * 0.28, jx, h * 0.48, pal.ink, 1.5, 0.65)
  }
  drawLine(ctx, -w * 0.48, -h * 0.46, w * 0.48, -h * 0.46, pal.stoneHighlight, 2.2, 0.55)

  // Recessed dark firebox pit with glowing coal bed
  const pitW = w * 0.62
  const pitH = h * 0.56
  const pitX = isForge ? -w * 0.36 : -pitW * 0.5
  fillAndInk(ctx, () => ctx.roundRect(pitX, -pitH * 0.5, pitW, pitH, 5), darken(pal.metal, 0.62), pal, inkW * 0.9, rng)

  // Glowing coal chunks & warm fire core
  const fireCx = pitX + pitW * 0.5
  ctx.save()
  ctx.translate(fireCx, 0)
  paintFireCore(ctx, Math.min(pitW, pitH) * 0.42, pal, rng)
  ctx.restore()

  // Iron grate bars over masonry stove, or leather bellows beside forge
  if (!isForge) {
    for (let b = -2; b <= 2; b++) {
      const bx = fireCx + b * pitW * 0.16
      drawLine(ctx, bx, -pitH * 0.46, bx, pitH * 0.46, pal.metal, 2.4, 0.72)
    }
    // Corner chimney flue collar
    const fx = (variant === 0 ? 1 : -1) * w * 0.36
    fillAndInk(ctx, () => ctx.roundRect(fx - 12, -h * 0.44, 24, 22, 3), pal.stoneHighlight, pal, 1.7, rng)
    fillCircle(ctx, fx, -h * 0.33, 5.5, pal.ink)
  } else {
    // Blacksmith bellows resting on right side
    const bx = w * 0.34
    const bellows: Pt[] = [[bx - 16, -2], [bx + 12, -h * 0.32], [bx + 18, 0], [bx + 12, h * 0.32]]
    fillAndInk(ctx, () => tracePolygon(ctx, bellows, true), pal.wood, pal, 1.8, rng)
    drawLine(ctx, bx - 16, 0, bx - 26, 0, pal.metal, 3.5, 0.95)
  }
}

function paintCauldron(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const r = Math.min(rx, ry) * 0.88
  const inkW = pal.isStorybook ? 2.8 : 2.3
  drawGroundAO(ctx, r * 0.96, r * 0.96, pal, 0.18)

  // Twin side iron loop handles
  for (const side of [-1, 1]) {
    strokeInked(ctx, () => ctx.ellipse(side * r * 0.84, 0, r * 0.16, r * 0.24, 0, 0, TAU), pal, 4.2, rng, pal.metal)
    strokeInked(ctx, () => ctx.ellipse(side * r * 0.84, 0, r * 0.16, r * 0.24, 0, 0, TAU), pal, 1.5, rng)
  }

  // Cast iron outer rim
  fillAndInk(ctx, () => ctx.arc(0, 0, r * 0.82, 0, TAU), pal.metal, pal, inkW, rng)
  strokeInked(ctx, () => ctx.arc(0, 0, r * 0.72, Math.PI * 0.95, Math.PI * 1.55), pal, 2.0, rng, pal.metalHighlight)

  // Bubbling stew / brew inside
  const brewR = r * 0.62
  const brewColor = pal.isPen
    ? pal.wood
    : (variant === 0 ? pal.foliage('shrub')[1] : pal.ember)
  const brewGrad = ctx.createRadialGradient(-brewR * 0.15, -brewR * 0.15, 4, 0, 0, brewR)
  brewGrad.addColorStop(0, lighten(brewColor, 0.28))
  brewGrad.addColorStop(0.7, brewColor)
  brewGrad.addColorStop(1, darken(brewColor, 0.42))
  fillAndInk(ctx, () => ctx.arc(0, 0, brewR, 0, TAU), brewGrad, pal, inkW * 0.9, rng)

  // Bubble rings
  for (const [bx, by, br] of [[-14, -12, 8], [14, 6, 6.5], [-4, 18, 5.5], [10, -16, 4.5]] as const) {
    fillCircle(ctx, bx, by, br, lighten(brewColor, 0.4), 0.7)
    strokeInked(ctx, () => ctx.arc(bx, by, br, 0, TAU), pal, 1.2, rng, pal.softInk)
  }
}

function paintAnvil(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const r = Math.min(rx, ry) * 0.92
  const inkW = pal.isStorybook ? 2.7 : 2.3
  drawGroundAO(ctx, r * 0.88, r * 0.88, pal, 0.18)

  // Sawn oak timber stump base with concentric growth rings
  const stumpPts = makeCauliflowerRing(0, 0, r * 0.74, r * 0.72, 10, 0.08, rng)
  fillAndInk(ctx, () => traceSmoothClosed(ctx, stumpPts), pal.lightWood, pal, inkW, rng)
  strokeInked(ctx, () => ctx.arc(0, 0, r * 0.56, 0, TAU), pal, 1.2, rng, pal.woodShadow)
  strokeInked(ctx, () => ctx.arc(0, 0, r * 0.36, 0, TAU), pal, 1.1, rng, pal.woodShadow)

  // Classic horned blacksmith iron anvil silhouette
  const flip = variant === 0 ? 1 : -1
  const anvil: Pt[] = [
    [-flip * r * 0.92, 0],
    [-flip * r * 0.42, -r * 0.24],
    [-flip * r * 0.38, -r * 0.40],
    [flip * r * 0.36, -r * 0.40],
    [flip * r * 0.42, -r * 0.24],
    [flip * r * 0.82, -r * 0.24],
    [flip * r * 0.82, r * 0.24],
    [flip * r * 0.42, r * 0.24],
    [flip * r * 0.36, r * 0.40],
    [-flip * r * 0.38, r * 0.40],
    [-flip * r * 0.42, r * 0.24],
  ]
  const metalGrad = ctx.createLinearGradient(0, -r * 0.4, 0, r * 0.4)
  metalGrad.addColorStop(0, pal.metalHighlight)
  metalGrad.addColorStop(0.5, pal.metal)
  metalGrad.addColorStop(1, darken(pal.metal, 0.35))
  fillAndInk(ctx, () => tracePolygon(ctx, anvil, true), metalGrad, pal, inkW, rng)

  // Polished steel top glint & hardy square hole
  drawLine(ctx, -flip * r * 0.30, -r * 0.24, flip * r * 0.30, -r * 0.24, pal.highlight, 2.2, 0.65)
  fillAndInk(ctx, () => ctx.rect(flip * r * 0.52 - 5, -5, 10, 10), pal.ink, pal, 1.2, rng)
}

function paintToolRack(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const inkW = pal.isStorybook ? 2.5 : 2.1
  const w = rx * 1.82
  const h = Math.min(ry * 1.32, rx * 0.96)
  drawGroundAO(ctx, w * 0.52, h * 0.54, pal, 0.14)

  // Heavy timber rack plank
  drawWoodPlanks(ctx, -w * 0.5, -h * 0.46, w, h * 0.92, 2, pal, inkW, rng, true)

  // 3–4 miniature workshop tools (hammer, tongs, axe/cleaver, chisel)
  const count = w > 170 ? 4 : 3
  for (let i = 0; i < count; i++) {
    const tx = -w * 0.34 + (i / (count - 1)) * (w * 0.68)
    // Wooden handle
    fillAndInk(ctx, () => ctx.roundRect(tx - 3.5, -h * 0.24, 7, h * 0.62, 2), pal.lightWood, pal, 1.4, rng)
    const kind = (i + variant) % 3
    if (kind === 0) {
      // Blacksmith hammer head
      fillAndInk(ctx, () => ctx.roundRect(tx - 11, -h * 0.36, 22, 12, 3), pal.metal, pal, 1.5, rng)
      drawLine(ctx, tx - 8, -h * 0.33, tx + 8, -h * 0.33, pal.metalHighlight, 1.5, 0.65)
    } else if (kind === 1) {
      // Axe / cleaver blade
      const blade: Pt[] = [[tx - 3, -h * 0.34], [tx + 12, -h * 0.38], [tx + 14, -h * 0.14], [tx - 3, -h * 0.18]]
      fillAndInk(ctx, () => tracePolygon(ctx, blade, true), pal.metalHighlight, pal, 1.5, rng)
    } else {
      // Iron tongs pincers
      strokeInked(ctx, () => ctx.arc(tx, -h * 0.28, 7.5, Math.PI * 0.15, Math.PI * 0.85, true), pal, 2.8, rng, pal.metal)
      fillCircle(ctx, tx, -h * 0.16, 3.0, pal.metalHighlight)
    }
  }
}

function paintTableware(ctx: Context, rx: number, ry: number, pal: ResolvedPalette, variant: number, rng: Rng): void {
  const r = Math.min(rx, ry) * 0.90
  const inkW = pal.isStorybook ? 2.4 : 2.0
  drawGroundAO(ctx, r * 0.88, r * 0.82, pal, 0.12)

  // Ceramic dinner plate with raised rim & bread/roast garnish
  const px = -r * 0.10
  const pr = r * 0.56
  fillAndInk(ctx, () => ctx.arc(px, 0, pr, 0, TAU), pal.stoneHighlight, pal, inkW, rng)
  fillAndInk(ctx, () => ctx.arc(px, 0, pr * 0.74, 0, TAU), pal.paper, pal, 1.3, rng, pal.softInk)
  if (variant === 0) {
    fillAndInk(ctx, () => ctx.ellipse(px - 4, 2, pr * 0.36, pr * 0.24, -0.3, 0, TAU), pal.wood, pal, 1.3, rng)
    fillCircle(ctx, px + 8, -8, pr * 0.14, pal.foliage('shrub')[1], 0.85)
  } else {
    fillAndInk(ctx, () => ctx.arc(px, 0, pr * 0.38, 0, TAU), pal.ember, pal, 1.2, rng)
  }

  // Flanking pewter cutlery (fork on left, knife on right)
  const fx = -r * 0.80
  drawLine(ctx, fx, -r * 0.42, fx, r * 0.44, pal.metal, 3.6, 1)
  for (const dx of [-3.5, 0, 3.5]) drawLine(ctx, fx + dx, -r * 0.46, fx + dx, -r * 0.24, pal.ink, 1.5, 0.9)
  const kx = r * 0.56
  drawLine(ctx, kx, r * 0.06, kx, r * 0.48, pal.wood, 4.2, 1)
  fillAndInk(ctx, () => ctx.roundRect(kx - 2.5, -r * 0.42, 5.5, r * 0.48, 2), pal.metalHighlight, pal, 1.3, rng)

  // Foamy ale tankard at upper-right
  const mx = r * 0.62
  const my = -r * 0.44
  const mr = r * 0.24
  strokeInked(ctx, () => ctx.arc(mx + mr * 0.85, my, mr * 0.42, -Math.PI * 0.5, Math.PI * 0.5), pal, 3.2, rng, pal.woodShadow)
  fillAndInk(ctx, () => ctx.arc(mx, my, mr, 0, TAU), pal.lightWood, pal, inkW * 0.85, rng)
  fillCircle(ctx, mx, my, mr * 0.68, pal.ember, 0.82)
  fillCircle(ctx, mx - 2, my - 2, mr * 0.34, pal.highlight, 0.82)
}

// ---------------------------------------------------------------------------
// Master Dispatcher
// ---------------------------------------------------------------------------

function bakeSprite(
  ctx: Context,
  width: number,
  height: number,
  category: PropCategory,
  recipe: CartographyStyleRecipe,
  variant: number,
  aged: boolean,
  tint: string | undefined,
  rng: Rng,
): void {
  const pal = buildPalette(recipe, aged, tint)
  const pad = Math.round(Math.min(width, height) * 0.08)
  const rx = Math.max(20, width * 0.5 - pad)
  const ry = Math.max(20, height * 0.5 - pad)

  ctx.save()
  ctx.clearRect(0, 0, width, height)
  ctx.translate(width * 0.5, height * 0.5)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  switch (category) {
    case 'broadleaf-tree': paintBroadleafTree(ctx, rx, ry, pal, variant, rng); break
    case 'pine-tree': paintPineTree(ctx, rx, ry, pal, variant, rng); break
    case 'willow-tree': paintWillowTree(ctx, rx, ry, pal, variant, rng); break
    case 'dead-tree': paintDeadTree(ctx, rx, ry, pal, variant, rng); break
    case 'shrub': paintShrub(ctx, rx, ry, pal, variant, rng); break
    case 'fern': paintFern(ctx, rx, ry, pal, variant, rng); break
    case 'grass-tuft': paintGrassTuft(ctx, rx, ry, pal, variant, rng); break
    case 'flower-patch': paintFlowerPatch(ctx, rx, ry, pal, variant, rng); break
    case 'boulder': paintBoulder(ctx, rx, ry, pal, variant, rng); break
    case 'rubble-pile': paintRubblePile(ctx, rx, ry, pal, variant, rng); break
    case 'fallen-log': paintFallenLog(ctx, rx, ry, pal, variant, rng); break

    case 'stone-well': paintStoneWell(ctx, rx, ry, pal, variant, rng); break
    case 'market-stall': paintMarketStall(ctx, rx, ry, pal, variant, rng); break
    case 'tent': paintTent(ctx, rx, ry, pal, variant, rng); break
    case 'handcart': paintHandcart(ctx, rx, ry, pal, variant, rng); break
    case 'wooden-fence': paintWoodenFence(ctx, rx, ry, pal, variant, rng); break
    case 'bridge-rail': paintBridgeRail(ctx, rx, ry, pal, variant, rng); break
    case 'hay-bale': paintHayBale(ctx, rx, ry, pal, variant, rng); break
    case 'street-lamp': paintStreetLamp(ctx, rx, ry, pal, variant, rng); break
    case 'lantern': paintLantern(ctx, rx, ry, pal, variant, rng); break
    case 'brazier': paintBrazier(ctx, rx, ry, pal, variant, rng); break
    case 'campfire': paintCampfire(ctx, rx, ry, pal, variant, rng); break
    case 'notice-board': paintNoticeBoard(ctx, rx, ry, pal, variant, rng); break
    case 'trail-sign': paintTrailSign(ctx, rx, ry, pal, variant, rng); break

    case 'trestle-table': paintTrestleTable(ctx, rx, ry, pal, variant, rng, 'trestle'); break
    case 'watch-table': paintTrestleTable(ctx, rx, ry, pal, variant, rng, 'watch'); break
    case 'counter-kitchen': paintTrestleTable(ctx, rx, ry, pal, variant, rng, 'counter'); break
    case 'wooden-bench': paintBench(ctx, rx, ry, pal, false, variant, rng); break
    case 'stone-bench': paintBench(ctx, rx, ry, pal, true, variant, rng); break
    case 'stool': paintStool(ctx, rx, ry, pal, variant, rng); break
    case 'bed': paintBed(ctx, rx, ry, pal, variant, rng); break
    case 'bedroll': paintBedroll(ctx, rx, ry, pal, variant, rng); break
    case 'barrel': paintBarrel(ctx, rx, ry, pal, false, variant, rng); break
    case 'open-cask': paintBarrel(ctx, rx, ry, pal, true, variant, rng); break
    case 'crate': paintCrate(ctx, rx, ry, pal, variant, rng); break
    case 'grain-sack': paintGrainSack(ctx, rx, ry, pal, variant, rng); break
    case 'stove-masonry': paintHearthOrForge(ctx, rx, ry, pal, false, variant, rng); break
    case 'forge': paintHearthOrForge(ctx, rx, ry, pal, true, variant, rng); break
    case 'cauldron': paintCauldron(ctx, rx, ry, pal, variant, rng); break
    case 'anvil': paintAnvil(ctx, rx, ry, pal, variant, rng); break
    case 'tool-rack': paintToolRack(ctx, rx, ry, pal, variant, rng); break
    case 'tableware': paintTableware(ctx, rx, ry, pal, variant, rng); break

    default: break
  }

  ctx.restore()
}
