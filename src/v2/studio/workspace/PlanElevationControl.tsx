import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowDownToLine, ChevronDown, Layers2, LockKeyhole, Mountain, RotateCcw } from 'lucide-react'
import { getTacticalGrid, mapLengthToMm, type Id, type PlanViewSliceConfig, type ResolvedPlanViewSlice } from '@sceneweave/core'
import { formatLength } from '../MapUnits.js'
import { planElevationRange, snapPlanElevation, stepPlanElevation } from './plan-elevation-scale.js'
import './plan-elevation.css'

interface PlanElevationControlProps {
  slice: ResolvedPlanViewSlice
  onChange: (config: PlanViewSliceConfig) => void
  onOpen: () => void
}

const belowModes = [['depth-fade', '含下层背景'], ['none', '仅当前层']] as const
const aboveCues = [['none', '隐藏'], ['shadow', '柔和阴影'], ['outline', '阴影 + 轮廓']] as const
const elevationKeys = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 } as const

export function PlanElevationControl({ slice, onChange, onOpen }: PlanElevationControlProps) {
  const [expanded, setExpanded] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const control = useRef<HTMLDivElement>(null)
  const id = useId()
  const { config, scene, elevationMm } = slice
  const grid = getTacticalGrid(scene.floors[0] ?? {})
  const unit = grid.unit === 'ft' ? 'ft' : 'm'
  const height = formatLength(elevationMm, unit, grid.sizeMm)
  const automatic = config.elevationMm === 'auto'

  useEffect(() => {
    if (!expanded) return
    const outside = (event: PointerEvent) => {
      if (!control.current?.contains(event.target as Node)) setExpanded(false)
    }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [expanded])

  return <div ref={control} className="sw-plan-elevation" onKeyDown={event => {
    if (event.key !== 'Escape' || !expanded) return
    event.stopPropagation()
    setExpanded(false)
    toggle.current?.focus()
  }}>
    <button ref={toggle} type="button" className="sw-ws-button sw-plan-elevation-toggle"
      aria-label="俯视高度" aria-expanded={expanded} aria-controls={id} title={`俯视高度 ${height} ${unit}`}
      onClick={() => {
        if (!expanded) onOpen()
        setExpanded(!expanded)
      }}>
      <Mountain size={15} aria-hidden="true" />
      <span>俯视</span>
      <strong>{automatic ? '自动' : `${height} ${unit}`}</strong>
      <ChevronDown size={13} aria-hidden="true" />
    </button>
    <div id={id} hidden={!expanded} className="sw-plan-elevation-panel" role="group" aria-label="俯视高度设置">
      {expanded && <>
        <PlanElevationRuler slice={slice} unit={unit} height={height} onChange={onChange} gridSizeMm={grid.sizeMm} />
        <fieldset>
          <legend>下方背景</legend>
          <div className="sw-plan-elevation-options">
            {belowModes.map(([mode, label]) => <button key={mode} type="button"
              aria-pressed={config.belowMode === mode} onClick={() => onChange({ ...config, belowMode: mode })}>{label}</button>)}
          </div>
        </fieldset>
        {scene.audience === 'gm' && <fieldset disabled={config.belowMode === 'none'}>
          <legend>上方提示</legend>
          <div className="sw-plan-elevation-options">
            {aboveCues.map(([cue, label]) => <button key={cue} type="button"
              aria-pressed={config.aboveCue === cue} onClick={() => onChange({ ...config, aboveCue: cue })}>{label}</button>)}
          </div>
        </fieldset>}
      </>}
    </div>
  </div>
}

function PlanElevationRuler({ slice, unit, height, onChange, gridSizeMm }: Omit<PlanElevationControlProps, 'onOpen'> & {
  unit: 'm' | 'ft'; height: string; gridSizeMm: number
}) {
  const { config, elevationMm, landmarks } = slice
  const [draft, setDraft] = useState<string | null>(null)
  const [dragRange, setDragRange] = useState<ReturnType<typeof planElevationRange>>()
  const range = dragRange ?? planElevationRange(slice)
  const span = range.max - range.min
  const setElevation = (next: number | 'auto') => {
    if (next !== config.elevationMm) onChange({ ...config, elevationMm: next })
  }

  function step(event: KeyboardEvent<HTMLInputElement>) {
    const { key } = event
    if (key === 'Home' || key === 'End') {
      event.preventDefault()
      setElevation(key === 'Home' ? range.min : range.max)
      return
    }
    const direction = elevationKeys[key as keyof typeof elevationKeys]
    if (!direction) return
    event.preventDefault()
    const increment = Math.max(1, Math.round(span / 100))
    const next = Math.min(range.max, Math.max(range.min, elevationMm + direction * increment))
    setElevation(stepPlanElevation(elevationMm, next, landmarks))
  }

  return <div className="sw-plan-elevation-scale">
    <div className="sw-plan-elevation-heading">
      <label className="sw-plan-elevation-follow">
        <input type="checkbox" checked={config.elevationMm === 'auto'}
          onChange={event => setElevation(event.currentTarget.checked ? 'auto' : elevationMm)} />自动跟随楼层
      </label>
      <label className="sw-plan-elevation-input">
        <input type="number" inputMode="decimal" step="any" aria-label={`俯视高度（${unit}）`} value={draft ?? height}
          onChange={event => setDraft(event.currentTarget.value)}
          onBlur={event => {
            const value = event.currentTarget.valueAsNumber
            setDraft(null)
            if (draft === null || !Number.isFinite(value)) return
            try {
              const mm = mapLengthToMm(value, unit)
              setElevation(mm)
            } catch (error) {
              if (!(error instanceof RangeError)) throw error
            }
          }}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault()
              event.currentTarget.blur()
            } else if (event.key === 'Escape' && draft !== null) {
              event.stopPropagation()
              setDraft(null)
            }
          }} />
        <span>{unit}</span>
      </label>
    </div>
    <div className="sw-plan-elevation-ruler">
      <input type="range" min={range.min} max={range.max} step={1} value={elevationMm}
        aria-label="俯视高度滑尺" aria-valuetext={`${height} ${unit}`}
        onPointerDown={() => setDragRange(range)} onPointerUp={() => setDragRange(undefined)}
        onPointerCancel={() => setDragRange(undefined)} onLostPointerCapture={() => setDragRange(undefined)}
        onKeyDown={step} onChange={event => {
          const input = event.currentTarget
          const tolerance = span * 5 / Math.max(1, input.clientWidth - 16)
          setElevation(snapPlanElevation(input.valueAsNumber, landmarks, tolerance))
        }} />
      <div className="sw-plan-elevation-ticks" aria-hidden="true">
        {landmarks.map(({ elevationMm: e, kind }) => <span key={e} data-kind={kind} style={{
          insetInlineStart: `${(e - range.min) * 100 / span}%`,
        }} />)}
      </div>
    </div>
    <div className="sw-plan-elevation-marks" role="group" aria-label="高度刻度">
      {landmarks.map(({ elevationMm: e, label, kind }) => {
        const level = `${formatLength(e, unit, gridSizeMm)} ${unit}`
        return <button key={e} type="button" data-kind={kind} title={`${label} · ${level}`}
          aria-pressed={config.elevationMm === e} onClick={() => setElevation(e)}>
          <span>{label}</span><strong>{level}</strong>
        </button>
      })}
    </div>
  </div>
}

