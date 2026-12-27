import type { NotePinTone } from '@sceneweave/core'

export type MapFrameStyle = 'none' | 'parchment-scroll' | 'illustrated-folio' | 'storybook-poster'

export const MAP_FRAME_STYLES: readonly {
  readonly id: MapFrameStyle
  readonly label: string
  readonly description: string
}[] = [
  { id: 'none', label: '无装帧（纯图 / VTT 推荐）', description: '纯净导出画面，适合直接导入 VTT 或二次排版' },
  { id: 'parchment-scroll', label: '手绘羊皮纸卷轴', description: '温润做旧羊皮纸边衬、卷轴标题飘带与古典罗盘玫瑰' },
  { id: 'illustrated-folio', label: '中世纪绘本图册', description: '鎏金双线画框、手抄本铭牌与典雅角花装饰' },
  { id: 'storybook-poster', label: '童话手绘海报', description: '圆润暖白海报框、俏皮星叶点缀与绘本粗墨线' },
] as const

export interface PinLegendEntry {
  readonly pinNumber: number
  readonly title: string
  readonly tone?: NotePinTone
  readonly secret?: boolean
}

export interface FramePalette {
  readonly page: string
  readonly pageEdge: string
  readonly plaqueFill: string
  readonly plaqueShade: string
  readonly ink: string
  readonly inkSoft: string
  readonly accent: string
  readonly gold: string
  readonly ivory: string
  readonly shadow: string
  readonly titleFont: string
  readonly bodyFont: string
}

export const NOTE_PIN_COLORS: Record<NotePinTone, { readonly fill: string; readonly ring: string; readonly text: string }> = {
  crimson: { fill: '#9f2e2b', ring: '#d8b473', text: '#fff8ee' },
  amber: { fill: '#b87624', ring: '#f0d28c', text: '#fffaf0' },
  cobalt: { fill: '#2c5b8a', ring: '#c6d8e8', text: '#f6faff' },
  emerald: { fill: '#2f6f52', ring: '#c8dfc8', text: '#f4fbf5' },
  slate: { fill: '#4c525c', ring: '#cfd3d8', text: '#f8f9fa' },
}

