import { useId, useLayoutEffect, useRef, useState } from 'react'
import { mapLengthFromMm, mapLengthToMm, type MapLengthUnit, type TacticalGridV2 } from '@sceneweave/core'
import { notifyToast } from '../feedback.js'

export const UNIT_LABELS: Readonly<Record<MapLengthUnit, string>> = {
  m: '米',
  ft: '英尺',
  cell: '格',
}

export function formatLengthMm(mm: number, unit: MapLengthUnit, gridSizeMm: number, digits = 3): string {
  if (!Number.isFinite(mm)) return '0'
  return String(Number(mapLengthFromMm(mm, unit, gridSizeMm).toFixed(digits)))
}

export function parseLengthInputMm(raw: string, unit: MapLengthUnit, gridSizeMm: number): number | null {
  const normalized = raw.trim().replaceAll(',', '')
  if (!normalized) return null
  const num = Number(normalized)
  if (!Number.isFinite(num)) return null
  try {
    return mapLengthToMm(num, unit, gridSizeMm)
  } catch {
    return null
  }
}

export interface LengthFieldProps {
  label: string
  valueMm: number
  minMm?: number
  maxMm?: number
  stepMm?: number
  grid: TacticalGridV2
  disabled?: boolean
  onCommit: (mm: number) => void
  id?: string
  hint?: string
  digits?: number
  allowEmpty?: boolean
  placeholder?: string
}

export function LengthField({
  label,
  valueMm,
  minMm,
  maxMm,
  stepMm,
  grid,
  disabled,
  onCommit,
  id,
  hint,
  digits = 3,
  placeholder,
}: LengthFieldProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const inputRef = useRef<HTMLInputElement>(null)
  const unit = grid.unit
  const unitLabel = UNIT_LABELS[unit]
  const formatted = formatLengthMm(valueMm, unit, grid.sizeMm, digits)
  const [draft, setDraft] = useState(formatted)
  const [invalid, setInvalid] = useState(false)

  useLayoutEffect(() => {
    if (inputRef.current !== document.activeElement) {
      setDraft(formatted)
      setInvalid(false)
    }
  }, [formatted])

  const stepUnit = stepMm !== undefined
    ? Number(mapLengthFromMm(stepMm, unit, grid.sizeMm).toFixed(digits)) || 'any'
    : 'any'

  function reportRangeError() {
    const parts: string[] = []
    if (minMm !== undefined && maxMm !== undefined) {
      parts.push(`有效范围：${formatLengthMm(minMm, unit, grid.sizeMm, digits)} ~ ${formatLengthMm(maxMm, unit, grid.sizeMm, digits)} ${unitLabel}`)
    } else if (minMm !== undefined) {
      parts.push(`最小值为 ${formatLengthMm(minMm, unit, grid.sizeMm, digits)} ${unitLabel}`)
    } else if (maxMm !== undefined) {
      parts.push(`最大值为 ${formatLengthMm(maxMm, unit, grid.sizeMm, digits)} ${unitLabel}`)
    } else {
      parts.push(`请输入有效数值（单位：${unitLabel}）`)
    }
    setInvalid(true)
    setDraft(formatted)
    notifyToast(`「${label}」输入无效或超出范围`, {
      suggestion: `${parts.join('，')}，已恢复为 ${formatted} ${unitLabel}。`,
      tone: 'warning',
    })
  }

  function commitValue(raw: string) {
    if (raw.trim() === formatted.trim()) {
      setInvalid(false)
      return
    }
    const mm = parseLengthInputMm(raw, unit, grid.sizeMm)
    if (mm === null) {
      reportRangeError()
      return
    }
    if ((minMm !== undefined && mm < minMm) || (maxMm !== undefined && mm > maxMm)) {
      reportRangeError()
      return
    }
    setInvalid(false)
    setDraft(formatLengthMm(mm, unit, grid.sizeMm, digits))
    if (mm !== valueMm) onCommit(mm)
  }

  return (
    <label className="sw-length-field" htmlFor={inputId}>
      <span>{label}</span>
      <span className="sw-length-input-wrap" data-has-unit="true" data-invalid={invalid ? 'true' : 'false'}>
        <input
          ref={inputRef}
          id={inputId}
          type="number"
          inputMode="decimal"
          step={stepUnit}
          value={draft}
          placeholder={placeholder}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          onChange={event => {
            setDraft(event.currentTarget.value)
            if (invalid) setInvalid(false)
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') {
              setDraft(formatted)
              setInvalid(false)
              event.currentTarget.blur()
            } else if (event.key === 'Enter') {
              event.currentTarget.blur()
            }
          }}
          onBlur={event => commitValue(event.currentTarget.value)}
        />
        <span className="sw-length-unit" aria-hidden="true">{unitLabel}</span>
      </span>
      {hint && <small className="sw-length-hint">{hint}</small>}
    </label>
  )
}

