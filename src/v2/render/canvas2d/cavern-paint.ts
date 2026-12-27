import {
  cartographyHash,
  isLayerHidden,
  pointInPolygonMm,
  type BoundsMm,
  type CartographyStyleId,
  type OpeningV2,
  type PointMm,
  type RoomV2,
  type WallV2,
  type WorldViewV2,
} from '@sceneweave/core'
import { boundsOfPlanPoints, overlapBounds } from './spatial-index2d.js'
import type { Viewport2D } from './renderer2d.js'

type Context = CanvasRenderingContext2D

const TAU = Math.PI * 2

interface CavernPalette {
  readonly bedrockBase: string
  readonly bedrockDark: string
  readonly bedrockLight: string
  readonly bedrockLine: string
  readonly rimFill: string
  readonly rimShade: string
  readonly rimHighlight: string
  readonly rimFade: string
  readonly rimInk: string
  readonly rimInkSoft: string
  readonly pebbleFill: string
  readonly mossAccent: string
  readonly castShadow: string
  readonly wallRockFill: string
  readonly wallRockDark: string
  readonly wallRockHighlight: string
  readonly ashlarBase: string
  readonly ashlarAlt: string
  readonly ashlarMortar: string
  readonly ashlarHighlight: string
  readonly mouthShadow: string
  readonly mouthWarm: string
  readonly vignetteColor: string
}

const CAVERN_PALETTES: Readonly<Record<CartographyStyleId, CavernPalette>> = {
  'pen-parchment': {
    bedrockBase: '#d4c8ab',
    bedrockDark: '#bfb08e',
    bedrockLight: '#e3d9be',
    bedrockLine: '#4a3d30',
    rimFill: '#c7b897',
    rimShade: '#a69676',
    rimHighlight: '#e8dfc6',
    rimFade: 'rgba(130, 112, 84, 0.24)',
    rimInk: '#2c241d',
    rimInkSoft: '#594a39',
    pebbleFill: '#b0a080',
    mossAccent: '#9da17d',
    castShadow: 'rgba(42, 62, 88, 0.22)',
    wallRockFill: '#6d5e4b',
    wallRockDark: '#473b2e',
    wallRockHighlight: '#a8977c',
    ashlarBase: '#b8aa8f',
    ashlarAlt: '#a7987d',
    ashlarMortar: '#2c241d',
    ashlarHighlight: '#e8dfc7',
    mouthShadow: 'rgba(54, 42, 30, 0.34)',
    mouthWarm: 'rgba(229, 219, 192, 0.25)',
    vignetteColor: 'rgba(66, 48, 28, 0.28)',
  },
  'medieval-illustrated': {
    bedrockBase: '#32302d',
    bedrockDark: '#262421',
    bedrockLight: '#413d38',
    bedrockLine: '#1d1b18',
    rimFill: '#45413a',
    rimShade: '#2c2925',
    rimHighlight: '#6b655a',
    rimFade: 'rgba(26, 24, 21, 0.38)',
    rimInk: '#211d18',
    rimInkSoft: '#544e44',
    pebbleFill: '#5d584e',
    mossAccent: '#5d7341',
    castShadow: 'rgba(18, 30, 48, 0.38)',
    wallRockFill: '#3b3731',
    wallRockDark: '#25221e',
    wallRockHighlight: '#756f64',
    ashlarBase: '#6f695e',
    ashlarAlt: '#5c564d',
    ashlarMortar: '#23201b',
    ashlarHighlight: '#a69e8d',
    mouthShadow: 'rgba(20, 22, 26, 0.48)',
    mouthWarm: 'rgba(148, 134, 108, 0.20)',
    vignetteColor: 'rgba(16, 15, 13, 0.42)',
  },
  'cartoon-storybook': {
    bedrockBase: '#3d4454',
    bedrockDark: '#303644',
    bedrockLight: '#4f576b',
    bedrockLine: '#272b38',
    rimFill: '#5a5f72',
    rimShade: '#414556',
    rimHighlight: '#858aa1',
    rimFade: 'rgba(46, 51, 70, 0.32)',
    rimInk: '#2f2533',
    rimInkSoft: '#595066',
    pebbleFill: '#6f758a',
    mossAccent: '#6ea85e',
    castShadow: 'rgba(34, 46, 78, 0.30)',
    wallRockFill: '#504e62',
    wallRockDark: '#363344',
    wallRockHighlight: '#8a86a1',
    ashlarBase: '#877f96',
    ashlarAlt: '#736b82',
    ashlarMortar: '#352734',
    ashlarHighlight: '#cac2d9',
    mouthShadow: 'rgba(36, 38, 56, 0.42)',
    mouthWarm: 'rgba(218, 198, 166, 0.24)',
    vignetteColor: 'rgba(24, 28, 42, 0.38)',
  },
  'line-art': {
    bedrockBase: '#ece9e1',
    bedrockDark: '#dcd8ce',
    bedrockLight: '#f6f4ee',
    bedrockLine: '#4a4640',
    rimFill: '#f4f1ea',
    rimShade: '#dedad0',
    rimHighlight: '#ffffff',
    rimFade: 'rgba(70, 66, 60, 0.12)',
    rimInk: '#262421',
    rimInkSoft: '#6a645a',
    pebbleFill: '#e2dfd7',
    mossAccent: '#d6d4cc',
    castShadow: 'rgba(38, 36, 33, 0.10)',
    wallRockFill: '#4d4a44',
    wallRockDark: '#2f2d29',
    wallRockHighlight: '#8d887e',
    ashlarBase: '#dcd8cf',
    ashlarAlt: '#ccc8be',
    ashlarMortar: '#262421',
    ashlarHighlight: '#faf8f2',
    mouthShadow: 'rgba(42, 39, 34, 0.22)',
    mouthWarm: 'rgba(255, 255, 255, 0.20)',
    vignetteColor: 'rgba(38, 36, 33, 0.10)',
  },
}

interface CavernMouthBox {
  readonly cx: number
  readonly cy: number
  readonly tx: number
  readonly ty: number
  readonly nx: number
  readonly ny: number
  readonly halfWidth: number
  readonly halfDepth: number
  readonly corners: readonly PointMm[]
}

function seededRng(seed: number | string): () => number {
  const base = cartographyHash(seed)
  let step = 0
  return () => {
    step = (step + 1) | 0
    return cartographyHash((base + Math.imul(step, 0x9e3779b9)) | 0) / 4294967296
  }
}

function safePixelMm(viewport: Viewport2D): number {
  const zoom = viewport.zoomPxPerM
  return Number.isFinite(zoom) && zoom > 0 ? 1000 / zoom : 20
}