export function getFramePalette(style: MapFrameStyle): FramePalette {
  switch (style) {
    case 'parchment-scroll':
      return {
        page: '#ede0c2',
        pageEdge: '#cbb486',
        plaqueFill: '#f5ebd1',
        plaqueShade: '#d9c293',
        ink: '#342619',
        inkSoft: '#6d5439',
        accent: '#8f2d28',
        gold: '#a87d3c',
        ivory: '#faf3e1',
        shadow: 'rgba(52, 38, 25, 0.24)',
        titleFont: 'Georgia, "Noto Serif SC", "Songti SC", serif',
        bodyFont: 'system-ui, "Noto Sans SC", "Microsoft YaHei", sans-serif',
      }
    case 'illustrated-folio':
      return {
        page: '#e5dac3',
        pageEdge: '#b7a17b',
        plaqueFill: '#f1e8d6',
        plaqueShade: '#cbb589',
        ink: '#2b221a',
        inkSoft: '#5f4c38',
        accent: '#7a2f2e',
        gold: '#9c7835',
        ivory: '#fbf5e8',
        shadow: 'rgba(43, 34, 26, 0.26)',
        titleFont: 'Georgia, "Palatino Linotype", "Noto Serif SC", serif',
        bodyFont: 'Georgia, "Noto Serif SC", "Microsoft YaHei", serif',
      }
    case 'storybook-poster':
      return {
        page: '#fbf4e6',
        pageEdge: '#e6d3ad',
        plaqueFill: '#fffaf0',
        plaqueShade: '#ecd7b4',
        ink: '#362d26',
        inkSoft: '#6b5a4d',
        accent: '#c96552',
        gold: '#d49a42',
        ivory: '#ffffff',
        shadow: 'rgba(54, 45, 38, 0.16)',
        titleFont: '"Trebuchet MS", "Noto Sans SC", "Microsoft YaHei", serif',
        bodyFont: 'system-ui, "Noto Sans SC", "Microsoft YaHei", sans-serif',
      }
    case 'none':
    default:
      return {
        page: '#faf4e7',
        pageEdge: '#e5dac3',
        plaqueFill: '#faf4e7',
        plaqueShade: '#e5dac3',
        ink: '#392e22',
        inkSoft: '#6d5c48',
        accent: '#806748',
        gold: '#8f744c',
        ivory: '#fffdf7',
        shadow: 'rgba(57, 46, 34, 0.14)',
        titleFont: 'Georgia, "Noto Serif SC", serif',
        bodyFont: 'system-ui, "Noto Sans SC", sans-serif',
      }
  }
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
) {
  const r = Math.min(radius, w * 0.5, h * 0.5)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function drawFourPointStar(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string) {
  const inner = r * 0.34
  ctx.save()
  ctx.fillStyle = color
  ctx.beginPath()
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4 - Math.PI / 2
    const rad = i % 2 === 0 ? r : inner
    const x = cx + Math.cos(angle) * rad
    const y = cy + Math.sin(angle) * rad
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}

function drawCornerFiligree(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  dirX: number,
  dirY: number,
  size: number,
  unit: number,
  palette: FramePalette,
  style: MapFrameStyle,
) {
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(dirX, dirY)

  if (style === 'storybook-poster') {
    ctx.strokeStyle = palette.ink
    ctx.lineWidth = Math.max(1.2, 1.8 * unit)
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(size * 0.72, 0)
    ctx.quadraticCurveTo(0, 0, 0, size * 0.72)
    ctx.stroke()
    drawFourPointStar(ctx, size * 0.24, size * 0.24, size * 0.19, palette.gold)
  } else {
    // Classic filigree L-bracket with diamond accent
    ctx.strokeStyle = style === 'illustrated-folio' ? palette.gold : palette.inkSoft
    ctx.lineWidth = Math.max(1, 1.4 * unit)
    ctx.beginPath()
    ctx.moveTo(size, 0)
    ctx.lineTo(0, 0)
    ctx.lineTo(0, size)
    ctx.stroke()

    ctx.strokeStyle = palette.ink
    ctx.lineWidth = Math.max(0.8, 0.9 * unit)
    ctx.beginPath()
    ctx.moveTo(size * 0.72, 4 * unit)
    ctx.lineTo(4 * unit, 4 * unit)
    ctx.lineTo(4 * unit, size * 0.72)
    ctx.stroke()

    const d = 4.5 * unit
    ctx.fillStyle = style === 'illustrated-folio' ? palette.accent : palette.gold
    ctx.beginPath()
    ctx.moveTo(d, 0)
    ctx.lineTo(d * 1.8, d)
    ctx.lineTo(d, d * 2)
    ctx.lineTo(0, d)
    ctx.closePath()
    ctx.fill()
  }

  ctx.restore()
}

export function drawOrnateCompassRose(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  style: MapFrameStyle,
): void {
  const palette = getFramePalette(style)
  const ringR = radius * 0.62
  const innerR = radius * 0.48
  const cardinalOuter = radius * 0.74
  const cardinalShoulder = radius * 0.18
  const interOuter = radius * 0.56
  const interShoulder = radius * 0.12
  const line = Math.max(0.8, radius * 0.032)

  ctx.save()

  // Outer subtle paper halo
  ctx.fillStyle = palette.plaqueFill
  ctx.beginPath()
  ctx.arc(cx, cy, ringR, 0, Math.PI * 2)
  ctx.fill()

  // Outer calibrated ring & inner ring
  ctx.strokeStyle = palette.inkSoft
  ctx.lineWidth = line
  ctx.beginPath()
  ctx.arc(cx, cy, ringR, 0, Math.PI * 2)
  ctx.stroke()

  ctx.lineWidth = line * 0.75
  ctx.beginPath()
  ctx.arc(cx, cy, innerR, 0, Math.PI * 2)
  ctx.stroke()

  // 16 calibration ticks around outer ring
  for (let i = 0; i < 16; i++) {
    const angle = (i * Math.PI) / 8 - Math.PI / 2
    const tickIn = i % 4 === 0 ? innerR * 0.9 : i % 2 === 0 ? innerR : (innerR + ringR) * 0.5
    ctx.strokeStyle = i % 4 === 0 ? palette.ink : palette.inkSoft
    ctx.lineWidth = i % 4 === 0 ? line * 1.1 : line * 0.65
    ctx.beginPath()
    ctx.moveTo(cx + Math.cos(angle) * tickIn, cy + Math.sin(angle) * tickIn)
    ctx.lineTo(cx + Math.cos(angle) * ringR, cy + Math.sin(angle) * ringR)
    ctx.stroke()
  }

  // Helper to draw a split light/dark diamond star point
  const drawSplitPoint = (angle: number, len: number, shoulder: number, darkColor: string, lightColor: string) => {
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const px = -sin
    const py = cos
    const tipX = cx + cos * len
    const tipY = cy + sin * len
    const leftX = cx + cos * shoulder * 0.55 + px * shoulder
    const leftY = cy + sin * shoulder * 0.55 + py * shoulder
    const rightX = cx + cos * shoulder * 0.55 - px * shoulder
    const rightY = cy + sin * shoulder * 0.55 - py * shoulder

    // Dark half
    ctx.fillStyle = darkColor
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.lineTo(tipX, tipY)
    ctx.lineTo(leftX, leftY)
    ctx.closePath()
    ctx.fill()

    // Light half
    ctx.fillStyle = lightColor
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.lineTo(tipX, tipY)
    ctx.lineTo(rightX, rightY)
    ctx.closePath()
    ctx.fill()

    // Ink outline
    ctx.strokeStyle = palette.ink
    ctx.lineWidth = line * 0.72
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.lineTo(leftX, leftY)
    ctx.lineTo(tipX, tipY)
    ctx.lineTo(rightX, rightY)
    ctx.closePath()
    ctx.stroke()
  }

  // 4 intercardinal minor points (NE, SE, SW, NW)
  for (let i = 0; i < 4; i++) {
    const angle = -Math.PI / 4 + (i * Math.PI) / 2
    drawSplitPoint(angle, interOuter, interShoulder, palette.inkSoft, palette.plaqueShade)
  }

  // 4 cardinal major points (N, E, S, W)
  const cardinals: { angle: number; label: string; isNorth: boolean }[] = [
    { angle: -Math.PI / 2, label: 'N', isNorth: true },
    { angle: 0, label: 'E', isNorth: false },
    { angle: Math.PI / 2, label: 'S', isNorth: false },
    { angle: Math.PI, label: 'W', isNorth: false },
  ]
  for (const point of cardinals) {
    const dark = point.isNorth ? palette.accent : palette.ink
    const light = point.isNorth ? palette.plaqueFill : palette.ivory
    drawSplitPoint(point.angle, cardinalOuter, cardinalShoulder, dark, light)
  }

  // Center jewel dot
  ctx.fillStyle = palette.gold
  ctx.beginPath()
  ctx.arc(cx, cy, radius * 0.095, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = palette.ink
  ctx.lineWidth = line * 0.7
  ctx.stroke()
  ctx.fillStyle = palette.ivory
  ctx.beginPath()
  ctx.arc(cx - radius * 0.025, cy - radius * 0.025, radius * 0.03, 0, Math.PI * 2)
  ctx.fill()

  // Perimeter serif letters N / E / S / W
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const labelDist = radius * 0.92
  for (const point of cardinals) {
    const lx = cx + Math.cos(point.angle) * labelDist
    const ly = cy + Math.sin(point.angle) * labelDist
    ctx.font = `${point.isNorth ? '700' : '600'} ${Math.max(8, radius * (point.isNorth ? 0.3 : 0.22))}px ${palette.titleFont}`
    ctx.fillStyle = point.isNorth ? palette.accent : palette.ink
    ctx.fillText(point.label, lx, ly)
  }

  ctx.restore()
}

export function drawCartographicScaleBar(
  ctx: CanvasRenderingContext2D,
  rightX: number,
  centerY: number,
  widthPx: number,
  label: string,
  subLabel: string | undefined,
  unit: number,
  style: MapFrameStyle,
): void {
  const palette = getFramePalette(style)
  const barW = Math.max(40 * unit, widthPx)
  const leftX = rightX - barW
  const barH = Math.max(5, 7 * unit)
  const barY = centerY - barH * 0.5
  const segments = 4
  const segW = barW / segments

  ctx.save()

  // Alternating black-and-ivory 4-segment bar
  for (let i = 0; i < segments; i++) {
    ctx.fillStyle = i % 2 === 0 ? palette.ink : palette.ivory
    ctx.fillRect(leftX + i * segW, barY, segW, barH)
  }

  // Outer frame border & vertical tick caps
  ctx.strokeStyle = palette.ink
  ctx.lineWidth = Math.max(1, 1.2 * unit)
  ctx.strokeRect(leftX, barY, barW, barH)

  const tickExtra = 3.5 * unit
  for (let i = 0; i <= segments; i++) {
    const tx = leftX + i * segW
    const isEnd = i === 0 || i === segments || i === segments / 2
    ctx.beginPath()
    ctx.moveTo(tx, barY - (isEnd ? tickExtra : tickExtra * 0.55))
    ctx.lineTo(tx, barY + barH + (isEnd ? tickExtra * 0.6 : 0))
    ctx.stroke()
  }

  // Labels: "0" on the left, distance on the right
  ctx.font = `600 ${Math.max(10, 12 * unit)}px ${palette.bodyFont}`
  ctx.fillStyle = palette.ink
  ctx.textBaseline = 'bottom'
  ctx.textAlign = 'left'
  ctx.fillText('0', leftX, barY - tickExtra - 2 * unit)
  ctx.textAlign = 'right'
  ctx.fillText(label, rightX, barY - tickExtra - 2 * unit)

  if (subLabel) {
    ctx.font = `${Math.max(9, 10.5 * unit)}px ${palette.bodyFont}`
    ctx.fillStyle = palette.inkSoft
    ctx.textBaseline = 'top'
    ctx.textAlign = 'center'
    ctx.fillText(subLabel, leftX + barW * 0.5, barY + barH + tickExtra + 2 * unit)
  }

  ctx.restore()
}

export function drawScrollTitleCartouche(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  maxWidth: number,
  height: number,
  title: string,
  subtitle: string | undefined,
  unit: number,
  style: MapFrameStyle,
): void {
  const palette = getFramePalette(style)
  ctx.save()

  const titleSize = Math.max(14, Math.min(28 * unit, height * (subtitle ? 0.42 : 0.5)))
  const subtitleSize = Math.max(10, titleSize * 0.52)

  ctx.font = `700 ${titleSize}px ${palette.titleFont}`
  const measuredTitle = ctx.measureText(title).width
  let measuredSub = 0
  if (subtitle) {
    ctx.font = `italic ${subtitleSize}px ${palette.titleFont}`
    measuredSub = ctx.measureText(subtitle).width
  }
  const padX = style === 'none' ? 16 * unit : 40 * unit
  const bodyW = Math.min(maxWidth, Math.max(220 * unit, Math.max(measuredTitle, measuredSub) + padX * 2))
  const bodyH = Math.min(height * 0.88, subtitle ? height * 0.86 : height * 0.72)
  const left = centerX - bodyW * 0.5
  const right = centerX + bodyW * 0.5
  const top = centerY - bodyH * 0.5
  const bottom = centerY + bodyH * 0.5

  if (style === 'parchment-scroll') {
    const tailW = Math.min(28 * unit, Math.max(12 * unit, (maxWidth - bodyW) * 0.45))
    const tailDrop = 7 * unit
    const notch = 10 * unit

    // Left & right folded ribbon tails (behind main banner)
    if (tailW > 8 * unit) {
      for (const dir of [-1, 1] as const) {
        const anchorX = dir < 0 ? left : right
        const endX = anchorX + dir * tailW
        ctx.fillStyle = palette.plaqueShade
        ctx.beginPath()
        ctx.moveTo(anchorX, top + tailDrop)
        ctx.lineTo(endX, top + tailDrop)
        ctx.lineTo(endX - dir * notch, centerY + tailDrop * 0.5)
        ctx.lineTo(endX, bottom + tailDrop)
        ctx.lineTo(anchorX - dir * 8 * unit, bottom + tailDrop)
        ctx.closePath()
        ctx.fill()
        ctx.strokeStyle = palette.ink
        ctx.lineWidth = Math.max(1, 1.4 * unit)
        ctx.stroke()

        // Fold shadow triangle under banner edge
        ctx.fillStyle = palette.shadow
        ctx.beginPath()
        ctx.moveTo(anchorX, bottom)
        ctx.lineTo(anchorX - dir * 10 * unit, bottom + tailDrop)
        ctx.lineTo(anchorX, bottom + tailDrop)
        ctx.closePath()
        ctx.fill()
      }
    }

    // Soft drop shadow
    ctx.fillStyle = palette.shadow
    ctx.fillRect(left + 3 * unit, top + 4 * unit, bodyW, bodyH)

    // Main curled parchment banner
    ctx.fillStyle = palette.plaqueFill
    ctx.fillRect(left, top, bodyW, bodyH)

    // Ornate double ink border
    ctx.strokeStyle = palette.ink
    ctx.lineWidth = Math.max(1.2, 1.8 * unit)
    ctx.strokeRect(left, top, bodyW, bodyH)
    ctx.strokeStyle = palette.gold
    ctx.lineWidth = Math.max(0.8, 1 * unit)
    ctx.strokeRect(left + 4 * unit, top + 4 * unit, bodyW - 8 * unit, bodyH - 8 * unit)

    // Left & right scroll end rivets
    ctx.fillStyle = palette.accent
    for (const rx of [left + 12 * unit, right - 12 * unit]) {
      ctx.beginPath()
      ctx.arc(rx, centerY, 2.6 * unit, 0, Math.PI * 2)
      ctx.fill()
    }
  } else if (style === 'illustrated-folio') {
    const cham = Math.min(10 * unit, bodyH * 0.2)
    const tracePlaque = (dx: number, dy: number, inset: number) => {
      const lx = left + inset + dx
      const rx = right - inset + dx
      const ty = top + inset + dy
      const by = bottom - inset + dy
      ctx.beginPath()
      ctx.moveTo(lx + cham, ty)
      ctx.lineTo(rx - cham, ty)
      ctx.lineTo(rx, ty + cham)
      ctx.lineTo(rx, by - cham)
      ctx.lineTo(rx - cham, by)
      ctx.lineTo(lx + cham, by)
      ctx.lineTo(lx, by - cham)
      ctx.lineTo(lx, ty + cham)
      ctx.closePath()
    }

    tracePlaque(2 * unit, 3 * unit, 0)
    ctx.fillStyle = palette.shadow
    ctx.fill()

    tracePlaque(0, 0, 0)
    ctx.fillStyle = palette.plaqueFill
    ctx.fill()
    ctx.strokeStyle = palette.ink
    ctx.lineWidth = Math.max(1.2, 1.8 * unit)
    ctx.stroke()

    tracePlaque(0, 0, 4.5 * unit)
    ctx.strokeStyle = palette.gold
    ctx.lineWidth = Math.max(1, 1.2 * unit)
    ctx.stroke()

    // Corner diamond flourishes flanking text
    for (const fx of [left + 16 * unit, right - 16 * unit]) {
      const dr = 4.2 * unit
      ctx.fillStyle = palette.accent
      ctx.beginPath()
      ctx.moveTo(fx, centerY - dr)
      ctx.lineTo(fx + dr, centerY)
      ctx.lineTo(fx, centerY + dr)
      ctx.lineTo(fx - dr, centerY)
      ctx.closePath()
      ctx.fill()
    }
  } else if (style === 'storybook-poster') {
    const rad = Math.min(18 * unit, bodyH * 0.42)
    traceRoundedRect(ctx, left + 2.5 * unit, top + 3.5 * unit, bodyW, bodyH, rad)
    ctx.fillStyle = palette.shadow
    ctx.fill()

    traceRoundedRect(ctx, left, top, bodyW, bodyH, rad)
    ctx.fillStyle = palette.plaqueFill
    ctx.fill()
    ctx.strokeStyle = palette.ink
    ctx.lineWidth = Math.max(1.6, 2.4 * unit)
    ctx.stroke()

    // Cute star accents flanking the title
    drawFourPointStar(ctx, left + 18 * unit, centerY, 5.5 * unit, palette.gold)
    drawFourPointStar(ctx, right - 18 * unit, centerY, 5.5 * unit, palette.gold)
  }

  // Centered serif title + optional italic subtitle
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const textMaxW = Math.max(40, bodyW - 48 * unit)
  if (subtitle) {
    ctx.font = `700 ${titleSize}px ${palette.titleFont}`
    ctx.fillStyle = palette.ink
    ctx.fillText(title, centerX, centerY - subtitleSize * 0.55, textMaxW)
    ctx.font = `italic ${subtitleSize}px ${palette.titleFont}`
    ctx.fillStyle = palette.inkSoft
    ctx.fillText(subtitle, centerX, centerY + titleSize * 0.56, textMaxW)
  } else {
    ctx.font = `700 ${titleSize}px ${palette.titleFont}`
    ctx.fillStyle = palette.ink
    ctx.fillText(title, centerX, centerY, textMaxW)
  }

  ctx.restore()
}

export function drawDecorativeBorderAndVignette(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  mapRect: { x: number; y: number; w: number; h: number },
  margin: number,
  unit: number,
  style: MapFrameStyle,
  vignette: boolean,
): void {
  const palette = getFramePalette(style)
  ctx.save()

  // Paint the outer page matte using an even-odd cutout so map pixels remain 100% untouched.
  ctx.fillStyle = palette.page
  ctx.beginPath()
  ctx.rect(0, 0, width, height)
  ctx.rect(mapRect.x, mapRect.y, mapRect.w, mapRect.h)
  ctx.fill('evenodd')

  // Subtle aged paper vignette strictly outside the map cutout (clipped to the matte area).
  if (vignette) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, width, height)
    ctx.rect(mapRect.x, mapRect.y, mapRect.w, mapRect.h)
    ctx.clip('evenodd')

    const cx = width * 0.5
    const cy = height * 0.5
    const outerR = Math.hypot(width, height) * 0.54
    const innerR = Math.min(width, height) * 0.34
    const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR)
    grad.addColorStop(0, 'rgba(0, 0, 0, 0)')
    grad.addColorStop(0.7, style === 'storybook-poster' ? 'rgba(182, 146, 98, 0.14)' : 'rgba(112, 82, 48, 0.2)')
    grad.addColorStop(1, style === 'storybook-poster' ? 'rgba(130, 96, 56, 0.28)' : 'rgba(66, 44, 24, 0.42)')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, width, height)
    ctx.restore()
  }

  if (style === 'none') {
    ctx.restore()
    return
  }

  const inset = Math.max(4 * unit, margin * 0.36)
  const innerInset = inset + (style === 'storybook-poster' ? 6 * unit : 5 * unit)

  if (style === 'parchment-scroll') {
    // Torn/aged edge shading band along the outer page border
    ctx.strokeStyle = palette.pageEdge
    ctx.lineWidth = Math.max(4, inset * 0.9)
    ctx.strokeRect(0, 0, width, height)

    // Double hairline ink & gold border
    ctx.strokeStyle = palette.ink
    ctx.lineWidth = Math.max(1.2, 1.6 * unit)
    ctx.strokeRect(inset, inset, width - inset * 2, height - inset * 2)

    ctx.strokeStyle = palette.gold
    ctx.lineWidth = Math.max(0.8, unit)
    ctx.strokeRect(innerInset, innerInset, width - innerInset * 2, height - innerInset * 2)
  } else if (style === 'illustrated-folio') {
    ctx.strokeStyle = palette.ink
    ctx.lineWidth = Math.max(1.6, 2.2 * unit)
    ctx.strokeRect(inset, inset, width - inset * 2, height - inset * 2)

    ctx.strokeStyle = palette.gold
    ctx.lineWidth = Math.max(1, 1.4 * unit)
    ctx.strokeRect(innerInset, innerInset, width - innerInset * 2, height - innerInset * 2)
  } else if (style === 'storybook-poster') {
    const outerR = Math.min(20 * unit, margin * 0.7)
    traceRoundedRect(ctx, inset, inset, width - inset * 2, height - inset * 2, outerR)
    ctx.strokeStyle = palette.ink
    ctx.lineWidth = Math.max(1.8, 2.6 * unit)
    ctx.stroke()

    traceRoundedRect(ctx, innerInset, innerInset, width - innerInset * 2, height - innerInset * 2, Math.max(6, outerR - 4 * unit))
    ctx.strokeStyle = palette.accent
    ctx.lineWidth = Math.max(1, 1.2 * unit)
    ctx.stroke()
  }

  // Crisp frame directly outside the map cutout (zero overlap over map pixels)
  const pad = Math.max(1, unit)
  ctx.strokeStyle = palette.inkSoft
  ctx.lineWidth = pad
  ctx.strokeRect(mapRect.x - pad * 0.5, mapRect.y - pad * 0.5, mapRect.w + pad, mapRect.h + pad)
  ctx.strokeStyle = palette.gold
  ctx.lineWidth = Math.max(0.8, unit * 0.75)
  ctx.strokeRect(mapRect.x - pad * 2.5, mapRect.y - pad * 2.5, mapRect.w + pad * 5, mapRect.h + pad * 5)

  // Corner ornaments
  const cornerSize = Math.min(28 * unit, margin * 0.9)
  const cLeft = innerInset + 2 * unit
  const cRight = width - innerInset - 2 * unit
  const cTop = innerInset + 2 * unit
  const cBottom = height - innerInset - 2 * unit
  drawCornerFiligree(ctx, cLeft, cTop, 1, 1, cornerSize, unit, palette, style)
  drawCornerFiligree(ctx, cRight, cTop, -1, 1, cornerSize, unit, palette, style)
  drawCornerFiligree(ctx, cLeft, cBottom, 1, -1, cornerSize, unit, palette, style)
  drawCornerFiligree(ctx, cRight, cBottom, -1, -1, cornerSize, unit, palette, style)

  ctx.restore()
}
