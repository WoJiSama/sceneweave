import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, Pause, Play } from 'lucide-react'
import {
  diffRenderOverrides, RENDER_PRESETS, resolveRenderFeatures,
  type RenderFeatures, type RenderPresetId, type RenderProfilePreference,
} from '@sceneweave/core'
import './render-quality.css'

interface RenderQualityPopoverProps {
  profile: RenderProfilePreference
  onChange: (profile: RenderProfilePreference) => void
  variant: 'rail' | 'settings'
}

const presets = [
  ['clay', '结构白模'],
  ['draft', '极速编辑'],
  ['balanced', '流畅模式'],
  ['high', '高画质'],
] as const

type MotionLevel = Exclude<RenderFeatures['motion'], 'off'>
interface RenderProfileHistory {
  beforeClay?: RenderProfilePreference
  beforePause?: MotionLevel
}

// Both controls receive the same profile object. Keep these session-only shortcuts
// with that object so they survive opening settings or leaving the 3D viewport.
const history = new WeakMap<RenderProfilePreference, RenderProfileHistory>()

export function selectQualityPreset(profile: RenderProfilePreference, preset: RenderPresetId): RenderProfilePreference {
  if (profile.preset === preset) return profile
  const previous = history.get(profile)?.beforeClay
  if (preset !== 'clay' && previous?.preset === preset) return previous
  const next = { preset, adaptiveFallback: preset === 'clay' ? false : (previous ?? profile).adaptiveFallback ?? false }
  if (preset === 'clay') history.set(next, { beforeClay: profile })
  return next
}

export function exitClayQuality(profile: RenderProfilePreference): RenderProfilePreference {
  if (profile.preset !== 'clay') return profile
  return history.get(profile)?.beforeClay ?? { preset: 'balanced', adaptiveFallback: false }
}

export function restoreQualityDefaults(profile: RenderProfilePreference): RenderProfilePreference {
  const next = { preset: profile.preset, adaptiveFallback: false }
  const previous = history.get(profile)?.beforeClay
  if (previous) history.set(next, { beforeClay: previous })
  return next
}

export function customizeQuality(profile: RenderProfilePreference, features: RenderFeatures): RenderProfilePreference {
  const overrides = diffRenderOverrides(profile.preset, features)
  const next = { ...profile, overrides: Object.keys(overrides).length ? overrides : undefined }
  const record = history.get(profile)
  const motion = resolveRenderFeatures(profile).motion
  if (!features.clay && features.motion === 'off' && motion !== 'off') {
    history.set(next, { ...record, beforePause: motion })
  } else if (record) {
    history.set(next, record)
  }
  return next
}

export function toggleQualityMotion(profile: RenderProfilePreference): RenderProfilePreference {
  const features = resolveRenderFeatures(profile)
  if (features.clay) return profile
  const saved = history.get(profile)
  const presetMotion = RENDER_PRESETS[profile.preset].motion
  return customizeQuality(profile, {
    ...features,
    motion: features.motion === 'off' ? saved?.beforePause ?? (presetMotion === 'off' ? 'reduced' : presetMotion) : 'off',
  })
}

const motionOptions = [['off', '关闭'], ['reduced', '简化'], ['full', '完整']] as const
const shadowOptions = [['off', '关闭'], ['low', '标准'], ['high', '精细']] as const
const lightOptions = [['off', '关闭'], ['low', '标准'], ['full', '完整']] as const
const mediumOptions = [['off', '关闭'], ['simple', '简化'], ['full', '完整']] as const
const opticsOptions = [['flat', '平面'], ['refraction', '近景折射'], ['full', '反射与折射']] as const
const treeOptions = [['off', '关闭'], ['aggressive', '简化'], ['standard', '标准']] as const
const rockOptions = [['basic', '基础'], ['standard', '标准'], ['full', '完整']] as const
const resolutionOptions = [[0.75, '0.75×'], [1, '1×'], [1.5, '1.5×'], [2, '2×']] as const
const postFxLabels = [
  ['ao', '环境光遮蔽'], ['volumetrics', '体积光雾'], ['bloom', '辉光'], ['dof', '景深'], ['colorGrading', '调色'],
] as const

