import { BookmarkPlus, ChevronDown, Trash2 } from 'lucide-react'
import type { NoteV2, TacticalGridV2, UserLayerV2 } from '@sceneweave/core'
import { LengthField } from './LengthField.js'

const NOTE_KIND_LABELS: Readonly<Record<NoteV2['kind'], string>> = {
  note: '注记',
  clue: '线索',
  label: '标注',
}

export interface NoteInspectorProps {
  note: NoteV2
  grid: TacticalGridV2
  layers: readonly UserLayerV2[]
  locked?: boolean
  lockedReason?: string
  onUpdate: (patch: Partial<NoteV2>) => void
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
  onSaveTemplate,
  onDelete,
}: NoteInspectorProps) {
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
