import type { HistoryIdentity } from '../../shared/model/history'
import { resolveFloorOutput } from '../../shared/floors/output'
import { visualBase } from '../../shared/visual/base.js'
import { surfaceStyle } from '../../shared/appearance/graph'
import { defaultMaterialPaint } from '../../shared/appearance/surface-paint'
import { sceneOutputBackgroundSchema } from '../../shared/validation/scene-background'
import type { AppearanceGraph } from '../../shared/model/appearance'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Palette } from 'lucide-react'
import type { SceneDocument, PointMm, SurfaceStyle } from '../../shared/model/scene'
import type { SceneCommand } from '../../shared/commands/commands'
import { emptyVisualSystem, type VisualBoundary, type VisualEdgeLook, type VisualFog, type VisualFilter, type VisualEnvironment } from '../../shared/visual/types'
import { DIRECTIONAL_LIGHT_PRESETS } from '../../shared/visual/light-geometry'
import type { CanvasWorldTool } from '../native-canvas/building-session'
import LightingPanel from './LightingPanel'
import { newId } from './runtime'
import { terrainBoundaryChain } from '../../shared/visual/geometry'
import { boundaryDeformationCommand, type BoundaryDeformation } from '../../shared/visual/deformation'
import { naturalizeVisualBoundary, roadContourSegments, joinRoadContourEndpoints } from '../../shared/visual/natural-contours'
import './visual.css'
import TerrainTransitionPanel from './TerrainTransitionPanel'
import AtmospherePresets from './AtmospherePresets'
import SurfaceDetailTools from './SurfaceDetailTools'
import { TERRAIN_CLIFF_STYLES } from '../../shared/visual/terrain-cliff-style'
import { neutralColorFilter } from '../../shared/visual/color-filter'
import { visualFilterColor } from '../../shared/visual/visual-filter-color'
import { ColorFilterControls } from './ColorFilterControls'

export type VisualTab = 'artStyle' | 'surface' | 'edge' | 'background' | 'environment' | 'light' | 'fog' | 'filter'
export interface VisualBoundaryEditor { boundary: VisualBoundary; nodesOnly?: boolean; onChange: (value: VisualBoundary) => void }
const line = (a: PointMm, b: PointMm) => ({ id: newId(), start: { ...a }, control1: { x: Math.round((2 * a.x + b.x) / 3), y: Math.round((2 * a.y + b.y) / 3) }, control2: { x: Math.round((a.x + 2 * b.x) / 3), y: Math.round((a.y + 2 * b.y) / 3) }, end: { ...b } })
const names = { shore: '海岸 · 湿沙与泡沫', cliff: '连续崖面', grass: '草沿', path: '道路边带', fence: '围栏 · 装饰' }
const tabs = {
  artStyle: { label: '画风', help: '选一种画风，为整张地图定下笔触。' },
  environment: { label: '环境', help: '' },
  light: { label: '灯光', help: '在画布布灯，也可以让光从窗户照进来。' },
  surface: { label: '材质', help: '挑一个表面，换上合适的材质与纹理。' },
  background: { label: '背景', help: '为地图选底色，或让空白处透明。' },
  filter: { label: '滤镜', help: '给整层地图、图层或选区加一层色调。' },
  fog: { label: '雾', help: '选一处房间或地形，调出想要的雾色和浓淡。' },
  edge: { label: '边界', help: '沿地形或道路曲线铺上草沿、岸线等边带。' },
} satisfies Record<VisualTab, { label: string; help: string }>
const number = (label: string, value: number, change: (value: number) => void, min?: number, max?: number, step = 1) =>
  <label key={label}>{label}<input aria-label={`视觉${label}`} type="number" value={value} min={min} max={max} step={step} onChange={event => change(Number(event.target.value))}/></label>

function BackgroundControls({ background, onPreview, onDraftChange }: {
  background: SceneDocument['outputBackground']
  onPreview: (commands: SceneCommand[], label: string) => void
  onDraftChange?: () => void
}) {
  const savedMode = background?.mode ?? 'default'
  const savedColor = background?.mode === 'solid' ? background.color : '#F4F0E5'
  const [mode, setMode] = useState(savedMode)
  const [color, setColor] = useState(savedColor)
  const [error, setError] = useState<string | null>(null)
  const dirty = mode !== savedMode || mode === 'solid' && color !== savedColor
  const applyBackground = () => {
    if (mode === 'default') {
      onPreview([{ type: 'setSceneBackground', background: null }], '恢复默认背景')
      return
    }
    const parsed = sceneOutputBackgroundSchema.safeParse(mode === 'solid' ? { mode, color } : { mode })
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? '请选择有效的背景。')
      return
    }
    setError(null)
    onPreview([{ type: 'setSceneBackground', background: parsed.data }], '应用地图背景')
  }
  return <section className="workspace-control-section" aria-label="输出背景">
    <label>背景方式<select aria-label="输出背景方式" value={mode} onChange={event => {
      const next = event.target.value as typeof mode
      setMode(next)
      setError(null)
      if (next !== savedMode || next === 'solid' && color !== savedColor) onDraftChange?.()
    }}>
      <option value="default">默认背景</option><option value="solid">纯色背景</option><option value="transparent">透明背景</option>
    </select></label>
    {mode === 'solid' && <label>背景颜色<input aria-label="输出背景颜色" type="text" maxLength={7} spellCheck={false} value={color} onChange={event => {
      setColor(event.target.value)
      setError(null)
      if (savedMode !== 'solid' || event.target.value !== savedColor) onDraftChange?.()
    }}/></label>}
    {error && <p role="alert" className="asset-form-error">{error}</p>}
    <button type="button" className="primary asset-wide" disabled={!dirty} onClick={applyBackground}>应用背景</button>
  </section>
}

const surfaceCollections = { room: 'rooms', terrainArea: 'terrainAreas', wall: 'walls', path: 'paths', terrainEdge: 'terrainEdges', terrainConnection: 'terrainConnections' } as const
const surfaceNames = { room: '房间', terrainArea: '地形', wall: '墙面', path: '道路', terrainEdge: '边缘', terrainConnection: '台阶或坡道' }
type SurfaceKind = keyof typeof surfaceCollections
const surfaceKinds = Object.keys(surfaceCollections) as SurfaceKind[]

