import { useMemo, useState, type ReactNode, type RefObject } from 'react'
import { LandPlot, Mountain, Waves } from 'lucide-react'
import { createUnmaskedAreaTest, isLayerLocked, matchesConstructionSite, polygonAreaMm2, polylineLengthMm, type FloorV2, type WorldViewV2 } from '@sceneweave/core'
import { isLandform, slopeBreaks, terrainPalettes, terrainRange,
  type GradeSettings, type TerrainAnalysis, type TerrainSculptConfig } from '@sceneweave/terrain'
import './terrain-tools.css'

type Mode = TerrainSculptConfig['mode']
type TerrainTool = 'terrain' | 'terrain-sculpt' | 'water'
export type TerrainOperation = GradeSettings | { kind: 'sea'; levelMm: number; depthMm: number; bankWidthMm: number }
export const defaultSculpt: TerrainSculptConfig = { mode: 'raise', radiusMm: 2500, strengthMm: 400, hardness: 0, shape: 'circle', falloff: 'smooth' }

export function TerrainTabs({ active, choose }: { active: TerrainTool; choose: (tool: TerrainTool) => void }) {
  return <div className="sw-terrain-tabs" role="group" aria-label="地形工具箱">
    {([['terrain-sculpt', '塑造地形', Mountain], ['terrain', '地表材质', LandPlot], ['water', '水域河流', Waves]] as const)
      .map(([key, label, Icon]) => <button key={key} type="button" aria-pressed={key === active}
        onClick={() => choose(key)}><Icon size={15} aria-hidden="true" />{label}</button>)}
  </div>
}

const modes: Record<Mode, [string, string, string]> = {
  raise: ['抬升', 'M1 18 Q9 18 15 9 T31 5', '沿笔迹堆高地面。重复涂刷会继续抬高。'],
  lower: ['凹陷', 'M1 4 Q9 4 15 13 T31 17', '沿笔迹向下挖，重复涂刷会继续加深。'],
  smooth: ['平滑', 'M1 16 Q8 3 15 11 T31 7', '柔化棱角，减小相邻采样点之间的高差。'],
  flatten: ['整平', 'M1 18 L8 8 H25 L31 15', '默认向起笔高度靠拢。指定标高后，笔心直接整平。'],
  slope: ['斜坡', 'M1 19 H6 L26 4 H31', '从坡脚拖到坡顶。两端等高时，可指定终点标高。'],
  erode: ['侵蚀', 'M1 4 L9 6 14 12 20 13 24 17 H31', '将陡坡上的土往低处移动，缓坡保留原状。'],
  ridge: ['山脊', 'M1 19 L10 9 13 11 18 2 23 11 31 19', '沿线隆起尖脊，一次拖动不会反复堆高。'],
  canyon: ['峡谷', 'M1 4 L9 5 13 19 H19 L24 4 H31', '切出陡岸和狭长谷底。半径控制谷宽。'],
  cliff: ['悬崖', 'M1 4 H14 L16 18 H31', '沿拖动方向抬高左侧。反向拖动可换边。'],
  plateau: ['台地', 'M1 19 L7 5 H25 L31 19', '以起笔高度加上抬升量形成平台，可指定台面标高。'],
  basin: ['盆地', 'M1 4 Q5 17 11 17 H22 Q26 17 31 4', '围绕起笔处下挖，保留已有的更低地面。'],
  riverbed: ['河床', 'M1 6 H5 Q16 24 27 6 H31', '沿线挖出槽底。切到水域河流可按水位注水。'],
}

function Metres({ label, value, onChange, min = -50000, max = 50000, step = 0.1 }: {
  label: string; value: number; onChange: (value: number) => void; min?: number; max?: number; step?: number
}) {
  return <label className="sw-field sw-terrain-metres"><span>{label}（米）</span>
    <input key={value} type="number" min={min / 1000} max={max / 1000} step={step} defaultValue={value / 1000}
      onKeyDown={event => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') { event.currentTarget.value = String(value / 1000); event.currentTarget.blur() }
      }} onBlur={event => {
        const input = event.currentTarget
        const next = Math.round(input.valueAsNumber * 1000)
        if (!Number.isFinite(next) || next < min || next > max) input.value = String(value / 1000)
        else onChange(next)
      }} />
  </label>
}

