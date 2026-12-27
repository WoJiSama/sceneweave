import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBlankWorld, filterWorldForAudience } from '@sceneweave/core'
import {
  WORKSPACE_CATEGORIES, WORKSPACE_RAIL_TOOLS, WORKSPACE_LAYOUT_KEY, categoryByShortcut, categoryOfTool,
  readWorkspaceLayout, saveWorkspaceLayout, shouldAutoOpenLeftPanel, formatAtmosphereSummary, resolveContextBarMode,
  DistrictActions, DistrictInlineBar, ToolContextBar, ViewportRail, WorkspaceFooter, WorkspaceTopBar, resolveActiveViewport,
  type DistrictInlineBarProps, type LeftPanelInput, type ToolContextBarProps, type ViewportRailProps,
  type WorkspaceFooterProps, type WorkspaceTopBarProps,
} from './index.js'

const noop = () => {}
const menus = { open: null, onChange: noop }
const env = createBlankWorld().environment

describe('workspace registry', () => {
  it('shares the numbered dock and clockwise Tab sectors, including their defaults', () => {
    expect(WORKSPACE_CATEGORIES.map(c => [c.id, c.label, c.tool])).toEqual([
      ['select', '选择', 'select'], ['inside', '室内建筑', 'room'], ['terrain', '地形水域', 'terrain'],
      ['paths', '道路桥梁', 'road'], ['districts', '分区填充', 'select'], ['houses', '建筑拼装', 'select'],
      ['items', '物品棋子', 'prop'], ['gm', '主持人', 'note'],
    ])
    WORKSPACE_CATEGORIES.forEach((entry, i) => {
      expect(entry['data-category']).toBe(entry.id)
      expect(categoryByShortcut(i + 1)).toBe(entry.id)
      expect(categoryByShortcut(String(i + 1))).toBe(entry.id)
    })
    for (const key of [0, 9, 2.5, 'Tab', '01']) expect(categoryByShortcut(key)).toBeUndefined()
  })

  it('keeps single-key tools and maps secondary modes to the correct task', () => {
    const shortcuts = WORKSPACE_RAIL_TOOLS.filter(item => item.key).map(item => [item.key, item.tool])
    expect(Object.fromEntries(shortcuts)).toEqual({
      P: 'road', G: 'terrain', T: 'terrain-sculpt', O: 'prop', B: 'prop-scatter',
      V: 'select', L: 'light', M: 'mask', N: 'note',
    })
    expect(new Set(WORKSPACE_RAIL_TOOLS.map(item => item.tool)).size).toBe(19)
    expect(categoryOfTool('nature-brush')).toBe('terrain')
    expect(categoryOfTool('terrain-sculpt')).toBe('terrain')
    expect(categoryOfTool('stairs')).toBe('inside')
    expect(categoryOfTool('ramp')).toBe('inside')
    expect(categoryOfTool('bridge')).toBe('paths')
    expect(categoryOfTool('road')).toBe('paths')
    expect(categoryOfTool('prop-scatter')).toBe('items')
    expect(categoryOfTool('prop-line')).toBe('items')
    expect(categoryOfTool('decal')).toBe('items')
    expect(categoryOfTool('note')).toBe('gm')
  })

  it('offers the existing fill actions and a host-supplied insertion entry in category five', () => {
    expect(WORKSPACE_CATEGORIES[4].actions.map(item => item.intent)).toEqual([
      { kind: 'drawDistrict', districtKind: 'meadow' }, { kind: 'fill' }, { kind: 'fill', targetKind: 'road' },
    ])
    const html = renderToStaticMarkup(createElement(DistrictActions, { onIntent: noop }))
    expect(html).toMatch(/画分区.*区域填充.*沿路填充/)
    expect(html).not.toContain('生成地图')
    const withInsertion = renderToStaticMarkup(createElement(DistrictActions, { onIntent: noop, onInsert: noop }))
    expect(withInsertion).toMatch(/data-district-action="insert">弹性插块/)
  })
})

