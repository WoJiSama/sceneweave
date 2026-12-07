import { useState } from 'react'
import SceneweaveLoading from '../main-shell/SceneweaveLoading'
import { BLANK_PRESETS, BLANK_SCENE_LIMITS, validateBlankForm, type BlankPreset } from './blank-settings'
import { formatLengthInput, parseLengthInput } from '../native-canvas/length-input'
import { INITIAL_MAP_CELLS } from '../../shared/floors/map-constants'
import './new-scene-form.css'

export type NewSceneOptions = { title: string; widthMm: number; heightMm: number; preset: BlankPreset; gridMap?: true; visualPalette?: 'original' | 'island' | 'coast' | 'interior' }

export default function NewSceneForm({ busy, onCreate, onCancel, failure, cancellable = false, visualPack = false }: { busy: boolean; onCreate: (options: NewSceneOptions) => void; onCancel: () => void; failure?: string | null; cancellable?: boolean; visualPack?: boolean }) {
  const [title, setTitle] = useState('未命名场景'), [width, setWidth] = useState(visualPack ? '24' : ''), [height, setHeight] = useState(visualPack ? '18' : '')
  const [preset, setPreset] = useState<BlankPreset>('investigation'), [error, setError] = useState<string | null>(null)
  const [visualPalette, setVisualPalette] = useState<NonNullable<NewSceneOptions['visualPalette']>>('original')
  const [unit, setUnit] = useState<'m' | 'ft'>('m'), [sizePreset, setSizePreset] = useState(visualPack ? '24000,18000' : '')
  const changeUnit = (next: 'm' | 'ft') => {
    try {
      const nextWidth = width ? formatLengthInput(parseLengthInput(width, unit), next) : ''
      const nextHeight = height ? formatLengthInput(parseLengthInput(height, unit), next) : ''
      setWidth(nextWidth); setHeight(nextHeight); setUnit(next); setError(null)
      return true
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); return false }
  }
  const changeSizePreset = (next: string) => {
    setSizePreset(next)
    setError(null)
    if (next === 'custom') return
    const [widthMm, heightMm] = next ? next.split(',').map(Number) : []
    setWidth(widthMm === undefined ? '' : formatLengthInput(widthMm, unit))
    setHeight(heightMm === undefined ? '' : formatLengthInput(heightMm, unit))
  }
  const square = INITIAL_MAP_CELLS * BLANK_PRESETS.find(row => row.id === preset)!.gridSizeMm
  return <form onSubmit={event => {
    event.preventDefault()
    if (busy) return
    try {
      const options = { title: title.trim(), widthMm: width ? parseLengthInput(width, unit) : square, heightMm: height ? parseLengthInput(height, unit) : square, preset }
      validateBlankForm(options.title, options.widthMm, options.heightMm)
      setError(null); onCreate({ ...options, ...(visualPack ? { visualPalette } : !width && !height ? { gridMap: true } : {}) })
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }}>
    {busy && <div className="asset-new-loading"><SceneweaveLoading label={cancellable ? '正在准备素材…' : '正在保存新场景…'}/></div>}
    <div hidden={busy}>
      <fieldset className="asset-new-fields" disabled={busy}>
        <label>场景名称<input aria-label="场景名称" value={title} maxLength={BLANK_SCENE_LIMITS.maxTitleLength} required onChange={event => setTitle(event.target.value)}/></label>
        {visualPack && <label>原创素材组<select aria-label="原创素材组" value={visualPalette} onChange={event => setVisualPalette(event.target.value as NonNullable<NewSceneOptions['visualPalette']>)}><option value="original">通用视觉</option><option value="island">岬湾苔岛</option><option value="coast">潮痕浅湾</option><option value="interior">灯下旅舍</option></select></label>}
        <label>使用方式<select aria-label="使用预设" value={preset} onChange={event => { const next = event.target.value as BlankPreset; if (changeUnit(next === 'tactical' ? 'ft' : 'm')) setPreset(next) }}>{BLANK_PRESETS.map(value => <option key={value.id} value={value.id}>{value.name}</option>)}</select></label>
        <details className="workspace-advanced">
          <summary>画布尺寸</summary>
          <div className="asset-new-fields">
            <label>常用画布尺寸<select aria-label="常用画布尺寸" value={sizePreset} onChange={event => changeSizePreset(event.target.value)}>
              <option value="">自动 · {INITIAL_MAP_CELLS} × {INITIAL_MAP_CELLS} 格</option><option value="14000,10000">小场景 · 14 × 10 米</option><option value="24000,18000">中场景 · 24 × 18 米</option><option value="36000,24000">大场景 · 36 × 24 米</option><option value="48000,36000">广阔场景 · 48 × 36 米</option><option value="custom">自定宽高</option>
            </select></label>
            <label>尺寸单位<select aria-label="画布尺寸单位" value={unit} onChange={event => changeUnit(event.target.value as 'm' | 'ft')}><option value="m">米 · m</option><option value="ft">英尺 · ft</option></select></label>
            <div className="asset-new-dimensions">
              <label>画布宽度 · {unit}<input aria-label="画布宽度" type="number" step="any" placeholder={formatLengthInput(square, unit)} value={width} onChange={event => { setWidth(event.target.value); setSizePreset('custom'); setError(null) }}/></label>
              <label>画布高度 · {unit}<input aria-label="画布高度" type="number" step="any" placeholder={formatLengthInput(square, unit)} value={height} onChange={event => { setHeight(event.target.value); setSizePreset('custom'); setError(null) }}/></label>
            </div>
          </div>
        </details>
        <small>{visualPack ? '从 24 × 18 米的平地开始，也可调整宽高。' : '默认自动建图，也可按需指定固定宽高'}</small>
      </fieldset>
      {(error || failure) && <p className="asset-form-error" role="alert">{error ?? failure}</p>}
    </div>
    <div className="modal-actions">
      <button className="secondary" type="button" disabled={busy && !cancellable} onClick={onCancel}>取消</button>
      {!busy && <button className="primary" type="submit">创建空白地图</button>}
    </div>
  </form>
}