function visibleRectMm(viewport: Viewport2D, padMm = 0): BoundsMm {
  const pxPerMm = Number.isFinite(viewport.zoomPxPerM) && viewport.zoomPxPerM > 0 ? viewport.zoomPxPerM / 1000 : 0.05
  const halfW = (viewport.widthPx / 2) / pxPerMm + padMm
  const halfH = (viewport.heightPx / 2) / pxPerMm + padMm
  return {
    x: viewport.centerMm.x - halfW,
    y: viewport.centerMm.y - halfH,
    width: halfW * 2,
    height: halfH * 2,
  }
}

function traceRing(ctx: Context, points: readonly PointMm[], closed = true): void {
  if (!points.length) return
  ctx.moveTo(points[0].x, points[0].y)
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y)
  if (closed) ctx.closePath()
}

function signedArea(ring: readonly PointMm[]): number {
  let area = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += ring[j].x * ring[i].y - ring[i].x * ring[j].y
  }
  return area * 0.5
}

function intersectBounds(a: BoundsMm, b: BoundsMm): BoundsMm | null {
  const x0 = Math.max(a.x, b.x)
  const y0 = Math.max(a.y, b.y)
  const x1 = Math.min(a.x + a.width, b.x + b.width)
  const y1 = Math.min(a.y + a.height, b.y + b.height)
  if (x1 <= x0 || y1 <= y0) return null
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

function collectVisibleRooms(view: WorldViewV2): RoomV2[] {
  return view.rooms.filter(room => room.polygonMm.length >= 3 && !isLayerHidden(view.layers, room.layerId))
}

function collectCavernMouthBoxes(view: WorldViewV2, rimDepthMm: number): CavernMouthBox[] {
  const boxes: CavernMouthBox[] = []
  for (const wall of view.walls) {
    if (isLayerHidden(view.layers, wall.layerId)) continue
    const dx = wall.endMm.x - wall.startMm.x
    const dy = wall.endMm.y - wall.startMm.y
    const len = Math.hypot(dx, dy)
    if (len < 1) continue
    const tx = dx / len
    const ty = dy / len
    const nx = -ty
    const ny = tx
    for (const opening of wall.openings) {
      if (opening.style !== 'cavern-mouth') continue
      const cx = wall.startMm.x + tx * opening.centerOffsetMm
      const cy = wall.startMm.y + ty * opening.centerOffsetMm
      const halfWidth = Math.max(350, opening.widthMm * 0.58)
      const halfDepth = Math.max(wall.thicknessMm * 0.9, rimDepthMm * 1.45)
      const corners: PointMm[] = [
        { x: cx - tx * halfWidth - nx * halfDepth, y: cy - ty * halfWidth - ny * halfDepth },
        { x: cx + tx * halfWidth - nx * halfDepth, y: cy + ty * halfWidth - ny * halfDepth },
        { x: cx + tx * halfWidth + nx * halfDepth, y: cy + ty * halfWidth + ny * halfDepth },
        { x: cx - tx * halfWidth + nx * halfDepth, y: cy - ty * halfWidth + ny * halfDepth },
      ]
      boxes.push({ cx, cy, tx, ty, nx, ny, halfWidth, halfDepth, corners })
    }
  }
  return boxes
}

function isInsideCavernMouth(pt: PointMm, mouths: readonly CavernMouthBox[], padMm = 0): boolean {
  for (const m of mouths) {
    const vx = pt.x - m.cx
    const vy = pt.y - m.cy
    const along = Math.abs(vx * m.tx + vy * m.ty)
    const across = Math.abs(vx * m.nx + vy * m.ny)
    if (along <= m.halfWidth + padMm && across <= m.halfDepth + padMm) return true
  }
  return false
}

function buildOrganicRing(points: readonly PointMm[], seed: string, ampMm: number, segLenMm: number): PointMm[] {
  const n = points.length
  if (n < 3) return [...points]
  const rng = seededRng(seed)
  const out: PointMm[] = []
  for (let i = 0; i < n; i++) {
    const a = points[i]
    const b = points[(i + 1) % n]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy)
    out.push({ x: a.x, y: a.y })
    if (len < segLenMm * 1.2) continue
    const steps = Math.min(12, Math.max(2, Math.floor(len / segLenMm)))
    const nx = -dy / len
    const ny = dx / len
    for (let s = 1; s < steps; s++) {
      const t = s / steps
      const wobble = (rng() - 0.5) * 2 * ampMm
      out.push({ x: a.x + dx * t + nx * wobble, y: a.y + dy * t + ny * wobble })
    }
  }
  return out
}

function traceOutsideRoomsClip(
  ctx: Context,
  outerBounds: BoundsMm,
  rooms: readonly RoomV2[],
  mouths: readonly CavernMouthBox[] = [],
): void {
  ctx.beginPath()
  ctx.rect(outerBounds.x, outerBounds.y, outerBounds.width, outerBounds.height)
  for (const room of rooms) {
    traceRing(ctx, room.polygonMm, true)
    if (room.holesMm?.length) {
      for (const hole of room.holesMm) {
        if (hole.length >= 3) traceRing(ctx, hole, true)
      }
    }
  }
  ctx.clip('evenodd')
  if (mouths.length) {
    ctx.beginPath()
    ctx.rect(outerBounds.x, outerBounds.y, outerBounds.width, outerBounds.height)
    for (const mouth of mouths) {
      traceRing(ctx, mouth.corners, true)
    }
    ctx.clip('evenodd')
  }
}

function drawDysonHatchCluster(
  ctx: Context,
  cx: number,
  cy: number,
  angle: number,
  span: number,
  lineGap: number,
  jitterAmp: number,
  rng: () => number,
): void {
  const tx = Math.cos(angle)
  const ty = Math.sin(angle)
  const nx = -ty
  const ny = tx
  for (const offset of [-lineGap, 0, lineGap]) {
    const len = span * (0.78 + rng() * 0.28)
    const half = len * 0.5
    const shift = (rng() - 0.5) * span * 0.14
    const mx = cx + nx * offset + tx * shift
    const my = cy + ny * offset + ty * shift
    const bend = (rng() - 0.5) * jitterAmp
    ctx.moveTo(mx - tx * half, my - ty * half)
    ctx.quadraticCurveTo(mx + nx * bend, my + ny * bend, mx + tx * half, my + ty * half)
  }
}

/**
 * Draw subterranean bedrock strata OUTSIDE carved room interiors when
 * `view.floor.subterraneanBackdrop` is true.
 */
