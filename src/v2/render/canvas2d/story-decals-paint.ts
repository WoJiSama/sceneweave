import {
  cartographyHash,
  pointInResolvedMask,
  type BoundsMm,
  type CartographyStyleId,
  type DecalKind,
  type DecalV2,
  type Id,
  type PointMm,
  type WorldViewV2,
} from '@sceneweave/core'

type Context = CanvasRenderingContext2D
type Rng = () => number
type Pt = readonly [number, number]

const TAU = Math.PI * 2

function seededRng(seed: number | string): Rng {
  const base = cartographyHash(seed)
  let step = 0
  return () => {
    step = (step + 1) | 0
    return cartographyHash((base + Math.imul(step, 0x9e3779b9)) | 0) / 4294967296
  }
}

function safePixel(pixel: number): number {
  return Number.isFinite(pixel) && pixel > 0 ? pixel : 20
}

function parseHex(hex: string): [number, number, number] | null {
  const clean = hex.trim()
  const match3 = /^#([0-9a-f]{3})$/i.exec(clean)
  if (match3) {
    const [r, g, b] = match3[1]
    return [parseInt(r + r, 16), parseInt(g + g, 16), parseInt(b + b, 16)]
  }
  const match6 = /^#([0-9a-f]{6})$/i.exec(clean)
  if (match6) {
    const v = match6[1]
    return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)]
  }
  return null
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`
}

function rgba(hex: string, alpha: number): string {
  const rgb = parseHex(hex)
  if (!rgb) return hex
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`
}

function mixHex(a: string, b: string, t: number): string {
  const ra = parseHex(a)
  const rb = parseHex(b)
  if (!ra || !rb) return t < 0.5 ? a : b
  const k = Math.max(0, Math.min(1, t))
  return rgbToHex(
    ra[0] + (rb[0] - ra[0]) * k,
    ra[1] + (rb[1] - ra[1]) * k,
    ra[2] + (rb[2] - ra[2]) * k,
  )
}

function darkenHex(hex: string, amount: number): string {
  return mixHex(hex, '#14100d', amount)
}

function lightenHex(hex: string, amount: number): string {
  return mixHex(hex, '#faf4e6', amount)
}

function inkForStyle(styleId: CartographyStyleId): string {
  switch (styleId) {
    case 'pen-parchment': return '#2c241d'
    case 'medieval-illustrated': return '#251e18'
    case 'cartoon-storybook': return '#352734'
    case 'line-art': return '#1e1e1e'
  }
}

function traceSmoothClosed(ctx: Context, pts: readonly Pt[]): void {
  const n = pts.length
  if (n < 3) return
  const last = pts[n - 1]
  const first = pts[0]
  ctx.beginPath()
  ctx.moveTo((last[0] + first[0]) * 0.5, (last[1] + first[1]) * 0.5)
  for (let i = 0; i < n; i++) {
    const curr = pts[i]
    const next = pts[(i + 1) % n]
    ctx.quadraticCurveTo(curr[0], curr[1], (curr[0] + next[0]) * 0.5, (curr[1] + next[1]) * 0.5)
  }
  ctx.closePath()
}

function tracePolygon(ctx: Context, pts: readonly Pt[], closed = true): void {
  if (!pts.length) return
  ctx.beginPath()
  ctx.moveTo(pts[0][0], pts[0][1])
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
  if (closed) ctx.closePath()
}

function buildOrganicBlob(rx: number, ry: number, lobes: number, irregularity: number, rng: Rng): Pt[] {
  const pts: Pt[] = []
  const p1 = rng() * TAU
  const p2 = rng() * TAU
  for (let i = 0; i < lobes; i++) {
    const a = (i / lobes) * TAU
    const harm = Math.sin(a * 2 + p1) * 0.14 + Math.cos(a * 3 + p2) * 0.11
    const rMod = 1 + harm * irregularity + (rng() - 0.5) * irregularity * 0.72
    pts.push([Math.cos(a) * rx * rMod, Math.sin(a) * ry * rMod])
  }
  return pts
}

function strokeOutlineByStyle(
  ctx: Context,
  styleId: CartographyStyleId,
  color: string,
  px: number,
  widthScale = 1,
): void {
  if (styleId === 'cartoon-storybook') {
    ctx.strokeStyle = color
    ctx.lineWidth = px * 1.55 * widthScale
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.stroke()
    return
  }
  if (styleId === 'pen-parchment') {
    ctx.strokeStyle = rgba(color, 0.78)
    ctx.lineWidth = px * 1.05 * widthScale
    ctx.lineJoin = 'round'
    ctx.stroke()
    return
  }
  if (styleId === 'line-art') {
    ctx.strokeStyle = color
    ctx.lineWidth = px * 1.2 * widthScale
    ctx.lineJoin = 'round'
    ctx.stroke()
    return
  }
  ctx.strokeStyle = rgba(color, 0.42)
  ctx.lineWidth = px * 0.9 * widthScale
  ctx.lineJoin = 'round'
  ctx.stroke()
}

