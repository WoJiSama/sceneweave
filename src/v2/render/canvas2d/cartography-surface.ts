import {
  CARTOGRAPHY_STYLES,
  cartographyHash,
  escarpmentTrace,
  isLayerHidden,
  pointInPolygonMm,
  resolveBuildingProfile,
  type ArtStyle2D,
  type BoundsMm,
  type BuildingV2,
  type CartographyStyleId,
  type EscarpmentV2,
  type PathV2,
  type PointMm,
  type RoomV2,
  type TerrainAreaV2,
  type WorldViewV2,
} from '@sceneweave/core'
import type { mapLight } from '@sceneweave/terrain'
import { boundsOfPlanPoints, overlapBounds } from './spatial-index2d.js'

type Context = CanvasRenderingContext2D

const TAU = Math.PI * 2
const PAPER_TILE_PX = 256
const PAPER_TILE_WORLD_MM = 4096

export interface PaperGrainOptions {
  readonly aged?: boolean
  readonly opacityScale?: number
}

const paperTileCache = new WeakMap<Document, Map<string, HTMLCanvasElement>>()
const paperPatternCache = new WeakMap<Context, WeakMap<HTMLCanvasElement, CanvasPattern>>()

function seededRng(seed: number | string): () => number {
  const base = cartographyHash(seed)
  let step = 0
  return () => {
    step = (step + 1) | 0
    return cartographyHash((base + Math.imul(step, 0x9e3779b9)) | 0) / 4294967296
  }
}

function safePixelMm(pixel: number): number {
  return Number.isFinite(pixel) && pixel > 0 ? pixel : 20
}

function dedupePoints(points: readonly PointMm[], closed: boolean): PointMm[] {
  const out: PointMm[] = []
  for (const pt of points) {
    const prev = out[out.length - 1]
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 1e-3) {
      out.push({ x: pt.x, y: pt.y })
    }
  }
  if (closed && out.length > 1) {
    const first = out[0]
    const last = out[out.length - 1]
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-3) out.pop()
  }
  return out
}

function signedPolygonArea(points: readonly PointMm[]): number {
  let area = 0
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    area += points[j].x * points[i].y - points[i].x * points[j].y
  }
  return area * 0.5
}

/** Round polygon or polyline corners with bounded quadratic Bezier fillets. */
function buildFilletedCurve(
  points: readonly PointMm[],
  maxFilletMm: number,
  closed: boolean,
  stepsPerCorner = 4,
): PointMm[] {
  const clean = dedupePoints(points, closed)
  if (clean.length < (closed ? 3 : 2)) return clean
  if (!closed && clean.length === 2) return clean
  if (maxFilletMm <= 0) return clean

  const n = clean.length
  const out: PointMm[] = []
  const pushPoint = (x: number, y: number) => {
    const prev = out[out.length - 1]
    if (!prev || Math.hypot(x - prev.x, y - prev.y) > 0.5) out.push({ x, y })
  }

  if (!closed) pushPoint(clean[0].x, clean[0].y)

  const startIndex = closed ? 0 : 1
  const endIndex = closed ? n : n - 1
  for (let i = startIndex; i < endIndex; i++) {
    const prev = clean[(i - 1 + n) % n]
    const curr = clean[i]
    const next = clean[(i + 1) % n]
    const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y)
    const d2 = Math.hypot(next.x - curr.x, next.y - curr.y)
    if (d1 < 1e-3 || d2 < 1e-3) {
      pushPoint(curr.x, curr.y)
      continue
    }
    const r = Math.min(d1 * 0.38, d2 * 0.38, maxFilletMm)
    if (r < 4) {
      pushPoint(curr.x, curr.y)
      continue
    }
    const p1x = curr.x + ((prev.x - curr.x) * r) / d1
    const p1y = curr.y + ((prev.y - curr.y) * r) / d1
    const p2x = curr.x + ((next.x - curr.x) * r) / d2
    const p2y = curr.y + ((next.y - curr.y) * r) / d2

    pushPoint(p1x, p1y)
    for (let s = 1; s <= stepsPerCorner; s++) {
      const t = s / stepsPerCorner
      const mt = 1 - t
      const qx = mt * mt * p1x + 2 * mt * t * curr.x + t * t * p2x
      const qy = mt * mt * p1y + 2 * mt * t * curr.y + t * t * p2y
      pushPoint(qx, qy)
    }
  }

  if (!closed) pushPoint(clean[n - 1].x, clean[n - 1].y)
  return out
}

interface SampledPolyline {
  readonly points: readonly PointMm[]
  readonly lengths: readonly number[]
  readonly totalLength: number
}

function buildSampledPolyline(points: readonly PointMm[], closed = false): SampledPolyline {
  const pts = closed && points.length > 1 ? [...points, points[0]] : points
  const lengths: number[] = [0]
  let total = 0
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    lengths.push(total)
  }
  return { points: pts, lengths, totalLength: total }
}

interface CurveSample {
  readonly x: number
  readonly y: number
  readonly tx: number
  readonly ty: number
  readonly nx: number
  readonly ny: number
}

function samplePolylineAt(curve: SampledPolyline, dist: number): CurveSample {
  const { points, lengths, totalLength } = curve
  if (points.length < 2 || totalLength <= 1e-6) {
    const p = points[0] ?? { x: 0, y: 0 }
    return { x: p.x, y: p.y, tx: 1, ty: 0, nx: 0, ny: 1 }
  }
  const clamped = Math.max(0, Math.min(totalLength, dist))
  let lo = 0
  let hi = lengths.length - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (lengths[mid] <= clamped) lo = mid
    else hi = mid - 1
  }
  const a = points[lo]
  const b = points[lo + 1]
  const segLen = Math.max(1e-6, lengths[lo + 1] - lengths[lo])
  const t = (clamped - lengths[lo]) / segLen
  const tx = (b.x - a.x) / segLen
  const ty = (b.y - a.y) / segLen
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    tx,
    ty,
    nx: -ty,
    ny: tx,
  }
}

function tracePoints(ctx: Context, points: readonly PointMm[], closed: boolean): void {
  if (!points.length) return
  ctx.moveTo(points[0].x, points[0].y)
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y)
  if (closed) ctx.closePath()
}

function computeRingInwardNormals(ring: readonly PointMm[]): PointMm[] {
  const n = ring.length
  if (n < 3) return ring.map(() => ({ x: 0, y: 0 }))
  const area = signedPolygonArea(ring)
  const sign = area >= 0 ? 1 : -1
  const edgeNormals: PointMm[] = []
  for (let i = 0; i < n; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % n]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy)
    edgeNormals.push(len > 1e-6 ? { x: (-sign * dy) / len, y: (sign * dx) / len } : { x: 0, y: 0 })
  }
  const vertexNormals: PointMm[] = []
  for (let i = 0; i < n; i++) {
    const prev = edgeNormals[(i - 1 + n) % n]
    const curr = edgeNormals[i]
    const vx = prev.x + curr.x
    const vy = prev.y + curr.y
    const len = Math.hypot(vx, vy)
    vertexNormals.push(len > 1e-6 ? { x: vx / len, y: vy / len } : curr)
  }
  return vertexNormals
}

function createPaperGrainTile(doc: Document, styleId: CartographyStyleId, aged: boolean): HTMLCanvasElement | undefined {
  let byKey = paperTileCache.get(doc)
  if (!byKey) {
    byKey = new Map()
    paperTileCache.set(doc, byKey)
  }
  const cacheKey = `${styleId}:${aged ? 'aged' : 'fresh'}`
  const existing = byKey.get(cacheKey)
  if (existing) return existing

  const canvas = doc.createElement('canvas')
  canvas.width = PAPER_TILE_PX
  canvas.height = PAPER_TILE_PX
  // This tile is drawn into once and sampled by a repeating pattern. Asking
  // for a readback-optimized context can force the main map canvas onto a
  // software path in Chromium. The tile never calls getImageData, so the
  // default accelerated context is the correct choice.
  const tileCtx = canvas.getContext('2d')
  if (!tileCtx) return undefined

  const recipe = CARTOGRAPHY_STYLES[styleId]
  const paper = recipe.paper
  const rng = seededRng(`paper-grain:${styleId}:${aged ? 1 : 0}`)
  const agedBoost = aged ? 1.32 : 1

  // Keep the repeating 256×256 tile strictly high-frequency paper fiber & micro-stipple tooth
  // (large organic watercolor/sepia blotches are painted non-repeating across map bounds so
  // large zoomed-out maps never show visible wallpaper tiling).

  // 1. Delicate fibrous horizontal & vertical paper tooth
  const fiberCount = styleId === 'line-art' ? 32 : 112
  tileCtx.lineCap = 'round'
  for (let i = 0; i < fiberCount; i++) {
    const x = rng() * PAPER_TILE_PX
    const y = rng() * PAPER_TILE_PX
    const horizontal = rng() < 0.68
    const length = 6 + rng() * 16
    const angle = (horizontal ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.36
    const dx = Math.cos(angle) * length
    const dy = Math.sin(angle) * length
    const curve = (rng() - 0.5) * 3.0
    const dark = rng() < 0.62
    tileCtx.strokeStyle = dark ? paper.grainDark : paper.grainLight
    tileCtx.lineWidth = 0.6 + rng() * 0.6
    tileCtx.globalAlpha = Math.min(0.45, paper.grainOpacity * agedBoost * (0.24 + rng() * 0.36))
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const sx = x + ox * PAPER_TILE_PX
        const sy = y + oy * PAPER_TILE_PX
        const ex = sx + dx
        const ey = sy + dy
        if (Math.max(sx, ex) < -2 || Math.min(sx, ex) > PAPER_TILE_PX + 2) continue
        if (Math.max(sy, ey) < -2 || Math.min(sy, ey) > PAPER_TILE_PX + 2) continue
        tileCtx.beginPath()
        tileCtx.moveTo(sx, sy)
        tileCtx.quadraticCurveTo((sx + ex) * 0.5 - dy * 0.12 + curve, (sy + ey) * 0.5 + dx * 0.12, ex, ey)
        tileCtx.stroke()
      }
    }
  }

  // 2. Fine paper fiber micro-speckles (dark & light tooth)
  const speckleCount = styleId === 'line-art' ? 140 : 620
  for (let i = 0; i < speckleCount; i++) {
    const x = rng() * PAPER_TILE_PX
    const y = rng() * PAPER_TILE_PX
    const size = 0.75 + rng() * 1.45
    const dark = rng() < 0.58
    tileCtx.fillStyle = dark ? paper.grainDark : paper.grainLight
    tileCtx.globalAlpha = Math.min(0.55, paper.grainOpacity * agedBoost * (0.34 + rng() * 0.56))
    tileCtx.fillRect(x, y, size, size * (0.65 + rng() * 0.6))
  }

  byKey.set(cacheKey, canvas)
  return canvas
}

