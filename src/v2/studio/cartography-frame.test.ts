import { describe, expect, it, vi, afterEach } from 'vitest'
import {
  drawCartographicScaleBar,
  drawDecorativeBorderAndVignette,
  drawOrnateCompassRose,
  drawScrollTitleCartouche,
  MAP_FRAME_STYLES,
  type MapFrameStyle,
} from './cartography-frame.js'
import { composeMapImage, MAP_FRAME_STYLES as REEXPORTED_STYLES } from './map-image-layout.js'

interface MockRecording {
  texts: { text: string; x: number; y: number }[]
  fills: unknown[]
  clips: unknown[]
  strokeRects: number
  fillRects: number
  gradients: number
  saveCount: number
  restoreCount: number
  drawImageCalls: number
  ctx: CanvasRenderingContext2D
}

function createMockCtx(): MockRecording {
  const texts: { text: string; x: number; y: number }[] = []
  const fills: unknown[] = []
  const clips: unknown[] = []
  const recording: MockRecording = {
    texts,
    fills,
    clips,
    strokeRects: 0,
    fillRects: 0,
    gradients: 0,
    saveCount: 0,
    restoreCount: 0,
    drawImageCalls: 0,
    ctx: null as unknown as CanvasRenderingContext2D,
  }
  const grad = { addColorStop: vi.fn() }
  recording.ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save: () => { recording.saveCount++ },
    restore: () => { recording.restoreCount++ },
    translate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    rect: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    fill: (rule?: unknown) => { fills.push(rule ?? 'nonzero') },
    stroke: vi.fn(),
    clip: (rule?: unknown) => { clips.push(rule ?? 'nonzero') },
    fillRect: () => { recording.fillRects++ },
    strokeRect: () => { recording.strokeRects++ },
    fillText: (text: string, x: number, y: number) => { texts.push({ text, x, y }) },
    measureText: (text: string) => ({ width: text.length * 10 }),
    setLineDash: vi.fn(),
    createRadialGradient: () => {
      recording.gradients++
      return grad
    },
    drawImage: () => { recording.drawImageCalls++ },
  } as unknown as CanvasRenderingContext2D
  return recording
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('cartography-frame', () => {
  it('defines and re-exports the 4 frame styles with required labels', () => {
    expect(REEXPORTED_STYLES).toBe(MAP_FRAME_STYLES)
    expect(MAP_FRAME_STYLES.map(s => s.id)).toEqual([
      'none',
      'parchment-scroll',
      'illustrated-folio',
      'storybook-poster',
    ])
    expect(MAP_FRAME_STYLES[0].label).toBe('无装帧（纯图 / VTT 推荐）')
    expect(MAP_FRAME_STYLES[1].label).toBe('手绘羊皮纸卷轴')
    expect(MAP_FRAME_STYLES[2].label).toBe('中世纪绘本图册')
    expect(MAP_FRAME_STYLES[3].label).toBe('童话手绘海报')
  })

  it('draws an 8-point compass rose with N/E/S/W labels and balanced context state', () => {
    for (const style of ['parchment-scroll', 'illustrated-folio', 'storybook-poster'] as MapFrameStyle[]) {
      const rec = createMockCtx()
      drawOrnateCompassRose(rec.ctx, 100, 100, 40, style)
      expect(rec.saveCount).toBe(rec.restoreCount)
      const labels = rec.texts.map(t => t.text)
      expect(labels).toEqual(['N', 'E', 'S', 'W'])
      expect(rec.fills.length).toBeGreaterThanOrEqual(16)
    }
  })

  it('draws a 4-segment alternating scale bar with optional grid sublabel', () => {
    const rec = createMockCtx()
    drawCartographicScaleBar(rec.ctx, 300, 50, 120, '5 m', '5 格', 1, 'parchment-scroll')
    expect(rec.saveCount).toBe(rec.restoreCount)
    expect(rec.fillRects).toBe(4)
    expect(rec.strokeRects).toBe(1)
    expect(rec.texts.map(t => t.text)).toEqual(['0', '5 m', '5 格'])
  })

  it('draws title cartouches with optional subtitles across all styles', () => {
    for (const style of ['none', 'parchment-scroll', 'illustrated-folio', 'storybook-poster'] as MapFrameStyle[]) {
      const rec = createMockCtx()
      drawScrollTitleCartouche(rec.ctx, 400, 50, 600, 80, '黑松林营地', '第一章 · 雾夜', 1, style)
      expect(rec.saveCount).toBe(rec.restoreCount)
      expect(rec.texts.map(t => t.text)).toEqual(['黑松林营地', '第一章 · 雾夜'])
    }
  })

  it('cuts out mapRect with evenodd fill and clips vignette strictly outside the map', () => {
    const rec = createMockCtx()
    drawDecorativeBorderAndVignette(
      rec.ctx,
      1000,
      800,
      { x: 40, y: 80, w: 920, h: 640 },
      32,
      1,
      'parchment-scroll',
      true,
    )
    expect(rec.saveCount).toBe(rec.restoreCount)
    expect(rec.fills).toContain('evenodd')
    expect(rec.clips).toContain('evenodd')
    expect(rec.gradients).toBe(1)
  })
})