function drawBloodstain(
  ctx: Context,
  hw: number,
  hd: number,
  styleId: CartographyStyleId,
  tint: string | undefined,
  px: number,
  rng: Rng,
): void {
  const defaultBase =
    styleId === 'pen-parchment' ? '#7b2a24'
      : styleId === 'cartoon-storybook' ? '#b32836'
        : styleId === 'line-art' ? '#4a4743'
          : '#681a1c'
  const base = tint ?? defaultBase
  const core = darkenHex(base, styleId === 'cartoon-storybook' ? 0.22 : 0.34)
  const outer = lightenHex(base, styleId === 'pen-parchment' ? 0.16 : 0.08)
  const ink = inkForStyle(styleId)

  // Soft outer watercolor / seepage smear
  if (styleId !== 'cartoon-storybook' && styleId !== 'line-art') {
    const washPts = buildOrganicBlob(hw * 0.94, hd * 0.88, 14, 0.48, rng)
    traceSmoothClosed(ctx, washPts)
    ctx.fillStyle = rgba(outer, styleId === 'pen-parchment' ? 0.26 : 0.30)
    ctx.fill()
  }

  // Main organic crimson pool
  const mainPts = buildOrganicBlob(hw * 0.66, hd * 0.64, 15, 0.62, rng)
  traceSmoothClosed(ctx, mainPts)
  if (styleId === 'line-art') {
    ctx.fillStyle = rgba(base, 0.25)
    ctx.fill()
    strokeOutlineByStyle(ctx, styleId, ink, px, 1.0)
  } else {
    const grad = ctx.createRadialGradient(-hw * 0.08, -hd * 0.08, 0, 0, 0, Math.max(hw, hd) * 0.78)
    grad.addColorStop(0, rgba(core, styleId === 'pen-parchment' ? 0.78 : 0.90))
    grad.addColorStop(0.68, rgba(base, styleId === 'pen-parchment' ? 0.62 : 0.80))
    grad.addColorStop(1, rgba(outer, styleId === 'cartoon-storybook' ? 0.85 : 0.48))
    ctx.fillStyle = grad
    ctx.fill()
    strokeOutlineByStyle(ctx, styleId, styleId === 'cartoon-storybook' ? '#4a1b24' : darkenHex(core, 0.25), px, 0.95)
  }

  // Secondary overlapping lobe offset from epicenter
  const ox = (rng() * 0.32 - 0.10) * hw
  const oy = (rng() * 0.36 - 0.18) * hd
  ctx.save()
  ctx.translate(ox, oy)
  const lobePts = buildOrganicBlob(hw * 0.34, hd * 0.32, 10, 0.56, rng)
  traceSmoothClosed(ctx, lobePts)
  ctx.fillStyle = rgba(core, styleId === 'line-art' ? 0.32 : styleId === 'pen-parchment' ? 0.48 : 0.68)
  ctx.fill()
  if (styleId === 'cartoon-storybook') {
    strokeOutlineByStyle(ctx, styleId, '#4a1b24', px, 0.75)
  }
  ctx.restore()

  // Directional spray droplets & tear streaks
  const sprayAngle = (rng() - 0.5) * 0.8
  const dropCount = styleId === 'cartoon-storybook' ? 8 : 13
  for (let i = 0; i < dropCount; i++) {
    const a = sprayAngle + (rng() - 0.5) * 1.45
    const dist = 0.58 + rng() * 0.44
    const dx = Math.cos(a) * hw * dist
    const dy = Math.sin(a) * hd * dist
    const r = Math.max(px * 1.1, Math.min(hw, hd) * (0.045 + rng() * 0.085))
    ctx.save()
    ctx.translate(dx, dy)
    ctx.rotate(a)
    ctx.beginPath()
    ctx.ellipse(0, 0, r * (1.1 + rng() * 0.65), r * 0.85, 0, 0, TAU)
    ctx.fillStyle = rgba(i % 3 === 0 ? core : base, styleId === 'line-art' ? 0.45 : 0.78)
    ctx.fill()
    if (styleId === 'cartoon-storybook') {
      strokeOutlineByStyle(ctx, styleId, '#4a1b24', px, 0.6)
    }
    ctx.restore()
  }

  // Pen-parchment ink stippling around the dried border
  if (styleId === 'pen-parchment') {
    ctx.fillStyle = rgba(ink, 0.42)
    for (let i = 0; i < 18; i++) {
      const a = rng() * TAU
      const dist = 0.55 + rng() * 0.34
      ctx.beginPath()
      ctx.arc(Math.cos(a) * hw * dist, Math.sin(a) * hd * dist, Math.max(px * 0.55, Math.min(hw, hd) * 0.015), 0, TAU)
      ctx.fill()
    }
  }

  // Wet gloss highlight crescent
  if (styleId !== 'line-art') {
    ctx.beginPath()
    ctx.arc(-hw * 0.16, -hd * 0.14, Math.min(hw, hd) * 0.24, Math.PI * 1.08, Math.PI * 1.62)
    ctx.strokeStyle = rgba('#f8e8e2', styleId === 'cartoon-storybook' ? 0.72 : 0.38)
    ctx.lineWidth = Math.max(px * 1.1, Math.min(hw, hd) * 0.045)
    ctx.lineCap = 'round'
    ctx.stroke()
  }
}

function drawScorch(
  ctx: Context,
  hw: number,
  hd: number,
  styleId: CartographyStyleId,
  tint: string | undefined,
  px: number,
  rng: Rng,
): void {
  const base = tint ?? (styleId === 'cartoon-storybook' ? '#3d3345' : '#2c2520')
  const ash = styleId === 'line-art' ? '#524f49' : mixHex(base, '#6e6258', 0.4)
  const ember = styleId === 'line-art' ? '#2c2a27' : '#f27f2a'
  const rMax = Math.max(hw, hd)

  // Soft radial blast-char aura
  const aura = ctx.createRadialGradient(0, 0, rMax * 0.08, 0, 0, rMax * 0.96)
  aura.addColorStop(0, rgba(base, styleId === 'line-art' ? 0.36 : 0.85))
  aura.addColorStop(0.5, rgba(base, styleId === 'line-art' ? 0.20 : 0.46))
  aura.addColorStop(0.82, rgba(ash, styleId === 'line-art' ? 0.08 : 0.18))
  aura.addColorStop(1, rgba(ash, 0))
  ctx.save()
  ctx.scale(1, hd / Math.max(1, hw))
  ctx.beginPath()
  ctx.arc(0, 0, hw * 0.96, 0, TAU)
  ctx.fillStyle = aura
  ctx.fill()
  ctx.restore()

  // Jagged soot tongues
  const spikes = 16
  const pts: Pt[] = []
  for (let i = 0; i < spikes * 2; i++) {
    const a = (i / (spikes * 2)) * TAU + (rng() - 0.5) * 0.1
    const isTip = i % 2 === 0
    const mult = isTip ? 0.64 + rng() * 0.34 : 0.34 + rng() * 0.18
    pts.push([Math.cos(a) * hw * mult, Math.sin(a) * hd * mult])
  }
  tracePolygon(ctx, pts, true)
  ctx.fillStyle = rgba(base, styleId === 'line-art' ? 0.22 : styleId === 'pen-parchment' ? 0.58 : 0.72)
  ctx.fill()
  if (styleId === 'cartoon-storybook' || styleId === 'line-art') {
    strokeOutlineByStyle(ctx, styleId, inkForStyle(styleId), px, 0.9)
  }

  // Radiating soot streaks
  ctx.strokeStyle = rgba(base, styleId === 'pen-parchment' ? 0.55 : 0.42)
  ctx.lineCap = 'round'
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU + (rng() - 0.5) * 0.28
    const r0 = 0.26 + rng() * 0.12
    const r1 = 0.76 + rng() * 0.26
    ctx.beginPath()
    ctx.moveTo(Math.cos(a) * hw * r0, Math.sin(a) * hd * r0)
    ctx.lineTo(Math.cos(a) * hw * r1, Math.sin(a) * hd * r1)
    ctx.lineWidth = Math.max(px * 0.9, Math.min(hw, hd) * (0.018 + rng() * 0.02))
    ctx.stroke()
  }

  // Charred dark core pit
  const corePts = buildOrganicBlob(hw * 0.32, hd * 0.30, 10, 0.38, rng)
  traceSmoothClosed(ctx, corePts)
  ctx.fillStyle = rgba(darkenHex(base, 0.45), styleId === 'line-art' ? 0.38 : 0.85)
  ctx.fill()

  // Warm glowing ember flecks near the blast center
  const emberCount = styleId === 'line-art' ? 6 : 11
  for (let i = 0; i < emberCount; i++) {
    const a = rng() * TAU
    const d = rng() * 0.34
    const ex = Math.cos(a) * hw * d
    const ey = Math.sin(a) * hd * d
    const er = Math.max(px * 0.9, Math.min(hw, hd) * (0.022 + rng() * 0.03))
    ctx.beginPath()
    ctx.arc(ex, ey, er, 0, TAU)
    if (styleId === 'line-art') {
      ctx.strokeStyle = rgba(ember, 0.75)
      ctx.lineWidth = px * 0.8
      ctx.stroke()
    } else {
      ctx.fillStyle = i % 3 === 0 ? '#ffd876' : ember
      ctx.fill()
    }
  }
}

