import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { WorldViewV2 } from '@sceneweave/core'
import { getDirectorPlayback } from './playback.js'
import {
  directorRigSchema, validateWorldKitDirectorScript, type DirectorExtensionState, type DirectorPathV1, type DirectorShotV1,
  type DirectorTrackV1, type DirectorVec3, type WorldKitDirectorScriptV1,
} from './model.js'
import { createPresetDirectorScript, directorPointPosition, evaluateDirectorFrame, serializeWorldKitDirectorJson,
  type DirectorFrame } from './script.js'

export interface DirectorSlotProps {
  view: WorldViewV2
  state: DirectorExtensionState | undefined
  patchState<TWire = DirectorExtensionState>(updater: (current: TWire | undefined) => TWire | undefined): boolean
}
type EditScript = (change: (draft: WorldKitDirectorScriptV1) => void) => boolean
const grid = { display: 'grid', gap: 8, minWidth: 0 } as const
const fieldset = { ...grid, padding: '8px 0', border: 0, borderTop: '1px solid var(--sw-line, #665844)', margin: 0 }
const triple = { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 5 }
function Button({ children, onClick, disabled = false }: { children: ReactNode; onClick(): void; disabled?: boolean }) {
  return <button type="button" className="sw-button" disabled={disabled} onClick={onClick}>{children}</button>
}
interface FieldProps { label: string; value: string | number; number?: boolean; min?: number; max?: number; allowEmpty?: boolean; onEdit(value: string): boolean }
function Field({ label, value, onEdit, number, min, max, allowEmpty }: FieldProps) {
  // Commit a whole edit on blur/Enter. Partial decimal input never enters the world history.
  return <label className="sw-field"><span>{label}</span><input key={value} type={number ? 'number' : 'text'} step={number ? 'any' : undefined}
    defaultValue={value} min={min} max={max} onBlur={event => {
      const input = event.currentTarget
      if (input.value === String(value)) return
      if ((number && !allowEmpty && input.value === '') || !input.checkValidity() || !onEdit(input.value)) input.value = String(value)
    }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} /></label>
}
function NumberField({ label, value, min, max, onEdit }: { label: string; value: number; min?: number; max?: number; onEdit(n: number): boolean }) {
  return <Field label={label} value={value} number min={min} max={max} onEdit={v => Number.isFinite(Number(v)) && onEdit(Number(v))} />
}
function VectorField({ label, value, onEdit }: { label: string; value: DirectorVec3; onEdit(v: DirectorVec3): boolean }) {
  return <div role="group" aria-label={label} style={triple}>{(['X', 'Y', 'Z'] as const).map((axis, i) => <NumberField key={axis}
    label={`${label} ${axis}`} value={value[i]} onEdit={n => { const v: DirectorVec3 = [...value]; v[i] = n; return onEdit(v) }} />)}</div>
}
function uniqueId(prefix: string, used: string[]) {
  let i = 1
  while (used.includes(`${prefix}-${i}`)) i++
  return `${prefix}-${i}`
}
function retime(script: WorldKitDirectorScriptV1, duration: number) {
  const original = script.duration, scale = duration / original
  const at = (t: number) => t === original ? duration : t * scale
  for (const shot of script.shots ?? []) {
    shot.start = at(shot.start); shot.end = at(shot.end)
    if (shot.blend !== undefined) shot.blend *= scale
  }
  for (const cue of script.tracks ?? []) {
    if (cue.at !== undefined) cue.at = at(cue.at)
    else {
      cue.start = at(cue.start); cue.end = at(cue.end)
      if (cue.fadeIn !== undefined) cue.fadeIn *= scale
      if (cue.fadeOut !== undefined) cue.fadeOut *= scale
    }
  }
  for (const actor of script.actors ?? []) {
    if (actor.startTime !== undefined) actor.startTime = at(actor.startTime)
    if (actor.endTime !== undefined) actor.endTime = at(actor.endTime)
    if (actor.duration !== undefined) actor.duration *= scale
  }
  for (const path of Object.values(script.paths ?? {})) {
    if (path.points.some(p => !Array.isArray(p) && p.t !== undefined && p.t > 1)) {
      for (const point of path.points) if (!Array.isArray(point) && point.t !== undefined) point.t *= scale
    }
  }
  script.duration = duration
}
function openingTitle(script: WorldKitDirectorScriptV1) {
  const tracks = script.tracks ??= []
  let title = tracks.find(track => track.type === 'title')
  if (!title) { title = { type: 'title', start: 0, end: Math.min(3, script.duration), text: script.title }; tracks.push(title) }
  return title
}
const rigNames = { fixed: '固定', orbit: '环绕', dolly: '沿航线推拉', crane: '升降', chase: '追拍', firstLookAt: '第一人称注视' }
function selectRig(script: WorldKitDirectorScriptV1, shot: DirectorShotV1, rig: DirectorShotV1['rig']) {
  const pose = evaluateDirectorFrame(script, shot.start).camera
  const eye = pose?.pos ?? [0, 2, 8], focus = pose?.lookAt ?? [0, 0, 0]
  shot.rig = rig
  if (rig === 'fixed') shot.pos ??= eye
  if (rig === 'firstLookAt') shot.eye ??= eye
  if (rig === 'crane') { shot.from ??= eye; shot.to ??= [eye[0], eye[1] + 3, eye[2]] }
  if (rig === 'orbit') { shot.center ??= focus; shot.radius ??= Math.max(1, Math.hypot(eye[0] - focus[0], eye[2] - focus[2])); shot.height ??= eye[1] - focus[1] }
  if (rig === 'dolly') {
    const path = Object.keys(script.paths ?? {})[0]
    if (path) shot.path ??= path
    shot.pos ??= eye
  }
  if (rig === 'chase') shot.target ??= script.actors?.[0]?.id ?? focus
  shot.lookAt ??= focus
}
function ShotEditor({ script, edit }: { script: WorldKitDirectorScriptV1; edit: EditScript }) {
  const shots = script.shots ?? []
  return <div style={grid}><strong>分镜</strong>{shots.map((shot, i) => {
    const change = (patch: Partial<DirectorShotV1>) => edit(draft => Object.assign(draft.shots![i], patch))
    const fov = shot.fov ?? 60
    const fields: ('pos' | 'eye' | 'lookAt' | 'center' | 'from' | 'to' | 'offset')[] = shot.rig === 'orbit' ? ['center', 'lookAt']
      : shot.rig === 'crane' ? ['from', 'to', 'lookAt'] : shot.rig === 'chase' ? ['offset'] : shot.rig === 'dolly' && shot.path ? ['lookAt'] : [shot.rig === 'firstLookAt' ? 'eye' : 'pos', 'lookAt']
    const labels = { pos: '机位', eye: '视点', lookAt: '注视点', center: '环绕中心', from: '起点', to: '终点', offset: '跟随偏移' }
    return <fieldset key={shot.id ?? i} style={fieldset}><legend>{shot.id ?? `镜头 ${i + 1}`}</legend>
      <label className="sw-field"><span>机位类型</span><select value={shot.rig} onChange={e => { const rig = directorRigSchema.parse(e.target.value); edit(s => selectRig(s, s.shots![i], rig)) }}>
        {directorRigSchema.options.map(rig => <option key={rig} value={rig}>{rigNames[rig]} · {rig}</option>)}
      </select></label>
      <div className="sw-path-fields"><NumberField label="开始（秒）" value={shot.start} min={0} max={shot.end} onEdit={start => change({ start })} />
        <NumberField label="结束（秒）" value={shot.end} min={shot.start} max={script.duration} onEdit={end => change({ end })} />
        <NumberField label="起始视野 FOV" value={Array.isArray(fov) ? fov[0] : fov} min={1} max={179} onEdit={n => change({ fov: Array.isArray(fov) ? [n, fov[1]] : n })} />
        <NumberField label="结束视野 FOV" value={Array.isArray(fov) ? fov[1] : fov} min={1} max={179} onEdit={n => change({ fov: [Array.isArray(fov) ? fov[0] : fov, n] })} /></div>
      <details><summary>机位参数</summary><div style={grid}>
        {shot.rig === 'dolly' && <label className="sw-field"><span>相机航线</span><select value={shot.path ?? ''} onChange={e => { const id = e.target.value; edit(s => { if (id) s.shots![i].path = id; else delete s.shots![i].path }) }}>
          <option value="">使用机位坐标</option>{Object.keys(script.paths ?? {}).map(id => <option key={id}>{id}</option>)}
        </select></label>}
        {shot.rig === 'chase' && <label className="sw-field"><span>跟随演员</span><select value={typeof shot.target === 'string' ? shot.target : shot.actor ?? ''}
          onChange={e => { const id = e.target.value; edit(s => { const item = s.shots![i]; delete item.actor; item.target = id || [0, 0, 0] }) }}>
          <option value="">固定目标</option>{script.actors?.map(a => <option key={a.id}>{a.id}</option>)}
        </select></label>}
        {fields.map(key => {
          const location = shot[key]
          if (location !== undefined && !Array.isArray(location)) return <span key={key}>{labels[key]} · {typeof location === 'string' ? location : location.actor}</span>
          const fallback: DirectorVec3 = key === 'offset' ? [0, 3, -10] : key === 'eye' || key === 'pos' || key === 'from' ? [0, 2, 8] : [0, 0, 0]
          return <VectorField key={key} label={labels[key]} value={location ?? fallback} onEdit={v => change({ [key]: v })} />
        })}
        {shot.rig === 'orbit' && <div className="sw-path-fields"><NumberField label="环绕半径（米）" value={shot.radius ?? 10} min={0} onEdit={radius => change({ radius })} />
          <NumberField label="环绕高度（米）" value={shot.height ?? 3} onEdit={height => change({ height })} /></div>}
        <NumberField label="切入混合（秒）" value={shot.blend ?? 0} min={0} onEdit={blend => change({ blend })} />
        <JsonFields label="镜头完整参数" value={shot} onEdit={v => edit(s => { s.shots![i] = v as DirectorShotV1 })} />
      </div></details>
      <div><Button onClick={() => edit(s => { s.shots!.splice(i, 1) })}>删除镜头</Button></div>
    </fieldset>
  })}<div><Button onClick={() => edit(s => {
    const list = s.shots ??= [], last = list.reduce<DirectorShotV1 | undefined>((a, b) => !a || b.end >= a.end ? b : a, undefined)
    let start = last?.end ?? 0
    if (last && start >= s.duration) { start = (last.start + last.end) / 2; last.end = start }
    const pose = evaluateDirectorFrame(s, start).camera
    list.push({ id: uniqueId('shot', list.flatMap(x => x.id ? [x.id] : [])), rig: 'fixed', start, end: s.duration,
      pos: pose?.pos ?? [0, 2, 8], lookAt: pose?.lookAt ?? [0, 0, 0], fov: pose?.fov ?? 60 })
  })}>添加镜头</Button></div></div>
}