export function drawSubterraneanBackdrop2D(
  ctx: Context,
  view: WorldViewV2,
  styleId: CartographyStyleId,
  viewport: Viewport2D,
): void {
  if (!view.floor.subterraneanBackdrop) return
  const floorBounds = view.floor.boundsMm
  if (!(floorBounds.width > 0 && floorBounds.height > 0)) return

  const pixel = safePixelMm(viewport)
  const palette = CAVERN_PALETTES[styleId]
  const visible = intersectBounds(floorBounds, visibleRectMm(viewport, 600)) ?? floorBounds
  const rooms = collectVisibleRooms(view)

  ctx.save()
  traceOutsideRoomsClip(ctx, floorBounds, rooms)

  // 1. Base subterranean bedrock fill across floor bounds outside rooms
  ctx.fillStyle = palette.bedrockBase
  ctx.fillRect(visible.x, visible.y, visible.width, visible.height)

  // 2. Style-specific handcrafted rock strata & texture
  if (styleId === 'pen-parchment' || styleId === 'line-art') {
    const baseCell = 920
    const maxCellsAxis = 34
    const maxSpan = Math.max(visible.width, visible.height)
    const cellMm = Math.max(baseCell, Math.ceil(maxSpan / maxCellsAxis))
    const colStart = Math.floor(visible.x / cellMm)
    const colEnd = Math.ceil((visible.x + visible.width) / cellMm)
    const rowStart = Math.floor(visible.y / cellMm)
    const rowEnd = Math.ceil((visible.y + visible.height) / cellMm)

    if (styleId === 'pen-parchment') {
      // Soft aged parchment rock tonal variation per cluster
      ctx.fillStyle = palette.bedrockDark
      for (let r = rowStart; r <= rowEnd; r++) {
        for (let c = colStart; c <= colEnd; c++) {
          const h = cartographyHash(`sub-tone:${c}:${r}`)
          if ((h & 3) !== 0) continue
          const cx = (c + 0.5) * cellMm
          const cy = (r + 0.5) * cellMm
          const rx = cellMm * (0.48 + ((h >>> 4) & 7) * 0.04)
          const ry = cellMm * (0.40 + ((h >>> 8) & 7) * 0.04)
          ctx.globalAlpha = 0.22
          ctx.beginPath()
          ctx.ellipse(cx, cy, rx, ry, ((h >>> 12) & 15) * 0.2, 0, TAU)
          ctx.fill()
        }
      }
    }

    // Classic Dyson-style alternating 3-line cross-hatch clusters
    ctx.strokeStyle = palette.bedrockLine
    ctx.lineCap = 'round'
    ctx.lineWidth = Math.max(12, pixel * 0.92)
    ctx.globalAlpha = styleId === 'line-art' ? 0.42 : 0.48
    ctx.beginPath()
    for (let r = rowStart; r <= rowEnd; r++) {
      for (let c = colStart; c <= colEnd; c++) {
        const h = cartographyHash(`sub-hatch:${c}:${r}`)
        // Leave occasional breathing pockets so hatching feels hand-drawn rather than mechanical
        if ((h % 11) === 0) continue
        const rng = seededRng(`sub-cell:${c}:${r}`)
        const cx = (c + 0.5 + (rng() - 0.5) * 0.16) * cellMm
        const cy = (r + 0.5 + (rng() - 0.5) * 0.16) * cellMm
        const alt = ((c + r) & 1) === 0
        const angle = (alt ? 0.14 : Math.PI * 0.5 - 0.14) + (rng() - 0.5) * 0.24
        drawDysonHatchCluster(ctx, cx, cy, angle, cellMm * 0.74, cellMm * 0.19, cellMm * 0.04, rng)
      }
    }
    ctx.stroke()

    // Occasional branching rock cracks & stipple pebbles
    ctx.lineWidth = Math.max(10, pixel * 0.78)
    ctx.globalAlpha = styleId === 'line-art' ? 0.36 : 0.42
    ctx.beginPath()
    for (let r = rowStart; r <= rowEnd; r++) {
      for (let c = colStart; c <= colEnd; c++) {
        const h = cartographyHash(`sub-crack:${c}:${r}`)
        if ((h % 5) !== 0) continue
        const rng = seededRng(`sub-crk:${c}:${r}`)
        const sx = (c + 0.2 + rng() * 0.6) * cellMm
        const sy = (r + 0.2 + rng() * 0.6) * cellMm
        const a1 = rng() * TAU
        const l1 = cellMm * (0.20 + rng() * 0.22)
        const mx = sx + Math.cos(a1) * l1
        const my = sy + Math.sin(a1) * l1
        const a2 = a1 + (rng() - 0.5) * 0.9
        const l2 = cellMm * (0.14 + rng() * 0.18)
        ctx.moveTo(sx, sy)
        ctx.lineTo(mx, my)
        ctx.lineTo(mx + Math.cos(a2) * l2, my + Math.sin(a2) * l2)
      }
    }
    ctx.stroke()

    // Stipple pebbles
    ctx.fillStyle = palette.pebbleFill
    ctx.strokeStyle = palette.rimInkSoft
    ctx.lineWidth = Math.max(8, pixel * 0.65)
    for (let r = rowStart; r <= rowEnd; r++) {
      for (let c = colStart; c <= colEnd; c++) {
        const h = cartographyHash(`sub-peb:${c}:${r}`)
        if ((h % 4) !== 0) continue
        const rng = seededRng(`sub-pb:${c}:${r}`)
        const count = 1 + (h & 1)
        for (let i = 0; i < count; i++) {
          const px = (c + 0.15 + rng() * 0.7) * cellMm
          const py = (r + 0.15 + rng() * 0.7) * cellMm
          const rx = 28 + rng() * Math.min(72, cellMm * 0.08)
          const ry = rx * (0.62 + rng() * 0.28)
          ctx.globalAlpha = 0.55
          ctx.beginPath()
          ctx.ellipse(px, py, rx, ry, rng() * Math.PI, 0, TAU)
          ctx.fill()
          ctx.globalAlpha = 0.38
          ctx.stroke()
        }
      }
    }
  } else if (styleId === 'medieval-illustrated') {
    const cellMm = Math.max(1200, Math.ceil(Math.max(visible.width, visible.height) / 26))
    const colStart = Math.floor(visible.x / cellMm)
    const colEnd = Math.ceil((visible.x + visible.width) / cellMm)
    const rowStart = Math.floor(visible.y / cellMm)
    const rowEnd = Math.ceil((visible.y + visible.height) / cellMm)

    // Layered stone grain facets and dark sedimentary bands
    for (let r = rowStart; r <= rowEnd; r++) {
      for (let c = colStart; c <= colEnd; c++) {
        const rng = seededRng(`med-bed:${c}:${r}`)
        const x = (c + rng() * 0.25) * cellMm
        const y = (r + rng() * 0.25) * cellMm
        const w = cellMm * (0.55 + rng() * 0.45)
        const h = cellMm * (0.35 + rng() * 0.38)
        ctx.fillStyle = rng() < 0.52 ? palette.bedrockDark : palette.bedrockLight
        ctx.globalAlpha = 0.26 + rng() * 0.16
        ctx.beginPath()
        ctx.moveTo(x, y + h * 0.25)
        ctx.lineTo(x + w * 0.28, y)
        ctx.lineTo(x + w, y + h * 0.16)
        ctx.lineTo(x + w * 0.86, y + h)
        ctx.lineTo(x + w * 0.18, y + h * 0.88)
        ctx.closePath()
        ctx.fill()
      }
    }

    // Subtle sedimentary strata veins
    ctx.strokeStyle = palette.bedrockLine
    ctx.lineCap = 'round'
    ctx.lineWidth = Math.max(16, pixel * 1.15)
    ctx.globalAlpha = 0.34
    ctx.beginPath()
    for (let r = rowStart; r <= rowEnd; r++) {
      const y = (r + 0.45) * cellMm
      ctx.moveTo(visible.x, y)
      const segs = 10
      for (let s = 1; s <= segs; s++) {
        const sx = visible.x + (visible.width * s) / segs
        const wave = Math.sin(sx * 0.0014 + r * 1.7) * 95 + Math.cos(sx * 0.0031 - r) * 42
        ctx.lineTo(sx, y + wave)
      }
    }
    ctx.stroke()

    // Fine mineral dust specks
    ctx.fillStyle = palette.rimHighlight
    for (let r = rowStart; r <= rowEnd; r++) {
      for (let c = colStart; c <= colEnd; c++) {
        const rng = seededRng(`med-speck:${c}:${r}`)
        for (let i = 0; i < 3; i++) {
          ctx.globalAlpha = 0.12 + rng() * 0.10
          ctx.beginPath()
          ctx.arc((c + rng()) * cellMm, (r + rng()) * cellMm, 16 + rng() * 32, 0, TAU)
          ctx.fill()
        }
      }
    }
  } else {
    // 'cartoon-storybook': cozy twilight indigo-slate bedrock with soft rounded pebble mottling
    const cellMm = Math.max(1050, Math.ceil(Math.max(visible.width, visible.height) / 28))
    const colStart = Math.floor(visible.x / cellMm)
    const colEnd = Math.ceil((visible.x + visible.width) / cellMm)
    const rowStart = Math.floor(visible.y / cellMm)
    const rowEnd = Math.ceil((visible.y + visible.height) / cellMm)

    for (let r = rowStart; r <= rowEnd; r++) {
      for (let c = colStart; c <= colEnd; c++) {
        const rng = seededRng(`ct-bed:${c}:${r}`)
        const count = 2 + Math.floor(rng() * 2)
        for (let i = 0; i < count; i++) {
          const px = (c + 0.12 + rng() * 0.76) * cellMm
          const py = (r + 0.12 + rng() * 0.76) * cellMm
          const rx = cellMm * (0.14 + rng() * 0.22)
          const ry = rx * (0.68 + rng() * 0.28)
          const rot = rng() * Math.PI
          ctx.fillStyle = rng() < 0.48 ? palette.bedrockDark : palette.bedrockLight
          ctx.globalAlpha = 0.28 + rng() * 0.16
          ctx.beginPath()
          ctx.ellipse(px, py, rx, ry, rot, 0, TAU)
          ctx.fill()
          if (i === 0 && rng() < 0.5) {
            ctx.fillStyle = palette.rimHighlight
            ctx.globalAlpha = 0.10
            ctx.beginPath()
            ctx.ellipse(px - rx * 0.22, py - ry * 0.20, rx * 0.40, ry * 0.30, rot, 0, TAU)
            ctx.fill()
          }
        }
      }
    }
  }

  // 3. Soft dark vignette framing the subterranean floor sheet
  ctx.globalAlpha = 1
  const cx = floorBounds.x + floorBounds.width * 0.5
  const cy = floorBounds.y + floorBounds.height * 0.5
  ctx.save()
  ctx.translate(cx, cy)
  ctx.scale(floorBounds.width * 0.5, floorBounds.height * 0.5)
  const grad = ctx.createRadialGradient(0, 0, 0.42, 0, 0, 1.38)
  grad.addColorStop(0, 'rgba(0, 0, 0, 0)')
  grad.addColorStop(1, palette.vignetteColor)
  ctx.fillStyle = grad
  ctx.fillRect(-1, -1, 2, 2)
  ctx.restore()

  ctx.restore()
}

