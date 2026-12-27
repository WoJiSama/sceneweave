import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CarveBarControls, type CarveBarControlsProps } from './CarveBarControls.js'
import { LinearPropControls, type LinearPropControlsProps } from './LinearPropControls.js'

const noop = () => {}

describe('CarveBarControls', () => {
  const baseProps: CarveBarControlsProps = {
    carveKind: 'room',
    operation: 'add',
    shape: 'brush',
    brushWidthMm: 2400,
    mergeExplicit: false,
    subterraneanBackdrop: false,
    onCarveKindChange: noop,
    onOperationChange: noop,
    onShapeChange: noop,
    onBrushWidthChange: noop,
    onMergeExplicitChange: noop,
    onSubterraneanChange: noop,
  }

  const render = (overrides: Partial<CarveBarControlsProps> = {}) =>
    renderToStaticMarkup(createElement(CarveBarControls, { ...baseProps, ...overrides }))

  it('renders all 3 archetypes, add/erase toggle, brush width slider, and subterranean toggle', () => {
    const html = render()
    expect(html).toContain('aria-label="空间形态"')
    expect(html).toMatch(/data-carve-kind="room"[^>]*aria-label="普通房间"[^>]*aria-pressed="true"[^>]*>.*常规/)
    expect(html).toMatch(/data-carve-kind="dungeon"[^>]*aria-label="石砌地城"[^>]*aria-pressed="false"[^>]*>.*地城/)
    expect(html).toMatch(/data-carve-kind="cavern"[^>]*aria-label="天然洞穴"[^>]*aria-pressed="false"[^>]*>.*洞穴/)
    expect(html).toContain('aria-label="雕琢模式"')
    expect(html).toMatch(/data-carve-op="add"[^>]*aria-pressed="true"/)
    expect(html).toMatch(/data-carve-op="erase"[^>]*aria-pressed="false"/)
    expect(html).toContain('X 切换加画/擦除 · 笔刷按住 Alt 临时擦除')
    expect(html).toContain('aria-label="绘制形状"')
    expect(html).toContain('圆塔')
    expect(html).toMatch(/aria-label="笔径".*min="1200".*max="5000".*step="200".*value="2400"/)
    expect(html).toContain('2.4m')
    expect(html).not.toContain('data-carve-merge')
    expect(html).toMatch(/data-carve-subterranean=""[^>]*aria-label="纯地底深岩底板"[^>]*aria-pressed="false"/)
  })

  it('shows merge toggle only in room add rect/polygon modes and hides circle outside room add', () => {
    const rectHtml = render({ shape: 'rect', mergeExplicit: true })
    expect(rectHtml).not.toContain('aria-label="笔径"')
    expect(rectHtml).toMatch(/data-carve-merge=""[^>]*aria-pressed="true"[^>]*>.*合并/)
    expect(rectHtml).toContain('重叠/贴边时无缝合并而非隔断共墙')

    const polygonHtml = render({ shape: 'polygon', subterraneanBackdrop: true })
    expect(polygonHtml).toMatch(/data-carve-merge=""[^>]*aria-pressed="false"/)
    expect(polygonHtml).toMatch(/data-carve-subterranean=""[^>]*aria-pressed="true"/)

    const dungeonRectHtml = render({ carveKind: 'dungeon', shape: 'rect' })
    expect(dungeonRectHtml).not.toContain('data-carve-merge')
    expect(dungeonRectHtml).not.toContain('圆塔')

    const cavernEraseHtml = render({ carveKind: 'cavern', operation: 'erase', shape: 'brush', brushWidthMm: 3600 })
    expect(cavernEraseHtml).toMatch(/data-carve-kind="cavern"[^>]*aria-pressed="true"/)
    expect(cavernEraseHtml).toMatch(/data-carve-op="erase"[^>]*aria-pressed="true"/)
    expect(cavernEraseHtml).not.toContain('圆塔')
    expect(cavernEraseHtml).toContain('3.6m')

    const roomEraseHtml = render({ carveKind: 'room', operation: 'erase', shape: 'rect' })
    expect(roomEraseHtml).not.toContain('data-carve-merge')
    expect(roomEraseHtml).not.toContain('圆塔')
  })
})

describe('LinearPropControls', () => {
  const baseProps: LinearPropControlsProps = {
    presets: [
      { id: 'fence-wood', label: '木栅栏' },
      { id: 'torch-wall', label: '火把列' },
      { id: 'pillar-stone', label: '石柱廊' },
    ],
    presetId: 'torch-wall',
    spacingMm: 1800,
    jitter: true,
    onPresetChange: noop,
    onSpacingChange: noop,
    onJitterChange: noop,
  }

  const render = (overrides: Partial<LinearPropControlsProps> = {}) =>
    renderToStaticMarkup(createElement(LinearPropControls, { ...baseProps, ...overrides }))

  it('renders presets, spacing slider with meter readout, and jitter toggle', () => {
    const html = render()
    expect(html).toContain('aria-label="沿线物件预设"')
    expect(html).toContain('<option value="fence-wood">木栅栏</option>')
    expect(html).toContain('<option value="torch-wall" selected="">火把列</option>')
    expect(html).toContain('<option value="pillar-stone">石柱廊</option>')
    expect(html).toMatch(/aria-label="间距".*min="600".*max="4000".*value="1800"/)
    expect(html).toContain('1.8 m')
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*微随机/)

    const offHtml = render({ spacingMm: 600, jitter: false })
    expect(offHtml).toContain('0.6 m')
    expect(offHtml).toMatch(/aria-pressed="false"[^>]*>.*微随机/)
  })
})
