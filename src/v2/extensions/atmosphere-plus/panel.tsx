import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ARCHIVE_LIMITS, inspectImageBytes, type PropV2, type WorldViewV2 } from '@sceneweave/core'
import {
  activeFloorSeason, atmospherePlusSchema, DEFAULT_WEATHER_CONFIG, PROP_MOTION_LABELS, SEASON_LABELS, SKY_EFFECT_LABELS, WEATHER_PRESETS,
  type AtmospherePlusState, type Season, type WeatherConfig,
} from './model.js'

interface SlotContext {
  view: WorldViewV2
  selectedProp?: PropV2
  state: AtmospherePlusState | undefined
  patchState<TWire = AtmospherePlusState>(updater: (current: TWire | undefined) => TWire | undefined): boolean
  setNaturalSeason?(season: Season): boolean
}

const defaultState = atmospherePlusSchema.parse({})
const weatherTypeLabels: Readonly<Record<WeatherConfig['type'], string>> = {
  rain: '雨', snow: '雪', embers: '余烬', spores: '孢子',
}
const weatherPresets = [
  ['血雨', WEATHER_PRESETS.bloodRain], ['逆雪', WEATHER_PRESETS.reverseSnow],
  ['火星灰烬', WEATHER_PRESETS.ashEmbers], ['毒性孢子', WEATHER_PRESETS.toxicSpores],
] as const
const weatherSliders = [
  { key: 'density', label: '密度', min: 0, max: 3, step: 0.05 },
  { key: 'speed', label: '速度（负值上升）', min: -3, max: 3, step: 0.05 },
  { key: 'size', label: '粒子大小', min: 0.4, max: 3, step: 0.05 },
  { key: 'opacity', label: '粒子不透明度', min: 0, max: 1, step: 0.01 },
  { key: 'fogDensity', label: '雾浓度', min: 0, max: 0.08, step: 0.001 },
] as const

function edit(ctx: SlotContext, update: (state: AtmospherePlusState) => AtmospherePlusState) {
  if (ctx.view.audience !== 'gm') return
  ctx.patchState(current => {
    const parsed = atmospherePlusSchema.safeParse(current ?? {})
    return update(parsed.success ? parsed.data : defaultState)
  })
}

function editWeather(ctx: SlotContext, change: Partial<WeatherConfig>) {
  edit(ctx, state => ({ ...state, weatherConfig: { ...(state.weatherConfig ?? DEFAULT_WEATHER_CONFIG), ...change } }))
}

function ChoiceField<T extends string>({ label, value, choices, onChange, disabled }: {
  label: string
  value: T
  choices: Readonly<Record<T, string>>
  onChange: (value: T) => void
  disabled?: boolean
}) {
  return <label className="sw-field"><span>{label}</span>
    <select value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.value as T)}>
      {(Object.keys(choices) as T[]).map(key => <option key={key} value={key}>{choices[key]}</option>)}
    </select>
  </label>
}

function colorInputValue(value: string, fallback: string): string {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase()
  if (/^#[0-9a-f]{3}$/i.test(value)) return value.toLowerCase().replace(/([0-9a-f])/g, '$1$1')
  return fallback
}

async function readPanorama(file: File): Promise<string> {
  if (file.size > ARCHIVE_LIMITS.imageBytes) throw new Error('请选择 20 MiB 以内的全景图。')
  const bytes = await file.arrayBuffer()
  const { mimeType } = inspectImageBytes(new Uint8Array(bytes), false)
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('无法读取全景图。'))
    reader.readAsDataURL(new Blob([bytes], { type: mimeType }))
  })
}