function drawFloorCrack(
  ctx: Context,
  hw: number,
  hd: number,
  styleId: CartographyStyleId,
  tint: string | undefined,
  px: number,
  rng: Rng,
): void {
  const crackColor = tint ?? inkForStyle(styleId)
  const bevelHighlight =
    styleId === 'pen-parchment' ? '#f6eed7'
      : styleId === 'cartoon-storybook' ? '#dfd4ec'
        : styleId === 'line-art' ? '#ffffff'
          : '#c9beaa'

  // Build main jagged fissure running along local X
  const segs = 9
  const main: Pt[] = []
  for (let i = 0; i <= segs; i++) {
    const t = i / segs
    const x = -hw * 0.94 + t * hw * 1.88
    const env = Math.sin(t * Math.PI)
    const y = (rng() - 0.5) * hd * 0.62 * env
    main.push([x, y])
  }

  // Sunlit stone bevel highlight along one edge
  if (styleId !== 'line-art') {
    ctx.beginPath()
    for (let i = 0; i < main.length; i++) {
      const [x, y] = main[i]
      if (i === 0) ctx.moveTo(x + px * 0.8, y + px * 1.1)
      else ctx.lineTo(x + px * 0.8, y + px * 1.1)
    }
    ctx.strokeStyle = rgba(bevelHighlight, styleId === 'pen-parchment' ? 0.62 : 0.45)
    ctx.lineWidth = Math.max(px * 2.1, hd * 0.09)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.stroke()
  }

  // Soft recess shadow
  ctx.beginPath()
  for (let i = 0; i < main.length; i++) {
    const [x, y] = main[i]
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.strokeStyle = rgba(crackColor, styleId === 'medieval-illustrated' ? 0.42 : 0.28)
  ctx.lineWidth = Math.max(px * 3.4, hd * 0.14)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.stroke()

  // Branching hairline cracks
  const branchCount = 4 + Math.floor(rng() * 3)
  ctx.strokeStyle = rgba(crackColor, 0.82)
  for (let b = 0; b < branchCount; b++) {
    const idx = 1 + Math.floor(rng() * (main.length - 2))
    const origin = main[idx]
    const side = b % 2 === 0 ? -1 : 1
    let bx = origin[0]
    let by = origin[1]
    ctx.beginPath()
    ctx.moveTo(bx, by)
    const steps = 2 + Math.floor(rng() * 2)
    for (let s = 1; s <= steps; s++) {
      bx += (rng() - 0.35) * hw * 0.28
      by += side * (0.22 + rng() * 0.26) * hd
      ctx.lineTo(bx, Math.max(-hd * 0.96, Math.min(hd * 0.96, by)))
    }
    ctx.lineWidth = Math.max(px * 0.85, hd * 0.04)
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.stroke()
  }

  // Sharp primary fissure stroke
  ctx.beginPath()
  for (let i = 0; i < main.length; i++) {
    const [x, y] = main[i]
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.strokeStyle = rgba(crackColor, 0.94)
  ctx.lineWidth = Math.max(px * 1.45, hd * 0.065)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.stroke()

  // Tiny chipped stone shard near center
  const shardOrigin = main[Math.floor(main.length / 2)]
  const sr = Math.min(hw, hd) * 0.14
  tracePolygon(ctx, [
    [shardOrigin[0] - sr * 0.6, shardOrigin[1] + sr * 0.4],
    [shardOrigin[0] + sr * 0.5, shardOrigin[1] + sr * 0.7],
    [shardOrigin[0] + sr * 0.2, shardOrigin[1] + sr * 1.45],
  ])
  ctx.fillStyle = rgba(crackColor, 0.55)
  ctx.fill()
}

function drawArcaneCircle(
  ctx: Context,
  hw: number,
  hd: number,
  styleId: CartographyStyleId,
  tint: string | undefined,
  px: number,
  rng: Rng,
): void {
  const defaultColor =
    styleId === 'pen-parchment' ? '#2c6882'
      : styleId === 'cartoon-storybook' ? '#7a48c8'
        : styleId === 'line-art' ? '#262420'
          : '#d6a038'
  const accent = tint ?? defaultColor
  const glow = lightenHex(accent, 0.35)
  const ink = styleId === 'line-art' ? '#1e1e1e' : darkenHex(accent, 0.42)
  const r = Math.min(hw, hd) * 0.94
  const rxScale = hw / Math.max(1, Math.min(hw, hd))
  const ryScale = hd / Math.max(1, Math.min(hw, hd))

  ctx.save()
  ctx.scale(rxScale * 0.95 + 0.05, ryScale * 0.95 + 0.05)

  // Luminous aura wash
  if (styleId !== 'line-art') {
    const aura = ctx.createRadialGradient(0, 0, r * 0.05, 0, 0, r * 1.06)
    aura.addColorStop(0, rgba(glow, styleId === 'pen-parchment' ? 0.22 : 0.30))
    aura.addColorStop(0.72, rgba(accent, 0.14))
    aura.addColorStop(1, rgba(accent, 0))
    ctx.beginPath()
    ctx.arc(0, 0, r * 1.06, 0, TAU)
    ctx.fillStyle = aura
    ctx.fill()
  }

  // Dark under-stroke helper for legibility on both parchment and stone
  const strokeDual = (drawPath: () => void, width: number) => {
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    if (styleId !== 'line-art') {
      drawPath()
      ctx.strokeStyle = rgba(ink, 0.48)
      ctx.lineWidth = width + px * 1.2
      ctx.stroke()
    }
    drawPath()
    ctx.strokeStyle = rgba(styleId === 'line-art' ? ink : accent, 0.94)
    ctx.lineWidth = width
    ctx.stroke()
  }

  const rOuter = r * 0.92
  const rInner = r * 0.72
  const rCore = r * 0.30
  const lw = Math.max(px * 1.15, r * 0.022)

  // Double concentric runic rings
  strokeDual(() => { ctx.beginPath(); ctx.arc(0, 0, rOuter, 0, TAU) }, lw * 1.2)
  strokeDual(() => { ctx.beginPath(); ctx.arc(0, 0, rInner, 0, TAU) }, lw * 0.95)
  strokeDual(() => { ctx.beginPath(); ctx.arc(0, 0, rCore, 0, TAU) }, lw * 0.75)

  // Inscribed hexagram (two triangles) or pentagram star
  const useHexagram = rng() > 0.42
  const starPts: Pt[] = []
  if (useHexagram) {
    for (let t = 0; t < 2; t++) {
      const offset = t * (Math.PI / 3) - Math.PI / 2
      const tri: Pt[] = [0, 1, 2].map(k => {
        const a = offset + (k * TAU) / 3
        const p: Pt = [Math.cos(a) * rInner, Math.sin(a) * rInner]
        starPts.push(p)
        return p
      })
      strokeDual(() => tracePolygon(ctx, tri, true), lw * 0.85)
    }
  } else {
    const start = -Math.PI / 2
    const seq = [0, 2, 4, 1, 3]
    const poly: Pt[] = seq.map(k => {
      const a = start + (k * TAU) / 5
      return [Math.cos(a) * rInner, Math.sin(a) * rInner]
    })
    for (let k = 0; k < 5; k++) {
      const a = start + (k * TAU) / 5
      starPts.push([Math.cos(a) * rInner, Math.sin(a) * rInner])
    }
    strokeDual(() => tracePolygon(ctx, poly, true), lw * 0.88)
  }

  // Procedural arcane rune ticks around the ring band
  const runeCount = 12
  const runeR = (rOuter + rInner) * 0.5
  const runeH = (rOuter - rInner) * 0.56
  ctx.strokeStyle = rgba(styleId === 'line-art' ? ink : lightenHex(accent, 0.25), 0.92)
  ctx.lineWidth = Math.max(px * 0.9, r * 0.017)
  for (let i = 0; i < runeCount; i++) {
    const a = (i / runeCount) * TAU
    ctx.save()
    ctx.rotate(a)
    ctx.translate(runeR, 0)
    const motif = Math.floor(rng() * 4)
    ctx.beginPath()
    if (motif === 0) {
      ctx.moveTo(-runeH * 0.42, 0)
      ctx.lineTo(runeH * 0.42, 0)
      ctx.moveTo(0, -runeH * 0.36)
      ctx.lineTo(runeH * 0.36, runeH * 0.28)
    } else if (motif === 1) {
      ctx.moveTo(-runeH * 0.34, -runeH * 0.32)
      ctx.lineTo(runeH * 0.34, 0)
      ctx.lineTo(-runeH * 0.34, runeH * 0.32)
    } else if (motif === 2) {
      ctx.moveTo(-runeH * 0.38, -runeH * 0.28)
      ctx.lineTo(-runeH * 0.38, runeH * 0.28)
      ctx.moveTo(runeH * 0.38, -runeH * 0.28)
      ctx.lineTo(runeH * 0.38, runeH * 0.28)
      ctx.moveTo(-runeH * 0.38, 0)
      ctx.lineTo(runeH * 0.38, 0)
    } else {
      ctx.moveTo(0, -runeH * 0.38)
      ctx.lineTo(runeH * 0.32, 0)
      ctx.lineTo(0, runeH * 0.38)
      ctx.lineTo(-runeH * 0.32, 0)
      ctx.closePath()
    }
    ctx.stroke()
    ctx.restore()
  }

  // Anchor nodes at star vertices
  for (const [vx, vy] of starPts) {
    ctx.beginPath()
    ctx.arc(vx, vy, Math.max(px * 1.4, r * 0.032), 0, TAU)
    ctx.fillStyle = styleId === 'line-art' ? '#f5f2ea' : glow
    ctx.fill()
    ctx.strokeStyle = rgba(ink, 0.85)
    ctx.lineWidth = px * 0.75
    ctx.stroke()
  }

  ctx.restore()
}

function drawWovenRug(
  ctx: Context,
  hw: number,
  hd: number,
  styleId: CartographyStyleId,
  tint: string | undefined,
  px: number,
  rng: Rng,
): void {
  const defaultFabric =
    styleId === 'pen-parchment' ? '#8c3b34'
      : styleId === 'cartoon-storybook' ? '#9e4770'
        : styleId === 'line-art' ? '#d4cfc4'
          : '#7d2830'
  const fabric = tint ?? defaultFabric
  const deep = darkenHex(fabric, styleId === 'line-art' ? 0.25 : 0.34)
  const gold = styleId === 'line-art' ? '#635e54' : styleId === 'cartoon-storybook' ? '#f2c86b' : '#cfa04c'
  const cream = styleId === 'line-art' ? '#f2efe7' : '#ebd9b2'
  const ink = inkForStyle(styleId)

  const rugW = hw * 1.72
  const rugH = hd * 1.82
  const rx = -rugW * 0.5
  const ry = -rugH * 0.5

  // Subtle drop shadow
  if (styleId !== 'line-art') {
    ctx.fillStyle = rgba('#18130e', 0.22)
    ctx.fillRect(rx + px * 2.2, ry + px * 2.6, rugW, rugH)
  }

  // Delicate fringe tassels on both short ends
  const tasselLen = Math.max(px * 3.5, hw * 0.12)
  const tasselCount = Math.max(6, Math.min(18, Math.round(rugH / Math.max(px * 4.5, 45))))
  ctx.strokeStyle = rgba(cream, styleId === 'line-art' ? 0.65 : 0.92)
  ctx.lineWidth = Math.max(px * 0.9, 12)
  ctx.lineCap = 'round'
  for (let i = 0; i < tasselCount; i++) {
    const ty = ry + ((i + 0.5) / tasselCount) * rugH
    const jl = (rng() - 0.5) * tasselLen * 0.25
    const jr = (rng() - 0.5) * tasselLen * 0.25
    ctx.beginPath()
    ctx.moveTo(rx, ty)
    ctx.lineTo(rx - tasselLen, ty + jl)
    ctx.moveTo(rx + rugW, ty)
    ctx.lineTo(rx + rugW + tasselLen, ty + jr)
    ctx.stroke()
  }

  // Main tapestry base
  ctx.fillStyle = fabric
  ctx.fillRect(rx, ry, rugW, rugH)

  // Woven weft hatching texture
  ctx.strokeStyle = rgba(deep, styleId === 'line-art' ? 0.22 : 0.24)
  ctx.lineWidth = Math.max(px * 0.6, 8)
  const stepY = Math.max(px * 3.6, rugH / 16)
  ctx.beginPath()
  for (let y = ry + stepY * 0.6; y < ry + rugH; y += stepY) {
    ctx.moveTo(rx + px * 1.5, y)
    ctx.lineTo(rx + rugW - px * 1.5, y)
  }
  ctx.stroke()

  // Braided gold inner border frame
  const inset1 = Math.min(rugW, rugH) * 0.10
  ctx.strokeStyle = gold
  ctx.lineWidth = Math.max(px * 1.8, Math.min(rugW, rugH) * 0.045)
  ctx.strokeRect(rx + inset1, ry + inset1, rugW - inset1 * 2, rugH - inset1 * 2)

  // Braided diagonal tick pattern along the gold border
  const inset2 = inset1 * 1.55
  ctx.strokeStyle = rgba(cream, 0.85)
  ctx.lineWidth = Math.max(px * 0.8, Math.min(rugW, rugH) * 0.014)
  ctx.strokeRect(rx + inset2, ry + inset2, rugW - inset2 * 2, rugH - inset2 * 2)

  // Corner spandrel ornaments
  const cs = Math.min(rugW, rugH) * 0.16
  ctx.fillStyle = deep
  const corners: Pt[] = [
    [rx + inset2, ry + inset2],
    [rx + rugW - inset2, ry + inset2],
    [rx + rugW - inset2, ry + rugH - inset2],
    [rx + inset2, ry + rugH - inset2],
  ]
  for (let c = 0; c < 4; c++) {
    const [cx, cy] = corners[c]
    const sx = c === 0 || c === 3 ? 1 : -1
    const sy = c < 2 ? 1 : -1
    tracePolygon(ctx, [[cx, cy], [cx + sx * cs, cy], [cx, cy + sy * cs]])
    ctx.fill()
    ctx.strokeStyle = rgba(gold, 0.8)
    ctx.lineWidth = Math.max(px * 0.7, 6)
    ctx.stroke()
  }

  // Central diamond medallion motif
  const mw = rugW * 0.24
  const mh = rugH * 0.28
  tracePolygon(ctx, [[0, -mh], [mw, 0], [0, mh], [-mw, 0]])
  ctx.fillStyle = deep
  ctx.fill()
  ctx.strokeStyle = gold
  ctx.lineWidth = Math.max(px * 1.35, Math.min(rugW, rugH) * 0.025)
  ctx.stroke()

  tracePolygon(ctx, [[0, -mh * 0.56], [mw * 0.56, 0], [0, mh * 0.56], [-mw * 0.56, 0]])
  ctx.fillStyle = cream
  ctx.fill()
  ctx.beginPath()
  ctx.arc(0, 0, Math.min(mw, mh) * 0.22, 0, TAU)
  ctx.fillStyle = gold
  ctx.fill()

  // Outer stitched ink border
  ctx.strokeStyle = rgba(ink, styleId === 'cartoon-storybook' ? 0.95 : 0.76)
  ctx.lineWidth = px * (styleId === 'cartoon-storybook' ? 1.5 : 1.05)
  ctx.strokeRect(rx, ry, rugW, rugH)
}

function drawFootprints(
  ctx: Context,
  hw: number,
  hd: number,
  styleId: CartographyStyleId,
  tint: string | undefined,
  px: number,
  rng: Rng,
): void {
  const defaultColor =
    styleId === 'pen-parchment' ? '#5e4b34'
      : styleId === 'cartoon-storybook' ? '#705848'
        : styleId === 'line-art' ? '#4a4742'
          : '#4e3f2d'
  const mud = tint ?? defaultColor
  const stepCount = Math.max(4, Math.min(12, Math.round((hw * 2) / Math.max(hd * 1.15, 220))))
  const soleLen = Math.min(hd * 0.42, (hw * 1.9) / stepCount * 0.62)
  const soleW = soleLen * 0.42

  for (let i = 0; i < stepCount; i++) {
    const t = stepCount === 1 ? 0.5 : i / (stepCount - 1)
    const side = i % 2 === 0 ? -1 : 1
    const fx = -hw * 0.86 + t * hw * 1.72 + (rng() - 0.5) * soleLen * 0.14
    const fy = side * hd * 0.40 + (rng() - 0.5) * hd * 0.08
    const rot = side * 0.14 + (rng() - 0.5) * 0.08
    const fade = 0.55 + Math.sin(t * Math.PI * 0.85 + 0.25) * 0.35

    ctx.save()
    ctx.translate(fx, fy)
    ctx.rotate(rot)

    // Dusty / muddy outer smudge
    if (styleId !== 'line-art') {
      ctx.beginPath()
      ctx.ellipse(0, 0, soleLen * 0.64, soleW * 0.78, 0, 0, TAU)
      ctx.fillStyle = rgba(lightenHex(mud, 0.24), fade * 0.24)
      ctx.fill()
    }

    // Boot forefoot / toe pad
    ctx.beginPath()
    ctx.ellipse(soleLen * 0.20, 0, soleLen * 0.34, soleW * 0.50, 0, 0, TAU)
    ctx.fillStyle = rgba(mud, fade * (styleId === 'line-art' ? 0.55 : 0.78))
    ctx.fill()

    // Separate heel pad
    ctx.beginPath()
    ctx.ellipse(-soleLen * 0.30, 0, soleLen * 0.20, soleW * 0.42, 0, 0, TAU)
    ctx.fillStyle = rgba(darkenHex(mud, 0.16), fade * (styleId === 'line-art' ? 0.6 : 0.82))
    ctx.fill()

    if (styleId === 'cartoon-storybook' || styleId === 'line-art') {
      ctx.strokeStyle = rgba(inkForStyle(styleId), 0.72)
      ctx.lineWidth = px * 0.85
      ctx.stroke()
    }

    ctx.restore()
  }
}

function drawWagonRuts(
  ctx: Context,
  hw: number,
  hd: number,
  styleId: CartographyStyleId,
  tint: string | undefined,
  px: number,
  rng: Rng,
): void {
  const defaultColor =
    styleId === 'pen-parchment' ? '#6c563a'
      : styleId === 'cartoon-storybook' ? '#8c6d4d'
        : styleId === 'line-art' ? '#524e48'
          : '#5a4632'
  const mud = tint ?? defaultColor
  const trackHalfSpan = hd * 0.56
  const trackW = Math.max(px * 3.5, hd * 0.24)
  const wavePhase = rng() * TAU
  const segs = 12

  const sampleCurve = (offsetY: number): Pt[] => {
    const pts: Pt[] = []
    for (let i = 0; i <= segs; i++) {
      const t = i / segs
      const x = -hw * 0.96 + t * hw * 1.92
      const sway = Math.sin(t * Math.PI * 1.6 + wavePhase) * hd * 0.12
      pts.push([x, offsetY + sway])
    }
    return pts
  }

  for (const sign of [-1, 1]) {
    const pts = sampleCurve(sign * trackHalfSpan)

    // Outer muddy verge wash
    if (styleId !== 'line-art') {
      ctx.beginPath()
      pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)))
      ctx.strokeStyle = rgba(lightenHex(mud, 0.22), 0.28)
      ctx.lineWidth = trackW * 1.65
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.stroke()
    }

    // Main rut track groove
    ctx.beginPath()
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)))
    ctx.strokeStyle = rgba(mud, styleId === 'line-art' ? 0.42 : 0.62)
    ctx.lineWidth = trackW
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.stroke()

    // Recessed dark wheel edge center
    ctx.beginPath()
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)))
    ctx.strokeStyle = rgba(darkenHex(mud, 0.35), styleId === 'line-art' ? 0.68 : 0.50)
    ctx.lineWidth = trackW * 0.36
    ctx.stroke()

    // Periodic spoke / tread cross-ridges
    ctx.strokeStyle = rgba(darkenHex(mud, 0.28), 0.56)
    ctx.lineWidth = Math.max(px * 0.85, trackW * 0.12)
    for (let i = 1; i < pts.length; i += 2) {
      const [x, y] = pts[i]
      ctx.beginPath()
      ctx.moveTo(x, y - trackW * 0.48)
      ctx.lineTo(x, y + trackW * 0.48)
      ctx.stroke()
    }
  }

  // Scattered gravel flecks flanking the tracks
  ctx.fillStyle = rgba(darkenHex(mud, 0.18), 0.55)
  for (let i = 0; i < 16; i++) {
    const gx = (rng() * 1.84 - 0.92) * hw
    const gy = (rng() * 1.72 - 0.86) * hd
    const gr = Math.max(px * 0.85, Math.min(hw, hd) * (0.02 + rng() * 0.032))
    ctx.beginPath()
    ctx.arc(gx, gy, gr, 0, TAU)
    ctx.fill()
  }
}