function edgeOutwardNormal(a: PointMm, b: PointMm, ring: PointMm[], windingSign: number): PointMm {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy)
  if (len < 1e-3) return { x: 0, y: 1 }
  let nx = (windingSign * dy) / len
  let ny = (-windingSign * dx) / len
  const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 }
  if (pointInPolygonMm({ x: mid.x + nx * 24, y: mid.y + ny * 24 }, ring)) {
    nx = -nx
    ny = -ny
  }
  return { x: nx, y: ny }
}

function drawRockMassInsidePolygon(
  ctx: Context,
  ring: readonly PointMm[],
  styleId: CartographyStyleId,
  palette: CavernPalette,
  pixel: number,
  seed: string,
): void {
  const bounds = boundsOfPlanPoints(ring)
  if (!bounds || bounds.width < 10 || bounds.height < 10) return
  const rng = seededRng(seed)
  const organic = buildOrganicRing(ring, `${seed}:org`, Math.min(85, Math.min(bounds.width, bounds.height) * 0.08), 520)

  ctx.save()
  ctx.beginPath()
  traceRing(ctx, organic, true)
  ctx.fillStyle = styleId === 'pen-parchment' ? palette.rimFill : styleId === 'medieval-illustrated' ? palette.rimShade : palette.rimFill
  ctx.fill()

  ctx.save()
  ctx.clip()

  if (styleId === 'pen-parchment' || styleId === 'line-art') {
    const step = Math.max(380, Math.min(680, Math.min(bounds.width, bounds.height) * 0.42))
    ctx.strokeStyle = palette.rimInk
    ctx.lineCap = 'round'
    ctx.lineWidth = Math.max(10, pixel * 0.85)
    ctx.globalAlpha = styleId === 'line-art' ? 0.55 : 0.62
    ctx.beginPath()
    let rowIdx = 0
    for (let y = bounds.y; y <= bounds.y + bounds.height + step; y += step) {
      let colIdx = 0
      for (let x = bounds.x; x <= bounds.x + bounds.width + step; x += step) {
        const alt = ((rowIdx + colIdx) & 1) === 0
        const angle = (alt ? 0.62 : -0.92) + (rng() - 0.5) * 0.25
        drawDysonHatchCluster(ctx, x, y, angle, step * 0.86, step * 0.22, step * 0.04, rng)
        colIdx++
      }
      rowIdx++
    }
    ctx.stroke()
  } else if (styleId === 'medieval-illustrated') {
    // Layered dark jagged stone facets with mossy crown fleck
    const facetCount = Math.min(18, Math.max(4, Math.floor((bounds.width * bounds.height) / 380_000)))
    for (let i = 0; i < facetCount; i++) {
      const fx = bounds.x + rng() * bounds.width
      const fy = bounds.y + rng() * bounds.height
      const r = 120 + rng() * Math.min(480, Math.min(bounds.width, bounds.height) * 0.45)
      const sides = 5 + Math.floor(rng() * 2)
      ctx.fillStyle = i % 3 === 0 ? palette.rimHighlight : i % 2 === 0 ? palette.rimFill : palette.rimShade
      ctx.globalAlpha = i % 3 === 0 ? 0.34 : 0.72
      ctx.beginPath()
      for (let s = 0; s < sides; s++) {
        const a = (s / sides) * TAU + rng() * 0.5
        const rr = r * (0.65 + rng() * 0.45)
        const px = fx + Math.cos(a) * rr
        const py = fy + Math.sin(a) * rr
        if (s === 0) ctx.moveTo(px, py)
        else ctx.lineTo(px, py)
      }
      ctx.closePath()
      ctx.fill()
      ctx.strokeStyle = palette.rimInk
      ctx.globalAlpha = 0.55
      ctx.lineWidth = Math.max(10, pixel * 0.8)
      ctx.stroke()
    }
    if (rng() < 0.75) {
      ctx.fillStyle = palette.mossAccent
      ctx.globalAlpha = 0.48
      ctx.beginPath()
      ctx.ellipse(bounds.x + bounds.width * (0.3 + rng() * 0.4), bounds.y + bounds.height * (0.3 + rng() * 0.4),
        Math.min(260, bounds.width * 0.25), Math.min(180, bounds.height * 0.22), rng() * Math.PI, 0, TAU)
      ctx.fill()
    }
  } else {
    // 'cartoon-storybook': cozy rounded rock boulder dome + specular highlight
    const cx = bounds.x + bounds.width * 0.5
    const cy = bounds.y + bounds.height * 0.5
    const rx = bounds.width * 0.44
    const ry = bounds.height * 0.44
    ctx.fillStyle = palette.rimShade
    ctx.globalAlpha = 0.55
    ctx.beginPath()
    ctx.ellipse(cx + rx * 0.14, cy + ry * 0.18, rx * 0.95, ry * 0.95, 0, 0, TAU)
    ctx.fill()

    ctx.fillStyle = palette.rimHighlight
    ctx.globalAlpha = 0.34
    ctx.beginPath()
    ctx.ellipse(cx - rx * 0.24, cy - ry * 0.24, rx * 0.42, ry * 0.32, -0.35, 0, TAU)
    ctx.fill()
  }
  ctx.restore()

  // Crisp double-inked rock pillar outline
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.strokeStyle = palette.rimInk
  ctx.globalAlpha = 0.92
  ctx.lineWidth = Math.max(24, pixel * 1.9)
  ctx.beginPath()
  traceRing(ctx, organic, true)
  ctx.stroke()

  if (styleId === 'pen-parchment' || styleId === 'line-art') {
    ctx.strokeStyle = palette.rimInkSoft
    ctx.globalAlpha = 0.58
    ctx.lineWidth = Math.max(11, pixel * 0.9)
    ctx.beginPath()
    traceRing(ctx, buildOrganicRing(ring, `${seed}:org2`, 55, 620), true)
    ctx.stroke()
  }
  ctx.restore()
}

