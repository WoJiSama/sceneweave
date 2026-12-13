import { useState } from 'react'
import { getTacticalGrid, type BoundsMm, type PointMm, type WorldViewV2 } from '@sceneweave/core'
import { MapPreview, clampPoint, rectangleBetween } from './MapPreview.js'

export function ExportCrop({ view, bounds, onChange, regionEditor = false }: {
  view: WorldViewV2; bounds: BoundsMm | null; onChange: (bounds: BoundsMm | null) => void; regionEditor?: boolean
}) {
  const grid = getTacticalGrid(view)
  const [snap, setSnap] = useState(true)
  const frame = view.boundsMm
  function position(point: PointMm) {
    const round = (mm: number, offset: number) => offset + Math.round((mm - offset) / grid.sizeMm) * grid.sizeMm
    return clampPoint(snap && grid.kind === 'square'
      ? { x: round(point.x, grid.originMm.x), y: round(point.y, grid.originMm.y) } : { x: Math.round(point.x), y: Math.round(point.y) }, frame)
  }
  return <>
    {!regionEditor && <label><input type="checkbox" checked={!!bounds} onChange={event => onChange(event.currentTarget.checked ? frame : null)} />
      框选局部图片</label>}
    {bounds && <div className="sw-crop-settings">
      <p className="sw-export-metric">{regionEditor ? '拖动框选本层区域，也可以输入精确位置和尺寸。' : '在图上拖动选取 PNG / WebP 范围。UVTT、3D 和工程包仍使用完整范围。'}</p>
      {grid.kind === 'square' && <label><input type="checkbox" checked={snap} onChange={event => setSnap(event.currentTarget.checked)} />选框对齐格线</label>}
      <MapPreview label="框选导出范围" outline={bounds} shaded view={view} onGesture={(from, to) => {
        const box = rectangleBetween(position(from), position(to))
        if (box.width && box.height) onChange(box)
      }} />
      <div className="sw-measure-fields">
        {(['x', 'y', 'width', 'height'] as const).map((key, index) => <label key={key} className="sw-field">
          <span>{['起点 X', '起点 Y', '图片宽度', '图片深度'][index]}（米）</span>
          <input key={bounds[key]} type="number" defaultValue={bounds[key] / 1000} step="0.001"
            onBlur={event => {
              const input = event.currentTarget
              const mm = Math.round(input.valueAsNumber * 1000)
              input.value = String(bounds[key] / 1000)
              if (!Number.isSafeInteger(mm)) return
              const next = { ...bounds, [key]: mm }
              if (next.x < frame.x || next.y < frame.y) return
              next.width = Math.min(next.width, frame.x + frame.width - next.x)
              next.height = Math.min(next.height, frame.y + frame.height - next.y)
              if (next.width > 0 && next.height > 0) onChange(next)
            }} />
        </label>)}
      </div>
    </div>}
  </>
}