function drawRubble(
  ctx: Context,
  hw: number,
  hd: number,
  styleId: CartographyStyleId,
  tint: string | undefined,
  px: number,
  rng: Rng,
): void {
  const defaultStone =
    styleId === 'pen-parchment' ? '#b8ab92'
      : styleId === 'cartoon-storybook' ? '#9e95ac'
        : styleId === 'line-art' ? '#d8d4cc'
          : '#8a8275'
  const stone = tint ?? defaultStone
  const dark = darkenHex(stone, 0.32)
  const light = lightenHex(stone, 0.32)
  const ink = inkForStyle(styleId)

  // Soft mortar dust halo
  if (styleId !== 'line-art') {
    const dustPts = buildOrganicBlob(hw * 0.90, hd * 0.84, 12, 0.36, rng)
    traceSmoothClosed(ctx, dustPts)
    ctx.fillStyle = rgba(lightenHex(stone, 0.18), styleId === 'pen-parchment' ? 0.30 : 0.24)
    ctx.fill()
  }

  // Clustered angular broken stone blocks
  const blockCount = 7
  for (let i = 0; i < blockCount; i++) {
    const a = rng() * TAU
    const d = rng() * 0.48
    const bx = Math.cos(a) * hw * d
    const by = Math.sin(a) * hd * d
    const br = Math.min(hw, hd) * (0.20 + rng() * 0.20)
    const sides = 4 + Math.floor(rng() * 3)
    const poly: Pt[] = []
    for (let s = 0; s < sides; s++) {
      const sa = (s / sides) * TAU + (rng() - 0.5) * 0.45
      const sr = br * (0.68 + rng() * 0.46)
      poly.push([bx + Math.cos(sa) * sr, by + Math.sin(sa) * sr])
    }

    // Directional drop shadow
    if (styleId !== 'line-art') {
      tracePolygon(ctx, poly.map(([x, y]) => [x + px * 1.8, y + px * 2.1] as Pt))
      ctx.fillStyle = rgba('#222836', 0.28)
      ctx.fill()
    }

    // Block body
    tracePolygon(ctx, poly)
    ctx.fillStyle = i % 2 === 0 ? stone : mixHex(stone, dark, 0.18)
    ctx.fill()

    // Upper-left sunlit facet bevel
    if (styleId !== 'line-art') {
      ctx.beginPath()
      ctx.moveTo(poly[0][0], poly[0][1])
      ctx.lineTo(poly[1][0], poly[1][1])
      ctx.lineTo(bx, by)
      ctx.closePath()
      ctx.fillStyle = rgba(light, 0.48)
      ctx.fill()
    }

    tracePolygon(ctx, poly)
    strokeOutlineByStyle(ctx, styleId, ink, px, 0.95)
  }

  // Scattered pebbles
  for (let i = 0; i < 14; i++) {
    const a = rng() * TAU
    const d = 0.25 + rng() * 0.66
    const rx = Math.max(px * 1.3, Math.min(hw, hd) * (0.04 + rng() * 0.06))
    ctx.beginPath()
    ctx.ellipse(Math.cos(a) * hw * d, Math.sin(a) * hd * d, rx, rx * 0.72, rng() * Math.PI, 0, TAU)
    ctx.fillStyle = i % 2 === 0 ? dark : stone
    ctx.fill()
    if (styleId === 'cartoon-storybook' || styleId === 'line-art') {
      ctx.strokeStyle = rgba(ink, 0.7)
      ctx.lineWidth = px * 0.75
      ctx.stroke()
    }
  }
}

