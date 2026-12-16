import { useState, type FormEvent } from 'react'
import {
  getTacticalGrid, mapLengthToMm, measureGridBounds, type BoundsMm, type FloorExpansionMm, type TacticalGridV2, type WorldStore,
  type WorldViewV2,
} from '@sceneweave/core'
import { CoordinateField, formatLength, formatSize, gridKinds, gridLabel, GridSizeField, UnitField, unitLabels } from './MapUnits.js'
import { MapPreview } from './MapPreview.js'
import { StudioDialog } from './StudioModals.js'

interface MapSetupProps {
  view: WorldViewV2
  store: WorldStore
  onClose: () => void
}

const presetKey = 'sceneweave.grid-presets.v1'
interface Preset { name: string; grid: TacticalGridV2 }

function loadPresets(): Preset[] {
  try {
    const items: Preset[] = JSON.parse(localStorage.getItem(presetKey) || '[]')
    return items.filter(item => typeof item?.name === 'string' && !!item.grid
      && Object.hasOwn(gridKinds, item.grid.kind) && Object.hasOwn(unitLabels, item.grid.unit)
      && Number.isSafeInteger(item.grid.sizeMm) && item.grid.sizeMm > 0
      && Number.isSafeInteger(item.grid.originMm?.x) && Number.isSafeInteger(item.grid.originMm?.y))
  } catch { return [] }
}

function gridDescription(bounds: BoundsMm, grid: TacticalGridV2) {
  if (grid.kind !== 'square') return gridLabel(grid)
  const { columns, rows, remainderWidthMm, remainderHeightMm } = measureGridBounds(bounds, grid)
  return [
    `${columns} 列 × ${rows} 行整格`,
    ...(remainderWidthMm ? [`横向余 ${remainderWidthMm / 1000} 米`] : []),
    ...(remainderHeightMm ? [`纵向余 ${remainderHeightMm / 1000} 米`] : []),
  ].join(' · ')
}