function PathEditor({ script, view, edit }: { script: WorldKitDirectorScriptV1; view: WorldViewV2; edit: EditScript }) {
  return <details><summary>航线与控制点（{Object.keys(script.paths ?? {}).length}）</summary><div style={grid}>
    {Object.entries(script.paths ?? {}).map(([id, path]) => {
      const change = (apply: (p: DirectorPathV1) => void) => edit(s => apply(s.paths![id]))
      return <fieldset style={fieldset} key={id}><legend>{id}</legend>
        <label className="sw-field"><span>航线插值</span><select value={path.type ?? 'catmullrom'} onChange={e => { const type = e.target.value === 'linear' ? 'linear' : 'catmullrom'; change(p => { p.type = type }) }}>
          <option value="catmullrom">Catmull–Rom 曲线</option><option value="linear">线性</option></select></label>
        <label className="sw-check"><input type="checkbox" checked={!!path.closed} onChange={e => { const closed = e.target.checked; change(p => { p.closed = closed }) }} />闭合航线</label>
        {path.points.map((point, i) => <div key={i} style={grid}>
          <VectorField label={`点 ${i + 1}`} value={directorPointPosition(point)} onEdit={pos => change(p => {
            const previous = p.points[i]; p.points[i] = Array.isArray(previous) ? pos : { ...previous, pos }
          })} /><details><summary>关键帧时间与侧倾</summary><div className="sw-path-fields">
            {(['t', 'roll'] as const).map(key => <Field key={key} label={key === 't' ? '航线时间键' : '侧倾（弧度）'}
              value={Array.isArray(point) ? '' : point[key] ?? ''} number min={key === 't' ? 0 : undefined} allowEmpty onEdit={v => change(p => {
                const current = p.points[i], control = Array.isArray(current) ? { pos: current } : { ...current }
                if (v === '') delete control[key]; else control[key] = Number(v)
                p.points[i] = control
              })} />)}
          </div></details><div><Button disabled={path.points.length <= 2} onClick={() => change(p => { p.points.splice(i, 1) })}>移除点 {i + 1}</Button></div>
        </div>)}
        <div className="sw-actions"><Button onClick={() => change(p => {
          const a = directorPointPosition(p.points.at(-2)!), b = directorPointPosition(p.points.at(-1)!)
          p.points.push([b[0] + (b[0] - a[0]) / 2, b[1], b[2] + (b[2] - a[2]) / 2])
        })}>添加控制点</Button><Button onClick={() => edit(s => {
          delete s.paths![id]
          for (const shot of s.shots ?? []) { if (shot.path === id) delete shot.path; if (shot.lookPath === id) delete shot.lookPath }
          for (const actor of s.actors ?? []) if (actor.path === id) delete actor.path
        })}>删除航线</Button></div>
      </fieldset>
    })}<div><Button onClick={() => edit(s => {
      const paths = s.paths ??= {}, id = uniqueId('path', Object.keys(paths))
      paths[id] = createPresetDirectorScript(view, 'flyover').paths!.flight
    })}>添加航线</Button></div></div></details>
}

