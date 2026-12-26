import { Shuffle } from 'lucide-react'

export interface LinearPropPresetOption {
  id: string
  label: string
}

export interface LinearPropControlsProps {
  presets: readonly LinearPropPresetOption[]
  presetId: string
  spacingMm: number
  jitter: boolean
  onPresetChange: (id: string) => void
  onSpacingChange: (mm: number) => void
  onJitterChange: (enabled: boolean) => void
}

function formatMeters(mm: number): string {
  return (mm / 1000).toFixed(1) + ' m'
}

export function LinearPropControls(props: LinearPropControlsProps) {
  const { presets, presetId, spacingMm, jitter, onPresetChange, onSpacingChange, onJitterChange } = props
  const spacingReadout = formatMeters(spacingMm)

  return <div className="sw-ws-linear-prop" role="group" aria-label="沿线刷控制">
    <select aria-label="沿线物件预设" value={presetId}
      onChange={event => onPresetChange(event.currentTarget.value)}>
      {presets.map(preset => (
        <option key={preset.id} value={preset.id}>{preset.label}</option>
      ))}
    </select>
    <label className="sw-ws-linear-spacing">间距
      <input type="range" aria-label="间距" min={600} max={4000} step={100}
        value={spacingMm} aria-valuetext={spacingReadout}
        onChange={event => onSpacingChange(event.currentTarget.valueAsNumber)} />
      <span>{spacingReadout}</span>
    </label>
    <button type="button" className="sw-ws-button sw-ws-linear-jitter"
      aria-pressed={jitter} title="沿线放置时加入轻微位置与角度随机偏移"
      onClick={() => onJitterChange(!jitter)}>
      <Shuffle size={13} aria-hidden="true" />微随机
    </button>
  </div>
}