function getPaperPattern(ctx: Context, tile: HTMLCanvasElement): CanvasPattern | null {
  if (typeof ctx.createPattern !== 'function') return null
  let byTile = paperPatternCache.get(ctx)
  if (!byTile) {
    byTile = new WeakMap()
    paperPatternCache.set(ctx, byTile)
  }
  const existing = byTile.get(tile)
  if (existing) return existing
  const created = ctx.createPattern(tile, 'repeat')
  if (created) byTile.set(tile, created)
  return created
}

function drawVectorPaperFallback(
  ctx: Context,
  bounds: BoundsMm,
  styleId: CartographyStyleId,
  pixel: number,
  aged: boolean,
  opacityScale: number,
): void {
  const paper = CARTOGRAPHY_STYLES[styleId].paper
  const rng = seededRng(`paper-fallback:${styleId}:${aged ? 1 : 0}`)
  const step = Math.max(260, pixel * 16)
  const dotSize = Math.max(16, pixel * 1.35)
  const agedBoost = aged ? 1.25 : 1
  const count = styleId === 'line-art' ? 28 : 80

  ctx.save()
  ctx.lineCap = 'round'
  for (let i = 0; i < count; i++) {
    const x = bounds.x + rng() * bounds.width
    const y = bounds.y + rng() * bounds.height
    const dark = rng() < 0.6
    ctx.globalAlpha = Math.min(0.65, paper.grainOpacity * agedBoost * opacityScale * (0.35 + rng() * 0.55))
    if (i % 4 === 0) {
      const len = step * (0.18 + rng() * 0.25)
      const angle = (rng() < 0.65 ? 0 : Math.PI * 0.5) + (rng() - 0.5) * 0.35
      ctx.strokeStyle = dark ? paper.grainDark : paper.grainLight
      ctx.lineWidth = Math.max(10, pixel * 0.85)
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(x + Math.cos(angle) * len, y + Math.sin(angle) * len)
      ctx.stroke()
    } else {
      ctx.fillStyle = dark ? paper.grainDark : paper.grainLight
      ctx.fillRect(x, y, dotSize * (0.7 + rng() * 0.8), dotSize * (0.5 + rng() * 0.7))
    }
  }
  ctx.restore()
}

/** Draw cached procedural paper/watercolor grain texture over the given bounds in world mm. */
export function drawCartographyPaperOverlay(
  ctx: Context,
  bounds: BoundsMm,
  styleId: CartographyStyleId,
  pixel: number,
  options?: PaperGrainOptions,
): void {
  if (!(bounds.width > 0 && bounds.height > 0)) return
  const safePx = safePixelMm(pixel)
  const recipe = CARTOGRAPHY_STYLES[styleId]
  const aged = options?.aged === true
  const opacityScale = options?.opacityScale ?? 1
  if (opacityScale <= 0) return

  const doc = ctx.canvas?.ownerDocument
  const tile = doc ? createPaperGrainTile(doc, styleId, aged) : undefined
  const pat = tile ? getPaperPattern(ctx, tile) : null

  ctx.save()
  // Clip macro paper washes & tooth cleanly to map bounds
  ctx.beginPath()
  ctx.rect(bounds.x, bounds.y, bounds.width, bounds.height)
  ctx.clip()

  if (pat) {
    // Power-of-two world tile octave so paper grain stays natural on both 12 m rooms and 300 m towns without swimming or repeating dots
    const targetWorld = Math.max(PAPER_TILE_WORLD_MM, safePx * 220)
    const octaveWorld = Math.pow(2, Math.ceil(Math.log2(targetWorld / PAPER_TILE_WORLD_MM))) * PAPER_TILE_WORLD_MM
    const scale = octaveWorld / PAPER_TILE_PX
    ctx.save()
    ctx.globalAlpha = Math.min(1, opacityScale * (aged ? 1.15 : 1))
    ctx.scale(scale, scale)
    ctx.fillStyle = pat
    ctx.fillRect(bounds.x / scale, bounds.y / scale, bounds.width / scale, bounds.height / scale)
    ctx.restore()
  } else {
    drawVectorPaperFallback(ctx, bounds, styleId, safePx, aged, opacityScale)
  }

  // Non-repeating large organic sepia / watercolor washes spanning the sheet
  if (styleId !== 'line-art' && recipe.paper.blotchOpacity > 0) {
    const washRng = seededRng(`paper-washes:${styleId}:${aged ? 1 : 0}`)
    const span = Math.max(bounds.width, bounds.height)
    const washCount = aged ? 6 : 4
    const agedBoost = aged ? 1.28 : 1
    for (let i = 0; i < washCount; i++) {
      const wx = bounds.x + bounds.width * (0.12 + washRng() * 0.76)
      const wy = bounds.y + bounds.height * (0.12 + washRng() * 0.76)
      const wr = span * (0.24 + washRng() * 0.28)
      const grad = ctx.createRadialGradient(wx, wy, wr * 0.06, wx, wy, wr)
      grad.addColorStop(0, aged && i % 2 === 0 ? recipe.paper.agedBase : recipe.paper.blotchColor)
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
      ctx.save()
      ctx.globalAlpha = Math.min(0.24, recipe.paper.blotchOpacity * agedBoost * (0.55 + washRng() * 0.45) * opacityScale)
      ctx.fillStyle = grad
      ctx.fillRect(wx - wr, wy - wr, wr * 2, wr * 2)
      ctx.restore()
    }
  }

  if (styleId !== 'line-art' && recipe.paper.vignetteOpacity > 0) {
    ctx.save()
    ctx.translate(bounds.x + bounds.width * 0.5, bounds.y + bounds.height * 0.5)
    ctx.scale(bounds.width * 0.5, bounds.height * 0.5)
    const vignette = ctx.createRadialGradient(0, 0, 0.48, 0, 0, 1.38)
    vignette.addColorStop(0, 'rgba(0, 0, 0, 0)')
    vignette.addColorStop(0.72, 'rgba(0, 0, 0, 0)')
    vignette.addColorStop(1, recipe.paper.vignetteColor)
    ctx.globalAlpha = Math.min(1, recipe.paper.vignetteOpacity * (aged ? 1.18 : 1) * opacityScale)
    ctx.fillStyle = vignette
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
  }
  ctx.restore()
}

function organicPerturbRing(points: readonly PointMm[], seed: string, maxOffsetMm: number): PointMm[] {
  if (points.length < 3 || maxOffsetMm <= 0) return [...points]
  const rng = seededRng(seed)
  const out: PointMm[] = []
  const n = points.length
  for (let i = 0; i < n; i++) {
    const a = points[i]
    const b = points[(i + 1) % n]
    out.push(a)
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy)
    if (len > 1100) {
      const subdivisions = Math.min(4, Math.floor(len / 950))
      const nx = -dy / len
      const ny = dx / len
      const amp = Math.min(maxOffsetMm, len * 0.024)
      for (let s = 1; s < subdivisions; s++) {
        const t = s / subdivisions
        const wobble = (rng() - 0.5) * 2 * amp
        out.push({ x: a.x + dx * t + nx * wobble, y: a.y + dy * t + ny * wobble })
      }
    }
  }
  return out
}

function drawWaterRippleRing(
  ctx: Context,
  ring: PointMm[],
  normals: readonly PointMm[],
  insetMm: number,
  seed: string,
  pixel: number,
): void {
  const n = ring.length
  if (n < 3) return
  const rng = seededRng(seed)
  const shifted: (PointMm | null)[] = new Array(n)
  for (let i = 0; i < n; i++) {
    const wave = Math.sin(i * 1.17 + insetMm * 0.015) * Math.min(24, insetMm * 0.12)
    const d = insetMm + wave
    const candidate = { x: ring[i].x + normals[i].x * d, y: ring[i].y + normals[i].y * d }
    shifted[i] = pointInPolygonMm(candidate, ring) ? candidate : null
  }

  ctx.beginPath()
  let drawing = false
  let dashBudget = 0
  let gapBudget = 0
  for (let i = 0; i <= n; i++) {
    const curr = shifted[i % n]
    if (!curr) {
      drawing = false
      continue
    }
    const prev = i > 0 ? shifted[(i - 1) % n] : null
    const segLen = prev ? Math.hypot(curr.x - prev.x, curr.y - prev.y) : 0
    if (!drawing) {
      if (gapBudget > 0 && prev) {
        gapBudget -= segLen
        continue
      }
      dashBudget = Math.max(pixel * 10, 220 + rng() * 540)
      ctx.moveTo(curr.x, curr.y)
      drawing = true
    } else {
      ctx.lineTo(curr.x, curr.y)
      dashBudget -= segLen
      if (dashBudget <= 0) {
        drawing = false
        gapBudget = Math.max(pixel * 6, 130 + rng() * 340)
      }
    }
  }
  ctx.stroke()
}

