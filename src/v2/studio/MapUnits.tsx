import { useLayoutEffect, useRef, useState } from 'react'
import { mapLengthFromMm, mapLengthToMm, type TacticalGridV2 } from '@sceneweave/core'

type LengthUnit = TacticalGridV2['unit']
export const unitLabels = { m: '米', ft: '英尺', cell: '格' } as const
export const gridKinds = { square: '方格', hex: '六边形', none: '无格' } as const
const maxMetres = Math.floor(Number.MAX_SAFE_INTEGER / 1000)
const gridSizes = [[1000, '1 米'], [1500, '1.5 米'], [1524, '5 英尺'], [500, '0.5 米']] as const

export function formatLength(mm: number, unit: LengthUnit, sizeMm: number, digits = 3) {
  return String(Number(mapLengthFromMm(mm, unit, sizeMm).toFixed(digits)))
}

export function formatSize(width: number, height: number, grid: TacticalGridV2, unit = grid.unit) {
  return `${formatLength(width, unit, grid.sizeMm)} × ${formatLength(height, unit, grid.sizeMm)} ${unitLabels[unit]}`
}

export function gridLabel(grid: TacticalGridV2) {
  if (grid.kind === 'none') return '无格'
  const unit = grid.unit === 'ft' || grid.sizeMm === 1524 ? 'ft' : 'm'
  return `${gridKinds[grid.kind]} · ${formatLength(grid.sizeMm, unit, grid.sizeMm)} ${unitLabels[unit]}`
}

export function UnitField({ label, value, onChange, disabled }: {
  label: string; value: LengthUnit; onChange: (next: LengthUnit) => void; disabled?: boolean
}) {
  return <label className="sw-field"><span>{label}</span>
    <select disabled={disabled} value={value} onChange={event => onChange(event.currentTarget.value as LengthUnit)}>
      {Object.entries(unitLabels).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </label>
}

// Keep partial input such as a leading minus or decimal point while editing.
// A preview gesture or preset can still move the same coordinate from outside the field.
export function CoordinateField({ label, mm, onChange }: { label: string; mm: number; onChange: (value: number) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const field = ref.current
    if (field && field !== document.activeElement) field.value = String(mm / 1000)
  }, [mm])
  return <label className="sw-field"><span>{label}（米）</span>
    <input ref={ref} type="number" step="0.001" required min={-maxMetres} max={maxMetres} defaultValue={mm / 1000}
      onChange={event => {
        const field = event.currentTarget
        if (field.validity.valid) onChange(mapLengthToMm(field.valueAsNumber, 'm'))
      }} onBlur={event => { event.currentTarget.value = String(mm / 1000) }} />
  </label>
}

// Keep the custom field available when typing a value that happens to match a preset.
export function GridSizeField({ sizeMm, onChange, disabled }: {
  sizeMm: number; onChange: (sizeMm: number) => void; disabled?: boolean
}) {
  const [custom, setCustom] = useState(() => !gridSizes.some(([mm]) => mm === sizeMm))
  return <>
    <label className="sw-field"><span>每格长度</span>
      <select disabled={disabled} value={custom ? 'custom' : sizeMm} onChange={event => {
        const next = event.currentTarget.value
        setCustom(next === 'custom')
        if (next !== 'custom') onChange(Number(next))
      }}>
        {gridSizes.map(([mm, text]) => <option key={mm} value={mm}>{text}</option>)}
        <option value="custom">自定义</option>
      </select>
    </label>
    {custom && <label className="sw-field"><span>自定义格距（米）</span>
      <input type="number" disabled={disabled} required min="0.001" max={maxMetres} step="0.001" defaultValue={sizeMm / 1000}
        onChange={event => {
          const input = event.currentTarget
          if (input.validity.valid && Number.isSafeInteger(Math.round(input.valueAsNumber * 1000))) {
            onChange(mapLengthToMm(input.valueAsNumber, 'm'))
          }
        }} />
    </label>}
  </>
}
