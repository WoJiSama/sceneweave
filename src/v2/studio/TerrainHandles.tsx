import { ArrowUp, Maximize2, Mountain, Move } from 'lucide-react'
import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { FloorV2, PointMm, TerrainLandformEditV2, TerrainLandformV2 } from '@sceneweave/core'
import { beginTerrainLandformEdit, decodeHeightfieldRle, sampleHeightfieldMm, type TerrainStrokePreview } from '@sceneweave/terrain'
import { useHandleProjection, type HandleProjection, type ProjectionInput } from './handle-projection.js'
import './direct-handles.css'
import './terrain-handles.css'

export type TerrainHandlePreview = TerrainStrokePreview & { edit: TerrainLandformEditV2 }

interface Props extends ProjectionInput {
  floor: FloorV2
  selectedId?: string
  preview?: TerrainHandlePreview
  onSelect: (id: string) => void
  onPreview: (preview?: TerrainHandlePreview) => void
  onCommit: (edit: TerrainLandformEditV2) => void
}

type HandleKind = 'move' | 'radius' | 'height'

interface Gesture {
  id: number
  owner: HTMLDivElement
  kind: HandleKind
  stamp: TerrainLandformV2
  calculate: NonNullable<ReturnType<typeof beginTerrainLandformEdit>>
  projection: HandleProjection
  start: PointMm
  elevationMm: number
  moved: boolean
  latest?: PointMm
  frame?: number
}

function localPoint(owner: HTMLElement, event: Pick<PointerEvent, 'clientX' | 'clientY'>): PointMm {
  const { left, top } = owner.getBoundingClientRect()
  return { x: event.clientX - left, y: event.clientY - top }
}

function clearGesture(gesture: Gesture) {
  if (gesture.frame !== undefined) cancelAnimationFrame(gesture.frame)
  if (gesture.owner.hasPointerCapture(gesture.id)) gesture.owner.releasePointerCapture(gesture.id)
}

function calculateDrag(drag: Gesture, current: PointMm) {
  const { start, projection, elevationMm, stamp, kind } = drag
  if (!drag.moved && Math.hypot(start.x - current.x, start.y - current.y) < 3) return
  drag.moved = true
  const change = { centerMm: stamp.centerMm, radiusMm: stamp.radiusMm, verticalMm: 0 }
  if (kind === 'height') change.verticalMm = projection.verticalDelta(stamp.centerMm, elevationMm, start, current)
  else {
    const from = projection.unproject(start, elevationMm)
    const to = projection.unproject(current, elevationMm)
    if (!from || !to) return
    const { x, y } = stamp.centerMm
    if (kind === 'move') change.centerMm = { x: x + to.x - from.x, y: y + to.y - from.y }
    else change.radiusMm = stamp.radiusMm + Math.hypot(to.x - x, to.y - y) - Math.hypot(from.x - x, from.y - y)
  }
  return drag.calculate(change)
}

function inViewport(point: PointMm | null, projection: HandleProjection): point is PointMm {
  return !!point && point.x >= 0 && point.x <= projection.width && point.y >= 0 && point.y <= projection.height
}

const radialAngles = Array.from({ length: 36 }, (_, i) => i * Math.PI / 18)

