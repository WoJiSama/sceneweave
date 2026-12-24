import { timeAnchors } from '@sceneweave/terrain'
import { Aperture, Box, CloudSun, Eye, EyeOff, Palette, RotateCcw, Save, Sun, Waves, Wind } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { SceneweaveCanvas2DEditor } from '@sceneweave/render-canvas2d'
import { patchVisualModule, resolveLookStyle, resolveVisuals, sameJsonValue, visualRanges, visualsSchema } from '@sceneweave/core'
import type { EnvironmentV2, LightingLook, VisualModule, Visuals3D, WorldStore } from '@sceneweave/core'
import type { SceneweaveThreeEngine } from '@sceneweave/render-three'
import './visuals-panel.css'

const modules = {
  focus: { name: '景深', icon: Aperture, hint: '焦点 100% 跟随镜头观察中心。调小可对焦近处。' },
  color: { name: '色彩', icon: Palette, hint: '曝光随时段变化，调色独立于 2D 画风。' },
  light: { name: '光照', icon: Sun, hint: '拖动地图时间预览全天光照。选择清晨、正午、黄昏或深夜可回到固定时段。降低树影浓度能看到叶隙透光，设为零可关闭树冠投影。' },
  surface: { name: '材质', icon: Box, hint: '雨停后可直接预览干燥过程。0% 为刚停雨，100% 为干透。向阳面先干，低洼处留湿。湿润感可另行调节。' },
  air: { name: '空气', icon: CloudSun, hint: '云影沿风向移动，可独立调速，速度为零时停在原位。斜光跟随日光和投影。' },
  wind: { name: '风场', icon: Wind, hint: '风向相对草地原有方向旋转。调高树木摆幅，树冠会跟着草叶稍晚起伏。风也会带动雾和水纹，微粒在阳光下可见。' },
  motion: { name: '动态', icon: Waves, hint: '按比例调节已有水流与物件动画，保留各条河道的流向和流速设置。' },
} satisfies Record<VisualModule, { name: string; icon: typeof Sun; hint: string }>

const labels = {
  focus: { blur: '虚化强度', distance: '焦点距离', width: '清晰范围' },
  color: { exposure: '曝光', warmth: '冷暖', saturation: '饱和度', contrast: '对比度', glow: '光晕' },
  light: { minute: '地图时间', sun: '日光', fill: '环境光', shadow: '投影浓度', canopy: '树影浓度', azimuth: '方位偏移', elevation: '仰角偏移', lamps: '灯光' },
  surface: { roughness: '粗糙度', relief: '纹理起伏', wet: '湿润感', drying: '雨后干燥进度' },
  air: { haze: '远景雾', mist: '贴地雾', shafts: '林间斜光', clouds: '云影浓度', drift: '云影速度' },
  wind: { strength: '风力', angle: '风向偏移', sway: '树木摆幅', motes: '光中微粒' },
  motion: { water: '水流速度', props: '物件动画' },
} satisfies { [K in VisualModule]: Record<keyof typeof visualRanges[K], string> }

interface Preset { name: string; settings: Visuals3D }
const presets: Preset[] = [
  { name: '林间暖光', settings: {
    focus: { blur: 47, width: 14 }, color: { warmth: 23, saturation: 110, contrast: 104, exposure: 117, glow: 16 },
    light: { sun: 174, fill: 119, azimuth: -92, elevation: -28, shadow: 90, canopy: 68, lamps: 170 },
    air: { haze: 151, mist: 22, shafts: 52, clouds: 48 }, wind: { strength: 118, sway: 65, motes: 23 },
  } },
  { name: '清冷薄暮', settings: {
    focus: { blur: 34, width: 18 }, color: { warmth: -48, saturation: 82, contrast: 106, exposure: 96, glow: 32 },
    light: { sun: 66, fill: 105, lamps: 212, elevation: -24 }, air: { haze: 190, mist: 65, shafts: 12 },
    wind: { strength: 78, sway: 46 }, motion: { water: 72 },
  } },
]
const storageKey = 'sceneweave.visual-presets.v1'

export function formatMapTime(minute: number) {
  return [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':')
}

