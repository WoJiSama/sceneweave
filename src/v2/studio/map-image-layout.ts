import type { BoundsMm } from '@sceneweave/core'

const MAX_CANVAS_SIDE = 8192
const MAX_CANVAS_PIXELS = 32_000_000

export interface MapImageLayout {
  frame: boolean
  title: string
  north: boolean
  scale: boolean
  legend: readonly string[]
}

export function encodeMapImage(canvas: HTMLCanvasElement, format: 'png' | 'webp'): Promise<Blob> {
  const type = `image/${format}`
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob?.type === type) resolve(blob)
    else reject(new Error(format === 'webp' ? '浏览器无法编码 WebP，请保存 PNG。' : '无法编码 PNG，请降低分辨率。'))
  }, type, 0.94))
}

function scaleLength(mm: number) {
  const power = Math.pow(10, Math.floor(Math.log10(mm)))
  return (mm >= 5 * power ? 5 : mm >= 2 * power ? 2 : 1) * power
}

function scaleText(mm: number) {
  if (mm >= 1_000_000) return `${mm / 1_000_000} km`
  if (mm >= 1000) return `${mm / 1000} m`
  if (mm >= 10) return `${mm / 10} cm`
  return `${mm} mm`
}

export function composeMapImage(map: HTMLCanvasElement, bounds: BoundsMm, layout: MapImageLayout): HTMLCanvasElement {
  const { frame, title, north, scale, legend } = layout
  if (!frame && !title && !north && !scale && !legend.length) return map

  const unit = Math.max(1, Math.max(map.width, map.height) / 1024)
  const margin = Math.ceil(20 * unit)
  const hasFooter = north || scale || legend.length > 0
  const mapY = title ? 3 * margin : margin
  const guideHeight = north || scale ? 34 * unit : 0
  const baseHeight = mapY + map.height + margin + (hasFooter ? margin + guideHeight : 0)
  const columnMin = 220 * unit
  const legendHeading = 22 * unit
  const legendRow = 18 * unit
  let width = Math.max(map.width + 2 * margin, Math.ceil((legend.length ? 320 : 190) * unit))
  let columns = Math.max(1, Math.floor((width - 2 * margin) / columnMin))
  let shown = 0
  if (legend.length) {
    // Widen the page when needed to keep the listing within the bitmap budget.
    for (let count = columns; 2 * margin + count * columnMin <= MAX_CANVAS_SIDE; count++) {
      const candidate = Math.max(width, Math.ceil(2 * margin + count * columnMin))
      const limit = Math.min(MAX_CANVAS_SIDE, Math.floor(MAX_CANVAS_PIXELS / candidate))
      const rows = Math.max(0, Math.floor((limit - baseHeight - legendHeading) / legendRow))
      const capacity = rows * count >= legend.length ? legend.length : Math.max(0, rows - 1) * count
      if (capacity <= shown) continue
      shown = capacity
      columns = count
      width = candidate
      if (shown === legend.length) break
    }
  }
  const mapX = Math.floor((width - map.width) / 2)
  const legendWidth = width - 2 * margin
  const visibleLegend = legend.slice(0, shown)
  const extra = legend.length - visibleLegend.length
  const legendRows = Math.ceil(visibleLegend.length / columns)
  const legendHeight = legend.length ? legendHeading + (legendRows + Number(extra > 0)) * legendRow : 0
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = Math.ceil(baseHeight + legendHeight)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法生成图片版面。')

  // Paint the border and the furniture of the page around the original bitmap.
  // The cutout keeps the map's own transparency and opaque privacy masks intact.
  ctx.fillStyle = frame ? '#eee0c0' : '#faf4e7'
  ctx.beginPath()
  ctx.rect(0, 0, canvas.width, canvas.height)
  ctx.rect(mapX, mapY, map.width, map.height)
  ctx.fill('evenodd')
  ctx.drawImage(map, mapX, mapY)
  ctx.strokeStyle = '#806748'
  ctx.lineWidth = unit
  if (frame) {
    ctx.strokeRect(margin / 2, margin / 2, width - margin, canvas.height - margin)
    ctx.strokeRect(mapX - unit, mapY - unit, map.width + 2 * unit, map.height + 2 * unit)
  }

  ctx.fillStyle = '#392e22'
  ctx.textBaseline = 'middle'
  if (title) {
    ctx.font = `600 ${24 * unit}px serif`
    ctx.fillText(title, margin, mapY / 2, legendWidth)
  }

  let y = mapY + map.height + margin
  ctx.font = `600 ${12 * unit}px sans-serif`
  if (north) {
    const x = margin + 10 * unit
    ctx.fillText('N', x - 4 * unit, y)
    ctx.beginPath()
    ctx.moveTo(x, y + 8 * unit)
    ctx.lineTo(x + 6 * unit, y + 24 * unit)
    ctx.lineTo(x, y + 20 * unit)
    ctx.lineTo(x - 6 * unit, y + 24 * unit)
    ctx.fill()
  }
  if (scale) {
    const pixelsPerMm = map.width / bounds.width
    const distance = scaleLength(Math.min(map.width * 0.8, 120 * unit) / pixelsPerMm)
    const length = distance * pixelsPerMm
    const x = width - margin - length
    ctx.textAlign = 'right'
    ctx.fillText(scaleText(distance), width - margin, y)
    ctx.textAlign = 'start'
    const barY = y + 12 * unit
    ctx.fillRect(x, barY, length, 2 * unit)
    ctx.fillRect(x, barY - 3 * unit, unit, 8 * unit)
    ctx.fillRect(x + length - unit, barY - 3 * unit, unit, 8 * unit)
  }

  if (legend.length) {
    y += guideHeight
    ctx.fillText('图例', margin, y)
    ctx.font = `${12 * unit}px sans-serif`
    const columnWidth = legendWidth / columns
    visibleLegend.forEach((entry, index) => {
      const x = margin + columnWidth * (index % columns)
      const row = Math.floor(index / columns)
      ctx.fillText(entry, x, y + (20 + 18 * row) * unit, columnWidth - 8 * unit)
    })
    if (extra) ctx.fillText(`另有 ${extra} 处`, margin, y + (20 + 18 * legendRows) * unit)
  }
  return canvas
}
