import * as THREE from 'three'
import { pointInResolvedMask, type DecalKind, type DecalV2, type WorldViewV2 } from '@sceneweave/core'

export interface ThreeDecalLayerOptions {
  sampleElevationMm?: (xMm: number, yMm: number) => number
}

const DECAL_TEXTURE_SIZE = 256
const DECAL_FLOOR_OFFSET_M = 0.018
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

const DEFAULT_DECAL_TINTS: Record<DecalKind, string> = {
  bloodstain: '#7d171f',
  scorch: '#1e1b18',
  'floor-crack': '#2e2924',
  'arcane-circle': '#56b4cc',
  'woven-rug': '#8e2f2b',
  footprints: '#4b3a2b',
  'wagon-ruts': '#5a432d',
  rubble: '#6f675d',
  'oil-puddle': '#171920',
  'chalk-sigil': '#dfd8c8',
}

function mulberry32(seed: number): () => number {
  let state = (Math.floor(seed) >>> 0) || 1
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function resolveTint(kind: DecalKind, tint?: string): string {
  if (tint && HEX_COLOR_RE.test(tint)) return tint
  return DEFAULT_DECAL_TINTS[kind]
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.slice(1)
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ]
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex)
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`
}

function shiftRgb(hex: string, delta: number, alpha = 1): string {
  const [r, g, b] = hexToRgb(hex)
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v + delta)))
  return `rgba(${clamp(r)}, ${clamp(g)}, ${clamp(b)}, ${Math.max(0, Math.min(1, alpha))})`
}

function drawOrganicBlob(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  lobes: number,
  jitter: number,
  rand: () => number,
) {
  const step = (Math.PI * 2) / lobes
  const pts: { x: number; y: number }[] = []
  for (let i = 0; i < lobes; i++) {
    const angle = i * step
    const scale = 1 + (rand() - 0.5) * 2 * jitter
    pts.push({
      x: cx + Math.cos(angle) * rx * scale,
      y: cy + Math.sin(angle) * ry * scale,
    })
  }
  ctx.beginPath()
  const last = pts[pts.length - 1]
  const first = pts[0]
  ctx.moveTo((last.x + first.x) * 0.5, (last.y + first.y) * 0.5)
  for (let i = 0; i < pts.length; i++) {
    const cur = pts[i]
    const next = pts[(i + 1) % pts.length]
    ctx.quadraticCurveTo(cur.x, cur.y, (cur.x + next.x) * 0.5, (cur.y + next.y) * 0.5)
  }
  ctx.closePath()
}

function drawDecalArtwork(
  ctx: CanvasRenderingContext2D,
  size: number,
  kind: DecalKind,
  tint: string,
  seed: number,
) {
  const rand = mulberry32(seed)
  const cx = size * 0.5
  const cy = size * 0.5
  const r = size * 0.42
  ctx.clearRect(0, 0, size, size)

  switch (kind) {
    case 'bloodstain': {
      // Soft outer seepage
      drawOrganicBlob(ctx, cx, cy, r * 0.78, r * 0.72, 14, 0.28, rand)
      ctx.fillStyle = rgba(tint, 0.62)
      ctx.fill()
      // Congealed core pool
      drawOrganicBlob(ctx, cx + (rand() - 0.5) * 14, cy + (rand() - 0.5) * 14, r * 0.5, r * 0.46, 12, 0.24, rand)
      ctx.fillStyle = shiftRgb(tint, -26, 0.9)
      ctx.fill()
      // Glossy highlight crescent
      ctx.fillStyle = shiftRgb(tint, 55, 0.32)
      ctx.beginPath()
      ctx.ellipse(cx - r * 0.14, cy - r * 0.16, r * 0.16, r * 0.08, -0.5, 0, Math.PI * 2)
      ctx.fill()
      // Radial splatter droplets
      const drops = 14 + Math.floor(rand() * 10)
      for (let i = 0; i < drops; i++) {
        const angle = rand() * Math.PI * 2
        const dist = r * (0.58 + rand() * 0.45)
        const dr = size * (0.012 + rand() * 0.032)
        ctx.fillStyle = rand() > 0.35 ? rgba(tint, 0.78) : shiftRgb(tint, -20, 0.88)
        ctx.beginPath()
        ctx.ellipse(cx + Math.cos(angle) * dist, cy + Math.sin(angle) * dist, dr * 1.25, dr * 0.85, angle, 0, Math.PI * 2)
        ctx.fill()
      }
      break
    }

    case 'scorch': {
      const grad = ctx.createRadialGradient(cx, cy, r * 0.05, cx, cy, r * 1.05)
      grad.addColorStop(0, shiftRgb(tint, -12, 0.92))
      grad.addColorStop(0.45, rgba(tint, 0.78))
      grad.addColorStop(0.75, shiftRgb(tint, 28, 0.35))
      grad.addColorStop(1, rgba(tint, 0))
      drawOrganicBlob(ctx, cx, cy, r * 1.02, r * 0.98, 18, 0.2, rand)
      ctx.fillStyle = grad
      ctx.fill()
      // Radial soot streaks
      for (let i = 0; i < 16; i++) {
        const angle = (i / 16) * Math.PI * 2 + (rand() - 0.5) * 0.25
        const len = r * (0.55 + rand() * 0.45)
        ctx.strokeStyle = rgba(tint, 0.22 + rand() * 0.22)
        ctx.lineWidth = 2 + rand() * 6
        ctx.lineCap = 'round'
        ctx.beginPath()
        ctx.moveTo(cx + Math.cos(angle) * r * 0.18, cy + Math.sin(angle) * r * 0.18)
        ctx.lineTo(cx + Math.cos(angle) * len, cy + Math.sin(angle) * len)
        ctx.stroke()
      }
      // Ash flecks
      for (let i = 0; i < 24; i++) {
        const angle = rand() * Math.PI * 2
        const dist = rand() * r * 0.8
        ctx.fillStyle = shiftRgb('#b8aa96', (rand() - 0.5) * 40, 0.25 + rand() * 0.25)
        ctx.beginPath()
        ctx.arc(cx + Math.cos(angle) * dist, cy + Math.sin(angle) * dist, 1 + rand() * 2.4, 0, Math.PI * 2)
        ctx.fill()
      }
      break
    }

    case 'floor-crack': {
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      const branches = 5 + Math.floor(rand() * 3)
      for (let i = 0; i < branches; i++) {
        let px = cx + (rand() - 0.5) * 14
        let py = cy + (rand() - 0.5) * 14
        let angle = (i / branches) * Math.PI * 2 + (rand() - 0.5) * 0.5
        const segments = 5 + Math.floor(rand() * 4)
        for (let s = 0; s < segments; s++) {
          const stepLen = (r * 0.2) * (0.7 + rand() * 0.6)
          angle += (rand() - 0.5) * 0.8
          const nx = px + Math.cos(angle) * stepLen
          const ny = py + Math.sin(angle) * stepLen
          const w = Math.max(1.2, (1 - s / segments) * 5.2)
          // Light bevel beside crack
          ctx.strokeStyle = 'rgba(240, 232, 214, 0.35)'
          ctx.lineWidth = w + 1.5
          ctx.beginPath()
          ctx.moveTo(px + 1.5, py + 1.5)
          ctx.lineTo(nx + 1.5, ny + 1.5)
          ctx.stroke()
          // Dark fissure
          ctx.strokeStyle = rgba(tint, 0.92 - s * 0.08)
          ctx.lineWidth = w
          ctx.beginPath()
          ctx.moveTo(px, py)
          ctx.lineTo(nx, ny)
          ctx.stroke()
          // Occasional hairline fork
          if (rand() > 0.55) {
            const forkAngle = angle + (rand() > 0.5 ? 1 : -1) * (0.45 + rand() * 0.55)
            const forkLen = stepLen * (0.6 + rand() * 0.6)
            ctx.strokeStyle = rgba(tint, 0.7)
            ctx.lineWidth = Math.max(1, w * 0.5)
            ctx.beginPath()
            ctx.moveTo(nx, ny)
            ctx.lineTo(nx + Math.cos(forkAngle) * forkLen, ny + Math.sin(forkAngle) * forkLen)
            ctx.stroke()
          }
          px = nx
          py = ny
        }
      }
      // Center impact chip
      drawOrganicBlob(ctx, cx, cy, r * 0.12, r * 0.1, 7, 0.3, rand)
      ctx.fillStyle = shiftRgb(tint, -18, 0.85)
      ctx.fill()
      break
    }

    case 'arcane-circle': {
      // Outer faint glow
      const glow = ctx.createRadialGradient(cx, cy, r * 0.55, cx, cy, r * 1.08)
      glow.addColorStop(0, rgba(tint, 0.16))
      glow.addColorStop(0.65, rgba(tint, 0.28))
      glow.addColorStop(1, rgba(tint, 0))
      ctx.fillStyle = glow
      ctx.beginPath()
      ctx.arc(cx, cy, r * 1.08, 0, Math.PI * 2)
      ctx.fill()

      ctx.strokeStyle = rgba(tint, 0.92)
      ctx.lineWidth = 3.2
      ctx.beginPath()
      ctx.arc(cx, cy, r * 0.92, 0, Math.PI * 2)
      ctx.stroke()

      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(cx, cy, r * 0.76, 0, Math.PI * 2)
      ctx.stroke()

      // Rune ticks between rings
      const runeCount = 18
      ctx.lineWidth = 2
      for (let i = 0; i < runeCount; i++) {
        const angle = (i / runeCount) * Math.PI * 2 + rand() * 0.04
        const rIn = r * 0.79
        const rOut = r * 0.89
        ctx.beginPath()
        ctx.moveTo(cx + Math.cos(angle) * rIn, cy + Math.sin(angle) * rIn)
        ctx.lineTo(cx + Math.cos(angle) * rOut, cy + Math.sin(angle) * rOut)
        ctx.stroke()
        if (i % 2 === 0) {
          const crossAngle = angle + 0.055
          ctx.beginPath()
          ctx.moveTo(cx + Math.cos(angle) * (r * 0.84), cy + Math.sin(angle) * (r * 0.84))
          ctx.lineTo(cx + Math.cos(crossAngle) * rOut, cy + Math.sin(crossAngle) * rOut)
          ctx.stroke()
        }
      }

      // Hexagram
      const starPts = (offset: number) => {
        ctx.beginPath()
        for (let i = 0; i <= 3; i++) {
          const angle = offset + (i * Math.PI * 2) / 3
          const x = cx + Math.cos(angle) * r * 0.72
          const y = cy + Math.sin(angle) * r * 0.72
          if (i === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.closePath()
        ctx.stroke()
      }
      ctx.strokeStyle = shiftRgb(tint, 35, 0.85)
      ctx.lineWidth = 2.4
      starPts(-Math.PI / 2)
      starPts(Math.PI / 2)

      // Inner core ring & star point
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(cx, cy, r * 0.24, 0, Math.PI * 2)
      ctx.stroke()
      ctx.fillStyle = shiftRgb(tint, 55, 0.75)
      ctx.beginPath()
      ctx.arc(cx, cy, r * 0.08, 0, Math.PI * 2)
      ctx.fill()
      break
    }

    case 'woven-rug': {
      const padX = size * 0.1
      const padY = size * 0.14
      const rugW = size - padX * 2
      const rugH = size - padY * 2

      // Fringe tassels on left and right edges
      ctx.strokeStyle = '#d7c39a'
      ctx.lineWidth = 2
      for (let y = padY + 6; y <= padY + rugH - 6; y += 8) {
        const wobble = (rand() - 0.5) * 3
        ctx.beginPath()
        ctx.moveTo(padX, y)
        ctx.lineTo(padX - 10 - rand() * 5, y + wobble)
        ctx.moveTo(padX + rugW, y)
        ctx.lineTo(padX + rugW + 10 + rand() * 5, y - wobble)
        ctx.stroke()
      }

      // Main rug body
      ctx.fillStyle = rgba(tint, 0.96)
      ctx.fillRect(padX, padY, rugW, rugH)

      // Subtle horizontal weave lines
      ctx.fillStyle = shiftRgb(tint, -24, 0.18)
      for (let y = padY + 3; y < padY + rugH; y += 4) {
        ctx.fillRect(padX, y, rugW, 1.4)
      }

      // Outer gold trim & dark inner border
      ctx.strokeStyle = '#d6b064'
      ctx.lineWidth = 5
      ctx.strokeRect(padX + 10, padY + 10, rugW - 20, rugH - 20)
      ctx.strokeStyle = shiftRgb(tint, -42, 0.9)
      ctx.lineWidth = 2.5
      ctx.strokeRect(padX + 18, padY + 18, rugW - 36, rugH - 36)

      // Inner lighter field
      ctx.fillStyle = shiftRgb(tint, 20, 0.45)
      ctx.fillRect(padX + 22, padY + 22, rugW - 44, rugH - 44)

      // Central diamond medallion
      ctx.beginPath()
      ctx.moveTo(cx, padY + 34)
      ctx.lineTo(padX + rugW - 34, cy)
      ctx.lineTo(cx, padY + rugH - 34)
      ctx.lineTo(padX + 34, cy)
      ctx.closePath()
      ctx.fillStyle = shiftRgb(tint, -32, 0.9)
      ctx.fill()
      ctx.strokeStyle = '#dfc07c'
      ctx.lineWidth = 3
      ctx.stroke()

      // Small gold center motif
      ctx.beginPath()
      ctx.moveTo(cx, cy - 18)
      ctx.lineTo(cx + 22, cy)
      ctx.lineTo(cx, cy + 18)
      ctx.lineTo(cx - 22, cy)
      ctx.closePath()
      ctx.fillStyle = '#d6b064'
      ctx.fill()
      break
    }

    case 'footprints': {
      const steps = 6
      for (let i = 0; i < steps; i++) {
        const t = i / (steps - 1)
        const side = i % 2 === 0 ? -1 : 1
        const px = cx + side * 22 + (rand() - 0.5) * 6
        const py = size * 0.84 - t * size * 0.68
        const angle = side * 0.14 + (rand() - 0.5) * 0.12
        const alpha = 0.55 + t * 0.35
        ctx.save()
        ctx.translate(px, py)
        ctx.rotate(angle)
        ctx.fillStyle = rgba(tint, alpha)
        // Boot sole
        ctx.beginPath()
        ctx.ellipse(0, -10, 10, 16, 0, 0, Math.PI * 2)
        ctx.fill()
        // Boot heel
        ctx.beginPath()
        ctx.ellipse(0, 13, 8.5, 7, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
      break
    }

    case 'wagon-ruts': {
      const trackOffsets = [-size * 0.24, size * 0.24]
      for (const offset of trackOffsets) {
        const sway = (rand() - 0.5) * 14
        // Soft raised outer dirt berm
        ctx.strokeStyle = shiftRgb(tint, 34, 0.38)
        ctx.lineWidth = 28
        ctx.lineCap = 'round'
        ctx.beginPath()
        ctx.moveTo(cx + offset + sway * 0.5, size * 0.04)
        ctx.bezierCurveTo(
          cx + offset - sway,
          size * 0.35,
          cx + offset + sway,
          size * 0.65,
          cx + offset - sway * 0.4,
          size * 0.96,
        )
        ctx.stroke()

        // Main recessed wheel rut
        ctx.strokeStyle = rgba(tint, 0.82)
        ctx.lineWidth = 14
        ctx.stroke()

        // Deep inner groove
        ctx.strokeStyle = shiftRgb(tint, -26, 0.72)
        ctx.lineWidth = 5
        ctx.stroke()
      }
      // Scatter loose pebbles near tracks
      for (let i = 0; i < 22; i++) {
        const side = i % 2 === 0 ? -1 : 1
        const px = cx + side * size * (0.16 + rand() * 0.2)
        const py = size * (0.08 + rand() * 0.84)
        ctx.fillStyle = shiftRgb(tint, (rand() - 0.5) * 50, 0.45)
        ctx.beginPath()
        ctx.arc(px, py, 1.5 + rand() * 2.5, 0, Math.PI * 2)
        ctx.fill()
      }
      break
    }

    case 'rubble': {
      // Gravel dust base
      drawOrganicBlob(ctx, cx, cy, r * 0.95, r * 0.88, 12, 0.2, rand)
      ctx.fillStyle = shiftRgb(tint, 18, 0.32)
      ctx.fill()

      const stones = 16 + Math.floor(rand() * 8)
      for (let i = 0; i < stones; i++) {
        const angle = rand() * Math.PI * 2
        const dist = Math.sqrt(rand()) * r * 0.76
        const sx = cx + Math.cos(angle) * dist
        const sy = cy + Math.sin(angle) * dist
        const sr = 8 + rand() * 20
        const verts = 5 + Math.floor(rand() * 3)
        const pts: { x: number; y: number }[] = []
        for (let v = 0; v < verts; v++) {
          const va = (v / verts) * Math.PI * 2 + (rand() - 0.5) * 0.4
          const vr = sr * (0.65 + rand() * 0.45)
          pts.push({ x: sx + Math.cos(va) * vr, y: sy + Math.sin(va) * vr })
        }
        // Shadow
        ctx.beginPath()
        pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x + 3, p.y + 4) : ctx.lineTo(p.x + 3, p.y + 4)))
        ctx.closePath()
        ctx.fillStyle = 'rgba(20, 16, 12, 0.4)'
        ctx.fill()
        // Stone body
        ctx.beginPath()
        pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
        ctx.closePath()
        ctx.fillStyle = shiftRgb(tint, (rand() - 0.45) * 44, 0.95)
        ctx.fill()
        ctx.strokeStyle = shiftRgb(tint, -48, 0.65)
        ctx.lineWidth = 1.6
        ctx.stroke()
      }
      break
    }

    case 'oil-puddle': {
      drawOrganicBlob(ctx, cx, cy, r * 0.88, r * 0.78, 16, 0.24, rand)
      ctx.fillStyle = rgba(tint, 0.92)
      ctx.fill()
      // Subtle iridescent sheen swirls
      const sheen = ctx.createLinearGradient(cx - r * 0.7, cy - r * 0.5, cx + r * 0.7, cy + r * 0.5)
      sheen.addColorStop(0, 'rgba(62, 168, 178, 0.28)')
      sheen.addColorStop(0.5, 'rgba(130, 82, 168, 0.24)')
      sheen.addColorStop(1, 'rgba(40, 118, 122, 0.2)')
      drawOrganicBlob(ctx, cx + 6, cy - 4, r * 0.66, r * 0.56, 12, 0.22, rand)
      ctx.fillStyle = sheen
      ctx.fill()
      // Glossy specular crescent
      ctx.strokeStyle = 'rgba(226, 238, 250, 0.52)'
      ctx.lineWidth = 5
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.arc(cx - r * 0.08, cy - r * 0.06, r * 0.42, Math.PI * 1.1, Math.PI * 1.55)
      ctx.stroke()
      break
    }

    case 'chalk-sigil': {
      ctx.strokeStyle = rgba(tint, 0.84)
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      const drawDustyLine = (x1: number, y1: number, x2: number, y2: number, width: number) => {
        ctx.lineWidth = width
        ctx.beginPath()
        ctx.moveTo(x1, y1)
        const midX = (x1 + x2) * 0.5 + (rand() - 0.5) * 4
        const midY = (y1 + y2) * 0.5 + (rand() - 0.5) * 4
        ctx.quadraticCurveTo(midX, midY, x2, y2)
        ctx.stroke()
      }
      // Hand-drawn broken circle
      ctx.lineWidth = 4.5
      for (let i = 0; i < 6; i++) {
        const start = (i / 6) * Math.PI * 2 + 0.08
        const end = ((i + 1) / 6) * Math.PI * 2 - 0.08
        ctx.beginPath()
        ctx.arc(cx, cy, r * (0.8 + (rand() - 0.5) * 0.04), start, end)
        ctx.stroke()
      }
      // Inner triangle
      const triPts = [0, 1, 2].map(i => {
        const a = -Math.PI / 2 + (i * Math.PI * 2) / 3 + (rand() - 0.5) * 0.08
        return { x: cx + Math.cos(a) * r * 0.62, y: cy + Math.sin(a) * r * 0.62 }
      })
      drawDustyLine(triPts[0].x, triPts[0].y, triPts[1].x, triPts[1].y, 4)
      drawDustyLine(triPts[1].x, triPts[1].y, triPts[2].x, triPts[2].y, 4)
      drawDustyLine(triPts[2].x, triPts[2].y, triPts[0].x, triPts[0].y, 4)
      // Central eye motif
      ctx.lineWidth = 3.2
      ctx.beginPath()
      ctx.moveTo(cx - r * 0.28, cy + r * 0.04)
      ctx.quadraticCurveTo(cx, cy - r * 0.2, cx + r * 0.28, cy + r * 0.04)
      ctx.quadraticCurveTo(cx, cy + r * 0.24, cx - r * 0.28, cy + r * 0.04)
      ctx.stroke()
      ctx.fillStyle = rgba(tint, 0.78)
      ctx.beginPath()
      ctx.arc(cx, cy + r * 0.03, r * 0.08, 0, Math.PI * 2)
      ctx.fill()
      // Dusty chalk specks
      for (let i = 0; i < 42; i++) {
        const a = rand() * Math.PI * 2
        const d = r * (0.2 + rand() * 0.78)
        ctx.fillStyle = rgba(tint, 0.18 + rand() * 0.35)
        ctx.beginPath()
        ctx.arc(cx + Math.cos(a) * d, cy + Math.sin(a) * d, 0.8 + rand() * 2, 0, Math.PI * 2)
        ctx.fill()
      }
      break
    }
  }
}

function createDecalTexture(decal: DecalV2, tint: string): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = DECAL_TEXTURE_SIZE
  canvas.height = DECAL_TEXTURE_SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  drawDecalArtwork(ctx, DECAL_TEXTURE_SIZE, decal.kind, tint, decal.seed)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

export function buildThreeDecalLayer(
  view: WorldViewV2,
  options?: ThreeDecalLayerOptions,
): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group()
  group.name = 'story-decals'

  const geometries: THREE.BufferGeometry[] = []
  const materials: THREE.Material[] = []
  const textureCache = new Map<string, THREE.CanvasTexture>()
  const baseElevationMm = view.floor?.elevationMm ?? 0

  for (const decal of view.decals ?? []) {
    if (view.audience === 'player') {
      if (decal.visibility !== 'public') continue
      if (view.privacyMasks.some(mask => pointInResolvedMask(mask, decal.positionMm))) continue
    }

    const tint = resolveTint(decal.kind, decal.tint)
    const cacheKey = `${decal.kind}|${decal.seed}|${tint}`
    let texture = textureCache.get(cacheKey) ?? null
    if (!texture) {
      texture = createDecalTexture(decal, tint)
      if (texture) textureCache.set(cacheKey, texture)
    }

    const widthM = Math.max(0.01, decal.widthMm / 1000)
    const depthM = Math.max(0.01, decal.depthMm / 1000)
    const geometry = new THREE.PlaneGeometry(widthM, depthM)
    geometries.push(geometry)

    const material = new THREE.MeshBasicMaterial({
      ...(texture ? { map: texture } : { color: new THREE.Color(tint) }),
      transparent: true,
      opacity: decal.opacity,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    })
    materials.push(material)

    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = `decal:${decal.id}`
    const elevationMm = options?.sampleElevationMm?.(decal.positionMm.x, decal.positionMm.y) ?? baseElevationMm
    mesh.position.set(
      decal.positionMm.x / 1000,
      elevationMm / 1000 + DECAL_FLOOR_OFFSET_M,
      decal.positionMm.y / 1000,
    )
    mesh.rotation.x = -Math.PI / 2
    mesh.rotation.z = (-decal.rotationDeg * Math.PI) / 180
    mesh.renderOrder = 2
    mesh.userData = { entityKind: 'decal', entityId: decal.id }
    group.add(mesh)
  }

  let disposed = false
  return {
    group,
    dispose() {
      if (disposed) return
      disposed = true
      for (const geometry of geometries) geometry.dispose()
      for (const material of materials) material.dispose()
      for (const texture of textureCache.values()) texture.dispose()
      textureCache.clear()
      group.clear()
    },
  }
}
