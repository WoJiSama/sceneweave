import { useEffect, useRef, useState } from 'react'
import type { SceneCommand } from '../../shared/commands/commands'
import type { PointMm, SceneDocument, TerrainArea } from '../../shared/model/scene'
import { edgeSegmentRange, NATURAL_EDGE_PRESETS, nearestTerrainSegment, resolvedNaturalEdge, terrainEdgeAppearanceCommands,
  type NaturalEdgeField, type NaturalEdgeStyle } from '../../shared/visual/natural-edge-finish'
import { readPersonalEdgePresets, removePersonalEdgePreset, savePersonalEdgePreset } from './natural-edge-presets'

const fallback = NATURAL_EDGE_PRESETS['earth-bank'].style
const numericFields = [
  { id: 'widthMm', label: '边缘宽度（毫米）', min: 180, max: 5000, step: 10 },
  { id: 'grainMm', label: '岩层与块面尺度（毫米）', min: 180, max: 5000, step: 10 },
  { id: 'grass', label: '贴地草木', min: 0, max: 1, step: 'any' },
  { id: 'rubble', label: '坡脚碎石', min: 0, max: 1, step: 'any' },
  { id: 'weathering', label: '岩层风化', min: 0, max: 1, step: 'any' },
] as const
const forms = { layered: '错落层岩', stone: '整片石面', earth: '土边', waterfall: '跌水' } as const
const fields: NaturalEdgeField[] = ['form', 'widthMm', 'grainMm', 'grass', 'rubble', 'color', 'accentColor', 'weathering']

function EdgeRangePreview({ area, selection, onPick }: { area: TerrainArea; selection: Set<string>; onPick: (segment: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const points = area.boundaryMm.map(row => row.positionMm)
  const left = Math.min(...points.map(p => p.x)), top = Math.min(...points.map(p => p.y))
  const w = Math.max(...points.map(p => p.x)) - left, h = Math.max(...points.map(p => p.y)) - top
  const scale = Math.min(270 / Math.max(1, w), 108 / Math.max(1, h))
  const x = (300 - w * scale) / 2, y = (132 - h * scale) / 2
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, 300, 132)
    ctx.fillStyle = '#f5f2e9'; ctx.fillRect(0, 0, 300, 132)
    for (const [i, point] of points.entries()) {
      const next = points[(i + 1) % points.length]
      const active = selection.has(area.boundaryMm[i].segmentId)
      ctx.strokeStyle = active ? '#126359' : '#9e8b6d'; ctx.lineWidth = active ? 4 : 1.5; ctx.lineCap = 'round'
      ctx.beginPath(); ctx.moveTo(x + (point.x - left) * scale, y + (point.y - top) * scale)
      ctx.lineTo(x + (next.x - left) * scale, y + (next.y - top) * scale); ctx.stroke()
    }
  }, [area, left, points, scale, selection, top, x, y])
  return <canvas ref={canvas} width={300} height={132} style={{ width: '100%', cursor: 'crosshair' }} aria-label="边缘轮廓选段图"
    onClick={event => {
      const rect = event.currentTarget.getBoundingClientRect()
      onPick(nearestTerrainSegment(area, { x: left + ((event.clientX - rect.left) * 300 / rect.width - x) / scale,
        y: top + ((event.clientY - rect.top) * 132 / rect.height - y) / scale }))
    }}/>
}

