import type { DistrictV2, Id } from '@sceneweave/core'
import type { DrawShapeMode } from '@sceneweave/render-canvas2d'
import type { DistrictMode } from '../district-session.js'
import { WORKSPACE_DISTRICT_ACTIONS, WORKSPACE_DISTRICT_INSERT_LABEL, WORKSPACE_DISTRICT_OPERATIONS, type WorkspaceIntent } from './tool-registry.js'

type ForestRole = NonNullable<Extract<WorkspaceIntent, { kind: 'drawDistrict' }>['forestRole']>
type DistrictShape = Extract<DrawShapeMode, 'rect' | 'polygon' | 'freehand'>
type DistrictSettings = Pick<DistrictV2, 'kind' | 'density' | 'seed'>

export interface DistrictDrawingSettings extends DistrictSettings {
  shape: DistrictShape
  forestRole?: ForestRole
  side: DistrictV2['side']
  /** No bound road means the planner will lay a main street. */
  roadId?: Id
}

export type DistrictInlineBarProps = {
  disabled?: boolean
  onReroll: () => void
} & ({
  mode: 'draw'
  value: DistrictDrawingSettings
  roads?: readonly { id: Id; name: string }[]
  onChange: (patch: Partial<DistrictDrawingSettings>) => void
  canConfirm: boolean
  onConfirm: () => void
  onCancel: () => void
} | {
  mode: 'edit'
  value: DistrictSettings
  onChange: (patch: Partial<DistrictSettings>) => void
  onDetach: () => void
  onMakePattern: () => void
  onSwitchPattern: () => void
  onOperation?: (mode: Exclude<DistrictMode, 'insert'>) => void
  canGraft?: boolean
  activeOperation?: DistrictMode
})

const purposes = [['meadow', '草地'], ['forest', '森林'], ['village', '住宅区']] as const
const shapes = [['rect', '矩形'], ['polygon', '多边形'], ['freehand', '手绘']] as const
const forestRoles = [['backdrop', '背景景观'], ['solid', '实体阻挡']] as const

export function DistrictActions({ onIntent, onInsert }: { onIntent: (intent: WorkspaceIntent) => void; onInsert?: () => void }) {
  return <div className="sw-ws-segments" data-category="districts" role="group" aria-label="分区填充">
    {WORKSPACE_DISTRICT_ACTIONS.map((action, index) => <button key={action.label} type="button"
      className={index === 0 ? 'sw-ws-district-primary' : undefined}
      data-district-action={index === 0 ? 'draw' : 'targetKind' in action.intent && action.intent.targetKind === 'road' ? 'fill-road' : 'fill'}
      onClick={() => onIntent(action.intent)}>{action.label}</button>)}
    {onInsert && <button type="button" data-district-action="insert"
      onClick={onInsert}>{WORKSPACE_DISTRICT_INSERT_LABEL}</button>}
  </div>
}

export function DistrictInlineBar(props: DistrictInlineBarProps) {
  const { kind, seed, density } = props.value
  return <div className="sw-ws-district" role="group" data-category="districts" data-mode={props.mode}
    aria-label={props.mode === 'draw' ? '画分区' : '编辑分区'}>
    <fieldset disabled={props.disabled}>
      {props.mode === 'edit' && props.onOperation && <div className="sw-ws-segments" role="group" aria-label="分区剪拼">
        {WORKSPACE_DISTRICT_OPERATIONS.filter(operation => operation.mode !== 'graft' || props.canGraft).map(operation =>
          <button key={operation.mode} type="button" data-district-action={operation.mode} aria-pressed={props.activeOperation === operation.mode}
            onClick={() => props.onOperation?.(operation.mode)}>{operation.label}</button>)}
      </div>}
      <div className="sw-ws-segments" role="group" aria-label="分区用途">
        {purposes.map(([value, label]) => <button type="button" key={value} aria-pressed={kind === value}
          onClick={() => props.onChange({ kind: value })}>{label}</button>)}
      </div>
      {props.mode === 'draw' && kind === 'forest' && <div className="sw-ws-segments" role="group" aria-label="森林模式">
        {forestRoles.map(([role, label]) => <button type="button" key={role}
          aria-pressed={(props.value.forestRole ?? 'backdrop') === role}
          onClick={() => props.onChange({ forestRole: role })}>{label}</button>)}
      </div>}
      <label>植被密度
        <input type="range" aria-label="植被密度" min={0} max={100} step={1} value={density} aria-valuetext={density + '%'}
          onChange={event => props.onChange({ density: event.currentTarget.valueAsNumber })} />
        <span>{density}%</span>
      </label>
      <label>种子<input type="number" step={1} value={seed} aria-label="种子" onChange={event => {
        const next = event.currentTarget.valueAsNumber
        if (Number.isSafeInteger(next)) props.onChange({ seed: next })
      }} /></label>
      <button type="button" className="sw-ws-button" aria-label="重抽种子" onClick={props.onReroll}>
        <span aria-hidden="true">🎲</span>重抽种子
      </button>
      {props.mode === 'draw' ? <>
        <div className="sw-ws-segments" role="group" aria-label="绘制形状">
          {shapes.map(([shape, label]) => <button type="button" key={shape} aria-pressed={props.value.shape === shape}
            onClick={() => props.onChange({ shape })}>{label}</button>)}
        </div>
        {kind === 'village' && <>
          <label>道路侧
            <select value={props.value.side} aria-label="道路侧" onChange={event =>
              props.onChange({ side: event.currentTarget.value as DistrictV2['side'] })}>
              <option value="both">两侧</option><option value="left">左侧</option><option value="right">右侧</option>
            </select>
          </label>
          <select value={props.value.roadId ?? ''} aria-label="沿路建房" onChange={event =>
            props.onChange({ roadId: event.currentTarget.value || undefined })}>
            <option value="">自动铺街</option>
            {props.roads?.map(road => <option key={road.id} value={road.id}>{road.name}</option>)}
          </select>
        </>}
      </> : <>
        <button type="button" className="sw-ws-button" onClick={props.onDetach}>解除自动填充（保留实体）</button>
        <button type="button" className="sw-ws-button" onClick={props.onMakePattern}>制作街道样板</button>
        <button type="button" className="sw-ws-button" onClick={props.onSwitchPattern}>切换街道样板</button>
      </>}
    </fieldset>
    {props.mode === 'draw' && <>
      <button type="button" className="sw-ws-button sw-ws-primary" disabled={props.disabled || !props.canConfirm}
        onClick={props.onConfirm}>确认</button>
      <button type="button" className="sw-ws-button" onClick={props.onCancel}>取消</button>
    </>}
  </div>
}
