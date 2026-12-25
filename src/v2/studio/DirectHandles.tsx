import { ArrowUp, ChevronsLeftRight, Circle, Diamond, FlipHorizontal2, FlipVertical2, Maximize2, Move, MoveHorizontal,
  Plus, RotateCw, Triangle } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { PointMm, WorldDocumentV2, WorldStore } from '@sceneweave/core'
import type { BuildingFocus } from './building-edit.js'
import { buildDirectHandles, type DirectHandle, type HandleAction, type HandleChange, type HandleTarget } from './direct-handles.js'
import { useHandleProjection, type HandleProjection, type ProjectionInput } from './handle-projection.js'
import './direct-handles.css'

const icons = {
  height: ArrowUp, pitch: Triangle, radius: MoveHorizontal, edge: MoveHorizontal, rotate: RotateCw, scale: Maximize2,
  'flip-x': FlipHorizontal2, 'flip-y': FlipVertical2, attachment: Diamond, face: Circle, point: Circle, insert: Plus,
  width: ChevronsLeftRight, move: Move,
}
interface Props extends ProjectionInput, HandleTarget {
  store: WorldStore
  onFocus: (focus: BuildingFocus) => void
  onCommit: (action: HandleAction) => void
  onPreview: (preview?: WorldDocumentV2) => void
  onRoomPreview?: (preview?: WorldDocumentV2) => void
  roomPreview?: WorldDocumentV2
}

interface Drag {
  id: number
  start: PointMm
  handle: DirectHandle
  owner: HTMLElement
  control: Element
  projection: HandleProjection
  moved?: boolean
  frame?: number
  current?: PointMm
  change?: HandleChange
  outline?: boolean
  previewKey?: string
  error?: string
  lastPreview?: number
  pending?: number
}

function handleGuide(handle: DirectHandle, projection: HandleProjection) {
  if (!handle.guide) return
  const { center, radiusMm } = handle.guide
  const at = (angle: number) => projection.project({
    x: center.x + radiusMm * Math.cos(angle), y: center.y + radiusMm * Math.sin(angle),
  }, handle.elevation)
  if (handle.kind === 'radius') {
    const points = Array.from({ length: 72 }, (_, i) => at(i * Math.PI / 36))
    if (points.some(p => !p)) return
    return 'M' + points.map(p => p!.x + ',' + p!.y).join(' L') + ' Z'
  }
  const start = projection.project(handle.point, handle.elevation)
  if (!start || !handle.offset) return
  const { x, y } = start
  const hx = x + handle.offset.x, hy = y + handle.offset.y
  const len = Math.hypot(handle.offset.x, handle.offset.y) || 1
  const ux = handle.offset.x / len, uy = handle.offset.y / len
  const px = -uy, py = ux
  const r = 15
  return 'M' + x + ',' + y + ' L' + hx + ',' + hy
    + ' M' + (hx + px * r) + ',' + (hy + py * r)
    + ' Q' + (hx + ux * r) + ',' + (hy + uy * r) + ' '
    + (hx - px * r) + ',' + (hy - py * r)
}

function localPoint(owner: HTMLElement, event: Pick<PointerEvent, 'clientX' | 'clientY'>) {
  const { left, top } = owner.getBoundingClientRect()
  return { x: event.clientX - left, y: event.clientY - top }
}

function RoomOutline({ draft, selection, projection, runtime }: {
  draft: WorldDocumentV2; selection: HandleTarget['selection']; projection: HandleProjection; runtime: NonNullable<Props['runtime']>
}) {
  const geometry = useMemo(() => runtime.engine.getBuildingGuides(draft, selection.map(hit => hit.id)), [runtime, draft, selection])
  if (!geometry) return null
  function path(rings: [number, number, number][][], close = true) {
    return rings.map(ring => {
      const points = ring.map(([x, y, z]) => projection.project({ x: x * 1000, y: z * 1000 }, y * 1000))
      if (!points.length || points.some(p => !p)) return ''
      return 'M' + points.map(p => p!.x + ',' + p!.y).join('L') + (close ? 'Z' : '')
    }).join('')
  }
  return <svg className="sw-room-outline" width={projection.width} height={projection.height} aria-hidden>
    <path d={path(geometry.posts, false)} />
    <path d={path(geometry.levels)} />
    <path d={path(geometry.roofs)} fill="#fff3cf" fillOpacity=".2" />
  </svg>
}

