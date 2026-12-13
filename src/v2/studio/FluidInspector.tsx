import { ArrowLeftRight, ChevronDown } from 'lucide-react'
import polygonClipping, { type Polygon } from 'polygon-clipping'
import { useMemo, useRef, useState } from 'react'
import {
  resolveFluidSettings, type FluidBankPatchV2, type FluidContactBankV2, type FluidSettingsV2, type MaterialCategory, type TerrainAreaV2, type WorldViewV2,
} from '@sceneweave/core'
import { createFluidProfile, getFluidSurfaceElevationMm, type FluidProfile } from '@sceneweave/terrain'
import type { FluidDiagnostic2D, FluidEditMode2D } from '@sceneweave/render-canvas2d'

export const fluidLiquids: Record<FluidSettingsV2['liquid'], string> = { water: '清水', coolant: '冷却液', lava: '熔岩' }
export const fluidModes: Record<FluidSettingsV2['mode'], string> = { still: '静水', river: '河流', canal: '人工槽' }
const contactMaterials: Record<FluidContactBankV2, string> = {
  soil: '草土', sand: '湿沙', rock: '岩面', wood: '木料', masonry: '砌石', metal: '金属',
}
const bankStyles: Record<FluidSettingsV2['bank'], string> = {
  auto: '自动', soil: '草土缓岸', sand: '湿沙浅滩', rock: '岩壁', wood: '木桩岸', masonry: '石砌护岸', metal: '金属槽壁', open: '开放口',
}
const bedMaterials: Record<MaterialCategory, string> = {
  'ground-gravel': '砂砾', 'ground-rock': '岩层', 'ground-loam': '腐土', 'ground-grass': '草地', 'ground-moss': '苔土',
  'wood-floor': '木地板', 'stone-floor': '石地板', 'basalt-floor': '玄武岩', 'dirt-floor': '夯土',
  'path-gravel': '碎石', 'path-cobble': '石板', 'bridge-timber': '木板', 'water-stream': '水域材质',
}

type BankAction = 'style' | 'straight' | 'clear' | 'restore'
const bankActions: Record<BankAction, string> = { style: '改岸型', straight: '固定直岸', clear: '清除装饰', restore: '恢复自动' }

export interface FluidPreviewState {
  paused: boolean
  channel: FluidDiagnostic2D | 'normal'
  hideDecorations: boolean
}

export const DEFAULT_FLUID_PREVIEW: FluidPreviewState = { paused: false, channel: 'surface', hideDecorations: false }

const diagnostics: Record<FluidPreviewState['channel'], string> = {
  surface: '常规水面', depth: '水深', flow: '流向', speed: '流速', obstacles: '障碍影响', normal: '表面法线（3D）',
}

function options<T extends string>(choices: Record<T, string>) {
  return (Object.entries(choices) as [T, string][]).map(([key, label]) => <option key={key} value={key}>{label}</option>)
}

function FluidChoice<T extends string>({ label, value, choices, onChange }: {
  label: string; value: T; choices: Record<T, string>; onChange: (value: T) => void
}) {
  return <label className="sw-field"><span>{label}</span>
    <select value={value} onChange={event => onChange(event.currentTarget.value as T)}>{options(choices)}</select>
  </label>
}

export function FluidContactField({ value, onChange }: { value?: FluidContactBankV2; onChange: (value?: FluidContactBankV2) => void }) {
  return <label className="sw-field"><span>液体接触材质</span>
    <select value={value ?? ''} onChange={event => onChange(event.currentTarget.value as FluidContactBankV2 || undefined)}>
      <option value="">自动识别</option>{options(contactMaterials)}
    </select>
  </label>
}

