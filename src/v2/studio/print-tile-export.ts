import { strToU8, zipSync } from 'fflate'
import type { BoundsMm } from '@sceneweave/core'

export type VttGridPresetId = 'custom' | 'roll20' | 'foundry' | 'hd-vtt'

export const VTT_GRID_PRESETS: readonly {
  readonly id: VttGridPresetId
  readonly label: string
  readonly pxPerGrid: number | null
  readonly description: string
}[] = Object.freeze([
  Object.freeze({
    id: 'custom',
    label: '自定义长边',
    pxPerGrid: null,
    description: '手动指定导出图片的长边像素数。',
  }),
  Object.freeze({
    id: 'roll20',
    label: 'Roll20 (70 px/格)',
    pxPerGrid: 70,
    description: '适配 Roll20 默认 70 px/格，兼顾体积与线上加载速度。',
  }),
  Object.freeze({
    id: 'foundry',
    label: 'Foundry VTT (140 px/格)',
    pxPerGrid: 140,
    description: '适配 Foundry VTT 高清标准，缩放至桌面近景依然锐利。',
  }),
  Object.freeze({
    id: 'hd-vtt',
    label: '高清 VTT (200 px/格)',
    pxPerGrid: 200,
    description: '高精细节输出，适合超清大屏或印刷级二次裁切。',
  }),
])

export function computeVttPixelBudget(
  boundsMm: BoundsMm,
  gridSizeMm: number,
  pxPerGrid: number,
  maxSidePx = 8192,
  maxPixels = 32_000_000,
): { widthPx: number; heightPx: number; pixelPerMeter: number; clamped: boolean; effectivePxPerGrid: number } {
  if (
    !Number.isFinite(boundsMm.width) || boundsMm.width <= 0 ||
    !Number.isFinite(boundsMm.height) || boundsMm.height <= 0 ||
    !Number.isFinite(gridSizeMm) || gridSizeMm <= 0 ||
    !Number.isFinite(pxPerGrid) || pxPerGrid <= 0 ||
    !Number.isFinite(maxSidePx) || maxSidePx < 1 ||
    !Number.isFinite(maxPixels) || maxPixels < 1
  ) {
    throw new RangeError('VTT 分辨率计算需要有效的地图范围、网格大小与像素预算。')
  }

  const rawWidth = (boundsMm.width / gridSizeMm) * pxPerGrid
  const rawHeight = (boundsMm.height / gridSizeMm) * pxPerGrid
  let scale = 1
  if (rawWidth > maxSidePx || rawHeight > maxSidePx) {
    scale = Math.min(scale, maxSidePx / rawWidth, maxSidePx / rawHeight)
  }
  if ((rawWidth * scale) * (rawHeight * scale) > maxPixels) {
    scale = Math.min(scale, Math.sqrt(maxPixels / (rawWidth * rawHeight)))
  }

  const clamped = scale < 1 - 1e-9
  let widthPx = Math.max(1, Math.min(Math.floor(maxSidePx), Math.round(rawWidth * scale)))
  let heightPx = Math.max(1, Math.min(Math.floor(maxSidePx), Math.round(rawHeight * scale)))
  while (widthPx * heightPx > maxPixels && (widthPx > 1 || heightPx > 1)) {
    if (widthPx >= heightPx && widthPx > 1) widthPx--
    else if (heightPx > 1) heightPx--
  }

  const pixelPerMeter = (widthPx / boundsMm.width) * 1000
  const effectivePxPerGrid = Math.min(
    (widthPx / boundsMm.width) * gridSizeMm,
    (heightPx / boundsMm.height) * gridSizeMm,
  )

  return { widthPx, heightPx, pixelPerMeter, clamped, effectivePxPerGrid }
}

export type PrintPaperId = 'a4' | 'a3' | 'letter'
export type PrintOrientation = 'portrait' | 'landscape'

