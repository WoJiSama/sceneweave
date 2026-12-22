import { Trash2 } from 'lucide-react'
import { polygonAreaMm2, type Id, type PrivacyMaskV2, type TacticalGridV2, type UserLayerV2 } from '@sceneweave/core'
import { Check, Metres } from '../SpatialFields.js'
import { UNIT_LABELS } from './LengthField.js'

export interface PrivacyMaskInspectorProps {
  mask: PrivacyMaskV2
  layers: readonly UserLayerV2[]
  grid: TacticalGridV2
  floorDatum?: number
  locked?: boolean
  lockedReason?: string
  onUpdate: (patch: Partial<Pick<PrivacyMaskV2, 'preservePublicRooms' | 'layerId' | 'bottomElevationMm' | 'topElevationMm'>>) => void
  onDelete: (cleanId: Id) => void
}

function stripMaskPartSuffix(id: Id): Id {
  return id.replace(/:\d+$/, '')
}

export function PrivacyMaskInspector({
  mask,
  layers,
  grid,
  floorDatum = 0,
  locked,
  lockedReason,
  onUpdate,
  onDelete,
}: PrivacyMaskInspectorProps) {
  const cleanId = stripMaskPartSuffix(mask.id)
  const areaMm2 = Math.abs(polygonAreaMm2(mask.polygonMm))
  const oneUnitInMm = grid.unit === 'm' ? 1000 : grid.unit === 'ft' ? 304.8 : grid.sizeMm
  const areaInUnits = areaMm2 / (oneUnitInMm * oneUnitInMm)

  return (
    <section className="sw-panel-section" aria-label="所选玩家遮罩">
      <h3>所选玩家遮罩</h3>
      {locked && (
        <span className="sw-lock-badge">{lockedReason ?? '所属图层已锁定，仅可查看'}</span>
      )}
      <fieldset className="sw-locked-fields" disabled={locked}>
        <p className="sw-muted">此区域在玩家视角和玩家导出中会被不透明遮罩隐藏。</p>
        <label className="sw-check">
          <input
            type="checkbox"
            checked={mask.preservePublicRooms}
            onChange={event => onUpdate({ preservePublicRooms: event.currentTarget.checked })}
          />
          <span>保留公开房间（自动抠出公开房间内部）</span>
        </label>
        <Check label="自定三维遮罩高度" value={mask.bottomElevationMm !== undefined} onChange={enabled =>
          onUpdate({ bottomElevationMm: enabled ? floorDatum : undefined, topElevationMm: enabled ? floorDatum + 2650 : undefined })} />
        {mask.bottomElevationMm !== undefined && mask.topElevationMm !== undefined && <>
          <Metres label="遮罩底标高" value={mask.bottomElevationMm} max={mask.topElevationMm - 1} onChange={bottomElevationMm => onUpdate({ bottomElevationMm })} />
          <Metres label="遮罩顶标高" value={mask.topElevationMm} min={mask.bottomElevationMm + 1} onChange={topElevationMm => onUpdate({ topElevationMm })} />
        </>}
        <label className="sw-field">
          <span>所属图层</span>
          <select
            aria-label="所属图层"
            value={mask.layerId ?? ''}
            onChange={event => onUpdate({ layerId: event.currentTarget.value || undefined })}
          >
            <option value="">默认图层</option>
            {layers.map(layer => (
              <option key={layer.id} value={layer.id} disabled={layer.locked}>{layer.name}</option>
            ))}
          </select>
        </label>
        <div className="sw-inspector-readonly">
          <span>顶点数：<strong>{mask.polygonMm.length}</strong></span>
          <span>面积：<strong>{Number(areaInUnits.toFixed(1))} {UNIT_LABELS[grid.unit]}²</strong></span>
        </div>
        <div className="sw-inspector-actions">
          <button type="button" className="sw-button sw-button-danger" onClick={() => onDelete(cleanId)}>
            <Trash2 size={14} aria-hidden="true" /> 删除遮罩
          </button>
        </div>
      </fieldset>
    </section>
  )
}