describe('workspace layout and atmosphere', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('persists a local preference, tolerating unknown values and unavailable storage', () => {
    const values = new Map<string, string>()
    vi.stubGlobal('window', { localStorage: { getItem: values.get.bind(values), setItem: values.set.bind(values) } })
    expect(readWorkspaceLayout()).toBe('canvas')
    saveWorkspaceLayout('professional')
    expect(values.get('sceneweave.v2.workspace-layout')).toBe('professional')
    expect(readWorkspaceLayout()).toBe('professional')
    values.set(WORKSPACE_LAYOUT_KEY, 'unknown')
    expect(readWorkspaceLayout()).toBe('canvas')
    vi.stubGlobal('window', { get localStorage() { throw new Error('blocked') } })
    expect(readWorkspaceLayout()).toBe('canvas')
    expect(() => saveWorkspaceLayout('professional')).not.toThrow()
  })

  it('only opens the canvas panel for the explicit tasks, panels, practice or pin', () => {
    const base: LeftPanelInput = {
      layout: 'canvas', category: 'select', tab: 'inspect', viewsOpen: false, practicing: false, pinnedByUser: false,
    }
    for (const { id: category } of WORKSPACE_CATEGORIES) {
      const input = { ...base, category }
      expect(shouldAutoOpenLeftPanel(input)).toBe(category === 'items' || category === 'houses')
      expect(shouldAutoOpenLeftPanel({ ...input, layout: 'professional' })).toBe(true)
      expect(shouldAutoOpenLeftPanel({ ...input, pinnedByUser: true })).toBe(true)
    }
    for (const tab of ['layers', 'scene', 'extensions'] as const) expect(shouldAutoOpenLeftPanel({ ...base, tab })).toBe(true)
    expect(shouldAutoOpenLeftPanel({ ...base, viewsOpen: true })).toBe(true)
    expect(shouldAutoOpenLeftPanel({ ...base, practicing: true })).toBe(true)
  })

  it('uses the authored period for legacy maps and the live clock when enabled', () => {
    expect(formatAtmosphereSummary(env, -1)).toBe('正午 · 晴')
    expect(formatAtmosphereSummary({ ...env, timeOfDay: 'dusk', weather: 'rain' }, -1)).toBe('暖暮 · 细雨')
    expect(formatAtmosphereSummary({ ...env, weather: 'fog' }, 0)).toBe('夜色 · 雾')
    expect(formatAtmosphereSummary({ ...env, weather: 'snow' }, 360)).toBe('清晨 · 飘雪')
    expect(formatAtmosphereSummary({ ...env, timeOfDay: 'night' }, 720)).toBe('正午 · 晴')
    expect(formatAtmosphereSummary({ ...env, weather: 'rain' }, 1080)).toBe('暖暮 · 细雨')
    expect(formatAtmosphereSummary(env, 1439)).toBe('夜色 · 晴')
  })
})