const trackNames = { letterbox: '电影黑边', fade: '淡入淡出', vignette: '暗角', title: '标题', subtitle: '字幕', shake: '镜头抖动', audio: '音效', env: '环境', event: '事件', actorClip: '演员动画' }
function newTrack(type: DirectorTrackV1['type'], duration: number, time: number, title: string, actor?: string): DirectorTrackV1 {
  const at = Math.min(duration, time), start = at >= duration ? 0 : at, end = duration
  switch (type) {
    case 'audio': return { type, at, cue: 'windGust', volume: 0.65 }
    case 'event': return { type, at, name: 'cue' }
    case 'env': return { type, at, weather: 'clear' }
    case 'actorClip': return { type, at, actor: actor ?? 'actor', clip: 'idle' }
    case 'title': return { type, start, end, text: title }
    case 'subtitle': return { type, start, end, text: '字幕' }
    case 'fade': return { type, start, end, from: 0, to: 1, color: '#050608' }
    case 'letterbox': return { type, start, end, size: 0.09 }
    case 'shake': return { type, start, end, intensity: 0.2, frequency: 12 }
    case 'vignette': return { type, start, end, intensity: 0.5 }
  }
}
function JsonFields({ label, value, onEdit }: { label: string; value: unknown; onEdit(value: unknown): boolean }) {
  const source = JSON.stringify(value, null, 2)
  const [error, setError] = useState('')
  return <details><summary>{label}</summary><textarea key={source} aria-label={label} rows={7} defaultValue={source} style={{ width: '100%', boxSizing: 'border-box' }}
    onBlur={e => {
      if (e.target.value === source) { setError(''); return }
      try { setError(onEdit(JSON.parse(e.target.value)) ? '' : '字段或时间无效') } catch { setError('请输入有效的 JSON') }
    }} />{error && <small role="alert">{error}</small>}</details>
}
function TrackEditor({ script, edit, view }: { script: WorldKitDirectorScriptV1; edit: EditScript; view: WorldViewV2 }) {
  const [type, setType] = useState<DirectorTrackV1['type']>('subtitle')
  return <details><summary>时间轨（{script.tracks?.length ?? 0}）</summary><div style={grid}>{script.tracks?.map((cue, i) => {
    const change = (patch: Partial<DirectorTrackV1>) => edit(s => Object.assign(s.tracks![i], patch))
    return <fieldset key={cue.id ?? i} style={fieldset}><legend>{trackNames[cue.type]}{cue.id && ` · ${cue.id}`}</legend>
      {cue.at !== undefined ? <NumberField label="触发（秒）" value={cue.at} min={0} max={script.duration} onEdit={at => change({ at })} />
        : <div className="sw-path-fields"><NumberField label="轨道起点（秒）" value={cue.start} min={0} max={cue.end} onEdit={start => change({ start })} />
          <NumberField label="轨道终点（秒）" value={cue.end} min={cue.start} max={script.duration} onEdit={end => change({ end })} /></div>}
      {(cue.type === 'title' || cue.type === 'subtitle') && <Field label="文字" value={(cue.type === 'title' && cue.titleText) || cue.text || ''}
        onEdit={text => change(cue.type === 'title' && cue.titleText !== undefined ? { titleText: text, text } : { text })} />}
      {cue.type === 'letterbox' && <NumberField label="黑边比例" value={cue.size ?? 0.1} min={0} max={1} onEdit={size => change({ size })} />}
      {(cue.type === 'shake' || cue.type === 'vignette') && <NumberField label="强度" value={cue.intensity ?? (cue.type === 'shake' ? 0.2 : 0.5)} min={0} onEdit={intensity => change({ intensity })} />}
      {cue.type === 'fade' && <><Field label="淡变颜色" value={cue.color ?? '#050608'} onEdit={color => change({ color })} />
        <div className="sw-path-fields"><NumberField label="起始不透明度" value={cue.from ?? 0} min={0} max={1} onEdit={from => change({ from })} />
          <NumberField label="结束不透明度" value={cue.to ?? 1} min={0} max={1} onEdit={to => change({ to })} /></div></>}
      {cue.type === 'audio' && <><Field label="音效名称" value={cue.cue ?? ''} onEdit={cue => change({ cue })} /><Field label="音频素材" value={cue.src ?? ''} onEdit={src => edit(s => {
        const audio = s.tracks![i]; if (audio.type === 'audio') { audio.src = src; if (src) delete audio.cue }
      })} /></>}
      {cue.type === 'env' && <Field label="天气" value={typeof cue.weather === 'string' ? cue.weather : ''} onEdit={weather => change({ weather })} />}
      {cue.type === 'event' && <Field label="事件名称" value={cue.name} onEdit={name => change({ name })} />}
      {cue.type === 'actorClip' && <><Field label="演员 ID" value={cue.actor} onEdit={actor => change({ actor })} />
        <Field label="动画名称" value={cue.clip} onEdit={clip => change({ clip })} /></>}
      <JsonFields label="轨道完整参数" value={cue} onEdit={v => edit(s => { s.tracks![i] = v as DirectorTrackV1 })} />
      <div><Button onClick={() => edit(s => { s.tracks!.splice(i, 1) })}>删除轨道</Button></div>
    </fieldset>
  })}<label className="sw-field"><span>新轨道类型</span><select value={type} onChange={e => setType(e.target.value as DirectorTrackV1['type'])}>
      {Object.entries(trackNames).map(([id, label]) => <option key={id} value={id}>{label} · {id}</option>)}
    </select></label><div><Button onClick={() => edit(s => { (s.tracks ??= []).push(newTrack(type, s.duration, getDirectorPlayback(view).getState().timeSec, s.title, s.actors?.[0]?.id)) })}>添加轨道</Button></div>
  </div></details>
}
function ActorEditor({ script, edit }: { script: WorldKitDirectorScriptV1; edit: EditScript }) {
  return <details><summary>演员（{script.actors?.length ?? 0}）</summary><div style={grid}>{script.actors?.map((actor, i) => <fieldset key={actor.id} style={fieldset}>
    <legend>{actor.id}</legend><Field label="演员类型" value={actor.type} onEdit={type => edit(s => { s.actors![i].type = type })} />
    <label className="sw-field"><span>演员航线</span><select value={actor.path ?? ''} onChange={e => { const id = e.target.value; edit(s => { if (id) s.actors![i].path = id; else delete s.actors![i].path }) }}>
      <option value="">固定位置</option>{Object.keys(script.paths ?? {}).map(id => <option key={id}>{id}</option>)}
    </select></label>{!actor.path && <VectorField label="演员位置" value={actor.position ?? [0, 0, 0]} onEdit={pos => edit(s => { s.actors![i].position = pos })} />}
    <div className="sw-path-fields"><NumberField label="入场（秒）" min={0} max={script.duration} value={actor.startTime ?? 0} onEdit={n => edit(s => { s.actors![i].startTime = n })} />
      <NumberField label="终点（秒）" min={0} max={script.duration} value={actor.endTime ?? script.duration} onEdit={n => edit(s => { s.actors![i].endTime = n })} /></div>
    <JsonFields label="演员完整参数" value={actor} onEdit={v => edit(s => { s.actors![i] = v as typeof actor })} />
    <div><Button onClick={() => edit(s => { s.actors!.splice(i, 1) })}>删除演员</Button></div></fieldset>)}
    <div><Button onClick={() => edit(s => {
      const actors = s.actors ??= [], path = Object.keys(s.paths ?? {})[0]
      actors.push({ id: uniqueId('actor', actors.map(a => a.id)), type: 'beacon', endTime: s.duration, ...(path ? { path } : {}) })
    })}>添加演员</Button></div></div></details>
}

