import type {
  CartographyStyleId,
  MapLetteringStyle,
  NotePinTone,
  NoteV2,
  PointMm,
} from '@sceneweave/core'

type Context = CanvasRenderingContext2D

export interface CurvedTextStyle2D {
  styleId: CartographyStyleId
  labelStyle?: MapLetteringStyle
  pixel: number
  fontScale?: number
  selected?: boolean
  isWater?: boolean
}

interface ArcSample {
  x: number
  y: number
  s: number
}

interface CurvePoint {
  x: number
  y: number
  angle: number
}

interface TypographyRecipe {
  fill: string
  halo: string
  haloWidth: number
  fontWeight: string
  fontStyle: string
  fontSize: number
  trackingEm: number
  bannerFill: string
  bannerEdge: string
  bannerInner: string
  flourishColor: string
}

const TAU = Math.PI * 2
const SERIF_STACK = 'Georgia, "Songti SC", "Noto Serif SC", "STSong", serif'

function safePixel(pixel: number): number {
  return Number.isFinite(pixel) && pixel > 0 ? pixel : 20
}

function resolveTypography(
  styleId: CartographyStyleId,
  labelStyle: MapLetteringStyle,
  isWater: boolean,
): TypographyRecipe {
  const effective: MapLetteringStyle = isWater && labelStyle === 'road' ? 'river' : labelStyle
  const isPen = styleId === 'pen-parchment'
  const isCartoon = styleId === 'cartoon-storybook'
  const isLine = styleId === 'line-art'

  const parchmentHalo = isPen ? 'rgba(244, 236, 214, 0.90)'
    : isCartoon ? 'rgba(255, 250, 238, 0.94)'
      : isLine ? 'rgba(255, 255, 255, 0.95)'
        : 'rgba(241, 229, 200, 0.88)'

  const waterHalo = isLine ? 'rgba(255, 255, 255, 0.94)'
    : isCartoon ? 'rgba(232, 249, 248, 0.88)'
      : 'rgba(220, 238, 236, 0.84)'

  const bannerFill = isPen ? '#f1e5c8' : isCartoon ? '#fff5dc' : isLine ? '#ffffff' : '#ede0c0'
  const bannerEdge = isPen ? '#4c3825' : isCartoon ? '#3b2c3a' : isLine ? '#242220' : '#583b22'
  const bannerInner = isLine ? '#7c7870' : '#b88c46'

  if (effective === 'river') {
    return {
      fill: isLine ? '#1e3038' : isCartoon ? '#17546e' : '#1b4a5e',
      halo: waterHalo,
      haloWidth: 3.4,
      fontWeight: '600',
      fontStyle: 'italic',
      fontSize: 12.5,
      trackingEm: 0.24,
      bannerFill,
      bannerEdge,
      bannerInner,
      flourishColor: '#3f7e8f',
    }
  }
  if (effective === 'region') {
    return {
      fill: isLine ? '#1d1c1a' : isCartoon ? '#362336' : '#352213',
      halo: parchmentHalo,
      haloWidth: 4.0,
      fontWeight: '700',
      fontStyle: 'normal',
      fontSize: 16.5,
      trackingEm: 0.34,
      bannerFill,
      bannerEdge,
      bannerInner,
      flourishColor: '#9c7134',
    }
  }
  if (effective === 'landmark') {
    return {
      fill: isLine ? '#1d1c1a' : isCartoon ? '#472536' : '#432014',
      halo: parchmentHalo,
      haloWidth: 3.6,
      fontWeight: '700',
      fontStyle: 'normal',
      fontSize: 13.5,
      trackingEm: 0.14,
      bannerFill,
      bannerEdge,
      bannerInner,
      flourishColor: isLine ? '#44403a' : '#a8782f',
    }
  }
  if (effective === 'banner') {
    return {
      fill: isLine ? '#1e1d1b' : isCartoon ? '#382334' : '#3a2414',
      halo: 'rgba(255, 250, 236, 0)',
      haloWidth: 0,
      fontWeight: '700',
      fontStyle: 'normal',
      fontSize: 12.5,
      trackingEm: 0.12,
      bannerFill,
      bannerEdge,
      bannerInner,
      flourishColor: bannerInner,
    }
  }
  return {
    fill: isLine ? '#242220' : isCartoon ? '#44323a' : '#3f2c1b',
    halo: parchmentHalo,
    haloWidth: 3.2,
    fontWeight: '600',
    fontStyle: 'italic',
    fontSize: 11.5,
    trackingEm: 0.12,
    bannerFill,
    bannerEdge,
    bannerInner,
    flourishColor: '#8d6d48',
  }
}