function Choice<T extends string | number>({ label, ariaLabel, value, options, onChange }: {
  label: string
  ariaLabel?: string
  value: T
  options: readonly (readonly [T, string])[]
  onChange: (value: T) => void
}) {
  return <label>
    <span>{label}</span>
    <select aria-label={ariaLabel ?? label} value={value} onChange={event => {
      const next = options.find(([option]) => String(option) === event.currentTarget.value)
      if (next) onChange(next[0])
    }}>
      {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
    </select>
  </label>
}

export function RenderQualityPopover({ profile, onChange, variant }: RenderQualityPopoverProps) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const container = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const rail = variant === 'rail'
  const expanded = !rail || open
  const features = resolveRenderFeatures(profile)
  const clay = features.clay
  const isCustomized = Object.keys(diffRenderOverrides(profile.preset, features)).length > 0
  const label = (name: string) => rail ? `视口${name}` : name

  useEffect(() => {
    if (!rail || !open) return
    container.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus()
    const outside = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node)) setOpen(false)
    }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [rail, open])

  function updateFeatures(patch: Partial<RenderFeatures>) {
    onChange(customizeQuality(profile, { ...features, ...patch }))
  }

  function updateDetail(patch: Partial<RenderFeatures['detail']>) {
    updateFeatures({ detail: { ...features.detail, ...patch } })
  }

  function exitClay() {
    const next = exitClayQuality(profile)
    // The exit button is about to unmount. Keep keyboard navigation in this panel.
    container.current?.querySelector<HTMLButtonElement>(`button[data-preset="${next.preset}"]`)?.focus()
    onChange(next)
  }

  return <div className="sw-render-quality" data-variant={variant} data-open={expanded} ref={container}
    onKeyDown={event => {
      if (rail && open && event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
        trigger.current?.focus()
      }
    }}>
    {rail && <button type="button" ref={trigger} className="sw-ws-button sw-render-quality-trigger"
      aria-expanded={expanded} aria-controls={panelId} aria-label={expanded ? '收起视口画质' : '展开视口画质'}
      onClick={() => setOpen(!open)}>
      画质 <ChevronDown size={14} aria-hidden="true" />
    </button>}
    <div className="sw-render-quality-panel" id={panelId} hidden={!expanded}>
      {!rail && <span>3D 画质档位</span>}
      <div className="sw-ws-segments sw-render-quality-presets" role="group" aria-label={label('3D 画质档位')}>
        {presets.map(([preset, text]) => <button type="button" key={preset} data-preset={preset}
          aria-label={label(text)} aria-pressed={profile.preset === preset}
          onClick={() => onChange(selectQualityPreset(profile, preset))}>{text}</button>)}
      </div>
      <p className="sw-render-quality-note">仅影响本设备显示，不改动地图存档与导出。</p>
      {clay && <button type="button" className="sw-ws-button" aria-label={label('退出白模')}
        onClick={exitClay}>退出白模</button>}
      <div className="sw-render-quality-actions">
        {!clay && <button type="button" className="sw-ws-button" aria-label={label(features.motion === 'off' ? '播放动效' : '暂停动效')}
          onClick={() => onChange(toggleQualityMotion(profile))}>
          {features.motion === 'off' ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
          {features.motion === 'off' ? '播放动效' : '暂停动效'}
        </button>}
        {!clay && <label className="sw-render-quality-toggle">
          <input type="checkbox" aria-label={label('自动稳帧')} checked={!!profile.adaptiveFallback}
            onChange={event => {
              const next = { ...profile, adaptiveFallback: event.currentTarget.checked }
              const record = history.get(profile)
              if (record) history.set(next, record)
              onChange(next)
            }} />
          自动稳帧
        </label>}
      </div>
      <details className="sw-render-quality-custom">
        <summary aria-label={label('自定义开关')}>自定义开关{isCustomized && '（已自定义）'}</summary>
        <div className="sw-render-quality-fields">
          {!clay && <Choice label="动态" ariaLabel={label('动态')} value={features.motion} options={motionOptions}
            onChange={motion => updateFeatures({ motion })} />}
          <Choice label="阴影" ariaLabel={label('阴影')} value={features.shadows} options={shadowOptions}
            onChange={shadows => updateFeatures({ shadows })} />
          {!clay && <>
            <Choice label="局部光" ariaLabel={label('局部光')} value={features.localLights} options={lightOptions}
              onChange={localLights => updateFeatures({ localLights })} />
            <Choice label="水体光学" ariaLabel={label('水体光学')} value={features.waterOptics} options={opticsOptions}
              onChange={waterOptics => updateFeatures({ waterOptics })} />
            <Choice label="空间介质" ariaLabel={label('空间介质')} value={features.worldMedium} options={mediumOptions}
              onChange={worldMedium => updateFeatures({ worldMedium })} />
            <fieldset aria-label={label('后处理')}>
              <legend>后处理</legend>
              {postFxLabels.map(([key, text]) => <label className="sw-render-quality-toggle" key={key}>
                <input type="checkbox" aria-label={label(text)} checked={features.postFx[key]}
                  onChange={event => updateFeatures({ postFx: { ...features.postFx, [key]: event.currentTarget.checked } })} />
                {text}
              </label>)}
            </fieldset>
          </>}
          <fieldset aria-label={label('细节与分辨率')}>
            <legend>细节与分辨率</legend>
            {!clay && <>
              <label className="sw-render-quality-toggle">
                <input type="checkbox" aria-label={label('材质微表面')} checked={features.detail.surfaceShader}
                  onChange={event => updateDetail({ surfaceShader: event.currentTarget.checked })} />
                材质微表面
              </label>
              <Choice label="屋瓦" ariaLabel={label('屋瓦')} value={features.detail.roofTiles} options={motionOptions}
                onChange={roofTiles => updateDetail({ roofTiles })} />
              <Choice label="草地" ariaLabel={label('草地')} value={features.detail.grass} options={motionOptions}
                onChange={grass => updateDetail({ grass })} />
              <label className="sw-render-quality-toggle">
                <input type="checkbox" aria-label={label('悬边植被')} checked={features.detail.edgeFoliage}
                  onChange={event => updateDetail({ edgeFoliage: event.currentTarget.checked })} />
                悬边植被
              </label>
              <Choice label="树木远景" ariaLabel={label('树木远景')} value={features.detail.treeOverview} options={treeOptions}
                onChange={treeOverview => updateDetail({ treeOverview })} />
              <Choice label="水下装饰" ariaLabel={label('水下装饰')} value={features.detail.waterDecorations} options={motionOptions}
                onChange={waterDecorations => updateDetail({ waterDecorations })} />
              <Choice label="岩体细节" ariaLabel={label('岩体细节')} value={features.detail.rockDetail} options={rockOptions}
                onChange={rockDetail => updateDetail({ rockDetail })} />
            </>}
            <Choice label="分辨率上限" ariaLabel={label('分辨率上限')} value={features.detail.resolutionCap} options={resolutionOptions}
              onChange={resolutionCap => updateDetail({ resolutionCap })} />
          </fieldset>
          <button type="button" className="sw-ws-button" aria-label={label('恢复预设默认')}
            disabled={!isCustomized && !profile.adaptiveFallback} onClick={() => onChange(restoreQualityDefaults(profile))}>
            恢复预设默认
          </button>
        </div>
      </details>
    </div>
  </div>
}