function MaterialControls({ floorId, scene, appearance, selectedIds, onPreview }: {
  floorId: string; scene: SceneDocument; appearance: AppearanceGraph; selectedIds: readonly string[]; onPreview: (commands: SceneCommand[], label: string) => void
}) {
  const materials = Object.values(scene.materials)
  const kindOf = (id: string) => surfaceKinds.find(kind => Object.hasOwn(scene[surfaceCollections[kind]], id))
  const selectedSurfaceId = selectedIds.length === 1 && kindOf(selectedIds[0]) ? selectedIds[0] : null
  const readStyle = (id: string): SurfaceStyle | null => {
    const source = appearance.sources[appearance.surfaceSources[id]]
    const saved = source?.kind === 'surface' ? source.snapshot : surfaceStyle(scene, id)
    if (saved) return structuredClone(saved)
    return materials.length ? { base: defaultMaterialPaint(materials[0], kindOf(id) === 'path' ? 'path' : undefined), overlays: [] } : null
  }
  const [target, setTarget] = useState<{ kind: SurfaceKind; id: string } | null>(() => selectedSurfaceId ? { kind: kindOf(selectedSurfaceId)!, id: selectedSurfaceId } : null)
  const [style, setStyle] = useState(() => selectedSurfaceId ? readStyle(selectedSurfaceId) : null)
  const drafts = useRef(new Map<string, SurfaceStyle>())
  const select = (id: string) => {
    if (id === target?.id) return
    if (target && style) drafts.current.set(target.id, structuredClone(style))
    const kind = kindOf(id)
    if (!kind) { setTarget(null); setStyle(null); return }
    setTarget({ kind, id })
    const draft = drafts.current.get(id)
    setStyle(draft ? structuredClone(draft) : readStyle(id))
  }
  // A new canvas selection can fill an empty target without retargeting a draft.
  useEffect(() => { if (!target && selectedSurfaceId) select(selectedSurfaceId) }, [selectedSurfaceId])
  const targetExists = target && Object.hasOwn(scene[surfaceCollections[target.kind]], target.id)
  const changeOverlay = (id: string, changes: Partial<SurfaceStyle['overlays'][number]>) =>
    setStyle(current => current && { ...current, overlays: current.overlays.map(overlay => overlay.id === id ? { ...overlay, ...changes } : overlay) })
  const addOverlay = () => {
    if (!target || !style || style.overlays.length >= 8) return
    const floor = scene[surfaceCollections[target.kind]][target.id].floorId
    const bounds = scene.floors[floor].boundsMm
    const x = Math.round(bounds.x + bounds.width * .35), y = Math.round(bounds.y + bounds.height * .35)
    const width = Math.round(bounds.width * .3), height = Math.round(bounds.height * .3)
    setStyle({ ...style, overlays: [...style.overlays, {
      id: newId(),
      boundaryMm: [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }],
      paint: defaultMaterialPaint(scene.materials[style.base.materialRef.id]),
      blendWidthMm: 250,
      renderOrder: style.overlays.length,
    }] })
  }
  const materialOptions = materials.map(material => <option key={material.id} value={material.id}>{material.name}</option>)
  const materialRef = (id: string) => ({ id, version: scene.materials[id].version })
  return <>
    <button type="button" className="secondary asset-wide" disabled={!selectedSurfaceId} onClick={() => { if (selectedSurfaceId) select(selectedSurfaceId) }}>使用选中的表面</button>
    <label>表面<select aria-label="视觉铺装对象" value={target?.id ?? ''} onChange={event => select(event.target.value)}>
      <option value="">选择表面</option>
      {surfaceKinds.flatMap(kind => Object.values(scene[surfaceCollections[kind]]).filter(entity => !floorId || entity.floorId === floorId)
        .map(entity => <option key={entity.id} value={entity.id}>{surfaceNames[kind]} · {entity.id}</option>))}
    </select></label>
    {target && !targetExists && <p role="status" className="asset-form-error">这个表面已被移除，请重新选择。</p>}
    {style && target && targetExists && <>
      <label>底材<select aria-label="视觉铺装底材" value={style.base.materialRef.id} onChange={event => setStyle({ ...style, base: { ...style.base, materialRef: materialRef(event.target.value) } })}>{materialOptions}</select></label>
      <div className="visual-pair">
        {number('纹理宽 mm', style.base.tileSizeMm.width, width => setStyle({ ...style, base: { ...style.base, tileSizeMm: { ...style.base.tileSizeMm, width } } }))}
        {number('纹理高 mm', style.base.tileSizeMm.height, height => setStyle({ ...style, base: { ...style.base, tileSizeMm: { ...style.base.tileSizeMm, height } } }))}
      </div>
      {number(style.base.alignment === 'route' ? '相对路线方向 °' : '纹理方向 °', style.base.rotationDeg, rotationDeg => setStyle({ ...style, base: { ...style.base, rotationDeg } }))}
      <details className="workspace-advanced"><summary>对齐与偏移</summary>
        <label>对齐<select value={style.base.alignment} onChange={event => setStyle({ ...style, base: { ...style.base, alignment: event.target.value as SurfaceStyle['base']['alignment'] } })}>
          <option value="world">世界坐标（邻面保持相位）</option><option value="surface">表面坐标</option>
          {target.kind === 'path' && <option value="route">沿路线铺设</option>}
        </select></label>
        <div className="visual-pair">
          {number(style.base.alignment === 'route' ? '沿线偏移 mm' : '纹理原点X mm', style.base.originMm.x, x => setStyle({ ...style, base: { ...style.base, originMm: { ...style.base.originMm, x } } }))}
          {number(style.base.alignment === 'route' ? '横向偏移 mm' : '纹理原点Y mm', style.base.originMm.y, y => setStyle({ ...style, base: { ...style.base, originMm: { ...style.base.originMm, y } } }))}
        </div>
      </details>
      <details className="workspace-advanced"><summary>局部材质覆盖 · {style.overlays.length}</summary>
        {style.overlays.map((overlay, index) => <div key={overlay.id} className="visual-segment">
          <strong>覆盖 {index + 1}</strong>
          <label>材质<select value={overlay.paint.materialRef.id} onChange={event => changeOverlay(overlay.id, { paint: { ...overlay.paint, materialRef: materialRef(event.target.value) } })}>{materialOptions}</select></label>
          {number(`覆盖${index + 1}羽化 mm`, overlay.blendWidthMm, blendWidthMm => changeOverlay(overlay.id, { blendWidthMm }))}
          {number(`覆盖${index + 1}透明度`, overlay.paint.opacity, opacity => changeOverlay(overlay.id, { paint: { ...overlay.paint, opacity } }), 0, 1, .05)}
          {overlay.boundaryMm.map((point, row) => <div key={row} className="visual-pair">
            {(['x', 'y'] as const).map(axis => number(`覆盖${index + 1}点${row + 1}${axis}`, point[axis], value => {
              changeOverlay(overlay.id, { boundaryMm: overlay.boundaryMm.map((entry, i) => i === row ? { ...entry, [axis]: value } : entry) })
            }))}
          </div>)}
          <button type="button" onClick={() => setStyle({ ...style, overlays: style.overlays.filter(value => value.id !== overlay.id) })}>移除此覆盖</button>
        </div>)}
        <button type="button" disabled={style.overlays.length >= 8} onClick={addOverlay}>添加局部覆盖</button>
      </details>
      <button type="button" className="secondary asset-wide" onClick={() => { drafts.current.delete(target.id); setStyle(readStyle(target.id)) }}>还原已保存的材质</button>
      <button type="button" className="primary asset-wide" onClick={() => onPreview([{ type: 'setVisualSurface', kind: target.kind, id: target.id, style }], '应用表面材质')}>应用材质</button>
    </>}
    {scene.mapMode === 'scene' && <SurfaceDetailTools floorId={floorId} key={`${scene.sceneId}-${scene.revision}`} scene={scene} appearance={appearance} selectedIds={selectedIds} onPreview={onPreview}/>}
  </>
}