export function TerrainHandles({ floor, editor, runtime, selectedId, preview, onSelect, onPreview, onCommit }: Props) {
  const projection = useHandleProjection({ editor, runtime })
  const host = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const emitPreview = useEffectEvent(onPreview)
  const [anchor, setAnchor] = useState<PointMm>()
  const heightfield = preview?.draft ?? floor.heightfield
  const samples = useMemo(() => heightfield && decodeHeightfieldRle(heightfield), [heightfield])
  const terrainY = (x: number, y: number) => floor.elevationMm + (heightfield && samples ? sampleHeightfieldMm(heightfield, x, y, samples) : 0)
  useLayoutEffect(() => {
    function cancel() {
      const active = gesture.current
      if (!active) return
      gesture.current = null
      clearGesture(active)
      emitPreview()
      setAnchor(undefined)
    }
    function key(event: globalThis.KeyboardEvent) {
      if (!gesture.current) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        cancel()
      } else if ((event.metaKey || event.ctrlKey) && ['z', 'y'].includes(event.key.toLowerCase())) cancel()
    }
    window.addEventListener('blur', cancel)
    window.addEventListener('keydown', key, true)
    document.addEventListener('visibilitychange', cancel)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('keydown', key, true)
      document.removeEventListener('visibilitychange', cancel)
      cancel()
    }
  }, [floor.id, floor.heightfield, runtime])

  if (!projection || !floor.terrainLandforms?.length || !floor.heightfield) return null
  const selected = floor.terrainLandforms.find(stamp => stamp.id === selectedId)
  const active = preview && selected && preview.edit.id === selected.id ? { ...preview.edit.landform, id: selected.id } : selected
  const ringWorld = active ? radialAngles.map(angle => ({
    x: active.centerMm.x + Math.cos(angle) * active.radiusMm,
    y: active.centerMm.y + Math.sin(angle) * active.radiusMm,
  })) : []
  const ring = ringWorld.map(p => projection.project(p, terrainY(p.x, p.y)))
  const ringPath = ring.every(point => point !== null) ? ring.map(({ x, y }) => x + ',' + y).join(' ') : undefined
  const verticalGround = active ? terrainY(active.centerMm.x, active.centerMm.y) : 0
  const verticalPin = active && projection.project(active.centerMm, verticalGround)
  const verticalTip = active && projection.project(active.centerMm, verticalGround + Math.min(1700, Math.max(700, active.radiusMm * .30)))
  const heightCursor = verticalPin && verticalTip
    ? (Math.hypot(verticalPin.x - verticalTip.x, verticalPin.y - verticalTip.y) < 38
      ? { x: verticalPin.x, y: verticalPin.y - 42 } : verticalTip) : null
  const clearRingIndex = ring.findIndex(point => inViewport(point, projection)
    && (!verticalPin || Math.hypot(point.x - verticalPin.x, point.y - verticalPin.y) >= 38)
    && (!heightCursor || Math.hypot(point.x - heightCursor.x, point.y - heightCursor.y) >= 38))
  const ringStart = clearRingIndex < 0 ? ring.findIndex(point => inViewport(point, projection)) : clearRingIndex
  const radiusPin = ring[ringStart]
  // Keep the radius grip reachable when the entire ring fits behind the center grip.
  const radiusCursor = radiusPin && verticalPin && clearRingIndex < 0
    ? { x: verticalPin.x + (verticalPin.x < projection.width / 2 ? 42 : -42), y: verticalPin.y }
    : radiusPin

  function begin(event: PointerEvent<HTMLElement | SVGElement>, stamp: TerrainLandformV2, kind: HandleKind, elevationMm: number) {
    const owner = host.current
    if (!projection || !owner || !event.isPrimary || event.button !== 0 || gesture.current) return
    const calculate = beginTerrainLandformEdit(floor, stamp)
    if (!calculate) return
    event.stopPropagation()
    event.preventDefault()
    owner.setPointerCapture(event.pointerId)
    gesture.current = { id: event.pointerId, owner, kind, stamp, projection, elevationMm, start: localPoint(owner, event), calculate, moved: false }
    onSelect(stamp.id)
  }

  function update(event: PointerEvent<HTMLDivElement>) {
    const drag = gesture.current
    if (!drag || drag.id !== event.pointerId) return
    event.stopPropagation()
    drag.latest = localPoint(drag.owner, event)
    if (drag.frame !== undefined) return
    drag.frame = requestAnimationFrame(() => {
      drag.frame = undefined
      if (gesture.current !== drag || !drag.latest) return
      const edit = calculateDrag(drag, drag.latest)
      if (edit) {
        onPreview({ draft: edit.heightfield, pointMm: edit.landform.centerMm, startMm: drag.stamp.centerMm, edit })
        setAnchor(drag.latest)
      } else {
        onPreview()
        setAnchor(undefined)
      }
    })
  }

  function end(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const drag = gesture.current
    if (!drag || drag.id !== event.pointerId) return
    event.stopPropagation()
    gesture.current = null
    clearGesture(drag)
    setAnchor(undefined)
    onPreview()
    const edit = commit ? calculateDrag(drag, localPoint(drag.owner, event)) : undefined
    if (edit) onCommit(edit)
  }

  function action(event: KeyboardEvent<HTMLButtonElement>, stamp: TerrainLandformV2, kind: HandleKind) {
    const dir = ({ ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[event.key]
    if (!dir || (kind !== 'move' && dir[1] === 0)) return
    event.stopPropagation()
    event.preventDefault()
    const step = event.shiftKey ? 1000 : 100
    const { centerMm, radiusMm } = stamp
    const edit = beginTerrainLandformEdit(floor, stamp)?.({
      centerMm: kind === 'move' ? { x: centerMm.x + dir[0] * step, y: centerMm.y + dir[1] * step } : centerMm,
      radiusMm: radiusMm + (kind === 'radius' ? -dir[1] * step : 0),
      verticalMm: kind === 'height' ? -dir[1] * step : 0,
    })
    if (edit) onCommit(edit)
  }

  const metres = (mm: number) => (mm / 1000).toFixed(2) + ' 米'
  const description = active && `半径 ${metres(active.radiusMm)} · ${active.kind === 'hill'
    ? '丘高 ' + metres(active.heightMm) : '标高 ' + metres(floor.elevationMm + active.targetElevationMm)}`
  return <div ref={host} className="sw-direct-handles sw-terrain-handles" role="group"
    aria-label={runtime ? '沙盘地形操控' : '平面地形操控'} onPointerMove={update} onPointerUp={event => end(event, true)}
    onPointerCancel={event => end(event, false)} onLostPointerCapture={event => end(event, false)}>
    {active && selected && <svg className="sw-handle-guides sw-terrain-handle-guide" width={projection.width} height={projection.height} aria-hidden>
      {ringPath && <g>
        <polygon points={ringPath} />
        <polygon points={ringPath} className="sw-handle-grab sw-terrain-radius-grab"
          onPointerDown={event => {
            const p = localPoint(host.current!, event)
            const nearest = ring.reduce((best, cursor, index) => cursor && Math.hypot(cursor.x - p.x, cursor.y - p.y)
              < Math.hypot(ring[best]!.x - p.x, ring[best]!.y - p.y) ? index : best, 0)
            const ringPoint = ringWorld[nearest]
            begin(event, selected, 'radius', terrainY(ringPoint.x, ringPoint.y))
          }} />
      </g>}
      {verticalPin && heightCursor && <line x1={verticalPin.x} y1={verticalPin.y} x2={heightCursor.x} y2={heightCursor.y} />}
      {radiusPin && radiusCursor && radiusCursor !== radiusPin &&
        <line x1={radiusPin.x} y1={radiusPin.y} x2={radiusCursor.x} y2={radiusCursor.y} />}
    </svg>}
    {floor.terrainLandforms.map(stamp => {
      const shown = stamp.id === active?.id ? active : stamp
      const elevation = terrainY(shown.centerMm.x, shown.centerMm.y)
      const point = projection.project(shown.centerMm, elevation)
      if (!inViewport(point, projection)) return null
      const name = stamp.kind === 'hill' ? '山丘' : '台地'
      return <button type="button" key={stamp.id} className="sw-direct-handle" data-kind="move" data-terrain-handle="center"
        data-landform-id={stamp.id} aria-label={name + '中心'} title={name + '中心，可拖动'} aria-pressed={stamp.id === selectedId}
        style={{ left: point.x, top: point.y }} onPointerDown={event => begin(event, stamp, 'move', elevation)}
        onClick={() => onSelect(stamp.id)} onKeyDown={event => action(event, stamp, 'move')}>
        {stamp.id === selectedId ? <Move size={18} aria-hidden /> : <Mountain size={18} aria-hidden />}
      </button>
    })}
    {selected && radiusCursor && <button type="button" className="sw-direct-handle" data-kind="radius" data-terrain-handle="radius"
      style={{ left: radiusCursor.x, top: radiusCursor.y }} aria-label="调整地形半径" title="调整地形半径"
      onPointerDown={event => begin(event, selected, 'radius', terrainY(ringWorld[ringStart].x, ringWorld[ringStart].y))}
      onKeyDown={event => action(event, selected, 'radius')}><Maximize2 size={18} aria-hidden /></button>}
    {selected && inViewport(heightCursor, projection) && <button type="button" className="sw-direct-handle" data-kind="height" data-terrain-handle="height"
      style={{ left: heightCursor.x, top: heightCursor.y }} aria-label="调整地形高度" title="调整地形高度"
      onPointerDown={event => begin(event, selected, 'height', verticalGround)}
      onKeyDown={event => action(event, selected, 'height')}><ArrowUp size={18} aria-hidden /></button>}
    {anchor && description && <output className="sw-handle-value" style={{
      left: Math.min(projection.width - 94, Math.max(94, anchor.x)), top: Math.max(8, anchor.y - 56),
    }}>{description}</output>}
  </div>
}
