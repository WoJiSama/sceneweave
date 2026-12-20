import { BookmarkPlus, ChevronDown, Copy, RotateCw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { TacticalGridV2, UserLayerV2, Visibility } from '@sceneweave/core'
import { CREATION_THEME_LABELS } from '../pack-registry.js'
import { LengthField } from './LengthField.js'

export interface MultiSelectionSummaryItem {
  id: string
  kindLabel: string
  name: string
}

export interface MultiInspectorProps {
  items: readonly MultiSelectionSummaryItem[]
  layers: readonly UserLayerV2[]
  grid: TacticalGridV2
  locked?: boolean
  lockedReason?: string
  supportsPack?: boolean
  supportsElevation?: boolean
  supportsVisibility?: boolean
  onSetLayer: (layerId: string | undefined) => void
  onSetVisibility: (visibility: Visibility) => void
  onSetPack: (packId: string | undefined) => void
  onAdjustElevation: (deltaMm: number) => void
  onRotate90: () => void
  onDuplicate: () => void
  onSaveTemplate?: () => void
  onDelete: () => void
}

export function MultiInspector({
  items,
  layers,
  grid,
  locked,
  lockedReason,
  supportsPack = true,
  supportsElevation = true,
  supportsVisibility = true,
  onSetLayer,
  onSetVisibility,
  onSetPack,
  onAdjustElevation,
  onRotate90,
  onDuplicate,
  onSaveTemplate,
  onDelete,
}: MultiInspectorProps) {
  const [deltaMm, setDeltaMm] = useState(0)

  return (
    <section className="sw-panel-section" aria-label="多选批量编辑">
      <h3>已选中 {items.length} 个对象</h3>
      {locked && <span className="sw-lock-badge">{lockedReason ?? '包含已锁定对象，部分操作不可用'}</span>}
      <fieldset className="sw-locked-fields" disabled={locked}>
        <label className="sw-field">
          <span>批量修改图层</span>
          <select defaultValue="" onChange={event => {
            const value = event.currentTarget.value
            if (value === '__keep__') return
            onSetLayer(value === '__default__' ? undefined : value)
            event.currentTarget.value = '__keep__'
          }}>
            <option value="__keep__">保持原样</option>
            <option value="__default__">默认图层</option>
            {layers.map(layer => (
              <option key={layer.id} value={layer.id}>{layer.name}</option>
            ))}
          </select>
        </label>

        {supportsVisibility && (
          <div className="sw-inspector-row">
            <button type="button" className="sw-button" onClick={() => onSetVisibility('public')}>
              批量公开
            </button>
            <button type="button" className="sw-button" onClick={() => onSetVisibility('gm')}>
              批量仅主持人可见
            </button>
          </div>
        )}

        {supportsPack && (
          <label className="sw-field">
            <span>批量主题风格</span>
            <select defaultValue="__keep__" onChange={event => {
              const value = event.currentTarget.value
              if (value === '__keep__') return
              onSetPack(value === '__default__' ? undefined : value)
              event.currentTarget.value = '__keep__'
            }}>
              <option value="__keep__">保持原样</option>
              <option value="__default__">跟随地图主题</option>
              {Object.entries(CREATION_THEME_LABELS).map(([id, text]) => (
                <option key={id} value={id}>{text}</option>
              ))}
            </select>
          </label>
        )}

        {supportsElevation && (
          <div className="sw-inspector-grid-2">
            <LengthField
              label="批量增减高度"
              valueMm={deltaMm}
              minMm={-20000}
              maxMm={20000}
              stepMm={100}
              grid={grid}
              disabled={locked}
              onCommit={setDeltaMm}
            />
            <button
              type="button"
              className="sw-button"
              disabled={deltaMm === 0}
              onClick={() => {
                if (deltaMm !== 0) {
                  onAdjustElevation(deltaMm)
                  setDeltaMm(0)
                }
              }}
            >
              应用高度偏移
            </button>
          </div>
        )}

        <div className="sw-inspector-actions">
          <button type="button" className="sw-button" onClick={onRotate90}>
            <RotateCw size={14} aria-hidden="true" /> 旋转 90°
          </button>
          <button type="button" className="sw-button" onClick={onDuplicate}>
            <Copy size={14} aria-hidden="true" /> 复制
          </button>
          {onSaveTemplate && (
            <button type="button" className="sw-button" onClick={onSaveTemplate}>
              <BookmarkPlus size={14} aria-hidden="true" /> 存为布景模板
            </button>
          )}
          <button type="button" className="sw-button sw-button-danger" onClick={onDelete}>
            <Trash2 size={14} aria-hidden="true" /> 删除所选
          </button>
        </div>

        <details className="sw-collapsible-section">
          <summary className="sw-collapsible-summary">
            <span>已选对象清单（{items.length}）</span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <div className="sw-collapsible-body" style={{ paddingTop: 8 }}>
            <ul className="sw-inspector-summary-list">
              {items.map(item => (
                <li key={item.id}>
                  <span>{item.name}</span>
                  <small>{item.kindLabel}</small>
                </li>
              ))}
            </ul>
          </div>
        </details>
      </fieldset>
    </section>
  )
}