function drawOilPuddle(
  ctx: Context,
  hw: number,
  hd: number,
  styleId: CartographyStyleId,
  tint: string | undefined,
  px: number,
  rng: Rng,
): void {
  const base = tint ?? (styleId === 'pen-parchment' ? '#2c2b2e' : styleId === 'line-art' ? '#3d3b38' : '#1b1d26')
  const ink = inkForStyle(styleId)

  // Faint outer seepage ring
  if (styleId !== 'line-art') {
    const outerPts = buildOrganicBlob(hw * 0.92, hd * 0.86, 13, 0.44, rng)
    traceSmoothClosed(ctx, outerPts)
    ctx.fillStyle = rgba(base, 0.18)
    ctx.fill()
  }

  // Main glossy dark slick
  const slickPts = buildOrganicBlob(hw * 0.74, hd * 0.70, 14, 0.50, rng)
  traceSmoothClosed(ctx, slickPts)
  if (styleId === 'line-art') {
    ctx.fillStyle = rgba(base, 0.30)
    ctx.fill()
    strokeOutlineByStyle(ctx, styleId, ink, px, 1.05)
  } else {
    const grad = ctx.createRadialGradient(-hw * 0.12, -hd * 0.10, 0, 0, 0, Math.max(hw, hd) * 0.82)
    grad.addColorStop(0, rgba('#0f1118', 0.94))
    grad.addColorStop(0.65, rgba(base, 0.90))
    grad.addColorStop(1, rgba(lightenHex(base, 0.14), 0.76))
    ctx.fillStyle = grad
    ctx.fill()
    strokeOutlineByStyle(ctx, styleId, '#0d0e14', px, 0.95)
  }

  // Iridescent sheen arcs inside the dark slick
  if (styleId !== 'line-art') {
    const r = Math.min(hw, hd) * 0.48
    ctx.beginPath()
    ctx.arc(0, 0, r, Math.PI * 0.15, Math.PI * 0.85)
    ctx.strokeStyle = rgba('#49b5a6', styleId === 'pen-parchment' ? 0.38 : 0.52)
    ctx.lineWidth = Math.max(px * 1.4, r * 0.16)
    ctx.lineCap = 'round'
    ctx.stroke()

    ctx.beginPath()
    ctx.arc(0, 0, r * 0.72, Math.PI * 0.35, Math.PI * 1.05)
    ctx.strokeStyle = rgba('#8d62bd', styleId === 'pen-parchment' ? 0.30 : 0.44)
    ctx.lineWidth = Math.max(px * 1.1, r * 0.12)
    ctx.stroke()

    // Crisp glossy specular arc
    ctx.beginPath()
    ctx.arc(-hw * 0.10, -hd * 0.08, r * 0.82, Math.PI * 1.12, Math.PI * 1.56)
    ctx.strokeStyle = rgba('#eef6ff', 0.58)
    ctx.lineWidth = Math.max(px * 1.15, r * 0.10)
    ctx.stroke()
  }

  // 2–3 tiny satellite droplets
  for (let i = 0; i < 3; i++) {
    const a = rng() * TAU
    const d = 0.72 + rng() * 0.24
    const dr = Math.max(px * 1.3, Math.min(hw, hd) * (0.06 + rng() * 0.06))
    ctx.beginPath()
    ctx.arc(Math.cos(a) * hw * d, Math.sin(a) * hd * d, dr, 0, TAU)
    ctx.fillStyle = rgba(base, styleId === 'line-art' ? 0.42 : 0.85)
    ctx.fill()
  }
}

