import { useEffect, useLayoutEffect, useState, type CSSProperties } from 'react'
import type { WorldViewV2 } from '@sceneweave/core'
import { walkthroughSchema, type WalkthroughState } from './model.js'
import { previewFor, resetExplored } from './preview.js'

interface PanelProps {
  view: WorldViewV2
  state: WalkthroughState | undefined
  setState(data: unknown): boolean
  setLocal3dActive?(active: boolean): void
}

const row: CSSProperties = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 4, minWidth: 0, maxWidth: '100%' }
const capsule: CSSProperties = { ...row, width: 'fit-content', boxSizing: 'border-box', maxHeight: 'min(13rem, 30dvh)',
  overflowY: 'auto', padding: '4px 6px', borderRadius: 15, border: '1px solid rgba(155,188,198,.3)',
  background: 'rgba(16,24,32,.91)', backdropFilter: 'blur(12px)', color: '#e1edef', fontSize: 12, lineHeight: 1.3 }
const button: CSSProperties = { padding: '4px 8px', minHeight: 28, minWidth: 0, maxWidth: '100%', borderRadius: 9,
  border: '1px solid transparent', background: 'transparent', color: 'inherit', font: 'inherit', cursor: 'pointer' }
const pressed: CSSProperties = { ...button, color: '#e7fcf5', background: '#244d48', border: '1px solid #54877b' }
const modes = [['free', '自由'], ['third', '3P 漫游'], ['first', '1P 漫游']] as const
const hint = 'WASD 移动 · 空格跳跃 · 拖拽转视角'

function Capsule({ view, state, setState, setLocal3dActive }: PanelProps) {
  const [local, setLocal] = useState<Partial<WalkthroughState>>()
  const channel = previewFor(view)
  useLayoutEffect(() => {
    channel.setLocal(local)
    setLocal3dActive?.(local?.fowEnabled === true || local?.cameraMode === 'first' || local?.cameraMode === 'third')
  }, [channel, local, setLocal3dActive])
  useEffect(() => () => {
    channel.setLocal(undefined)
    setLocal3dActive?.(false)
  }, [channel, setLocal3dActive])
  const settings = { ...walkthroughSchema.parse(state ?? {}), ...local }
  function change(patch: Partial<WalkthroughState>) {
    if (view.audience === 'gm' && setState({ ...settings, ...patch })) setLocal(undefined)
    else setLocal(previous => ({ ...previous, ...patch }))
  }
  return <div role="group" aria-label="漫游与战争迷雾" style={capsule}>
    <div role="group" aria-label="相机模式" style={{ ...row, gap: 1 }}>
      {modes.map(([mode, label]) => <button type="button" key={mode} aria-pressed={settings.cameraMode === mode}
        style={settings.cameraMode === mode ? pressed : button} onClick={() => change({ cameraMode: mode })}>{label}</button>)}
    </div>
    <button type="button" aria-pressed={settings.fowEnabled} style={settings.fowEnabled ? pressed : button}
      onClick={() => change({ fowEnabled: !settings.fowEnabled })}>3D 迷雾</button>
    {settings.fowEnabled && <div style={row}>
      <label style={{ ...row, gap: 3 }}>视野
        <input type="range" aria-label="视野半径" min={4} max={40} step={1} value={Math.min(40, settings.visionRadiusM)}
          style={{ width: 'clamp(40px, 7vw, 82px)', maxWidth: '100%', accentColor: '#89c4b4' }}
          onChange={event => change({ visionRadiusM: event.currentTarget.valueAsNumber })} />
        <output style={{ fontVariantNumeric: 'tabular-nums' }}>{settings.visionRadiusM} m</output>
      </label>
      <label style={{ ...row, gap: 2 }}><input type="checkbox" checked={settings.blockSight} style={{ accentColor: '#89c4b4' }}
        onChange={event => change({ blockSight: event.currentTarget.checked })} />墙体遮挡</label>
      <button type="button" style={button} onClick={() => resetExplored(view)}>重置探索</button>
    </div>}
    {settings.cameraMode !== 'free' && <span title={hint} style={{ flexBasis: '100%', minWidth: 0, paddingInline: 4,
      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: '#b3c5ca', fontSize: 11 }}>{hint}</span>}
  </div>
}

export function WalkthroughPanel(props: PanelProps) {
  const { sourceId, audience, floor } = props.view
  return <Capsule key={JSON.stringify([sourceId, audience, floor.id])} {...props} />
}