function drawCoastalRockCluster(
  ctx: Context,
  cx: number,
  cy: number,
  styleId: CartographyStyleId,
  pixel: number,
  rng: () => number,
): void {
  const recipe = CARTOGRAPHY_STYLES[styleId]
  const w = recipe.water
  const isLineArt = styleId === 'line-art'
  const count = 2 + Math.floor(rng() * 3)

  for (let i = 0; i < count; i++) {
    const angle = rng() * TAU
    const spread = i === 0 ? 0 : 75 + rng() * 140
    const rx = (i === 0 ? 88 : 48) + rng() * 68
    const ry = rx * (0.64 + rng() * 0.24)
    const x = cx + Math.cos(angle) * spread
    const y = cy + Math.sin(angle) * spread
    const rot = rng() * Math.PI

    if (!isLineArt) {
      ctx.save()
      ctx.strokeStyle = w.ripple
      ctx.globalAlpha = 0.42
      ctx.lineWidth = Math.max(10, pixel * 0.78)
      ctx.beginPath()
      ctx.ellipse(x, y, rx * 1.32, ry * 1.32, rot, 0.2, TAU - 0.5)
      ctx.stroke()

      ctx.fillStyle = w.deep
      ctx.globalAlpha = 0.30
      ctx.beginPath()
      ctx.ellipse(x + rx * 0.14, y + ry * 0.18, rx * 1.06, ry * 1.06, rot, 0, TAU)
      ctx.fill()
      ctx.restore()
    }

    ctx.save()
    ctx.fillStyle = isLineArt ? recipe.paper.base : w.bankRock
    ctx.globalAlpha = 0.94
    ctx.beginPath()
    ctx.ellipse(x, y, rx, ry, rot, 0, TAU)
    ctx.fill()

    if (!isLineArt) {
      ctx.fillStyle = recipe.ink.highlight
      ctx.globalAlpha = 0.34
      ctx.beginPath()
      ctx.ellipse(x - rx * 0.24, y - ry * 0.22, rx * 0.46, ry * 0.38, rot, 0, TAU)
      ctx.fill()
    }

    ctx.strokeStyle = recipe.ink.primary
    ctx.globalAlpha = isLineArt ? 0.82 : 0.66
    ctx.lineWidth = Math.max(11, pixel * 0.85)
    ctx.beginPath()
    ctx.ellipse(x, y, rx, ry, rot, 0, TAU)
    ctx.stroke()
    ctx.restore()
  }
}

function drawLilyPadCluster(
  ctx: Context,
  cx: number,
  cy: number,
  styleId: CartographyStyleId,
  pixel: number,
  rng: () => number,
  pond = false,
): void {
  const recipe = CARTOGRAPHY_STYLES[styleId]
  const w = recipe.water
  const isLineArt = styleId === 'line-art'
  const padCount = 2 + Math.floor(rng() * 3)
  const hasFlower = rng() < (pond ? 0.73 : styleId === 'cartoon-storybook' ? 0.52 : 0.36)

  for (let i = 0; i < padCount; i++) {
    const a = (i / padCount) * TAU + rng() * 0.9
    const dist = i === 0 ? 0 : 95 + rng() * 115
    const x = cx + Math.cos(a) * dist
    const y = cy + Math.sin(a) * dist
    const radius = (i === 0 ? 78 : 54) + rng() * 44
    const notch = rng() * TAU

    ctx.save()
    if (!isLineArt) {
      ctx.fillStyle = w.deep
      ctx.globalAlpha = 0.26
      ctx.beginPath()
      ctx.arc(x + 16, y + 20, radius * 1.02, 0, TAU)
      ctx.fill()
    }

    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.arc(x, y, radius, notch + 0.24, notch + TAU - 0.24)
    ctx.closePath()
    ctx.fillStyle = w.lilyPad
    ctx.globalAlpha = isLineArt ? 0.85 : 0.90
    ctx.fill()

    ctx.strokeStyle = recipe.ink.soft
    ctx.globalAlpha = isLineArt ? 0.72 : 0.56
    ctx.lineWidth = Math.max(9, pixel * 0.72)
    ctx.stroke()

    if (pixel < 48 && !isLineArt) {
      ctx.strokeStyle = recipe.ink.highlight
      ctx.globalAlpha = 0.26
      ctx.lineWidth = Math.max(7, pixel * 0.55)
      ctx.beginPath()
      for (let v = 0; v < 3; v++) {
        const va = notch + 1.15 + v * 1.45
        ctx.moveTo(x, y)
        ctx.lineTo(x + Math.cos(va) * radius * 0.68, y + Math.sin(va) * radius * 0.68)
      }
      ctx.stroke()
    }

    if (i === 0 && hasFlower) {
      const petals = 5
      const pr = radius * (pond ? 0.62 : 0.34)
      ctx.fillStyle = w.lilyFlower
      ctx.globalAlpha = 0.95
      for (let p = 0; p < petals; p++) {
        const pa = notch + (p / petals) * TAU
        ctx.beginPath()
        ctx.ellipse(x + Math.cos(pa) * pr * 0.58, y + Math.sin(pa) * pr * 0.58, pr * 0.62, pr * 0.34, pa, 0, TAU)
        ctx.fill()
      }
      ctx.fillStyle = styleId === 'pen-parchment' ? recipe.prop.ember : '#f5cf5b'
      ctx.beginPath()
      ctx.arc(x, y, pr * 0.32, 0, TAU)
      ctx.fill()
    }
    ctx.restore()
  }
}

/** Paint feathered multi-band organic shoreline water with coastal rocks & lily pads. */
export function drawFeatheredWater2D(
  ctx: Context,
  area: TerrainAreaV2,
  styleId: CartographyStyleId,
  pixel: number,
  hideDecorations: boolean,
): boolean {
  if (area.kind !== 'water' || area.fluid?.liquid === 'lava' || area.polygonMm.length < 3) return false
  const clean = dedupePoints(area.polygonMm, true)
  if (clean.length < 3 || Math.abs(signedPolygonArea(clean)) < 100) return false

  const bounds = boundsOfPlanPoints(clean)
  if (!bounds || bounds.width < 10 || bounds.height < 10) return false

  const safePx = safePixelMm(pixel)
  const recipe = CARTOGRAPHY_STYLES[styleId]
  const w = recipe.water
  const isLineArt = styleId === 'line-art'
  const minSpan = Math.min(bounds.width, bounds.height)
  const feather = Math.min(w.featherWidthMm, Math.max(220, minSpan * 0.34))

  const baseSeed = `water:${area.id}:${styleId}:${clean[0].x}:${clean[0].y}`
  const perturbed = clean.length <= 64 ? organicPerturbRing(clean, `${baseSeed}:edge`, Math.min(82, feather * 0.08)) : clean
  const smoothRing = buildFilletedCurve(perturbed, Math.min(feather * 0.85, minSpan * 0.25), true, clean.length > 48 ? 2 : 4)
  if (smoothRing.length < 3) return false

  const normals = computeRingInwardNormals(smoothRing)

  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  // 1. Soft outer shoreline feather blending smoothly into surrounding ground
  if (!isLineArt) {
    ctx.beginPath()
    tracePoints(ctx, smoothRing, true)
    for (const [widthScale, alpha, color] of [
      [0.62, 0.15, w.shoreFeather],
      [0.36, 0.27, w.shoreFeather],
      [0.20, 0.20, w.shallow],
      [0.14, 0.40, w.shoreFeather],
    ] as const) {
      ctx.strokeStyle = color
      ctx.lineWidth = feather * widthScale
      ctx.globalAlpha = alpha
      ctx.stroke()
    }
  }

  // 2. Clipped interior water body with smooth multi-band depth ramp
  ctx.save()
  ctx.beginPath()
  tracePoints(ctx, smoothRing, true)
  ctx.fillStyle = w.deep
  ctx.globalAlpha = isLineArt ? 0.92 : 0.96
  ctx.fill()
  ctx.clip()

  ctx.beginPath()
  tracePoints(ctx, smoothRing, true)
  const depthBands: readonly (readonly [string, number, number])[] = isLineArt
    ? [
        [w.mid, 1.4, 0.42],
        [w.shallow, 0.72, 0.58],
        [w.shoreFeather, 0.24, 0.75],
      ]
    : [
        [w.mid, 2.05, 0.50],
        [w.mid, 1.38, 0.62],
        [w.shallow, 0.92, 0.62],
        [w.shallow, 0.50, 0.72],
        [w.shoreFeather, 0.22, 0.58],
      ]
  for (const [color, widthFactor, alpha] of depthBands) {
    ctx.strokeStyle = color
    ctx.lineWidth = feather * widthFactor
    ctx.globalAlpha = alpha
    ctx.stroke()
  }

  // 3. Concentric hand-drawn coastal ripple contours (denser near shore, sparser offshore)
  ctx.strokeStyle = w.ripple
  const rippleSpecs: readonly (readonly [number, number, number])[] = [
    [Math.max(68, feather * 0.14), isLineArt ? 0.54 : 0.52, Math.max(14, safePx * 1.05)],
    [Math.max(160, feather * 0.34), isLineArt ? 0.36 : 0.35, Math.max(11, safePx * 0.88)],
    [Math.max(285, feather * 0.58), isLineArt ? 0.22 : 0.22, Math.max(9, safePx * 0.72)],
  ]
  for (let rIdx = 0; rIdx < rippleSpecs.length; rIdx++) {
    const [inset, alpha, width] = rippleSpecs[rIdx]
    if (inset > minSpan * 0.44) continue
    ctx.globalAlpha = alpha
    ctx.lineWidth = width
    drawWaterRippleRing(ctx, smoothRing, normals, inset, `${baseSeed}:ripple:${rIdx}`, safePx)
  }

  // Subtle open-water wave ticks for pen-parchment / medieval / cartoon craft
  if (safePx < 95) {
    const waveRng = seededRng(`${baseSeed}:waves`)
    const waveCount = Math.min(36, Math.max(4, Math.floor((bounds.width * bounds.height) / 3_200_000)))
    ctx.strokeStyle = w.ripple
    ctx.lineWidth = Math.max(10, safePx * 0.8)
    ctx.globalAlpha = isLineArt ? 0.34 : styleId === 'cartoon-storybook' ? 0.44 : 0.30
    ctx.beginPath()
    for (let i = 0; i < waveCount; i++) {
      const wx = bounds.x + waveRng() * bounds.width
      const wy = bounds.y + waveRng() * bounds.height
      if (!pointInPolygonMm({ x: wx, y: wy }, smoothRing)) continue
      const span = 140 + waveRng() * 240
      const lift = 18 + waveRng() * 24
      ctx.moveTo(wx - span * 0.5, wy)
      ctx.quadraticCurveTo(wx - span * 0.15, wy - lift, wx, wy)
      ctx.quadraticCurveTo(wx + span * 0.2, wy + lift * 0.65, wx + span * 0.5, wy)
    }
    ctx.stroke()
  }

  // 4. Deterministic coastal details inside shallow water edges (mossy rocks & lily pads)
  if (!hideDecorations && safePx < 110) {
    const sampledShore = buildSampledPolyline(smoothRing, true)
    const ringSign = signedPolygonArea(smoothRing) >= 0 ? 1 : -1
    const decoRng = seededRng(`${baseSeed}:shore-details`)
    const rockStep = Math.max(1900, sampledShore.totalLength / 24)
    let rocksPlaced = 0
    for (let s = rockStep * 0.45; s < sampledShore.totalLength && rocksPlaced < 24; s += rockStep * (0.75 + decoRng() * 0.55)) {
      if (decoRng() > 0.65) continue
      const sample = samplePolylineAt(sampledShore, s)
      const inX = sample.nx * ringSign
      const inY = sample.ny * ringSign
      const inset = Math.min(feather * 0.22, 130 + decoRng() * 150)
      const rx = sample.x + inX * inset
      const ry = sample.y + inY * inset
      if (!pointInPolygonMm({ x: rx, y: ry }, smoothRing)) continue
      drawCoastalRockCluster(ctx, rx, ry, styleId, safePx, decoRng)
      rocksPlaced++
    }

    const lilyStep = Math.max(2600, sampledShore.totalLength / 16)
    const pond = area.autoCrossings && area.fluid?.mode === 'still'
    const lilyChance = pond ? 0.62 : styleId === 'cartoon-storybook' ? 0.62 : styleId === 'medieval-illustrated' ? 0.48 : 0.42
    let liliesPlaced = 0
    for (let s = lilyStep * 0.7; s < sampledShore.totalLength && liliesPlaced < 16; s += lilyStep * (0.75 + decoRng() * 0.6)) {
      if (decoRng() > lilyChance) continue
      const sample = samplePolylineAt(sampledShore, s)
      const inX = sample.nx * ringSign
      const inY = sample.ny * ringSign
      const inset = pond ? 760 + decoRng() * 940 : Math.min(feather * 0.42, 230 + decoRng() * 240)
      const lx = sample.x + inX * inset
      const ly = sample.y + inY * inset
      if (!pointInPolygonMm({ x: lx, y: ly }, smoothRing)) continue
      ctx.save()
      ctx.translate(lx, ly)
      const scale = pond ? 2.15 + decoRng() * 0.65 : 1
      ctx.scale(scale, scale)
      drawLilyPadCluster(ctx, 0, 0, styleId, safePx / scale, decoRng, pond)
      ctx.restore()
      liliesPlaced++
    }
  }

  ctx.restore() // end interior water clip

  // 5. Delicate coastline edge ink / accent
  ctx.beginPath()
  tracePoints(ctx, smoothRing, true)
  if (isLineArt) {
    ctx.strokeStyle = recipe.ink.primary
    ctx.lineWidth = Math.max(18, safePx * 1.15)
    ctx.globalAlpha = 0.85
    ctx.stroke()
  } else {
    ctx.strokeStyle = recipe.ink.soft
    ctx.lineWidth = Math.max(16, safePx * 1.05)
    ctx.globalAlpha = styleId === 'pen-parchment' ? 0.26 : 0.20
    ctx.setLineDash([Math.max(180, safePx * 14), Math.max(80, safePx * 6)])
    ctx.stroke()
    ctx.setLineDash([])
  }

  ctx.restore()
  return true
}