describe('ToolContextBar', () => {
  const props: ToolContextBarProps = {
    layout: 'canvas', category: 'terrain', audience: 'gm', menus, onPromoteSelection: noop, onOpenSettings: noop,
    activeDraft: { pointCount: 2, canFinish: false, onUndoPoint: noop, onFinish: noop, onCancel: noop },
    previewingGeneration: '生成预览',
    drawingParams: { controls: '落笔宽度', snapOptions: '端点', relations: { enabled: true }, onRelationsChange: noop },
    selectionQuick: { label: '杉树', actions: '旋转 90°', owners: [
      { kind: 'district', id: 'd', name: '河岸森林' }, { kind: 'building', id: 'b', name: '余烬酒馆' },
    ] },
    emptyHint: '空选区',
  }
  const render = (overrides: Partial<ToolContextBarProps>) =>
    renderToStaticMarkup(createElement(ToolContextBar, { ...props, ...overrides }))

  it('resolves all six priorities with lower modes still active', () => {
    const selection = { audience: 'gm', selectionQuick: true } as const
    const drawing = { ...selection, drawingParams: true }
    const preview = { ...drawing, previewingGeneration: true }
    const draft = { ...preview, activeDraft: true }
    expect(resolveContextBarMode({ ...draft, audience: 'player' })).toBe('player')
    expect(resolveContextBarMode(draft)).toBe('activeDraft')
    expect(resolveContextBarMode(preview)).toBe('previewingGeneration')
    expect(resolveContextBarMode(drawing)).toBe('drawingParams')
    expect(resolveContextBarMode(selection)).toBe('selectionQuick')
    expect(resolveContextBarMode({ audience: 'gm' })).toBe('emptyHint')
  })

  it('never mounts hidden GM state for players, even during a draft or preview', () => {
    const html = render({ audience: 'player' })
    expect(html).toContain('玩家视图')
    expect(html).not.toMatch(/已定|生成预览|落笔宽度|河岸森林|杉树|空选区|全部设置|data-category/)
    expect(render({})).toMatch(/已定 2 点.*退一点.*disabled=""[^>]*>完成绘制.*取消绘制/)
    expect(render({})).not.toMatch(/生成预览|落笔宽度|河岸森林/)
    expect(render({ activeDraft: undefined })).toContain('生成预览')
  })

  it('omits the settings shortcut during previews and restores it for quick selection', () => {
    const preview = render({ activeDraft: undefined })
    expect(preview).toContain('生成预览')
    expect(preview).not.toContain('全部设置')
    expect(render({ activeDraft: undefined, previewingGeneration: null, drawingParams: undefined })).toContain('全部设置')
  })

  it('keeps live constraints with drawing controls and promotes explicit owners only in selection mode', () => {
    const drawing = { activeDraft: undefined, previewingGeneration: null }
    expect(render(drawing)).toMatch(/落笔宽度.*智能吸附.*智能空间联动.*全部设置/)
    expect(render({ ...drawing, menus: { ...menus, open: 'relations' } })).toContain('拼接家具与围栏')
    expect(render({ ...drawing, menus: { ...menus, open: 'snap' } })).toContain('端点')
    expect(render({ menus: { ...menus, open: 'snap' } })).toContain('端点')
    const selection = { ...drawing, drawingParams: undefined }
    const html = render({ ...selection, layout: 'professional' })
    expect(html).toMatch(/所属分区：河岸森林.*所属建筑：余烬酒馆.*旋转 90°/)
    expect(html).not.toMatch(/智能吸附|全部设置|空选区/)
    expect(render({ ...selection, selectionQuick: undefined })).toContain('空选区')
  })
})

describe('ViewportRail', () => {
  const props: ViewportRailProps = {
    viewMode: 'split', activeViewport: '2d', drawerOpen: true, audience: 'gm',
    roofMode: 'cutaway', onRoofModeChange: noop, onFit: noop, onZoom: noop,
    showGrid: true, onGridChange: noop, planRoofs: true, showClearance: false, onClearanceChange: noop,
    animateMap: true, onAnimateMapChange: noop, onReset3D: noop, floorCount: 2,
    composition: 'xray', onCompositionChange: noop, onVisitViewpoint: noop,
    viewpoints: [{ id: 'secret', name: '私密机位', visibility: 'gm' }], extensions3D: '扩展挂载位',
  }
  const render = (overrides: Partial<ViewportRailProps>) =>
    renderToStaticMarkup(createElement(ViewportRail, { ...props, ...overrides }))

  it('follows the active pane only in split mode and mounts a single control set', () => {
    expect(resolveActiveViewport('3d', '2d')).toBe('3d')
    expect(resolveActiveViewport('2d', '3d')).toBe('2d')
    const plan = render({})
    expect(plan).toContain('data-viewport-rail="true"')
    expect(plan.match(/aria-label="网格"/g)).toHaveLength(1)
    expect(plan).toMatch(/显示屋顶.*净宽提示.*2D 环境动态/)
    expect(plan).not.toMatch(/屋顶视图|故事机位|扩展挂载位/)
    expect(render({ planRoofs: false })).not.toContain('屋顶')
    const scene = render({ activeViewport: '3d' })
    expect(scene).toMatch(/镜头适应.*镜头复位.*带顶.*剖切.*分层/)
    expect(scene).toMatch(/单层.*aria-pressed="true">叠层透视.*aria-pressed="false">天地同显/)
    expect(scene).toMatch(/故事机位.*私密机位.*sw-viewport3d-extensions.*扩展挂载位/)
    expect(scene).not.toMatch(/网格|2D 环境动态|净宽提示/)
  })

  it('omits unavailable floor combinations and viewpoints', () => {
    const single = render({ viewMode: '3d', floorCount: 1, viewpoints: [] })
    expect(single).not.toMatch(/楼层组合|天地同显|故事机位/)
    expect(render({ viewMode: '3d', audience: 'player' })).not.toMatch(/私密机位|故事机位/)
  })
})