interface Props {
  floor: FloorV2
  brush: TerrainSculptConfig
  change: (brush: TerrainSculptConfig) => void
  analysis: TerrainAnalysis
  onAnalysis: (mode: TerrainAnalysis) => void
  readout: RefObject<HTMLSpanElement | null>
  show3D: boolean
  drag: boolean
  onDrag: (enabled: boolean) => void
  children: ReactNode
}

function applySculptMode(brush: TerrainSculptConfig, key: Mode, change: (next: TerrainSculptConfig) => void) {
  if (key === brush.mode) return
  change({
    ...brush,
    mode: key,
    targetElevationMm: undefined,
    shape: 'circle',
    hardness: key === 'plateau' ? 0.66 : key === 'cliff' || key === 'slope' || key === 'basin' ? 0.5 : 0,
  })
}

export function SculptQuickBar({ brush, change }: { brush: TerrainSculptConfig; change: (next: TerrainSculptConfig) => void }) {
  return <div className="sw-tool-choices" role="group" aria-label="雕塑模式">
    {(Object.keys(modes) as Mode[]).map(key => {
      const [title, , hint] = modes[key]
      return <button key={key} type="button" className="sw-ws-button" title={hint} aria-pressed={brush.mode === key}
        onClick={() => applySculptMode(brush, key, change)}>{title}</button>
    })}
  </div>
}

