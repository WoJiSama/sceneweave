import { BookmarkPlus, ChevronDown, Spline, Trash2 } from 'lucide-react'
import type { MapLetteringStyle, NotePinTone, NoteV2, TacticalGridV2, UserLayerV2 } from '@sceneweave/core'
import { LengthField } from './LengthField.js'

const NOTE_KIND_LABELS: Readonly<Record<NoteV2['kind'], string>> = {
  note: '注记',
  clue: '线索',
  label: '标注',
}

const PIN_TONE_OPTIONS: readonly { id: NotePinTone; label: string; hex: string }[] = [
  { id: 'crimson', label: '绛红', hex: '#9e2a2b' },
  { id: 'amber', label: '琥珀', hex: '#b87324' },
  { id: 'cobalt', label: '钴蓝', hex: '#2d5b8e' },
  { id: 'emerald', label: '翠绿', hex: '#2e6b4f' },
  { id: 'slate', label: '岩灰', hex: '#4b5563' },
]

const LETTERING_STYLE_OPTIONS: readonly { id: MapLetteringStyle; label: string }[] = [
  { id: 'region', label: '大区标题' },
  { id: 'river', label: '河流水系' },
  { id: 'road', label: '道路古道' },
  { id: 'landmark', label: '地标铭文' },
  { id: 'banner', label: '卷轴横幅' },
]

export interface NoteInspectorProps {
  note: NoteV2
  grid: TacticalGridV2
  layers: readonly UserLayerV2[]
  locked?: boolean
  lockedReason?: string
  onUpdate: (patch: Partial<NoteV2>) => void
  onSnapCurveToHost?: () => void
  onSaveTemplate?: () => void
  onDelete: () => void
}