export function AtmospherePlusPanel(ctx: SlotContext) {
  const state = ctx.state ?? defaultState
  const floorSeason = activeFloorSeason(ctx.view)
  const enabled = state.weatherConfig?.enabled ?? false
  const weather = state.weatherConfig ?? DEFAULT_WEATHER_CONFIG
  const [panoramaError, setPanoramaError] = useState('')
  const panoramaRequest = useRef(0)
  useLayoutEffect(() => () => { panoramaRequest.current++ }, [ctx.view.sourceId, ctx.view.audience])

  async function uploadPanorama(file: File) {
    const request = ++panoramaRequest.current
    setPanoramaError('')
    try {
      const skyTextureDataUrl = await readPanorama(file)
      if (request !== panoramaRequest.current) return
      edit(ctx, current => {
        const next = { ...current, skyTextureDataUrl }
        delete next.skyTextureAssetId
        return next
      })
    } catch (error) {
      if (request === panoramaRequest.current) setPanoramaError(error instanceof Error ? error.message : '无法读取全景图。')
    }
  }

  return <section className="sw-panel-section">
    <h3>天象、四季与粒子天气</h3>
    <fieldset className="sw-locked-fields" disabled={ctx.view.audience !== 'gm'}>
      <div className="sw-path-fields">
        <ChoiceField label="季节" value={floorSeason ?? state.season} choices={SEASON_LABELS} disabled={!!floorSeason && !ctx.setNaturalSeason}
          onChange={season => {
            if (floorSeason) ctx.setNaturalSeason?.(season)
            else edit(ctx, current => ({ ...current, season }))
          }} />
        <ChoiceField label="天空效果" value={state.skyEffect} choices={SKY_EFFECT_LABELS}
          onChange={skyEffect => edit(ctx, current => ({ ...current, skyEffect }))} />
      </div>
      <label className="sw-field"><span>全景天空图（等距柱状投影）</span>
        <input type="file" accept="image/png,image/jpeg,image/webp" onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file && ctx.view.audience === 'gm') void uploadPanorama(file)
        }} />
      </label>
      {panoramaError && <small className="sw-muted" role="alert">{panoramaError}</small>}
      {(state.skyTextureDataUrl || state.skyTextureAssetId) && <button type="button" className="sw-button" onClick={() => {
        panoramaRequest.current++
        setPanoramaError('')
        edit(ctx, current => {
          const next = { ...current }
          delete next.skyTextureDataUrl
          delete next.skyTextureAssetId
          return next
        })
      }}>清除全景</button>}
      <label className="sw-check"><input type="checkbox" checked={enabled}
        onChange={event => editWeather(ctx, { enabled: event.currentTarget.checked })} />自定义天气</label>
      <div className="sw-path-fields">
        {weatherPresets.map(([label, preset]) => <button key={label} type="button" className="sw-button"
          onClick={() => edit(ctx, current => ({ ...current, weatherConfig: { ...preset } }))}>{label}</button>)}
        <button type="button" className="sw-button" disabled={!state.weatherConfig} onClick={() => edit(ctx, current => {
          const next = { ...current }
          delete next.weatherConfig
          return next
        })}>还原</button>
      </div>
      {enabled && <>
        <div className="sw-path-fields">
          <ChoiceField label="粒子类型" value={weather.type} choices={weatherTypeLabels}
            onChange={type => editWeather(ctx, { type })} />
          <label className="sw-field"><span>粒子颜色</span>
            <input type="color" value={colorInputValue(weather.color, DEFAULT_WEATHER_CONFIG.color)}
              onChange={event => editWeather(ctx, { color: event.currentTarget.value })} />
          </label>
          {(['windX', 'windZ'] as const).map(axis => <label className="sw-field" key={axis}>
            <span>{axis === 'windX' ? '东西向风速 (m/s)' : '南北向风速 (m/s)'}</span>
            <input key={weather[axis]} type="number" defaultValue={weather[axis]} step="any" onBlur={event => {
              const value = event.currentTarget.valueAsNumber
              if (Number.isFinite(value) && value !== weather[axis]) editWeather(ctx, { [axis]: value })
              else event.currentTarget.value = String(weather[axis])
            }} />
          </label>)}
        </div>
        {weatherSliders.map(({ key, label, min, max, step }) => <label className="sw-field" key={key}>
          <span>{label} · {weather[key]}</span>
          <input type="range" value={weather[key]} min={min} max={max} step={step}
            onChange={event => editWeather(ctx, { [key]: event.currentTarget.valueAsNumber })} />
        </label>)}
        <label className="sw-field"><span>雾色</span>
          <input type="color" value={colorInputValue(weather.fogColor, DEFAULT_WEATHER_CONFIG.fogColor)}
            onChange={event => editWeather(ctx, { fogColor: event.currentTarget.value })} />
        </label>
      </>}
    </fieldset>
  </section>
}

export function PropAnimationPanel(ctx: SlotContext) {
  const clipSuggestions = useId()
  const prop = ctx.selectedProp
  if (!prop) return null
  const state = ctx.state ?? defaultState
  const motion = Object.hasOwn(state.propMotions, prop.id) ? state.propMotions[prop.id] : 'none'
  const clipName = Object.hasOwn(state.propClips, prop.id) ? state.propClips[prop.id] : ''
  return <section className="sw-panel-section">
    <h3>物件动态与动画</h3>
    <fieldset className="sw-locked-fields" disabled={ctx.view.audience !== 'gm'}>
      <ChoiceField label="动态" choices={PROP_MOTION_LABELS} value={motion} onChange={motion => edit(ctx, current => {
        const propMotions = { ...current.propMotions, [prop.id]: motion }
        if (motion === 'none') delete propMotions[prop.id]
        return { ...current, propMotions }
      })} />
      <label className="sw-field"><span>GLB 动画片段名称</span>
        <input key={JSON.stringify([ctx.view.sourceId, prop.id, clipName])} type="text" list={clipSuggestions}
          defaultValue={clipName} placeholder="Idle / Walk" onBlur={event => {
            const name = event.currentTarget.value.trim()
            event.currentTarget.value = name
            if (name === clipName) return
            edit(ctx, current => {
              const propClips = { ...current.propClips, [prop.id]: name }
              if (!name) delete propClips[prop.id]
              return { ...current, propClips }
            })
          }} onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              event.currentTarget.blur()
            }
          }} />
      </label>
      <datalist id={clipSuggestions}><option value="Idle" /><option value="Walk" /></datalist>
    </fieldset>
  </section>
}