export function PlanElevationNotice({ slice, onChange, onFloorChange }: {
  slice?: ResolvedPlanViewSlice
  onChange?: (config: PlanViewSliceConfig) => void
  onFloorChange?: (id: Id) => void
}) {
  if (!slice || (!slice.readOnly && !slice.hasUpperSolids)) return null
  const { displayFloorId, config, readOnly, activeFloorAboveView } = slice
  const text = !displayFloorId ? '此高度下没有可见楼层。'
    : activeFloorAboveView ? '编辑楼层位于俯视高度上方，当前为只读观察。'
      : readOnly ? '俯视高度超出建造空间净空，当前为只读观察。'
        : '上层正在遮挡编辑楼层，覆盖处不可编辑。'
  const Icon = readOnly ? LockKeyhole : Layers2
  return <div className="sw-plan-elevation-notice" data-readonly={readOnly}>
    <Icon size={15} aria-hidden="true" />
    <span role="status">{text}</span>
    <div className="sw-plan-elevation-notice-actions">
      {onChange && config.elevationMm !== 'auto' && <button type="button" className="sw-ws-button"
        onClick={() => onChange({ ...config, elevationMm: 'auto' })}>
        <RotateCcw size={13} aria-hidden="true" />恢复自动高度
      </button>}
      {onFloorChange && activeFloorAboveView && displayFloorId && <button type="button" className="sw-ws-button"
        onClick={() => onFloorChange(displayFloorId)}>
        <ArrowDownToLine size={13} aria-hidden="true" />切到下方可见层
      </button>}
    </div>
  </div>
}
