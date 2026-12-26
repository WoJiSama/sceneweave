import { afterEach, describe, expect, it, vi } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import {
  PRINT_PAPER_PRESETS,
  VTT_GRID_PRESETS,
  buildPrintTilesZip,
  computeVttPixelBudget,
  openPrintSheetWindow,
  planPrintTiles,
} from './print-tile-export.js'

function createMockCanvas(width = 1000, height = 800) {
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    strokeRect: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    drawImage: vi.fn(),
    setLineDash: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textBaseline: 'alphabetic',
    textAlign: 'left',
  }
  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const canvas = {
    width,
    height,
    getContext: vi.fn(() => ctx),
    toBlob: vi.fn((cb: (blob: Blob | null) => void) => {
      cb(new Blob([pngBytes], { type: 'image/png' }))
    }),
    toDataURL: vi.fn(() => 'data:image/png;base64,iVBORw0KGgo='),
  }
  return { canvas: canvas as unknown as HTMLCanvasElement, ctx }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('VTT grid presets & pixel budget', () => {
  it('exposes the locked VTT presets', () => {
    expect(VTT_GRID_PRESETS.map(p => [p.id, p.pxPerGrid])).toEqual([
      ['custom', null],
      ['roll20', 70],
      ['foundry', 140],
      ['hd-vtt', 200],
    ])
  })

  it('computes exact pixel budget without clamping when within limits', () => {
    const budget = computeVttPixelBudget({ x: 0, y: 0, width: 10_000, height: 8_000 }, 1000, 140)
    expect(budget.clamped).toBe(false)
    expect(budget.widthPx).toBe(1400)
    expect(budget.heightPx).toBe(1120)
    expect(budget.pixelPerMeter).toBeCloseTo(140, 6)
    expect(budget.effectivePxPerGrid).toBeCloseTo(140, 6)
  })

  it('clamps proportionally when exceeding maxSidePx or maxPixels', () => {
    const sideClamped = computeVttPixelBudget({ x: 0, y: 0, width: 60_000, height: 30_000 }, 1000, 200, 8192, 32_000_000)
    expect(sideClamped.clamped).toBe(true)
    expect(sideClamped.widthPx).toBeLessThanOrEqual(8192)
    expect(sideClamped.heightPx).toBeLessThanOrEqual(8192)
    expect(sideClamped.widthPx * sideClamped.heightPx).toBeLessThanOrEqual(32_000_000)
    expect(sideClamped.widthPx / sideClamped.heightPx).toBeCloseTo(2, 1)
    expect(sideClamped.effectivePxPerGrid).toBeLessThan(200)

    const areaClamped = computeVttPixelBudget({ x: 0, y: 0, width: 40_000, height: 40_000 }, 1000, 200, 8192, 16_000_000)
    expect(areaClamped.clamped).toBe(true)
    expect(areaClamped.widthPx * areaClamped.heightPx).toBeLessThanOrEqual(16_000_000)
    expect(areaClamped.widthPx).toBeCloseTo(4000, -1)
    expect(areaClamped.heightPx).toBeCloseTo(4000, -1)
  })
})

describe('planPrintTiles', () => {
  it('exposes A4, A3 and Letter paper presets', () => {
    expect(PRINT_PAPER_PRESETS.map(p => [p.id, p.widthMm, p.heightMm])).toEqual([
      ['a4', 210, 297],
      ['a3', 297, 420],
      ['letter', 215.9, 279.4],
    ])
  })

  it('plans exact 1-inch grid tiles with A1/A2/B1/B2 row-letter codes', () => {
    const plan = planPrintTiles(
      { x: 0, y: 0, width: 14_000, height: 18_000 },
      1000,
      { paper: 'a4', orientation: 'portrait', marginMm: 8, overlapMm: 6, inchPerGrid: 1 },
    )
    expect(plan.paperWidthMm).toBe(210)
    expect(plan.paperHeightMm).toBe(297)
    expect(plan.printableWidthMm).toBe(194)
    expect(plan.printableHeightMm).toBe(281)
    expect(plan.worldScaleMmPerPaperMm).toBeCloseTo(1000 / 25.4, 6)
    expect(plan.cols).toBe(2)
    expect(plan.rows).toBe(2)
    expect(plan.totalPages).toBe(4)
    expect(plan.tiles.map(t => t.code)).toEqual(['A1', 'A2', 'B1', 'B2'])
    expect(plan.tiles[0].boundsMm.x).toBe(0)
    expect(plan.tiles[1].boundsMm.x).toBe(Math.round((194 - 6) * (1000 / 25.4)))
    expect(plan.tiles[2].boundsMm.y).toBe(Math.round((281 - 6) * (1000 / 25.4)))
  })

  it('swaps dimensions for landscape orientation', () => {
    const plan = planPrintTiles(
      { x: 0, y: 0, width: 5_000, height: 5_000 },
      1000,
      { paper: 'a3', orientation: 'landscape' },
    )
    expect(plan.paperWidthMm).toBe(420)
    expect(plan.paperHeightMm).toBe(297)
    expect(plan.totalPages).toBe(1)
    expect(plan.tiles[0].code).toBe('A1')
  })
})

