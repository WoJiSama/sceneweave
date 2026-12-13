import type { ArtStyle2D, FluidContactBankV2, PointMm, TerrainAreaV2, WorldViewV2 } from '@sceneweave/core'
import { createFluidField, type FluidBoundarySegment, type FluidProfile } from '@sceneweave/terrain'

// Caches belong to the filtered view, never to the source id shared by GM and player.
const fields = new WeakMap<WorldViewV2, ReturnType<typeof createFluidField>>()
export function canvasFluidField(view: WorldViewV2) {
  let field = fields.get(view)
  if (!field) fields.set(view, field = createFluidField(view))
  return field
}

type Context = CanvasRenderingContext2D
const banks: Record<FluidContactBankV2, [string, string, string]> = {
  soil: ['#5f523b', '#a68e5f', '#646c36'],
  sand: ['#ae8652', '#e4c487', '#f0dca3'],
  rock: ['#4b5150', '#8d8980', '#b9ae91'],
  wood: ['#543829', '#94623d', '#d8a661'],
  metal: ['#2d3c4a', '#657c82', '#abc2c8'],
  masonry: ['#545151', '#a29986', '#c7c2af'],
}
const liquids = {
  water: ['#10586d', '#86d4c1', '#e6ffed'],
  coolant: ['#123d63', '#15d0c6', '#a6fffc'],
  lava: ['#531f26', '#be4122', '#ffb52f'],
}

interface FieldStroke {
  origin: PointMm
  direction: PointMm
  length: number
  intensity: number
}

const strokes = new WeakMap<FluidProfile, FieldStroke[]>()

function randomSequence(seed: number) {
  return () => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
}

/** Fixed world sites so a crop, a zoom or an export does not displace ripples. */
function flowStrokes(profile: FluidProfile, area: TerrainAreaV2) {
  const cached = strokes.get(profile)
  if (cached) return cached
  const marks: FieldStroke[] = []
  const { seed, mode } = profile.settings
  const rand = randomSequence(seed)
  let lowX = Infinity, lowY = Infinity, highX = -Infinity, highY = -Infinity
  for (const { x, y } of area.polygonMm) {
    lowX = Math.min(lowX, x)
    lowY = Math.min(lowY, y)
    highX = Math.max(highX, x)
    highY = Math.max(highY, y)
  }
  const count = Math.min(900, Math.ceil((highX - lowX) * (highY - lowY) / 510000))
  for (let i = 0; i < count; i++) {
    const origin = { x: lowX + (highX - lowX) * rand(), y: lowY + (highY - lowY) * rand() }
    const sample = profile.sample(origin.x, origin.y)
    if (!sample.visible || !sample.inside || sample.obstacle01 > 0.4 || sample.depth01 < 0.12) continue
    const still = mode === 'still' || !sample.speedMmPerSec
    const direction = still ? { x: 1, y: 0.12 * Math.sin(origin.x / 1020) } : sample.flow
    const length = Math.min(sample.distanceToBankMm * 1.3, (still ? 120 : 260) + rand() * 470)
    marks.push({ origin, direction, length, intensity: 0.24 + 0.76 * rand() })
  }
  strokes.set(profile, marks)
  return marks
}

function drawGlints(ctx: Context, profile: FluidProfile, area: TerrainAreaV2, pixel: number, colour: string, ink: boolean) {
  const { glint, ripple, liquid } = profile.settings
  const lava = liquid === 'lava'
  if (!ripple && !lava) return
  ctx.strokeStyle = colour
  ctx.lineCap = 'round'
  for (const { origin, direction: v, length, intensity } of flowStrokes(profile, area)) {
    if (length < pixel * 3 || (ink && intensity < 0.68)) continue
    ctx.globalAlpha = ink ? 0.48 : Math.min(1, (lava ? 0.93 : ripple * (0.45 + glint)) * intensity)
    ctx.lineWidth = Math.max(pixel * 0.8, (lava ? 34 : 23) * intensity)
    const x = origin.x, y = origin.y, dx = v.x * length, dy = v.y * length
    ctx.beginPath()
    ctx.moveTo(x - dx * 0.5, y - dy * 0.5)
    ctx.lineTo(x - dx * 0.1 - dy * 0.07, y - dy * 0.1 + dx * 0.07)
    ctx.lineTo(x + dx * 0.18 + dy * 0.02, y + dy * 0.18 - dx * 0.02)
    ctx.lineTo(x + dx * 0.5, y + dy * 0.5)
    ctx.stroke()
  }
}

