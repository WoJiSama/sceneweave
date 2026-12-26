import { ChevronDown, Dices, RotateCw, Trash2 } from 'lucide-react'
import type { DecalKind, DecalV2, TacticalGridV2, UserLayerV2 } from '@sceneweave/core'
import { LengthField } from './LengthField.js'

export const DECAL_KIND_LABELS: Readonly<Record<DecalKind, string>> = {
  bloodstain: '血迹溅落',
  scorch: '焦痕爆坑',
  'floor-crack': '地面裂纹',
  'arcane-circle': '奥术法阵',
  'woven-rug': '织纹地毯',
  footprints: '泥泞脚印',
  'wagon-ruts': '车辙轮印',
  rubble: '碎石瓦砾',
  'oil-puddle': '油渍水洼',
  'chalk-sigil': '粉笔印记',
}

const DECAL_TINT_SWATCHES: readonly { hex: string; label: string }[] = [
  { hex: '#7c191f', label: '暗红' },
  { hex: '#24201c', label: '炭黑' },
  { hex: '#3869a8', label: '蔚蓝' },
  { hex: '#b8862d', label: '金赭' },
  { hex: '#2f5d3a', label: '墨绿' },
  { hex: '#f0ead8', label: '粉白' },
]

export interface DecalInspectorProps {
  decal: DecalV2
  grid: TacticalGridV2
  layers: readonly UserLayerV2[]
  locked?: boolean
  lockedReason?: string
  onUpdate: (patch: Partial<DecalV2>) => void
  onDelete: () => void
}

function normalizeDeg(deg: number): number {
  return Math.round(((deg % 360) + 360) % 360)
}

export function DecalInspector({
  decal,
  grid,
  layers,
  locked,
  lockedReason,
  onUpdate,
  onDelete,
}: DecalInspectorProps) {
  const rotation = normalizeDeg(decal.rotationDeg)
  const opacityPct = Math.round(decal.opacity * 100)

  return (
    <section className="sw-panel-section" aria-label="所选贴花">
      <h3>所选贴花</h3>
      {locked && <span className="sw-lock-badge">{lockedReason ?? '所属图层已锁定，无法编辑'}</span>}
      <fieldset className="sw-locked-fields" disabled={locked}>
        <label className="sw-field">
          <span>贴花种类</span>
          <select
            aria-label="贴花种类"
            value={decal.kind}
            onChange={event => onUpdate({ kind: event.currentTarget.value as DecalKind })}
          >
            {(Object.entries(DECAL_KIND_LABELS) as [DecalKind, string][]).map(([kind, label]) => (
              <option key={kind} value={kind}>{label}</option>
            ))}
          </select>
        </label>

        <div className="sw-inspector-grid-2">
          <LengthField
            label="宽度"
            valueMm={decal.widthMm}
            minMm={200}
            maxMm={20000}
            grid={grid}
            disabled={locked}
            onCommit={widthMm => onUpdate({ widthMm })}
          />
          <LengthField
            label="深度"
            valueMm={decal.depthMm}
            minMm={200}
            maxMm={20000}
            grid={grid}
            disabled={locked}
            onCommit={depthMm => onUpdate({ depthMm })}
          />
        </div>

        <label className="sw-length-field">
          <span>旋转角度 <strong>{rotation}°</strong></span>
          <div className="sw-inspector-row" style={{ flexWrap: 'nowrap' }}>
            <input
              type="range"
              aria-label="旋转角度"
              min={0}
              max={360}
              step={1}
              value={rotation}
              style={{ flex: 1, accentColor: 'var(--sw-gold)' }}
              onChange={event => onUpdate({ rotationDeg: event.currentTarget.valueAsNumber % 360 })}
            />
            <button
              type="button"
              className="sw-button"
              onClick={() => onUpdate({ rotationDeg: (rotation + 45) % 360 })}
            >
              <RotateCw size={13} aria-hidden="true" /> 旋转 45°
            </button>
          </div>
        </label>

        <label className="sw-length-field">
          <span>透明度 <strong>{opacityPct}%</strong></span>
          <input
            type="range"
            aria-label="贴花透明度"
            min={0.15}
            max={1}
            step={0.05}
            value={decal.opacity}
            aria-valuetext={`${opacityPct}%`}
            style={{ accentColor: 'var(--sw-gold)' }}
            onChange={event => onUpdate({ opacity: Number(event.currentTarget.valueAsNumber.toFixed(2)) })}
          />
        </label>

        <div className="sw-length-field">
          <span>染色</span>
          <div className="sw-inspector-swatches" role="group" aria-label="贴花染色">
            {DECAL_TINT_SWATCHES.map(swatch => {
              const active = decal.tint?.toLowerCase() === swatch.hex.toLowerCase()
              return (
                <button
                  key={swatch.hex}
                  type="button"
                  className="sw-swatch-btn"
                  aria-label={`染色：${swatch.label}`}
                  aria-pressed={active}
                  title={swatch.label}
                  onClick={() => onUpdate({ tint: swatch.hex })}
                >
                  <i style={{ background: swatch.hex }} aria-hidden="true" />
                </button>
              )
            })}
            <button
              type="button"
              className="sw-button"
              aria-pressed={!decal.tint}
              style={{ minHeight: 24, padding: '2px 7px', fontSize: '.72rem' }}
              onClick={() => onUpdate({ tint: undefined })}
            >
              默认
            </button>
          </div>
        </div>

        <div className="sw-inspector-row">
          <button
            type="button"
            className="sw-button"
            onClick={() => onUpdate({ seed: ((decal.seed | 0) + 1) >>> 0 })}
          >
            <Dices size={14} aria-hidden="true" /> 重抽形态
          </button>
          <button
            type="button"
            className="sw-button"
            aria-pressed={decal.visibility === 'public'}
            onClick={() => onUpdate({ visibility: decal.visibility === 'gm' ? 'public' : 'gm' })}
          >
            {decal.visibility === 'gm' ? '公开' : '仅主持人可见'}
          </button>
          {decal.visibility === 'gm' && <span className="sw-inspector-badge-gm">仅主持人可见</span>}
        </div>

        <label className="sw-field">
          <span>所属图层</span>
          <select
            aria-label="所属图层"
            value={decal.layerId ?? ''}
            onChange={event => onUpdate({ layerId: event.currentTarget.value || undefined })}
          >
            <option value="">默认图层</option>
            {layers.map(layer => (
              <option key={layer.id} value={layer.id} disabled={layer.locked}>{layer.name}</option>
            ))}
          </select>
        </label>

        <div className="sw-inspector-actions">
          <button type="button" className="sw-button sw-button-danger" onClick={onDelete}>
            <Trash2 size={14} aria-hidden="true" /> 删除贴花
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
                valueMm={decal.positionMm.x}
                grid={grid}
                disabled={locked}
                onCommit={x => onUpdate({ positionMm: { x, y: decal.positionMm.y } })}
              />
              <LengthField
                label="坐标 Y"
                valueMm={decal.positionMm.y}
                grid={grid}
                disabled={locked}
                onCommit={y => onUpdate({ positionMm: { x: decal.positionMm.x, y } })}
              />
            </div>
          </div>
        </details>
      </fieldset>
    </section>
  )
}
