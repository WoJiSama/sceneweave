import type { EnvironmentStrokeV2, Visuals3D } from '@sceneweave/core'
import { Eraser, Lamp, Wind, CloudFog } from 'lucide-react'

export type EnvironmentBrush = Omit<EnvironmentStrokeV2, 'pointsMm'>
export const initialEnvironmentBrush: EnvironmentBrush = {
  channel: 'fog', strength: 0.74, radiusMm: 1800, softness: 0.85, erase: false, visibility: 'public',
}
const tools = [
  ['fog', '局部雾', CloudFog], ['shelter', '挡风', Wind], ['light', '局部光照', Lamp],
] as const

const modules = { fog: 'air', light: 'light', shelter: 'wind' } as const
const labels = { air: '空气', light: '光照', wind: '风场' }

export function EnvironmentBrushPanel({ brush, active, onChange, done, settings, enable }: {
  brush: EnvironmentBrush
  settings?: Visuals3D
  enable: (module: typeof modules[keyof typeof modules]) => void
  active: boolean
  onChange: (next: EnvironmentBrush) => void
  done: () => void
}) {
  const change = (next: Partial<EnvironmentBrush>) => onChange({ ...brush, ...next })
  const module = modules[brush.channel]
  return <section className="sw-panel-section sw-visuals" aria-label="局部环境">
    <div className="sw-visuals-row">
      <h3>局部环境</h3>
      {active && <button type="button" className="sw-button" onClick={done}>结束绘制</button>}
    </div>
    <div className="sw-visuals-row">
      {tools.map(([channel, title, Icon]) => <button type="button" key={channel} className="sw-button"
        aria-pressed={active && channel === brush.channel} onClick={() => change({ channel, erase: false })}>
        <Icon size={13} />{title}
      </button>)}
    </div>
    {active && <>
      {settings?.[module]?.enabled === false && <div className="sw-visuals-row">
        <span className="sw-muted">笔画会保存，启用后可见。</span>
        <button type="button" className="sw-button" onClick={() => enable(module)}>启用{labels[module]}</button>
      </div>}
      <div className="sw-visuals-sliders">
        <label><span>半径</span><input type="range" aria-label="环境笔刷半径" min={250} max={10000} step={50}
          value={brush.radiusMm} onChange={e => change({ radiusMm: e.currentTarget.valueAsNumber })} />
          <span>{brush.radiusMm / 1000} m</span></label>
        {(['strength', 'softness'] as const).map(key => <label key={key}>
          <span>{key === 'strength' ? '强度' : '边缘柔和度'}</span>
          <input type="range" aria-label={key === 'strength' ? '环境笔刷强度' : '边缘柔和度'}
            min={key === 'strength' ? 1 : 0} max={100} value={Math.round(brush[key] * 100)}
            onChange={e => change({ [key]: e.currentTarget.valueAsNumber / 100 })} />
          <span>{Math.round(brush[key] * 100)}%</span>
        </label>)}
      </div>
      <div className="sw-visuals-row">
        <button type="button" className="sw-button" aria-pressed={brush.erase} onClick={() => change({ erase: !brush.erase })}>
          <Eraser size={14}/>擦除本项</button>
        <label><input type="checkbox" checked={brush.visibility === 'gm'}
          onChange={e => change({ visibility: e.currentTarget.checked ? 'gm' : 'public' })} />仅主持人</label>
      </div>
    </>}
    <p className="sw-muted">{active
      ? (brush.channel === 'shelter' ? '青色标出挡风范围，结束绘制后隐藏提示。' : '在平面图上拖动，分屏可同步预览。')
      + ' 同类重叠取较强值，强度 100% 可完全擦除。'
      : '选一种效果直接画到平面图上。每笔都能撤销。'}</p>
  </section>
}