function drawChalkSigil(
  ctx: Context,
  hw: number,
  hd: number,
  styleId: CartographyStyleId,
  tint: string | undefined,
  px: number,
  rng: Rng,
): void {
  const defaultChalk =
    styleId === 'pen-parchment' ? '#5e4c36'
      : styleId === 'line-art' ? '#36332e'
        : '#f4efe2'
  const chalk = tint ?? defaultChalk
  const shadow = styleId === 'pen-parchment' || styleId === 'line-art' ? '#faf4e6' : '#1b1714'
  const motif = Math.floor(rng() * 3)
  const r = Math.min(hw, hd) * 0.78
  const lw = Math.max(px * 1.4, r * 0.11)

  const chalkPass = (drawPath: () => void, ox: number, oy: number, alpha: number, color: string) => {
    ctx.save()
    ctx.translate(ox, oy)
    drawPath()
    ctx.strokeStyle = rgba(color, alpha)
    ctx.lineWidth = lw
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.stroke()
    ctx.restore()
  }

  const drawMotif = () => {
    ctx.beginPath()
    if (motif === 0) {
      // Adventurer warning arrow
      ctx.moveTo(-hw * 0.72, 0)
      ctx.lineTo(hw * 0.62, 0)
      ctx.moveTo(hw * 0.24, -hd * 0.42)
      ctx.lineTo(hw * 0.66, 0)
      ctx.lineTo(hw * 0.24, hd * 0.42)
      ctx.moveTo(-hw * 0.36, -hd * 0.24)
      ctx.lineTo(-hw * 0.36, hd * 0.24)
    } else if (motif === 1) {
      // Watching eye glyph
      ctx.moveTo(-hw * 0.76, 0)
      ctx.quadraticCurveTo(0, -hd * 0.68, hw * 0.76, 0)
      ctx.quadraticCurveTo(0, hd * 0.68, -hw * 0.76, 0)
      ctx.moveTo(r * 0.28, 0)
      ctx.arc(0, 0, r * 0.28, 0, TAU)
    } else {
      // Ward cross / danger X inside partial circle
      ctx.moveTo(-hw * 0.56, -hd * 0.56)
      ctx.lineTo(hw * 0.56, hd * 0.56)
      ctx.moveTo(hw * 0.56, -hd * 0.56)
      ctx.lineTo(-hw * 0.56, hd * 0.56)
      ctx.moveTo(r * 0.92, 0)
      ctx.arc(0, 0, r * 0.92, 0, TAU * 0.88)
    }
  }

  // Subtle dusty halo behind chalk so it reads cleanly over any floor
  chalkPass(drawMotif, px * 0.9, px * 1.1, 0.35, shadow)
  // Grainy double chalk strokes
  chalkPass(drawMotif, 0, 0, 0.88, chalk)
  chalkPass(drawMotif, (rng() - 0.5) * px * 1.8, (rng() - 0.5) * px * 1.8, 0.48, chalk)

  // Chalk powder flecks
  ctx.fillStyle = rgba(chalk, 0.55)
  for (let i = 0; i < 12; i++) {
    ctx.beginPath()
    ctx.arc((rng() * 1.7 - 0.85) * hw, (rng() * 1.7 - 0.85) * hd, Math.max(px * 0.55, r * 0.03), 0, TAU)
    ctx.fill()
  }
}

