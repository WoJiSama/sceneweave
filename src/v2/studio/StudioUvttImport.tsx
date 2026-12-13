import { useState } from 'react'
import { mapLengthToMm, type MapLengthUnit } from '@sceneweave/core'
import { formatLength } from './MapUnits.js'
import { StudioDialog } from './StudioModals.js'
import { StudioHomeStatus, type HomeActionError } from './studio-home-ui.js'
import type { UvttImportOptions, UvttMap } from './uvtt-import.js'

export default function StudioUvttImport({ source, name, busyLabel, error, onApply, onClose }: {
  source: UvttMap
  name: string
  busyLabel: string | null
  error: HomeActionError | null
  onApply: (options: UvttImportOptions) => void
  onClose: () => void
}) {
  const [unit, setUnit] = useState<Exclude<MapLengthUnit, 'cell'>>('m')
  const [length, setLength] = useState('1')
  const [colorFormat, setColorFormat] = useState<UvttImportOptions['colorFormat']>('argb')
  const busy = Boolean(busyLabel)
  const numericLength = Number(length)
  const cellMm = numericLength > 0 && numericLength <= 330 ? mapLengthToMm(numericLength, unit) : 0
  const { map_size: cells, pixels_per_grid: pixels } = source.resolution
  const valid = cellMm >= 1 && cellMm <= 100_000 && Math.round(cells.x * cellMm) >= 1 && Math.round(cells.y * cellMm) >= 1
  const unitLabel = unit === 'm' ? '米' : '英尺'
  const supportedLights = source.lights.some(light => light.color.replace(/^#/, '').length === 8)

  return <StudioDialog title="导入 Universal VTT" onClose={() => { if (!busy) onClose() }}>
    <form onSubmit={event => {
      event.preventDefault()
      if (valid && !busy) onApply({ name, gridSizeMm: cellMm, unit, colorFormat })
    }}>
      <p className="sw-export-readout">{cells.x} × {cells.y} 格 · 每格 {pixels} 像素
        {source.asset && ` · 底图 ${source.asset.pixelWidth} × ${source.asset.pixelHeight} 像素`}
      </p>
      <div className="sw-export-settings">
        <label>
          单位
          <select value={unit} disabled={busy} onChange={event => {
            const next = event.currentTarget.value === 'ft' ? 'ft' : 'm'
            if (cellMm) setLength(formatLength(cellMm, next, cellMm, 8))
            setUnit(next)
          }}>
            <option value="m">米</option>
            <option value="ft">英尺</option>
          </select>
        </label>
        <label>
          每格长度（{unitLabel}）
          <input type="number" min="0" step="any" required value={length} disabled={busy}
            onChange={event => setLength(event.currentTarget.value)} />
        </label>
        {supportedLights && <label>
          八位灯色
          <select value={colorFormat} disabled={busy} onChange={event => setColorFormat(event.currentTarget.value === 'rgba' ? 'rgba' : 'argb')}>
            <option value="argb">ARGB（织境 / Foundry）</option>
            <option value="rgba">RGBA</option>
          </select>
        </label>}
      </div>
      <p className="sw-export-readout" role="status">
        {valid ? `地图大小约 ${formatLength(Math.round(cells.x * cellMm), unit, cellMm)} × ${formatLength(Math.round(cells.y * cellMm), unit, cellMm)} ${unitLabel}`
          : '每格长度需在 1 毫米与 100 米之间。'}
      </p>
      <p className="sw-export-readout">
        墙、入口和光源可继续编辑，物件视线转换为遮挡线。未标明类型的入口按门导入，与实墙重叠的入口按隐藏入口处理。
      </p>
      <p className="sw-export-readout">
        {source.asset && '底图默认仅主持人可见。'}房间、摆件、材质、秘密区域和脚本需在地图中重新设置。
      </p>
      <StudioHomeStatus error={error} busyLabel={busyLabel} />
      <div className="sw-modal-actions">
        <button type="submit" className="sw-button sw-button-primary" disabled={!valid || busy}>{busy ? '正在导入…' : '导入可编辑地图'}</button>
      </div>
    </form>
  </StudioDialog>
}