describe('buildPrintTilesZip & openPrintSheetWindow', () => {
  it('builds a ZIP with assembly guide, per-tile PNGs, and README.txt', async () => {
    vi.stubGlobal('document', {
      createElement: () => createMockCanvas().canvas,
    })

    const source = createMockCanvas(2000, 1600).canvas
    const bounds = { x: 0, y: 0, width: 12_000, height: 14_000 }
    const plan = planPrintTiles(bounds, 1000, { paper: 'a4', orientation: 'portrait' })
    const blob = await buildPrintTilesZip(source, bounds, plan, { title: '老鹰酒馆', dpi: 72, gridSizeMm: 1000 })

    expect(blob.type).toBe('application/zip')
    const unzipped = unzipSync(new Uint8Array(await blob.arrayBuffer()))
    const names = Object.keys(unzipped).sort()
    expect(names).toContain('00-assembly-guide.png')
    expect(names).toContain('README.txt')
    for (let i = 0; i < plan.tiles.length; i++) {
      expect(names).toContain(`${String(i + 1).padStart(2, '0')}-${plan.tiles[i].code}.png`)
    }
    const readme = strFromU8(unzipped['README.txt'])
    expect(readme).toContain('老鹰酒馆')
    expect(readme).toContain('100% 实际大小')
  })

  it('rejects plans exceeding 64 pages with a helpful Chinese error', async () => {
    const source = createMockCanvas().canvas
    const bounds = { x: 0, y: 0, width: 100_000, height: 100_000 }
    const plan = planPrintTiles(bounds, 1000, { paper: 'a4', orientation: 'portrait' })
    expect(plan.totalPages).toBeGreaterThan(64)
    await expect(
      buildPrintTilesZip(source, bounds, plan, { title: '超大地图', gridSizeMm: 1000 }),
    ).rejects.toThrow(/超出单次导出上限/)
  })

  it('opens a print popup window with exact physical mm CSS and toolbar', () => {
    const docWrite = vi.fn()
    const docOpen = vi.fn()
    const docClose = vi.fn()
    const popup = { document: { open: docOpen, write: docWrite, close: docClose } }
    vi.stubGlobal('document', {
      createElement: () => createMockCanvas().canvas,
    })
    vi.stubGlobal('window', {
      open: vi.fn(() => popup),
    })

    const source = createMockCanvas().canvas
    const bounds = { x: 0, y: 0, width: 10_000, height: 8_000 }
    const plan = planPrintTiles(bounds, 1000, { paper: 'a4', orientation: 'landscape' })
    const opened = openPrintSheetWindow(source, bounds, plan, { title: '港口 <测试>', gridSizeMm: 1000 })

    expect(opened).toBe(true)
    expect(docOpen).toHaveBeenCalledOnce()
    expect(docClose).toHaveBeenCalledOnce()
    const html = docWrite.mock.calls[0][0] as string
    expect(html).toContain('@page { size: a4 landscape; margin: 0; }')
    expect(html).toContain('width: 297mm;')
    expect(html).toContain('height: 210mm;')
    expect(html).toContain('立即打印 / 另存 PDF')
    expect(html).toContain('港口 &lt;测试&gt;')
    expect(html).not.toContain('港口 <测试>')
  })
})
