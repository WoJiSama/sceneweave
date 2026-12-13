import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { createNaturalSurface, MAX_NATURAL_STROKES, setNaturalSurfacePreset, type FloorV2, type NaturalBiomeV2, type NaturalGrassV2,
  type NaturalSeasonV2, type NaturalSurfaceV2 } from '@sceneweave/core'
import type { NaturalBrushConfig2D } from '@sceneweave/render-canvas2d'
import { NaturalParameterField } from './NaturalParameterField.js'

const biomeLabels: Record<NaturalBiomeV2, string> = { meadow: '草甸', sand: '沙地', snow: '雪地', mud: '泥地', rock: '岩地' }
const SEASON_LABELS: Record<NaturalSeasonV2, string> = { spring: '春', summer: '夏', autumn: '秋', winter: '冬', blight: '枯萎' }
const brushLabels: Record<NaturalBrushConfig2D['kind'], string> = {
  biome: '地貌过渡与覆盖', wear: '磨损', wetness: '湿度', grass: '植被量', erase: '擦除局部覆盖', lock: '保护', unlock: '解除保护',
}

export const defaultNaturalBrush: NaturalBrushConfig2D = { kind: 'biome', biome: 'sand', radiusMm: 1800, strength: 1 }

interface NumberSettings {
  label: string
  min: number
  max: number
  step: number
}

const percent = { min: 0, max: 100, step: 1 }
const grassFields = [
  { key: 'density', label: '草密度', unit: '%', scale: 100, ...percent },
  { key: 'heightMm', label: '草高', unit: '米', scale: 0.001, min: 0.01, max: 2, step: 0.01 },
  { key: 'windAngleDeg', label: '风向', unit: '°', scale: 1, min: 0, max: 360, step: 1 },
  { key: 'windStrength', label: '风力', unit: '%', scale: 100, ...percent },
  { key: 'gust', label: '阵风', unit: '%', scale: 100, ...percent },
  { key: 'sheen', label: '草浪反光', unit: '%', scale: 100, ...percent },
  { key: 'clumping', label: '成团与高低', unit: '%', scale: 100, ...percent },
  { key: 'bend', label: '受压弯曲', unit: '%', scale: 100, ...percent },
  { key: 'radiusMm', label: '交互半径', unit: '米', scale: 0.001, min: 0.1, max: 5, step: 0.1 },
  { key: 'recoverySec', label: '回弹用时', unit: '秒', scale: 1, min: 0, max: 30, step: 0.1 },
] as const

function NumberField({ label, min, max, step, value, onCommit }: NumberSettings & { value: number; onCommit: (value: number) => void }) {
  const shown = Number(value.toFixed(3))
  return <label className="sw-field"><span>{label}</span>
    <input key={shown} type="number" defaultValue={shown} min={min} max={max} step={step}
      onBlur={event => {
        const input = event.currentTarget
        const next = input.valueAsNumber
        if (Number.isFinite(next) && next >= min && next <= max && next !== shown) onCommit(next)
        else input.value = String(shown)
      }}
      onKeyDown={event => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.currentTarget.blur()
        }
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.currentTarget.value = String(shown)
          event.currentTarget.blur()
        }
      }} />
  </label>
}

function Choice<T extends string>({ label, value, labels, onChange }: {
  label: string; value: T; labels: Readonly<Record<T, string>>; onChange: (value: T) => void
}) {
  return <label className="sw-field"><span>{label}</span>
    <select value={value} onChange={event => onChange(event.currentTarget.value as T)}>
      {(Object.keys(labels) as T[]).map(key => <option value={key} key={key}>{labels[key]}</option>)}
    </select>
  </label>
}

