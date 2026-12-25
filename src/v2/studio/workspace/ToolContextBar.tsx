import { ChevronDown, Link2, Magnet, Settings2 } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Audience, Id, WorldRelationsConfigV2 } from '@sceneweave/core'
import type { WorkspaceCategory } from './tool-registry.js'
import { resolveContextBarMode, type WorkspaceLayout } from './workspace-layout.js'
import { WorkspacePopover, type WorkspaceMenus } from './WorkspaceTopBar.js'

export interface SelectionOwner {
  kind: 'district' | 'building'
  /** areaId for a district, buildingId for a building. */
  id: Id
  name: string
}

export interface WorkspaceDrawingParams {
  controls: ReactNode
  snapSummary?: string
  snapOptions: ReactNode
  relations?: WorldRelationsConfigV2
  onRelationsChange: (patch: Partial<WorldRelationsConfigV2>) => void
}

export interface ToolContextBarProps {
  layout: WorkspaceLayout
  category: WorkspaceCategory
  audience: Audience
  menus: WorkspaceMenus
  activeDraft?: {
    controls?: ReactNode
    pointCount: number
    canFinish: boolean
    onUndoPoint: () => void
    onFinish: () => void
    onCancel: () => void
  }
  previewingGeneration?: ReactNode
  drawingParams?: WorkspaceDrawingParams
  selectionQuick?: {
    label: string
    actions: ReactNode
    owners?: readonly SelectionOwner[]
  }
  onPromoteSelection: (owner: SelectionOwner) => void
  emptyHint?: string
  onOpenSettings: () => void
}

const relationOptions = [
  ['autoBridge', '道路过河搭桥'], ['autoRoadDoor', '道路穿墙开门'], ['autoRoomFusion', '连接相交房间'],
  ['autoPropJoin', '拼接家具与围栏'], ['autoMount', '挂接灯具与墙饰'], ['autoWaterMerge', '合并水域与生成跌水'],
  ['autoWaterfront', '搭建水上桩基与挑台'], ['autoVegetation', '植被避让与墙脚绿化'],
] as const

function DrawingConstraints({ params, menus, drafting }: {
  params: WorkspaceDrawingParams
  menus: WorkspaceMenus
  drafting: boolean
}) {
  const { relations, onRelationsChange, snapSummary = '智能吸附' } = params
  const enabled = !!relations?.enabled
  return <div className="sw-ws-constraints" role="group" aria-label="实时约束">
    <WorkspacePopover menus={menus} name="snap" label="吸附设置" panelLabel="吸附选项" role="group"
      title={snapSummary + ' · 按住 Alt 临时绕过吸附，门窗仍须附墙'}
      trigger={<><Magnet size={15} aria-hidden="true" /><span>{snapSummary}</span><ChevronDown size={12} aria-hidden="true" /></>}>
      {params.snapOptions}
    </WorkspacePopover>
    {!drafting && <>
      <button type="button" className="sw-ws-button" aria-label="智能空间联动" aria-pressed={enabled}
        title={enabled ? '关闭智能空间联动' : '开启智能空间联动'} onClick={() => onRelationsChange({ enabled: !enabled })}>
        <Link2 size={15} aria-hidden="true" /><span>智能空间联动</span>
      </button>
      <WorkspacePopover menus={menus} name="relations" label="智能空间联动设置" role="group"
        trigger={<ChevronDown size={14} aria-hidden="true" />}>
        <strong>智能空间联动</strong>
        {!enabled && <span>开启联动后可调整以下选项</span>}
        {relationOptions.map(([key, label]) =>
          <label className="sw-check" key={key}>
            <input type="checkbox" disabled={!enabled} checked={relations?.[key] !== false}
              onChange={event => onRelationsChange({ [key]: event.currentTarget.checked })} />{label}
          </label>)}
      </WorkspacePopover>
    </>}
  </div>
}

export function ToolContextBar(props: ToolContextBarProps) {
  const { layout, audience, activeDraft, previewingGeneration, drawingParams, selectionQuick } = props
  const mode = resolveContextBarMode({
    audience, activeDraft: !!activeDraft, previewingGeneration: !!previewingGeneration,
    drawingParams: !!drawingParams, selectionQuick: !!selectionQuick,
  })
  return <aside className="sw-ws-context" aria-label="画布快捷属性" data-layout={layout}
    data-context-mode={mode} data-category={mode === 'player' ? undefined : props.category}>
    <div className="sw-ws-track" key={mode}>
      {mode === 'player' && <span>玩家视图 · 只读</span>}
      {mode === 'activeDraft' && activeDraft && <>
        {activeDraft.controls}
        <strong role="status">已定 {activeDraft.pointCount} 点</strong>
        <button type="button" className="sw-ws-button" disabled={activeDraft.pointCount === 0}
          onClick={activeDraft.onUndoPoint}>退一点</button>
        <button type="button" className="sw-ws-button sw-ws-primary" disabled={!activeDraft.canFinish}
          onClick={activeDraft.onFinish}>完成绘制</button>
        <button type="button" className="sw-ws-button" onClick={activeDraft.onCancel}>取消绘制</button>
      </>}
      {mode === 'previewingGeneration' && previewingGeneration}
      {mode === 'drawingParams' && drawingParams?.controls}
      {mode === 'selectionQuick' && selectionQuick && <>
        <strong className="sw-ws-selection" title={selectionQuick.label}>{selectionQuick.label}</strong>
        {selectionQuick.owners?.map(owner => {
          const label = (owner.kind === 'district' ? '所属分区：' : '所属建筑：') + owner.name
          return <button key={owner.kind + owner.id} type="button" className="sw-ws-button sw-ws-owner"
            title={label} onClick={() => props.onPromoteSelection(owner)}><span>{label}</span></button>
        })}
        {selectionQuick.actions}
      </>}
      {mode === 'emptyHint' && <span>{props.emptyHint ?? '点击选择对象 · 拖动画布平移'}</span>}
    </div>
    {(mode === 'drawingParams' || mode === 'activeDraft') && drawingParams &&
      <DrawingConstraints params={drawingParams} menus={props.menus} drafting={mode === 'activeDraft'} />}
    {mode !== 'player' && mode !== 'previewingGeneration' && layout === 'canvas' &&
      <button type="button" className="sw-ws-button sw-ws-settings" aria-label="全部设置" title="全部设置" onClick={props.onOpenSettings}>
        <Settings2 size={15} aria-hidden="true" /><span>全部设置</span>
      </button>}
  </aside>
}
