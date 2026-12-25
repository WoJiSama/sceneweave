import { useId, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react'
import {
  ChevronDown, CircleHelp, CloudFog, CloudRain, CloudSnow, Download, Ellipsis, EyeOff,
  Home, Link2, Moon, PanelRight, Redo2, Sparkles, Sun, Undo2,
} from 'lucide-react'
import type { Audience, EnvironmentV2 } from '@sceneweave/core'
import type { StudioViewMode } from '../studio-types.js'
import type { UiTheme } from '../ui-theme.js'
import { atmospherePeriod, formatAtmosphereSummary, type WorkspaceLayout } from './workspace-layout.js'

export type WorkspaceMenu = 'atmosphere' | 'more' | 'snap' | 'relations' | 'floor'

/** Share one controlled value across the bars so navigation can pause while a menu is open. */
export interface WorkspaceMenus {
  open: WorkspaceMenu | null
  onChange: (menu: WorkspaceMenu | null) => void
}

interface PopoverProps {
  menus: WorkspaceMenus
  name: WorkspaceMenu
  label: string
  title?: string
  trigger: ReactNode
  children: ReactNode
  role?: 'region' | 'menu' | 'group'
  panelLabel?: string
}

/** Use the top layer so a single-line, horizontally scrollable bar cannot clip its panel. */
export function WorkspacePopover({ menus, name, label, title, trigger, children, role = 'region', panelLabel }: PopoverProps) {
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const open = menus.open === name
  const { onChange } = menus
  useLayoutEffect(() => {
    const target = button.current
    const popup = panel.current
    if (!open || !target || !popup) return
    if (!popup.matches(':popover-open')) popup.showPopover()
    const position = () => {
      const rect = target.getBoundingClientRect()
      const above = rect.top > window.innerHeight - rect.bottom
      popup.style.maxHeight = Math.max(0, (above ? rect.top : window.innerHeight - rect.bottom) - 16) + 'px'
      popup.style.top = above ? 'auto' : rect.bottom + 6 + 'px'
      popup.style.bottom = above ? window.innerHeight - rect.top + 6 + 'px' : 'auto'
      popup.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - popup.offsetWidth - 8)) + 'px'
    }
    position()
    const outside = (event: PointerEvent) => {
      if (!popup.contains(event.target as Node) && !target.contains(event.target as Node)) onChange(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      onChange(null)
      target.focus({ preventScroll: true })
    }
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', escape, true)
    }
  }, [open, onChange])

  return <>
    <button ref={button} type="button" className="sw-ws-button" data-menu={name}
      aria-label={label} title={title ?? label} aria-expanded={open} aria-controls={open ? id : undefined}
      aria-haspopup={role === 'menu' ? 'menu' : undefined} onClick={() => onChange(open ? null : name)}>
      {trigger}
    </button>
    {open && <div ref={panel} id={id} popover="manual" className="sw-ws-popover" data-panel={name}
      role={role} aria-label={panelLabel ?? label} onClick={event => {
        if (role === 'menu' && (event.target as Element).closest('[role="menuitem"]')) onChange(null)
      }}>
      {children}
    </div>}
  </>
}

export interface WorkspaceTopBarProps {
  ref?: Ref<HTMLElement>
  hideHudButtonRef?: Ref<HTMLButtonElement>
  layout: WorkspaceLayout
  viewMode: StudioViewMode
  preparing?: boolean
  audience: Audience
  linked: boolean
  theme: UiTheme
  projectName: string
  /** Save state, retry or backup, and any resumable draft. Only mounted for GM. */
  saveControls: ReactNode
  canUndo: boolean
  canRedo: boolean
  drawerOpen: boolean
  drawerId?: string
  environment: EnvironmentV2
  clockMinute: number
  menus: WorkspaceMenus
  atmosphere: ReactNode
  /** Additional GM menu items with role="menuitem". */
  moreTools?: ReactNode
  onHome: () => void
  onRename: (name: string) => void
  onUndo: () => void
  onRedo: () => void
  onViewChange: (mode: StudioViewMode) => void
  onViewIntent?: (mode: StudioViewMode | null) => void
  onAudienceChange: (audience: Audience) => void
  onLinkedChange: (linked: boolean) => void
  onExport: () => void
  onGenerateMap: () => void
  onShortcuts: () => void
  onLayoutChange: (layout: WorkspaceLayout) => void
  onToggleDrawer: () => void
  onThemeChange: (theme: UiTheme) => void
  onHideHud: () => void
}

const views = [['2d', '2D', '2D 平面'], ['split', '分屏', '分屏'], ['3d', '3D', '3D 沙盘']] as const
const weatherIcons = { clear: Sun, rain: CloudRain, fog: CloudFog, snow: CloudSnow }

