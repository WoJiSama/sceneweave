import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { DecalV2, NoteV2, TacticalGridV2, UserLayerV2 } from '@sceneweave/core'
import { DecalBarControls, type DecalBarControlsProps } from './DecalBarControls.js'
import { NoteBarControls, type NoteBarControlsProps } from './NoteBarControls.js'
import { DECAL_KIND_LABELS, DecalInspector, type DecalInspectorProps } from '../inspector/DecalInspector.js'
import { NoteInspector, type NoteInspectorProps } from '../inspector/NoteInspector.js'

const noop = () => {}

const grid: TacticalGridV2 = {
  kind: 'square',
  sizeMm: 1500,
  originMm: { x: 0, y: 0 },
  unit: 'm',
}

const layers: UserLayerV2[] = [
  { id: 'layer-1', name: '叙事层', order: 1, visible: true, locked: false },
  { id: 'layer-2', name: '锁定层', order: 2, visible: true, locked: true },
]

describe('DecalBarControls', () => {
  const baseProps: DecalBarControlsProps = {
    presets: [
      { kind: 'bloodstain', label: '血迹溅落' },
      { kind: 'arcane-circle', label: '奥术法阵' },
      { kind: 'scorch', label: '焦痕爆坑' },
    ],
    kind: 'arcane-circle',
    sizeScale: 1.4,
    opacity: 0.85,
    rotationDeg: 45,
    visibility: 'public',
    onKindChange: noop,
    onSizeScaleChange: noop,
    onOpacityChange: noop,
    onRotate: noop,
    onVisibilityChange: noop,
  }

  const render = (overrides: Partial<DecalBarControlsProps> = {}) =>
    renderToStaticMarkup(createElement(DecalBarControls, { ...baseProps, ...overrides }))

  it('renders decal preset selector, size/opacity sliders, rotate button, and visibility toggle', () => {
    const html = render()
    expect(html).toContain('aria-label="故事贴花控制"')
    expect(html).toContain('aria-label="贴花种类"')
    expect(html).toContain('<option value="arcane-circle" selected="">奥术法阵</option>')
    expect(html).toMatch(/aria-label="贴花尺寸"[^>]*min="0\.5"[^>]*max="2"[^>]*value="1\.4"/)
    expect(html).toContain('1.4×')
    expect(html).toMatch(/aria-label="贴花透明度"[^>]*min="0\.2"[^>]*max="1"[^>]*value="0\.85"/)
    expect(html).toContain('85%')
    expect(html).toContain('45°')
    expect(html).toContain('公开')
  })

  it('reflects GM-only visibility and normalizes negative rotation angles', () => {
    const html = render({ visibility: 'gm', rotationDeg: -45, sizeScale: 0.5, opacity: 0.2 })
    expect(html).toContain('315°')
    expect(html).toContain('0.5×')
    expect(html).toContain('20%')
    expect(html).toContain('仅GM')
    expect(html).toContain('aria-pressed="true"')
  })
})

describe('NoteBarControls', () => {
  const baseProps: NoteBarControlsProps = {
    mode: 'pin',
    nextPinNumber: 7,
    pinTone: 'cobalt',
    labelStyle: 'river',
    labelText: '银雾河',
    visibility: 'public',
    onModeChange: noop,
    onPinToneChange: noop,
    onLabelStyleChange: noop,
    onLabelTextChange: noop,
    onVisibilityChange: noop,
  }

  const render = (overrides: Partial<NoteBarControlsProps> = {}) =>
    renderToStaticMarkup(createElement(NoteBarControls, { ...baseProps, ...overrides }))

  it('shows numbered pin badge and 5 tone swatches in pin mode', () => {
    const html = render()
    expect(html).toContain('aria-label="地图叙事标注控制"')
    expect(html).toContain('#7')
    expect(html).toMatch(/data-note-mode="pin"[^>]*aria-pressed="true"/)
    expect(html).toContain('aria-label="图钉配色"')
    expect(html).toMatch(/data-pin-tone="cobalt"[^>]*aria-pressed="true"/)
    expect(html).toMatch(/data-pin-tone="crimson"[^>]*aria-pressed="false"/)
    expect(html).not.toContain('aria-label="字形样式"')
  })

  it('shows lettering style selector and text input in curved-label mode', () => {
    const html = render({ mode: 'curved-label', visibility: 'gm' })
    expect(html).toMatch(/data-note-mode="curved-label"[^>]*aria-pressed="true"/)
    expect(html).toContain('aria-label="字形样式"')
    expect(html).toContain('<option value="river" selected="">河流水系</option>')
    expect(html).toContain('aria-label="弯曲地名文字"')
    expect(html).toContain('value="银雾河"')
    expect(html).toContain('仅GM')
    expect(html).not.toContain('aria-label="图钉配色"')
  })

  it('shows only mode picker and visibility toggle in plain note mode', () => {
    const html = render({ mode: 'note' })
    expect(html).toMatch(/data-note-mode="note"[^>]*aria-pressed="true"/)
    expect(html).not.toContain('aria-label="图钉配色"')
    expect(html).not.toContain('aria-label="字形样式"')
    expect(html).toContain('公开')
  })
})

