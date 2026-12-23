import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { createEscarpmentProfile, escarpmentCorridor, escarpmentMeshStations, isLayerLocked, validEscarpmentGuide, type EscarpmentV2, type PointMm } from '@sceneweave/core'
import { geologyForView } from '@sceneweave/terrain'
import { useHandleProjection, type ProjectionInput } from './handle-projection.js'
import { naturalCliffDraft, type BuildContext } from './spatial-creation.js'
import './direct-handles.css'
import './spatial-tools.css'

type Grip = 'offset' | 'overhang' | 'recess' | 'height' | number
type Drag = { id: number; origin: PointMm; point: PointMm; level: number; grip: Grip | 'create'; initial?: EscarpmentV2; draft?: EscarpmentV2 }

function offset(p: PointMm, n: PointMm, distance: number) {
  return { x: p.x + n.x * distance, y: p.y + n.y * distance }
}

function rounded(p: PointMm) {
  return { x: Math.round(p.x), y: Math.round(p.y) }
}

function moveGrip(cliff: EscarpmentV2, index: number, grip: Grip, delta: PointMm, height: number) {
  const profile = createEscarpmentProfile(cliff)
  if (typeof grip === 'number') {
    const vertex = cliff.guideMm[grip]
    const guideMm = cliff.guideMm.with(grip, rounded({ x: vertex.x + delta.x, y: vertex.y + delta.y }))
    const length = guideMm.reduce((sum, p, i) => i ? sum + Math.hypot(p.x - guideMm[i - 1].x, p.y - guideMm[i - 1].y) : sum, 0)
      + (cliff.closed ? Math.hypot(guideMm[0].x - guideMm.at(-1)!.x, guideMm[0].y - guideMm.at(-1)!.y) : 0)
    const scale = length / profile.lengthMm
    const stations = cliff.stations.map(s => ({ ...s, distanceMm: Math.min(Math.round(length) - (cliff.closed ? 1 : 0),
      Math.round(s.distanceMm * scale)) }))
    return { ...cliff, guideMm, stations }
  }
  const station = cliff.stations[index]
  const { outward } = profile.at(station.distanceMm)
  const push = Math.round(delta.x * outward.x + delta.y * outward.y)
  const next = { ...station }
  if (grip === 'offset') next.offsetMm = (station.offsetMm ?? 0) + push
  if (grip === 'overhang') next.overhangMm = (station.overhangMm ?? 0) + push
  if (grip === 'recess') next.recessMm = Math.max(0, (station.recessMm ?? 0) - push)
  if (grip === 'height') next.topElevationMm = Math.max(station.bottomElevationMm + 1, Math.min(1e6, station.topElevationMm + height))
  return { ...cliff, stations: cliff.stations.with(index, next) }
}