function ColorField({ label, value, onCommit }: { label: string; value: string; onCommit: (color: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const commit = useEffectEvent(onCommit)
  useEffect(() => {
    const element = input.current!
    // The native picker emits input while dragging and change when a color is accepted.
    const accept = () => commit(element.value)
    element.addEventListener('change', accept)
    return () => element.removeEventListener('change', accept)
  }, [value])
  return <label className="sw-field"><span>{label}</span>
    <input key={value} ref={input} type="color" defaultValue={value} />
  </label>
}

function brushKind(brush: NaturalBrushConfig2D, kind: NaturalBrushConfig2D['kind']): NaturalBrushConfig2D {
  const { radiusMm, strength } = brush
  switch (kind) {
    case 'biome': return { kind, radiusMm, strength, biome: 'sand' }
    case 'wear': case 'wetness': case 'grass': return { kind, radiusMm, strength, value: 1 }
    case 'erase': case 'lock': case 'unlock': return { kind, radiusMm, strength }
  }
}

interface Props {
  floor: FloorV2
  painting: boolean
  brush: NaturalBrushConfig2D
  onEnable: (enabled: boolean) => void
  onEdit: (update: (nature: NaturalSurfaceV2) => NaturalSurfaceV2) => void
  onBrush: (brush: NaturalBrushConfig2D) => void
  onToggleBrush: () => void
  onGenerateRelief: (amplitudeMm: number, scaleMm: number) => void
}

export function NaturalSurfacePanel({ floor, painting, brush, onEnable, onEdit, onBrush, onToggleBrush, onGenerateRelief }: Props) {
  const [amplitudeMm, setAmplitudeMm] = useState(750)
  const [scaleMm, setScaleMm] = useState(() => Math.max(1000, Math.min(12000, Math.round(Math.min(floor.boundsMm.width, floor.boundsMm.height) / 2))))
  const nature = floor.nature
  const enabled = !!nature && nature.enabled !== false
  const changeGrass = (patch: Partial<NaturalGrassV2>) => onEdit(current => ({ ...current, grass: { ...current.grass, ...patch } }))
  const changeSeason = (season: NaturalSeasonV2) => onEdit(current => setNaturalSurfacePreset(current, current.biome, season))
  const full = !!nature && nature.strokes.length >= MAX_NATURAL_STROKES

  return <section className="sw-panel-section sw-natural-surface" aria-label="自然地表">
    <h3>自然地表</h3>
    <label className="sw-check"><input type="checkbox" checked={enabled} onChange={event => onEnable(event.currentTarget.checked)} />启用本层自然地表</label>
    {enabled && <>
      <div className="sw-path-fields">
        <Choice label="地貌预设" value={nature.biome} labels={biomeLabels}
          onChange={biome => onEdit(current => setNaturalSurfacePreset(current, biome, current.season))} />
        <Choice label="地表季节" value={nature.season} labels={SEASON_LABELS} onChange={changeSeason} />
      </div>
      <div className="sw-actions">
        <button type="button" className="sw-button" aria-pressed={painting} disabled={full && !painting} onClick={onToggleBrush}>地表画笔</button>
      </div>
      {painting && <>
        <Choice label="画笔用途" value={brush.kind} labels={brushLabels} onChange={kind => onBrush(brushKind(brush, kind))} />
        {brush.kind === 'biome' && <Choice label="画笔地貌" value={brush.biome} labels={biomeLabels} onChange={biome => onBrush({ ...brush, biome })} />}
        <div className="sw-path-fields">
          <NumberField label="地表画笔半径（米）" value={brush.radiusMm / 1000} min={0.025} max={100} step={0.1}
            onCommit={radius => onBrush({ ...brush, radiusMm: Math.round(radius * 1000) })} />
          <NumberField label="地表画笔强度（%）" value={brush.strength * 100} {...percent} min={1}
            onCommit={strength => onBrush({ ...brush, strength: strength / 100 })} />
          {'value' in brush && <NumberField label={`${brushLabels[brush.kind]}目标值（%）`} value={brush.value * 100} {...percent}
            onCommit={value => onBrush({ ...brush, value: value / 100 })} />}
        </div>
        {(brush.kind === 'lock' || brush.kind === 'unlock') && <p className="sw-muted">紫色表示受保护范围。保护会减弱后续绘制和自然起伏对该处的影响。</p>}
      </>}
      {nature.strokes.length > 0 && <div className="sw-actions">
        <button type="button" className="sw-button" onClick={() => onEdit(current => ({ ...current, strokes: [] }))}>清空局部笔画</button>
        <small className="sw-muted">{full ? '笔画已满，可清空或撤销后继续。' : `${nature.strokes.length} 笔`}</small>
      </div>}
      <details>
        <summary>植被、风与地表状态</summary>
        <div className="sw-path-fields">
          {([['rootColor', '草根颜色'], ['tipColor', '草尖颜色']] as const).map(([key, label]) => <ColorField key={key}
            label={label} value={nature.grass[key]} onCommit={value => changeGrass({ [key]: value })} />)}
        </div>
        <div className="sw-natural-parameters">
          {grassFields.map(({ key, scale, label, ...field }) => <NaturalParameterField key={key} {...field} label={`${label}（${field.unit}）`} value={nature.grass[key] * scale}
            onCommit={value => changeGrass({ [key]: key.endsWith('Mm') ? Math.round(value / scale) : value / scale })} />)}
          <NaturalParameterField label="底层磨损（%）" unit="%" value={nature.wear * 100} {...percent}
            onCommit={wear => onEdit(current => ({ ...current, wear: wear / 100 }))} />
          <NaturalParameterField label="底层湿度（%）" unit="%" value={nature.wetness * 100} {...percent}
            onCommit={wetness => onEdit(current => ({ ...current, wetness: wetness / 100 }))} />
        </div>
        <button type="button" className="sw-button" onClick={() => onEdit(current => {
          const { grass, wear, wetness } = createNaturalSurface(current.biome, current.season)
          return { ...current, grass, wear, wetness }
        })}>恢复预设参数</button>
      </details>
      <details>
        <summary>自然起伏</summary>
        <div className="sw-path-fields">
          <NumberField label="起伏强度（米）" value={amplitudeMm / 1000} min={0} max={10} step={0.1}
            onCommit={value => setAmplitudeMm(Math.round(value * 1000))} />
          <NumberField label="起伏尺度（米）" value={scaleMm / 1000} min={1} max={1000000} step={0.5}
            onCommit={value => setScaleMm(Math.round(value * 1000))} />
          <NumberField label="地表种子" value={nature.seed} min={0} max={2147483647} step={1}
            onCommit={value => onEdit(current => ({ ...current, seed: Math.round(value) }))} />
        </div>
        <button type="button" className="sw-button" onClick={() => onGenerateRelief(amplitudeMm, scaleMm)}>生成起伏</button>
        <p className="sw-muted">生成会重算未保护区域的高度。生成后可继续用地形雕塑修整。</p>
      </details>
      <p className="sw-muted">无贴图的占位底板和自然材质底板使用自然地表。局部地块保留自定义贴图，地表材质扩展仍控制道路与其他表面。</p>
    </>}
    {!enabled && nature && <p className="sw-muted">本层设置、笔画和高度已保留，重新开启后可继续编辑。</p>}
  </section>
}