describe('DistrictInlineBar', () => {
  const draw = {
    mode: 'draw', value: { kind: 'forest', density: 52, seed: 12, side: 'both', shape: 'polygon' },
    onChange: noop, onReroll: noop, canConfirm: false, onConfirm: noop, onCancel: noop,
  } as const
  const render = (props: DistrictInlineBarProps) => renderToStaticMarkup(createElement(DistrictInlineBar, props))
  it('defaults a new forest to scenery and scopes street options to housing', () => {
    const forest = render(draw)
    expect(forest).toMatch(/草地.*森林.*住宅区.*aria-pressed="true">背景景观.*实体阻挡/)
    expect(forest).toMatch(/植被密度.*重抽种子.*矩形.*多边形.*手绘.*更多.*种子.*确认.*取消/)
    expect(forest).not.toMatch(/自动铺街|解除自动填充/)
    expect(render({ ...draw, value: { ...draw.value, forestRole: 'solid' } })).toContain('aria-pressed="true">实体阻挡')
    const village = render({ ...draw, value: { ...draw.value, kind: 'village' }, roads: [{ id: 'r', name: '河街' }] })
    expect(village).toMatch(/植被密度.*道路侧.*自动铺街.*河街/)
    expect(village).not.toContain('背景景观')
  })

  it('offers six peer ecologies and shows the resolved automatic water form', () => {
    const water = { ...draw, value: { ...draw.value, kind: 'water' } } as const
    const river = render({ ...water, resolvedWaterForm: 'river' })
    expect(river).toMatch(/草地.*森林.*住宅区.*河流或水域.*农田.*悬崖高台/)
    expect(river).toMatch(/自动.*河流.*湖泊.*地势判定：顺坡成河/)
    expect(render({ ...water, resolvedWaterForm: 'lake' })).toContain('地势判定：平地成湖')
    expect(render({ ...water, value: { ...water.value, waterForm: 'lake' } })).not.toContain('地势判定')
    const plateau = render({ ...draw, value: { ...draw.value, kind: 'plateau', plateauHeightMm: 3600 } })
    expect(plateau).toMatch(/高台高度（毫米）.*min="600".*max="12000".*value="3600"/)
  })

  it('keeps rule detachment and street patterns separate from drawing an outline', () => {
    const html = render({ mode: 'edit', value: draw.value, onReroll: noop, onChange: noop,
      onDetach: noop, onMakePattern: noop, onSwitchPattern: noop })
    expect(html).toMatch(/植被密度.*重抽种子.*解除自动填充（保留实体）.*更多.*种子.*制作街道样板.*切换街道样板/)
    expect(html).not.toMatch(/背景景观|绘制形状|取消|确认|暂停/)
  })
})