export function GridDialog({ view, store, onClose }: MapSetupProps) {
  const initial = getTacticalGrid(view)
  const [grid, setGrid] = useState(initial)
  const [presets, setPresets] = useState(loadPresets)
  const [presetName, setPresetName] = useState('')
  const [presetId, setPresetId] = useState(0)
  const [error, setError] = useState('')
  const bounds = view.boundsMm
  const currentGridDescription = gridDescription(bounds, initial)
  const previewGridDescription = gridDescription(bounds, grid)
  function savePresets(items: Preset[]) {
    try {
      localStorage.setItem(presetKey, JSON.stringify(items))
      setPresets(items)
      setPresetName('')
      setError('')
    } catch { setError('浏览器无法保存个人预设，仍可将网格应用到此地图。') }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (grid.kind === initial.kind && grid.unit === initial.unit && grid.sizeMm === initial.sizeMm
      && grid.originMm.x === initial.originMm.x && grid.originMm.y === initial.originMm.y) return onClose()
    if (store.setGrid(grid)) onClose()
    else setError('无法应用网格，请检查格距与原点。')
  }

  return <StudioDialog title="战术网格" onClose={onClose}>
    <form className="sw-map-settings" onSubmit={submit}>
      <div className="sw-measure-fields">
        <label className="sw-field"><span>网格类型</span>
          <select value={grid.kind} onChange={event => setGrid({ ...grid, kind: event.currentTarget.value as TacticalGridV2['kind'] })}>
            {Object.entries(gridKinds).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
          </select>
        </label>
        <GridSizeField key={presetId} sizeMm={grid.sizeMm} onChange={sizeMm => setGrid({ ...grid, sizeMm })} />
        <UnitField label="地图显示单位" value={grid.unit} onChange={unit => setGrid({ ...grid, unit })} />
      </div>
      <MapPreview label="网格原点预览" view={{ ...view, grid }} marker={grid.originMm}
        onGesture={(_, point) => setGrid({ ...grid, originMm: point })} />
      <div className="sw-measure-fields">
        {(['x', 'y'] as const).map(axis => <CoordinateField key={axis} label={`原点 ${axis.toUpperCase()}`} mm={grid.originMm[axis]}
          onChange={mm => setGrid({ ...grid, originMm: { ...grid.originMm, [axis]: mm } })} />)}
        <button type="button" className="sw-button" onClick={() => setGrid({ ...grid, originMm: { x: bounds.x, y: bounds.y } })}>对齐左上角</button>
      </div>
      <p>在预览中点选或拖动原点，滚轮放大。{grid.kind === 'hex' ? '尖顶六边形以格心为原点，格距为横向两格中心距离。' : '「对齐左上角」以当前地图左上角为原点。网格调整同步到所有楼层。'}</p>
      <output className="sw-measure-readout">
        {formatSize(bounds.width, bounds.height, grid, 'm')} · {currentGridDescription}
        {previewGridDescription !== currentGridDescription && <> → {previewGridDescription}</>}
      </output>
      <details>
        <summary>个人网格预设（{presets.length}）</summary>
        <div className="sw-map-presets">
          {presets.map(item => <div key={item.name}>
            <button type="button" className="sw-button" onClick={() => {
              setGrid(item.grid)
              setPresetId(id => id + 1)
            }}>{item.name} · {gridLabel(item.grid)}</button>
            <button type="button" className="sw-button" aria-label={`删除预设 ${item.name}`}
              onClick={() => savePresets(presets.filter(other => other.name !== item.name))}>×</button>
          </div>)}
        </div>
        <div className="sw-modal-actions">
          <input type="text" maxLength={48} placeholder="例如 地城探索" aria-label="网格预设名称"
            value={presetName} onChange={event => setPresetName(event.currentTarget.value)} />
          <button type="button" className="sw-button" disabled={!presetName.trim()} onClick={() =>
            savePresets([...presets.filter(item => item.name !== presetName.trim()), { name: presetName.trim(), grid }])}>
            {presets.some(item => item.name === presetName.trim()) ? '更新同名预设' : '保存预设'}
          </button>
        </div>
      </details>
      {error && <p className="sw-error-banner" role="alert">{error}</p>}
      <div className="sw-modal-actions">
        <button type="submit" className="sw-button sw-button-primary">应用网格</button>
        <button type="button" className="sw-button" onClick={onClose}>取消</button>
      </div>
    </form>
  </StudioDialog>
}

const directions = { left: '向左', top: '向上', right: '向右', bottom: '向下' } as const
const keys = Object.keys(directions) as (keyof typeof directions)[]

export function ExpandDialog({ view, store, onClose }: MapSetupProps) {
  const grid = getTacticalGrid(view)
  const [expansion, setExpansion] = useState<FloorExpansionMm>({})
  const [unit, setUnit] = useState(grid.unit)
  const [error, setError] = useState('')
  const next = store.previewFloorExpansion(view.floor.id, expansion)
  const canExpand = next && keys.some(key => expansion[key])
  const previous = view.boundsMm
  return <StudioDialog title="扩大地图" onClose={onClose}>
    <form className="sw-map-settings" onSubmit={event => {
      event.preventDefault()
      if (canExpand && store.expandFloor(view.floor.id, expansion)) onClose()
      else setError('请检查留白尺寸。')
    }}>
      <p>只为当前楼层增加留白，其他楼层、网格原点和已有物件保持原位。</p>
      <div className="sw-measure-fields">
        <UnitField label="留白单位" value={unit} onChange={setUnit} />
        {keys.map(key => <label key={key + unit} className="sw-field"><span>{directions[key]}（{unitLabels[unit]}）</span>
          <input type="number" min="0" step="any" placeholder="0"
            defaultValue={expansion[key] ? formatLength(expansion[key]!, unit, grid.sizeMm, 12) : ''}
            onChange={event => {
              const value = event.currentTarget.valueAsNumber
              const amount = isNaN(value) ? 0 : value
              try { setExpansion({ ...expansion, [key]: mapLengthToMm(amount, unit, grid.sizeMm) }) }
              catch { setExpansion({ ...expansion, [key]: -1 }) }
            }} />
        </label>)}
      </div>
      <MapPreview label="地图扩展预览" view={{ ...view, boundsMm: next ?? previous }} outline={previous} />
      {next && <output className="sw-measure-readout">
        {formatSize(previous.width, previous.height, grid, unit)} → {formatSize(next.width, next.height, grid, unit)}
        {' · '}{gridDescription(next, grid)}
      </output>}
      {(!next || error) && <p role="alert" className="sw-error-banner">{error || '留白尺寸无效。'}</p>}
      <div className="sw-modal-actions">
        <button type="submit" className="sw-button sw-button-primary" disabled={!canExpand}>确认扩图</button>
        <button type="button" className="sw-button" onClick={onClose}>取消</button>
      </div>
    </form>
  </StudioDialog>
}