function buildArcSamples(points: readonly PointMm[], scaleDiv: number): { samples: ArcSample[]; totalPx: number } {
  const samples: ArcSample[] = []
  let acc = 0
  for (let i = 0; i < points.length; i++) {
    const x = points[i].x / scaleDiv
    const y = points[i].y / scaleDiv
    if (i > 0) {
      const prev = samples[samples.length - 1]
      const seg = Math.hypot(x - prev.x, y - prev.y)
      if (seg < 1e-4) continue
      acc += seg
    }
    samples.push({ x, y, s: acc })
  }
  return { samples, totalPx: acc }
}

function interpolatePoint(samples: readonly ArcSample[], s: number): { x: number; y: number } {
  if (s <= 0) return { x: samples[0].x, y: samples[0].y }
  const last = samples[samples.length - 1]
  if (s >= last.s) return { x: last.x, y: last.y }
  let lo = 0
  let hi = samples.length - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (samples[mid].s <= s) lo = mid
    else hi = mid
  }
  const a = samples[lo]
  const b = samples[hi]
  const span = Math.max(1e-6, b.s - a.s)
  const t = (s - a.s) / span
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}

function samplePolylineAt(samples: readonly ArcSample[], totalPx: number, s: number, windowPx: number): CurvePoint {
  const clamped = Math.max(0, Math.min(totalPx, s))
  const pos = interpolatePoint(samples, clamped)
  const pBack = interpolatePoint(samples, Math.max(0, clamped - windowPx))
  const pFwd = interpolatePoint(samples, Math.min(totalPx, clamped + windowPx))
  let dx = pFwd.x - pBack.x
  let dy = pFwd.y - pBack.y
  if (Math.hypot(dx, dy) < 1e-4) {
    dx = 1
    dy = 0
  }
  return { x: pos.x, y: pos.y, angle: Math.atan2(dy, dx) }
}

function ensureLeftToRight(points: readonly PointMm[]): PointMm[] {
  const first = points[0]
  const last = points[points.length - 1]
  if (last.x < first.x) {
    return [...points].reverse()
  }
  return [...points]
}

function polylineLengthMm(points: readonly PointMm[]): number {
  let len = 0
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
  }
  return len
}

function applyFont(ctx: Context, recipe: TypographyRecipe, fontSize: number): void {
  ctx.font = `${recipe.fontStyle} ${recipe.fontWeight} ${fontSize.toFixed(1)}px ${SERIF_STACK}`
}

function drawGuideCurve(ctx: Context, samples: readonly ArcSample[]): void {
  if (samples.length < 2) return
  ctx.save()
  ctx.strokeStyle = '#d4a238'
  ctx.lineWidth = 1.4
  ctx.setLineDash([5, 3])
  ctx.beginPath()
  ctx.moveTo(samples[0].x, samples[0].y)
  for (let i = 1; i < samples.length; i++) ctx.lineTo(samples[i].x, samples[i].y)
  ctx.stroke()
  ctx.setLineDash([])
  for (const pt of [samples[0], samples[samples.length - 1]]) {
    ctx.beginPath()
    ctx.arc(pt.x, pt.y, 3.6, 0, TAU)
    ctx.fillStyle = '#fff3cf'
    ctx.fill()
    ctx.stroke()
  }
  ctx.restore()
}

