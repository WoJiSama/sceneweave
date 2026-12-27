import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  Grid2X2, House, Layers, Maximize2, Minus, Mountain, Pause, Play, Plus, RotateCcw, Ruler, SlidersHorizontal, X,
} from 'lucide-react'
import { hasPlanElevation, type Audience, type CameraViewpointV2, type FloorCompositionV2, type Id,
  type PlanViewSliceConfig, type ResolvedPlanViewSlice, type RoofMode } from '@sceneweave/core'
import type { StudioViewMode } from '../studio-types.js'
import { isOrthoPlanQuality, planQualities, type PlanQuality } from '../viewport-preferences.js'
import { PlanElevationControl } from './PlanElevationControl.js'

export type ActiveViewport = Exclude<StudioViewMode, 'split'>

export function resolveActiveViewport(viewMode: StudioViewMode, activeViewport: ActiveViewport): ActiveViewport {
  return viewMode === 'split' ? activeViewport : viewMode
}

export type OnionSkinMode = 'off' | 'below' | 'above'

export function nextOnionSkinMode(
  current: OnionSkinMode,
  canBelow: boolean,
  canAbove: boolean,
): OnionSkinMode {
  if (current === 'off') return canBelow ? 'below' : canAbove ? 'above' : 'off'
  if (current === 'below') return canAbove ? 'above' : 'off'
  return 'off'
}

export interface ViewportRailProps {
  viewMode: StudioViewMode
  /** Observable pointer/wheel/focus state from the host, including in split view. */
  activeViewport: ActiveViewport
  audience: Audience
  drawerOpen: boolean
  roofMode: RoofMode
  onRoofModeChange: (mode: RoofMode) => void
  onFit: (viewport: ActiveViewport) => void
  onZoom: (factor: number) => void
  planQuality?: PlanQuality
  onPlanQualityChange?: (quality: PlanQuality) => void
  planSlice?: ResolvedPlanViewSlice
  onPlanSliceChange?: (config: PlanViewSliceConfig) => void
  onPlanFloorChange?: (id: Id) => void
  showGrid: boolean
  onGridChange: (show: boolean) => void
  planRoofs: boolean
  showClearance: boolean
  clearanceCount?: number
  onClearanceChange: (show: boolean) => void
  animateMap: boolean
  /** Omit for line art or floors without animated content. */
  onAnimateMapChange?: (enabled: boolean) => void
  showContours?: boolean
  onContoursChange?: (show: boolean) => void
  onionSkinMode?: OnionSkinMode
  onionSkinLabel?: string
  canOnionSkinBelow?: boolean
  canOnionSkinAbove?: boolean
  onOnionSkinChange?: (mode: OnionSkinMode) => void
  onReset3D: () => void
  floorCount: number
  composition: FloorCompositionV2
  onCompositionChange: (mode: FloorCompositionV2) => void
  /** Use the current AudienceSceneV2 projection, including its visible floor count. */
  viewpoints: readonly Pick<CameraViewpointV2, 'id' | 'name' | 'visibility'>[]
  onVisitViewpoint: (id: Id) => void
  /** Built-in 3D scene controls (camera preset, motion toggle) kept inside the rail capsule. */
  sceneExtras?: ReactNode
  /** External viewport3d extension slot; hidden automatically when empty. */
  extensions3D?: ReactNode
}

const roofModes = [['exterior', '带顶'], ['cutaway', '剖切'], ['floor', '分层']] as const
const compositions = [['single', '单层'], ['xray', '叠层透视'], ['world', '天地同显']] as const