export const PRINT_PAPER_PRESETS: readonly {
  readonly id: PrintPaperId
  readonly label: string
  readonly widthMm: number
  readonly heightMm: number
}[] = Object.freeze([
  Object.freeze({ id: 'a4', label: 'A4 (210 × 297 mm)', widthMm: 210, heightMm: 297 }),
  Object.freeze({ id: 'a3', label: 'A3 (297 × 420 mm)', widthMm: 297, heightMm: 420 }),
  Object.freeze({ id: 'letter', label: 'Letter (215.9 × 279.4 mm)', widthMm: 215.9, heightMm: 279.4 }),
])

export interface PrintTileSpec {
  col: number
  row: number
  code: string
  boundsMm: BoundsMm
}

export interface PrintTilePlan {
  paper: PrintPaperId
  orientation: PrintOrientation
  cols: number
  rows: number
  totalPages: number
  paperWidthMm: number
  paperHeightMm: number
  marginMm: number
  overlapMm: number
  printableWidthMm: number
  printableHeightMm: number
  inchPerGrid: number
  worldScaleMmPerPaperMm: number
  tiles: PrintTileSpec[]
}

const MAX_PRINT_TILES = 64
const MM_PER_INCH = 25.4

function rowIndexToLetters(rowIndex: number): string {
  let n = rowIndex
  let out = ''
  do {
    out = String.fromCharCode(65 + (n % 26)) + out
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return out
}

export function planPrintTiles(
  boundsMm: BoundsMm,
  gridSizeMm: number,
  options: {
    paper: PrintPaperId
    orientation: PrintOrientation
    marginMm?: number
    overlapMm?: number
    inchPerGrid?: number
  },
): PrintTilePlan {
  const preset = PRINT_PAPER_PRESETS.find(item => item.id === options.paper)
  if (!preset) throw new RangeError(`不支持的纸张规格：${String(options.paper)}`)

  const marginMm = options.marginMm ?? 8
  const overlapMm = options.overlapMm ?? 6
  const inchPerGrid = options.inchPerGrid ?? 1

  if (
    !Number.isFinite(boundsMm.x) || !Number.isFinite(boundsMm.y) ||
    !Number.isFinite(boundsMm.width) || boundsMm.width <= 0 ||
    !Number.isFinite(boundsMm.height) || boundsMm.height <= 0 ||
    !Number.isFinite(gridSizeMm) || gridSizeMm <= 0 ||
    !Number.isFinite(marginMm) || marginMm < 0 ||
    !Number.isFinite(overlapMm) || overlapMm < 0 ||
    !Number.isFinite(inchPerGrid) || inchPerGrid <= 0
  ) {
    throw new RangeError('打印拼页参数无效，请检查地图范围、格距、页边距与重叠区。')
  }

  const paperWidthMm = options.orientation === 'landscape' ? preset.heightMm : preset.widthMm
  const paperHeightMm = options.orientation === 'landscape' ? preset.widthMm : preset.heightMm
  const printableWidthMm = paperWidthMm - marginMm * 2
  const printableHeightMm = paperHeightMm - marginMm * 2

  if (printableWidthMm <= overlapMm || printableHeightMm <= overlapMm) {
    throw new RangeError('页边距与重叠区过大，导致有效打印区域不足。')
  }

  const worldScaleMmPerPaperMm = gridSizeMm / (MM_PER_INCH * inchPerGrid)
  const tileWorldW = printableWidthMm * worldScaleMmPerPaperMm
  const tileWorldH = printableHeightMm * worldScaleMmPerPaperMm
  const stepWorldW = (printableWidthMm - overlapMm) * worldScaleMmPerPaperMm
  const stepWorldH = (printableHeightMm - overlapMm) * worldScaleMmPerPaperMm

  const cols = boundsMm.width <= tileWorldW + 1e-6
    ? 1
    : 1 + Math.ceil((boundsMm.width - tileWorldW - 1e-6) / stepWorldW)
  const rows = boundsMm.height <= tileWorldH + 1e-6
    ? 1
    : 1 + Math.ceil((boundsMm.height - tileWorldH - 1e-6) / stepWorldH)

  const tiles: PrintTileSpec[] = []
  for (let row = 0; row < rows; row++) {
    const rowLetter = rowIndexToLetters(row)
    for (let col = 0; col < cols; col++) {
      tiles.push({
        col,
        row,
        code: `${rowLetter}${col + 1}`,
        boundsMm: {
          x: Math.round(boundsMm.x + col * stepWorldW),
          y: Math.round(boundsMm.y + row * stepWorldH),
          width: Math.round(tileWorldW),
          height: Math.round(tileWorldH),
        },
      })
    }
  }

  return {
    paper: options.paper,
    orientation: options.orientation,
    cols,
    rows,
    totalPages: cols * rows,
    paperWidthMm,
    paperHeightMm,
    marginMm,
    overlapMm,
    printableWidthMm,
    printableHeightMm,
    inchPerGrid,
    worldScaleMmPerPaperMm,
    tiles,
  }
}

function assertTileCountSafe(plan: PrintTilePlan): void {
  if (plan.totalPages > MAX_PRINT_TILES) {
    throw new Error(
      `拼页总数共 ${plan.totalPages} 页，超出单次导出上限（${MAX_PRINT_TILES} 页）。请改用 A3 纸张、横向排版、调整比例或缩小导出范围。`,
    )
  }
}

function paperMmToPx(mm: number, dpi: number): number {
  return Math.max(1, Math.round((mm / MM_PER_INCH) * dpi))
}

function drawCropMarks(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  markLen: number,
  gap: number,
  strokeWidth: number,
): void {
  ctx.save()
  ctx.strokeStyle = '#1f1b16'
  ctx.lineWidth = strokeWidth
  ctx.beginPath()
  // Top-left
  ctx.moveTo(x - gap - markLen, y)
  ctx.lineTo(x - gap, y)
  ctx.moveTo(x, y - gap - markLen)
  ctx.lineTo(x, y - gap)
  // Top-right
  ctx.moveTo(x + w + gap, y)
  ctx.lineTo(x + w + gap + markLen, y)
  ctx.moveTo(x + w, y - gap - markLen)
  ctx.lineTo(x + w, y - gap)
  // Bottom-left
  ctx.moveTo(x - gap - markLen, y + h)
  ctx.lineTo(x - gap, y + h)
  ctx.moveTo(x, y + h + gap)
  ctx.lineTo(x, y + h + gap + markLen)
  // Bottom-right
  ctx.moveTo(x + w + gap, y + h)
  ctx.lineTo(x + w + gap + markLen, y + h)
  ctx.moveTo(x + w, y + h + gap)
  ctx.lineTo(x + w, y + h + gap + markLen)
  ctx.stroke()
  ctx.restore()
}

function renderTilePageCanvas(
  sourceCanvas: HTMLCanvasElement,
  sourceBoundsMm: BoundsMm,
  plan: PrintTilePlan,
  tile: PrintTileSpec,
  pageIndex: number,
  options: { title: string; gridSizeMm: number },
  dpi: number,
): HTMLCanvasElement {
  const pageW = paperMmToPx(plan.paperWidthMm, dpi)
  const pageH = paperMmToPx(plan.paperHeightMm, dpi)
  const pxPerPaperMm = dpi / MM_PER_INCH
  const marginPx = plan.marginMm * pxPerPaperMm
  const printW = plan.printableWidthMm * pxPerPaperMm
  const printH = plan.printableHeightMm * pxPerPaperMm
  const overlapPx = plan.overlapMm * pxPerPaperMm

  const canvas = document.createElement('canvas')
  canvas.width = pageW
  canvas.height = pageH
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建打印分片画布。')

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, pageW, pageH)

  // Clip to printable area and draw intersecting region from sourceCanvas.
  const srcScaleX = sourceCanvas.width / sourceBoundsMm.width
  const srcScaleY = sourceCanvas.height / sourceBoundsMm.height
  const tileLeft = tile.boundsMm.x
  const tileTop = tile.boundsMm.y
  const tileRight = tileLeft + tile.boundsMm.width
  const tileBottom = tileTop + tile.boundsMm.height

  const srcRight = sourceBoundsMm.x + sourceBoundsMm.width
  const srcBottom = sourceBoundsMm.y + sourceBoundsMm.height
  const clipLeft = Math.max(tileLeft, sourceBoundsMm.x)
  const clipTop = Math.max(tileTop, sourceBoundsMm.y)
  const clipRight = Math.min(tileRight, srcRight)
  const clipBottom = Math.min(tileBottom, srcBottom)

  ctx.save()
  ctx.beginPath()
  ctx.rect(marginPx, marginPx, printW, printH)
  ctx.clip()

  if (clipRight > clipLeft && clipBottom > clipTop) {
    const sx = (clipLeft - sourceBoundsMm.x) * srcScaleX
    const sy = (clipTop - sourceBoundsMm.y) * srcScaleY
    const sw = (clipRight - clipLeft) * srcScaleX
    const sh = (clipBottom - clipTop) * srcScaleY
    const dx = marginPx + ((clipLeft - tileLeft) / tile.boundsMm.width) * printW
    const dy = marginPx + ((clipTop - tileTop) / tile.boundsMm.height) * printH
    const dw = ((clipRight - clipLeft) / tile.boundsMm.width) * printW
    const dh = ((clipBottom - clipTop) / tile.boundsMm.height) * printH
    ctx.drawImage(sourceCanvas, sx, sy, sw, sh, dx, dy, dw, dh)
  }

  // Dashed overlap glue guide along inner seams adjacent to neighboring pages.
  if (overlapPx > 0.5) {
    ctx.save()
    ctx.strokeStyle = 'rgba(130, 92, 42, 0.72)'
    ctx.lineWidth = Math.max(1, 0.25 * pxPerPaperMm)
    ctx.setLineDash([2.2 * pxPerPaperMm, 1.8 * pxPerPaperMm])
    ctx.beginPath()
    if (tile.col > 0) {
      ctx.moveTo(marginPx + overlapPx, marginPx)
      ctx.lineTo(marginPx + overlapPx, marginPx + printH)
    }
    if (tile.col < plan.cols - 1) {
      ctx.moveTo(marginPx + printW - overlapPx, marginPx)
      ctx.lineTo(marginPx + printW - overlapPx, marginPx + printH)
    }
    if (tile.row > 0) {
      ctx.moveTo(marginPx, marginPx + overlapPx)
      ctx.lineTo(marginPx + printW, marginPx + overlapPx)
    }
    if (tile.row < plan.rows - 1) {
      ctx.moveTo(marginPx, marginPx + printH - overlapPx)
      ctx.lineTo(marginPx + printW, marginPx + printH - overlapPx)
    }
    ctx.stroke()
    ctx.restore()
  }
  ctx.restore()

  // Crisp printable frame & corner registration crop marks.
  ctx.strokeStyle = 'rgba(40, 34, 28, 0.35)'
  ctx.lineWidth = Math.max(1, 0.18 * pxPerPaperMm)
  ctx.strokeRect(marginPx, marginPx, printW, printH)

  const markLen = Math.max(4, Math.min(marginPx * 0.65, 4.5 * pxPerPaperMm))
  const markGap = Math.max(1, Math.min(marginPx * 0.2, 1.2 * pxPerPaperMm))
  drawCropMarks(ctx, marginPx, marginPx, printW, printH, markLen, markGap, Math.max(1, 0.25 * pxPerPaperMm))

  // Header & footer metadata inside margins.
  const headerFontPx = Math.max(8, Math.min(marginPx * 0.56, 3.0 * pxPerPaperMm))
  ctx.fillStyle = '#2d261e'
  ctx.font = `600 ${headerFontPx}px sans-serif`
  ctx.textBaseline = 'bottom'
  ctx.textAlign = 'left'
  const headerText = `${options.title} · 页码 ${tile.code} (第 ${pageIndex + 1}/${plan.totalPages} 页)`
  ctx.fillText(headerText, marginPx, Math.max(headerFontPx + 1, marginPx - 1.1 * pxPerPaperMm), printW)

  const footerFontPx = Math.max(7, Math.min(marginPx * 0.48, 2.3 * pxPerPaperMm))
  ctx.fillStyle = '#5f5344'
  ctx.font = `400 ${footerFontPx}px sans-serif`
  ctx.textBaseline = 'top'
  ctx.textAlign = 'left'
  const footerText = `比例：1 英寸 = ${plan.inchPerGrid} 格（${options.gridSizeMm} mm） · 重叠粘边 ${plan.overlapMm} mm · 请按 100% 实际大小打印`
  ctx.fillText(footerText, marginPx, Math.min(pageH - footerFontPx - 1, marginPx + printH + 1.0 * pxPerPaperMm), printW)

  return canvas
}

