import type { BoundsMm } from '@sceneweave/core'
import {
  drawCartographicScaleBar,
  drawDecorativeBorderAndVignette,
  drawOrnateCompassRose,
  drawScrollTitleCartouche,
  getFramePalette,
  MAP_FRAME_STYLES,
  NOTE_PIN_COLORS,
  type MapFrameStyle,
  type PinLegendEntry,
} from './cartography-frame.js'

export { MAP_FRAME_STYLES, type MapFrameStyle, type PinLegendEntry }

const MAX_CANVAS_SIDE = 8192
const MAX_CANVAS_PIXELS = 32_000_000
const MM_PER_FOOT = 304.8

export interface MapImageLayout {
  frame: boolean
  frameStyle?: MapFrameStyle
  title: string
  subtitle?: string
  north: boolean
  scale: boolean
  legend: readonly string[]
  pinLegend?: readonly PinLegendEntry[]
  gridSizeMm?: number
  gridUnit?: 'm' | 'ft' | 'cell'
  vignette?: boolean
}

export function encodeMapImage(canvas: HTMLCanvasElement, format: 'png' | 'webp'): Promise<Blob> {
  const type = `image/${format}`
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob?.type === type) resolve(blob)
    else reject(new Error(format === 'webp' ? '浏览器无法编码 WebP，请保存 PNG。' : '无法编码 PNG，请降低分辨率。'))
  }, type, 0.94))
}

function niceNumber(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1
  const power = Math.pow(10, Math.floor(Math.log10(value)))
  return (value >= 5 * power ? 5 : value >= 2 * power ? 2 : 1) * power
}

function scaleText(mm: number): string {
  if (mm >= 1_000_000) return `${mm / 1_000_000} km`
  if (mm >= 1000) return `${mm / 1000} m`
  if (mm >= 10) return `${mm / 10} cm`
  return `${mm} mm`
}

function formatGridCount(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1)
}

function computeScaleSpec(
  targetMm: number,
  gridSizeMm?: number,
  gridUnit?: 'm' | 'ft' | 'cell',
): { distanceMm: number; label: string; subLabel?: string } {
  if (gridUnit === 'ft') {
    const feet = niceNumber(targetMm / MM_PER_FOOT)
    const distanceMm = feet * MM_PER_FOOT
    const subLabel = gridSizeMm && gridSizeMm > 0 ? `${formatGridCount(distanceMm / gridSizeMm)} 格` : undefined
    return { distanceMm, label: `${feet} ft`, subLabel }
  }
  if (gridUnit === 'cell' && gridSizeMm && gridSizeMm > 0) {
    const cells = niceNumber(targetMm / gridSizeMm)
    const distanceMm = cells * gridSizeMm
    return { distanceMm, label: `${cells} 格`, subLabel: scaleText(distanceMm) }
  }
  const distanceMm = niceNumber(targetMm)
  const subLabel = gridSizeMm && gridSizeMm > 0 ? `${formatGridCount(distanceMm / gridSizeMm)} 格` : undefined
  return { distanceMm, label: scaleText(distanceMm), subLabel }
}

type LegendRowItem =
  | { kind: 'pin'; pin: PinLegendEntry }
  | { kind: 'label'; text: string }