export function ViewportRail(props: ViewportRailProps) {
  const { viewMode, roofMode, onRoofModeChange, showGrid, showClearance, animateMap } = props
  const onionSkinMode: OnionSkinMode = props.onionSkinMode ?? 'off'
  const canOnionSkinBelow = !!props.canOnionSkinBelow
  const canOnionSkinAbove = !!props.canOnionSkinAbove
  const viewport = resolveActiveViewport(props.viewMode, props.activeViewport)
  const viewpoints = props.audience === 'player' ? props.viewpoints.filter(v => v.visibility === 'public') : props.viewpoints
  const [expanded, setExpanded] = useState(false)
  const rail = useRef<HTMLElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const controlsId = useId()
  const { planSlice, onPlanSliceChange } = props
  useEffect(() => {
    if (!expanded) return
    const outside = (event: PointerEvent) => {
      if (!rail.current?.contains(event.target as Node)) setExpanded(false)
    }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [expanded])

  const toggleRail = <button ref={toggle} type="button" className="sw-ws-button sw-ws-rail-toggle" aria-controls={controlsId}
    aria-expanded={expanded} aria-label={expanded ? '收起视口控制' : '展开视口控制'} onClick={() => setExpanded(!expanded)}>
    {expanded ? <X size={16} aria-hidden="true" /> : <SlidersHorizontal size={16} aria-hidden="true" />}
    {viewport === '2d' ? '2D' : '3D'}
  </button>

  return <aside ref={rail} aria-label="视口控制" data-viewport-rail="true" data-viewport={viewport}
    className="sw-ws-rail" data-drawer={props.drawerOpen} data-expanded={expanded}
    onKeyDown={event => {
      if (event.key === 'Escape' && expanded) {
        event.stopPropagation()
        setExpanded(false)
        toggle.current?.focus()
      }
    }}>
    {viewport === '2d' && planSlice && onPlanSliceChange && hasPlanElevation(planSlice.scene)
      ? <div className="sw-ws-rail-buttons">
        <PlanElevationControl slice={planSlice} onChange={onPlanSliceChange} onOpen={() => setExpanded(false)} />
        {toggleRail}
      </div> : toggleRail}
    <div className="sw-ws-rail-body" id={controlsId}>
      {viewport === '2d' ? <div className="sw-ws-rail-controls" role="group" aria-label="2D 视口">
        {props.onPlanQualityChange && <select className="sw-ws-story sw-plan-quality" aria-label="2D 画质"
          value={viewMode === 'split' ? (props.planQuality === 'sketch' ? 'sketch' : 'vector') : props.planQuality}
          title={viewMode === 'split' ? '分屏使用 2D 平面底图，切回平面恢复俯视画质' : '2D 画质'}
          disabled={viewMode === 'split'}
          onChange={event => props.onPlanQualityChange?.(event.currentTarget.value as PlanQuality)}>
          {Object.entries(planQualities).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>}
        <button type="button" className="sw-ws-button" aria-label="放大" title="放大" onClick={() => props.onZoom(1.2)}>
          <Plus size={17} aria-hidden="true" />
        </button>
        <button type="button" className="sw-ws-button" aria-label="适应画布" title="适应画布" onClick={() => props.onFit('2d')}>
          <Maximize2 size={15} aria-hidden="true" />适应
        </button>
        <button type="button" className="sw-ws-button" aria-label="缩小" title="缩小" onClick={() => props.onZoom(1 / 1.2)}>
          <Minus size={17} aria-hidden="true" />
        </button>
        <button type="button" className="sw-ws-button" aria-label="网格" title="切换画布格线，格距保持不变"
          aria-pressed={showGrid} onClick={() => props.onGridChange(!showGrid)}>
          <Grid2X2 size={15} aria-hidden="true" />格线
        </button>
        {viewMode === '2d' && isOrthoPlanQuality(props.planQuality) ?
          <select className="sw-ws-story" aria-label="俯视屋顶" value={roofMode}
            onChange={event => onRoofModeChange(event.currentTarget.value as RoofMode)}>
            {roofModes.map(([mode, label]) => <option value={mode} key={mode}>{label}</option>)}
          </select> : props.planRoofs && <button type="button" className="sw-ws-button" aria-pressed={roofMode === 'exterior'}
          aria-label={roofMode === 'exterior' ? '剖切屋顶' : '显示屋顶'}
          onClick={() => onRoofModeChange(roofMode === 'exterior' ? 'cutaway' : 'exterior')}>
          <House size={15} aria-hidden="true" />屋顶
        </button>}
        <button type="button" className="sw-ws-button" aria-label="净宽提示" title="显示净宽提示"
          aria-pressed={showClearance} onClick={() => props.onClearanceChange(!showClearance)}>
          <Ruler size={15} aria-hidden="true" />净宽{showClearance && !!props.clearanceCount && ' ' + props.clearanceCount}
        </button>
        {props.onAnimateMapChange && <button type="button" className="sw-ws-button" aria-label="2D 环境动态"
          title={animateMap ? '暂停动效' : '播放动效'} aria-pressed={animateMap} onClick={() => props.onAnimateMapChange?.(!animateMap)}>
          {animateMap ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}动效
        </button>}
        {props.onContoursChange && <button type="button" className="sw-ws-button" aria-label="等高线"
          aria-pressed={!!props.showContours} onClick={() => props.onContoursChange?.(!props.showContours)}>
          <Mountain size={15} aria-hidden="true" />等高线
        </button>}
        {props.audience === 'gm' && props.floorCount > 1 && props.onOnionSkinChange && (
          <button type="button" className="sw-ws-button sw-ws-onion-skin" aria-label="跨层洋葱皮"
            title="对照相邻楼层轮廓并吸附对齐"
            aria-pressed={onionSkinMode !== 'off'}
            disabled={onionSkinMode === 'off' && !canOnionSkinBelow && !canOnionSkinAbove}
            onClick={() => props.onOnionSkinChange?.(nextOnionSkinMode(onionSkinMode, canOnionSkinBelow, canOnionSkinAbove))}>
            <Layers size={15} aria-hidden="true" />
            {onionSkinMode !== 'off' && props.onionSkinLabel ? `洋葱皮 · ${props.onionSkinLabel}` : '洋葱皮'}
          </button>
        )}
      </div> : <div className="sw-ws-rail-controls" role="group" aria-label="3D 视口">
          <button type="button" className="sw-ws-button" aria-label="镜头适应" onClick={() => props.onFit('3d')}>
            <Maximize2 size={15} aria-hidden="true" />适应
          </button>
          <button type="button" className="sw-ws-button" aria-label="镜头复位" onClick={props.onReset3D}>
            <RotateCcw size={15} aria-hidden="true" />复位
          </button>
          <div className="sw-ws-segments" role="group" aria-label="屋顶视图">
            {roofModes.map(([mode, label]) => <button type="button" key={mode}
              aria-pressed={roofMode === mode} onClick={() => onRoofModeChange(mode)}>{label}</button>)}
          </div>
          {props.floorCount > 1 && <div className="sw-ws-segments" role="group" aria-label="楼层组合">
            {compositions.map(([mode, label]) => <button type="button" key={mode}
              aria-pressed={props.composition === mode} onClick={() => props.onCompositionChange(mode)}>{label}</button>)}
          </div>}
          {viewpoints.length > 0 && <select className="sw-ws-story" aria-label="切换故事机位" value=""
            onChange={event => props.onVisitViewpoint(event.currentTarget.value)}>
            <option value="" disabled>故事机位</option>
            {viewpoints.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>}
          {props.sceneExtras}
        </div>}
    </div>
    {viewport === '3d' && <div className="sw-viewport3d-extensions sw-ws-extensions">{props.extensions3D}</div>}
  </aside>
}