function release(drag: Drag) {
  if (drag.frame) cancelAnimationFrame(drag.frame)
  if (drag.pending) window.clearTimeout(drag.pending)
  if (drag.control.hasPointerCapture(drag.id)) drag.control.releasePointerCapture(drag.id)
}

function readChange(drag: Drag, event: ReactPointerEvent): HandleChange | undefined {
  const { start, handle, projection } = drag
  const { point, elevation } = handle
  const current = localPoint(drag.owner, event)
  drag.current = current
  if (!handle.change || (!drag.moved && Math.hypot(current.x - start.x, current.y - start.y) < 3)) return
  drag.moved = true
  const vertical = handle.kind === 'height' || handle.kind === 'pitch'
  const from = vertical ? point : projection.unproject(start, elevation)
  const to = vertical ? point : projection.unproject(current, elevation)
  if (!from || !to) return { invalid: true, text: '请调整视角后重试' }
  return handle.change({ from, to, dyMm: projection.verticalDelta(point, elevation, start, current),
    ctrlKey: event.ctrlKey || event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey })
}

export function DirectHandles(props: Props) {
  const { editor, runtime, store, focus, onCommit, onPreview, onRoomPreview, onFocus } = props
  const projection = useHandleProjection({ editor, runtime })
  const host = useRef<HTMLDivElement>(null)
  const active = useRef<Drag | null>(null)
  const [grabbed, setGrabbed] = useState<DirectHandle>()
  const anchors = useMemo(() => projection && runtime && focus?.mode === 'attachment'
    ? runtime.engine.getBuildingAnchors(focus.roomId) : undefined, [projection, runtime, focus?.mode, focus?.roomId])
  const [hud, setHud] = useState<{ text: string; point: PointMm; invalid?: boolean; start: PointMm }>()
  const scope = JSON.stringify([props.selection, props.view.floor.id, focus?.mode, focus?.roomId, props.view.audience])
  useLayoutEffect(() => {
    function cancel() {
      const drag = active.current
      if (!drag) return
      active.current = null
      release(drag)
      setGrabbed(undefined)
      if (drag.outline) onRoomPreview?.()
      else onPreview()
      setHud(undefined)
    }
    function key(event: KeyboardEvent) {
      if (!active.current) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        cancel()
      } else if ((event.metaKey || event.ctrlKey) && ['z', 'y'].includes(event.key.toLowerCase())) cancel()
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', cancel)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', cancel)
      cancel()
    }
  }, [props.doc, scope, runtime, onPreview, onRoomPreview])

  if (!projection) return null
  const space = !!runtime
  const handles = buildDirectHandles(props, projection, space, anchors)
  // Keep the capture target alive even if a preview moves it behind a roof.
  if (grabbed && !handles.some(handle => handle.key === grabbed.key)) handles.push(grabbed)
  function begin(event: ReactPointerEvent, handle: DirectHandle) {
    if (!event.isPrimary || event.button !== 0 || !projection || active.current) return
    event.stopPropagation()
    const owner = host.current!
    if (handle.focus) onFocus(handle.focus)
    if (!handle.change) return
    event.preventDefault()
    const control = event.currentTarget
    control.setPointerCapture(event.pointerId)
    setGrabbed(handle)
    const outline = !!onRoomPreview && handle.kind !== 'attachment' && props.selection.every(hit => hit.kind === 'room')
    active.current = { id: event.pointerId, handle, projection, owner, control, start: localPoint(owner, event), outline }
    if (outline) onRoomPreview(props.doc)
  }
  function update(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = active.current
    if (!drag || drag.id !== event.pointerId) return
    const change = readChange(drag, event)
    if (!change) return
    drag.change = change
    const same = change.previewKey !== undefined && change.previewKey === drag.previewKey
    const message = same && drag.error ? { text: drag.error, invalid: true } : change
    setHud({ ...message, point: drag.current!, start: drag.start })
    if (same) return
    if (drag.frame || drag.pending) return
    const render = () => {
      drag.pending = undefined
      drag.frame = requestAnimationFrame(() => {
        drag.frame = undefined
        if (active.current !== drag) return
        const latest = drag.change!
        if (latest.previewKey !== undefined && latest.previewKey === drag.previewKey) return
        drag.lastPreview = performance.now()
        drag.previewKey = latest.previewKey
        const result = latest.action && store.previewCommand(latest.action)
        const draft = result && 'doc' in result ? result.doc : undefined
        if (drag.outline) onRoomPreview?.(draft ?? props.doc)
        else onPreview(draft)
        drag.error = result && 'error' in result ? result.error : undefined
        if (drag.error) setHud({ text: drag.error, invalid: true, point: drag.current!, start: drag.start })
      })
    }
    const delay = (drag.lastPreview ?? -Infinity) + (drag.outline ? 0 : space ? 100 : 40) - performance.now()
    if (delay > 0) drag.pending = window.setTimeout(render, delay)
    else render()
  }
  function end(event: ReactPointerEvent<HTMLDivElement>, commit: boolean) {
    const drag = active.current
    if (!drag || event.pointerId !== drag.id) return
    active.current = null
    release(drag)
    setGrabbed(undefined)
    setHud(undefined)
    if (drag.outline) onRoomPreview?.()
    else onPreview()
    if (!commit || store.getSnapshot() !== props.doc) return
    const change = readChange(drag, event)
    if (change?.action) onCommit(change.action)
    else if (!drag.moved && drag.handle.activate) onCommit(drag.handle.activate)
  }
  if (!handles.length && !hud) return null
  const outline = props.roomPreview ?? (runtime?.engine.isBuildingPending() ? props.doc : undefined)
  return <div ref={host} className="sw-direct-handles" role="group" data-outlining={!!props.roomPreview && !!hud || undefined}
    aria-label={space ? '沙盘图内操控' : '平面图内操控'}
    onPointerMove={update} onPointerUp={event => end(event, true)} onPointerCancel={event => end(event, false)}
    onLostPointerCapture={event => end(event, false)}>
    {runtime && outline && props.selection.every(hit => hit.kind === 'room') &&
      <RoomOutline draft={outline} selection={props.selection} projection={projection} runtime={runtime} />}
    {handles.some(handle => handle.guide) && <svg width={projection.width} height={projection.height}
      className="sw-handle-guides" aria-hidden>
      {handles.map(handle => {
        const path = handleGuide(handle, projection)
        return path && <g key={handle.key} data-guide={handle.kind}>
          <path d={path} />
          <path className="sw-handle-grab" d={path} onPointerDown={event => begin(event, handle)} />
        </g>
      })}
    </svg>}
    {handles.map(handle => {
      const base = projection.project(handle.point, handle.elevation)
      if (!base) return null
      const x = base.x + (handle.offset?.x ?? 0), y = base.y + (handle.offset?.y ?? 0)
      if (x < 0 || y < 0 || x > projection.width || y > projection.height) return null
      const Icon = icons[handle.kind]
      const iconSize = handle.kind === 'attachment' ? 11 : handle.kind === 'point' || handle.kind === 'insert' ? 12 : 14
      const selected = handle.focus && (handle.kind === 'attachment' ? focus?.attachmentId === handle.focus.attachmentId
        : focus?.edgeIndex === handle.focus.edgeIndex)
      return <button type="button" key={handle.key} className="sw-direct-handle" data-handle={handle.key}
        data-kind={handle.kind} aria-label={handle.label} title={handle.label} aria-pressed={selected}
        style={{ left: x, top: y }} onPointerDown={event => begin(event, handle)}
        onClick={event => {
          if (!event.detail && handle.focus) onFocus(handle.focus)
          if (handle.activate && (!handle.change || !event.detail)) onCommit(handle.activate)
        }}
        onDoubleClick={event => {
          event.stopPropagation()
          if (handle.remove) onCommit(handle.remove)
        }}
        onKeyDown={event => {
          if (event.key === 'Delete' && handle.remove) {
            event.preventDefault()
            event.stopPropagation()
            onCommit(handle.remove)
          }
        }}>
        {handle.kind === 'face' ? (handle.focus?.edgeIndex ?? 0) + 1 :
          <Icon size={iconSize} strokeWidth={2} aria-hidden style={{ transform: 'rotate(' + (handle.angle ?? 0) + 'deg)' }} />}
      </button>
    })}
    {hud && <>
      <svg width={projection.width} height={projection.height} className="sw-handle-delta" data-invalid={hud.invalid || undefined} aria-hidden="true">
        <line x1={hud.start.x} y1={hud.start.y} x2={hud.point.x} y2={hud.point.y}
          strokeDasharray="5 4" />
      </svg>
      <output className="sw-handle-value" data-invalid={hud.invalid || undefined}
        style={{ left: Math.max(88, Math.min(projection.width - 88, hud.point.x)),
          top: Math.max(12, Math.min(projection.height - 44, hud.point.y - 55)) }}>{hud.text}</output>
    </>}
  </div>
}