function drawSelectionFrame(ctx: Context, hw: number, hd: number, px: number): void {
  const pad = Math.max(px * 3, 24)
  const stem = Math.max(px * 18, Math.min(hd * 0.65, 360))
  ctx.save()
  ctx.globalAlpha = 1
  ctx.strokeStyle = '#d4a238'
  ctx.lineWidth = Math.max(px * 1.4, 10)
  ctx.setLineDash([Math.max(px * 5, 42), Math.max(px * 3.5, 30)])
  ctx.strokeRect(-hw - pad, -hd - pad, (hw + pad) * 2, (hd + pad) * 2)
  ctx.setLineDash([])
  ctx.beginPath()
  ctx.moveTo(0, -hd - pad)
  ctx.lineTo(0, -hd - pad - stem)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(0, -hd - pad - stem, Math.max(px * 3.6, 26), 0, TAU)
  ctx.fillStyle = '#fff3cf'
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}

const DECAL_PAINTERS: Readonly<Record<
  DecalKind,
  (ctx: Context, hw: number, hd: number, styleId: CartographyStyleId, tint: string | undefined, px: number, rng: Rng) => void
>> = {
  bloodstain: drawBloodstain,
  scorch: drawScorch,
  'floor-crack': drawFloorCrack,
  'arcane-circle': drawArcaneCircle,
  'woven-rug': drawWovenRug,
  footprints: drawFootprints,
  'wagon-ruts': drawWagonRuts,
  rubble: drawRubble,
  'oil-puddle': drawOilPuddle,
  'chalk-sigil': drawChalkSigil,
}