function renderAssemblyGuideCanvas(
  sourceCanvas: HTMLCanvasElement,
  sourceBoundsMm: BoundsMm,
  plan: PrintTilePlan,
  options: { title: string; gridSizeMm: number },
): HTMLCanvasElement {
  const guideW = 1600
  const guideH = 1200
  const pad = 72
  const headerH = 88
  const footerH = 64

  const canvas = document.createElement('canvas')
  canvas.width = guideW
  canvas.height = guideH
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建拼装示意图画布。')

  ctx.fillStyle = '#faf5ea'
  ctx.fillRect(0, 0, guideW, guideH)

  ctx.fillStyle = '#2d241b'
  ctx.font = '700 28px serif'
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillText(`${options.title} — 打印拼装总览图`, pad, headerH / 2 + 8)

  ctx.fillStyle = '#6b5a45'
  ctx.font = '400 16px sans-serif'
  const paperPreset = PRINT_PAPER_PRESETS.find(p => p.id === plan.paper)
  const orientLabel = plan.orientation === 'landscape' ? '横向' : '纵向'
  ctx.fillText(
    `共 ${plan.rows} 行 × ${plan.cols} 列 = ${plan.totalPages} 页 · ${paperPreset?.label ?? plan.paper} ${orientLabel} · 1 英寸 = ${plan.inchPerGrid} 格`,
    pad,
    headerH - 8,
  )

  // Compute combined world extent covering both sourceBoundsMm and all tile bounds.
  let minX = sourceBoundsMm.x
  let minY = sourceBoundsMm.y
  let maxX = sourceBoundsMm.x + sourceBoundsMm.width
  let maxY = sourceBoundsMm.y + sourceBoundsMm.height
  for (const tile of plan.tiles) {
    minX = Math.min(minX, tile.boundsMm.x)
    minY = Math.min(minY, tile.boundsMm.y)
    maxX = Math.max(maxX, tile.boundsMm.x + tile.boundsMm.width)
    maxY = Math.max(maxY, tile.boundsMm.y + tile.boundsMm.height)
  }

  const availW = guideW - pad * 2
  const availH = guideH - headerH - footerH - pad
  const totalW = Math.max(1, maxX - minX)
  const totalH = Math.max(1, maxY - minY)
  const scale = Math.min(availW / totalW, availH / totalH)
  const offsetX = pad + (availW - totalW * scale) / 2
  const offsetY = headerH + 16 + (availH - totalH * scale) / 2

  const mapX = offsetX + (sourceBoundsMm.x - minX) * scale
  const mapY = offsetY + (sourceBoundsMm.y - minY) * scale
  const mapW = sourceBoundsMm.width * scale
  const mapH = sourceBoundsMm.height * scale

  ctx.fillStyle = '#eee6d6'
  ctx.fillRect(offsetX, offsetY, totalW * scale, totalH * scale)
  ctx.drawImage(sourceCanvas, mapX, mapY, mapW, mapH)

  // Draw numbered page grid overlay.
  for (const tile of plan.tiles) {
    const x = offsetX + (tile.boundsMm.x - minX) * scale
    const y = offsetY + (tile.boundsMm.y - minY) * scale
    const w = tile.boundsMm.width * scale
    const h = tile.boundsMm.height * scale

    ctx.strokeStyle = 'rgba(138, 42, 32, 0.85)'
    ctx.lineWidth = 2
    ctx.strokeRect(x, y, w, h)

    const label = tile.code
    const fontSize = Math.max(14, Math.min(44, Math.min(w, h) * 0.28))
    ctx.font = `700 ${fontSize}px sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const cx = x + w / 2
    const cy = y + h / 2
    ctx.fillStyle = 'rgba(255, 250, 240, 0.82)'
    const badgeW = fontSize * (0.9 + label.length * 0.6)
    const badgeH = fontSize * 1.35
    ctx.fillRect(cx - badgeW / 2, cy - badgeH / 2, badgeW, badgeH)
    ctx.strokeStyle = 'rgba(138, 42, 32, 0.6)'
    ctx.lineWidth = 1.5
    ctx.strokeRect(cx - badgeW / 2, cy - badgeH / 2, badgeW, badgeH)
    ctx.fillStyle = '#7c1f1a'
    ctx.fillText(label, cx, cy)
  }

  ctx.fillStyle = '#5c4c39'
  ctx.font = '400 15px sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(
    '拼装提示：请关闭打印机「缩放以适合页面」，选择 100% 实际大小；沿虚线裁齐并对齐四角裁切标记粘贴。',
    pad,
    guideH - footerH / 2,
  )

  return canvas
}

function encodeCanvasPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async blob => {
      if (!blob) {
        reject(new Error('无法编码打印分片 PNG，请降低 DPI 或缩小导出范围。'))
        return
      }
      const buffer = await blob.arrayBuffer()
      resolve(new Uint8Array(buffer))
    }, 'image/png')
  })
}

function buildReadmeText(plan: PrintTilePlan, options: { title: string; dpi: number; gridSizeMm: number }): string {
  const paperPreset = PRINT_PAPER_PRESETS.find(p => p.id === plan.paper)
  const orientLabel = plan.orientation === 'landscape' ? '横向 (Landscape)' : '纵向 (Portrait)'
  const pageList = plan.tiles.map((tile, idx) => `  ${String(idx + 1).padStart(2, '0')}-${tile.code}.png  (第 ${tile.row + 1} 行，第 ${tile.col + 1} 列)`).join('\n')

  return [
    `${options.title} — 桌游实寸拼页打印包`,
    '========================================',
    '',
    '【打印设置（非常重要）】',
    '1. 在系统或 PDF/图片打印对话框中，务必选择「100% 实际大小」/「不缩放」。',
    '2. 切勿勾选「缩放以适合纸张」或「自动旋转并居中裁剪」。',
    `3. 纸张规格：${paperPreset?.label ?? plan.paper}，方向：${orientLabel}。`,
    `4. 导出分辨率：${options.dpi} DPI。`,
    `5. 战术比例：1 英寸 (25.4 mm) = ${plan.inchPerGrid} 格（原始格距 ${options.gridSizeMm} mm）。`,
    `6. 页边距：${plan.marginMm} mm；相邻页重叠粘边：${plan.overlapMm} mm。`,
    '',
    '【拼装步骤】',
    '1. 先查看 00-assembly-guide.png 了解整体行列排列。',
    '2. 按行（A, B, C...）从左到右（1, 2, 3...）摆放各页。',
    '3. 对照四角黑色裁切标记与棕色虚线重叠参考线，裁去白边后对齐粘贴。',
    '',
    `【页面清单（共 ${plan.rows} 行 × ${plan.cols} 列 = ${plan.totalPages} 页）】`,
    pageList,
    '',
  ].join('\n')
}

export async function buildPrintTilesZip(
  sourceCanvas: HTMLCanvasElement,
  sourceBoundsMm: BoundsMm,
  plan: PrintTilePlan,
  options: { title: string; dpi?: number; gridSizeMm: number },
): Promise<Blob> {
  assertTileCountSafe(plan)
  const dpi = options.dpi ?? 150
  if (!Number.isFinite(dpi) || dpi <= 0) {
    throw new RangeError('导出 DPI 必须为正数。')
  }

  const files: Record<string, Uint8Array> = {}
  const guideCanvas = renderAssemblyGuideCanvas(sourceCanvas, sourceBoundsMm, plan, options)
  files['00-assembly-guide.png'] = await encodeCanvasPngBytes(guideCanvas)

  for (let i = 0; i < plan.tiles.length; i++) {
    const tile = plan.tiles[i]
    const pageCanvas = renderTilePageCanvas(sourceCanvas, sourceBoundsMm, plan, tile, i, options, dpi)
    const fileName = `${String(i + 1).padStart(2, '0')}-${tile.code}.png`
    files[fileName] = await encodeCanvasPngBytes(pageCanvas)
  }

  files['README.txt'] = strToU8(buildReadmeText(plan, { ...options, dpi }))

  const zipped = zipSync(files, { level: 6 })
  const copy = new Uint8Array(zipped.byteLength)
  copy.set(zipped)
  return new Blob([copy], { type: 'application/zip' })
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function openPrintSheetWindow(
  sourceCanvas: HTMLCanvasElement,
  sourceBoundsMm: BoundsMm,
  plan: PrintTilePlan,
  options: { title: string; gridSizeMm: number },
): boolean {
  assertTileCountSafe(plan)
  const popup = window.open('', '_blank')
  if (!popup) return false

  const dpi = 150
  const safeTitle = escapeHtml(options.title)
  const pageImages = plan.tiles.map((tile, i) => {
    const pageCanvas = renderTilePageCanvas(sourceCanvas, sourceBoundsMm, plan, tile, i, options, dpi)
    return {
      code: escapeHtml(tile.code),
      dataUrl: pageCanvas.toDataURL('image/png'),
    }
  })

  const pagesHtml = pageImages
    .map(page => `    <section class="page" aria-label="页码 ${page.code}"><img src="${page.dataUrl}" alt="${safeTitle} ${page.code}" /></section>`)
    .join('\n')

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle} — 拼页打印</title>
  <style>
    @page { size: ${plan.paper} ${plan.orientation}; margin: 0; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 64px 20px 32px;
      background: #e5dfd2;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    .toolbar {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      z-index: 10;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 18px;
      background: #2b241c;
      color: #f6eedf;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.25);
    }
    .toolbar-info { font-size: 13px; line-height: 1.4; }
    .toolbar button {
      appearance: none;
      border: 1px solid #d4b275;
      background: #9c6f2d;
      color: #fffaf0;
      font-size: 13px;
      font-weight: 600;
      padding: 7px 14px;
      border-radius: 6px;
      cursor: pointer;
    }
    .toolbar button:hover { background: #b48238; }
    .page {
      width: ${plan.paperWidthMm}mm;
      height: ${plan.paperHeightMm}mm;
      margin: 0 auto 18px;
      background: #ffffff;
      box-shadow: 0 6px 24px rgba(0, 0, 0, 0.18);
      overflow: hidden;
    }
    .page img {
      display: block;
      width: ${plan.paperWidthMm}mm;
      height: ${plan.paperHeightMm}mm;
    }
    @media print {
      .toolbar { display: none !important; }
      body { padding: 0; background: #ffffff; }
      .page {
        margin: 0;
        box-shadow: none;
        page-break-after: always;
        break-after: page;
      }
      .page:last-of-type {
        page-break-after: auto;
        break-after: auto;
      }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <div class="toolbar-info">
      <strong>${safeTitle}</strong> · 共 ${plan.rows}×${plan.cols} = ${plan.totalPages} 页（${escapeHtml(plan.paper.toUpperCase())} ${plan.orientation === 'landscape' ? '横向' : '纵向'}，1 英寸 = ${plan.inchPerGrid} 格） · 打印时请选择「100% 实际大小」
    </div>
    <button type="button" onclick="window.print()">立即打印 / 另存 PDF</button>
  </div>
${pagesHtml}
</body>
</html>`

  popup.document.open()
  popup.document.write(html)
  popup.document.close()
  return true
}
