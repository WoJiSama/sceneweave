import { useEffect, useRef, useState } from 'react'
import type { TokenVector } from '@sceneweave/core'

/** A drag previews its number and commits one command on release. Keyboard edits commit immediately. */
export function TokenSlider({ label, value, min, max, step = 1, unit = '', onCommit, onPreview }: {
  label: string; value: number; min: number; max: number; step?: number; unit?: string; onCommit(value: number): void; onPreview?(value: number): void
}) {
  const [shown, setShown] = useState(value)
  const dragging = useRef(false)
  useEffect(() => { setShown(value) }, [value])
  function commit(next: number) {
    if (!Number.isFinite(next)) { setShown(value); return }
    next = Math.min(max, Math.max(min, next))
    setShown(next)
    if (next !== value) onCommit(next); else onPreview?.(value)
  }
  return <div className="tk-slider">
    <label><span>{label}</span><input type="range" aria-label={label} min={unit === 'mm' && min < -10000 ? Math.min(-1200, value) : min}
      max={unit === 'mm' && max > 10000 ? Math.max(1200, value) : max} step={step} value={shown}
      onPointerDown={event => { dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId) }}
      onPointerUp={event => { dragging.current = false; commit(event.currentTarget.valueAsNumber) }}
      onPointerCancel={() => { dragging.current = false; setShown(value); onPreview?.(value) }}
      onChange={event => { const next = event.currentTarget.valueAsNumber; if (dragging.current) { setShown(next); onPreview?.(next) } else commit(next) }} /></label>
    <div><input key={shown} type="number" aria-label={label + '数值'} defaultValue={Number(shown.toFixed(2))} min={min} max={max} step={step}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
      onBlur={e => {
        const next = e.currentTarget.valueAsNumber
        const valid = Number.isFinite(next) ? Math.min(max, Math.max(min, next)) : value
        e.currentTarget.value = String(valid)
        commit(valid)
      }} />
      <small>{unit}</small></div>
  </div>
}

export function VectorControls({ names, value, min, max, unit, factor = 1, onCommit, onPreview }: {
  names: [string, string, string]; value: TokenVector; min: number; max: number; unit: string; factor?: number
  onCommit(value: TokenVector): void; onPreview?(value: TokenVector): void
}) {
  function change(axis: number, input: number): TokenVector {
    const updated: TokenVector = [...value]
    updated[axis] = input / factor
    return updated
  }
  return <>{names.map((name, i) => <TokenSlider key={name} label={name} unit={unit} min={min} max={max}
    value={Math.round(value[i] * factor)} onPreview={onPreview && (next => onPreview(change(i, next)))} onCommit={next => onCommit(change(i, next))} />)}</>
}

export function EditableName({ label, value, onCommit }: { label: string; value: string; onCommit(value: string): void }) {
  return <input key={value} className="tk-name" aria-label={label} title={label} defaultValue={value} maxLength={80}
    onFocus={event => event.currentTarget.select()} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }}
    onBlur={event => { const name = event.currentTarget.value.trim(); if (name && name !== value) onCommit(name); else event.currentTarget.value = value }} />
}