describe('workspace shell controls', () => {
  it('keeps only shared controls in the header and restricts GM slots', () => {
    const props: WorkspaceTopBarProps = {
      layout: 'canvas', audience: 'gm', theme: 'light', viewMode: 'split', linked: true,
      projectName: '秘密工程', saveControls: '备份工程', canUndo: true, canRedo: true, drawerOpen: false,
      menus, environment: env, clockMinute: 720, atmosphere: '快捷天气', moreTools: '世界建造',
      onHome: noop, onRename: noop, onUndo: noop, onRedo: noop, onViewChange: noop, onAudienceChange: noop,
      onLinkedChange: noop, onExport: noop, onGenerateMap: noop, onShortcuts: noop, onLayoutChange: noop,
      onToggleDrawer: noop, onThemeChange: noop, onHideHud: noop,
    }
    const render = (overrides: Partial<WorkspaceTopBarProps>) =>
      renderToStaticMarkup(createElement(WorkspaceTopBar, { ...props, ...overrides }))
    const top = render({})
    for (const label of ['编辑器工具栏', '视图模式', '受众', '镜头同步', '更多工具', '工作区布局', '隐藏界面']) {
      expect(top).toContain('aria-label="' + label + '"')
    }
    expect(top).toContain('正午 · 晴')
    expect(top).toContain('aria-label="撤销"')
    expect(top).toContain('aria-label="重做"')
    expect(top).not.toMatch(/屋顶|叠层透视|天地同显|故事机位|联动分屏/)
    expect(render({ viewMode: '3d' })).not.toMatch(/镜头同步|屋顶|叠层透视|天地同显|故事机位/)
    expect(render({ menus: { ...menus, open: 'atmosphere' } })).toContain('快捷天气')
    expect(render({ menus: { ...menus, open: 'more' } })).toContain('生成地图')
    const playerTop = render({ audience: 'player', menus: { ...menus, open: 'more' } })
    expect(playerTop).not.toMatch(/秘密工程|备份工程|世界建造|生成地图|撤销|重做/)
  })

  it('renders scale and location controls from the projected view without duplicating viewport toggles', () => {
    const doc = createBlankWorld()
    const props: WorkspaceFooterProps = {
      layout: 'professional', view: filterWorldForAudience(doc, 'gm'), floors: doc.floors, menus, onFloorChange: noop,
      floorActions: { onRename: noop, onUpdateElevation: noop, onDelete: noop }, onAddFloor: noop,
      mapView: 'standard', viewsOpen: false, layersOpen: false, onToggleLayers: noop, onToggleViews: noop,
      labels: { mode: 'auto', onLocate: noop, onMode: noop }, onExpandMap: noop, onEditGrid: noop, onOpenLinks: noop,
      assembly: { name: '隐藏工坊', onExit: noop }, hint: '空格拖动平移',
    }
    const html = renderToStaticMarkup(createElement(WorkspaceFooter, props))
    expect(html).toMatch(/图层.*1F.*当前楼层设置.*新增楼层.*地图与入口.*退出建筑/)
    expect(html).toMatch(/扩图 · 24 × 18 米.*格距 · 方格.*地点搜索.*房间 0 · 物件 0.*空格拖动平移/)
    expect(html).not.toMatch(/aria-label="网格"|净宽提示|2D 环境动态|屋顶/)
    const player = renderToStaticMarkup(createElement(WorkspaceFooter, { ...props, view: filterWorldForAudience(doc, 'player') }))
    expect(player).not.toMatch(/隐藏工坊|新增楼层|图层|扩图|战术网格|空格拖动平移/)
  })

  it('marks non-consecutive floor indices with a subtle gap separator and elevation titles', () => {
    const doc = createBlankWorld()
    const floors = [
      { ...doc.floors[0], id: 'b1', name: '地牢', index: -1, elevationMm: -4000 },
      { ...doc.floors[0], id: 'f1', name: '下层', index: 0, elevationMm: 0 },
      { ...doc.floors[0], id: 'f2', name: '中层', index: 1, elevationMm: 4000 },
      { ...doc.floors[0], id: 'f4', name: '崖顶', index: 3, elevationMm: 12000 },
    ]
    const props: WorkspaceFooterProps = {
      layout: 'canvas', view: filterWorldForAudience({ ...doc, floors }, 'gm'), floors, menus, onFloorChange: noop,
      floorActions: { onRename: noop, onUpdateElevation: noop, onDelete: noop }, onAddFloor: noop,
      mapView: 'standard', viewsOpen: false, layersOpen: false, onToggleLayers: noop, onToggleViews: noop,
      labels: { mode: 'auto', onLocate: noop, onMode: noop }, onExpandMap: noop, onEditGrid: noop, hint: '',
    }
    const gmHtml = renderToStaticMarkup(createElement(WorkspaceFooter, props))
    expect(gmHtml.match(/sw-ws-floor-gap/g)).toHaveLength(1)
    expect(gmHtml).toMatch(/B1<\/button><button[^>]*>1F<\/button><button[^>]*>2F<\/button><span[^>]*sw-ws-floor-gap[^>]*>·<\/span><button[^>]*>4F<\/button>/)
    expect(gmHtml).toContain('title="崖顶（+12 m，右键调整楼层设置）"')
    expect(gmHtml).toContain('title="地牢（-4 m，右键调整楼层设置）"')
    const playerHtml = renderToStaticMarkup(createElement(WorkspaceFooter, { ...props, view: filterWorldForAudience({ ...doc, floors }, 'player') }))
    expect(playerHtml.match(/sw-ws-floor-gap/g)).toHaveLength(1)
    expect(playerHtml).toContain('title="崖顶"')
    expect(playerHtml).not.toContain('右键调整楼层设置')
  })
})