function drawCurvedRibbon(
  ctx: Context,
  samples: readonly ArcSample[],
  totalPx: number,
  startS: number,
  endS: number,
  halfHeight: number,
  recipe: TypographyRecipe,
): void {
  const pad = 10
  const s0 = Math.max(0, startS - pad)
  const s1 = Math.min(totalPx, endS + pad)
  const steps = Math.max(6, Math.ceil((s1 - s0) / 10))
  const top: { x: number; y: number }[] = []
  const bot: { x: number; y: number }[] = []
  const notch = Math.min(7, halfHeight * 0.65)
  for (let i = 0; i <= steps; i++) {
    const s = s0 + ((s1 - s0) * i) / steps
    const p = samplePolylineAt(samples, totalPx, s, 8)
    const nx = -Math.sin(p.angle) * halfHeight
    const ny = Math.cos(p.angle) * halfHeight
    top.push({ x: p.x + nx, y: p.y + ny })
    bot.push({ x: p.x - nx, y: p.y - ny })
  }
  const leftMid = samplePolylineAt(samples, totalPx, s0, 8)
  const rightMid = samplePolylineAt(samples, totalPx, s1, 8)
  const leftNotch = {
    x: leftMid.x + Math.cos(leftMid.angle) * notch,
    y: leftMid.y + Math.sin(leftMid.angle) * notch,
  }
  const rightNotch = {
    x: rightMid.x - Math.cos(rightMid.angle) * notch,
    y: rightMid.y - Math.sin(rightMid.angle) * notch,
  }

  const trace = (ox = 0, oy = 0) => {
    ctx.beginPath()
    ctx.moveTo(top[0].x + ox, top[0].y + oy)
    for (let i = 1; i < top.length; i++) ctx.lineTo(top[i].x + ox, top[i].y + oy)
    ctx.lineTo(rightNotch.x + ox, rightNotch.y + oy)
    for (let i = bot.length - 1; i >= 0; i--) ctx.lineTo(bot[i].x + ox, bot[i].y + oy)
    ctx.lineTo(leftNotch.x + ox, leftNotch.y + oy)
    ctx.closePath()
  }

  trace(1.2, 2.0)
  ctx.fillStyle = 'rgba(28, 22, 16, 0.24)'
  ctx.fill()

  trace()
  ctx.fillStyle = recipe.bannerFill
  ctx.fill()
  ctx.strokeStyle = recipe.bannerEdge
  ctx.lineWidth = 1.4
  ctx.lineJoin = 'round'
  ctx.stroke()

  // Delicate inner hairline trim
  const innerOffset = halfHeight * 0.76
  ctx.beginPath()
  for (let i = 0; i <= steps; i++) {
    const s = s0 + ((s1 - s0) * i) / steps
    const p = samplePolylineAt(samples, totalPx, s, 8)
    const nx = -Math.sin(p.angle) * innerOffset
    const ny = Math.cos(p.angle) * innerOffset
    if (i === 0) ctx.moveTo(p.x + nx, p.y + ny)
    else ctx.lineTo(p.x + nx, p.y + ny)
  }
  ctx.strokeStyle = recipe.bannerInner
  ctx.lineWidth = 0.75
  ctx.stroke()
}

function drawCurvedUnderline(
  ctx: Context,
  samples: readonly ArcSample[],
  totalPx: number,
  startS: number,
  endS: number,
  offset: number,
  color: string,
): void {
  const steps = Math.max(4, Math.ceil((endS - startS) / 10))
  ctx.save()
  ctx.beginPath()
  for (let i = 0; i <= steps; i++) {
    const s = startS + ((endS - startS) * i) / steps
    const p = samplePolylineAt(samples, totalPx, s, 8)
    const nx = -Math.sin(p.angle) * offset
    const ny = Math.cos(p.angle) * offset
    if (i === 0) ctx.moveTo(p.x + nx, p.y + ny)
    else ctx.lineTo(p.x + nx, p.y + ny)
  }
  ctx.strokeStyle = color
  ctx.lineWidth = 1.25
  ctx.lineCap = 'round'
  ctx.stroke()
  ctx.restore()
}

/**
 * Render curved cartographic lettering along a world-mm polyline.
 * Returns `false` if the text is empty or the curve is shorter than 200 mm.
 */