describe('composeMapImage', () => {
  it('returns the original map canvas untouched when no layout features are active', () => {
    const map = { width: 800, height: 600 } as HTMLCanvasElement
    const result = composeMapImage(map, { x: 0, y: 0, width: 10000, height: 7500 }, {
      frame: false,
      title: '',
      north: false,
      scale: false,
      legend: [],
    })
    expect(result).toBe(map)
  })

  it('renders frameStyle, subtitle, grid-aware scale bar, compass rose, and numbered encounter pins', () => {
    const rec = createMockCtx()
    const created: { width: number; height: number }[] = []
    vi.stubGlobal('document', {
      createElement: () => {
        const c = { width: 0, height: 0, getContext: () => rec.ctx }
        created.push(c)
        return c
      },
    })

    const map = { width: 1024, height: 768 } as HTMLCanvasElement
    const result = composeMapImage(map, { x: 0, y: 0, width: 20000, height: 15000 }, {
      frame: true,
      frameStyle: 'illustrated-folio',
      title: '河畔酒馆',
      subtitle: '二层客房与密道',
      north: true,
      scale: true,
      gridSizeMm: 1524,
      gridUnit: 'ft',
      vignette: true,
      pinLegend: [
        { pinNumber: 1, title: '柜台暗格', tone: 'crimson' },
        { pinNumber: 2, title: '后院水井', tone: 'cobalt', secret: true },
      ],
      legend: ['大堂', '酒窖入口'],
    })

    expect(result).not.toBe(map)
    expect(result.width).toBeGreaterThan(map.width)
    expect(result.height).toBeGreaterThan(map.height)
    expect(result.width).toBeLessThanOrEqual(8192)
    expect(result.width * result.height).toBeLessThanOrEqual(32_000_000)
    expect(rec.drawImageCalls).toBe(1)
    expect(rec.fills).toContain('evenodd')
    expect(rec.clips).toContain('evenodd')

    const renderedTexts = rec.texts.map(t => t.text)
    expect(renderedTexts).toContain('河畔酒馆')
    expect(renderedTexts).toContain('二层客房与密道')
    expect(renderedTexts).toContain('N')
    expect(renderedTexts).toContain('图例与遭遇标记')
    expect(renderedTexts).toContain('1')
    expect(renderedTexts).toContain('柜台暗格')
    expect(renderedTexts).toContain('2')
    expect(renderedTexts).toContain('后院水井（暗）')
    expect(renderedTexts).toContain('大堂')
    expect(renderedTexts).toContain('酒窖入口')
    expect(renderedTexts.some(t => t.endsWith(' ft'))).toBe(true)
    expect(renderedTexts.some(t => t.endsWith(' 格'))).toBe(true)
  })

  it('supports cell gridUnit and keeps huge legends within the bitmap budget', () => {
    const rec = createMockCtx()
    vi.stubGlobal('document', {
      createElement: () => ({ width: 0, height: 0, getContext: () => rec.ctx }),
    })
    const map = { width: 1024, height: 768 } as HTMLCanvasElement
    const hugeLegend = Array.from({ length: 120 }, (_, i) => `地点 ${i + 1}`)
    const result = composeMapImage(map, { x: 0, y: 0, width: 16000, height: 12000 }, {
      frame: true,
      title: '王城全图',
      north: false,
      scale: true,
      gridSizeMm: 1000,
      gridUnit: 'cell',
      legend: hugeLegend,
    })

    expect(result.width).toBeLessThanOrEqual(8192)
    expect(result.height).toBeLessThanOrEqual(8192)
    expect(result.width * result.height).toBeLessThanOrEqual(32_000_000)
    const texts = rec.texts.map(t => t.text)
    expect(texts.some(t => t.endsWith(' 格'))).toBe(true)
    expect(texts.some(t => t.endsWith(' m'))).toBe(true)
  })
})