function drawOffsetPolyline(
  ctx: Context,
  curve: SampledPolyline,
  baseOffsetMm: number,
  jitterMm: number,
  stepMm: number,
  seed: string,
  broken = false,
): void {
  const rng = seededRng(seed)
  const count = Math.max(2, Math.min(240, Math.ceil(curve.totalLength / Math.max(40, stepMm))))
  const actualStep = curve.totalLength / count
  ctx.beginPath()
  let penDown = false
  for (let i = 0; i <= count; i++) {
    const s = Math.min(curve.totalLength, i * actualStep)
    const pt = samplePolylineAt(curve, s)
    const wave = Math.sin(s * 0.0024 + baseOffsetMm * 0.01) * jitterMm * 0.45
    const jitter = (rng() - 0.5) * jitterMm
    const off = baseOffsetMm + wave + jitter
    const x = pt.x + pt.nx * off
    const y = pt.y + pt.ny * off
    if (broken && i > 0 && i < count && rng() < 0.14) {
      penDown = false
      continue
    }
    if (!penDown) {
      ctx.moveTo(x, y)
      penDown = true
    } else {
      ctx.lineTo(x, y)
    }
  }
  ctx.stroke()
}

/** Draw hand-inked road with feathered verges, wavering double wheel ruts, or organic cobblestones. */
export function drawCartographyRoad2D(
  ctx: Context,
  path: PathV2,
  styleId: CartographyStyleId,
  artStyle: ArtStyle2D,
  pixel: number,
  viewPackId: string,
): boolean {
  const kind: string = path.kind
  if (kind !== 'road' && kind !== 'dirt-path' && kind !== 'paved-street') return false
  if (path.centerlineMm.length < 2 || !(path.widthMm > 0)) return false

  const clean = dedupePoints(path.centerlineMm, false)
  if (clean.length < 2) return false

  const safePx = safePixelMm(pixel)
  const recipe = CARTOGRAPHY_STYLES[styleId]
  const r = recipe.road
  const isLineArt = styleId === 'line-art'
  const w = path.widthMm
  const smoothPts = buildFilletedCurve(clean, Math.min(w * 1.25, 2400), false, 5)
  const curve = buildSampledPolyline(smoothPts, false)
  if (curve.totalLength <= 1) return false

  const isCobble =
    kind === 'paved-street' ||
    (kind === 'road' && (
      path.material === 'path-cobble' ||
      path.material === 'stone-floor' ||
      path.material === 'basalt-floor'
    ))
  const roadSeed = `road:${path.id}:${styleId}:${viewPackId}:${clean[0].x}:${clean[0].y}`
  const teaSoften = artStyle === 'tea' ? 0.92 : 1

  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  if (!isCobble) {
    // 1. Soft feathered outer verge passes
    ctx.beginPath()
    tracePoints(ctx, smoothPts, false)
    for (const [widthScale, alpha] of [
      [1.46, isLineArt ? 0.14 : 0.18],
      [1.24, isLineArt ? 0.24 : 0.34],
      [1.08, isLineArt ? 0.36 : 0.56],
    ] as const) {
      ctx.strokeStyle = r.verge
      ctx.lineWidth = w * widthScale
      ctx.globalAlpha = alpha * teaSoften
      ctx.stroke()
    }

    // Irregular dabbed shoulder wear marks
    if (!isLineArt && safePx < 110) {
      const vergeRng = seededRng(`${roadSeed}:verge`)
      const dabStep = Math.max(220, curve.totalLength / 110)
      ctx.fillStyle = r.verge
      for (let s = dabStep * 0.4; s < curve.totalLength; s += dabStep) {
        const pt = samplePolylineAt(curve, s)
        for (const side of [-1, 1] as const) {
          if (vergeRng() > 0.65) continue
          const off = side * w * (0.48 + vergeRng() * 0.13)
          const rx = w * (0.08 + vergeRng() * 0.08)
          const ry = w * (0.045 + vergeRng() * 0.045)
          ctx.globalAlpha = 0.22 + vergeRng() * 0.16
          ctx.beginPath()
          ctx.ellipse(
            pt.x + pt.nx * off,
            pt.y + pt.ny * off,
            rx,
            ry,
            Math.atan2(pt.ty, pt.tx) + (vergeRng() - 0.5) * 0.35,
            0,
            TAU,
          )
          ctx.fill()
        }
      }
    }

    // 2. Main warm road bed + subtle sunlit crown
    ctx.beginPath()
    tracePoints(ctx, smoothPts, false)
    ctx.strokeStyle = r.fill
    ctx.lineWidth = w * 0.96
    ctx.globalAlpha = isLineArt ? 0.94 : 0.97
    ctx.stroke()

    if (!isLineArt) {
      ctx.strokeStyle = recipe.ink.highlight
      ctx.lineWidth = w * 0.30
      ctx.globalAlpha = 0.16 * teaSoften
      ctx.stroke()
    }

    // 3. Pair of wavering hand-drawn wagon wheel ruts offset ±26% of road width
    const rutStep = Math.max(150, Math.min(360, curve.totalLength / 64))
    const rutWidth = Math.max(16, Math.min(w * 0.082, Math.max(w * 0.052, safePx * 1.25)))
    for (const side of [-1, 1] as const) {
      const offset = side * w * 0.26
      ctx.strokeStyle = r.rutColor
      ctx.lineWidth = rutWidth
      ctx.globalAlpha = r.rutAlpha * teaSoften
      drawOffsetPolyline(ctx, curve, offset, w * 0.042, rutStep, `${roadSeed}:rut:${side}`, false)

      if (!isLineArt && styleId !== 'cartoon-storybook') {
        ctx.lineWidth = rutWidth * 0.48
        ctx.globalAlpha = r.rutAlpha * 0.52 * teaSoften
        drawOffsetPolyline(ctx, curve, offset + side * rutWidth * 0.22, w * 0.032, rutStep, `${roadSeed}:rut-inner:${side}`, true)
      }
    }

    // Subtle hand-inked outer verge contour strokes
    ctx.strokeStyle = recipe.ink.soft
    ctx.lineWidth = Math.max(13, safePx * 0.95)
    ctx.globalAlpha = isLineArt ? 0.62 : styleId === 'pen-parchment' ? 0.32 : 0.22
    for (const side of [-1, 1] as const) {
      drawOffsetPolyline(ctx, curve, side * w * 0.49, w * 0.03, Math.max(180, rutStep), `${roadSeed}:edge:${side}`, true)
    }

    // 4. Scattered small hand-inked verge pebbles & short grass/earth ticks
    if (safePx < 90) {
      const detailRng = seededRng(`${roadSeed}:details`)
      const step = Math.max(260, curve.totalLength / 120)
      for (let s = step * 0.4; s < curve.totalLength; s += step) {
        const pt = samplePolylineAt(curve, s)
        const angle = Math.atan2(pt.ty, pt.tx)
        for (const side of [-1, 1] as const) {
          const roll = detailRng()
          if (roll < 0.46) {
            const off = side * w * (0.46 + detailRng() * 0.17)
            const px = pt.x + pt.nx * off
            const py = pt.y + pt.ny * off
            const rx = 20 + detailRng() * 32
            const ry = rx * (0.58 + detailRng() * 0.24)
            ctx.fillStyle = r.pebbleColor
            ctx.globalAlpha = isLineArt ? 0.42 : 0.68
            ctx.beginPath()
            ctx.ellipse(px, py, rx, ry, angle + (detailRng() - 0.5) * 1.4, 0, TAU)
            ctx.fill()
            ctx.strokeStyle = recipe.ink.primary
            ctx.globalAlpha = 0.46
            ctx.lineWidth = Math.max(8, safePx * 0.65)
            ctx.stroke()
          } else if (roll < 0.76) {
            const off = side * w * (0.54 + detailRng() * 0.16)
            const gx = pt.x + pt.nx * off
            const gy = pt.y + pt.ny * off
            const len = 50 + detailRng() * 56
            ctx.strokeStyle = recipe.ink.soft
            ctx.globalAlpha = isLineArt ? 0.52 : 0.42
            ctx.lineWidth = Math.max(9, safePx * 0.72)
            ctx.beginPath()
            ctx.moveTo(gx - pt.tx * len * 0.3, gy - pt.ty * len * 0.3)
            ctx.lineTo(gx, gy)
            ctx.lineTo(gx + pt.nx * side * len * 0.55 + pt.tx * len * 0.25, gy + pt.ny * side * len * 0.55 + pt.ty * len * 0.25)
            ctx.stroke()
          }
        }
      }
    }
  } else {
    // Cobble / paved street
    // 1. Soft mortar / verge base
    ctx.beginPath()
    tracePoints(ctx, smoothPts, false)
    ctx.strokeStyle = r.verge
    ctx.lineWidth = w * 1.18
    ctx.globalAlpha = isLineArt ? 0.20 : 0.32
    ctx.stroke()

    ctx.strokeStyle = r.cobbleMortar
    ctx.lineWidth = w
    ctx.globalAlpha = isLineArt ? 0.85 : 0.96
    ctx.stroke()

    ctx.strokeStyle = r.cobbleStone
    ctx.lineWidth = w * 0.84
    ctx.globalAlpha = 0.94
    ctx.stroke()

    // 2. Stepped curb edges along both sides
    const curbStep = Math.max(180, curve.totalLength / 90)
    for (const side of [-1, 1] as const) {
      ctx.strokeStyle = recipe.ink.primary
      ctx.lineWidth = Math.max(20, safePx * 1.35)
      ctx.globalAlpha = isLineArt ? 0.82 : 0.64
      drawOffsetPolyline(ctx, curve, side * w * 0.495, w * 0.008, curbStep, `${roadSeed}:curb-out:${side}`, false)

      ctx.strokeStyle = r.cobbleHighlight
      ctx.lineWidth = Math.max(18, w * 0.06)
      ctx.globalAlpha = isLineArt ? 0.65 : 0.84
      drawOffsetPolyline(ctx, curve, side * w * 0.455, w * 0.006, curbStep, `${roadSeed}:curb-top:${side}`, false)

      ctx.strokeStyle = recipe.ink.soft
      ctx.lineWidth = Math.max(14, safePx * 0.95)
      ctx.globalAlpha = isLineArt ? 0.72 : 0.66
      drawOffsetPolyline(ctx, curve, side * w * 0.415, w * 0.008, curbStep, `${roadSeed}:curb-in:${side}`, false)
    }

    // 3. Hand-fitted irregular organic cobblestones marching along the curved centerline
    if (safePx < 85) {
      const cobbleRng = seededRng(`${roadSeed}:cobbles`)
      const innerW = w * 0.76
      const cols = Math.max(2, Math.min(7, Math.round(innerW / Math.max(210, safePx * 6.5))))
      const cellW = innerW / cols
      const baseRowStep = Math.max(185, Math.min(340, cellW * 1.06))
      const rowCount = Math.min(240, Math.max(1, Math.floor(curve.totalLength / baseRowStep)))
      const rowStep = curve.totalLength / Math.max(1, rowCount)

      for (let row = 0; row < rowCount; row++) {
        const sCenter = (row + 0.5) * rowStep
        const pt = samplePolylineAt(curve, sCenter)
        const angle = Math.atan2(pt.ty, pt.tx)
        const stagger = row % 2 === 1 ? cellW * 0.46 : 0
        for (let col = 0; col < cols; col++) {
          let lateral = -innerW * 0.5 + (col + 0.5) * cellW + stagger
          if (lateral > innerW * 0.5 - cellW * 0.28) lateral -= innerW
          const jitterAlong = (cobbleRng() - 0.5) * rowStep * 0.14
          const jitterAcross = (cobbleRng() - 0.5) * cellW * 0.12
          const sx = pt.x + pt.tx * jitterAlong + pt.nx * (lateral + jitterAcross)
          const sy = pt.y + pt.ty * jitterAlong + pt.ny * (lateral + jitterAcross)
          const stoneLen = rowStep * (0.37 + cobbleRng() * 0.08)
          const stoneWid = cellW * (0.37 + cobbleRng() * 0.08)
          const rot = angle + (cobbleRng() - 0.5) * 0.16
          const toneRoll = cobbleRng()

          ctx.save()
          ctx.translate(sx, sy)
          ctx.rotate(rot)
          ctx.beginPath()
          ctx.ellipse(0, 0, stoneLen, stoneWid, 0, 0, TAU)
          ctx.fillStyle = toneRoll > 0.72 ? r.cobbleHighlight : toneRoll < 0.18 ? r.verge : r.cobbleStone
          ctx.globalAlpha = isLineArt ? 0.90 : 0.92
          ctx.fill()

          if (!isLineArt) {
            ctx.strokeStyle = r.cobbleHighlight
            ctx.globalAlpha = 0.56
            ctx.lineWidth = Math.max(10, safePx * 0.75)
            ctx.beginPath()
            ctx.ellipse(-stoneLen * 0.08, -stoneWid * 0.08, stoneLen * 0.72, stoneWid * 0.68, 0, Math.PI * 0.9, Math.PI * 1.95)
            ctx.stroke()
          }

          ctx.strokeStyle = r.cobbleMortar
          ctx.globalAlpha = isLineArt ? 0.72 : 0.80
          ctx.lineWidth = Math.max(12, safePx * 0.85)
          ctx.beginPath()
          ctx.ellipse(0, 0, stoneLen, stoneWid, 0, 0, TAU)
          ctx.stroke()
          ctx.restore()
        }
      }
    } else {
      // Overview subtle course lines so paved streets stay distinguishable when zoomed far out
      ctx.strokeStyle = r.cobbleMortar
      ctx.lineWidth = Math.max(16, safePx * 0.85)
      ctx.globalAlpha = 0.36
      for (const ratio of [-0.24, 0, 0.24]) {
        drawOffsetPolyline(ctx, curve, w * ratio, 0, Math.max(240, curbStep), `${roadSeed}:overview:${ratio}`, false)
      }
    }
  }

  ctx.restore()
  return true
}