export function NoteInspector({
  note,
  grid,
  layers,
  locked,
  lockedReason,
  onUpdate,
  onSnapCurveToHost,
  onSaveTemplate,
  onDelete,
}: NoteInspectorProps) {
  const pinEnabled = note.pinNumber !== undefined
  const activeTone: NotePinTone = note.pinTone ?? 'crimson'
  const fontScale = note.fontScale ?? 1
  const hasCurve = (note.curvePointsMm?.length ?? 0) > 0

  return (
    <section className="sw-panel-section" aria-label="所选注记">
      <h3>所选注记</h3>
      {locked && <span className="sw-lock-badge">{lockedReason ?? '所属图层已锁定，无法编辑'}</span>}
      <fieldset className="sw-locked-fields" disabled={locked}>
        <label className="sw-field">
          <span>标题</span>
          <input
            key={`${note.id}-title-${note.title ?? ''}`}
            type="text"
            maxLength={100}
            defaultValue={note.title ?? ''}
            placeholder="例如：吧台暗格"
            onBlur={event => {
              const title = event.currentTarget.value.trim() || undefined
              if (title !== note.title) onUpdate({ title })
            }}
          />
        </label>

        <div className="sw-length-field">
          <span>类型</span>
          <div className="sw-segmented" role="group" aria-label="注记类型">
            {(Object.entries(NOTE_KIND_LABELS) as [NoteV2['kind'], string][]).map(([kind, label]) => (
              <button key={kind} type="button" aria-pressed={note.kind === kind} onClick={() => onUpdate({ kind })}>
                {label}
              </button>
            ))}
          </div>
        </div>

        <label className="sw-length-field">
          <span>正文内容</span>
          <textarea
            key={`${note.id}-text-${note.text}`}
            className="sw-inspector-textarea"
            rows={4}
            maxLength={2000}
            defaultValue={note.text}
            placeholder="输入备注、调查线索或地标说明…"
            onBlur={event => {
              const text = event.currentTarget.value
              if (text !== note.text) onUpdate({ text })
            }}
          />
        </label>

        <div className="sw-inspector-preset-panel" aria-label="遭遇编号图钉">
          <h4>遭遇编号图钉</h4>
          <label className="sw-check">
            <input
              type="checkbox"
              checked={pinEnabled}
              onChange={event => {
                if (event.currentTarget.checked) {
                  onUpdate({ pinNumber: note.pinNumber ?? 1, pinTone: note.pinTone ?? 'crimson' })
                } else {
                  onUpdate({ pinNumber: undefined })
                }
              }}
            />
            启用编号图钉
          </label>
          {pinEnabled && (
            <>
              <label className="sw-field">
                <span>图钉编号</span>
                <input
                  key={`${note.id}-pin-${note.pinNumber}`}
                  type="number"
                  aria-label="图钉编号"
                  min={1}
                  max={99}
                  step={1}
                  defaultValue={note.pinNumber}
                  onChange={event => {
                    const value = Math.round(event.currentTarget.valueAsNumber)
                    if (Number.isFinite(value) && value >= 1 && value <= 99 && value !== note.pinNumber) {
                      onUpdate({ pinNumber: value })
                    }
                  }}
                />
              </label>
              <div className="sw-length-field">
                <span>图钉配色</span>
                <div className="sw-inspector-swatches" role="group" aria-label="图钉配色">
                  {PIN_TONE_OPTIONS.map(tone => (
                    <button
                      key={tone.id}
                      type="button"
                      className="sw-swatch-btn"
                      data-pin-tone={tone.id}
                      aria-label={`图钉配色：${tone.label}`}
                      aria-pressed={activeTone === tone.id}
                      title={tone.label}
                      onClick={() => onUpdate({ pinTone: tone.id })}
                    >
                      <i style={{ background: tone.hex }} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        {note.kind === 'label' && (
          <div className="sw-inspector-preset-panel" aria-label="地图文字排版">
            <h4>地图文字排版</h4>
            <label className="sw-field">
              <span>字形样式</span>
              <select
                aria-label="字形样式"
                value={note.labelStyle ?? 'landmark'}
                onChange={event => onUpdate({ labelStyle: event.currentTarget.value as MapLetteringStyle })}
              >
                {LETTERING_STYLE_OPTIONS.map(option => (
                  <option key={option.id} value={option.id}>{option.label}</option>
                ))}
              </select>
            </label>
            <label className="sw-length-field">
              <span>字号倍率 <strong>{fontScale.toFixed(1)}×</strong></span>
              <input
                type="range"
                aria-label="字号倍率"
                min={0.5}
                max={3}
                step={0.1}
                value={fontScale}
                aria-valuetext={`${fontScale.toFixed(1)}×`}
                style={{ accentColor: 'var(--sw-gold)' }}
                onChange={event => onUpdate({ fontScale: Number(event.currentTarget.valueAsNumber.toFixed(1)) })}
              />
            </label>
            {(onSnapCurveToHost || hasCurve) && (
              <div className="sw-inspector-row">
                {onSnapCurveToHost && (
                  <button type="button" className="sw-button" onClick={onSnapCurveToHost}>
                    <Spline size={13} aria-hidden="true" /> 贴合附近道路/河道弯曲
                  </button>
                )}
                {hasCurve && (
                  <button
                    type="button"
                    className="sw-button"
                    onClick={() => onUpdate({ curvePointsMm: undefined })}
                  >
                    清除弯曲路径
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <div className="sw-inspector-row">
          <button
            type="button"
            className="sw-button"
            aria-pressed={note.visibility === 'public'}
            onClick={() => onUpdate({ visibility: note.visibility === 'gm' ? 'public' : 'gm' })}
          >
            {note.visibility === 'gm' ? '设为公开标签' : '设为仅主持人可见'}
          </button>
          {note.visibility === 'gm' && <span className="sw-inspector-badge-gm">仅主持人可见</span>}
        </div>

        <label className="sw-field">
          <span>所属图层</span>
          <select
            aria-label="所属图层"
            value={note.layerId ?? ''}
            onChange={event => onUpdate({ layerId: event.currentTarget.value || undefined })}
          >
            <option value="">默认图层</option>
            {layers.map(layer => (
              <option key={layer.id} value={layer.id} disabled={layer.locked}>{layer.name}</option>
            ))}
          </select>
        </label>

        <div className="sw-inspector-actions">
          {onSaveTemplate && (
            <button type="button" className="sw-button" onClick={onSaveTemplate}>
              <BookmarkPlus size={14} aria-hidden="true" /> 存为布景模板
            </button>
          )}
          <button type="button" className="sw-button sw-button-danger" onClick={onDelete}>
            <Trash2 size={14} aria-hidden="true" /> 删除注记
          </button>
        </div>

        <details className="sw-collapsible-section">
          <summary className="sw-collapsible-summary">
            <span>高级选项</span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className="sw-collapsible-body" style={{ paddingTop: 8 }}>
            <div className="sw-inspector-grid-2">
              <LengthField
                label="坐标 X"
                valueMm={note.positionMm.x}
                grid={grid}
                disabled={locked}
                onCommit={x => onUpdate({ positionMm: { x, y: note.positionMm.y } })}
              />
              <LengthField
                label="坐标 Y"
                valueMm={note.positionMm.y}
                grid={grid}
                disabled={locked}
                onCommit={y => onUpdate({ positionMm: { x: note.positionMm.x, y } })}
              />
            </div>
          </div>
        </details>
      </fieldset>
    </section>
  )
}