/** Paint a single narrative floor decal in world-mm coordinate space. */
export function drawStoryDecal2D(
  ctx: CanvasRenderingContext2D,
  decal: DecalV2,
  styleId: CartographyStyleId,
  pixel: number,
  selected = false,
): void {
  const w = Math.max(10, decal.widthMm)
  const d = Math.max(10, decal.depthMm)
  const hw = w * 0.5
  const hd = d * 0.5
  const px = safePixel(pixel)
  const opacity = Number.isFinite(decal.opacity) ? Math.max(0.15, Math.min(1, decal.opacity)) : 1
  const rng = seededRng(`${decal.seed}:${decal.id}`)

  ctx.save()
  ctx.translate(decal.positionMm.x, decal.positionMm.y)
  ctx.rotate((decal.rotationDeg * Math.PI) / 180)
  ctx.globalAlpha *= opacity

  const painter = DECAL_PAINTERS[decal.kind]
  if (painter) {
    painter(ctx, hw, hd, styleId, decal.tint, px, rng)
  }

  if (selected) {
    drawSelectionFrame(ctx, hw, hd, px)
  }

  ctx.restore()
}

function isInVisibleBounds(pos: PointMm, radius: number, visible: BoundsMm): boolean {
  return (
    pos.x + radius >= visible.x &&
    pos.x - radius <= visible.x + visible.width &&
    pos.y + radius >= visible.y &&
    pos.y - radius <= visible.y + visible.height
  )
}

/** Paint all visible narrative floor decals in world-mm coordinate space, honoring player privacy masks. */
export function drawStoryDecals2D(
  ctx: CanvasRenderingContext2D,
  view: WorldViewV2,
  styleId: CartographyStyleId,
  visible: BoundsMm,
  pixel: number,
  selectedIds: ReadonlySet<Id>,
): void {
  const decals = view.decals
  if (!decals || decals.length === 0) return
  const isPlayer = view.audience === 'player'
  for (const decal of decals) {
    const radius = Math.max(decal.widthMm, decal.depthMm) * 0.75
    if (!isInVisibleBounds(decal.positionMm, radius, visible)) continue
    if (isPlayer && view.privacyMasks.some(mask => pointInResolvedMask(mask, decal.positionMm))) continue
    drawStoryDecal2D(ctx, decal, styleId, pixel, selectedIds.has(decal.id))
  }
}