export function drawCurvedMapText2D(
  ctx: CanvasRenderingContext2D,
  text: string,
  pointsMm: readonly PointMm[],
  options: CurvedTextStyle2D,
): boolean {
  const trimmed = text.trim()
  if (!trimmed || pointsMm.length < 2) return false
  if (polylineLengthMm(pointsMm) < 200) return false

  const px = safePixel(options.pixel)
  const ordered = ensureLeftToRight(pointsMm)
  const { samples, totalPx } = buildArcSamples(ordered, px)
  if (samples.length < 2 || totalPx < 1) return false

  const fontScale = Number.isFinite(options.fontScale) ? Math.max(0.5, Math.min(3, options.fontScale!)) : 1
  const labelStyle: MapLetteringStyle = options.labelStyle ?? (options.isWater ? 'river' : 'road')
  const recipe = resolveTypography(options.styleId, labelStyle, !!options.isWater)
  const chars = Array.from(trimmed)
  let fontSize = recipe.fontSize * fontScale
  let tracking = fontSize * recipe.trackingEm

  ctx.save()
  ctx.scale(px, px)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  if (options.selected) {
    drawGuideCurve(ctx, samples)
  }

  applyFont(ctx, recipe, fontSize)
  const measureAdvances = () => chars.map(ch => Math.max(fontSize * 0.25, ctx.measureText(ch).width))
  let widths = measureAdvances()
  let totalTextPx = widths.reduce((sum, w) => sum + w, 0) + Math.max(0, chars.length - 1) * tracking

  // Gently tighten tracking or shrink slightly if text exceeds available curve span
  if (totalTextPx > totalPx * 0.94 && chars.length > 1) {
    tracking = Math.max(fontSize * 0.02, tracking * 0.25)
    totalTextPx = widths.reduce((sum, w) => sum + w, 0) + (chars.length - 1) * tracking
  }
  if (totalTextPx > totalPx * 0.96) {
    const ratio = Math.max(0.72, (totalPx * 0.96) / Math.max(1, totalTextPx))
    fontSize *= ratio
    tracking *= ratio
    applyFont(ctx, recipe, fontSize)
    widths = measureAdvances()
    totalTextPx = widths.reduce((sum, w) => sum + w, 0) + Math.max(0, chars.length - 1) * tracking
  }

  const startS = Math.max(0, (totalPx - totalTextPx) * 0.5)
  const endS = Math.min(totalPx, startS + totalTextPx)

  if (labelStyle === 'banner') {
    drawCurvedRibbon(ctx, samples, totalPx, startS, endS, fontSize * 0.88, recipe)
  } else if (labelStyle === 'landmark') {
    drawCurvedUnderline(ctx, samples, totalPx, startS, endS, fontSize * 0.62, recipe.flourishColor)
  }

  const smoothWindow = Math.max(5, fontSize * 0.65)
  let cursor = startS
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    const w = widths[i]
    const centerS = cursor + w * 0.5
    const sample = samplePolylineAt(samples, totalPx, centerS, smoothWindow)
    ctx.save()
    ctx.translate(sample.x, sample.y)
    ctx.rotate(sample.angle)
    if (recipe.haloWidth > 0 && typeof ctx.strokeText === 'function') {
      ctx.strokeStyle = recipe.halo
      ctx.lineWidth = recipe.haloWidth
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      ctx.strokeText(ch, 0, 0)
    }
    ctx.fillStyle = recipe.fill
    ctx.fillText(ch, 0, 0)
    ctx.restore()
    cursor += w + tracking
  }

  ctx.restore()
  return true
}

const PIN_TONES: Readonly<Record<NotePinTone, { core: string; deep: string; glow: string }>> = {
  crimson: { core: '#a82c2c', deep: '#6b181b', glow: '#e07a6e' },
  amber: { core: '#c27b22', deep: '#7a4910', glow: '#f2cb72' },
  cobalt: { core: '#2e5d96', deep: '#1b375e', glow: '#82aee0' },
  emerald: { core: '#2e7552', deep: '#1a4932', glow: '#7ec49d' },
  slate: { core: '#505a68', deep: '#2d333d', glow: '#a1adb9' },
}