/**
 * Draw organic exterior rock rims (Dyson cross-hatching / layered slate facets / rounded boulders)
 * outside visible `cavern` & `dungeon` rooms (skipping `cavern-mouth` openings), plus solid rock
 * fills for every visible room's `holesMm` pillars.
 */
export function drawCavernExteriorRim2D(
  ctx: Context,
  view: WorldViewV2,
  styleId: CartographyStyleId,
  viewport: Viewport2D,
): void {
  const rooms = collectVisibleRooms(view)
  if (!rooms.length) return
  const rimRooms = rooms.filter(room => room.carveKind === 'cavern' || room.carveKind === 'dungeon')
  const holeRooms = rooms.filter(room => room.holesMm && room.holesMm.length > 0)
  if (!rimRooms.length && !holeRooms.length) return

  const pixel = safePixelMm(viewport)
  const palette = CAVERN_PALETTES[styleId]
  const rimDepthMm = styleId === 'pen-parchment' ? 1550 : styleId === 'medieval-illustrated' ? 1650 : styleId === 'cartoon-storybook' ? 1480 : 1280
  const visible = visibleRectMm(viewport, rimDepthMm + 1200)
  const mouths = collectCavernMouthBoxes(view, rimDepthMm)

  // Compute outer clipping bounds covering all relevant visible rooms + rim padding
  const clipBounds = visible

  if (rimRooms.length) {
    ctx.save()
    traceOutsideRoomsClip(ctx, clipBounds, rooms, mouths)

    for (const room of rimRooms) {
      const rb = boundsOfPlanPoints(room.polygonMm)
      if (!rb || !overlapBounds(rb, visible, rimDepthMm)) continue

      const ring = room.polygonMm
      const windingSign = signedArea(ring) >= 0 ? 1 : -1
      const isCavern = room.carveKind === 'cavern'
      const rng = seededRng(`cav-rim:${room.id}:${styleId}`)
      const organicRing = isCavern
        ? buildOrganicRing(ring, `cav-edge:${room.id}`, 95, 760)
        : ring

      // 1. Soft outer fade / cast shadow halo
      ctx.save()
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      if (styleId === 'medieval-illustrated') {
        ctx.save()
        ctx.translate(180, 220)
        ctx.beginPath()
        traceRing(ctx, organicRing, true)
        ctx.strokeStyle = palette.castShadow
        ctx.lineWidth = rimDepthMm * 1.45
        ctx.globalAlpha = 0.72
        ctx.stroke()
        ctx.restore()
      } else {
        ctx.beginPath()
        traceRing(ctx, organicRing, true)
        ctx.strokeStyle = palette.rimFade
        ctx.lineWidth = rimDepthMm * (styleId === 'cartoon-storybook' ? 1.8 : 1.55)
        ctx.globalAlpha = styleId === 'pen-parchment' ? 0.55 : 0.75
        ctx.stroke()
      }

      // Base rim mass band right outside exterior wall
      ctx.beginPath()
      traceRing(ctx, organicRing, true)
      ctx.strokeStyle = palette.rimFill
      ctx.lineWidth = rimDepthMm * (styleId === 'line-art' ? 0.92 : 1.18)
      ctx.globalAlpha = styleId === 'pen-parchment' ? 0.62 : 0.90
      ctx.stroke()
      ctx.restore()

      // 2. Per-edge handcrafted exterior detail (skipped inside cavern-mouth openings & shared interior walls)
      const n = ring.length
      for (let i = 0; i < n; i++) {
        const a = ring[i]
        const b = ring[(i + 1) % n]
        const segLen = Math.hypot(b.x - a.x, b.y - a.y)
        if (segLen < 80) continue
        const tx = (b.x - a.x) / segLen
        const ty = (b.y - a.y) / segLen
        const normal = edgeOutwardNormal(a, b, ring, windingSign)
        const mid = { x: (a.x + b.x) * 0.5 + normal.x * 60, y: (a.y + b.y) * 0.5 + normal.y * 60 }

        // Skip shared interior edges sitting inside another visible room
        if (rooms.some(other => other !== room && pointInPolygonMm(mid, other.polygonMm))) continue

        const edgeAngle = Math.atan2(ty, tx)
        const edgeRng = seededRng(`cav-seg:${room.id}:${i}:${styleId}`)

        if (styleId === 'pen-parchment' || styleId === 'line-art') {
          // Hand-inked Dyson cross-hatching radiating 1.0–1.8m outward
          const clusterStep = isCavern ? 680 : 760
          const count = Math.max(1, Math.floor(segLen / clusterStep))
          ctx.strokeStyle = palette.rimInk
          ctx.lineCap = 'round'
          ctx.lineWidth = Math.max(12, pixel * 0.96)
          ctx.globalAlpha = styleId === 'line-art' ? 0.64 : 0.72
          ctx.beginPath()
          for (let k = 0; k < count; k++) {
            const s = ((k + 0.5) / count) * segLen
            const bx = a.x + tx * s
            const by = a.y + ty * s
            if (isInsideCavernMouth({ x: bx, y: by }, mouths, 120)) continue
            const reach = 980 + edgeRng() * 760
            const rows = reach > 1350 ? 2 : 1
            for (let row = 0; row < rows; row++) {
              const dist = row === 0 ? 440 + edgeRng() * 240 : 1080 + edgeRng() * 340
              const cx = bx + normal.x * dist
              const cy = by + normal.y * dist
              const alt = ((k + row) & 1) === 0
              const angle = edgeAngle + (alt ? Math.PI * 0.5 : 0) + (edgeRng() - 0.5) * 0.28
              drawDysonHatchCluster(ctx, cx, cy, angle, 440 + edgeRng() * 140, 125, 22, edgeRng)
            }
          }
          ctx.stroke()

          // Scattered hand-inked pebbles & dots along rim
          const pebCount = Math.max(1, Math.floor(segLen / 950))
          ctx.fillStyle = palette.pebbleFill
          ctx.strokeStyle = palette.rimInkSoft
          ctx.lineWidth = Math.max(9, pixel * 0.72)
          for (let p = 0; p < pebCount; p++) {
            const s = (p + 0.2 + edgeRng() * 0.6) * (segLen / pebCount)
            const dist = 260 + edgeRng() * 1150
            const px = a.x + tx * s + normal.x * dist
            const py = a.y + ty * s + normal.y * dist
            if (isInsideCavernMouth({ x: px, y: py }, mouths, 80)) continue
            const rx = 38 + edgeRng() * 68
            const ry = rx * (0.62 + edgeRng() * 0.28)
            ctx.globalAlpha = 0.76
            ctx.beginPath()
            ctx.ellipse(px, py, rx, ry, edgeRng() * Math.PI, 0, TAU)
            ctx.fill()
            ctx.globalAlpha = 0.65
            ctx.stroke()
          }
        } else if (styleId === 'medieval-illustrated') {
          // Layered jagged slate rock facets + mossy accents + damp pebbles
          const facetStep = isCavern ? 640 : 720
          const count = Math.max(1, Math.ceil(segLen / facetStep))
          for (let k = 0; k < count; k++) {
            const s = ((k + 0.5) / count) * segLen + (edgeRng() - 0.5) * 160
            const bx = a.x + tx * s
            const by = a.y + ty * s
            if (isInsideCavernMouth({ x: bx, y: by }, mouths, 140)) continue
            const depth = 620 + edgeRng() * 1020
            const halfW = (facetStep * 0.56) * (0.82 + edgeRng() * 0.36)
            const peakOff = (edgeRng() - 0.5) * halfW * 0.6
            const pts: PointMm[] = [
              { x: bx - tx * halfW - normal.x * 40, y: by - ty * halfW - normal.y * 40 },
              { x: bx + tx * halfW - normal.x * 40, y: by + ty * halfW - normal.y * 40 },
              { x: bx + tx * (halfW * 0.55 + peakOff) + normal.x * depth, y: by + ty * (halfW * 0.55 + peakOff) + normal.y * depth },
              { x: bx - tx * (halfW * 0.65 - peakOff) + normal.x * (depth * (0.76 + edgeRng() * 0.24)), y: by - ty * (halfW * 0.65 - peakOff) + normal.y * (depth * (0.76 + edgeRng() * 0.24)) },
            ]
            ctx.fillStyle = (k & 1) === 0 ? palette.rimFill : palette.rimShade
            ctx.globalAlpha = 0.88
            ctx.beginPath()
            traceRing(ctx, pts, true)
            ctx.fill()

            // Lit ridge bevel
            ctx.strokeStyle = palette.rimHighlight
            ctx.globalAlpha = 0.28
            ctx.lineWidth = Math.max(12, pixel * 0.9)
            ctx.beginPath()
            ctx.moveTo(pts[0].x, pts[0].y)
            ctx.lineTo(pts[3].x, pts[3].y)
            ctx.stroke()

            // Crisp dark shard border
            ctx.strokeStyle = palette.rimInk
            ctx.globalAlpha = 0.72
            ctx.lineWidth = Math.max(12, pixel * 0.95)
            ctx.beginPath()
            traceRing(ctx, pts, true)
            ctx.stroke()

            // Occasional mossy accent patch
            if (edgeRng() < 0.36) {
              const mx = bx + normal.x * (depth * 0.48)
              const my = by + normal.y * (depth * 0.48)
              ctx.fillStyle = palette.mossAccent
              ctx.globalAlpha = 0.54
              ctx.beginPath()
              ctx.ellipse(mx, my, 120 + edgeRng() * 140, 80 + edgeRng() * 90, edgeAngle + edgeRng(), 0, TAU)
              ctx.fill()
            }
          }
          // Damp stone pebbles along outer edge
          const pebCount = Math.max(1, Math.floor(segLen / 820))
          ctx.fillStyle = palette.pebbleFill
          ctx.strokeStyle = palette.rimInk
          ctx.lineWidth = Math.max(9, pixel * 0.7)
          for (let p = 0; p < pebCount; p++) {
            const s = (p + 0.2 + edgeRng() * 0.6) * (segLen / pebCount)
            const dist = 360 + edgeRng() * 1050
            const px = a.x + tx * s + normal.x * dist
            const py = a.y + ty * s + normal.y * dist
            if (isInsideCavernMouth({ x: px, y: py }, mouths, 80)) continue
            const rx = 44 + edgeRng() * 76
            const ry = rx * (0.64 + edgeRng() * 0.26)
            ctx.globalAlpha = 0.74
            ctx.beginPath()
            ctx.ellipse(px, py, rx, ry, edgeRng() * Math.PI, 0, TAU)
            ctx.fill()
            ctx.globalAlpha = 0.52
            ctx.stroke()
          }
        } else {
          // 'cartoon-storybook': cozy rounded storybook boulders with warm umber-slate ink outline
          const boulderStep = isCavern ? 680 : 760
          const count = Math.max(1, Math.ceil(segLen / boulderStep))
          for (let k = 0; k < count; k++) {
            const s = ((k + 0.5) / count) * segLen + (edgeRng() - 0.5) * 140
            const dist = 280 + edgeRng() * 340
            const bx = a.x + tx * s + normal.x * dist
            const by = a.y + ty * s + normal.y * dist
            if (isInsideCavernMouth({ x: bx, y: by }, mouths, 140)) continue
            const rx = 310 + edgeRng() * 210
            const ry = rx * (0.66 + edgeRng() * 0.26)
            const rot = edgeAngle + (edgeRng() - 0.5) * 0.45

            ctx.fillStyle = (k & 1) === 0 ? palette.rimFill : palette.rimShade
            ctx.globalAlpha = 0.94
            ctx.beginPath()
            ctx.ellipse(bx, by, rx, ry, rot, 0, TAU)
            ctx.fill()

            ctx.fillStyle = palette.rimHighlight
            ctx.globalAlpha = 0.34
            ctx.beginPath()
            ctx.ellipse(bx - rx * 0.22, by - ry * 0.22, rx * 0.44, ry * 0.32, rot, 0, TAU)
            ctx.fill()

            ctx.strokeStyle = palette.rimInk
            ctx.globalAlpha = 0.86
            ctx.lineWidth = Math.max(18, pixel * 1.4)
            ctx.beginPath()
            ctx.ellipse(bx, by, rx, ry, rot, 0, TAU)
            ctx.stroke()
          }
        }
      }

      // 3. Bold crisp double-inked rocky outline right along the room perimeter
      ctx.strokeStyle = palette.rimInk
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      ctx.globalAlpha = 0.92
      ctx.lineWidth = Math.max(26, pixel * 2.15)
      ctx.beginPath()
      traceRing(ctx, organicRing, true)
      ctx.stroke()

      if (styleId === 'pen-parchment' || styleId === 'line-art') {
        const secondPass = buildOrganicRing(ring, `cav-edge2:${room.id}`, 120, 840)
        ctx.strokeStyle = palette.rimInkSoft
        ctx.globalAlpha = 0.56
        ctx.lineWidth = Math.max(12, pixel * 0.95)
        ctx.beginPath()
        traceRing(ctx, secondPass, true)
        ctx.stroke()
      }
      void rng
    }
    ctx.restore()
  }

  // 4. Solid rock pillar mass for every visible room's `holesMm` cutouts
  for (const room of holeRooms) {
    const holes = room.holesMm
    if (!holes?.length) continue
    for (let hIdx = 0; hIdx < holes.length; hIdx++) {
      const hole = holes[hIdx]
      if (hole.length < 3) continue
      const hb = boundsOfPlanPoints(hole)
      if (!hb || !overlapBounds(hb, visible, 120)) continue
      drawRockMassInsidePolygon(ctx, hole, styleId, palette, pixel, `hole:${room.id}:${hIdx}:${styleId}`)
    }
  }
}