export function SculptPanel({ floor, brush, change, analysis, onAnalysis, readout, show3D, drag, onDrag, children }: Props) {
  const { mode, radiusMm, strengthMm, targetElevationMm: target, hardness = 0 } = brush
  const line = isLandform(mode) || mode === 'slope'
  const customTarget = ['flatten', 'slope', 'basin', 'plateau', 'riverbed'].includes(mode)
  const label = mode === 'slope' ? '终点标高' : '目标标高'
  const { min, max } = useMemo(() => terrainRange(floor.heightfield), [floor.heightfield])
  const colorKey = analysis === 'elevation' || analysis === 'slope' ? analysis : undefined
  const update = (patch: Partial<TerrainSculptConfig>) => change({ ...brush, ...patch })
  const cellMm = floor.heightfield?.cellSizeMm ?? Math.max(1000, Math.ceil(Math.max(floor.boundsMm.width, floor.boundsMm.height) / 256))
  const presets = (Object.keys(modes) as Mode[]).map(key => {
    const [title, path, hint] = modes[key]
    return <button key={key} type="button" title={hint} aria-pressed={mode === key} onClick={() => applySculptMode(brush, key, change)}>
      <svg viewBox="0 0 32 22" width="28" height="20" aria-hidden="true">
        <path d={path + ' V22 H1 Z'} fill="currentColor" opacity=".15" />
        <path d={path} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      </svg>{title}
    </button>
  })
  return <section className="sw-panel-section sw-sculpt" aria-label="地形起伏雕塑">
    <div className="sw-terrain-heading"><h3>地形起伏雕塑</h3><small>采样 {cellMm / 1000} 米</small></div>
    <div className="sw-terrain-presets" role="group" aria-label="雕塑笔刷">{presets.slice(0, 6)}</div>
    <div className="sw-terrain-presets" role="group" aria-label="地貌绘制">{presets.slice(6)}</div>
    <p className="sw-muted">{modes[mode][2]}</p>
    {show3D && <label className="sw-check"><input type="checkbox" checked={drag} disabled={mode === 'slope' || mode === 'cliff'}
      onChange={event => onDrag(event.target.checked)} />3D 连续拖刷{!drag && <span className="sw-hint-keys"> · 或按住 Shift</span>}</label>}
    <div className="sw-terrain-brush">
      <label className="sw-field"><span>笔刷半径</span>
        <input type="range" aria-label="笔刷半径" aria-valuetext={radiusMm / 1000 + ' m'} min={0.5} max={100} step={0.25}
          value={radiusMm / 1000} onChange={event => update({ radiusMm: Math.round(event.target.valueAsNumber * 1000) })} /></label>
      <Metres label="半径" value={radiusMm} min={500} max={100000} step={0.25} onChange={radiusMm => update({ radiusMm })} />
      {mode !== 'slope' && target === undefined && <>
        <label className="sw-field"><span>{mode === 'raise' || mode === 'lower' || mode === 'flatten' || mode === 'erode' || mode === 'smooth' ? '雕塑强度' : '地貌高差'}</span>
          <input type="range" aria-label="雕塑强度" min={50} max={15000} step={50} value={strengthMm}
            aria-valuetext={strengthMm + ' mm'} onChange={event => update({ strengthMm: event.target.valueAsNumber })} /></label>
        <Metres label="高差" value={strengthMm} min={50} max={15000} step={0.05} onChange={strengthMm => update({ strengthMm })} />
      </>}
    </div>
    {radiusMm <= cellMm && <p className="sw-muted">细小笔迹会贴近采样点。扩大笔刷可让边缘更平滑。</p>}
    {customTarget && <div className="sw-path-fields">
      <label className="sw-check"><input type="checkbox" checked={target !== undefined} onChange={e =>
        update({ targetElevationMm: e.target.checked ? 0 : undefined })} />指定标高</label>
      {target !== undefined && <Metres label={label} value={target} onChange={targetElevationMm => update({ targetElevationMm })} />}
    </div>}
    <div className="sw-path-fields">
      {!line && <label className="sw-field"><span>笔刷形状</span><select value={brush.shape} onChange={e => update({ shape: e.target.value as TerrainSculptConfig['shape'] })}>
        <option value="circle">圆形</option><option value="square">方形</option><option value="diamond">菱形</option></select></label>}
      <label className="sw-field"><span>边缘衰减</span><select value={brush.falloff} onChange={e => update({ falloff: e.target.value as TerrainSculptConfig['falloff'] })}>
        <option value="smooth">柔和</option><option value="linear">线性</option><option value="sharp">急降</option></select></label>
      <label className={line ? 'sw-field' : 'sw-field sw-hardness'}><span>笔刷硬度 · {Math.round(hardness * 100)}%</span>
        <input type="range" aria-label="笔刷硬度" min={0} max={100} value={Math.round(hardness * 100)} onChange={e => update({ hardness: e.target.valueAsNumber / 100 })} /></label>
    </div>
    <div className="sw-terrain-analysis">
      <div className="sw-terrain-heading"><h3>地形分析</h3><span ref={readout} aria-label="地形读数">移入地面查看标高和坡度</span></div>
      <div className="sw-terrain-tabs" role="group" aria-label="地形分析">
        {([['contours', '等高线'], ['elevation', '高程'], ['slope', '坡度'], ['off', '关闭']] as const).map(([key, name]) =>
          <button type="button" key={key} aria-pressed={analysis === key} onClick={() => onAnalysis(key)}>{name}</button>)}
      </div>
      {colorKey && (colorKey === 'slope' || min !== max) && <div className="sw-terrain-scale">{terrainPalettes[colorKey].map((color, i) =>
        <span key={color} style={{ borderColor: color }}>{colorKey === 'slope' ? (slopeBreaks[i - 1] ?? 0) + (i === slopeBreaks.length ? '°+' : '°')
          : +((min + (max - min) * i / 4) / 1000).toFixed(2) + 'm'}</span>)}</div>}
      <small>本层地面为 0 米 · {+(min / 1000).toFixed(2)} 至 {+(max / 1000).toFixed(2)} 米</small>
    </div>
    {children}
  </section>
}

export function SeaLevel({ onApply }: { onApply: (operation: TerrainOperation) => void }) {
  const [levelMm, setLevel] = useState(0)
  const [depthMm, setDepth] = useState(1000)
  const [bankWidthMm, setBank] = useState(800)
  return <details className="sw-grading">
    <summary>海平面与低地注水</summary>
    <div className="sw-path-fields">
      <Metres label="海平面" value={levelMm} onChange={setLevel} />
      <Metres label="水深" value={depthMm} onChange={setDepth} min={1} max={100000} />
      <Metres label="岸坡宽" value={bankWidthMm} onChange={setBank} min={0} max={6000} />
    </div>
    <p className="sw-muted">低于水位的地面会生成公开静水，跳过已有河湖和完全遮住的水洼。改地形后岸线保留原样。</p>
    <button type="button" className="sw-button" onClick={() => onApply({ kind: 'sea', levelMm, depthMm, bankWidthMm })}>按海平面注水</button>
  </details>
}