/** Draw a tabletop adventure-module numbered encounter medallion badge. */
export function drawEncounterPin2D(
  ctx: CanvasRenderingContext2D,
  note: NoteV2,
  styleId: CartographyStyleId,
  pixel: number,
  selected = false,
): void {
  const px = safePixel(pixel)
  const tone = PIN_TONES[note.pinTone ?? 'crimson'] ?? PIN_TONES.crimson
  const numText = note.pinNumber !== undefined ? String(Math.round(note.pinNumber)) : '•'
  const radius = numText.length >= 2 ? 13.5 : 12
  const isLine = styleId === 'line-art'
  const isCartoon = styleId === 'cartoon-storybook'
  const isPen = styleId === 'pen-parchment'

  const rimColor = isLine ? '#242220' : isPen ? '#c49d56' : isCartoon ? '#f0c45e' : '#d8ae58'
  const rimEdge = isLine ? '#1a1a18' : isCartoon ? '#342433' : '#2d1e12'

  ctx.save()
  ctx.translate(note.positionMm.x, note.positionMm.y)
  ctx.scale(px, px)

  // Drop shadow
  if (!isLine) {
    ctx.beginPath()
    ctx.arc(1.2, 2.2, radius + 1.4, 0, TAU)
    ctx.fillStyle = 'rgba(20, 14, 10, 0.34)'
    ctx.fill()
  }

  // GM dashed ring indicator
  if (note.visibility === 'gm') {
    ctx.save()
    ctx.beginPath()
    ctx.arc(0, 0, radius + 4.4, 0, TAU)
    ctx.strokeStyle = isLine ? '#383430' : '#f0c15a'
    ctx.lineWidth = 1.3
    ctx.setLineDash([3.5, 2.5])
    ctx.stroke()
    ctx.restore()
  }

  // Selection highlight halo
  if (selected) {
    ctx.beginPath()
    ctx.arc(0, 0, radius + 6.2, 0, TAU)
    ctx.strokeStyle = '#ffdf75'
    ctx.lineWidth = 2.4
    ctx.stroke()
  }

  // Outer brass / ink ring
  ctx.beginPath()
  ctx.arc(0, 0, radius + 1.6, 0, TAU)
  ctx.fillStyle = rimColor
  ctx.fill()
  ctx.strokeStyle = rimEdge
  ctx.lineWidth = isCartoon ? 1.8 : 1.15
  ctx.stroke()

  // Colored wax-seal / enamel core
  ctx.beginPath()
  ctx.arc(0, 0, radius - 1.0, 0, TAU)
  if (isLine) {
    ctx.fillStyle = '#f8f6f0'
    ctx.fill()
    ctx.strokeStyle = '#1e1c1a'
    ctx.lineWidth = 1.2
    ctx.stroke()
  } else {
    const grad = ctx.createRadialGradient(-radius * 0.28, -radius * 0.32, 1, 0, 0, radius)
    grad.addColorStop(0, tone.glow)
    grad.addColorStop(0.28, tone.core)
    grad.addColorStop(1, tone.deep)
    ctx.fillStyle = grad
    ctx.fill()
    ctx.strokeStyle = 'rgba(20, 12, 8, 0.45)'
    ctx.lineWidth = 0.85
    ctx.stroke()

    // Inner delicate highlight arc
    ctx.beginPath()
    ctx.arc(0, 0, radius - 3.2, Math.PI * 1.12, Math.PI * 1.68)
    ctx.strokeStyle = 'rgba(255, 248, 232, 0.48)'
    ctx.lineWidth = 1.15
    ctx.lineCap = 'round'
    ctx.stroke()
  }

  // Centered bold number
  ctx.font = `700 ${numText.length >= 2 ? 11.5 : 13}px ${SERIF_STACK}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  if (!isLine) {
    ctx.fillStyle = 'rgba(18, 10, 6, 0.55)'
    ctx.fillText(numText, 0.6, 1.1)
  }
  ctx.fillStyle = isLine ? '#1a1816' : '#fff8e8'
  ctx.fillText(numText, 0, 0.3)

  // Compact title pill tucked right below medallion
  const title = note.title?.trim()
  if (title) {
    ctx.font = `600 10.5px ${SERIF_STACK}`
    const tw = Math.min(180, ctx.measureText(title).width)
    const pw = tw + 12
    const ph = 16
    const py = radius + 11.5
    ctx.beginPath()
    ctx.roundRect(-pw / 2, py - ph / 2, pw, ph, 4)
    ctx.fillStyle = isLine ? '#ffffff' : isPen ? '#f3e7cb' : '#f7ecd1'
    ctx.fill()
    ctx.strokeStyle = isLine ? '#242220' : '#5e4328'
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.fillStyle = isLine ? '#1e1c1a' : '#2e2014'
    ctx.fillText(title, 0, py + 0.3, tw + 2)
  }

  ctx.restore()
}

/** Draw a free-placed cartographic label (`note.kind === 'label'`), curved or straight. */
export function drawStyledFreeLabel2D(
  ctx: CanvasRenderingContext2D,
  note: NoteV2,
  styleId: CartographyStyleId,
  pixel: number,
  selected = false,
): void {
  const text = (note.text || note.title || '').trim()
  if (!text) return
  const labelStyle: MapLetteringStyle = note.labelStyle ?? 'region'

  if (note.curvePointsMm && note.curvePointsMm.length >= 2) {
    const ok = drawCurvedMapText2D(ctx, text, note.curvePointsMm, {
      styleId,
      labelStyle,
      pixel,
      fontScale: note.fontScale,
      selected,
      isWater: labelStyle === 'river',
    })
    if (ok) return
  }

  const px = safePixel(pixel)
  const fontScale = Number.isFinite(note.fontScale) ? Math.max(0.5, Math.min(3, note.fontScale!)) : 1
  const recipe = resolveTypography(styleId, labelStyle, labelStyle === 'river')
  const fontSize = recipe.fontSize * fontScale

  ctx.save()
  ctx.translate(note.positionMm.x, note.positionMm.y)
  ctx.scale(px, px)
  applyFont(ctx, recipe, fontSize)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  const measuredW = ctx.measureText(text).width
  const padX = 12
  const halfW = measuredW * 0.5 + padX
  const halfH = fontSize * 0.85

  if (labelStyle === 'banner') {
    const notch = Math.min(7, halfH * 0.65)
    const trace = (ox = 0, oy = 0) => {
      ctx.beginPath()
      ctx.moveTo(-halfW - 4 + ox, -halfH + oy)
      ctx.lineTo(halfW + 4 + ox, -halfH + oy)
      ctx.lineTo(halfW - notch + 4 + ox, oy)
      ctx.lineTo(halfW + 4 + ox, halfH + oy)
      ctx.lineTo(-halfW - 4 + ox, halfH + oy)
      ctx.lineTo(-halfW + notch - 4 + ox, oy)
      ctx.closePath()
    }
    trace(1.2, 2.0)
    ctx.fillStyle = 'rgba(28, 22, 16, 0.24)'
    ctx.fill()
    trace()
    ctx.fillStyle = recipe.bannerFill
    ctx.fill()
    ctx.strokeStyle = recipe.bannerEdge
    ctx.lineWidth = 1.4
    ctx.lineJoin = 'round'
    ctx.stroke()
    ctx.strokeStyle = recipe.bannerInner
    ctx.lineWidth = 0.75
    ctx.strokeRect(-halfW + 4, -halfH + 2.8, (halfW - 4) * 2, (halfH - 2.8) * 2)
  } else if (labelStyle === 'landmark') {
    ctx.beginPath()
    ctx.moveTo(-measuredW * 0.48, fontSize * 0.62)
    ctx.lineTo(measuredW * 0.48, fontSize * 0.62)
    ctx.strokeStyle = recipe.flourishColor
    ctx.lineWidth = 1.25
    ctx.lineCap = 'round'
    ctx.stroke()
  }

  if (recipe.haloWidth > 0 && typeof ctx.strokeText === 'function') {
    ctx.strokeStyle = recipe.halo
    ctx.lineWidth = recipe.haloWidth
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.strokeText(text, 0, 0)
  }
  ctx.fillStyle = recipe.fill
  ctx.fillText(text, 0, 0)

  if (selected || note.visibility === 'gm') {
    ctx.save()
    ctx.strokeStyle = selected ? '#ffdf75' : 'rgba(220, 178, 86, 0.72)'
    ctx.lineWidth = selected ? 1.6 : 1.0
    ctx.setLineDash([4, 3])
    ctx.strokeRect(-halfW, -halfH - 1, halfW * 2, (halfH + 1) * 2)
    ctx.restore()
  }

  ctx.restore()
}