function escarpmentLowSideNormals(points: readonly PointMm[], highSide: EscarpmentV2['highSide'], closed: boolean): PointMm[] {
  const n = points.length
  const direction = highSide === 'left' ? 1 : -1
  const edgeNormals: PointMm[] = []
  const segCount = closed ? n - 1 : n - 1
  for (let i = 0; i < segCount; i++) {
    const a = points[i]
    const b = points[i + 1]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy)
    edgeNormals.push(len > 1e-6 ? { x: (-direction * dy) / len, y: (direction * dx) / len } : { x: 0, y: 1 })
  }
  const out: PointMm[] = []
  for (let i = 0; i < n; i++) {
    const first = i > 0 ? edgeNormals[i - 1] : (closed ? edgeNormals[edgeNormals.length - 1] : edgeNormals[0])
    const last = i < edgeNormals.length ? edgeNormals[i] : (closed ? edgeNormals[0] : edgeNormals[edgeNormals.length - 1])
    const vx = (first?.x ?? 0) + (last?.x ?? 0)
    const vy = (first?.y ?? 0) + (last?.y ?? 0)
    const len = Math.hypot(vx, vy)
    out.push(len > 1e-6 ? { x: vx / len, y: vy / len } : (last ?? { x: 0, y: 1 }))
  }
  return out
}

function traceCliffBand(ctx: Context, crest: readonly PointMm[], toe: readonly PointMm[], closed: boolean): void {
  if (crest.length < 2 || toe.length < 2) return
  if (closed) {
    tracePoints(ctx, crest, true)
    tracePoints(ctx, [...toe].reverse(), true)
  } else {
    ctx.moveTo(crest[0].x, crest[0].y)
    for (let i = 1; i < crest.length; i++) ctx.lineTo(crest[i].x, crest[i].y)
    for (let i = toe.length - 1; i >= 0; i--) ctx.lineTo(toe[i].x, toe[i].y)
    ctx.closePath()
  }
}

function addPositiveRing(ctx: Context, points: readonly PointMm[]): boolean {
  if (points.length < 3) return false
  const area = signedPolygonArea(points)
  if (Math.abs(area) < 1e-3) return false
  if (area > 0) {
    ctx.moveTo(points[0].x, points[0].y)
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y)
  } else {
    const last = points.length - 1
    ctx.moveTo(points[last].x, points[last].y)
    for (let i = last - 1; i >= 0; i--) ctx.lineTo(points[i].x, points[i].y)
  }
  ctx.closePath()
  return true
}

function addPositiveExtrudedQuad(ctx: Context, a: PointMm, b: PointMm, dx: number, dy: number): boolean {
  const cross = (b.x - a.x) * dy - (b.y - a.y) * dx
  if (Math.abs(cross) < 1e-3) return false
  const [p, q] = cross > 0 ? [a, b] : [b, a]
  ctx.moveTo(p.x, p.y)
  ctx.lineTo(q.x, q.y)
  ctx.lineTo(q.x + dx, q.y + dy)
  ctx.lineTo(p.x + dx, p.y + dy)
  ctx.closePath()
  return true
}