export default function VisualPanel({ scene, appearance, historyIdentity, layerId, selectedIds, disabled, onPreview, onBoundaryEditor, onDraftChange, onLightCanvasTool, onCanvasStart, surfaceRequest, detailsTarget, detailsActive = true, activeTab, onTabChange, onInspect, artStyleControls }: {
  scene: SceneDocument; appearance: AppearanceGraph; historyIdentity?: HistoryIdentity; layerId: string; selectedIds: readonly string[]; disabled: boolean
  onPreview: (commands: SceneCommand[], label: string) => void
  onBoundaryEditor: (value: VisualBoundaryEditor | null) => void
  onDraftChange?: () => void
  onLightCanvasTool?: (tool: CanvasWorldTool | null) => void
  onCanvasStart?: () => void
  surfaceRequest?: number; detailsTarget?: HTMLElement | null
  detailsActive?: boolean
  activeTab?: VisualTab
  onTabChange?: (tab: VisualTab) => void
  onInspect?: () => void
  artStyleControls?: ReactNode
}) {
  const visual = visualBase(scene) ?? emptyVisualSystem(), floorId = scene.userLayers[layerId]?.floorId ?? (Object.keys(scene.floors).length === 1 ? Object.keys(scene.floors)[0] : '')
  const entity = () => ({ id: newId(), floorId, layerId, visibility: 'public' as const, editLocked: false })
  const [localTab, setTab] = useState<VisualTab>(artStyleControls ? 'artStyle' : 'environment')
  const tab = activeTab ?? localTab, split = detailsTarget !== undefined
  const [boundary, setBoundary] = useState<VisualBoundary | null>(null), [source, setSource] = useState('decoration')
  const [wholeRing, setWholeRing] = useState(true), [startPoint, setStartPoint] = useState(''), [endPoint, setEndPoint] = useState('')
  const [edge, setEdge] = useState<VisualEdgeLook | null>(null), [env, setEnv] = useState<VisualEnvironment>(() => ({ ...(scene.floors[floorId]?.environment ?? visual.environment) }))
  const b = resolveFloorOutput(scene, floorId).boundsMm, center = { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) }
  const [fog, setFog] = useState<VisualFog>(() => ({ ...entity(), boundaryMm: [{ x: b.x, y: b.y }, { x: b.x + b.width, y: b.y }, { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height }], color: '#CAD9DC', opacity: .15, directionDeg: 25, scaleMm: 2500, seed: newId(), enabled: true }))
  const newFilter = (): VisualFilter => ({ ...entity(), target: { kind: 'scene' }, preset: 'neutral', exposure: 1, saturation: 1, contrast: 1, grain: 0, vignette: 0, seed: newId(), enabled: true, colorFilter: neutralColorFilter() })
  const [filter, setFilter] = useState(newFilter)
  const [filterRegion, setFilterRegion] = useState<PointMm[]>([])
  const [error, setError] = useState('')
  const [naturalStrength, setNaturalStrength] = useState(.85)
  const [joinTarget, setJoinTarget] = useState(''), [joinFirstEnd, setJoinFirstEnd] = useState<'start' | 'end'>('end'), [joinSecondEnd, setJoinSecondEnd] = useState<'start' | 'end'>('end')
  const naturalize = (kind: 'smooth' | 'natural') => {
    if (!boundary) return
    try {
      if (kind === 'smooth' && boundary.binding.kind === 'path') {
        const path = scene.paths[boundary.binding.pathId]
        if (!path) throw new Error('当前曲线的道路已不存在，请重新选择。')
        const anchors = [...boundary.segments.map(segment => segment.start), boundary.segments.at(-1)!.end]
        setBoundary({ ...boundary, segments: roadContourSegments(anchors, { widthMm: path.widthMm, strength: naturalStrength,
          idPrefix: newId(), sampleSpacingMm: boundary.sampleSpacingMm, toleranceMm: boundary.toleranceMm }) })
      } else setBoundary(naturalizeVisualBoundary(boundary, { kind, strength: naturalStrength, seed: boundary.id }))
      setError(''); onDraftChange?.()
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }
  const [deformSegment, setDeformSegment] = useState('*'), [bendMm, setBendMm] = useState(250), [stretchFactor, setStretchFactor] = useState(1.1)
  const [stretchAxis, setStretchAxis] = useState<'tangent' | 'x' | 'y'>('tangent'), [stretchAnchor, setStretchAnchor] = useState<'start' | 'center' | 'end'>('start')
  const deform = (kind: BoundaryDeformation['kind']) => {
    if (!boundary) return
    try {
      const segmentIds = boundary.segments.some(segment => segment.id === deformSegment) ? [deformSegment] : boundary.segments.map(segment => segment.id)
      const request: BoundaryDeformation = kind === 'bend' ? { kind, segmentIds, offsetMm: bendMm }
        : { kind, segmentIds, factor: stretchFactor, axis: stretchAxis, anchor: stretchAnchor }
      setBoundary(boundaryDeformationCommand(boundary, request).boundary); setError(''); onDraftChange?.()
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }
  useEffect(() => { onBoundaryEditor(tab === 'edge' && boundary ? { boundary, onChange: setBoundary } : null); return () => onBoundaryEditor(null) }, [boundary, tab])
  const color = (label: string, value: string, change: (value: string) => void) => <label>{label}<input aria-label={`视觉${label}`} type="color" value={value} onChange={e => change(e.target.value)}/></label>
  const check = (label: string, value: boolean, change: (value: boolean) => void) => <label className="visual-check"><input aria-label={`视觉${label}`} type="checkbox" checked={value} onChange={e => change(e.target.checked)}/>{label}</label>
  const submit = (commands: SceneCommand[], label: string) => { setError(''); onBoundaryEditor(null); onPreview(commands, label) }
  const joinRoads = () => {
    if (!boundary || boundary.binding.kind !== 'path') return
    try {
      const other = visual.boundaries[joinTarget]
      if (!other || other.binding.kind !== 'path') throw new Error('请选择另一条已有道路曲线。')
      const firstPath = scene.paths[boundary.binding.pathId], secondPath = scene.paths[other.binding.pathId]
      if (!firstPath || !secondPath) throw new Error('道路曲线绑定已失效，请重新选择。')
      const joined = joinRoadContourEndpoints(boundary, other, { widthMm: firstPath.widthMm, secondWidthMm: secondPath.widthMm,
        firstEnd: joinFirstEnd, secondEnd: joinSecondEnd, strength: naturalStrength, idPrefix: newId() })
      submit([{ type: 'upsertVisualBoundary', boundary: joined.first }, { type: 'upsertVisualBoundary', boundary: joined.second }], '用圆弧连接两条道路')
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }
  const createBoundary = () => {
    try {
      const separator = source.indexOf(':'), kind = separator < 0 ? source : source.slice(0, separator), id = source.slice(separator + 1)
      let points: PointMm[], binding: VisualBoundary['binding'], closed = false
      if (kind === 'terrain') {
        const area = scene.terrainAreas[id]; if (!area) throw new Error('请选择地形。')
        closed = wholeRing
        const startPointId = startPoint || area.boundaryMm[0].id, endPointId = wholeRing ? startPointId : endPoint || area.boundaryMm[1].id
        const side = { areaId: id, startPointId, endPointId, reverse: false }
        points = terrainBoundaryChain(area, side, closed).map(p => ({ ...p.positionMm }))
        if (points.length > (closed ? 32 : 33)) throw new Error('已有轮廓超过32点，请选择已有曲线或先简化结构；不会丢弃轮廓点。')
        binding = { kind: 'terrain', sides: [side] }
      } else if (kind === 'path') {
        const path = scene.paths[id]; if (!path) throw new Error('请选择道路。')
        points = path.centerlineMm.map(p => ({ ...p })); binding = { kind: 'path', pathId: id }
      } else { points = [{ x: Math.round(b.x + b.width / 4), y: center.y }, { x: Math.round(b.x + b.width * .75), y: center.y }]; binding = { kind: 'decoration' } }
      const value: VisualBoundary = { ...entity(), closed, segments: points.slice(0, closed ? undefined : -1).map((p, i) => line(p, points[(i + 1) % points.length])), sampleSpacingMm: 500, toleranceMm: 15, binding }
      setBoundary(value); setEdge({ ...entity(), boundaryId: value.id, kind: 'shore', side: 'right', widthMm: 1000, color: '#AE916A', accentColor: '#FFF7DA', opacity: .8, intensity: .7, seed: newId(), repeatMm: 700, enabled: true }); setError('')
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }
  const directional = env.directionalLight
  const parameters = <section className="visual-panel workspace-tool-parameters" aria-label="外观与氛围参数" hidden={split && !detailsActive} inert={split && !detailsActive}>
    {tabs[tab].help && <p className="workspace-panel-intro">{tabs[tab].help}</p>}
    {tab === 'artStyle' ? <div data-art-style-controls>{artStyleControls}</div> : <>
    <fieldset disabled={disabled}>
    {tab === 'background' && <BackgroundControls key={`${scene.sceneId}:${JSON.stringify(scene.outputBackground ?? null)}`}
      background={scene.outputBackground} onPreview={submit} onDraftChange={onDraftChange}/>}
    {tab === 'environment' && <AtmospherePresets scene={scene} historyIdentity={historyIdentity} layerId={layerId} disabled={disabled} onPreview={submit}/>}
    {tab === 'edge' && <><section className="workspace-control-section" aria-label="曲线与边带"><label>已有曲线<select aria-label="视觉已有曲线" value={boundary?.id && visual.boundaries[boundary.id] ? boundary.id : ''} onChange={e => { const value = visual.boundaries[e.target.value]; setBoundary(value ? structuredClone(value) : null); const look = Object.values(visual.edgeLooks).find(v => v.boundaryId === value?.id); setEdge(look ? structuredClone(look) : null) }}><option value="">选择曲线</option>{Object.values(visual.boundaries).filter(value => value.floorId === floorId).map(v => <option key={v.id} value={v.id}>{v.binding.kind === 'terrain' ? '地形' : v.binding.kind === 'path' ? '道路' : '装饰'} · {v.id}</option>)}</select></label>
    <details className="workspace-advanced" open={!boundary}><summary>从现有轮廓建立曲线</summary><label>绑定对象<select aria-label="视觉曲线绑定" value={source} onChange={e => { setSource(e.target.value); setStartPoint(''); setEndPoint('') }}><option value="decoration">独立装饰线</option>{Object.values(scene.terrainAreas).filter(area => area.floorId === floorId).map(a => <option key={a.id} value={`terrain:${a.id}`}>地形 · {a.id}</option>)}{Object.values(scene.paths).filter(path => path.floorId === floorId).map(a => <option key={a.id} value={`path:${a.id}`}>道路 · {a.id}</option>)}</select></label>{source.startsWith('terrain:') && (() => { const area = scene.terrainAreas[source.slice(8)]; if (!area) return null; return <>{check('完整闭合轮廓', wholeRing, setWholeRing)}{!wholeRing && <p>沿顺时针方向选择轮廓的起点和终点。</p>}<label>起点<select aria-label="视觉曲线起点" value={startPoint || area.boundaryMm[0].id} onChange={e => setStartPoint(e.target.value)}>{area.boundaryMm.map((p,i) => <option key={p.id} value={p.id}>点 {i+1} · {p.positionMm.x}, {p.positionMm.y}</option>)}</select></label>{!wholeRing && <label>终点<select aria-label="视觉曲线终点" value={endPoint || area.boundaryMm[1].id} onChange={e => setEndPoint(e.target.value)}>{area.boundaryMm.map((p,i) => <option key={p.id} value={p.id}>点 {i+1} · {p.positionMm.x}, {p.positionMm.y}</option>)}</select></label>}</> })()}<button className="secondary asset-wide" onClick={createBoundary}>建立曲线草稿</button></details>
    {boundary && <><details className="workspace-advanced"><summary>曲线精细设置</summary>{number('采样间距 mm', boundary.sampleSpacingMm, v => setBoundary({ ...boundary, sampleSpacingMm: v }), 4, 20000)}</details>
    <details className="workspace-advanced"><summary>柔和转弯与自然起伏</summary>
      <p className="asset-muted">{boundary.binding.kind === 'path' ? '圆顺道路转弯，保留端点和净宽。' : '柔化曲线的转弯与起伏，保留起点和终点。'}</p>
      {number('轮廓柔和强度', naturalStrength, setNaturalStrength, 0, 1, .05)}
      <button type="button" className="secondary asset-wide" onClick={() => naturalize('smooth')}>柔和转弯草稿</button>
      <button type="button" className="secondary asset-wide" onClick={() => naturalize('natural')}>自然起伏草稿</button>
    </details>
    {boundary.binding.kind === 'path' && <details className="workspace-advanced"><summary>两条道路端点圆弧连接</summary>
      <p className="asset-muted">选一条在同一点相接的道路，把交接处修成圆弧。</p>
      <label>另一条道路曲线<select aria-label="道路圆弧连接目标" value={joinTarget} onChange={event => setJoinTarget(event.target.value)}><option value="">选择道路曲线</option>{Object.values(visual.boundaries).filter(value => value.id !== boundary.id && value.floorId === boundary.floorId && value.binding.kind === 'path').map(value => <option key={value.id} value={value.id}>{value.binding.kind === 'path' ? value.binding.pathId : value.id}</option>)}</select></label>
      <label>当前道路端点<select aria-label="当前道路连接端点" value={joinFirstEnd} onChange={event => setJoinFirstEnd(event.target.value as 'start' | 'end')}><option value="start">起点</option><option value="end">终点</option></select></label>
      <label>另一道路端点<select aria-label="另一道路连接端点" value={joinSecondEnd} onChange={event => setJoinSecondEnd(event.target.value as 'start' | 'end')}><option value="start">起点</option><option value="end">终点</option></select></label>
      <button type="button" className="secondary asset-wide" disabled={!joinTarget} onClick={joinRoads}>用圆弧连接道路</button>
    </details>}
    {scene.mapMode === 'scene' ? <details className="workspace-advanced"><summary>组件弯曲与局部拉伸</summary>
      <p className="asset-muted">{boundary.binding.kind === 'decoration' ? '调整装饰曲线的形状。' : boundary.binding.kind === 'path' ? '道路中心线会随曲线一起调整。' : '地形轮廓会随曲线一起调整。'}</p>
      <label>变形控制段<select aria-label="组件变形控制段" value={boundary.segments.some(segment => segment.id === deformSegment) ? deformSegment : '*'} onChange={event => setDeformSegment(event.target.value)}><option value="*">全部控制段</option>{boundary.segments.map((segment, index) => <option key={segment.id} value={segment.id}>第 {index + 1} 段 · {segment.id}</option>)}</select></label>
      {number('组件弯曲量 mm', bendMm, setBendMm, -100000, 100000)}<button type="button" className="secondary asset-wide" onClick={() => deform('bend')}>弯曲组件草稿</button>
      {number('组件拉伸倍数', stretchFactor, setStretchFactor, .1, 10, .05)}
      <label>拉伸方向<select aria-label="组件拉伸方向" value={stretchAxis} onChange={event => setStretchAxis(event.target.value as typeof stretchAxis)}><option value="tangent">所选链起终点方向</option><option value="x">世界X轴</option><option value="y">世界Y轴</option></select></label>
      <label>固定锚点<select aria-label="组件拉伸固定锚点" value={stretchAnchor} onChange={event => setStretchAnchor(event.target.value as typeof stretchAnchor)}><option value="start">所选链起点</option><option value="center">控制范围中心</option><option value="end">所选链终点</option></select></label>
      <button type="button" className="secondary asset-wide" onClick={() => deform('stretch')}>拉伸组件草稿</button>
    </details> : <p className="asset-muted">组件弯曲与局部拉伸适用于场景地图。</p>}
    <details className="workspace-advanced"><summary>控制点坐标 · {boundary.segments.length} 段</summary>{boundary.segments.map((seg, index) => <div className="visual-segment" key={seg.id}><strong>第 {index + 1} 段</strong>{(['start', 'control1', 'control2', 'end'] as const).map(key => <div className="visual-pair" key={key}>{(['x', 'y'] as const).map(axis => number(`${({ start: '起点', control1: '控制1', control2: '控制2', end: '终点' })[key]}${axis}`, seg[key][axis], v => { const next = structuredClone(boundary); next.segments[index][key][axis] = Math.round(v); if (key === 'start' && (index > 0 || next.closed)) next.segments[(index + next.segments.length - 1) % next.segments.length].end[axis] = Math.round(v); if (key === 'end' && (index < next.segments.length - 1 || next.closed)) next.segments[(index + 1) % next.segments.length].start[axis] = Math.round(v); setBoundary(next) }))}</div>)}</div>)}</details>
    {boundary.binding.kind === 'terrain' && !boundary.closed && !visual.boundaries[boundary.id] && <details className="workspace-advanced"><summary>共享另一侧地形</summary><p>让相邻地形共用这段边线。</p><label>邻面<select aria-label="视觉共享邻面" value={boundary.binding.sides[1]?.areaId ?? ''} onChange={e => { const area = scene.terrainAreas[e.target.value]; if (boundary.binding.kind !== 'terrain') return; const end = boundary.segments.at(-1)!.end, start = boundary.segments[0].start; const a = area?.boundaryMm.find(p => p.positionMm.x === end.x && p.positionMm.y === end.y), b = area?.boundaryMm.find(p => p.positionMm.x === start.x && p.positionMm.y === start.y); setBoundary({ ...boundary, binding: { ...boundary.binding, sides: area ? [boundary.binding.sides[0], { areaId: area.id, startPointId: a?.id ?? area.boundaryMm[0].id, endPointId: b?.id ?? area.boundaryMm[1].id, reverse: true }] : [boundary.binding.sides[0]] } }) }}><option value="">无</option>{Object.values(scene.terrainAreas).filter(a => a.floorId === floorId).filter(a => boundary.binding.kind === 'terrain' && a.id !== boundary.binding.sides[0].areaId).map(a => <option key={a.id}>{a.id}</option>)}</select></label>{boundary.binding.sides[1] && (['startPointId','endPointId'] as const).map(key => <label key={key}>{key === 'startPointId' ? '邻面起点（曲线终点）' : '邻面终点（曲线起点）'}<select value={boundary.binding.kind === 'terrain' ? boundary.binding.sides[1][key] : ''} onChange={e => { if (boundary.binding.kind !== 'terrain') return; setBoundary({ ...boundary, binding: { ...boundary.binding, sides: [boundary.binding.sides[0], { ...boundary.binding.sides[1], [key]: e.target.value }] } }) }}>{(boundary.binding.kind === 'terrain' ? scene.terrainAreas[boundary.binding.sides[1].areaId]?.boundaryMm ?? [] : []).map((p,i) => <option key={p.id} value={p.id}>点 {i+1} · {p.positionMm.x}, {p.positionMm.y}</option>)}</select></label>)}</details>}
    {!edge && scene.mapMode === 'scene' && <button type="button" className="secondary asset-wide" onClick={() => { setEdge({ ...entity(), boundaryId: boundary.id, kind: 'shore', side: 'right', widthMm: 1000, color: '#AE916A', accentColor: '#FFF7DA', opacity: .8, intensity: .7, seed: newId(), repeatMm: 700, enabled: true }); onDraftChange?.() }}>为此曲线添加边带组件</button>}
    {edge && <><label>边带样式<select aria-label="视觉边带样式" value={edge.kind} onChange={e => { const { renderProfile, ...rest } = edge; const kind = e.target.value as VisualEdgeLook['kind']; setEdge({ ...rest, kind, ...(kind === 'cliff' && renderProfile ? { renderProfile } : {}) }) }}>{Object.entries(names).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label><label>贴边方向<select value={edge.side} onChange={e => setEdge({ ...edge, side: e.target.value as VisualEdgeLook['side'] })}><option value="left">曲线左侧</option><option value="right">曲线右侧</option><option value="both">两侧</option></select></label><div className="visual-pair">{number('边带宽 mm', edge.widthMm, v => setEdge({ ...edge, widthMm: v }), 1, 5000)}{number('细节间隔 mm', edge.repeatMm, v => setEdge({ ...edge, repeatMm: v }), 20, 20000)}</div><div className="visual-pair">{color('边带主色', edge.color, v => setEdge({ ...edge, color: v }))}{color('边带细节色', edge.accentColor, v => setEdge({ ...edge, accentColor: v }))}</div>{number('边带强度', edge.intensity, v => setEdge({ ...edge, intensity: v }), 0, 2, .05)}{number('边带透明度', edge.opacity, v => setEdge({ ...edge, opacity: v }), 0, 1, .05)}{edge.kind === 'cliff' && <>{check('细化崖面层次', !!edge.renderProfile, enabled => { if (enabled) setEdge({ ...edge, renderProfile: 'rockRelief2' }); else { const { renderProfile: _profile, ...plain } = edge; setEdge(plain) } })}{edge.renderProfile && <label>崖面画法<select aria-label="崖面层次画法" value={edge.renderProfile} onChange={e => setEdge({ ...edge, renderProfile: e.target.value as VisualEdgeLook['renderProfile'] })}>{TERRAIN_CLIFF_STYLES.map(style => <option key={style.value} value={style.value}>{style.label}</option>)}</select></label>}</>}{check('启用边带', edge.enabled, v => setEdge({ ...edge, enabled: v }))}</>}
    <button type="button" className="primary asset-wide" onClick={() => submit([{ type: 'upsertVisualBoundary', boundary }, ...(edge ? [{ type: 'upsertVisualEdgeLook' as const, edgeLook: edge }] : [])], '应用曲线与边带')}>{edge ? '应用边带' : '应用曲线'}</button>
    {visual.boundaries[boundary.id] && <button className="secondary asset-wide" onClick={() => submit([...Object.values(visual.edgeLooks).filter(v => v.boundaryId === boundary.id).map(v => ({ type: 'removeVisualEffect' as const, kind: 'edgeLook' as const, id: v.id })), { type: 'removeVisualBoundary', id: boundary.id, detach: true }], '解除曲线绑定并保留当前轮廓')}>移除相连边带并解除曲线绑定</button>}
    <details className="workspace-advanced"><summary>这条曲线的全部效果</summary>{Object.values(visual.edgeLooks).filter(v => v.boundaryId === boundary.id).map(v => <div key={v.id}><span>{names[v.kind]}</span><button onClick={() => setEdge(structuredClone(v))}>编辑</button><button onClick={() => submit([{ type: 'upsertVisualEdgeLook', edgeLook: { ...v, enabled: !v.enabled } }], '切换边带效果')}>{v.enabled ? '停用' : '启用'}</button><button onClick={() => submit([{ type: 'removeVisualEffect', kind: 'edgeLook', id: v.id }], '移除边带效果')}>移除</button></div>)}</details></>}
    </section>
    </>}
    {scene.mapMode === 'scene' && <details className="workspace-advanced" hidden={tab !== 'edge'}><summary>地形材质过渡</summary><p className="workspace-panel-intro">沿已保存的地形或道路边界添加过渡色带，让相邻材质衔接更自然。</p><TerrainTransitionPanel scene={scene} layerId={layerId} disabled={disabled} onPreview={onPreview}/></details>}
    <section className="workspace-control-section" aria-label="铺装设置" hidden={tab !== 'surface'}><MaterialControls floorId={floorId} key={surfaceRequest} scene={scene} appearance={appearance} selectedIds={selectedIds} onPreview={onPreview}/></section>
    {tab === 'environment' && <>
      <label>平行光<select aria-label="平行光" value={env.directionalLight?.kind ?? ''} onChange={event => {
        const kind = event.target.value
        const { directionalLight: _previous, ...base } = env
        setEnv(kind === 'sun' || kind === 'moon' ? { ...base, directionalLight: { ...DIRECTIONAL_LIGHT_PRESETS[kind] } } : base)
      }}><option value="">关闭</option><option value="sun">日光</option><option value="moon">月光</option></select></label>
      {directional && <>
        <div className="visual-pair">{number('光源高度 °', directional.elevationDeg, elevationDeg => setEnv({ ...env, directionalLight: { ...directional, elevationDeg } }), 10, 90)}
          {number('平行光强度', directional.intensity, intensity => setEnv({ ...env, directionalLight: { ...directional, intensity } }), 0, 2, .05)}</div>
        <div className="visual-pair">{color('平行光颜色', directional.color, color => setEnv({ ...env, directionalLight: { ...directional, color } }))}
          {number('阴影柔度', directional.softness, softness => setEnv({ ...env, directionalLight: { ...directional, softness } }), 0, 1, .05)}</div>
      </>}
      {number('光照方向 °', env.lightDirectionDeg, v => setEnv({ ...env, lightDirectionDeg: v }), 0, 359)}
      {env.directionalLight && <p className="asset-muted">方向按影子延伸的朝向设置。光源越低，影子越长。</p>}
      <div className="visual-pair">{color('环境色', env.ambientColor, v => setEnv({ ...env, ambientColor: v }))}{number('环境强度', env.ambientOpacity, v => setEnv({ ...env, ambientOpacity: v }), 0, .85, .05)}</div>
      {number('环境曝光', env.exposure, v => setEnv({ ...env, exposure: v }), .25, 2, .05)}
      <details className="workspace-advanced"><summary>接触阴影</summary>{number('接触阴影 mm', env.contactShadowMm, v => setEnv({ ...env, contactShadowMm: v }), 0, 1000)}{number('接触阴影强度', env.contactShadowOpacity, v => setEnv({ ...env, contactShadowOpacity: v }), 0, .7, .05)}</details>
      <button type="button" className="primary asset-wide" onClick={() => submit([Object.keys(scene.floors).length > 1 || scene.floors[floorId]?.environment
        ? { type: 'setFloorEnvironment', id: floorId, environment: env }
        : { type: 'setVisualEnvironment', environment: env }], '调整环境与阴影')}>应用环境设置</button>
    </>}
    <section aria-label="局部灯光" hidden={tab !== 'light'} inert={tab !== 'light'}>
      <LightingPanel key={layerId} active={tab === 'light'} scene={scene} floorId={floorId} layerId={layerId} selectedIds={selectedIds} disabled={disabled}
        onPreview={submit} onDraftChange={onDraftChange} onCanvasTool={onLightCanvasTool} onCanvasStart={onCanvasStart} onCanvasEnd={onInspect}/>
    </section>
    {tab === 'fog' && <><label>区域雾<select value={visual.fogs[fog.id] ? fog.id : ''} onChange={e => setFog(visual.fogs[e.target.value] ? structuredClone(visual.fogs[e.target.value]) : { ...fog, ...entity() })}><option value="">新区域雾</option>{Object.keys(visual.fogs).filter(id => visual.fogs[id].floorId === floorId).map(id => <option key={id}>{id}</option>)}</select></label><label>使用区域<select value="" onChange={e => { const a = scene.terrainAreas[e.target.value], r = scene.rooms[e.target.value]; if (a) setFog({ ...fog, boundaryMm: a.boundaryMm.map(v => v.positionMm) }); else if (r) setFog({ ...fog, boundaryMm: r.boundaryVertexIds.map(id => ({ x: scene.vertices[id].xMm, y: scene.vertices[id].yMm })) }) }}><option value="">选择地形或房间</option>{[...Object.values(scene.terrainAreas), ...Object.values(scene.rooms)].filter(row => row.floorId === floorId).map(row => row.id).map(id => <option key={id}>{id}</option>)}</select></label><details className="workspace-advanced"><summary>雾区轮廓坐标</summary>{fog.boundaryMm.map((p, i) => <div className="visual-pair" key={i}>{(['x', 'y'] as const).map(axis => number(`雾点${i + 1}${axis}`, p[axis], v => setFog({ ...fog, boundaryMm: fog.boundaryMm.map((p, j) => j === i ? { ...p, [axis]: v } : p) })))}</div>)}</details>{color('雾颜色', fog.color, v => setFog({ ...fog, color: v }))}{number('雾透明度', fog.opacity, v => setFog({ ...fog, opacity: v }), 0, 1, .025)}<details className="workspace-advanced"><summary>雾纹精细设置</summary>{number('雾纹尺度 mm', fog.scaleMm, v => setFog({ ...fog, scaleMm: v }), 50, 20000)}{number('雾方向 °', fog.directionDeg, v => setFog({ ...fog, directionDeg: v }), 0, 359)}</details>{check('启用雾', fog.enabled, v => setFog({ ...fog, enabled: v }))}<button className="primary asset-wide" type="button" onClick={() => submit([{ type: 'upsertVisualFog', fog }], visual.fogs[fog.id] ? '更新雾区' : '添加雾区')}>{visual.fogs[fog.id] ? '更新雾区' : '添加雾区'}</button>{visual.fogs[fog.id] && <button className="secondary asset-wide" onClick={() => submit([{ type: 'removeVisualEffect', kind: 'fog', id: fog.id }], '移除雾')}>移除区域雾</button>}</>}
    {tab === 'filter' && <><label>滤镜<select value={visual.filters[filter.id] ? filter.id : ''} onChange={e => { const next = visual.filters[e.target.value] ? structuredClone(visual.filters[e.target.value]) : newFilter(); setFilter(next); setFilterRegion(next.target.kind === 'region' ? structuredClone(next.target.boundaryMm) : []) }}><option value="">新滤镜</option>{Object.keys(visual.filters).filter(id => visual.filters[id].floorId === floorId).map(id => <option key={id}>{id}</option>)}</select></label><label>作用范围<select aria-label="视觉滤镜范围" value={filter.target.kind} onChange={e => { const kind = e.target.value; setFilter({ ...filter, target: kind === 'entities' ? { kind, ids: [...selectedIds] } : kind === 'layer' ? { kind, layerId } : kind === 'region' ? { kind, boundaryMm: structuredClone(filterRegion) } : { kind: 'scene' } }) }}><option value="scene">当前楼层全图</option><option value="entities">当前选中对象</option><option value="layer">当前图层</option><option value="region">明确区域</option></select></label>
    {filter.target.kind === 'entities' && filter.target.ids.length > 0 && <p className="asset-muted" role="status">已将 {filter.target.ids.length} 个对象设为范围。</p>}
    {filter.target.kind === 'entities' && <><button type="button" className="secondary asset-wide" disabled={!selectedIds.length} onClick={() => setFilter({ ...filter, target: { kind: 'entities', ids: [...selectedIds] } })}>将当前 {selectedIds.length} 个选中对象设为范围</button>{!filter.target.ids.length && <p className="asset-muted">请先选择对象，再明确设置范围。</p>}</>}
    {filter.target.kind === 'layer' && filter.target.layerId !== layerId && <button type="button" className="secondary asset-wide" onClick={() => setFilter({ ...filter, target: { kind: 'layer', layerId } })}>改为当前绘制图层 · {scene.userLayers[layerId]?.name ?? layerId}</button>}
    {filter.target.kind === 'region' && <><label>滤镜区域来源<select aria-label="视觉滤镜区域来源" value="" onChange={event => {
      const id = event.target.value, area = scene.terrainAreas[id], room = scene.rooms[id]
      const points = id === '$export' ? [{ x: b.x, y: b.y }, { x: b.x + b.width, y: b.y }, { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height }] : area ? area.boundaryMm.map(point => ({ ...point.positionMm })) : room ? room.boundaryVertexIds.map(vertexId => ({ x: scene.vertices[vertexId].xMm, y: scene.vertices[vertexId].yMm })) : []
      if (points.length) { setFilterRegion(points); setFilter({ ...filter, target: { kind: 'region', boundaryMm: points } }) }
    }}><option value="">选择明确边界</option><option value="$export">使用当前出图范围</option>{Object.values(scene.terrainAreas).filter(area => area.floorId === floorId).map(area => <option key={area.id} value={area.id}>地形 · {area.id}</option>)}{Object.values(scene.rooms).filter(room => room.floorId === floorId).map(room => <option key={room.id} value={room.id}>房间 · {room.id}</option>)}</select></label>{!filter.target.boundaryMm.length && <p role="status">尚未设置滤镜区域。</p>}<details className="workspace-advanced"><summary>滤镜区域轮廓坐标</summary>{filter.target.boundaryMm.map((point, index) => <div key={index} className="visual-pair">{(['x', 'y'] as const).map(axis => number(`滤镜点${index + 1}${axis}`, point[axis], value => { if (filter.target.kind !== 'region') return; const points = filter.target.boundaryMm.map((current, row) => row === index ? { ...current, [axis]: value } : current); setFilterRegion(points); setFilter({ ...filter, target: { kind: 'region', boundaryMm: points } }) }))}</div>)}</details></>}
    <label>预设<select aria-label="视觉滤镜预设" value={filter.preset} onChange={event => {
      const preset = event.currentTarget.value as VisualFilter['preset']
      const next = { ...filter, preset }
      if (filter.colorFilter) {
        const { exposure, saturation, contrast, strength, enabled } = filter.colorFilter
        const curves = visualFilterColor({ preset, exposure: 1, saturation: 1, contrast: 1 }).curves
        next.colorFilter = { ...neutralColorFilter(), exposure, saturation, contrast, strength, enabled, curves }
      }
      setFilter(next)
    }}>{Object.entries({ neutral: '中性', warm: '暖色', cool: '冷色', aged: '旧纸', moonlight: '月色' }).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
    {filter.colorFilter ? <ColorFilterControls key={filter.id} value={filter.colorFilter} onChange={colorFilter => setFilter({ ...filter, colorFilter })}/> : <>
      {number('滤镜曝光', filter.exposure, v => setFilter({ ...filter, exposure: v }), .25, 2, .05)}
      {number('饱和度', filter.saturation, v => setFilter({ ...filter, saturation: v }), 0, 2, .05)}
      {number('对比度', filter.contrast, v => setFilter({ ...filter, contrast: v }), .25, 2, .05)}
      <button type="button" className="secondary" onClick={() => setFilter({ ...filter, colorFilter: visualFilterColor(filter) })}>切换到新版调色曲线</button>
    </>}
    <details className="workspace-advanced"><summary>颗粒与晕影</summary>
      {number('晕影', filter.vignette, v => setFilter({ ...filter, vignette: v }), 0, 1, .05)}
      {number('颗粒', filter.grain, v => setFilter({ ...filter, grain: v }), 0, .2, .01)}
    </details>
    {check('启用滤镜', filter.enabled, v => setFilter({ ...filter, enabled: v }))}
    <button type="button" className="primary asset-wide" disabled={filter.target.kind === 'entities' && !filter.target.ids.length || filter.target.kind === 'region' && filter.target.boundaryMm.length < 3}
      onClick={() => submit([{ type: 'upsertVisualFilter', filter }], '应用滤镜')}>应用滤镜</button>
    {visual.filters[filter.id] && <button className="secondary asset-wide" onClick={() => submit([{ type: 'removeVisualEffect', kind: 'filter', id: filter.id }], '移除滤镜')}>移除滤镜</button>}</>}
    </fieldset>{error && <p role="alert" className="asset-form-error">{error}</p>}
    </>}
  </section>
  return <section className="visual-panel" aria-label="视觉场景创作">
    {!split && <header className="workspace-panel-heading"><h2><Palette size={16}/>外观与氛围</h2></header>}
    <nav className="visual-tabs" aria-label="视觉工具">
      {(Object.keys(tabs) as VisualTab[]).filter(key => key !== 'artStyle' || artStyleControls).map(key =>
        <button key={key} type="button" aria-pressed={tab === key && (!split || detailsActive)} onClick={() => { setTab(key); onTabChange?.(key); onInspect?.() }}>{tabs[key].label}</button>)}
    </nav>
    {split ? detailsTarget && createPortal(parameters, detailsTarget) : parameters}
  </section>
}