function drawPinBadge(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  pin: PinLegendEntry,
  unit: number,
  font: string,
) {
  const colors = NOTE_PIN_COLORS[pin.tone ?? 'crimson']
  ctx.save()
  ctx.fillStyle = colors.fill
  ctx.beginPath()
  ctx.arc(cx, cy, radius, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = colors.ring
  ctx.lineWidth = Math.max(1, 1.3 * unit)
  ctx.stroke()
  if (pin.secret) {
    ctx.setLineDash?.([2 * unit, 2 * unit])
    ctx.strokeStyle = '#342619'
    ctx.lineWidth = Math.max(0.8, unit)
    ctx.beginPath()
    ctx.arc(cx, cy, radius + 1.8 * unit, 0, Math.PI * 2)
    ctx.stroke()
    ctx.setLineDash?.([])
  }
  ctx.fillStyle = colors.text
  ctx.font = `700 ${Math.max(8, radius * 1.15)}px ${font}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(String(pin.pinNumber), cx, cy)
  ctx.restore()
}

export function composeMapImage(map: HTMLCanvasElement, bounds: BoundsMm, layout: MapImageLayout): HTMLCanvasElement {
  const { frame, frameStyle, title, subtitle, north, scale, legend, pinLegend, gridSizeMm, gridUnit, vignette } = layout
  const style: MapFrameStyle = frameStyle ?? (frame ? 'parchment-scroll' : 'none')
  const pins = pinLegend ?? []
  const hasVignette = Boolean(vignette)
  if (style === 'none' && !title && !north && !scale && !legend.length && !pins.length && !hasVignette) return map

  const palette = getFramePalette(style)
  const unit = Math.max(1, Math.max(map.width, map.height) / 1024)
  const margin = Math.ceil((style === 'none' ? 20 : 32) * unit)
  const hasLegend = legend.length > 0 || pins.length > 0
  const hasFooter = north || scale || hasLegend
  const headerHeight = title
    ? Math.ceil((style === 'none' ? (subtitle ? 64 : 52) : (subtitle ? 102 : 82)) * unit)
    : margin
  const mapY = headerHeight
  const compassRadius = 28 * unit
  const guideHeight = north ? 94 * unit : scale ? 52 * unit : 0
  const baseHeight = mapY + map.height + margin + (hasFooter ? margin * 0.6 + guideHeight : 0)

  const legendItems: LegendRowItem[] = [
    ...pins.map(pin => ({ kind: 'pin' as const, pin })),
    ...legend.map(text => ({ kind: 'label' as const, text })),
  ]

  const columnMin = (pins.length ? 236 : 220) * unit
  const legendHeading = 24 * unit
  const legendRow = (pins.length ? 22 : 18) * unit
  let width = Math.max(map.width + 2 * margin, Math.ceil((hasLegend ? 360 : north || scale ? 240 : 190) * unit))
  width = Math.min(MAX_CANVAS_SIDE, width)
  let columns = Math.max(1, Math.floor((width - 2 * margin) / columnMin))
  let shown = 0

  if (legendItems.length) {
    // Widen the page when needed to keep the listing within the bitmap budget.
    for (let count = columns; 2 * margin + count * columnMin <= MAX_CANVAS_SIDE; count++) {
      const candidate = Math.min(MAX_CANVAS_SIDE, Math.max(width, Math.ceil(2 * margin + count * columnMin)))
      const limit = Math.min(MAX_CANVAS_SIDE, Math.floor(MAX_CANVAS_PIXELS / candidate))
      const rows = Math.max(0, Math.floor((limit - baseHeight - legendHeading) / legendRow))
      const capacity = rows * count >= legendItems.length ? legendItems.length : Math.max(0, rows - 1) * count
      if (capacity <= shown) continue
      shown = capacity
      columns = count
      width = candidate
      if (shown === legendItems.length) break
    }
  }

  const mapX = Math.floor((width - map.width) / 2)
  const legendWidth = width - 2 * margin
  const visibleItems = legendItems.slice(0, shown)
  const extra = legendItems.length - visibleItems.length
  const legendRows = Math.ceil(visibleItems.length / columns)
  const legendHeight = legendItems.length ? legendHeading + (legendRows + Number(extra > 0)) * legendRow : 0
  const maxHeight = Math.min(MAX_CANVAS_SIDE, Math.floor(MAX_CANVAS_PIXELS / Math.max(1, width)))
  const height = Math.min(maxHeight, Math.ceil(baseHeight + legendHeight))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法生成图片版面。')

  // Paint the outer border, aged vignette, and corner ornaments around the cutout without touching map pixels.
  drawDecorativeBorderAndVignette(
    ctx,
    width,
    height,
    { x: mapX, y: mapY, w: map.width, h: map.height },
    margin,
    unit,
    style,
    hasVignette,
  )
  ctx.drawImage(map, mapX, mapY)

  ctx.textBaseline = 'middle'
  if (title) {
    drawScrollTitleCartouche(
      ctx,
      width * 0.5,
      mapY * 0.5,
      legendWidth,
      Math.max(36 * unit, mapY - margin * 0.35),
      title,
      subtitle,
      unit,
      style,
    )
  }

  let y = mapY + map.height + margin * 0.6
  if (north) {
    drawOrnateCompassRose(ctx, margin + compassRadius + 6 * unit, y + guideHeight * 0.5, compassRadius, style)
  }
  if (scale) {
    const pixelsPerMm = map.width / Math.max(1, bounds.width)
    const targetMm = Math.min(map.width * 0.68, 160 * unit) / Math.max(1e-9, pixelsPerMm)
    const spec = computeScaleSpec(targetMm, gridSizeMm, gridUnit)
    const lengthPx = Math.max(36 * unit, spec.distanceMm * pixelsPerMm)
    drawCartographicScaleBar(
      ctx,
      width - margin - 6 * unit,
      y + guideHeight * 0.5,
      lengthPx,
      spec.label,
      spec.subLabel,
      unit,
      style,
    )
  }

  if (legendItems.length) {
    y += guideHeight + 6 * unit
    ctx.fillStyle = palette.ink
    ctx.textAlign = 'left'
    ctx.font = `700 ${13 * unit}px ${palette.titleFont}`
    ctx.fillText(pins.length && legend.length ? '图例与遭遇标记' : pins.length ? '遭遇标记' : '图例', margin, y)

    const columnWidth = legendWidth / columns
    const badgeR = 8.5 * unit
    visibleItems.forEach((item, index) => {
      const colX = margin + columnWidth * (index % columns)
      const row = Math.floor(index / columns)
      const rowY = y + legendHeading * 0.85 + row * legendRow
      if (item.kind === 'pin') {
        drawPinBadge(ctx, colX + badgeR + 2 * unit, rowY, badgeR, item.pin, unit, palette.bodyFont)
        ctx.fillStyle = palette.ink
        ctx.font = `${12 * unit}px ${palette.bodyFont}`
        const label = item.pin.secret ? `${item.pin.title}（暗）` : item.pin.title
        ctx.fillText(label, colX + badgeR * 2 + 8 * unit, rowY, Math.max(20, columnWidth - badgeR * 2 - 16 * unit))
      } else {
        ctx.fillStyle = palette.ink
        ctx.font = `${12 * unit}px ${palette.bodyFont}`
        ctx.fillText(item.text, colX, rowY, Math.max(20, columnWidth - 8 * unit))
      }
    })
    if (extra > 0) {
      ctx.fillStyle = palette.inkSoft
      ctx.font = `italic ${11.5 * unit}px ${palette.bodyFont}`
      ctx.fillText(`另有 ${extra} 处`, margin, y + legendHeading * 0.85 + legendRows * legendRow)
    }
  }

  return canvas
}
