import { Check, ChevronDown, RotateCcw, X } from 'lucide-react'
import { useId, useState } from 'react'
import type { DistrictEditOverlay } from '@sceneweave/render-canvas2d'
import type { DistrictDraft } from '../district-session.js'
import { WORKSPACE_DISTRICT_INSERT_LABEL, WORKSPACE_DISTRICT_OPERATIONS } from './tool-registry.js'

interface DistrictCutInsertBarProps {
  draft: DistrictDraft
  overlay: DistrictEditOverlay
  canConfirm: boolean
  added: number
  removed: number
  onChange: (patch: Partial<DistrictDraft>) => void
  onConfirm: () => void
  onCancel: () => void
}

type Choice<T extends string> = readonly [T, string]

function Segments<T extends string>({ label, value, choices, onSelect }: {
  label: string
  value: T | undefined
  choices: readonly Choice<T>[]
  onSelect: (value: T) => void
}) {
  return <div className="sw-ws-segments" role="group" aria-label={label}>
    {choices.map(([choice, text]) => <button key={choice} type="button" aria-pressed={choice === value}
      onClick={() => { if (choice !== value) onSelect(choice) }}>{text}</button>)}
  </div>
}

const shapes: readonly Choice<DistrictDraft['shape']>[] = [['line', '直线'], ['smooth', '平滑折线'], ['freehand', '手绘曲线']]
const fillChoices: readonly Choice<DistrictDraft['fill']>[] = [
  ['auto', '自动兼容'], ['meadow', '草地'], ['forest', '森林'], ['village', '住宅'], ['blank', '留白'],
]
const pushChoices: readonly Choice<DistrictDraft['pushMode']>[] = [
  ['symmetric', '双侧均分'], ['push-positive', '推正侧'], ['push-negative', '推负侧'],
]

function ControlLabel({ label, shortLabel }: { label: string; shortLabel?: string }) {
  return shortLabel ? <>
    <span className="sw-ws-full-label">{label}</span>
    <span className="sw-ws-short-label">{shortLabel}</span>
  </> : <span>{label}</span>
}

function SelectChoice<T extends string>({ label, shortLabel, value, choices, onSelect }: {
  label: string; shortLabel: string; value: T; choices: readonly Choice<T>[]; onSelect: (value: T) => void
}) {
  return <label title={label}>
    <ControlLabel label={label} shortLabel={shortLabel} />
    <select aria-label={label} value={value} onChange={e => {
      const selected = choices.find(([choice]) => choice === e.currentTarget.value)
      if (selected) onSelect(selected[0])
    }}>
      {choices.map(([choice, text]) => <option key={choice} value={choice}>{text}</option>)}
    </select>
  </label>
}

function MillimetreControl({ label, shortLabel, value, limit, onSelect }: {
  label: string; shortLabel?: string; value: number; limit: number; onSelect: (value: number) => void
}) {
  const change = (metres: number) => {
    const mm = Math.round(metres * 1000)
    if (Number.isSafeInteger(mm) && mm > 0) onSelect(mm)
  }
  return <div className="sw-ws-district-distance" role="group" aria-label={label}>
    <ControlLabel label={label} shortLabel={shortLabel} />
    <input type="range" min={0.1} max={Math.max(limit, value / 1000)} step={0.1} value={value / 1000}
      aria-label={label + '滑块'} aria-valuetext={value / 1000 + ' 米'} onChange={e => change(e.currentTarget.valueAsNumber)} />
    <input type="number" min={0.001} step={0.001} value={value / 1000}
      aria-label={label + '（米）'} onChange={e => change(e.currentTarget.valueAsNumber)} /><span>m</span>
  </div>
}

function squareMetres(mm2: bigint): string {
  const hundredths = (mm2 + 5000n) / 10000n
  const decimals = String(hundredths % 100n).padStart(2, '0').replace(/0+$/, '')
  return String(hundredths / 100n) + (decimals ? '.' + decimals : '')
}