function Transport({ view, duration }: { view: WorldViewV2; duration: number }) {
  const playback = getDirectorPlayback(view), state = useSyncExternalStore(playback.subscribe, playback.getState, playback.getState)
  return <div style={grid}><label className="sw-field"><span>时间轴 · {state.timeSec.toFixed(2)} / {duration} 秒</span>
    <input type="range" aria-label="时间轴（秒）" min={0} max={duration} step="any" value={state.timeSec} disabled={!state.ready} onChange={e => playback.seek(e.target.valueAsNumber)} />
  </label><div className="sw-actions"><Button disabled={!state.ready || state.status === 'playing'} onClick={playback.play}>播放预览</Button>
    <Button disabled={state.status !== 'playing'} onClick={playback.pause}>暂停</Button><Button disabled={state.status === 'stopped'} onClick={playback.stop}>停止</Button></div>
    {!state.ready && <small className="sw-muted">切换到 3D 沙盘或联动分屏可预览。</small>}</div>
}
function downloadScript(script: WorldKitDirectorScriptV1, view: WorldViewV2) {
  const data = serializeWorldKitDirectorJson(script, { centeredForView: view })
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json;charset=utf-8' }))
  const link = document.createElement('a')
  try {
    link.href = url; link.download = 'director-script.json'; link.hidden = true
    document.body.append(link); link.click()
  } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 0) }
}
export function DirectorPanel({ view, state, patchState }: DirectorSlotProps) {
  const [error, setError] = useState('')
  const gm = view.audience === 'gm', script = state?.script
  if (!gm && (!state?.publishToPlayer || !script)) return null
  function command(modify: (draft: DirectorExtensionState) => void) {
    if (!gm) return false
    let message = '', before: DirectorExtensionState | undefined, after: DirectorExtensionState | undefined
    const written = patchState<DirectorExtensionState>(current => {
      const draft: DirectorExtensionState = { showPaths: true, publishToPlayer: false, ...structuredClone(current) }
      before = current
      modify(draft)
      if (draft.script) {
        const result = validateWorldKitDirectorScript(draft.script)
        if (!result.ok) { message = result.errors[0]; throw new Error(message) }
      }
      after = draft
      return draft
    })
    const saved = written || (!!after && JSON.stringify(before) === JSON.stringify(after))
    setError(saved ? '' : message || '修改未保存，请核对当前剧本。')
    return saved
  }
  const edit: EditScript = update => command(s => { if (s.script) update(s.script) })
  const subtitle = script?.tracks?.find(cue => cue.type === 'title')
  return <section aria-label="导演分镜（WorldKit-Director v1）" style={grid}>
    {gm && <><div className="sw-actions"><Button onClick={() => command(s => { s.script = createPresetDirectorScript(view, 'flyover') })}>一键俯冲巡览</Button>
      <Button onClick={() => command(s => { s.script = createPresetDirectorScript(view, 'orbit-reveal') })}>环绕开场</Button></div>
      <label className="sw-check"><input type="checkbox" checked={state?.showPaths ?? true} onChange={e => { const checked = e.target.checked; command(s => { s.showPaths = checked }) }} />3D 显示航线预览</label>
      <label className="sw-check"><input type="checkbox" checked={state?.publishToPlayer ?? false} onChange={e => { const checked = e.target.checked; command(s => { s.publishToPlayer = checked }) }} />允许玩家查看剧本</label></>}
    {script && <>{gm ? <><Field label="标题" value={script.title} onEdit={text => edit(s => {
      s.title = text; const cue = openingTitle(s); cue.text = text; if (cue.titleText !== undefined) cue.titleText = text
    })} /><Field label="副标题" value={subtitle?.subText ?? subtitle?.subtitle ?? ''} onEdit={text => edit(s => { openingTitle(s).subText = text })} />
      <NumberField label="时长（秒）" min={0} value={script.duration} onEdit={n => n > 0 && edit(s => retime(s, n))} /></> : <strong>{script.title}</strong>}
      <Transport view={view} duration={script.duration} />
      <div><Button onClick={() => { try { downloadScript(script, view); setError('') } catch (e) { setError(String(e)) } }}>导出 Director JSON</Button></div>
      {gm ? <><ShotEditor script={script} edit={edit} /><PathEditor script={script} view={view} edit={edit} />
        <TrackEditor script={script} edit={edit} view={view} /><ActorEditor script={script} edit={edit} /></>
        : <ol>{script.shots?.map((shot, i) => <li key={shot.id ?? i}>{rigNames[shot.rig]} · {shot.start}–{shot.end} 秒</li>)}</ol>}</>}
    {error && <small role="alert">{error}</small>}
  </section>
}

