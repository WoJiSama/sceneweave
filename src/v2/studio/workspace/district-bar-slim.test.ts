import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  DistrictInlineBar,
  ToolContextBar,
  ViewportRail,
  nextOnionSkinMode,
  type DistrictInlineBarProps,
  type ToolContextBarProps,
  type ViewportRailProps,
} from './index.js'

const noop = () => {}
const menus = { open: null, onChange: noop }

describe('slim DistrictInlineBar', () => {
  const drawProps: Extract<DistrictInlineBarProps, { mode: 'draw' }> = {
    mode: 'draw',
    value: { kind: 'village', density: 40, seed: 7, side: 'both', shape: 'rect' },
    roads: [{ id: 'r1', name: '石桥街' }],
    onChange: noop,
    onReroll: noop,
    canConfirm: true,
    onConfirm: noop,
    onCancel: noop,
  }

  const editProps: Extract<DistrictInlineBarProps, { mode: 'edit' }> = {
    mode: 'edit',
    value: { kind: 'forest', density: 65, seed: 19 },
    onChange: noop,
    onReroll: noop,
    onDetach: noop,
    onMakePattern: noop,
    onSwitchPattern: noop,
    onOperation: noop,
  }

  it('keeps high-frequency draw controls on the primary row and moves secondary options into details popover', () => {
    const html = renderToStaticMarkup(createElement(DistrictInlineBar, drawProps))
    expect(html).toContain('class="sw-ws-district-more"')
    expect(html).toContain('class="sw-ws-district-more-panel"')
    expect(html).toMatch(/<summary[^>]*>.*更多.*<\/summary>/)

    const [primary, secondary] = html.split('class="sw-ws-district-more"')
    expect(primary).toContain('data-ecology="meadow"')
    expect(primary).toContain('data-ecology="plateau"')
    expect(primary).toContain('aria-label="植被密度"')
    expect(primary).toContain('aria-label="重抽种子"')
    expect(primary).toContain('aria-label="绘制形状"')
    expect(primary).not.toContain('aria-label="种子"')
    expect(primary).not.toContain('aria-label="道路侧"')
    expect(primary).not.toContain('aria-label="沿路建房"')

    expect(secondary).toContain('aria-label="种子"')
    expect(secondary).toContain('aria-label="道路侧"')
    expect(secondary).toContain('aria-label="沿路建房"')
    expect(secondary).toContain('石桥街')
    expect(secondary).toMatch(/确认.*取消/)
  })

  it('keeps E2E-critical edit controls accessible while moving seed and street pattern actions into details popover', () => {
    const html = renderToStaticMarkup(createElement(DistrictInlineBar, editProps))
    const [primary, secondary] = html.split('class="sw-ws-district-more"')
    expect(primary).toContain('data-district-action="split"')
    expect(primary).toContain('解除自动填充（保留实体）')
    expect(primary).toContain('aria-label="重抽种子"')
    expect(primary).not.toContain('aria-label="种子"')
    expect(primary).not.toContain('制作街道样板')

    expect(secondary).toContain('aria-label="种子"')
    expect(secondary).toContain('制作街道样板')
    expect(secondary).toContain('切换街道样板')
  })

  it('keeps contextual water readout and plateau height on the primary row', () => {
    const water = renderToStaticMarkup(createElement(DistrictInlineBar, {
      ...drawProps,
      value: { ...drawProps.value, kind: 'water', waterForm: 'auto' },
      resolvedWaterForm: 'river',
    }))
    const [waterPrimary] = water.split('class="sw-ws-district-more"')
    expect(waterPrimary).toContain('aria-label="分区水域形态"')
    expect(waterPrimary).toContain('地势判定：顺坡成河')

    const plateau = renderToStaticMarkup(createElement(DistrictInlineBar, {
      ...drawProps,
      value: { ...drawProps.value, kind: 'plateau', plateauHeightMm: 3200 },
    }))
    const [plateauPrimary] = plateau.split('class="sw-ws-district-more"')
    expect(plateauPrimary).toContain('aria-label="高台高度（毫米）"')
  })
})