function InsertControls({ draft, onChange }: Pick<DistrictCutInsertBarProps, 'draft' | 'onChange'>) {
  const [expanded, setExpanded] = useState(false)
  const optionsId = useId()
  return <>
    <div className="sw-ws-insert-path">
      <div className="sw-ws-district-group" role="group" aria-label="作用条带">
        <Segments<DistrictDraft['scope']> label="作用范围" value={draft.scope} choices={[['floor', '整层'], ['strip', '框选条带']]}
          onSelect={scope => onChange({ scope, scopeMm: [], curveMm: [] })} />
        <Segments<DistrictDraft['axis']> label="推挤方向" value={draft.axis} choices={[['y', '纵向推开'], ['x', '横向推开']]}
          onSelect={axis => onChange({ axis, curveMm: [] })} />
        {draft.scope === 'strip' && !!draft.scopeMm.length && <button type="button" className="sw-ws-button"
          aria-label="重选条带" title="重选条带" onClick={() => onChange({ scopeMm: [], curveMm: [] })}>
          <RotateCcw size={14} aria-hidden="true" /><span>重选条带</span>
        </button>}
      </div>
      <div className="sw-ws-district-group" role="group" aria-label="单调切口">
        <Segments label="切口形状" value={draft.shape} choices={shapes} onSelect={shape => onChange({ shape, curveMm: [] })} />
        {!!draft.curveMm.length && <button type="button" className="sw-ws-button" aria-label="重画切口" title="重画切口"
          onClick={() => onChange({ curveMm: [] })}><RotateCcw size={14} aria-hidden="true" /><span>重画切口</span></button>}
      </div>
    </div>
    <div className="sw-ws-insert-tuning" role="group" aria-label="间距与填充">
      <MillimetreControl label="拉开距离" shortLabel="距离" value={draft.gapMm} limit={20} onSelect={gapMm => onChange({ gapMm })} />
      <button type="button" className="sw-ws-button sw-ws-insert-more" aria-expanded={expanded} aria-controls={optionsId}
        onClick={() => setExpanded(open => !open)}>
        更多参数<ChevronDown size={14} aria-hidden="true" />
      </button>
      <div className="sw-ws-insert-options" id={optionsId}>
        <SelectChoice label="推挤方式" shortLabel="推挤" value={draft.pushMode} choices={pushChoices} onSelect={pushMode => onChange({ pushMode })} />
        <SelectChoice label="新空腔填充" shortLabel="填充" value={draft.fill} choices={fillChoices} onSelect={fill => onChange({ fill })} />
        {draft.fill !== 'blank' && <>
          <label>种子<input type="number" aria-label="插块种子" step={1} value={draft.seed} onChange={e => {
            const seed = e.currentTarget.valueAsNumber
            if (Number.isSafeInteger(seed)) onChange({ seed })
          }} /></label>
          <label>
            <ControlLabel label="填充密度" shortLabel="密度" />
            <input aria-label="填充密度" type="range" min={0} max={100} value={draft.density} aria-valuetext={draft.density + '%'}
              onChange={e => onChange({ density: e.currentTarget.valueAsNumber })} />
            <span>{draft.density}%</span>
          </label>
        </>}
      </div>
    </div>
  </>
}

function cutHint(draft: DistrictDraft): string {
  switch (draft.mode) {
    case 'insert':
      if (draft.scope === 'strip' && !draft.scopeMm.length) return '拖动框选要推开的连续条带'
      if (!draft.curveMm.length) return '从条带一侧起笔，画到另一侧'
      return '调整距离与填充，检查推开后的地图'
    case 'split': return draft.curveMm.length ? '检查切缝与两个新区轮廓' : '从分区外起笔，画线穿过整个分区'
    case 'merge': return draft.targetId ? '检查共享接缝与合并轮廓' : '点击相邻分区作为合并目标'
    case 'transfer': return draft.targetId ? '围住靠近目标的边缘，划出要转入的区域' : '点击接收划转的相邻分区'
    case 'graft': return !draft.targetId ? '点击接收结构的目标分区' : draft.curveMm.length ? '检查搬迁预览，按需微调偏移' : '沿原分区边缘圈住要搬迁的结构'
    case 'erase': return '拖动清除分区填充，松手即生效'
    case 'restore': return '拖动恢复分区填充，松手即生效'
  }
}

