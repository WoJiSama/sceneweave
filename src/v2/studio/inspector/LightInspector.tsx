import { BookmarkPlus, ChevronDown, Trash2 } from 'lucide-react'
import type { LightV2, TacticalGridV2, UserLayerV2 } from '@sceneweave/core'
import { LengthField, NumberField } from './LengthField.js'

export const LIGHT_SWATCHES = [
  { label: '暖火光', color: '#ffd08e' },
  { label: '烛光', color: '#ffb35c' },
  { label: '日光白', color: '#fff4e0' },
  { label: '赛博青', color: '#5ef2ff' },
  { label: '秘法紫', color: '#b67cff' },
] as const

export interface LightInspectorProps {
  light: LightV2
  grid: TacticalGridV2
  layers: readonly UserLayerV2[]
  roomName?: string
  locked?: boolean
  lockedReason?: string
  onUpdate: (patch: Partial<LightV2>) => void
  onSaveTemplate?: () => void
  onDelete: () => void
}

export function LightInspector({
  light,
  grid,
  layers,
  roomName,
  locked,
  lockedReason,
  onUpdate,
  onSaveTemplate,
  onDelete,
}: LightInspectorProps) {
  return (
    <section className="sw-panel-section" aria-label="所选光源">
      <h3>所选光源</h3>
      {locked && <span className="sw-lock-badge">{lockedReason ?? '所属图层已锁定，无法编辑'}</span>}
      <fieldset className="sw-locked-fields" disabled={locked}>
        <div className="sw-length-field">
          <span>光源颜色</span>
          <div className="sw-color-row">
            <input
              type="color"
              aria-label="光源颜色"
              value={/^#[0-9a-f]{6}$/i.test(light.color) ? light.color : '#ffd08e'}
              onChange={event => onUpdate({ color: event.currentTarget.value })}
            />
            <div className="sw-inspector-swatches" role="group" aria-label="快捷光色">
              {LIGHT_SWATCHES.map(swatch => (
                <button
                  key={swatch.color}
                  type="button"
                  className="sw-swatch-btn"
                  title={swatch.label}
                  aria-label={swatch.label}
                  aria-pressed={light.color.toLowerCase() === swatch.color}
                  onClick={() => onUpdate({ color: swatch.color })}
                >
                  <i style={{ background: swatch.color }} />
                </button>
              ))}
            </div>
            <small className="sw-muted" style={{ fontVariantNumeric: 'tabular-nums' }}>{light.color.toUpperCase()}</small>
          </div>
        </div>

        <div className="sw-inspector-grid-2">
          <LengthField
            label="照射半径"
            valueMm={light.radiusMm}
            minMm={500}
            maxMm={40000}
            stepMm={500}
            grid={grid}
            disabled={locked}
            onCommit={radiusMm => onUpdate({ radiusMm })}
          />
          <NumberField
            label="光照强度"
            value={light.intensity}
            min={0.1}
            max={10}
            step={0.1}
            disabled={locked}
            onCommit={intensity => onUpdate({ intensity })}
          />
          <LengthField
            label="离地高度"
            valueMm={light.elevationMm}
            minMm={0}
            maxMm={12000}
            stepMm={100}
            grid={grid}
            disabled={locked}
            onCommit={elevationMm => onUpdate({ elevationMm })}
          />
          <NumberField
            label="闪烁强度"
            value={light.flicker ?? 0}
            min={0}
            max={1}
            step={0.05}
            disabled={locked}
            onCommit={flicker => onUpdate({ flicker })}
          />
        </div>

        <label className="sw-check">
          <input
            type="checkbox"
            checked={light.visibility === 'gm'}
            onChange={event => onUpdate({ visibility: event.currentTarget.checked ? 'gm' : 'public' })}
          />
          <span>仅主持人可见</span>
        </label>

        <label className="sw-field">
          <span>所属图层</span>
          <select
            aria-label="所属图层"
            value={light.layerId ?? ''}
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
            <Trash2 size={14} aria-hidden="true" /> 删除光源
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
                valueMm={light.positionMm.x}
                grid={grid}
                disabled={locked}
                onCommit={x => onUpdate({ positionMm: { x, y: light.positionMm.y } })}
              />
              <LengthField
                label="坐标 Y"
                valueMm={light.positionMm.y}
                grid={grid}
                disabled={locked}
                onCommit={y => onUpdate({ positionMm: { x: light.positionMm.x, y } })}
              />
            </div>
            <div className="sw-inspector-readonly">
              <span>归属房间：<strong>{roomName ?? '户外 / 未绑定'}</strong></span>
            </div>
          </div>
        </details>
      </fieldset>
    </section>
  )
}

export interface LightToolPreset {
  color: string
  radiusMm: number
  intensity: number
  elevationMm: number
  flicker: number
  visibility: LightV2['visibility']
}

export interface LightToolPresetsProps {
  preset: LightToolPreset
  grid: TacticalGridV2
  onChange: (next: LightToolPreset) => void
}

export function LightToolPresets({ preset, grid, onChange }: LightToolPresetsProps) {
  return (
    <div className="sw-inspector-preset-panel" role="group" aria-label="放置光源预设">
      <h4>新光源预设</h4>
      <div className="sw-color-row">
        <input
          type="color"
          aria-label="预设光色"
          value={/^#[0-9a-f]{6}$/i.test(preset.color) ? preset.color : '#ffd08e'}
          onChange={event => onChange({ ...preset, color: event.currentTarget.value })}
        />
        <div className="sw-inspector-swatches">
          {LIGHT_SWATCHES.map(swatch => (
            <button
              key={swatch.color}
              type="button"
              className="sw-swatch-btn"
              title={swatch.label}
              aria-label={swatch.label}
              aria-pressed={preset.color.toLowerCase() === swatch.color}
              onClick={() => onChange({ ...preset, color: swatch.color })}
            >
              <i style={{ background: swatch.color }} />
            </button>
          ))}
        </div>
      </div>
      <div className="sw-inspector-grid-2">
        <LengthField label="半径" valueMm={preset.radiusMm} minMm={500} maxMm={40000} stepMm={500} grid={grid}
          onCommit={radiusMm => onChange({ ...preset, radiusMm })} />
        <NumberField label="强度" value={preset.intensity} min={0.1} max={10} step={0.1}
          onCommit={intensity => onChange({ ...preset, intensity })} />
        <LengthField label="高度" valueMm={preset.elevationMm} minMm={0} maxMm={12000} stepMm={100} grid={grid}
          onCommit={elevationMm => onChange({ ...preset, elevationMm })} />
        <NumberField label="闪烁" value={preset.flicker} min={0} max={1} step={0.05}
          onCommit={flicker => onChange({ ...preset, flicker })} />
      </div>
      <label className="sw-check">
        <input
          type="checkbox"
          checked={preset.visibility === 'gm'}
          onChange={event => onChange({ ...preset, visibility: event.currentTarget.checked ? 'gm' : 'public' })}
        />
        <span>默认仅主持人可见</span>
      </label>
    </div>
  )
}