/**
 * Draw styled `'cavern-rock'` (jagged dark rock band) or `'dungeon-stone'` (chiseled ashlar blocks)
 * wall segment in the wall's local rotated frame (`x` in `[lo, hi]`, centered on `y = 0`).
 */
export function drawCavernWallSegment2D(
  ctx: Context,
  wall: WallV2,
  lo: number,
  hi: number,
  styleId: CartographyStyleId,
  pixel: number,
): void {
  const spanLen = hi - lo
  if (spanLen <= 1) return
  const palette = CAVERN_PALETTES[styleId]

  ctx.save()
  if (wall.style === 'cavern-rock') {
    const half = wall.thicknessMm * 0.60
    const rng = seededRng(`cav-wall:${wall.id}:${Math.round(lo)}`)
    const segStep = Math.max(160, Math.min(340, spanLen / Math.max(3, Math.round(spanLen / 240))))
    const steps = Math.max(2, Math.ceil(spanLen / segStep))
    const topPts: PointMm[] = []
    const botPts: PointMm[] = []
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const x = lo + spanLen * t
      const jitterTop = i === 0 || i === steps ? 0 : (rng() - 0.5) * half * 0.56
      const jitterBot = i === 0 || i === steps ? 0 : (rng() - 0.5) * half * 0.56
      topPts.push({ x, y: -half + jitterTop })
      botPts.push({ x, y: half + jitterBot })
    }
    const outline = [...topPts, ...botPts.reverse()]

    // Soft rock contact shadow
    if (styleId !== 'line-art') {
      ctx.save()
      ctx.translate(pixel * 1.8, pixel * 2.4)
      ctx.fillStyle = palette.castShadow
      ctx.beginPath()
      traceRing(ctx, outline, true)
      ctx.fill()
      ctx.restore()
    }

    // Rock mass fill
    ctx.fillStyle = palette.wallRockFill
    ctx.beginPath()
    traceRing(ctx, outline, true)
    ctx.fill()

    // Interior rock ridge highlight or cross-hatch
    ctx.save()
    ctx.clip()
    ctx.fillStyle = palette.wallRockDark
    ctx.globalAlpha = 0.52
    ctx.fillRect(lo, 0, spanLen, half * 1.4)
    ctx.strokeStyle = palette.wallRockHighlight
    ctx.globalAlpha = styleId === 'cartoon-storybook' ? 0.42 : 0.30
    ctx.lineWidth = Math.max(10, pixel * 1.1)
    ctx.beginPath()
    for (let i = 0; i < topPts.length - 1; i++) {
      const p0 = topPts[i]
      const p1 = topPts[i + 1]
      ctx.moveTo(p0.x, p0.y * 0.48)
      ctx.lineTo(p1.x, p1.y * 0.48)
    }
    ctx.stroke()

    if (styleId === 'pen-parchment' || styleId === 'line-art') {
      ctx.strokeStyle = palette.rimInk
      ctx.globalAlpha = 0.52
      ctx.lineWidth = Math.max(9, pixel * 0.72)
      ctx.beginPath()
      for (let x = lo + 80; x < hi - 40; x += 150) {
        ctx.moveTo(x, -half * 0.72)
        ctx.lineTo(x + (rng() - 0.5) * 65, half * 0.72)
      }
      ctx.stroke()
    }
    ctx.restore()

    // Bold jagged ink outline
    ctx.strokeStyle = palette.rimInk
    ctx.lineJoin = 'round'
    ctx.lineWidth = Math.max(14, pixel * 1.65)
    ctx.beginPath()
    traceRing(ctx, outline, true)
    ctx.stroke()
  } else {
    // 'dungeon-stone': heavy chiseled ashlar stone blocks
    const half = wall.thicknessMm * 0.54
    const rng = seededRng(`dng-wall:${wall.id}:${Math.round(lo)}`)
    ctx.fillStyle = palette.ashlarMortar
    ctx.fillRect(lo, -half, spanLen, half * 2)

    const mortar = Math.max(10, Math.min(28, half * 0.14))
    const rows = wall.thicknessMm >= 280 ? 2 : 1
    const rowH = (half * 2 - mortar * (rows + 1)) / rows
    for (let r = 0; r < rows; r++) {
      const ry = -half + mortar + r * (rowH + mortar)
      let x = lo + mortar
      const stagger = r === 1 ? Math.min(spanLen * 0.35, 220) : 0
      let first = true
      while (x < hi - mortar) {
        const blockW = first && stagger > 0 ? stagger : 320 + rng() * 240
        first = false
        const bw = Math.min(blockW, hi - mortar - x)
        if (bw < 24) break
        ctx.fillStyle = rng() < 0.45 ? palette.ashlarAlt : palette.ashlarBase
        ctx.fillRect(x, ry, bw, rowH)

        // Subtle chiseled chamfer highlight on top edge
        ctx.fillStyle = palette.ashlarHighlight
        ctx.globalAlpha = styleId === 'line-art' ? 0.25 : 0.34
        ctx.fillRect(x, ry, bw, Math.max(6, rowH * 0.20))
        ctx.globalAlpha = 1

        ctx.strokeStyle = palette.ashlarMortar
        ctx.lineWidth = Math.max(8, pixel * 0.72)
        ctx.strokeRect(x, ry, bw, rowH)
        x += bw + mortar
      }
    }

    // Outer crisp structural ink border
    ctx.strokeStyle = palette.rimInk
    ctx.lineWidth = Math.max(14, pixel * 1.45)
    ctx.strokeRect(lo, -half, spanLen, half * 2)
  }
  ctx.restore()
}