function readPresets(): Preset[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(saved)) return saved.flatMap(item => {
      const settings = visualsSchema.safeParse(item?.settings)
      return settings.success && typeof item.name === 'string' && item.name.length <= 30
        ? [{ name: item.name, settings: settings.data }] : []
    })
  } catch { /* Map settings are still available without browser storage. */ }
  return []
}

interface VisualProps {
  environment: EnvironmentV2
  lookStyle?: LightingLook
  store: WorldStore
  engine?: SceneweaveThreeEngine
  editor: RefObject<SceneweaveCanvas2DEditor | null>
  masked: boolean
  hasPaint: boolean
}

export function VisualsPanel({ environment, lookStyle, store, engine, masked, editor, hasPaint }: VisualProps) {
  const [active, setActive] = useState<VisualModule>(engine ? 'focus' : 'wind')
  const [saved, setSaved] = useState(readPresets)
  const [naming, setNaming] = useState(false)
  const [error, setError] = useState('')
  const [comparing, setComparing] = useState(false)
  const showingOriginal = useRef(false)
  const [draft, setDraft] = useState<Visuals3D>()
  const gesture = useRef<{ id: number; key: string; patch?: Visuals3D[VisualModule] } | null>(null)
  const edits = environment.visuals3D
  const enabled = edits?.[active]?.enabled !== false
  const effectiveEdits = draft ?? edits
  const values: Record<string, number> = resolveVisuals({ ...environment, visuals3D: effectiveEdits }, true)[active]
  if (active === 'air' && effectiveEdits?.air?.shafts === undefined
    && environment.sky && (environment.sky.sunVisible ?? environment.timeOfDay !== 'night')) {
    values.shafts = (lookStyle ?? resolveLookStyle(environment)) === 'monumental' ? 16 : 7
  }
  const ranges: Record<string, readonly [number, number]> = visualRanges[active]
  const choices = [...presets, ...saved]
  const selected = edits ? choices.findIndex(item => sameJsonValue(item.settings, edits)) : -2
  const { name, hint } = modules[active]

  useLayoutEffect(() => {
    const plan = editor.current
    return () => {
      // A completed drag is already being published by the host. Restoring the
      // previous environment here would tear down and recreate the visual pass.
      if (!gesture.current && !showingOriginal.current) return
      gesture.current = null
      showingOriginal.current = false
      setDraft(undefined)
      setComparing(false)
      engine?.previewVisuals(null)
      plan?.previewVisuals(null)
    }
  }, [engine, environment, editor])

  function preview(settings: Visuals3D | undefined | null) {
    engine?.previewVisuals(settings)
    editor.current?.previewVisuals(settings)
  }

  function finish(commit: boolean) {
    const drag = gesture.current
    if (!drag) return
    gesture.current = null
    setDraft(undefined)
    if (!commit || !drag.patch || !store.setVisualModule(active, drag.patch)) preview(null)
  }

  function change(key: string, value: number) {
    const patch = { [key]: value, ...(enabled ? {} : { enabled: true }) }
    if (gesture.current?.key !== key) {
      store.setVisualModule(active, patch)
      return
    }
    gesture.current.patch = patch
    const next = patchVisualModule(edits, active, patch)
    setDraft(next)
    preview(next)
  }

  function compare(original: boolean) {
    if (showingOriginal.current === original) return
    showingOriginal.current = original
    setComparing(original)
    preview(original ? { air: { enabled: false }, light: { enabled: false }, wind: { enabled: false } } : null)
  }

  function savePreset(text: string) {
    const title = text.trim()
    if (!edits || !title) return
    if (choices.some(item => item.name === title)) return setError('这个名称已在使用，请换个名称。')
    const next = [...saved, { name: title, settings: edits }]
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      setSaved(next)
      setNaming(false)
    } catch { setError('浏览器无法保存预设，当前地图中的设置仍然保留。') }
  }

  const title = engine ? '3D 视觉效果' : '2D / 3D 视觉效果'
  return <section className="sw-panel-section sw-visuals" aria-label={title}>
    <div className="sw-visuals-row">
      <h3>{title}</h3>
      <button type="button" className="sw-button" disabled={!edits && !hasPaint} aria-pressed={comparing}
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); compare(true) }}
        onLostPointerCapture={() => compare(false)} onBlur={() => { if (comparing) compare(false) }}
        onKeyDown={e => { if (!e.repeat && (e.key === ' ' || e.key === 'Enter')) compare(true) }}
        onKeyUp={() => { if (comparing) compare(false) }}>{comparing ? '原始画面' : '按住对比'}</button>
    </div>
    <div className="sw-visuals-row">
      <select aria-label="视觉预设" value={selected} onChange={event => {
        const preset = choices[Number(event.currentTarget.value)]
        store.setEnvironment({ visuals3D: preset?.settings })
        setNaming(false)
      }}>
        <option value={-2}>原始画面</option>
        {selected === -1 && <option disabled value={-1}>自定义</option>}
        {choices.map((item, i) => <option key={i} value={i}>{item.name}</option>)}
      </select>
      <button type="button" className="sw-button" disabled={!edits} aria-expanded={naming}
        onClick={() => { setNaming(!naming); setError('') }}><Save size={14} />存为预设</button>
    </div>
    {naming && <form onSubmit={e => {
      e.preventDefault()
      savePreset(String(new FormData(e.currentTarget).get('preset') ?? ''))
    }}>
      <div className="sw-visuals-row">
        <input autoFocus required name="preset" maxLength={30} aria-label="预设名称" placeholder="预设名称" onChange={() => setError('')} />
        <button className="sw-button" type="submit">保存在本机</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>}
    <div role="group" aria-label="视觉模块" className="sw-visuals-modules">
      {(Object.keys(modules) as VisualModule[]).map(key => {
        const { name, icon: Icon } = modules[key]
        return <button key={key} type="button" aria-pressed={active === key} className="sw-button"
          data-edited={!!edits?.[key] && edits[key]?.enabled !== false} onClick={() => setActive(key)}>
          <Icon size={14} aria-hidden="true" />{name}
        </button>
      })}
    </div>
    <div className="sw-visuals-row">
      <button type="button" className="sw-button" role="switch" aria-label={name + '调整'} aria-checked={enabled}
        onClick={() => store.setVisualModule(active, { enabled: !enabled })}>
        {enabled ? <Eye size={14} /> : <EyeOff size={14} />}{name}{enabled ? '已启用' : '已停用'}
      </button>
      <button type="button" className="sw-button" disabled={!edits?.[active]} aria-label={'重置' + name}
        onClick={() => store.setVisualModule(active, null)}><RotateCcw size={13} />重置本项</button>
    </div>
    <div className="sw-visuals-sliders" data-muted={!enabled}>
      {Object.entries(labels[active]).map(([key, label]) => {
        const [min, max] = ranges[key]
        const unit = ['azimuth', 'angle', 'elevation'].includes(key) ? '°' : '%'
        const value = key === 'minute' && values[key] === -1 ? timeAnchors[environment.timeOfDay][0] : values[key]
        const shown = key === 'minute' ? formatMapTime(value) : value + unit
        return <label key={key}>
          <span>{label}</span>
          <input type="range" aria-label={label} min={key === 'minute' ? 0 : min} max={max} value={value} aria-valuetext={shown}
            onPointerDown={e => {
              if (!e.isPrimary || e.button !== 0) return
              gesture.current = { id: e.pointerId, key }
              e.currentTarget.setPointerCapture(e.pointerId)
            }}
            onChange={e => change(key, e.currentTarget.valueAsNumber)}
            onPointerUp={e => { if (gesture.current?.id === e.pointerId) finish(true) }}
            onPointerCancel={() => finish(false)} onLostPointerCapture={() => finish(false)}
            onBlur={() => finish(true)} onKeyDown={e => { if (e.key === 'Escape') finish(false) }} />
          <span>{shown}</span>
        </label>
      })}
    </div>
    <p className="sw-muted">{enabled ? hint : '调整值已保留。重新启用或拖动滑杆可恢复效果。'}</p>
    {!engine && <p className="sw-muted">平面图同步时段、灯光、树影、云影、风场、水流和地表湿润感。底栏可暂停动效，线稿保持静止。其余效果可在 3D 或分屏预览。</p>}
    {engine && !engine.supportsVisualPass() && <p className="sw-muted">此设备支持基础光照、材质、曝光、远景雾、风场与动态效果。</p>}
    {masked && <p className="sw-muted">带保密遮罩的玩家视图会暂停虚化和光晕，保持遮罩边缘清晰。</p>}
  </section>
}