export interface NumberFieldProps {
  label: string
  value: number | undefined
  min?: number
  max?: number
  step?: number
  unit?: string
  integer?: boolean
  disabled?: boolean
  allowEmpty?: boolean
  placeholder?: string
  onCommit: (value: number) => void
  onClear?: () => void
  id?: string
  hint?: string
  digits?: number
}

export function NumberField({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  integer = false,
  disabled,
  allowEmpty = false,
  placeholder,
  onCommit,
  onClear,
  id,
  hint,
  digits = 2,
}: NumberFieldProps) {
  const generatedId = useId()
  const inputId = id ?? generatedId
  const inputRef = useRef<HTMLInputElement>(null)
  const formatted = value === undefined || !Number.isFinite(value)
    ? ''
    : String(integer ? Math.round(value) : Number(value.toFixed(digits)))
  const [draft, setDraft] = useState(formatted)
  const [invalid, setInvalid] = useState(false)

  useLayoutEffect(() => {
    if (inputRef.current !== document.activeElement) {
      setDraft(formatted)
      setInvalid(false)
    }
  }, [formatted])

  function reportError() {
    const suffix = unit ? ` ${unit}` : ''
    let suggestion = '请输入有效数值'
    if (min !== undefined && max !== undefined) {
      suggestion = `有效范围：${min} ~ ${max}${suffix}`
    } else if (min !== undefined) {
      suggestion = `最小值为 ${min}${suffix}`
    } else if (max !== undefined) {
      suggestion = `最大值为 ${max}${suffix}`
    }
    if (integer) suggestion += '（整数）'
    setInvalid(true)
    setDraft(formatted)
    notifyToast(`「${label}」输入无效或超出范围`, {
      suggestion: `${suggestion}${formatted ? `，已恢复为 ${formatted}${suffix}。` : '。'}`,
      tone: 'warning',
    })
  }

  function commitValue(raw: string) {
    const trimmed = raw.trim().replaceAll(',', '')
    if (trimmed === formatted) {
      setInvalid(false)
      return
    }
    if (!trimmed) {
      if (allowEmpty && onClear) {
        setInvalid(false)
        onClear()
        return
      }
      reportError()
      return
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) {
      reportError()
      return
    }
    const next = integer ? Math.round(parsed) : parsed
    if ((min !== undefined && next < min) || (max !== undefined && next > max)) {
      reportError()
      return
    }
    setInvalid(false)
    setDraft(String(integer ? next : Number(next.toFixed(digits))))
    if (next !== value) onCommit(next)
  }

  return (
    <label className="sw-length-field" htmlFor={inputId}>
      <span>{label}</span>
      <span className="sw-length-input-wrap" data-has-unit={unit ? 'true' : 'false'} data-invalid={invalid ? 'true' : 'false'}>
        <input
          ref={inputRef}
          id={inputId}
          type="number"
          inputMode={integer ? 'numeric' : 'decimal'}
          step={step}
          value={draft}
          placeholder={placeholder}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          onChange={event => {
            setDraft(event.currentTarget.value)
            if (invalid) setInvalid(false)
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') {
              setDraft(formatted)
              setInvalid(false)
              event.currentTarget.blur()
            } else if (event.key === 'Enter') {
              event.currentTarget.blur()
            }
          }}
          onBlur={event => commitValue(event.currentTarget.value)}
        />
        {unit && <span className="sw-length-unit" aria-hidden="true">{unit}</span>}
      </span>
      {hint && <small className="sw-length-hint">{hint}</small>}
    </label>
  )
}