export function FluidCreationControls({ liquid, mode, onLiquid, onMode, compact = false }: {
  liquid: FluidSettingsV2['liquid']; mode: FluidSettingsV2['mode']; onLiquid: (liquid: FluidSettingsV2['liquid']) => void;
  onMode: (mode: FluidSettingsV2['mode']) => void; compact?: boolean
}) {
  if (compact) return <>
    <select aria-label="新建液体" title="新建液体" value={liquid} onChange={event => onLiquid(event.currentTarget.value as typeof liquid)}>
      {options(fluidLiquids)}
    </select>
    <select aria-label="水域形态" title="水域形态" value={mode} onChange={event => onMode(event.currentTarget.value as typeof mode)}>
      {options(fluidModes)}
    </select>
  </>
  return <div className="sw-fluid-fields">
    <FluidChoice label="新建液体" choices={fluidLiquids} value={liquid} onChange={onLiquid} />
    <FluidChoice label="水域形态" choices={fluidModes} value={mode} onChange={onMode} />
  </div>
}

export function makeFluidBankPatch(action: BankAction, bank: FluidSettingsV2['bank']): FluidBankPatchV2 {
  switch (action) {
    case 'style': return { bank }
    case 'straight': return { hard: true }
    case 'clear': return { decorative: false }
    case 'restore': return {}
  }
}

function FluidNumber({ label, value, minMm, maxMm, onCommit }: {
  label: string; value: number | undefined; minMm: number; maxMm: number; onCommit: (value: number) => void
}) {
  const displayed = value === undefined ? '' : String(value / 1000)
  return <label className="sw-field"><span>{label}</span>
    <input key={value} type="number" min={minMm / 1000} max={maxMm / 1000} step="0.001" defaultValue={displayed} placeholder={displayed ? undefined : '自动'}
      onKeyDown={event => {
        if (event.key === 'Escape') event.currentTarget.value = displayed
        if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
      }} onBlur={event => {
        const input = event.currentTarget
        const next = Math.round(input.valueAsNumber * 1000)
        input.value = displayed
        if (Number.isSafeInteger(next) && next >= minMm && next <= maxMm && next !== value) onCommit(next)
      }} />
  </label>
}

const sliderKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])