/** Draw illustrated cliff rock-face strip, radiating ink hachures, scree, and directional drop shadow. */
export function drawCartographyCliff2D(
  ctx: Context,
  cliff: EscarpmentV2,
  styleId: CartographyStyleId,
  pixel: number,
  sun: ReturnType<typeof mapLight>,
  color: boolean,
): void {
  if (!cliff.guideMm.length || !cliff.stations.length) return
  const outline = escarpmentTrace(cliff)
  const crest = outline.crest
  const foot = outline.foot
  if (crest.length < 2 || foot.length < 2) return

  const safePx = safePixelMm(pixel)
  const recipe = CARTOGRAPHY_STYLES[styleId]
  const c = recipe.cliff
  const isLineArt = styleId === 'line-art' || !color
  const closed = cliff.closed === true
  const cliffSeed = `cliff:${cliff.id}:${cliff.seed ?? 0}:${styleId}`
  const rng = seededRng(cliffSeed)

  const avgDropMm =
    cliff.stations.reduce((sum, st) => sum + Math.max(200, st.topElevationMm - st.bottomElevationMm), 0) /
    Math.max(1, cliff.stations.length)
  const normals = escarpmentLowSideNormals(crest, cliff.highSide, closed)
  const minFaceMm = Math.max(320, Math.min(1800, avgDropMm * 0.34))

  const toeRaw: PointMm[] = crest.map((pt, i) => {
    const f = foot[i] ?? pt
    const n = normals[i]
    const depth = (f.x - pt.x) * n.x + (f.y - pt.y) * n.y
    const crag = 0.88 + rng() * 0.28
    const clampedDepth = Math.max(minFaceMm, Math.min(minFaceMm * 2.2, depth))
    if (depth >= minFaceMm && depth <= minFaceMm * 2.4) {
      // Slightly organic crag variation on natural toe depth
      const jitter = (rng() - 0.5) * Math.min(180, clampedDepth * 0.16)
      return { x: f.x + n.x * jitter, y: f.y + n.y * jitter }
    }
    const span = clampedDepth * crag
    return { x: pt.x + n.x * span, y: pt.y + n.y * span }
  })
  // Smooth sharp concave self-intersections along toe so cliff bands never fold into spiky loops
  const toe: PointMm[] = toeRaw.map((pt, i) => {
    if (i === 0 || i === toeRaw.length - 1) return pt
    const prev = toeRaw[i - 1]
    const next = toeRaw[i + 1]
    const cPrev = crest[i - 1]
    const cCurr = crest[i]
    const cNext = crest[i + 1]
    const crestDx = cNext.x - cPrev.x
    const crestDy = cNext.y - cPrev.y
    const segDx = next.x - prev.x
    const segDy = next.y - prev.y
    if (crestDx * segDx + crestDy * segDy < 0) {
      const n = normals[i]
      return { x: cCurr.x + n.x * minFaceMm * 0.85, y: cCurr.y + n.y * minFaceMm * 0.85 }
    }
    return { x: prev.x * 0.14 + pt.x * 0.72 + next.x * 0.14, y: prev.y * 0.14 + pt.y * 0.72 + next.y * 0.14 }
  })
  if (closed && toe.length > 1) toe[toe.length - 1] = { ...toe[0] }

  const avgFaceWidth =
    crest.reduce((sum, pt, i) => sum + Math.hypot(toe[i].x - pt.x, toe[i].y - pt.y), 0) / Math.max(1, crest.length)

  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  // a) Bold directional cast cliff shadow offset from toe along sun vector
  if (color && !isLineArt && sun.opacity > 0 && c.shadowAlpha > 0 && sun.length > 0) {
    const reach = Math.min(recipe.shadow.maxReachMm, Math.max(260, avgDropMm * sun.length * 0.52))
    const sx = sun.shadowX * reach
    const sy = sun.shadowY * reach
    if (Math.hypot(sx, sy) > 1) {
      ctx.save()
      // A closed outcrop casts onto its low side only. Exclude the sunlit top
      // even when a long shadow from a distant edge would cross it.
      if (closed) {
        const topInside = (signedPolygonArea(crest) > 0) === (cliff.highSide === 'right')
        const bounds = boundsOfPlanPoints(toe)!
        const pad = reach + avgFaceWidth * 3
        ctx.beginPath()
        if (topInside) ctx.rect(bounds.x - pad, bounds.y - pad, bounds.width + pad * 2, bounds.height + pad * 2)
        tracePoints(ctx, crest, true)
        ctx.clip('evenodd')
      }
      ctx.fillStyle = c.shadowColor
      const strength = Math.min(0.55, c.shadowAlpha * Math.max(0.45, sun.opacity))
      for (const fraction of [1, 0.84, 0.64, 0.38]) {
        ctx.globalAlpha = strength * 0.25
        ctx.beginPath()
        for (let i = 0; i < toe.length - 1; i++) {
          addPositiveExtrudedQuad(ctx, toe[i], toe[i + 1], sx * fraction, sy * fraction)
        }
        ctx.fill('nonzero')
      }
      ctx.restore()
    }
  }

  // b) Shaded rock-face polygon band (crest -> toe), clipped cleanly for two-tone shading & hachures
  const fillRule: CanvasFillRule = closed ? 'evenodd' : 'nonzero'
  ctx.save()
  ctx.beginPath()
  traceCliffBand(ctx, crest, toe, closed)
  ctx.fillStyle = isLineArt ? CARTOGRAPHY_STYLES['line-art'].cliff.faceDark : c.faceDark
  ctx.globalAlpha = 0.98
  ctx.fill(fillRule)
  ctx.clip(fillRule)

  // Smooth crest-to-toe two-tone transition using clipped layered crest strokes
  ctx.beginPath()
  tracePoints(ctx, crest, closed)
  for (const [widthScale, alpha] of [
    [1.35, 0.42],
    [0.92, 0.65],
    [0.52, 0.88],
  ] as const) {
    ctx.strokeStyle = isLineArt ? CARTOGRAPHY_STYLES['line-art'].cliff.faceLight : c.faceLight
    ctx.lineWidth = Math.max(160, avgFaceWidth * widthScale)
    ctx.globalAlpha = alpha
    ctx.stroke()
  }

  // c) Organic clustered hand-inked cliff rock facets, tapered hachure outcrops, and shadow crevices
  const crestCurve = buildSampledPolyline(crest, false)
  const toeCurve = buildSampledPolyline(toe, false)
  const desiredStep = Math.max(115, Math.min(275, Math.max(safePx * 3.8, avgFaceWidth * 0.21)))
  const hachureCount = Math.min(260, Math.max(5, Math.floor(crestCurve.totalLength / desiredStep)))
  const actualStep = crestCurve.totalLength / Math.max(1, hachureCount)

  const hachureColor = isLineArt ? CARTOGRAPHY_STYLES['line-art'].cliff.hachure : c.hachure
  // Paint alternating sunlit rock buttress facets & shadow rock crevices before ink strokes
  if (!isLineArt) {
    const facetCount = Math.max(3, Math.floor(hachureCount / 3.5))
    for (let f = 0; f < facetCount; f++) {
      const f0 = f / facetCount
      const f1 = Math.min(1, (f + 0.65 + rng() * 0.35) / facetCount)
      const c0 = samplePolylineAt(crestCurve, f0 * crestCurve.totalLength)
      const c1 = samplePolylineAt(crestCurve, f1 * crestCurve.totalLength)
      const t0 = samplePolylineAt(toeCurve, f0 * toeCurve.totalLength)
      const t1 = samplePolylineAt(toeCurve, f1 * toeCurve.totalLength)
      const darkFacet = (f % 2 === 0) !== (rng() < 0.22)
      ctx.fillStyle = darkFacet ? c.faceDark : c.faceLight
      ctx.globalAlpha = darkFacet ? 0.32 : 0.36
      ctx.beginPath()
      ctx.moveTo(c0.x, c0.y)
      ctx.lineTo(c1.x, c1.y)
      ctx.lineTo(t1.x, t1.y)
      ctx.lineTo(t0.x, t0.y)
      ctx.closePath()
      ctx.fill()
    }
  }

  for (let i = 0; i <= hachureCount; i++) {
    // Organic cluster rhythm: tight 3-stroke rock rib outcrops separated by lighter stone faces
    const clusterPhase = i % 5
    if (clusterPhase === 4 && rng() < 0.62) continue
    const jitterS = (rng() - 0.5) * actualStep * 0.42
    const sCrest = Math.max(0, Math.min(crestCurve.totalLength, (i / Math.max(1, hachureCount)) * crestCurve.totalLength + jitterS))
    const frac = sCrest / Math.max(1, crestCurve.totalLength)
    const cp = samplePolylineAt(crestCurve, sCrest)
    const tp = samplePolylineAt(toeCurve, frac * toeCurve.totalLength)
    const vx = tp.x - cp.x
    const vy = tp.y - cp.y
    const span = Math.hypot(vx, vy)
    if (span < 12) continue

    const isMajorRib = clusterPhase === 0 || clusterPhase === 2
    const startFrac = clusterPhase === 3 ? 0.14 + rng() * 0.22 : 0
    const lenRatio = isMajorRib ? 0.66 + rng() * 0.32 : 0.28 + rng() * 0.36
    const sx = cp.x + vx * startFrac
    const sy = cp.y + vy * startFrac
    const slant = (rng() - 0.5) * actualStep * 0.55
    const ex = cp.x + vx * Math.min(0.98, startFrac + lenRatio) + cp.tx * slant
    const ey = cp.y + vy * Math.min(0.98, startFrac + lenRatio) + cp.ty * slant
    const wobble = (rng() - 0.5) * actualStep * 0.46
    const perpX = -vy / span
    const perpY = vx / span

    // Tapered triangular crevice wedge at major crag heads
    if (clusterPhase === 0 && rng() < 0.78) {
      const wedgeHalf = actualStep * (0.34 + rng() * 0.28)
      const wedgeDepth = span * (0.36 + rng() * 0.34)
      ctx.fillStyle = hachureColor
      ctx.globalAlpha = isLineArt ? 0.24 : 0.38
      ctx.beginPath()
      ctx.moveTo(cp.x - cp.tx * wedgeHalf, cp.y - cp.ty * wedgeHalf)
      ctx.lineTo(cp.x + cp.tx * wedgeHalf, cp.y + cp.ty * wedgeHalf)
      ctx.lineTo(cp.x + (vx / span) * wedgeDepth + perpX * wobble * 0.6, cp.y + (vy / span) * wedgeDepth + perpY * wobble * 0.6)
      ctx.closePath()
      ctx.fill()
    }

    ctx.strokeStyle = hachureColor
    ctx.lineWidth = isMajorRib ? Math.max(16, safePx * 1.38) : Math.max(10, safePx * 0.88)
    ctx.globalAlpha = isMajorRib ? (isLineArt ? 0.86 : 0.78) : (isLineArt ? 0.58 : 0.50)
    ctx.beginPath()
    ctx.moveTo(sx, sy)
    ctx.quadraticCurveTo(
      (sx + ex) * 0.5 + perpX * wobble,
      (sy + ey) * 0.5 + perpY * wobble,
      ex,
      ey,
    )
    ctx.stroke()

    // Irregular angled rock stratum fracture ledges across cliff face
    if (safePx < 95 && clusterPhase === 1 && i < hachureCount) {
      const ledgeT = 0.32 + rng() * 0.34
      const lx = cp.x + vx * ledgeT
      const ly = cp.y + vy * ledgeT
      const ledgeLen = actualStep * (0.65 + rng() * 0.75)
      const tilt = (rng() - 0.5) * 0.32
      const tx = cp.tx * Math.cos(tilt) - cp.ty * Math.sin(tilt)
      const ty = cp.tx * Math.sin(tilt) + cp.ty * Math.cos(tilt)
      ctx.globalAlpha = isLineArt ? 0.48 : 0.44
      ctx.lineWidth = Math.max(11, safePx * 0.84)
      ctx.beginPath()
      ctx.moveTo(lx - tx * ledgeLen * 0.5, ly - ty * ledgeLen * 0.5)
      ctx.quadraticCurveTo(lx + (vx / span) * 35, ly + (vy / span) * 35, lx + tx * ledgeLen * 0.5, ly + ty * ledgeLen * 0.5)
      ctx.stroke()
    }
  }
  ctx.restore() // end rock-face clip

  // d) Sunlit upper lip highlight + crisp hand-inked jagged cliff crest rim
  if (!isLineArt) {
    const lipShift = Math.max(42, safePx * 2.1)
    ctx.beginPath()
    for (let i = 0; i < crest.length; i++) {
      const lx = crest[i].x - normals[i].x * lipShift
      const ly = crest[i].y - normals[i].y * lipShift
      if (i === 0) ctx.moveTo(lx, ly)
      else ctx.lineTo(lx, ly)
    }
    if (closed) ctx.closePath()
    ctx.strokeStyle = c.lipAccent
    ctx.lineWidth = Math.max(54, safePx * 2.5)
    ctx.globalAlpha = 0.65
    ctx.stroke()
  }

  // Subtly craggy jagged crest line
  const jaggedCrest: PointMm[] = []
  for (let i = 0; i < crest.length; i++) {
    jaggedCrest.push(crest[i])
    if (i < crest.length - 1) {
      const a = crest[i]
      const b = crest[i + 1]
      const segLen = Math.hypot(b.x - a.x, b.y - a.y)
      if (segLen > 520) {
        const mids = Math.min(3, Math.floor(segLen / 460))
        const n = normals[i]
        const amp = Math.min(44, segLen * 0.032)
        for (let m = 1; m < mids; m++) {
          const t = m / mids
          const shift = (rng() - 0.5) * 2 * amp
          jaggedCrest.push({ x: a.x + (b.x - a.x) * t + n.x * shift, y: a.y + (b.y - a.y) * t + n.y * shift })
        }
      }
    }
  }

  ctx.beginPath()
  tracePoints(ctx, jaggedCrest, closed)
  ctx.strokeStyle = isLineArt ? CARTOGRAPHY_STYLES['line-art'].cliff.rimInk : c.rimInk
  ctx.lineWidth = Math.max(34, safePx * 1.95)
  ctx.globalAlpha = 0.94
  ctx.stroke()

  // Double-pass hand-inked pen rim on pen-parchment / styles with doublePassAlpha
  if (!isLineArt && recipe.ink.doublePassAlpha > 0) {
    ctx.save()
    ctx.translate(safePx * 0.9, -safePx * 0.75)
    ctx.beginPath()
    tracePoints(ctx, jaggedCrest, closed)
    ctx.strokeStyle = c.rimInk
    ctx.lineWidth = Math.max(18, safePx * 1.08)
    ctx.globalAlpha = recipe.ink.doublePassAlpha
    ctx.stroke()
    ctx.restore()
  }

  // Soft broken toe outline to ground rock face into terrain
  ctx.beginPath()
  tracePoints(ctx, toe, closed)
  ctx.strokeStyle = hachureColor
  ctx.lineWidth = Math.max(16, safePx * 0.95)
  ctx.globalAlpha = isLineArt ? 0.55 : 0.40
  ctx.setLineDash([Math.max(160, safePx * 12), Math.max(95, safePx * 7)])
  ctx.stroke()
  ctx.setLineDash([])

  // e) Fallen scree boulders & rubble clusters along cliff toe
  if (safePx < 110) {
    const screeStep = Math.max(480, toeCurve.totalLength / 44)
    let screePlaced = 0
    for (let s = screeStep * 0.35; s < toeCurve.totalLength && screePlaced < 44; s += screeStep * (0.7 + rng() * 0.65)) {
      if (rng() > 0.72) continue
      const pt = samplePolylineAt(toeCurve, s)
      const dir = cliff.highSide === 'left' ? 1 : -1
      const outX = -dir * pt.ty
      const outY = dir * pt.tx
      const rocksInCluster = 1 + Math.floor(rng() * 3)
      for (let k = 0; k < rocksInCluster; k++) {
        const outDist = 70 + rng() * 390
        const alongShift = (rng() - 0.5) * 240
        const rx = pt.x + outX * outDist + pt.tx * alongShift
        const ry = pt.y + outY * outDist + pt.ty * alongShift
        const radius = (k === 0 ? 80 : 38) + rng() * (k === 0 ? 150 : 68)
        const sides = k === 0 ? 5 + Math.floor(rng() * 2) : 4
        const baseAngle = rng() * TAU
        const rockPts: PointMm[] = []
        for (let v = 0; v < sides; v++) {
          const va = baseAngle + (v / sides) * TAU + (rng() - 0.5) * 0.35
          const vr = radius * (0.72 + rng() * 0.38)
          rockPts.push({ x: rx + Math.cos(va) * vr, y: ry + Math.sin(va) * vr })
        }
        ctx.beginPath()
        tracePoints(ctx, rockPts, true)
        ctx.fillStyle = isLineArt ? CARTOGRAPHY_STYLES['line-art'].cliff.screeLight : (k === 0 ? c.screeLight : c.screeDark)
        ctx.globalAlpha = 0.92
        ctx.fill()

        if (!isLineArt && k === 0) {
          ctx.beginPath()
          ctx.moveTo(rx, ry)
          ctx.lineTo(rockPts[1].x, rockPts[1].y)
          ctx.lineTo(rockPts[2].x, rockPts[2].y)
          ctx.lineTo(rockPts[3 % sides].x, rockPts[3 % sides].y)
          ctx.closePath()
          ctx.fillStyle = c.screeDark
          ctx.globalAlpha = 0.55
          ctx.fill()
        }

        ctx.beginPath()
        tracePoints(ctx, rockPts, true)
        ctx.strokeStyle = isLineArt ? CARTOGRAPHY_STYLES['line-art'].cliff.rimInk : c.rimInk
        ctx.globalAlpha = isLineArt ? 0.78 : 0.70
        ctx.lineWidth = Math.max(10, safePx * 0.80)
        ctx.stroke()
      }
      screePlaced++
    }
  }

  ctx.restore()
}

