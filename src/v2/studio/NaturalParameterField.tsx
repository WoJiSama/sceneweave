import { useId, useRef, useState } from 'react'

interface Props {
  label: string
  unit: '%' | '°' | '米' | '秒'
  min: number
  max: number
  step: number
  value: number
  onCommit: (value: number) => void
}

type Adjustment = { before: number; text?: string; cancelled?: boolean } & (
  { kind: 'pointer'; id: number } | { kind: 'keyboard' | 'number' }
)

function finiteValue(text: string | undefined, min: number, max: number): number | undefined {
  if (!text?.trim()) return
  const value = Number(text)
  if (Number.isFinite(value) && value >= min && value <= max) return value
}

const sliderSteps: Readonly<Record<string, number | undefined>> = {
  ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10,
}

export function NaturalParameterField({ label, unit, min, max, step, value, onCommit }: Props) {
  const sliderId = useId()
  const adjustment = useRef<Adjustment | null>(null)
  const [draft, setDraft] = useState<{ before: number; text: string }>()
  const shown = Number(value.toFixed(6))
  const text = draft?.before === value ? draft.text : String(shown)
  const position = finiteValue(text, min, max) ?? shown

  function adjust(text: string) {
    const current = adjustment.current
    if (!current || current.cancelled || current.before !== value) return
    current.text = text
    setDraft({ before: current.before, text })
  }

  function finish(kind: Adjustment['kind'], accepted: boolean, pointerId?: number) {
    const current = adjustment.current
    if (current?.kind !== kind || (current.kind === 'pointer' && pointerId !== undefined && current.id !== pointerId)) return
    adjustment.current = null
    setDraft(undefined)
    const next = finiteValue(current.text, min, max)
    if (accepted && !current.cancelled && current.before === value && next !== undefined && next !== shown) onCommit(next)
  }

  function snap(next: number): number {
    const bounded = Math.max(min, Math.min(max, next))
    return Number((min + Math.round((bounded - min) / step) * step).toFixed(6))
  }

  return <div className="sw-natural-parameter">
    <label htmlFor={sliderId}>{label}</label>
    <input id={sliderId} type="range" min={min} max={max} step="any" value={position} aria-valuetext={`${position}${unit}`}
      onPointerDown={event => {
        const current = adjustment.current
        if (event.button !== 0 || !event.isPrimary || current?.kind === 'pointer') return
        adjustment.current = { kind: 'pointer', id: event.pointerId, before: value,
          text: current?.before === value && !current.cancelled ? current.text : undefined }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerUp={event => finish('pointer', true, event.pointerId)}
      onPointerCancel={event => finish('pointer', false, event.pointerId)}
      onLostPointerCapture={event => finish('pointer', false, event.pointerId)}
      onKeyDown={event => {
        const key = event.key
        if (key === 'Escape' && adjustment.current) {
          adjustment.current.cancelled = true
          setDraft(undefined)
          event.preventDefault()
          event.stopPropagation()
          return
        }
        const steps = Object.hasOwn(sliderSteps, key) ? sliderSteps[key] : undefined
        if (steps === undefined && key !== 'Home' && key !== 'End') return
        event.preventDefault()
        adjustment.current ??= { kind: 'keyboard', before: value }
        if (adjustment.current.kind !== 'keyboard') return
        const previous = finiteValue(adjustment.current.text, min, max) ?? position
        const next = key === 'Home' ? min : key === 'End' ? max : snap(previous + steps! * step)
        adjust(String(next))
      }}
      onKeyUp={event => {
        if (Object.hasOwn(sliderSteps, event.key) || event.key === 'Home' || event.key === 'End') finish('keyboard', true)
      }}
      onBlur={() => {
        if (adjustment.current?.kind === 'pointer') {
          adjustment.current.cancelled = true
          setDraft(undefined)
        } else finish('keyboard', true)
      }}
      onChange={event => {
        const next = snap(event.currentTarget.valueAsNumber)
        if (adjustment.current) adjust(String(next))
        else if (next !== shown) onCommit(next)
      }} />
    <input type="number" inputMode="decimal" min={min} max={max} step="any" aria-label={`${label} 精确值`} value={text}
      onChange={event => {
        adjustment.current ??= { kind: 'number', before: value }
        adjust(event.currentTarget.value)
      }}
      onBlur={() => finish('number', true)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        } else if (event.key === 'Escape') {
          finish('number', false)
          event.currentTarget.blur()
        }
      }} />
  </div>
}