describe('ViewportRail 2D onion-skin control', () => {
  const baseProps: ViewportRailProps = {
    viewMode: '2d',
    activeViewport: '2d',
    audience: 'gm',
    drawerOpen: false,
    roofMode: 'cutaway',
    onRoofModeChange: noop,
    onFit: noop,
    onZoom: noop,
    showGrid: true,
    onGridChange: noop,
    planRoofs: true,
    showClearance: false,
    onClearanceChange: noop,
    animateMap: false,
    onReset3D: noop,
    floorCount: 3,
    composition: 'single',
    onCompositionChange: noop,
    viewpoints: [],
    onVisitViewpoint: noop,
  }

  it('cycles through available onion-skin modes cleanly', () => {
    expect(nextOnionSkinMode('off', true, true)).toBe('below')
    expect(nextOnionSkinMode('below', true, true)).toBe('above')
    expect(nextOnionSkinMode('above', true, true)).toBe('off')
    expect(nextOnionSkinMode('off', false, true)).toBe('above')
    expect(nextOnionSkinMode('below', true, false)).toBe('off')
    expect(nextOnionSkinMode('off', false, false)).toBe('off')
  })

  it('renders only for multi-floor GM 2D view when callback is supplied and displays active floor badge', () => {
    expect(renderToStaticMarkup(createElement(ViewportRail, baseProps))).not.toContain('跨层洋葱皮')
    expect(renderToStaticMarkup(createElement(ViewportRail, {
      ...baseProps,
      audience: 'player',
      onOnionSkinChange: noop,
    }))).not.toContain('跨层洋葱皮')
    expect(renderToStaticMarkup(createElement(ViewportRail, {
      ...baseProps,
      floorCount: 1,
      onOnionSkinChange: noop,
    }))).not.toContain('跨层洋葱皮')

    const inactive = renderToStaticMarkup(createElement(ViewportRail, {
      ...baseProps,
      onionSkinMode: 'off',
      canOnionSkinBelow: true,
      canOnionSkinAbove: false,
      onOnionSkinChange: noop,
    }))
    expect(inactive).toContain('aria-label="跨层洋葱皮"')
    expect(inactive).toContain('aria-pressed="false"')
    expect(inactive).toContain('>洋葱皮</button>')

    const active = renderToStaticMarkup(createElement(ViewportRail, {
      ...baseProps,
      onionSkinMode: 'below',
      onionSkinLabel: '1F',
      canOnionSkinBelow: true,
      canOnionSkinAbove: true,
      onOnionSkinChange: noop,
    }))
    expect(active).toContain('aria-pressed="true"')
    expect(active).toContain('洋葱皮 · 1F')
  })
})

describe('ToolContextBar eyedropper affordance', () => {
  const baseProps: ToolContextBarProps = {
    layout: 'canvas',
    category: 'select',
    audience: 'gm',
    menus,
    onPromoteSelection: noop,
    onOpenSettings: noop,
  }

  it('renders compact eyedropper trigger in normal GM modes and hides it for players or drafts', () => {
    expect(renderToStaticMarkup(createElement(ToolContextBar, baseProps))).not.toContain('吸管取样')

    const idle = renderToStaticMarkup(createElement(ToolContextBar, {
      ...baseProps,
      onToggleEyedropper: noop,
    }))
    expect(idle).toContain('aria-label="吸管取样"')
    expect(idle).toContain('title="吸管取样 (I) · 点击画布对象吸取材质或样式"')

    expect(renderToStaticMarkup(createElement(ToolContextBar, {
      ...baseProps,
      audience: 'player',
      eyedropperActive: true,
      onToggleEyedropper: noop,
    }))).not.toContain('吸管取样')

    expect(renderToStaticMarkup(createElement(ToolContextBar, {
      ...baseProps,
      activeDraft: { pointCount: 2, canFinish: false, onUndoPoint: noop, onFinish: noop, onCancel: noop },
      onToggleEyedropper: noop,
    }))).not.toContain('aria-label="吸管取样"')
  })

  it('renders active eyedropper status pill with hover target label and exit button', () => {
    const html = renderToStaticMarkup(createElement(ToolContextBar, {
      ...baseProps,
      eyedropperActive: true,
      eyedropperLabel: '石板地面',
      onToggleEyedropper: noop,
    }))
    expect(html).toContain('data-eyedropper="true"')
    expect(html).toContain('吸管取样中（点画布对象吸取样式，Esc 取消）')
    expect(html).toContain('石板地面')
    expect(html).toContain('退出吸管')
    expect(html).not.toContain('全部设置')
  })
})