function addExtrudedPolygonShadow(
  ctx: Context,
  polygon: readonly PointMm[],
  dx: number,
  dy: number,
  includeBase: boolean,
): boolean {
  const n = polygon.length
  if (n < 3) return false
  let drew = false
  if (includeBase) drew = addPositiveRing(ctx, polygon) || drew
  const shifted = polygon.map(p => ({ x: p.x + dx, y: p.y + dy }))
  drew = addPositiveRing(ctx, shifted) || drew
  for (let i = 0; i < n; i++) {
    const a = polygon[i]
    const b = polygon[(i + 1) % n]
    drew = addPositiveExtrudedQuad(ctx, a, b, dx, dy) || drew
  }
  return drew
}

function addExtrudedCircleShadow(
  ctx: Context,
  cx: number,
  cy: number,
  radius: number,
  dx: number,
  dy: number,
): boolean {
  const len = Math.hypot(dx, dy)
  if (!(radius > 0) || len < 1e-3) return false
  const px = (-dy / len) * radius
  const py = (dx / len) * radius
  // Base circle (CW = positive winding in screen coords)
  ctx.moveTo(cx + radius, cy)
  ctx.arc(cx, cy, radius, 0, TAU, false)
  ctx.closePath()
  // Shifted circle
  ctx.moveTo(cx + dx + radius, cy + dy)
  ctx.arc(cx + dx, cy + dy, radius, 0, TAU, false)
  ctx.closePath()
  // Connecting tangent hull quad
  addPositiveExtrudedQuad(
    ctx,
    { x: cx + px, y: cy + py },
    { x: cx - px, y: cy - py },
    dx,
    dy,
  )
  return true
}

function roomShadowHeightMm(
  room: RoomV2,
  buildingsById: ReadonlyMap<string, BuildingV2>,
  floorElevationMm: number,
): number {
  const building = room.buildingId ? buildingsById.get(room.buildingId) : undefined
  const profile = resolveBuildingProfile(building, room)
  const storeys = Math.max(1, profile.storeys)
  const baseHeight = room.tower
    ? Math.max(5800, 5800 * (storeys > 1 ? 0.65 * storeys : 1))
    : Math.max(3400 * storeys, profile.storeyHeightMm * storeys + 600)
  const elevLift = Math.max(0, room.elevationMm - floorElevationMm) * 0.45
  return baseHeight + elevLift
}