/**
 * Draw a `'cavern-mouth'` opening threshold: natural jagged rock cheeks + subtle
 * warm/cool entry shadow gradient + overhead rock arch cue (zero door leaf, zero swing arc).
 */
export function drawCavernMouthOpening2D(
  ctx: Context,
  opening: OpeningV2,
  thickness: number,
  styleId: CartographyStyleId,
  pixel: number,
): void {
  const palette = CAVERN_PALETTES[styleId]
  const width = opening.widthMm
  const lo = opening.centerOffsetMm - width / 2
  const hi = lo + width
  const halfT = Math.max(thickness * 0.62, 140)
  const rng = seededRng(`cav-mouth:${opening.id}:${styleId}`)

  ctx.save()

  // 1. Subtle warm/cool entry threshold gradient (floor remains visible underneath)
  const grad = ctx.createLinearGradient(0, -halfT * 1.3, 0, halfT * 1.3)
  grad.addColorStop(0, palette.mouthShadow)
  grad.addColorStop(0.5, palette.mouthWarm)
  grad.addColorStop(1, palette.mouthShadow)
  ctx.fillStyle = grad
  ctx.fillRect(lo, -halfT * 1.25, width, halfT * 2.5)

  // 2. Two rough flanking rock cheeks protruding slightly into the mouth
  const cheekW = Math.min(width * 0.22, Math.max(140, thickness * 0.85))
  for (const side of [-1, 1] as const) {
    const base = side === -1 ? lo : hi
    const inner = base - side * cheekW
    const cheekPts: PointMm[] = [
      { x: base, y: -halfT * 1.12 },
      { x: inner + side * cheekW * (0.18 + rng() * 0.2), y: -halfT * (0.62 + rng() * 0.25) },
      { x: inner - side * cheekW * 0.12, y: (rng() - 0.5) * halfT * 0.35 },
      { x: inner + side * cheekW * (0.12 + rng() * 0.25), y: halfT * (0.58 + rng() * 0.25) },
      { x: base, y: halfT * 1.12 },
    ]
    ctx.fillStyle = palette.wallRockFill
    ctx.beginPath()
    traceRing(ctx, cheekPts, true)
    ctx.fill()

    // Highlight ridge facing inward
    ctx.strokeStyle = palette.wallRockHighlight
    ctx.globalAlpha = 0.42
    ctx.lineWidth = Math.max(10, pixel * 0.9)
    ctx.beginPath()
    ctx.moveTo(cheekPts[1].x, cheekPts[1].y)
    ctx.lineTo(cheekPts[2].x, cheekPts[2].y)
    ctx.stroke()
    ctx.globalAlpha = 1

    // Crisp jagged outline
    ctx.strokeStyle = palette.rimInk
    ctx.lineJoin = 'round'
    ctx.lineWidth = Math.max(12, pixel * 1.35)
    ctx.beginPath()
    traceRing(ctx, cheekPts, true)
    ctx.stroke()
  }

  // 3. Delicate dashed overhead rock-arch cue (no door leaf / no swing arc)
  ctx.strokeStyle = palette.rimInkSoft
  ctx.globalAlpha = 0.68
  ctx.lineWidth = Math.max(10, pixel * 0.95)
  ctx.setLineDash([Math.max(40, 3.2 * pixel), Math.max(30, 2.4 * pixel)])
  ctx.beginPath()
  ctx.moveTo(lo + cheekW * 0.6, -halfT * 0.25)
  ctx.quadraticCurveTo(opening.centerOffsetMm, -halfT * 0.72, hi - cheekW * 0.6, -halfT * 0.25)
  ctx.moveTo(lo + cheekW * 0.6, halfT * 0.25)
  ctx.quadraticCurveTo(opening.centerOffsetMm, halfT * 0.72, hi - cheekW * 0.6, halfT * 0.25)
  ctx.stroke()
  ctx.setLineDash([])

  ctx.restore()
}