export default function NaturalTerrainEdgePanel({ scene, areaIds, disabled, onPreview, onFocus }: {
  scene: SceneDocument; areaIds: readonly string[]; disabled: boolean
  onPreview: (commands: SceneCommand[], description: string) => void; onFocus?: (points: PointMm[]) => void
}) {
  const area = scene.terrainAreas[areaIds[0]]
  const [scope, setScope] = useState<'outline' | 'span'>('outline')
  const [from, setFrom] = useState(area.boundaryMm[0].segmentId), [through, setThrough] = useState(from)
  const [nextPick, setNextPick] = useState<'from' | 'through'>('from')
  const [draft, setDraft] = useState<NaturalEdgeStyle>(area.edgeFinish?.base ?? fallback)
  const [patch, setPatch] = useState<Partial<NaturalEdgeStyle>>({})
  const [preset, setPreset] = useState('')
  const [personal, setPersonal] = useState(readPersonalEdgePresets)
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const boundary = area.boundaryMm
  const selected = scope === 'span' ? edgeSegmentRange(area, from, through) : []
  const active = new Set(selected)
  const hasLocalField = (key: NaturalEdgeField) => selected.some(id => area.edgeFinish?.local[id]?.[key] !== undefined)
  const fieldLabels: Record<NaturalEdgeField, string> = {
    form: '边缘形态', widthMm: '边缘宽度', grainMm: '岩层与块面尺度', grass: '贴地草木', rubble: '坡脚碎石', color: '暗面色', accentColor: '亮面色', weathering: '岩层风化',
  }
  const makePreview = (edit: Parameters<typeof terrainEdgeAppearanceCommands>[2]) => {
    try {
      const commands = terrainEdgeAppearanceCommands(scene, areaIds, edit)
      if (!commands.length) { setMessage('所选范围已经采用这些设置。'); return }
      setMessage(''); onPreview(commands, edit.kind === 'base' ? '调整地形边缘大样' : '调整局部地形边缘')
    } catch (err) { setMessage(err instanceof Error ? err.message : String(err)) }
  }
  const change = <K extends NaturalEdgeField>(key: K, value: NaturalEdgeStyle[K]) => {
    setPreset(''); setMessage(''); setDraft(current => ({ ...current, [key]: value })); setPatch(current => ({ ...current, [key]: value }))
  }
  const select = (start: string, end: string) => {
    setFrom(start); setThrough(end); setPatch({}); setPreset(''); setMessage('')
    setDraft(resolvedNaturalEdge(area.edgeFinish, start) ?? fallback)
  }
  const useStyle = (key: string) => {
    setPreset(key); setMessage('')
    const style: NaturalEdgeStyle | undefined = Object.hasOwn(NATURAL_EDGE_PRESETS, key) ? NATURAL_EDGE_PRESETS[key as keyof typeof NATURAL_EDGE_PRESETS].style
      : personal.find(row => row.id === key)?.style
    if (style) { setDraft({ ...style }); setPatch({ ...style, weathering: style.weathering ?? 0 }) }
  }
  const reset = (keys: NaturalEdgeField[]) => makePreview({ kind: 'local', segments: selected, reset: keys })
  const resetField = (key: NaturalEdgeField) => scope === 'span' && hasLocalField(key)
    ? <button type="button" className="secondary" aria-label={`${fieldLabels[key]}跟随大样`} onClick={() => reset([key])}>此项跟随大样</button> : null
  const branch = (kind: 'outline' | 'span') => {
    setScope(kind); setPatch({}); setPreset(''); setMessage(''); setNextPick('from')
    setDraft(resolvedNaturalEdge(area.edgeFinish, kind === 'span' ? from : undefined) ?? fallback)
  }
  const water = !!area.waterSurface
  const allowedForms = Object.entries(forms).filter(([key]) => key !== 'waterfall' || water)
  return <details className="outdoor-advanced">
    <summary>地形边缘大样</summary>
    <fieldset disabled={disabled} aria-label="地形边缘大样">
      {areaIds.length === 1 && <label data-outdoor-view-control>作用范围<select aria-label="作用范围" value={scope} onChange={event => branch(event.target.value as typeof scope)}>
        <option value="outline">整片地形边缘</option><option value="span">指定边段</option>
      </select></label>}
      {areaIds.length > 1 && <p className="asset-muted">同时调整 {areaIds.length} 片地形的边缘大样。</p>}
      {scope === 'span' && <div data-outdoor-view-control>
        <small>依次点选起始、末尾边段。也可用列表选择。沿轮廓正向取段。</small>
        <EdgeRangePreview area={area} selection={active} onPick={id => {
          if (nextPick === 'from') { select(id, id); setNextPick('through') }
          else { select(from, id); setNextPick('from') }
        }}/>
        <div className="workspace-form-pair">
          <label>起始边段<select aria-label="起始边段" value={from} onChange={event => select(event.target.value, event.target.value)}>
            {boundary.map((row, i) => <option key={row.segmentId} value={row.segmentId}>第 {i + 1} 段</option>)}
          </select></label>
          <label>末尾边段<select aria-label="末尾边段" value={through} onChange={event => select(from, event.target.value)}>
            {boundary.map((row, i) => <option key={row.segmentId} value={row.segmentId}>第 {i + 1} 段</option>)}
          </select></label>
        </div>
        {onFocus && <button type="button" className="secondary" onClick={() => onFocus(boundary.flatMap((row, i) => active.has(row.segmentId) ? [row.positionMm, boundary[(i + 1) % boundary.length].positionMm] : []))}>在画布定位选段</button>}
      </div>}
      <label>选用大样<select aria-label="选用大样" value={preset} onChange={event => useStyle(event.target.value)}>
        <option value="">当前数值／自行设置</option>
        {Object.entries(NATURAL_EDGE_PRESETS).filter(([, row]) => row.style.form !== 'waterfall' || water).map(([id, row]) => <option key={id} value={id}>{row.label}</option>)}
        {personal.filter(row => row.style.form !== 'waterfall' || water).map(row => <option key={row.id} value={row.id}>我的 · {row.name}</option>)}
      </select></label>
      <label>边缘形态<select aria-label="边缘形态" value={draft.form} onChange={event => change('form', event.target.value as NaturalEdgeStyle['form'])}>
        {allowedForms.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>{resetField('form')}
      {numericFields.filter(({ id }) => id !== 'weathering' || draft.form === 'layered' || draft.form === 'stone')
        .map(({ id, label, min, max, step }) => <div key={id}>
        <label>{label}<input aria-label={label} type={max === 1 ? 'range' : 'number'} min={min} max={max} step={step}
          value={draft[id] ?? 0} onChange={event => change(id, Number(event.target.value))}/></label>
        {max === 1 ? <output>{Math.round((draft[id] ?? 0) * 100)}%</output> : null}{resetField(id)}
      </div>)}
      <div className="workspace-form-pair">
        <label>暗面色<input type="color" value={draft.color} onChange={event => change('color', event.target.value)}/></label>{resetField('color')}
        <label>亮面色<input type="color" value={draft.accentColor} onChange={event => change('accentColor', event.target.value)}/></label>{resetField('accentColor')}
      </div>
      <button type="button" className="primary asset-wide" onClick={() => makePreview(scope === 'outline' ? { kind: 'base', patch }
        : { kind: 'local', segments: selected, patch })}>预览地形边缘</button>
      {scope === 'outline' && areaIds.some(id => scene.terrainAreas[id].edgeFinish?.base) && <button type="button" className="secondary asset-wide"
        onClick={() => makePreview({ kind: 'base', style: null })}>预览移除整片大样</button>}
      {scope === 'span' && fields.some(hasLocalField) && <button type="button" className="secondary asset-wide" onClick={() => reset(fields)}>所选边段全部跟随大样</button>}
      <details data-outdoor-view-control><summary>我的大样</summary>
        <label>大样名称<input value={name} maxLength={40} onChange={event => setName(event.target.value)}/></label>
        <button type="button" className="secondary" disabled={!name.trim()} onClick={() => {
          try { setPersonal(savePersonalEdgePreset(name.trim(), draft)); setName(''); setMessage('已保存到本浏览器的我的大样。') }
          catch (err) { setMessage(err instanceof Error ? err.message : String(err)) }
        }}>保存当前设置到我的大样</button>
        {personal.some(row => row.id === preset) && <button type="button" className="secondary" onClick={() => {
          try { setPersonal(removePersonalEdgePreset(preset)); setPreset(''); setMessage('已移除个人大样。') }
          catch (err) { setMessage(err instanceof Error ? err.message : String(err)) }
        }}>移除所选个人大样</button>}
      </details>
      {message && <p role="status" className="asset-muted">{message}</p>}
    </fieldset>
  </details>
}
