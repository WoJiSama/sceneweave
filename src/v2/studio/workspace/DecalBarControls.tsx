import { Eye, EyeOff, RotateCw } from 'lucide-react'
import type { DecalKind, Visibility } from '@sceneweave/core'

export interface DecalBarControlsProps {
  presets: readonly { kind: DecalKind; label: string }[]
  kind: DecalKind
  sizeScale: number // 0.5..2.0
  opacity: number // 0.2..1.0
  rotationDeg: number
  visibility: Visibility
  onKindChange: (kind: DecalKind) => void
  onSizeScaleChange: (scale: number) => void
  onOpacityChange: (opacity: number) => void
  onRotate: () => void
  onVisibilityChange: (visibility: Visibility) => void
}

function normalizeDeg(deg: number): number {
  return Math.round(((deg % 360) + 360) % 360)
}

export function DecalBarControls(props: DecalBarControlsProps) {
  const {
    presets,
    kind,
    sizeScale,
    opacity,
    rotationDeg,
    visibility,
    onKindChange,
    onSizeScaleChange,
    onOpacityChange,
    onRotate,
    onVisibilityChange,
  } = props

  const sizeReadout = `${sizeScale.toFixed(1)}×`
  const opacityReadout = `${Math.round(opacity * 100)}%`
  const angle = normalizeDeg(rotationDeg)
  const isGm = visibility === 'gm'

  return (
    <div className="sw-ws-decal" role="group" aria-label="故事贴花控制"
      style={{ display: 'flex', flexWrap: 'nowrap', alignItems: 'center', gap: 4, fontSize: 12, whiteSpace: 'nowrap' }}>
      <select
        aria-label="贴花种类"
        value={kind}
        style={{
          minWidth: 0,
          minHeight: 26,
          maxWidth: '8.5rem',
          border: '1px solid var(--sw-line)',
          borderRadius: 8,
          background: 'var(--sw-panel)',
          color: 'var(--sw-text)',
          padding: '2px 5px',
          font: 'inherit',
        }}
        onChange={event => onKindChange(event.currentTarget.value as DecalKind)}
      >
        {presets.map(preset => (
          <option key={preset.kind} value={preset.kind}>{preset.label}</option>
        ))}
      </select>
      <label className="sw-ws-decal-slider" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
        尺寸
        <input
          type="range"
          aria-label="贴花尺寸"
          min={0.5}
          max={2.0}
          step={0.1}
          value={sizeScale}
          aria-valuetext={sizeReadout}
          style={{ accentColor: 'var(--sw-gold)', width: 44, padding: 0, minHeight: 24 }}
          onChange={event => onSizeScaleChange(event.currentTarget.valueAsNumber)}
        />
        <span style={{ minWidth: '3.2ch', color: 'var(--sw-muted)' }}>{sizeReadout}</span>
      </label>
      <label className="sw-ws-decal-slider" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
        浓淡
        <input
          type="range"
          aria-label="贴花透明度"
          min={0.2}
          max={1.0}
          step={0.05}
          value={opacity}
          aria-valuetext={opacityReadout}
          style={{ accentColor: 'var(--sw-gold)', width: 44, padding: 0, minHeight: 24 }}
          onChange={event => onOpacityChange(event.currentTarget.valueAsNumber)}
        />
        <span style={{ minWidth: '3.6ch', color: 'var(--sw-muted)' }}>{opacityReadout}</span>
      </label>
      <button
        type="button"
        className="sw-ws-button"
        aria-label="旋转 45°"
        title="顺时针旋转 45°"
        style={{ minHeight: 26, padding: '3px 6px', borderColor: 'var(--sw-line)' }}
        onClick={onRotate}
      >
        <RotateCw size={13} aria-hidden="true" />
        <span>{angle}°</span>
      </button>
      <button
        type="button"
        className="sw-ws-button"
        aria-pressed={isGm}
        aria-label={isGm ? '仅主持人可见' : '公开可见'}
        title={isGm ? '当前仅GM可见，点击改为公开' : '当前公开可见，点击改为仅GM可见'}
        style={{ minHeight: 26, padding: '3px 6px', borderColor: 'var(--sw-line)' }}
        onClick={() => onVisibilityChange(isGm ? 'public' : 'gm')}
      >
        {isGm ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
        <span>{isGm ? '仅GM' : '公开'}</span>
      </button>
    </div>
  )
}