describe('DecalInspector', () => {
  const decal: DecalV2 = {
    id: 'decal-1',
    floorId: 'floor-1',
    layerId: 'layer-1',
    kind: 'bloodstain',
    positionMm: { x: 3000, y: 4500 },
    widthMm: 1800,
    depthMm: 1200,
    rotationDeg: 90,
    opacity: 0.75,
    tint: '#7c191f',
    seed: 42,
    visibility: 'gm',
  }

  const baseProps: DecalInspectorProps = {
    decal,
    grid,
    layers,
    onUpdate: noop,
    onDelete: noop,
  }

  it('renders all 10 decal kinds, dimensions, rotation, opacity, tint swatches, seed reroll, visibility, and delete', () => {
    const html = renderToStaticMarkup(createElement(DecalInspector, baseProps))
    expect(html).toContain('aria-label="所选贴花"')
    expect(Object.keys(DECAL_KIND_LABELS)).toHaveLength(10)
    for (const label of Object.values(DECAL_KIND_LABELS)) {
      expect(html).toContain(label)
    }
    expect(html).toContain('宽度')
    expect(html).toContain('深度')
    expect(html).toContain('90°')
    expect(html).toContain('旋转 45°')
    expect(html).toContain('75%')
    expect(html).toContain('aria-label="贴花染色"')
    expect(html).toMatch(/aria-label="染色：暗红"[^>]*aria-pressed="true"/)
    expect(html).toContain('重抽形态')
    expect(html).toContain('仅主持人可见')
    expect(html).toContain('叙事层')
    expect(html).toContain('删除贴花')
  })
})

describe('NoteInspector (M4 enhancements)', () => {
  const baseNote: NoteV2 = {
    id: 'note-1',
    floorId: 'floor-1',
    positionMm: { x: 1500, y: 2000 },
    title: '祭坛密道',
    text: '石砖后有暗栓。',
    kind: 'label',
    visibility: 'public',
    pinNumber: 3,
    pinTone: 'amber',
    labelStyle: 'road',
    fontScale: 1.5,
    curvePointsMm: [
      { x: 0, y: 0 },
      { x: 1500, y: 800 },
      { x: 3000, y: 1200 },
    ],
  }

  const baseProps: NoteInspectorProps = {
    note: baseNote,
    grid,
    layers,
    onUpdate: noop,
    onSnapCurveToHost: noop,
    onDelete: noop,
  }

  it('renders encounter pin controls, lettering hierarchy, font scale, snap curve, and clear curve actions', () => {
    const html = renderToStaticMarkup(createElement(NoteInspector, baseProps))
    expect(html).toContain('aria-label="所选注记"')
    expect(html).toContain('祭坛密道')
    expect(html).toContain('启用编号图钉')
    expect(html).toMatch(/aria-label="图钉编号"[^>]*value="3"/)
    expect(html).toMatch(/data-pin-tone="amber"[^>]*aria-pressed="true"/)
    expect(html).toContain('地图文字排版')
    expect(html).toContain('<option value="road" selected="">道路古道</option>')
    expect(html).toMatch(/aria-label="字号倍率"[^>]*value="1\.5"/)
    expect(html).toContain('1.5×')
    expect(html).toContain('贴合附近道路/河道弯曲')
    expect(html).toContain('清除弯曲路径')
  })

  it('hides lettering controls for non-label notes and hides clear-curve when straight', () => {
    const html = renderToStaticMarkup(createElement(NoteInspector, {
      ...baseProps,
      note: { ...baseNote, kind: 'clue', pinNumber: undefined, curvePointsMm: undefined },
    }))
    expect(html).toContain('启用编号图钉')
    expect(html).not.toContain('aria-label="图钉编号"')
    expect(html).not.toContain('地图文字排版')
    expect(html).not.toContain('清除弯曲路径')
  })
})