// The viewport slot shares a small toolbar with other plugins. Its effect owns a sibling of
// the renderer canvas so the cinematic mask always covers just this pane, including split view.
function createCinemaOverlay(viewport: HTMLElement) {
  const element = (parent: HTMLElement, css: string) => {
    const child = viewport.ownerDocument.createElement('div')
    child.style.cssText = css
    parent.appendChild(child)
    return child
  }
  const text = (node: HTMLElement, value = '') => { if (node.textContent !== value) node.textContent = value }
  const root = element(viewport, 'position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:1;color:white;isolation:isolate;')
  root.dataset.directorOverlay = 'true'
  const shade = element(root, 'position:absolute;inset:0;background:radial-gradient(ellipse at center,transparent 38%,#000 112%);')
  const bar = 'position:absolute;left:0;right:0;background:#050608;'
  const top = element(root, bar + 'top:0;'), bottom = element(root, bar + 'bottom:0;')
  const titles = element(root, 'position:absolute;inset:0 6%;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;text-shadow:0 2px 12px #000;overflow-wrap:anywhere;')
  const heading = element(titles, 'font:600 clamp(1.45rem,4vw,3.8rem)/1.15 Georgia,"Songti SC",serif;letter-spacing:.09em;')
  const sub = element(titles, 'margin-top:.55em;font-size:clamp(.8rem,1.55vw,1.25rem);letter-spacing:.12em;')
  const subtitle = element(root, 'position:absolute;left:6%;right:6%;text-align:center;font-size:clamp(.9rem,1.8vw,1.45rem);text-shadow:0 1px 5px #000,0 2px 12px #000;')
  const fade = element(root, 'position:absolute;inset:0;')
  return {
    update(frame: DirectorFrame) {
      const height = `${Math.min(0.24, frame.letterbox) * 100}%`
      top.style.height = bottom.style.height = height
      shade.style.opacity = String(frame.vignette)
      titles.style.opacity = String(frame.title?.alpha ?? 0)
      text(heading, frame.title?.text); text(sub, frame.title?.subText); text(subtitle, frame.subtitle?.text)
      subtitle.style.opacity = String(frame.subtitle?.alpha ?? 0)
      subtitle.style.bottom = `calc(${height} + 1em)`
      fade.style.backgroundColor = frame.fade.color; fade.style.opacity = String(frame.fade.opacity)
    },
    dispose: () => root.remove(),
  }
}
export function DirectorViewport({ view, state }: Pick<DirectorSlotProps, 'view' | 'state'>) {
  const playback = getDirectorPlayback(view), transport = useSyncExternalStore(playback.subscribe, playback.getState, playback.getState)
  const active = !!state?.script && (view.audience === 'gm' || state.publishToPlayer) && transport.status !== 'stopped'
  const viewport = active ? playback.getViewport() : null
  const overlay = useRef<ReturnType<typeof createCinemaOverlay> | null>(null)
  useLayoutEffect(() => {
    if (!viewport) return
    const mounted = overlay.current = createCinemaOverlay(viewport)
    return () => { mounted.dispose(); overlay.current = null }
  }, [viewport])
  useLayoutEffect(() => { if (transport.frame) overlay.current?.update(transport.frame) }, [viewport, transport.frame])
  return null
}