export function DistrictCutInsertBar({ draft, overlay, canConfirm, added, removed, onChange, onConfirm, onCancel }: DistrictCutInsertBarProps) {
  const brush = draft.mode === 'erase' || draft.mode === 'restore'
  const insert = draft.mode === 'insert'
  const title = insert ? WORKSPACE_DISTRICT_INSERT_LABEL : WORKSPACE_DISTRICT_OPERATIONS.find(operation => operation.mode === draft.mode)?.label
  const metrics = overlay.metrics
  const diff = !!(added || removed) && <span className="sw-ws-district-diff">新增 {added} · 移除 {removed}</span>
  return <div className="sw-ws-district sw-ws-district-cut" role="group" aria-label={title} data-district-mode={draft.mode}>
    <div className="sw-ws-district-cut-head">
      <strong>{title}</strong>
      <div className="sw-ws-district-feedback" data-invalid={!!overlay.reason}>
        <span role="status">{overlay.reason ?? (metrics
          ? `新空腔 ${squareMetres(metrics.newCavityAreaMm2)} ㎡ · 扩图 ${squareMetres(metrics.floorAreaDeltaMm2)} ㎡ · 端口 ${overlay.ports?.length ?? 0} 个`
          : cutHint(draft))}</span>
        {insert && diff}
      </div>
      <div className="sw-ws-district-cut-actions">
        {!brush && <button type="button" className="sw-ws-button sw-ws-primary" data-district-confirm disabled={!canConfirm} onClick={onConfirm}>
          <Check size={14} aria-hidden="true" />{insert ? '确认插入' : '确认'}
        </button>}
        <button type="button" className="sw-ws-button" data-district-cancel onClick={onCancel}>
          <X size={14} aria-hidden="true" />{brush ? '结束画笔' : '取消'}
        </button>
      </div>
    </div>
    <div className="sw-ws-district-cut-controls">
      {insert && <InsertControls draft={draft} onChange={onChange} />}
      {brush && <div className="sw-ws-district-group">
        <Segments<'erase' | 'restore'> label="局部填充画笔" value={draft.mode === 'erase' ? 'erase' : 'restore'}
          choices={[['erase', '擦除'], ['restore', '恢复']]} onSelect={mode => onChange({ mode, radiusMm: draft.radiusMm })} />
        <MillimetreControl label="笔刷半径" value={draft.radiusMm} limit={12} onSelect={radiusMm => onChange({ radiusMm })} />
      </div>}
      {draft.mode === 'split' && <div className="sw-ws-district-group">
        <Segments label="切口形状" value={draft.shape} choices={shapes} onSelect={shape => onChange({ shape, curveMm: [] })} />
        {!!draft.curveMm.length && <button type="button" className="sw-ws-button" onClick={() => onChange({ curveMm: [] })}>重画切口</button>}
      </div>}
      {draft.mode === 'merge' && draft.targetId && <div className="sw-ws-district-group">
        <Segments<'source' | 'target'> label="保留规则" value={draft.ruleSource} choices={[['source', '保留原区规则'], ['target', '采用目标区规则']]}
          onSelect={ruleSource => onChange({ ruleSource })} />
        <button type="button" className="sw-ws-button" onClick={() => onChange({ targetId: undefined, ruleSource: undefined })}>重选目标</button>
      </div>}
      {draft.mode === 'transfer' && <div className="sw-ws-district-group">
        <Segments<DistrictDraft['transferMode']> label="划转内容" value={draft.transferMode} choices={[['preserve', '保留原内容'], ['replan', '按目标规则重填']]}
          onSelect={transferMode => onChange({ transferMode })} />
        {draft.targetId && <button type="button" className="sw-ws-button"
          onClick={() => onChange({ targetId: undefined, curveMm: [] })}>重选目标</button>}
      </div>}
      {draft.mode === 'graft' && draft.targetId && <div className="sw-ws-district-group" role="group" aria-label="结构搬迁">
        {(['x', 'y'] as const).map(axis => <label key={axis}>偏移 {axis.toUpperCase()}（米）
          <input type="number" step={0.001} value={draft.offsetMm[axis] / 1000} onChange={e => {
            const mm = Math.round(e.currentTarget.valueAsNumber * 1000)
            if (Number.isSafeInteger(mm)) onChange({ offsetMm: { ...draft.offsetMm, [axis]: mm } })
          }} />
        </label>)}
        <button type="button" className="sw-ws-button"
          onClick={() => onChange({ targetId: undefined, curveMm: [], offsetMm: { x: 0, y: 0 } })}>重选目标</button>
        {!!draft.curveMm.length && <button type="button" className="sw-ws-button"
          onClick={() => onChange({ curveMm: [] })}>重画搬迁范围</button>}
      </div>}
      {!insert && diff}
    </div>
  </div>
}