export function WorkspaceTopBar(props: WorkspaceTopBarProps) {
  const { layout, viewMode, audience, theme, projectName, environment, menus, onViewIntent } = props
  const gm = audience === 'gm'
  const summary = formatAtmosphereSummary(environment, props.clockMinute)
  const Weather = environment.weather === 'clear' && atmospherePeriod(environment, props.clockMinute) === 'night'
    ? Moon : weatherIcons[environment.weather]
  const Theme = theme === 'dark' ? Sun : Moon
  const nextTheme = theme === 'dark' ? 'light' : 'dark'
  const themeLabel = nextTheme === 'dark' ? '切换到深色' : '切换到浅色'
  return <header ref={props.ref} className="sw-ws-top" data-layout={layout} aria-label="编辑器工具栏">
    <div className="sw-ws-start">
      <button type="button" className="sw-ws-button" aria-label="首页" title="首页" onClick={props.onHome}>
        <Home size={16} aria-hidden="true" /><span className="sw-ws-detail">首页</span>
      </button>
      {gm ? <>
        <input key={projectName} className="sw-ws-name" aria-label="工程名称" title={projectName}
          defaultValue={projectName} maxLength={120} placeholder="未命名" onBlur={event => {
            const input = event.currentTarget
            const name = input.value.trim()
            if (name && name !== projectName) props.onRename(name)
            else input.value = projectName
          }} onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') event.currentTarget.value = projectName
            if (event.key === 'Escape' || event.key === 'Enter') event.currentTarget.blur()
          }} />
        <div className="sw-ws-save">{props.saveControls}</div>
      </> : <span className="sw-ws-name sw-player-name">玩家地图</span>}
      {gm && <>
        <button type="button" className="sw-ws-button" aria-label="撤销" title="撤销 (Ctrl+Z)"
          disabled={!props.canUndo} onClick={props.onUndo}><Undo2 size={16} aria-hidden="true" /></button>
        <button type="button" className="sw-ws-button" aria-label="重做" title="重做 (Ctrl+Y / Ctrl+Shift+Z)"
          disabled={!props.canRedo} onClick={props.onRedo}><Redo2 size={16} aria-hidden="true" /></button>
      </>}
      <button type="button" className="sw-ws-button" ref={props.hideHudButtonRef} aria-label="隐藏界面"
        title="隐藏界面 (H)" aria-keyshortcuts="H" onClick={props.onHideHud}><EyeOff size={16} aria-hidden="true" /></button>
    </div>
    <div className="sw-ws-end">
      <div className="sw-ws-segments" role="group" aria-label="视图模式">
        {views.map(([mode, text, label]) => <button type="button" key={mode} aria-label={label}
          aria-pressed={viewMode === mode} aria-busy={props.preparing && viewMode === mode || undefined}
          onPointerMove={event => { if (event.pointerType === 'mouse' && !event.buttons) onViewIntent?.(mode) }}
          onPointerLeave={() => onViewIntent?.(null)}
          onFocus={event => { if (event.currentTarget.matches(':focus-visible')) onViewIntent?.(mode) }}
          onBlur={() => onViewIntent?.(null)} onClick={() => props.onViewChange(mode)}>{text}</button>)}
        {props.preparing && <span className="sw-view-status" role="status">正在切换到 3D</span>}
      </div>
      <div className="sw-ws-segments" role="group" aria-label="受众">
        <button type="button" aria-label="主持人 GM" aria-pressed={gm} onClick={() => props.onAudienceChange('gm')}>GM</button>
        <button type="button" aria-pressed={!gm} onClick={() => props.onAudienceChange('player')}>玩家</button>
      </div>
      {viewMode === 'split' && <button type="button" className="sw-ws-button" aria-label="镜头同步"
        title="同步两侧视图中心" aria-pressed={props.linked} onClick={() => props.onLinkedChange(!props.linked)}>
        <Link2 size={15} aria-hidden="true" /><span className="sw-ws-detail">镜头同步</span>
      </button>}
      {gm && <WorkspacePopover name="atmosphere" menus={menus} label="场景氛围" title={summary}
        trigger={<><Weather size={16} aria-hidden="true" /><span className="sw-ws-atmo-text">{summary}</span><ChevronDown size={13} aria-hidden="true" /></>}>
        {props.atmosphere}
      </WorkspacePopover>}
      <button type="button" className="sw-ws-button sw-ws-primary" aria-label="导出" onClick={() => props.onExport()}>
        <Download size={15} aria-hidden="true" />导出
      </button>
      <WorkspacePopover name="more" menus={menus} label="更多工具" role="menu"
        trigger={<><Ellipsis size={16} aria-hidden="true" /><span className="sw-ws-detail">更多</span></>}>
        {gm && <>
          {props.moreTools}
          <button type="button" role="menuitem" className="sw-ws-button" onClick={props.onGenerateMap}>
            <Sparkles size={15} aria-hidden="true" />生成地图
          </button>
        </>}
        <button type="button" role="menuitem" className="sw-ws-button" aria-label="快捷键与操作指南" onClick={props.onShortcuts}>
          <CircleHelp size={15} aria-hidden="true" />快捷键与指南
        </button>
        <button type="button" role="menuitem" className="sw-ws-button sw-ws-theme-menu" onClick={() => {
          menus.onChange(null)
          props.onThemeChange(nextTheme)
        }}><Theme size={16} aria-hidden="true" />{themeLabel}</button>
      </WorkspacePopover>
      <div className="sw-ws-segments" role="group" aria-label="工作区布局">
        <button type="button" aria-pressed={layout === 'canvas'} onClick={() => props.onLayoutChange('canvas')}>悬浮</button>
        <button type="button" aria-pressed={layout === 'professional'} onClick={() => props.onLayoutChange('professional')}>侧栏</button>
      </div>
      {gm && <button type="button" className="sw-ws-button" aria-label="属性" title="属性"
        aria-expanded={props.drawerOpen} aria-controls={props.drawerId} onClick={props.onToggleDrawer}>
        <PanelRight size={15} aria-hidden="true" /><span className="sw-ws-detail">属性</span>
      </button>}
      <button type="button" className="sw-ws-button sw-ws-theme" aria-label="切换界面外观"
        title={themeLabel} onClick={() => props.onThemeChange(nextTheme)}>
        <Theme size={16} aria-hidden="true" />
      </button>
    </div>
  </header>
}
