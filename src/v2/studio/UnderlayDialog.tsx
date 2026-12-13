import { useRef, useState } from 'react'
import {
  calibrateUnderlayFromDistance, calibrateUnderlayFromGrid, getTacticalGrid, scaleUnderlayBoundsMm,
  type BoundsMm, type PointMm, type WorldStore, type WorldViewV2,
} from '@sceneweave/core'
import { CoordinateField, GridSizeField, formatSize } from './MapUnits.js'
import { MapPreview, clampPoint, rectangleBetween } from './MapPreview.js'
import { StudioDialog } from './StudioModals.js'
import { fitUnderlayBounds } from './underlay-import.js'

const modes = { move: '移动与缩放', distance: '两点定距', cells: '框选已知格数' } as const

export default function UnderlayDialog({ view, store, onClose }: { view: WorldViewV2; store: WorldStore; onClose: () => void }) {
  const original = view.floor.underlay!
  const asset = view.assets[original.assetId]
  const initial = getTacticalGrid(view)
  const [mode, setMode] = useState<keyof typeof modes>('move')
  const [bounds, setBounds] = useState(original.boundsMm)
  const [start, setStart] = useState<PointMm>()
  const [end, setEnd] = useState<PointMm>()
  const [distance, setDistance] = useState('1')
  const [columns, setColumns] = useState('5')
  const [rows, setRows] = useState('5')
  const [gridSize, setGridSize] = useState(initial.sizeMm)
  const [follow, setFollow] = useState(false)
  const [preview, setPreview] = useState(false)
  const [error, setError] = useState('')
  const [gridVisible, setGridVisible] = useState(true)
  const [buildings, setBuildings] = useState(true)
  const dragBase = useRef(bounds)
  const grid = { ...initial, kind: 'square' as const, sizeMm: gridSize }
  const selection = mode === 'cells' && start && end ? rectangleBetween(start, end) : undefined
  const measured = selection && calibrateUnderlayFromGrid(bounds, selection, Number(columns), Number(rows), grid)
  const line = mode === 'distance' && start && end ? [start, end] as [PointMm, PointMm] : undefined
  const calibrated = mode === 'move' ? bounds : line
    ? calibrateUnderlayFromDistance(bounds, line[0], line[1], Math.round(Number(distance) * 1000)) : measured?.boundsMm
  const aligned = measured && follow ? { ...grid, originMm: measured.originMm } : undefined
  const visibleBounds = preview && calibrated ? calibrated : bounds
  const previewView = { ...view, grid: preview && aligned ? aligned : initial,
    floor: { ...view.floor, underlay: { ...original, boundsMm: visibleBounds, opacity: Math.max(.7, original.opacity) } },
  }

  function resetPoints() {
    setStart(undefined)
    setEnd(undefined)
    setPreview(false)
    setError('')
  }

  function resize(factor: number) {
    const anchor = { x: bounds.x + Math.round(bounds.width / 2), y: bounds.y + Math.round(bounds.height / 2) }
    const next = scaleUnderlayBoundsMm(bounds, anchor, factor)
    if (next) setBounds(next)
  }

  return <StudioDialog title="校准底图" onClose={onClose}>
    <form className="sw-map-settings" onSubmit={event => {
      event.preventDefault()
      if (!calibrated) return
      const doc = store.getSnapshot()
      const floors = doc.floors.map(floor => floor.id === view.floor.id
        ? { ...floor, underlay: { ...original, boundsMm: calibrated } } : floor)
      if (store.replaceDocument({ ...doc, floors, ...(aligned ? { grid: aligned } : {}) })) onClose()
      else setError('底图未发生变化或超出有效范围。')
    }}>
      <div className="sw-segmented" role="group" aria-label="校准方式">
        {Object.entries(modes).map(([key, text]) => <button type="button" key={key} aria-pressed={mode === key} onClick={() => {
          resetPoints()
          setMode(key as keyof typeof modes)
        }}>{text}</button>)}
      </div>
      <p>{mode === 'move' ? '拖动底图改变位置，缩放以图片中心为锚点。' : mode === 'distance'
        ? '依次点出已知距离的两端，也可以拖出一条线。校准时第一点固定。'
        : '在图片上框出已知格数的矩形。按宽深等比校准，选框左上角固定。'} 滚轮放大查看。</p>
      <MapPreview label="底图校准画布" gridVisible={gridVisible}
        view={buildings ? previewView : { ...previewView, rooms: [], props: [], buildings: [], walls: [], paths: [], privacyMasks: [],
          terrainAreas: [], lights: [], notes: [] }}
        outline={preview || mode === 'move' ? visibleBounds : selection}
        marker={!preview && !end ? start : undefined} segment={!preview ? line : undefined}
        onGesture={preview ? undefined : (from, to, phase) => {
          if (phase === 'start') {
            dragBase.current = bounds
            setError('')
          }
          if (mode === 'move') {
            const base = dragBase.current
            setBounds({ ...base, x: base.x + to.x - from.x, y: base.y + to.y - from.y })
            return
          }
          if (phase === 'start') {
            if (!start || end) {
              setStart(clampPoint(from, bounds))
              setEnd(undefined)
            }
            return
          }
          const point = clampPoint(to, bounds)
          if (start && (start.x !== point.x || start.y !== point.y)) setEnd(point)
          else setEnd(undefined)
        }} />
      <div className="sw-modal-actions">
        <label className="sw-check"><input type="checkbox" checked={buildings} onChange={event => setBuildings(event.currentTarget.checked)} />显示已画内容</label>
        <label className="sw-check"><input type="checkbox" checked={gridVisible} onChange={event => setGridVisible(event.currentTarget.checked)} />显示网格</label>
      </div>
      {mode === 'move' ? <div className="sw-measure-fields">
        {(['x', 'y'] as const).map(axis => <CoordinateField key={axis} label={`底图左上角 ${axis.toUpperCase()}`} mm={bounds[axis]}
          onChange={mm => setBounds({ ...bounds, [axis]: mm })} />)}
        <button type="button" className="sw-button" onClick={() => resize(1 / 1.1)}>缩小底图</button>
        <button type="button" className="sw-button" onClick={() => resize(1.1)}>放大底图</button>
        <button type="button" className="sw-button" onClick={() => setBounds(fitUnderlayBounds(view.boundsMm,
          asset.pixelWidth ?? bounds.width, asset.pixelHeight ?? bounds.height))}>等比居中</button>
      </div> : mode === 'distance' ? <label className="sw-field"><span>两点实际距离（米）</span>
        <input type="number" step="0.001" min="0.001" required value={distance} onChange={event => setDistance(event.currentTarget.value)} />
      </label> : <>
        <div className="sw-measure-fields">
          <label className="sw-field"><span>横向格数</span><input type="number" required min="1" step="1" value={columns} onChange={event => setColumns(event.currentTarget.value)} /></label>
          <label className="sw-field"><span>纵向格数</span><input type="number" required min="1" step="1" value={rows} onChange={event => setRows(event.currentTarget.value)} /></label>
          <GridSizeField sizeMm={gridSize} onChange={setGridSize} />
        </div>
        {measured && measured.scaleMismatch > .05 && <p role="status">选框长宽比与格数有偏差，将按等比拟合。可重新框选以提高精度。</p>}
        <label className="sw-check"><input type="checkbox" checked={follow} onChange={event => setFollow(event.currentTarget.checked)} />
          同时将全图战术网格改为此方格并对齐选框左上角</label>
      </>}
      <output className="sw-measure-readout">
        {calibrated ? `底图 ${formatSize(original.boundsMm.width, original.boundsMm.height, initial, 'm')} → ${formatSize(calibrated.width, calibrated.height, initial, 'm')} · 左上角 (${calibrated.x / 1000}, ${calibrated.y / 1000}) 米`
          : '请在底图上完成测量。'} 建筑位置保持不变。
      </output>
      {error && <p role="alert" className="sw-error-banner">{error}</p>}
      <div className="sw-modal-actions">
        <button type="submit" className="sw-button sw-button-primary" disabled={!calibrated}>应用校准</button>
        {mode !== 'move' && <button type="button" className="sw-button" disabled={!calibrated} onClick={() => setPreview(!preview)}>{preview ? '返回测量' : '预览校准'}</button>}
        <button type="button" className="sw-button" onClick={() => { resetPoints(); setBounds(original.boundsMm) }}>重置底图</button>
        <button type="button" className="sw-button" onClick={onClose}>取消</button>
      </div>
    </form>
  </StudioDialog>
}