interface BankPoint {
  x: number
  y: number
  dryX: number
  dryY: number
}

interface BankStrip {
  edge: FluidBoundarySegment
  from: BankPoint
  to: BankPoint
}

const strips = new WeakMap<FluidProfile, Map<FluidContactBankV2, BankStrip[]>>()

// Join adjacent cross sections. Painting the dark band separately at every interval produces scalloped caps.
function bankStrips(profile: FluidProfile) {
  const existing = strips.get(profile)
  if (existing) return existing
  const groups = new Map<FluidContactBankV2, BankStrip[]>()
  const edges = profile.boundaries
  function station(p: PointMm, edge: FluidBoundarySegment, other: FluidBoundarySegment): BankPoint {
    const join = other.visible && other.kind === 'shore'
    const n = edge.outward, m = join ? other.outward : n
    const scale = 1 / Math.max(0.85, 1 + n.x * m.x + n.y * m.y)
    const x = (n.x + m.x) * scale, y = (n.y + m.y) * scale
    const width = (s: FluidBoundarySegment) => s.bankWidthMm * (s.hard ? 1 : 0.57)
    const wet = (s: FluidBoundarySegment) => Math.min(width(s) * 0.57, s.wetWidthMm)
    const blend = join ? (edge.bank === other.bank ? 0.5 : 0.44) : 0
    const w = width(edge) + (width(other) - width(edge)) * blend
    const d = w - wet(edge) - (wet(other) - wet(edge)) * blend
    return { x: p.x - x * w, y: p.y - y * w, dryX: p.x - x * d, dryY: p.y - y * d }
  }
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i]
    if (edge.kind !== 'shore' || edge.bank === 'open' || !edge.visible) continue
    const from = station(edge.startMm, edge, edges[(i + edges.length - 1) % edges.length])
    const to = station(edge.endMm, edge, edges[(i + 1) % edges.length])
    const group = groups.get(edge.bank)
    if (group) group.push({ edge, from, to })
    else groups.set(edge.bank, [{ edge, from, to }])
  }
  strips.set(profile, groups)
  return groups
}

// On overview maps a whole wet band is only one or two pixels wide. Keep actual
// contacts, breaks and corners, merging straight runs before rasterising their strokes.
function overviewBanks(ctx: Context, groups: Map<FluidContactBankV2, BankStrip[]>, style: ArtStyle2D,
  shallow: string, pixel: number, lava: boolean, wetness: number) {
  for (const [bank, segments] of groups) {
    const ink = style === 'lineArt'
    const colours = ink ? ['#706d61', '#edeadf'] : (lava ? ['#3c242b', '#73362d'] : banks[bank]).map(c => colourFor(style, c))
    ctx.beginPath()
    let reach = 0, width = 0, length = 0
    for (let i = 0; i < segments.length; i++) {
      const edge = segments[i].edge
      const prev = segments[i - 1]?.edge, next = segments[i + 1]?.edge
      const { startMm: a, endMm: b, outward: n, lengthMm: span } = edge
      if (!prev || prev.endMm.x !== a.x || prev.endMm.y !== a.y) ctx.moveTo(a.x, a.y)
      if (!next || next.startMm.x !== b.x || next.startMm.y !== b.y || n.x !== next.outward.x || n.y !== next.outward.y) ctx.lineTo(b.x, b.y)
      length += span
      reach += span * edge.bedReachMm
      width += span * edge.bankWidthMm * (edge.hard ? 1 : 0.57)
    }
    const shallowWidth = Math.max(pixel, reach / length)
    const border = Math.max(pixel * 0.64, width / length)
    ctx.strokeStyle = shallow
    ctx.globalAlpha = ink ? 0.4 : 0.32
    ctx.lineWidth = shallowWidth * 2
    ctx.stroke()
    ctx.lineWidth = shallowWidth + border
    ctx.stroke()
    ctx.strokeStyle = colours[0]
    ctx.globalAlpha = 0.6 + wetness * 0.34
    ctx.lineWidth = border * 2
    ctx.stroke()
    ctx.strokeStyle = colours[1]
    ctx.lineWidth = border * 1.4
    ctx.stroke()
  }
}