/** Draw unified height-driven directional shadows for rooms, roofs, round towers, walls, and elevated plateaus. */
export function drawStructureShadows2D(
  ctx: Context,
  view: WorldViewV2,
  visible: BoundsMm,
  styleId: CartographyStyleId,
  _pixel: number,
  sun: ReturnType<typeof mapLight>,
  scalePlacement?: (id: string) => boolean,
): void {
  const recipe = CARTOGRAPHY_STYLES[styleId]
  if (styleId === 'line-art' || recipe.shadow.structureOpacity <= 0 || sun.opacity <= 0 || sun.length <= 0) return

  const sunMag = Math.hypot(sun.shadowX, sun.shadowY)
  if (sunMag < 1e-6) return
  const ux = sun.shadowX / sunMag
  const uy = sun.shadowY / sunMag
  const maxReach = recipe.shadow.maxReachMm
  if (maxReach <= 0) return

  const baseAlpha = Math.min(0.45, recipe.shadow.structureOpacity * Math.max(0.45, sun.opacity))
  const buildingsById = new Map(view.buildings.map(b => [b.id, b]))
  const floorElev = view.floor.elevationMm

  // 1. Elevated dry terrain plateaus (subtle drop shadow clipped outside plateau tops)
  const elevatedPlateaus: { area: TerrainAreaV2; dx: number; dy: number }[] = []
  for (const area of view.terrainAreas) {
    if (area.kind === 'water' || area.polygonMm.length < 3) continue
    if (isLayerHidden(view.layers, area.layerId)) continue
    if (scalePlacement && !scalePlacement(area.id)) continue
    const elevDiff = area.elevationMm - floorElev
    if (elevDiff <= 150) continue
    const reach = Math.min(maxReach * 0.72, elevDiff * 0.42 * sun.length)
    if (reach <= 4) continue
    const bounds = boundsOfPlanPoints(area.polygonMm)
    if (!bounds || !overlapBounds(bounds, visible, reach)) continue
    elevatedPlateaus.push({ area, dx: ux * reach, dy: uy * reach })
  }

  if (elevatedPlateaus.length > 0) {
    ctx.save()
    const pad = maxReach + 1000
    const clipX = visible.x - pad
    const clipY = visible.y - pad
    const clipW = visible.width + pad * 2
    const clipH = visible.height + pad * 2
    for (const { area } of elevatedPlateaus) {
      ctx.beginPath()
      ctx.rect(clipX, clipY, clipW, clipH)
      tracePoints(ctx, area.polygonMm, true)
      ctx.clip('evenodd')
    }
    ctx.beginPath()
    let hasPlateauPath = false
    for (const { area, dx, dy } of elevatedPlateaus) {
      hasPlateauPath = addExtrudedPolygonShadow(ctx, area.polygonMm, dx, dy, false) || hasPlateauPath
    }
    if (hasPlateauPath) {
      ctx.fillStyle = recipe.shadow.color
      ctx.globalAlpha = baseAlpha * 0.55
      ctx.fill('nonzero')
    }
    ctx.restore()
  }

  // 2. Unified single-pass structure shadow for rooms (incl. round towers) + standalone exterior walls
  const buildStructurePath = (reachScale: number): boolean => {
    ctx.beginPath()
    let hasGeometry = false

    for (const room of view.rooms) {
      if (isLayerHidden(view.layers, room.layerId)) continue
      if (scalePlacement && !scalePlacement(room.id)) continue
      const heightMm = roomShadowHeightMm(room, buildingsById, floorElev)
      const reach = Math.min(maxReach, heightMm * 0.44 * sun.length) * reachScale
      if (reach <= 4) continue

      if (room.tower && room.tower.radiusMm > 0) {
        const { centerMm, radiusMm } = room.tower
        const towerBounds: BoundsMm = {
          x: centerMm.x - radiusMm,
          y: centerMm.y - radiusMm,
          width: radiusMm * 2,
          height: radiusMm * 2,
        }
        if (!overlapBounds(towerBounds, visible, reach)) continue
        hasGeometry = addExtrudedCircleShadow(ctx, centerMm.x, centerMm.y, radiusMm, ux * reach, uy * reach) || hasGeometry
        continue
      }

      if (room.polygonMm.length < 3) continue
      const bounds = boundsOfPlanPoints(room.polygonMm)
      if (!bounds || !overlapBounds(bounds, visible, reach)) continue
      hasGeometry = addExtrudedPolygonShadow(ctx, room.polygonMm, ux * reach, uy * reach, true) || hasGeometry
    }

    for (const wall of view.walls) {
      if (wall.roomIds.length > 0) continue
      if (isLayerHidden(view.layers, wall.layerId)) continue
      if (scalePlacement && !scalePlacement(wall.id)) continue
      const reach = Math.min(maxReach, Math.max(300, wall.heightMm) * 0.44 * sun.length) * reachScale
      if (reach <= 4) continue
      const { startMm: a, endMm: b } = wall
      const segLen = Math.hypot(b.x - a.x, b.y - a.y)
      if (segLen < 1) continue
      const halfThick = Math.max(40, wall.thicknessMm * 0.5)
      const wallBounds = boundsOfPlanPoints([a, b], halfThick)
      if (!wallBounds || !overlapBounds(wallBounds, visible, reach)) continue
      const nx = (-(b.y - a.y) / segLen) * halfThick
      const ny = ((b.x - a.x) / segLen) * halfThick
      const footprint: PointMm[] = [
        { x: a.x + nx, y: a.y + ny },
        { x: b.x + nx, y: b.y + ny },
        { x: b.x - nx, y: b.y - ny },
        { x: a.x - nx, y: a.y - ny },
      ]
      hasGeometry = addExtrudedPolygonShadow(ctx, footprint, ux * reach, uy * reach, true) || hasGeometry
    }

    return hasGeometry
  }

  ctx.save()
  ctx.fillStyle = recipe.shadow.color
  if (recipe.shadow.softEdge) {
    // Subtle soft penumbra tip + unified crisp core (no internal overlap blotches)
    if (buildStructurePath(1.07)) {
      ctx.globalAlpha = baseAlpha * 0.24
      ctx.fill('nonzero')
    }
    if (buildStructurePath(1)) {
      ctx.globalAlpha = baseAlpha * 0.86
      ctx.fill('nonzero')
    }
  } else if (buildStructurePath(1)) {
    ctx.globalAlpha = baseAlpha
    ctx.fill('nonzero')
  }
  ctx.restore()
}

/** The field angle belongs to the soil, so it survives detaching a district,
 * saves, audience filtering and tiled export. Ordinary loam remains bare. */
export function drawFieldRows2D(ctx: Context, area: TerrainAreaV2, styleId: CartographyStyleId, pixel: number) {
  const bounds = boundsOfPlanPoints(area.polygonMm)
  if (!bounds || area.furrowAngleDeg === undefined || styleId === 'line-art') return
  const pen = styleId === 'pen-parchment', cartoon = styleId === 'cartoon-storybook'
  const recipe = CARTOGRAPHY_STYLES[styleId]
  const rng = seededRng(area.id + ':furrows')
  const theta = area.furrowAngleDeg * Math.PI / 180
  const c = Math.abs(Math.cos(theta)), s = Math.abs(Math.sin(theta))
  const width = c * bounds.width + s * bounds.height, height = s * bounds.width + c * bounds.height
  const pitch = Math.max(790, 6 * pixel, height / 110)
  const spacing = Math.max(280, 2.6 * pixel, width / 180)
  ctx.save()
  ctx.beginPath()
  for (const p of area.polygonMm) ctx.lineTo(p.x, p.y)
  ctx.closePath()
  ctx.clip()
  ctx.save()
  ctx.translate(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  ctx.rotate(theta)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (let row = 0; row * pitch < height + pitch; row++) {
    const y = row * pitch - height / 2
    const yellow = Math.floor(row / 4) % 2 === 0
    const leaf = yellow ? (pen ? '#b38c3f' : cartoon ? '#f2ba47' : '#cd9636') : recipe.foliage.shrub[1]
    const light = yellow ? '#ffdf85' : cartoon ? '#d5ed6d' : '#cbd87d'
    const wiggle = (x: number) => 24 * Math.sin(x / 825 + row * 0.51) + 13 * Math.cos(x / 422 + row)
    const ridge = (offset: number, weight: number, tone: string, opacity: number) => {
      ctx.globalAlpha = opacity
      ctx.lineWidth = weight
      ctx.strokeStyle = tone
      ctx.beginPath()
      for (let x = -width / 2; x <= width / 2 + spacing; x += spacing) ctx.lineTo(x, y + wiggle(x) + offset)
      ctx.stroke()
    }
    ridge(85, pitch * 0.68, recipe.prop.woodShadow, pen ? 0.16 : 0.32)
    ridge(210, Math.max(29, pixel * 0.9), recipe.ink.soft, pen ? 0.68 : 0.46)
    ridge(-176, 82, recipe.paper.base, 0.54)
    ridge(0, pitch * 0.32, leaf, 0.52)
    if (pixel > 95) continue
    for (let x = -width / 2 + rng() * 210; x < width / 2; x += spacing * (0.85 + rng() * 0.3)) {
      const at = y + wiggle(x) + (rng() - 0.5) * 64
      const h = 92 + rng() * 90
      if (rng() < 0.085 || (row % 3 && Math.sin(x / 560 + row * .15) > .96)) continue
      ctx.globalAlpha = pen ? 0.76 : 0.92
      ctx.fillStyle = leaf
      ctx.strokeStyle = pen ? recipe.ink.soft : recipe.prop.woodShadow
      ctx.lineWidth = Math.max(pixel * 0.72, 12)
      ctx.beginPath()
      ctx.moveTo(x, at + 78)
      ctx.quadraticCurveTo(x - h, at - 20, x - h * 0.7, at - h)
      ctx.quadraticCurveTo(x, at - h * 0.54, x, at)
      ctx.quadraticCurveTo(x + 50, at - h, x + h, at - h * 0.7)
      ctx.quadraticCurveTo(x + h * 0.7, at + 44, x, at + 78)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = light
      ctx.beginPath()
      ctx.ellipse(x + 14, at - 48, 38, h * 0.58, 0.38, 0, TAU)
      ctx.fill()
      if (pen) {
        ctx.beginPath()
        ctx.moveTo(x - 96, at + 175)
        ctx.lineTo(x + 3, at + 109)
        ctx.stroke()
      }
    }
  }
  ctx.restore()
  // Leave a compact earthen headland for the fence, handcarts and stored grain.
  const margin = Math.min(2060, Math.min(bounds.width, bounds.height) * .15)
  ctx.beginPath()
  tracePoints(ctx, area.polygonMm, true)
  ctx.lineJoin = 'round'
  ctx.strokeStyle = recipe.prop.woodShadow
  ctx.globalAlpha = .55
  ctx.lineWidth = margin * 2 + Math.max(75, pixel * 2)
  ctx.stroke()
  ctx.strokeStyle = pen ? '#d5be91' : cartoon ? '#bc874b' : '#987043'
  ctx.globalAlpha = .99
  ctx.lineWidth = 2 * margin
  ctx.stroke()
  ctx.strokeStyle = recipe.ink.highlight
  ctx.lineWidth = margin * 1.85
  ctx.globalAlpha = pen ? .18 : .11
  ctx.stroke()
  ctx.setLineDash([86, 315, 48, 340, 235, 412])
  ctx.lineWidth = Math.min(margin, 1950)
  ctx.globalAlpha = .07
  ctx.strokeStyle = recipe.prop.woodShadow
  ctx.stroke()
  ctx.restore()
}