function FluidSlider({ label, value, max = 100, format = value => `${value}%`, onPreview, onCommit }: {
  label: string; value: number; max?: number; format?: (value: number) => string;
  onPreview: (value?: number) => void; onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState<number>()
  const gesture = useRef<{ kind: 'pointer' | 'key'; value?: number; cancelled?: boolean } | null>(null)
  const active = draft ?? value
  function finish(kind: 'pointer' | 'key', commit: boolean) {
    const current = gesture.current
    if (current?.kind !== kind) return
    gesture.current = null
    setDraft(undefined)
    onPreview()
    if (commit && !current.cancelled && current.value !== undefined && current.value !== value) onCommit(current.value)
  }
  return <label className="sw-field sw-fluid-slider"><span>{label} <output>{format(active)}</output></span>
    <input aria-label={label} aria-valuetext={format(active)} type="range" min={0} max={max} step={1} value={active}
      onPointerDown={event => {
        if (event.button !== 0 || gesture.current) return
        gesture.current = { kind: 'pointer' }
        event.currentTarget.setPointerCapture(event.pointerId)
      }} onPointerUp={() => finish('pointer', true)} onPointerCancel={() => finish('pointer', false)}
      onLostPointerCapture={() => finish('pointer', false)}
      onKeyDown={event => {
        if (event.key === 'Escape' && gesture.current) {
          gesture.current.cancelled = true
          if (gesture.current.kind === 'key') gesture.current = null
          setDraft(undefined)
          onPreview()
          event.preventDefault()
          event.stopPropagation()
        } else if (sliderKeys.has(event.key) && !gesture.current) gesture.current = { kind: 'key' }
      }} onKeyUp={event => { if (sliderKeys.has(event.key)) finish('key', true) }}
      onBlur={() => { finish('key', true); finish('pointer', false) }}
      onChange={event => {
        const next = event.currentTarget.valueAsNumber
        if (!gesture.current) {
          if (next !== value) onCommit(next)
        } else if (!gesture.current.cancelled) {
          gesture.current.value = next
          setDraft(next)
          onPreview(next)
        }
      }} />
  </label>
}

export interface FluidBankBrushState {
  action: BankAction
  bank: FluidSettingsV2['bank']
  radiusMm: number
}

export const DEFAULT_FLUID_BANK_BRUSH: FluidBankBrushState = { action: 'style', bank: 'masonry', radiusMm: 300 }

export const fluidToolHints: Record<FluidEditMode2D, string> = {
  'draw-guide': '在水域内从上游拖到下游',
  'edit-guide': '拖动圆点调整引导线，点按小圆点插入节点',
  width: '点按中线增加控制点，向两侧拖动菱形调宽',
  bank: '贴近岸线点按或拖动，沿起笔一侧绘制',
}

type PercentKey = 'opacity' | 'erosion' | 'wetness' | 'ripple' | 'glint' | 'foam' | 'decorationDensity'
const percentageControls: ReadonlyArray<[PercentKey, string]> = [
  ['opacity', '不透明度'], ['erosion', '侵蚀'], ['wetness', '湿痕'], ['ripple', '波纹'], ['glint', '波光'],
  ['foam', '泡沫'], ['decorationDensity', '装饰密度'],
]

function polygonOf(area: TerrainAreaV2): Polygon {
  return [area.polygonMm.map(({ x, y }) => [x, y])]
}

function hasFluidConflict(view: WorldViewV2, profile: FluidProfile): boolean {
  if (profile.boundaries.some(({ kind }) => kind === 'interface')) return true
  const { area, settings, surfaceElevationMm } = profile
  const outline = polygonOf(area)
  // A different liquid wholly inside this outline may have no contact along its perimeter.
  return view.terrainAreas.some(other => other.kind === 'water' && other.id !== area.id
    && ((other.fluid?.liquid ?? 'water') !== settings.liquid || getFluidSurfaceElevationMm(view, other) !== surfaceElevationMm)
    && polygonClipping.intersection(outline, polygonOf(other)).length > 0)
}

export function FluidInspector({ area, view, editMode, brush, onBrush, onMode, onPatch, onDraft }: {
  area: TerrainAreaV2; view: WorldViewV2; editMode?: FluidEditMode2D; brush: FluidBankBrushState; onBrush: (brush: FluidBankBrushState) => void;
  onMode: (mode?: FluidEditMode2D) => void; onPatch: (patch: Partial<FluidSettingsV2>) => void;
  onDraft: (patch?: Partial<FluidSettingsV2>) => void
}) {
  const fluid = resolveFluidSettings(area)
  const hasGuide = (fluid.centerlineMm?.length ?? 0) >= 2
  const relativeAreaHeight = area.elevationMm - view.floor.elevationMm
  const overrides = fluid.bankOverrides
  const { unplaced, conflict } = useMemo(() => {
    const profile = overrides?.length || view.terrainAreas.some(other => other.kind === 'water' && other !== area)
      ? createFluidProfile(view, area) : undefined
    return { unplaced: profile?.unmatchedBankOverrides ?? [], conflict: !!profile && hasFluidConflict(view, profile) }
  }, [overrides, view, area])
  const toggle = (mode: FluidEditMode2D) => onMode(editMode === mode ? undefined : mode)
  return <>
    <div className="sw-fluid-fields">
      <FluidChoice label="液体" value={fluid.liquid} choices={fluidLiquids} onChange={liquid => onPatch({ liquid })} />
      <FluidChoice label="流动方式" value={fluid.mode} choices={fluidModes} onChange={mode => onPatch({ mode })} />
      <FluidNumber label="视觉深度（米）" value={fluid.depthMm} minMm={1} maxMm={100000} onCommit={depthMm => onPatch({ depthMm })} />
      <FluidNumber label="最大流速（米/秒）" value={fluid.speedMmPerSec} minMm={0} maxMm={10000}
        onCommit={speedMmPerSec => onPatch({ speedMmPerSec })} />
      <FluidChoice label="默认岸型" value={fluid.bank} choices={bankStyles} onChange={bank => onPatch({ bank })} />
      {fluid.footprint === 'stroke' && <FluidNumber label="默认河宽（米）" value={fluid.widthMm} minMm={250} maxMm={6000}
        onCommit={widthMm => onPatch({ widthMm })} />}
    </div>
    {fluid.mode !== 'still' && !hasGuide && <p className="sw-fluid-hint">当前水面无定向流动。补画引导线可指定下游。</p>}
    {conflict && <div className="sw-fluid-warning"><p>不同液体或水位相接时按优先级分区。混合与瀑布效果需手工制作。</p></div>}
    <div className="sw-actions sw-fluid-actions" role="group" aria-label="编辑流向与宽度">
      <button type="button" className="sw-button" aria-pressed={editMode === 'draw-guide'} onClick={() => toggle('draw-guide')}>
        {hasGuide ? '重画引导线' : '画引导线'}</button>
      {hasGuide && <>
        <button type="button" className="sw-button" aria-pressed={editMode === 'edit-guide'} onClick={() => toggle('edit-guide')}>调整引导点</button>
        <button type="button" className="sw-button" onClick={() => onPatch({ reversed: !fluid.reversed })}>
          <ArrowLeftRight size={13} aria-hidden="true" />反向</button>
        {fluid.footprint !== 'stroke' && <button type="button" className="sw-button" onClick={() => {
          onMode()
          onPatch({ centerlineMm: undefined, reversed: undefined, mode: fluid.mode === 'canal' ? 'canal' : 'still' })
        }}>清除引导线</button>}
      </>}
      {fluid.footprint === 'stroke' && hasGuide && <button type="button" className="sw-button" aria-pressed={editMode === 'width'}
        onClick={() => toggle('width')}>宽度控制点</button>}
    </div>
    {editMode === 'width' && !!fluid.widthPoints?.length && <ul className="sw-fluid-stations" aria-label="宽度控制点">
      {fluid.widthPoints.map(({ distanceMm, widthMm }, index) => <li key={distanceMm}>
        <FluidNumber label={`距起笔 ${(distanceMm / 1000).toFixed(2)} 米处河宽（米）`} value={widthMm} minMm={250} maxMm={6000}
          onCommit={next => onPatch({ widthPoints: fluid.widthPoints!.with(index, { distanceMm, widthMm: next }) })} />
        <button type="button" className="sw-button" aria-label={`移除距起笔 ${(distanceMm / 1000).toFixed(2)} 米处控制点`}
          onClick={() => onPatch({ widthPoints: fluid.widthPoints!.toSpliced(index, 1) })}>移除</button>
      </li>)}
    </ul>}
    <div className="sw-fluid-bank">
      <button type="button" className="sw-button" aria-pressed={editMode === 'bank'} onClick={() => toggle('bank')}>局部岸线</button>
      {!!overrides?.length && <button type="button" className="sw-button" onClick={() => onPatch({ bankOverrides: undefined })}>恢复全部岸线</button>}
      {editMode === 'bank' && <div className="sw-fluid-fields">
        <FluidChoice label="岸线笔刷" choices={bankActions} value={brush.action} onChange={action => onBrush({ ...brush, action })} />
        {brush.action === 'style' && <FluidChoice label="局部岸型" choices={bankStyles} value={brush.bank} onChange={bank => onBrush({ ...brush, bank })} />}
        <FluidNumber label="岸线笔刷半径（米）" value={brush.radiusMm} minMm={150} maxMm={600} onCommit={radiusMm => onBrush({ ...brush, radiusMm })} />
      </div>}
    </div>
    {!!unplaced.length && <div className="sw-fluid-warning">
      <p>{unplaced.length} 段局部覆盖待重新定位。可沿当前岸线重新绘制。</p>
      <button type="button" className="sw-button" onClick={() => onPatch({ bankOverrides: overrides?.filter((_, index) => !unplaced.includes(index)) })}>
        移除未定位的覆盖</button>
    </div>}
    {editMode && <div className="sw-fluid-edit-hint">
      <p>{fluidToolHints[editMode]}。</p>
      <button type="button" className="sw-button" onClick={() => onMode()}>结束绘制</button>
    </div>}
    <details className="sw-fluid-details">
      <summary>高级参数 <ChevronDown size={14} aria-hidden="true" /></summary>
      <div className="sw-fluid-details-body">
        <p className="sw-fluid-hint">视觉深度与水位用于绘制河床，通行由地形标高决定。</p>
        <label className="sw-field"><span>河床材质</span>
          <select value={area.fluid?.bedMaterial ?? ''} onChange={event => onPatch({ bedMaterial: event.currentTarget.value as MaterialCategory || undefined })}>
            <option value="">自动 · {bedMaterials[fluid.bedMaterial]}</option>{options(bedMaterials)}
          </select>
        </label>
        <div className="sw-fluid-fields">
          <FluidNumber label="视觉水位（米）" value={getFluidSurfaceElevationMm(view, area) - view.floor.elevationMm}
            minMm={relativeAreaHeight - 100000} maxMm={relativeAreaHeight + 100000} onCommit={value => onPatch({ surfaceElevationMm: value + view.floor.elevationMm })} />
          <FluidNumber label="岸坡宽度（米）" value={fluid.bankWidthMm} minMm={0} maxMm={6000} onCommit={bankWidthMm => onPatch({ bankWidthMm })} />
        </div>
        {area.fluid?.surfaceElevationMm !== undefined && <button type="button" className="sw-button"
          onClick={() => onPatch({ surfaceElevationMm: undefined })}>恢复自动水位</button>}
        {fluid.bankWidthMm !== undefined && <button type="button" className="sw-button"
          onClick={() => onPatch({ bankWidthMm: undefined })}>恢复自动岸坡</button>}
        {percentageControls.map(([key, label]) => <FluidSlider key={`${key}:${Math.round(fluid[key] * 100)}`} label={label} value={Math.round(fluid[key] * 100)}
          onPreview={next => onDraft(next === undefined ? undefined : { [key]: next / 100 })} onCommit={value => onPatch({ [key]: value / 100 })} />)}
        <button type="button" className="sw-button" disabled={fluid.decorationDensity === 0} onClick={() => onPatch({ decorationDensity: 0 })}>
          清除全部装饰</button>
        {area.fluid?.decorationDensity !== undefined && <button type="button" className="sw-button"
          onClick={() => onPatch({ decorationDensity: undefined })}>恢复装饰密度</button>}
      </div>
    </details>
  </>
}

export function FluidPreviewControls({ preview, onChange, show3D, onShow3D }: {
  preview: FluidPreviewState; onChange: (preview: FluidPreviewState) => void; show3D: boolean; onShow3D: () => void
}) {
  return <details className="sw-fluid-details">
    <summary>预览与诊断 <ChevronDown size={14} aria-hidden="true" /></summary>
    <div className="sw-fluid-details-body">
      <div className="sw-fluid-preview-checks">
        <label className="sw-check"><input type="checkbox" checked={preview.paused} onChange={event => onChange({ ...preview, paused: event.currentTarget.checked })} />暂停 3D 水面</label>
        <label className="sw-check"><input type="checkbox" checked={preview.hideDecorations} onChange={event => onChange({ ...preview, hideDecorations: event.currentTarget.checked })} />隐藏附着物</label>
      </div>
      <FluidChoice label="诊断图层" value={preview.channel} choices={diagnostics} onChange={channel => onChange({ ...preview, channel })} />
      {preview.channel === 'normal' && !show3D && <button type="button" className="sw-button" onClick={onShow3D}>打开联动分屏</button>}
      {preview.channel === 'depth' && <p className="sw-fluid-hint">浅青色为浅水，深蓝色为深水。</p>}
      {preview.channel === 'flow' && <p className="sw-fluid-hint">箭头沿各处水流的方向。</p>}
      {preview.channel === 'speed' && <p className="sw-fluid-hint">蓝色为缓流，暖色为快流。</p>}
      {preview.channel === 'obstacles' && <p className="sw-fluid-hint">暖色越深，局部阻挡或尾流越强。</p>}
    </div>
  </details>
}
