import { Layers, LogOut, MapPinned, Plus, Settings2 } from 'lucide-react'
import { getTacticalGrid, type FloorV2, type Id, type WorldViewV2 } from '@sceneweave/core'
import type { ComponentProps } from 'react'
import { FloorMenu, type FloorMenuProps } from '../inspector/FloorMenu.js'
import { MapLabelMenu } from '../MapLabels.js'
import { formatSize, gridLabel } from '../MapUnits.js'
import { mapViews, type MapView } from '../map-views.js'
import type { WorkspaceLayout } from './workspace-layout.js'
import { WorkspacePopover, type WorkspaceMenus } from './WorkspaceTopBar.js'

export interface WorkspaceFooterProps {
  layout: WorkspaceLayout
  /** Both the view and floor list must already be projected for the audience. */
  view: WorldViewV2
  floors: readonly FloorV2[]
  onFloorChange: (id: Id) => void
  menus: WorkspaceMenus
  floorActions: Pick<FloorMenuProps, 'onRename' | 'onUpdateElevation' | 'onChangeSpatial' | 'onDelete' | 'disabled'>
  onAddFloor: () => void
  mapView: MapView
  viewsOpen: boolean
  layersOpen: boolean
  onToggleViews: () => void
  onToggleLayers: () => void
  onOpenLinks?: () => void
  assembly?: { name: string; onExit: () => void }
  labels: Pick<ComponentProps<typeof MapLabelMenu>, 'mode' | 'onMode' | 'onLocate'>
  onExpandMap: () => void
  onEditGrid: () => void
  supportCount?: number
  hint: string
  touchHint?: string
}

function floorLabel(index: number): string {
  return index < 0 ? 'B' + -index : index + 1 + 'F'
}

function formatElevation(elevationMm: number): string {
  const meters = elevationMm / 1000
  const formatted = Number.isInteger(meters) ? String(meters) : meters.toFixed(1)
  return `${meters >= 0 ? '+' : ''}${formatted} m`
}

export function WorkspaceFooter(props: WorkspaceFooterProps) {
  const { layout, view, menus, floors, assembly } = props
  const gm = view.audience === 'gm'
  const grid = getTacticalGrid(view)
  const size = formatSize(view.boundsMm.width, view.boundsMm.height, grid)
  return <footer className="sw-ws-footer" data-layout={layout} aria-label="地图状态">
    <div className="sw-ws-footer-row">
      <div className="sw-ws-floors" role="group" aria-label="楼层">
        {gm && <>
          <button type="button" className="sw-ws-button" aria-pressed={props.viewsOpen}
            onClick={props.onToggleViews}>视图 · {mapViews[props.mapView]}</button>
          <button type="button" className="sw-ws-button" aria-pressed={props.layersOpen} onClick={props.onToggleLayers}>
            <Layers size={14} aria-hidden="true" />图层
          </button>
          {!!props.supportCount && props.supportCount > 0 && <button type="button" className="sw-ws-button sw-support-count"
            title="查看悬空告警" onClick={props.onToggleLayers}>悬空告警 · {props.supportCount}</button>}
        </>}
        <div className="sw-ws-floor-list">
          {[...floors].sort((a, b) => a.index - b.index).flatMap((floor, idx, sorted) => {
            const prev = idx > 0 ? sorted[idx - 1] : undefined
            const hasGap = !!prev && (floor.index - prev.index > 1)
            const title = gm
              ? `${floor.name}（${formatElevation(floor.elevationMm)}，右键调整楼层设置）`
              : floor.name
            const button = <button key={floor.id} type="button"
              className="sw-ws-button" aria-pressed={floor.id === view.floor.id}
              title={title}
              onClick={() => props.onFloorChange(floor.id)}
              onContextMenu={gm ? event => {
                event.preventDefault()
                if (floor.id !== view.floor.id) props.onFloorChange(floor.id)
                menus.onChange('floor')
              } : undefined}>{floorLabel(floor.index)}</button>
            return hasGap
              ? [<span key={`gap-${floor.id}`} className="sw-ws-floor-gap" aria-hidden="true" title="楼层海拔跨度">·</span>, button]
              : [button]
          })}
        </div>
        {gm && <>
          <WorkspacePopover name="floor" menus={menus} label="当前楼层设置"
            trigger={<Settings2 size={15} aria-hidden="true" />}>
            <FloorMenu key={view.floor.id} {...props.floorActions} floor={view.floor} floors={floors}
              floorCount={floors.length} grid={grid} onClose={() => menus.onChange(null)} />
          </WorkspacePopover>
          <button type="button" className="sw-ws-button" aria-label="新增楼层" title="新增楼层" onClick={props.onAddFloor}>
            <Plus size={15} aria-hidden="true" /><span className="sw-ws-detail">新增楼层</span>
          </button>
          {props.onOpenLinks && <button type="button" className="sw-ws-button" aria-label="地图与入口"
            title="地图与入口" onClick={props.onOpenLinks}>
            <MapPinned size={15} aria-hidden="true" /><span className="sw-ws-detail">地图与入口</span>
          </button>}
          {assembly && <button type="button" className="sw-ws-button sw-ws-exit" title={'正在编辑「' + assembly.name + '」'}
            onClick={assembly.onExit}><LogOut size={14} aria-hidden="true" />退出建筑</button>}
        </>}
      </div>
      <div className="sw-ws-info">
        <div className="sw-ws-segments" role="group" aria-label="地图尺度">
          {gm ? <>
            <button type="button" aria-label="扩大地图" title="扩大当前楼层范围" onClick={props.onExpandMap}>扩图 · {size}</button>
            <button type="button" aria-label="战术网格" title="格距、类型、原点与单位" onClick={props.onEditGrid}>格距 · {gridLabel(grid)}</button>
          </> : <span>{size}</span>}
        </div>
        <MapLabelMenu key={JSON.stringify([view.floor.id, view.audience])} {...props.labels} view={view} />
        <span className="sw-ws-counts sw-map-counts">房间 {view.rooms.length} · 物件 {view.props.length}</span>
      </div>
    </div>
    {gm && props.hint && <p className="sw-ws-hint">
      <span className="sw-hint-keys">{props.hint}</span>
      <span className="sw-hint-touch">{props.touchHint ?? props.hint}</span>
    </p>}
  </footer>
}