function fillBand(ctx: Context, segments: BankStrip[], tint: string, alpha: number, dry: boolean) {
  ctx.beginPath()
  for (const { edge, from, to } of segments) {
    ctx.moveTo(edge.startMm.x, edge.startMm.y)
    ctx.lineTo(edge.endMm.x, edge.endMm.y)
    ctx.lineTo(dry ? to.dryX : to.x, dry ? to.dryY : to.y)
    ctx.lineTo(dry ? from.dryX : from.x, dry ? from.dryY : from.y)
    ctx.closePath()
  }
  ctx.fillStyle = tint
  ctx.globalAlpha = alpha
  ctx.fill()
}

function edgeDetails(ctx: Context, edge: FluidBoundarySegment, profile: FluidProfile, pixel: number,
  hide: boolean, colours: string[]) {
  const { startMm: a, endMm: b, outward: n, lengthMm: span, bankWidthMm: width, hard, decorationDensity } = edge
  if (width < pixel * 2 || (!hard && pixel > 145)) return
  const rand = randomSequence(profile.settings.seed ^ Math.imul(a.x, 1103515245) ^ a.y)
  const lava = profile.settings.liquid === 'lava'
  const step = hard ? (edge.bank === 'wood' ? 320 : 540) : 96
  const count = Math.min(72, Math.ceil(span / step))
  for (let i = 0; i < count; i++) {
    const t = (i + rand()) / count
    const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t
    if (hard && edge.bank !== 'rock') {
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(x - n.x * width, y - n.y * width)
      ctx.strokeStyle = colours[0]
      ctx.globalAlpha = 0.74
      ctx.lineWidth = Math.max(18, pixel * 0.75)
      ctx.stroke()
      continue
    }
    const inset = (0.035 + rand() * (hard ? 0.89 : 0.65)) * width
    const r = Math.min(125, width * (0.038 + rand() * 0.111))
    const cx = x - n.x * inset, cy = y - n.y * inset, angle = rand() * 3
    const grain = edge.bank === 'sand' || rand() > decorationDensity || lava
    const tint = rand()
    if (r < pixel * 0.82) continue
    if (grain) {
      if (r < pixel * 2) continue
      ctx.globalAlpha = 0.38
      ctx.fillStyle = colours[tint < 0.5 ? 2 : 0]
      ctx.beginPath()
      ctx.ellipse(cx, cy, r * 0.31, r * 0.17, angle, 0, Math.PI * 2)
      ctx.fill()
      continue
    }
    if (hide || !profile.canDecorate(cx, cy, r)) continue
    ctx.fillStyle = colours[0]
    ctx.globalAlpha = 0.9
    ctx.beginPath()
    ctx.ellipse(cx, cy + r * 0.22, r * 1.14, r * 0.83, angle, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = colours[tint > 0.5 ? 2 : 1]
    ctx.beginPath()
    ctx.ellipse(cx, cy, r, r * 0.68, angle, 0, Math.PI * 2)
    ctx.fill()
  }
}

function ripples(ctx: Context, groups: Map<FluidContactBankV2, BankStrip[]>, inward: number, pixel: number) {
  ctx.beginPath()
  for (const segments of groups.values()) {
    for (const { edge: { lengthMm, outward: n, hard }, from, to } of segments) {
      if (lengthMm < Math.max(pixel * 3, 70)) continue
      const d = inward * (hard ? 0.35 : 1)
      const x = from.x - n.x * d, y = from.y - n.y * d
      const dx = to.x - from.x, dy = to.y - from.y
      const wave = Math.sin(from.x / 218 + from.y / 195) * Math.min(55, lengthMm * 0.15) * (hard ? 0.28 : 1)
      ctx.moveTo(x, y)
      ctx.quadraticCurveTo(x + dx / 2 + n.x * wave, y + dy / 2 + n.y * wave, x + dx, y + dy)
    }
  }
  ctx.stroke()
}

function colourFor(style: ArtStyle2D, colour: string) {
  if (style === 'original') return colour
  const shade = Number.parseInt(colour.slice(1), 16)
  const tint = style === 'tea' ? [221, 194, 147] : [233, 222, 192]
  const blend = style === 'tea' ? 0.56 : 0.27
  return 'rgb(' + tint.map((v, i) => Math.round(((shade >> (16 - 8 * i)) & 255) * (1 - blend) + v * blend)).join(',') + ')'
}

/** The caller clips to the authored polygon. Only solid contacts generate shoreline strokes. */
export function paintFluid(ctx: Context, profile: FluidProfile, area: TerrainAreaV2, style: ArtStyle2D, pixel: number, hide: boolean) {
  const { liquid, depthMm, opacity, foam, wetness } = profile.settings
  const ink = style === 'lineArt', lava = liquid === 'lava'
  const [deep, shallows, light] = ink ? ['#e7eceb', '#faf9f2', '#544e43'] : liquids[liquid].map(c => colourFor(style, c))
  const groups = bankStrips(profile)
  ctx.fillStyle = deep
  ctx.globalAlpha = ink ? 0.82 : (lava ? 0.98 : Math.min(0.97, opacity * (0.43 + Math.min(0.75, depthMm / 720))))
  ctx.fill()
  ctx.lineCap = 'round'
  if (pixel >= 150) {
    overviewBanks(ctx, groups, style, shallows, pixel, lava, wetness)
    return
  }

  ctx.strokeStyle = shallows
  // One continuous stroke per pass, including changes in contact material.
  for (const hard of [false, true]) {
    ctx.beginPath()
    let count = 0, reach = 0
    for (const segments of groups.values()) {
      for (const { edge, from, to } of segments) {
        if (edge.hard !== hard) continue
        reach += Math.max(0, edge.bedReachMm - edge.bankWidthMm * 0.57)
        count++
        ctx.moveTo(from.x, from.y)
        ctx.lineTo(to.x, to.y)
      }
    }
    if (!count) continue
    const width = hard ? 235 : Math.min(1460, Math.max(100, reach / count))
    const layers = ink ? 3 : Math.max(2, Math.min(12, Math.round(width / (pixel * 3))))
    for (let layer = 0; layer < layers; layer++) {
      const t = layer / layers
      ctx.globalAlpha = ink ? 0.1 + t * 0.17 : 1 - (0.96 - t * 0.17) ** (12 / layers)
      ctx.lineWidth = width * (2.12 - 2.02 * t)
      ctx.stroke()
    }
  }
  drawGlints(ctx, profile, area, pixel, light, ink)
  for (const [bank, segments] of groups) {
    const base = lava ? ['#301e28', '#49363b', '#ea7736'] : banks[bank]
    const colours = ink ? ['#685e4f', '#e5e0d3', '#9d968b'] : base.map(c => colourFor(style, c))
    fillBand(ctx, segments, colours[0], ink ? 0.62 : 0.58 + 0.36 * wetness, false)
    fillBand(ctx, segments, colours[1], ink ? 0.81 : 0.95, true)
    if (!ink) for (const { edge } of segments) edgeDetails(ctx, edge, profile, pixel, hide, colours)
  }
  if (pixel >= 120) return
  ctx.lineCap = 'round'
  ctx.strokeStyle = light
  ctx.lineWidth = Math.max(12, pixel * 0.95)
  ctx.globalAlpha = ink ? 0.58 : lava ? 0.92 : 0.25 + foam * 0.44
  ripples(ctx, groups, 45, pixel)
  ctx.globalAlpha *= 0.54
  ctx.lineWidth = Math.max(7, pixel * 0.6)
  ripples(ctx, groups, 156, pixel)
}