export function RoadGrading({ enabled, onToggle, shoulder, onShoulder }: {
  enabled: boolean; onToggle: (enabled: boolean) => void; shoulder: number; onShoulder: (mm: number) => void
}) {
  return <section className="sw-panel-section" aria-label="道路整地">
    <label className="sw-check"><input type="checkbox" checked={enabled} onChange={e => onToggle(e.target.checked)} />新建道路时自动挖填</label>
    {enabled && <>
      <Metres label="路肩过渡" value={shoulder} min={0} max={100000} onChange={onShoulder} />
      <p className="sw-muted">沿线路连接两端地面。道路和地形可一起撤销。已有道路改线后，可在「工程整地」重新挖填。</p>
    </>}
  </section>
}

export function Grading({ view, selected, onApply }: {
  view: WorldViewV2; selected?: string; onApply: (operation: TerrainOperation) => void
}) {
  const targets = useMemo(() => {
    const exposed = view.privacyMasks.length ? createUnmaskedAreaTest(view.privacyMasks) : undefined
    return [
      ...view.paths.filter(p => p.kind === 'road').map((p, i) => ({ item: p, kind: 'road' as const,
        title: `道路 ${i + 1} · ${+(polylineLengthMm(p.centerlineMm) / 1000).toFixed(2)} 米` })),
      ...view.rooms.map(r => ({ item: r, kind: 'room' as const, title: '建筑 · ' + r.name })),
      ...view.terrainAreas.filter(a => !exposed || exposed(a.polygonMm)).map((a, i) => ({ item: a, kind: a.kind,
        title: `${a.kind === 'water' ? '水域' : '地块'} ${i + 1} · ${+(polygonAreaMm2(a.polygonMm) / 1e6).toFixed(2)} m²` })),
    ].filter(({ item }) => item.visibility === 'public' && !isLayerLocked(view, item.layerId)
      && matchesConstructionSite(item, null, view.excavations))
  }, [view])
  const [choice, setChoice] = useState(selected)
  const entry = targets.find(t => t.item.id === choice)
  const [shoulderMm, setShoulder] = useState(1500)
  const [custom, setCustom] = useState(false)
  const [start, setStart] = useState(0)
  const [end, setEnd] = useState(0)
  if (!targets.length) return <p className="sw-muted">{view.excavations?.length
    ? '请选择公开的地表对象。洞内地面请用「凿岩掏洞」调整洞底标高。' : '先绘制公开且未锁定的道路、房间、地块或水域。'}</p>
  const picker = <label className="sw-field"><span>整地对象</span><select value={entry?.item.id ?? ''} onChange={e => {
    setChoice(e.target.value)
    setCustom(false)
  }}>
    {!entry && <option value="" disabled>选择道路、房间、地块或水域</option>}
    {targets.map(t => <option key={t.item.id} value={t.item.id}>{t.title} · {t.item.id}</option>)}
  </select></label>
  if (!entry) return <div className="sw-terrain-grade-options">
    {picker}
    <p className="sw-muted">{choice ? '当前对象无法整地。请选择公开且未锁定的对象。' : '可先在地图上选中对象，再按 T 进入雕塑。'}</p>
  </div>
  const { kind, item } = entry
  const labels = { road: '道路挖填', room: '整平建筑地基', ground: '整平街区地块', water: '开挖所选河床' }
  return <div className="sw-terrain-grade-options">
    {picker}
    <Metres label="边坡过渡" min={0} max={100000} value={shoulderMm} onChange={setShoulder} />
    {(kind === 'road' || kind === 'ground' && item.elevationMm === view.floor.elevationMm) &&
      <label className="sw-check"><input type="checkbox" checked={custom} onChange={e => setCustom(e.target.checked)} />指定整地标高</label>}
    {custom && <div className="sw-path-fields">
      <Metres label={kind === 'road' ? '起点标高' : '地块标高'} value={start} onChange={setStart} />
      {kind === 'road' && <Metres label="终点标高" value={end} onChange={setEnd} />}
    </div>}
    <p className="sw-muted">{kind === 'road' ? '按道路宽度和沿线里程连接两端标高，沿途削高填低。' :
      kind === 'water' ? '按水位和水深下挖，同步河床通行标高。' : '按对象轮廓整平，外围平滑过渡。'}结果写入本层高度场，移动对象后可重新整地。</p>
    <button type="button" className="sw-button" onClick={() => onApply({ kind, id: item.id, shoulderMm,
      fromMm: custom ? start : undefined, toMm: custom && kind === 'road' ? end : undefined })}>{labels[kind]}</button>
  </div>
}