export default function EscarpmentHandles(props: BuildContext & ProjectionInput) {
  const { view, tool, onTool, runtime, store, apply } = props
  const projection = useHandleProjection(props)
  const host = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [preview, setPreview] = useState<EscarpmentV2>()
  const [invalid, setInvalid] = useState(false)
  const selected = view.escarpments?.find(item => item.id === tool.id)
  const drawing = tool.drawing === 'cliff'
  const locked = isLayerLocked(store.getSnapshot(), selected?.layerId)
  useEffect(() => {
    function cancel() {
      const id = drag.current?.id
      drag.current = null
      if (id !== undefined && host.current?.hasPointerCapture(id)) host.current.releasePointerCapture(id)
      setPreview(undefined)
    }
    function key(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || (!drag.current && !drawing)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      cancel()
      if (drawing) onTool({ section: 'escarpment' })
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', cancel)
    }
  }, [drawing, onTool])
  if (!projection || (!selected && !drawing)) return null
  const { width, height, project, unproject, verticalDelta } = projection
  const cliff = preview ?? selected
  const index = Math.min(tool.station ?? 0, (cliff?.stations.length ?? 1) - 1)
  function screen(e: PointerEvent) {
    const { left, top } = host.current!.getBoundingClientRect()
    return { x: e.clientX - left, y: e.clientY - top }
  }
  function start(e: PointerEvent, grip: Drag['grip'], level: number) {
    if (drag.current || e.button !== 0 || !e.isPrimary || locked) return
    const origin = screen(e)
    const hit = grip === 'create' && runtime?.engine.tracePointer(e.clientX, e.clientY)
    const placement = grip === 'create' && !hit && runtime?.engine.pickPlacement(e.clientX, e.clientY, { mode: 'ground' })
    const point = hit ? hit.pointMm : placement ? placement.positionMm : grip === 'height' ? { x: 0, y: 0 } : unproject(origin, level)
    if (!point) return
    const ground = grip === 'create' && !runtime ? geologyForView(view).groundAt(view.floor.id, point) : undefined
    const support = hit ? hit.pointMm.elevationMm : placement ? placement.worldElevationMm : ground ?? level
    e.preventDefault()
    e.stopPropagation()
    host.current?.setPointerCapture(e.pointerId)
    setInvalid(false)
    drag.current = { id: e.pointerId, origin, point: rounded(point), level: Math.round(support), grip, initial: selected }
  }
  function valid(item: EscarpmentV2) {
    return validEscarpmentGuide(item) && !!escarpmentCorridor(item)
  }
  function update(e: PointerEvent) {
    const active = drag.current
    if (!active || active.id !== e.pointerId) return
    const current = screen(e)
    if (Math.hypot(current.x - active.origin.x, current.y - active.origin.y) < 2) {
      active.draft = undefined
      setPreview(undefined)
      setInvalid(false)
      return
    }
    const point = unproject(current, active.level)
    if (active.grip === 'create') {
      if (point && Math.hypot(point.x - active.point.x, point.y - active.point.y) >= 500) {
        active.draft = naturalCliffDraft(props, [active.point, rounded(point)], active.level)
      } else active.draft = undefined
    } else if (active.initial) {
      const initial = active.initial
      const station = initial.stations[index]
      const profile = createEscarpmentProfile(initial)
      const sample = profile.at(station.distanceMm)
      const delta = point ? { x: point.x - active.point.x, y: point.y - active.point.y } : { x: 0, y: 0 }
      const height = active.grip === 'height'
        ? verticalDelta(offset(sample.pointMm, sample.outward, sample.offsetMm + sample.overhangMm), sample.topElevationMm, active.origin, current)
        : 0
      active.draft = moveGrip(initial, index, active.grip, delta, height)
    }
    if (active.draft && !valid(active.draft)) {
      setInvalid(true)
      setPreview(undefined)
    } else {
      setInvalid(false)
      setPreview(active.draft)
    }
  }
  function end(e: PointerEvent, commit = false) {
    const active = drag.current
    if (!active || active.id !== e.pointerId) return
    if (commit) update(e)
    drag.current = null
    if (host.current?.hasPointerCapture(e.pointerId)) host.current.releasePointerCapture(e.pointerId)
    setPreview(undefined)
    if (!commit || !active.draft || !valid(active.draft)) return
    const { id, ...values } = active.draft
    if (active.grip === 'create') {
      const added = apply(() => store.addEscarpment(values))
      if (added) onTool({ section: 'escarpment', id: added, station: 0 })
      else setInvalid(true)
    } else setInvalid(!apply(() => store.updateEscarpment(id, values)))
  }

  function nudge(e: KeyboardEvent, grip: Grip) {
    if (!selected || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    const step = e.shiftKey ? 1000 : 100
    const delta = { x: e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0,
      y: e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0 }
    const draft = moveGrip(selected, index, grip, delta, delta.x - delta.y)
    setInvalid(!valid(draft) || !apply(() => store.updateEscarpment(draft.id, draft)))
  }

  const grips: { anchor: PointMm; position: PointMm; level: number; kind: Grip; label: string; glyph: string }[] = []
  function add(point: PointMm, level: number, kind: Grip, label: string, glyph: string, x = 0, y = 0) {
    const anchor = project(point, level)
    if (!anchor || locked || drawing || anchor.x < 0 || anchor.y < 0 || anchor.x > width || anchor.y > height) return
    const position = { x: anchor.x + x, y: anchor.y + y }
    const border = 20
    position.x = Math.max(border, Math.min(width - border, position.x))
    position.y = Math.max(border, Math.min(height - border, position.y))
    for (let i = 0; i < 4 && grips.some(g => Math.hypot(g.position.x - position.x, g.position.y - position.y) < 36); i++) {
      position.x = Math.max(border, Math.min(width - border, position.x + (position.x > width / 2 ? -40 : 40)))
    }
    grips.push({ anchor, position, level, kind, label, glyph })
  }
  const lines: { points: string; dashed: boolean }[] = []
  if (cliff) {
    const profile = createEscarpmentProfile(cliff)
    const distances = escarpmentMeshStations(profile, cliff.stations)
    for (const top of [false, true]) {
      let points: string[] = []
      for (const distance of distances) {
        const s = profile.at(distance)
        const p = project(offset(s.pointMm, s.outward, s.offsetMm + (top ? s.overhangMm : 0)),
          top ? s.topElevationMm : s.bottomElevationMm)
        if (p) points.push(p.x + ',' + p.y)
        else {
          if (points.length > 1) lines.push({ points: points.join(' '), dashed: top })
          points = []
        }
      }
      if (points.length > 1) lines.push({ points: points.join(' '), dashed: top })
    }
    cliff.guideMm.forEach((point, i) => add(point, profile.at(profile.vertexDistancesMm[i]).bottomElevationMm,
      i, '移动崖线顶点 ' + (i + 1), '·'))
    const s = profile.at(cliff.stations[index].distanceMm)
    const top = offset(s.pointMm, s.outward, s.offsetMm + s.overhangMm)
    const middle = (s.topElevationMm + s.bottomElevationMm) / 2
    add(offset(s.pointMm, s.outward, s.offsetMm), s.bottomElevationMm, 'offset', '移动崖脚', '脚', -40, 40)
    add(top, s.topElevationMm, 'overhang', '调整悬挑量', '檐', 40, 40)
    add(offset(s.pointMm, s.outward, s.offsetMm + s.overhangMm / 2 - s.recessMm), middle, 'recess', '调整崖腰凹进', '腰', -40, -40)
    add(top, s.topElevationMm, 'height', '调整崖顶标高', '高', 40, -40)
  }
  return <div ref={host} className="sw-direct-handles sw-space-handles" data-drawing={drawing || undefined}
    aria-label={drawing ? '绘制崖线' : '调整立体崖壁'}
    onPointerDown={e => { if (drawing) start(e, 'create', view.floor.elevationMm) }}
    onPointerMove={update} onPointerUp={e => end(e, true)} onPointerCancel={e => end(e)} onLostPointerCapture={e => end(e)}>
    <svg width={width} height={height} className="sw-handle-guides" data-conflict={invalid || undefined}>
      {lines.map((line, i) => <polyline key={i} points={line.points} strokeDasharray={line.dashed ? '8 5' : undefined} />)}
      {grips.map(({ anchor, position, kind }) => <line key={kind} x1={anchor.x} y1={anchor.y} x2={position.x} y2={position.y} />)}
    </svg>
    {grips.map(({ position, kind, label, level, glyph }) => <button key={kind} type="button" className="sw-direct-handle"
      aria-label={label} title={label + ' · 方向键微调'} style={{ left: position.x, top: position.y }}
      onPointerDown={e => start(e, kind, level)} onKeyDown={e => nudge(e, kind)}>{glyph}</button>)}
  </div>
}
