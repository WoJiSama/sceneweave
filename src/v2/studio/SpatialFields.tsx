import { useRef } from 'react'
import type { FloorV2, Id, SpatialFloorOptions, Visibility, WorldDocumentV2 } from '@sceneweave/core'

interface ScalarField {
  label: string
  value: number
  onChange: (value: number) => void
  unit?: string
  min?: number
  max?: number
  step?: number
  disabled?: boolean
}

/** Keep partial typing and key-repeat local. A change is one undo step, even
 * for negative or fractional metre entries. */
export function Scalar({ label, value, onChange, unit, min, max, step = 1, disabled }: ScalarField) {
  const cancel = useRef(false)
  return <label className="sw-inline-field sw-spatial-field"><span>{label}{unit && ' · ' + unit}</span>
    <input type="number" aria-label={label} key={value} min={min} max={max} step={step}
      disabled={disabled} defaultValue={value} onKeyDown={e => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') cancel.current = true
        if (['Enter', 'Escape'].includes(e.key)) {
          e.preventDefault()
          e.stopPropagation()
          e.currentTarget.blur()
        }
      }} onBlur={e => {
        const n = e.currentTarget.valueAsNumber
        e.currentTarget.value = String(value)
        if (!cancel.current && Number.isFinite(n)) {
          const adjusted = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n))
          if (adjusted !== value) onChange(adjusted)
        }
        cancel.current = false
      }} />
  </label>
}

export function Metres({ value, onChange, min = -1_000_000, max = 1_000_000, ...props }: ScalarField) {
  return <Scalar step={.1} {...props} value={value / 1000} min={min / 1000} max={max / 1000} unit="m"
    onChange={n => onChange(Math.round(n * 1000))} />
}

export function Strength({ value, onChange, min = 0, max = 1, ...props }: ScalarField) {
  return <Scalar {...props} unit="%" value={Math.round(value * 100)} min={min * 100} max={max * 100}
    onChange={v => onChange(Math.round(v) / 100)} />
}

export function Tint({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <label className="sw-inline-field sw-spatial-field"><span>{label}</span>
    <input type="color" key={value} defaultValue={value} onBlur={e => {
      if (e.currentTarget.value !== value) onChange(e.currentTarget.value)
    }} />
  </label>
}

export function Choice<T extends string>({ label, value, choices, onChange, disabled }: {
  label: string; value: T; choices: Partial<Record<T, string>>; onChange: (next: T) => void; disabled?: boolean
}) {
  return <label className="sw-inline-field sw-spatial-field"><span>{label}</span>
    <select aria-label={label} value={value} disabled={disabled} onChange={e => onChange(e.currentTarget.value as T)}>
      {Object.entries(choices).map(([key, text]) => <option key={key} value={key}>{String(text)}</option>)}
    </select>
  </label>
}

export function Check({ label, value, onChange, disabled }: {
  label: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean
}) {
  return <label className="sw-check"><input type="checkbox" checked={value} disabled={disabled}
    onChange={e => onChange(e.currentTarget.checked)} /> {label}</label>
}

export function PrivacyChoice({ value, onChange }: { value: Visibility; onChange: (v: Visibility) => void }) {
  return <Choice label="可见范围" value={value} choices={{ public: '公开', gm: '仅主持人' }} onChange={onChange} />
}

export function floorChoices(floors: readonly FloorV2[]) {
  return Object.fromEntries(floors.map(f => [f.id, f.name + ' · ' + f.elevationMm / 1000 + ' m']))
}

export function FloorFields({ floor, floors, onChange }: {
  floor: FloorV2; floors: readonly FloorV2[]; onChange: (patch: SpatialFloorOptions) => void
}) {
  const hosts = floors.filter(f => f.id !== floor.id && f.terrainDomain !== 'none' && (floor.visibility === 'gm' || f.visibility !== 'gm'))
  return <>
    <Choice label="本层地形" value={floor.terrainDomain ?? 'continuous'}
      choices={{ continuous: '连续地形', patches: '独立地块', none: '无自有地形' }} onChange={terrainDomain => onChange({ terrainDomain })} />
    {floor.terrainDomain === 'none' && <Choice label="建筑落脚" value={floor.surfaceHostFloorId ?? ''}
      choices={{ '': '按本层固定标高', ...Object.fromEntries(hosts.map(f => [f.id, '贴合 ' + f.name + ' 的地表'])) }}
      onChange={id => onChange({ surfaceHostFloorId: id || undefined })} />}
    <Check label="整层仅主持人可见" value={floor.visibility === 'gm'}
      onChange={privateFloor => onChange({ visibility: privateFloor ? 'gm' : 'public' })} />
  </>
}

export function SpaceField({ doc, floorId, id, spaceId, onChange, disabled }: {
  doc: WorldDocumentV2; floorId: Id; id: Id; spaceId?: Id; onChange: (id: Id | null) => void; disabled?: boolean
}) {
  const choices: Record<string, string> = { '': '无所属空间' }
  function option(space: { id: Id; floorId: Id; visibility: Visibility }, title: string) {
    if (space.id !== id && (space.floorId === floorId || spaceId === space.id)) {
      choices[space.id] = title + (space.visibility === 'gm' ? ' · 仅主持人' : '')
    }
  }
  doc.excavations?.forEach((v, i) => option(v, '洞腔 ' + (i + 1) + ' · ' + v.bottomElevationMm / 1000 + ' m'))
  doc.escarpments?.forEach((v, i) => option(v, '崖壁 ' + (i + 1)))
  doc.enclosures?.forEach((v, i) => option(v, '围护 ' + (i + 1)))
  if (spaceId || doc.floors.find(f => f.id === floorId)?.terrainDomain === 'patches') {
    doc.terrainAreas.filter(a => a.kind === 'ground').forEach((v, i) => option(v, v.mapLabel?.name ?? '地块 ' + (i + 1)))
  }
  if (Object.keys(choices).length < 2) return null
  return <Choice label="所属空间" value={spaceId ?? ''} disabled={disabled} choices={choices} onChange={v => onChange(v || null)} />
}
