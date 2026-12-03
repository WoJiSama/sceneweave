import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Boxes, DoorOpen, MousePointer2, PencilRuler, Plus, Ruler, Scissors, Shield, StickyNote, X } from 'lucide-react'
import { newId } from './runtime'
import type { SceneCommand } from '../../shared/commands/commands'
import type { SceneDocument } from '../../shared/model/scene'
import { defaultBuildingWallHeight } from '../../shared/model/building-height'
import { NumberInput } from '../native-canvas/controls'
import { finishOrthogonalBoundary, formatDistanceMm, formatRulerDistance, parseBoundary, rectangleFromPoints, rectanglePoints, rulerDistance, type BuildingSketch } from '../native-canvas/building-session'
import { DeferredPanel, lazyPanel } from './deferred-panel'
import SceneBoundsPanel from './SceneBoundsPanel'
import './building.css'

const AggregateBuildingPanel = lazyPanel(() => import('./AggregateBuildingPanel'), '建筑组工具')
const AggregateStructurePanel = lazyPanel(() => import('./AggregateStructurePanel'), '组合结构工具')

export type BuildingTask = 'room' | 'note' | 'mask' | 'aggregate' | 'structure' | 'ruler'
export type FinishRoom = (intent?: 'finish') => void
const taskLabels: Record<BuildingTask, string> = { room: '房间参数', note: '文字与线索', mask: '秘密遮罩', aggregate: '建筑组', structure: '组合结构', ruler: '量尺' }
type Props = {
  scene: SceneDocument; layerId: string; disabled: boolean; sketch: BuildingSketch | null
  onSketch: (sketch: BuildingSketch | null) => void
  onPreview: (commands: SceneCommand[], description: string, intent?: 'finish') => void
  onSelect: (id: string) => void; onSelectMany?: (ids: string[]) => void
  onFinishReady?: (finish: FinishRoom | null) => void
  detailsTarget?: HTMLElement | null; detailsActive?: boolean
  activeTask?: BuildingTask; onTaskChange?: (task: BuildingTask) => void
  onBrowseScene?: () => void; onOpenSettings?: () => void; onOpenings?: () => void
}
export default function BuildingPanel({ scene, layerId, disabled, sketch, onSketch, onPreview, onSelect, onSelectMany, onFinishReady,
  detailsTarget, detailsActive = true, activeTask, onTaskChange, onBrowseScene, onOpenSettings, onOpenings }: Props) {
  const split = detailsTarget !== undefined
  const [localTask, setLocalTask] = useState<BuildingTask>('room')
  const task = activeTask ?? localTask
  const chooseTask = (next: BuildingTask) => { if (onTaskChange) onTaskChange(next); else setLocalTask(next) }
  const [shape, setShape] = useState<'rectangle' | 'polygon' | 'orthogonal'>('rectangle'), [purpose, setPurpose] = useState('新房间'), [thickness, setThickness] = useState(100)
  const [rect, setRect] = useState({ x: 1000, y: 1000, width: 4000, height: 3000 }), [boundary, setBoundary] = useState('1000,1000\n5000,1000\n5500,4000\n1000,4000')
  const [support, setSupport] = useState(`floor:${scene.userLayers[layerId]?.floorId ?? Object.keys(scene.floors)[0]}`), [selectedMaterial, setMaterial] = useState<string>(), [error, setError] = useState<string | null>(null)
  const [mask, setMask] = useState({ x: 1000, y: 1000, width: 3000, height: 3000 })
  const [noteText, setNoteText] = useState(''), [noteVisibility, setNoteVisibility] = useState<'public' | 'gm'>('gm'), [notePoint, setNotePoint] = useState({ x: 3000, y: 3000 })
  const floorId = scene.userLayers[layerId]?.floorId ?? Object.keys(scene.floors)[0]
  const roomMaterials = Object.values(scene.materials).filter(m => m.applicableSurfaces.includes('room'))
  const autoPlanks = scene.artStyle?.version === 2 && scene.artStyle.materialDrawing && !scene.floors[floorId]?.artwork
    ? roomMaterials.find(m => m.origin.kind === 'original' && /磨损木板|灰橡窄木板/.test(m.name)) : undefined
  const material = selectedMaterial === '' || selectedMaterial && scene.materials[selectedMaterial] ? selectedMaterial : autoPlanks?.id ?? ''
  const layerLocked = !scene.userLayers[layerId] || scene.userLayers[layerId].editLocked
  const orphanWalls = split ? [] : Object.values(scene.walls).filter(wall => !Object.values(scene.rooms).some(room => room.boundaryVertexIds.some((id, index, ids) => id === wall.startVertexId && ids[(index + 1) % ids.length] === wall.endVertexId || id === wall.endVertexId && ids[(index + 1) % ids.length] === wall.startVertexId)))
  const run = (commands: SceneCommand[], description: string) => { setError(null); onPreview(commands, description) }
  const drawingIncomplete = sketch && sketch.kind !== 'ruler' && sketch.points.length < (sketch.kind === 'rectangle' ? 2 : 3)
  const previewRoom: FinishRoom = intent => {
    if (disabled || layerLocked || drawingIncomplete) return
    try {
      const drawing = sketch && sketch.kind !== 'ruler' ? sketch : null
      const currentShape = drawing?.kind ?? shape
      const currentRectangle = drawing?.kind === 'rectangle' && drawing.points.length === 2 ? rectangleFromPoints(drawing.points[0], drawing.points[1]) : rect
      const currentBoundary = drawing && drawing.kind !== 'rectangle' && drawing.points.length ? drawing.points.map(point => `${point.x},${point.y}`).join('\n') : boundary
      const boundaryMm = currentShape === 'rectangle' ? rectanglePoints(currentRectangle) : currentShape === 'orthogonal' ? finishOrthogonalBoundary(parseBoundary(currentBoundary)) : parseBoundary(currentBoundary)
      const [kind, id] = support.split(':')
      setError(null)
      onPreview([{ type: 'createRoom', id: newId(), floorId, boundaryMm, thicknessMm: thickness,
        wallHeightMm: defaultBuildingWallHeight([purpose]), layerId, purpose, supportRef: { kind: kind as 'floor' | 'terrainArea', id }, ...(material ? { materialRef: { id: material, version: scene.materials[material].version } } : {}) }], `新建${purpose || '房间'}`, intent)
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
  }
  const finishReady = (!split || task === 'room') && !disabled && !layerLocked && !!sketch && sketch.kind !== 'ruler' && (sketch.kind === 'rectangle' ? sketch.points.length === 2 : sketch.points.length >= 3)
  const finishRef = useRef<FinishRoom | null>(null), finishListener = useRef(onFinishReady)
  useLayoutEffect(() => { finishRef.current = finishReady ? previewRoom : null; finishListener.current = onFinishReady })
  const finish = useCallback<FinishRoom>(intent => finishRef.current?.(intent), [])
  useLayoutEffect(() => {
    finishListener.current?.(finishReady ? finish : null)
    return () => { finishListener.current?.(null) }
  }, [finishReady, finish])
  useLayoutEffect(() => () => { finishRef.current = null }, [])
  useEffect(() => {
    if (!sketch || sketch.kind === 'ruler') return
    setShape(sketch.kind)
    if (sketch.kind === 'rectangle' && sketch.points.length === 2) setRect(rectangleFromPoints(sketch.points[0], sketch.points[1]))
    if ((sketch.kind === 'polygon' || sketch.kind === 'orthogonal') && sketch.points.length) setBoundary(sketch.points.map(p => `${p.x},${p.y}`).join('\n'))
  }, [sketch?.kind, sketch?.points])
  const endpoints = sketch?.kind === 'ruler' && sketch.points.length ? [sketch.points[0], sketch.points[1] ?? sketch.cursor].filter(Boolean) : []
  const measure = endpoints.length === 2 ? rulerDistance(endpoints[0]!, endpoints[1]!) : null
  const parameters = <section className="building-panel workspace-tool-parameters" aria-label={split ? taskLabels[task] : '建筑工具'} hidden={split && !detailsActive} inert={split && !detailsActive}>
    <div className="asset-section-heading"><PencilRuler size={16}/><h2>{split ? taskLabels[task] : '建筑工具'}</h2></div>
    {(!split || task === 'room') && <p className="asset-muted">在画布拖画或直接输入尺寸创建房间，随时可撤销。</p>}
    <form hidden={split && task !== 'room'} inert={split && task !== 'room'} onKeyDown={event => {
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !event.nativeEvent.isComposing && event.keyCode !== 229) event.preventDefault()
    }} onSubmit={event => { event.preventDefault(); previewRoom('finish') }}>
      <fieldset className="workspace-form-fields" disabled={disabled || layerLocked}>
        <div className="workspace-form-pair"><label className="building-field">房间名称<input aria-label="房间名称" value={purpose} maxLength={200} onChange={event => setPurpose(event.target.value)}/></label>
        <label className="building-field">形状<select aria-label="房间形状" value={shape} onChange={event => { setShape(event.target.value as typeof shape); onSketch(null) }}><option value="rectangle">矩形</option><option value="orthogonal">正交多边形</option><option value="polygon">多边形 / 斜边</option></select></label></div>
        {shape === 'orthogonal' && <p className="asset-muted">沿水平或垂直方向点出拐角，虚线显示闭合边。</p>}
        {shape === 'rectangle' && <div className="workspace-form-pair">{(['width', 'height'] as const).map((key, index) => <NumberInput displayUnit={scene.units.display} key={key} label={['房间宽度', '房间高度'][index]} value={rect[key]} onCommit={value => { onSketch(null); setRect(current => ({ ...current, [key]: value })) }}/>)}</div>}
        <div className="workspace-form-pair"><NumberInput displayUnit="cm" label="新房间墙厚" value={thickness} onCommit={setThickness}/>
        <label className="building-field">地板材质<select aria-label="新房间地板材质" value={material} onChange={event => setMaterial(event.target.value)}><option value="">基础地板</option>{roomMaterials.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
        </div><label className="building-field">房间建在哪个地面<select aria-label="房间支撑表面" value={support} onChange={event => setSupport(event.target.value)}>{Object.values(scene.floors).filter(floor => floor.id === floorId).map(floor => <option key={floor.id} value={`floor:${floor.id}`}>基础地面 · {floor.name}</option>)}{Object.values(scene.terrainAreas).filter(area => area.floorId === floorId).map((area, index) => <option key={area.id} value={`terrainArea:${area.id}`}>地形 {index + 1} · 高度 {formatDistanceMm(area.groundElevationMm, scene.units.display)}</option>)}</select></label>
      </fieldset>
      <div className="building-tools"><button type="button" className="secondary" aria-pressed={sketch?.kind !== 'ruler' && !!sketch} disabled={disabled || layerLocked} onClick={() => onSketch({ kind: shape, points: [], cursor: null })}><MousePointer2 size={14}/>在图上画房间</button>{!split && <button type="button" className="secondary" aria-pressed={sketch?.kind === 'ruler'} disabled={disabled} onClick={() => onSketch({ kind: 'ruler', points: [], cursor: null })}><Ruler size={14}/>量尺</button>}</div>
      {sketch && <div className="building-sketch-status" role="status"><span>{sketch.kind === 'ruler' ? '依次点击起点与终点' : sketch.kind === 'rectangle' ? `点击矩形对角 · ${sketch.points.length}/2` : `${sketch.kind === 'orthogonal' ? '水平/垂直锁向 · ' : ''}依次点击顶点 · ${sketch.points.length} 点`}</span><button type="button" aria-label="取消绘图或量尺" onClick={() => onSketch(null)}><X size={14}/></button>{measure && <output aria-label="量尺结果">{formatRulerDistance(measure.distanceMm, scene)}<small>ΔX {measure.dxMm} · ΔY {measure.dyMm} mm</small></output>}</div>}
      <button className="primary asset-wide" type="submit" disabled={disabled || layerLocked || !!drawingIncomplete}><Plus size={14}/>创建房间</button>
      <details className="building-details workspace-advanced"><summary>{shape === 'rectangle' ? '精确位置' : '精确输入顶点坐标'}</summary><fieldset disabled={disabled || layerLocked}>{shape === 'rectangle' ? <div className="workspace-form-pair">{(['x', 'y'] as const).map((key, index) => <NumberInput displayUnit={scene.units.display} key={key} label={['房间起点 X', '房间起点 Y'][index]} value={rect[key]} onCommit={value => { onSketch(null); setRect(current => ({ ...current, [key]: value })) }}/>)}</div> : <label className="building-field">每行 x,y（mm）<textarea aria-label="房间多边形顶点" rows={5} value={boundary} onChange={event => { onSketch(null); setBoundary(event.target.value) }}/></label>}</fieldset></details>
    </form>
    <div hidden={split && task !== 'aggregate'} inert={split && task !== 'aggregate'}>
      <DeferredPanel open={!split || (detailsActive && task === 'aggregate')} name="建筑组工具">
        <AggregateBuildingPanel scene={scene} disabled={disabled} onPreview={run} onSelect={onSelect} onSelectMany={onSelectMany}/>
      </DeferredPanel>
    </div>
    <div hidden={split && task !== 'structure'} inert={split && task !== 'structure'}>
      <DeferredPanel open={!split || (detailsActive && task === 'structure')} name="组合结构工具">
        <AggregateStructurePanel scene={scene} disabled={disabled} onPreview={run} onSelect={onSelect}/>
      </DeferredPanel>
    </div>
    {layerLocked && <p className="history-limit">当前图层已锁定，请先选择可编辑图层。</p>}
    {!split && <SceneBoundsPanel scene={scene} floorId={floorId} disabled={disabled || layerLocked} onPreview={run}/>}
    <details className="building-details" hidden={split && task !== 'mask'} inert={split && task !== 'mask'} open={split ? true : undefined}><summary>秘密遮罩</summary><p className="asset-muted">先检查玩家视图，确认遮罩盖住秘密区域和阴影。</p><fieldset disabled={disabled || layerLocked}>{(['x', 'y', 'width', 'height'] as const).map((key, index) => <NumberInput displayUnit={scene.units.display} key={key} label={['遮罩 X', '遮罩 Y', '遮罩宽度', '遮罩高度'][index]} value={mask[key]} onCommit={value => setMask(current => ({ ...current, [key]: value }))}/>)}<button type="button" className="secondary asset-wide" onClick={() => run([{ type: 'upsertManualMask', id: newId(), floorId, boundsMm: mask, layerId }], '新增固定玩家遮罩')}>预览并添加秘密遮罩</button></fieldset></details>
    <details className="building-details" hidden={split && task !== 'note'} inert={split && task !== 'note'} open={split ? true : undefined}><summary>文字与线索</summary><fieldset disabled={disabled || layerLocked}><label className="building-field">内容<textarea aria-label="新注记内容" value={noteText} onChange={event => setNoteText(event.target.value)} rows={3}/></label><label className="building-field">可见性<select aria-label="新注记可见性" value={noteVisibility} onChange={event => setNoteVisibility(event.target.value as typeof noteVisibility)}><option value="gm">仅主持人</option><option value="public">玩家可见</option></select></label><NumberInput displayUnit={scene.units.display} label="新注记 X" value={notePoint.x} onCommit={x => setNotePoint(p => ({ ...p, x }))}/><NumberInput displayUnit={scene.units.display} label="新注记 Y" value={notePoint.y} onCommit={y => setNotePoint(p => ({ ...p, y }))}/><button type="button" className="primary asset-wide" disabled={!noteText.trim()} onClick={() => run([{ type: 'createNote', id: newId(), floorId, layerId, anchor: { type: 'point', positionMm: notePoint }, kind: 'note', text: noteText, visibility: noteVisibility }], '新增文字注记')}>添加注记</button></fieldset></details>

    {split && <section hidden={task !== 'ruler'} inert={task !== 'ruler'} aria-label="量尺参数"><p className="asset-muted">在画布依次点选起点和终点。</p>
      {!sketch && <button type="button" className="secondary asset-wide" disabled={disabled} onClick={() => onSketch({ kind: 'ruler', points: [], cursor: null })}><Ruler size={14}/>开始量尺</button>}
      {sketch?.kind === 'ruler' && <div className="building-sketch-status"><span>{sketch.points.length} / 2 点</span><button type="button" onClick={() => onSketch(null)}>退出量尺</button></div>}
      {measure && <output aria-label="量尺结果">{formatRulerDistance(measure.distanceMm, scene)}<small>ΔX {formatDistanceMm(measure.dxMm, scene.units.display)} · ΔY {formatDistanceMm(measure.dyMm, scene.units.display)}</small></output>}
    </section>}
    {!split && <>
    <div className="building-entity-list" aria-label="建筑对象列表"><h3>房间与墙门</h3>{Object.values(scene.rooms).map(room => <details key={room.id} data-building-room-id={room.id}><summary><button disabled={disabled} onClick={() => onSelect(room.id)}>{room.purpose || '未命名房间'}</button></summary>{Object.values(scene.walls).filter(wall => room.boundaryVertexIds.some((id, i) => id === wall.startVertexId && room.boundaryVertexIds[(i + 1) % room.boundaryVertexIds.length] === wall.endVertexId || id === wall.endVertexId && room.boundaryVertexIds[(i + 1) % room.boundaryVertexIds.length] === wall.startVertexId)).map((wall, i) => <div key={wall.id}><button disabled={disabled} data-building-wall-id={wall.id} onClick={() => onSelect(wall.id)}>墙 {i + 1} · {wall.thicknessMm} mm</button>{Object.values(scene.openings).filter(o => o.wallId === wall.id).map(o => <button key={o.id} data-building-opening-id={o.id} disabled={disabled} onClick={() => onSelect(o.id)}>{o.kind === 'door' ? '门' : '窗'} · {o.widthMm} mm{o.secret ? ' · 秘密' : ''}</button>)}</div>)}</details>)}{Object.values(scene.regions).filter(r => r.kind === 'manualMask').map((r, i) => <button key={r.id} disabled={disabled} onClick={() => onSelect(r.id)}>固定遮罩 {i + 1}</button>)}{Object.values(scene.notes).map(note => <button key={note.id} disabled={disabled} onClick={() => onSelect(note.id)}>注记 · {note.title || note.text.slice(0, 18)}</button>)}</div>
    {orphanWalls.length > 0 && <div className="building-entity-list" aria-label="独立墙列表"><h3>独立墙</h3>{orphanWalls.map((wall, index) => <button key={wall.id} data-building-wall-id={wall.id} disabled={disabled} onClick={() => onSelect(wall.id)}>独立墙 {index + 1} · {wall.thicknessMm} mm</button>)}</div>}
    </>}
    {error && <p role="alert" className="asset-form-error">{error}</p>}
  </section>
  if (!split) return parameters
  return <section className="building-panel workspace-tool-picker" aria-label="建筑工具">
    <div className="workspace-task-picker workspace-building-tasks" role="group" aria-label="建筑任务">
      <h3>绘制与开口</h3>
      <button type="button" aria-pressed={detailsActive && task === 'room'} disabled={disabled} onClick={() => chooseTask('room')}>
        <PencilRuler size={17} aria-hidden="true"/><span><strong>绘制房间</strong><small>矩形、正交或多边形</small></span>
      </button>
      {onOpenings && <button type="button" disabled={disabled} onClick={onOpenings}>
        <DoorOpen size={17} aria-hidden="true"/><span><strong>放置门窗</strong><small>点选墙面放置</small></span>
      </button>}
      <button type="button" aria-pressed={detailsActive && task === 'note'} disabled={disabled} onClick={() => chooseTask('note')}>
        <StickyNote size={17} aria-hidden="true"/><strong>文字与线索</strong>
      </button>
      <button type="button" aria-pressed={detailsActive && task === 'mask'} disabled={disabled} onClick={() => chooseTask('mask')}>
        <Shield size={17} aria-hidden="true"/><strong>秘密遮罩</strong>
      </button>
      <button type="button" aria-pressed={detailsActive && task === 'ruler'} disabled={disabled} onClick={() => chooseTask('ruler')}>
        <Ruler size={17} aria-hidden="true"/><strong>量尺</strong>
      </button>
      <h3>进阶结构</h3>
      <button type="button" aria-pressed={detailsActive && task === 'aggregate'} disabled={disabled} onClick={() => chooseTask('aggregate')}>
        <Boxes size={17} aria-hidden="true"/><span><strong>建筑组</strong><small>整栋创建、移动与旋转</small></span>
      </button>
      <button type="button" aria-pressed={detailsActive && task === 'structure'} disabled={disabled} onClick={() => chooseTask('structure')}>
        <Scissors size={17} aria-hidden="true"/><span><strong>组合结构</strong><small>拆分或组合构件</small></span>
      </button>
    </div>
    <div className="workspace-task-related">
      {onBrowseScene && <button type="button" className="secondary asset-wide" onClick={onBrowseScene}>查看已有建筑与注记</button>}
      {onOpenSettings && <button type="button" className="secondary asset-wide" onClick={onOpenSettings}>场景设置 · 世界与导出范围</button>}
    </div>
    {detailsTarget && createPortal(parameters, detailsTarget)}
  </section>
}
