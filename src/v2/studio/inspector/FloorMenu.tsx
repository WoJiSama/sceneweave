import { Trash2, X } from 'lucide-react'
import { useState } from 'react'
import type { FloorV2, SpatialFloorOptions, TacticalGridV2 } from '@sceneweave/core'
import { FloorFields } from '../SpatialFields.js'
import { LengthField } from './LengthField.js'

export interface FloorMenuProps {
  floor: FloorV2
  floorCount: number
  floors?: readonly FloorV2[]
  onChangeSpatial?: (patch: SpatialFloorOptions) => void
  grid: TacticalGridV2
  disabled?: boolean
  onRename: (name: string) => void
  onUpdateElevation: (elevationMm: number) => void
  onDelete: () => void
  onClose: () => void
}

export function FloorMenu({
  floor,
  floorCount,
  floors,
  onChangeSpatial,
  grid,
  disabled,
  onRename,
  onUpdateElevation,
  onDelete,
  onClose,
}: FloorMenuProps) {
  const [name, setName] = useState(floor.name)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const canDelete = floorCount > 1 && !disabled

  function commitRename() {
    const trimmed = name.trim()
    if (trimmed && trimmed !== floor.name) onRename(trimmed)
    else setName(floor.name)
  }

  return (
    <div className="sw-floor-menu-popover" role="dialog" aria-label={`楼层设置：${floor.name}`}>
      <div className="sw-floor-menu-header">
        <strong>楼层设置 · {floor.name}</strong>
        <button type="button" className="sw-icon-button" style={{ width: 26, minHeight: 26 }} aria-label="关闭" onClick={onClose}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <label className="sw-length-field">
        <span>重命名楼层</span>
        <div className="sw-inspector-row" style={{ flexWrap: 'nowrap' }}>
          <input
            type="text"
            value={name}
            maxLength={80}
            disabled={disabled}
            onChange={event => setName(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Enter') commitRename()
              if (event.key === 'Escape') {
                setName(floor.name)
                onClose()
              }
            }}
            onBlur={commitRename}
            style={{
              flex: 1,
              minWidth: 0,
              padding: '5px 8px',
              border: '1px solid var(--sw-line)',
              borderRadius: 6,
              background: 'rgb(14 10 8 / 42%)',
              color: 'var(--sw-text)',
              fontSize: '.8rem',
            }}
          />
          <button type="button" className="sw-button" disabled={disabled || !name.trim() || name.trim() === floor.name} onClick={commitRename}>
            保存
          </button>
        </div>
      </label>
      <LengthField
        label="楼层标高"
        valueMm={floor.elevationMm}
        minMm={-50000}
        maxMm={200000}
        stepMm={500}
        grid={grid}
        disabled={disabled}
        onCommit={onUpdateElevation}
      />
      {onChangeSpatial && floors && <fieldset className="sw-locked-fields" disabled={disabled}>
        <FloorFields floor={floor} floors={floors} onChange={onChangeSpatial} />
      </fieldset>}
      <div className="sw-floor-menu-actions">
        {confirmDelete ? (
          <>
            <span style={{ fontSize: '.74rem', color: 'var(--sw-danger)' }}>确认删除此楼层？</span>
            <div className="sw-actions">
              <button type="button" className="sw-button sw-button-danger" disabled={!canDelete} onClick={() => { onDelete(); onClose() }}>
                确认
              </button>
              <button type="button" className="sw-button" onClick={() => setConfirmDelete(false)}>取消</button>
            </div>
          </>
        ) : (
          <button
            type="button"
            className="sw-button sw-button-danger"
            disabled={!canDelete}
            title={floorCount <= 1 ? '至少保留一个楼层' : '删除此楼层及其内容'}
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 size={14} aria-hidden="true" /> 删除楼层
          </button>
        )}
      </div>
    </div>
  )
}
