import { ArrowUp, Maximize2, Move, Plus } from 'lucide-react'
import { useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { isLayerLocked, type PointMm } from '@sceneweave/core'
import { useHandleProjection, type ProjectionInput } from './handle-projection.js'
import { dragSpace, enclosureDimensions, localPoint, objectBase, selectedSpace, tunnelRing, type Handle, type SpatialObject } from './spatial-tools-model.js'
import { finishCut, glassPreview, placeGlass, type BuildContext } from './spatial-creation.js'
import './direct-handles.css'
import './spatial-tools.css'

interface Drag {
  id: number
  origin: PointMm
  handle: Handle | 'create'
  base: number
  from: PointMm | null
  normal?: PointMm
  original?: SpatialObject
  preview?: SpatialObject
  reach?: number
}

const mm = (p: PointMm) => ({ x: Math.round(p.x), y: Math.round(p.y) })

export default function SpatialHandles(props: ProjectionInput & BuildContext) {
  const { runtime, view, tool, onTool, apply, store } = props
  const projection = useHandleProjection(props)
  const host = useRef<HTMLDivElement>(null)
  const gesture = useRef<Drag | null>(null)
  const [preview, setPreview] = useState<SpatialObject>()
  const [pointer, setPointer] = useState<PointMm>()
  const [invalid, setInvalid] = useState(false)
  const selected = selectedSpace(view, tool)
  const drawing = tool.drawing
  const points = tool.points ?? []
  const cancel = useEffectEvent(() => {
    const drag = gesture.current
    gesture.current = null
    if (drag && host.current?.hasPointerCapture(drag.id)) host.current.releasePointerCapture(drag.id)
    setPreview(undefined)
    setPointer(undefined)
  })
  const shortcut = useEffectEvent((e: globalThis.KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || (e.target instanceof HTMLElement && e.target.closest('input,select,textarea,[contenteditable]'))) return
    if (!gesture.current && !drawing) return
    if (e.key === 'Escape') {
      if (!gesture.current) onTool({ ...tool, drawing: undefined, points: undefined })
      cancel()
    } else if (drawing === 'cut' && e.key === 'Enter') finishCut(props)
    else if (drawing === 'cut' && (e.key === 'Backspace' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z'))) {
      onTool({ ...tool, points: points.slice(0, -1) })
    } else return
    e.preventDefault()
    e.stopImmediatePropagation()
  })
  useLayoutEffect(() => {
    const key = (event: globalThis.KeyboardEvent) => shortcut(event)
    const stop = () => cancel()
    window.addEventListener('blur', stop)
    document.addEventListener('visibilitychange', stop)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('blur', stop)
      document.removeEventListener('visibilitychange', stop)
      window.removeEventListener('keydown', key, true)
      stop()
    }
  }, [runtime, view.floor.id, selected, drawing])

  if (!projection || (!drawing && !selected)) return null
  const { width, height, project, unproject, verticalDelta } = projection
  const active = preview ?? selected
  const anchor = active && objectBase(active)
  const base = anchor?.base ?? view.floor.elevationMm
  const move = anchor && project(anchor.center, base)
  const locked = selected && isLayerLocked(store.getSnapshot(), selected.layerId)
  function position(e: PointerEvent) {
    const rect = host.current!.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }
  function start(e: PointerEvent, handle: Drag['handle']) {
    if (gesture.current || e.button !== 0 || !e.isPrimary || !host.current || locked) return
    e.preventDefault()
    e.stopPropagation()
    setInvalid(false)
    const origin = position(e)
    let floor = base, normal: PointMm | undefined, from = unproject(origin, base)
    if (runtime && handle === 'create' && drawing !== 'cut') {
      const hit = runtime.engine.tracePointer(e.clientX, e.clientY)
      const placement = !hit && runtime.engine.pickPlacement(e.clientX, e.clientY, { mode: 'ground' })
      if (hit) {
        from = hit.pointMm
        floor = hit.pointMm.elevationMm
        normal = hit.normal
      } else if (placement) {
        from = placement.positionMm
        floor = placement.worldElevationMm
      }
      if (drawing === 'tunnel' && (!normal || Math.hypot(normal.x, normal.y) < .05)) {
        const camera = runtime.engine.getViewportCamera().position
        if (from) normal = { x: camera.x * 1000 - from.x, y: camera.z * 1000 - from.y }
      }
    }
    if (!from && handle !== 'height') return
    host.current.setPointerCapture(e.pointerId)
    gesture.current = { origin, handle, id: e.pointerId, base: floor, from: from && mm(from), original: selected, normal }
  }
  function update(e: PointerEvent) {
    const g = gesture.current
    if (!g || g.id !== e.pointerId) {
      if (drawing === 'cut') setPointer(position(e))
      return
    }
    const now = position(e)
    if (Math.hypot(now.x - g.origin.x, now.y - g.origin.y) < 2) {
      g.preview = undefined
      g.reach = undefined
      setPreview(undefined)
      return
    }
    const end = unproject(now, g.base)
    if (g.handle === 'create') {
      if (end && g.from) {
        g.reach = Math.hypot(end.x - g.from.x, end.y - g.from.y)
        const draft = glassPreview(props, g.from, g.base, g.reach)
        if (draft) setPreview({ ...draft, id: '' })
      }
      setPointer(now)
      return
    }
    if (!g.original) return
    const delta = end && g.from ? { x: end.x - g.from.x, y: end.y - g.from.y } : { x: 0, y: 0 }
    const vertical = g.handle === 'height' ? verticalDelta(objectBase(g.original).center, g.base, g.origin, now) : 0
    g.preview = dragSpace(g.original, g.handle, delta, vertical)
    setPreview(g.preview)
  }
  function commit(item: SpatialObject) {
    const success = apply(() => 'shape' in item ? store.updateEnclosure(item.id, item) : store.updateExcavation(item.id, item))
    setInvalid(!success)
  }
  function end(e: PointerEvent, commitChange = false) {
    const g = gesture.current
    if (!g || e.pointerId !== g.id) return
    if (commitChange) update(e)
    gesture.current = null
    if (host.current?.hasPointerCapture(g.id)) host.current.releasePointerCapture(g.id)
    setPreview(undefined)
    setPointer(undefined)
    if (!commitChange) return
    if (g.preview) commit(g.preview)
    if (g.handle !== 'create' || !g.from) return
    if (drawing === 'cut') {
      const near = (p: PointMm) => {
        const s = project(p, g.base)
        return !!s && Math.hypot(s.x - g.origin.x, s.y - g.origin.y) < 10
      }
      if (points.length >= 3 && near(points[0])) finishCut(props)
      else if (!points.length || !near(points.at(-1)!)) onTool({ ...tool, points: [...points, g.from] })
    } else if (drawing === 'tunnel') {
      finishCut(props, tunnelRing(g.from, g.normal ?? { x: 0, y: 1 }), runtime ? g.base - 1500 : g.base)
    } else placeGlass(props, g.from, g.base, g.reach)
  }
  function nudge(e: KeyboardEvent, item: SpatialObject, handle: Handle) {
    const step = e.shiftKey ? 1000 : 100
    const x = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
    const y = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
    if (!x && !y) return
    e.preventDefault()
    e.stopPropagation()
    commit(dragSpace(item, handle, { x, y }, -y || x))
  }
  function path(ring: PointMm[], level = base) {
    const projected = ring.map(p => project(p, level))
    return projected.every(p => p !== null) ? projected.map(p => p.x + ',' + p.y).join(' ') : undefined
  }
  const grips: { pos: PointMm; point: PointMm; handle: Handle; label: string }[] = []
  function add(pos: PointMm | null | undefined, handle: Handle, label: string) {
    if (!pos || drawing || locked || pos.x < 0 || pos.y < 0 || pos.x > width || pos.y > height) return
    const point = { ...pos }
    for (let i = 0; i < 5 && grips.some(g => Math.hypot(g.pos.x - point.x, g.pos.y - point.y) < 39); i++) {
      if (i === 0 && handle === 'height') point.y += point.y < 60 ? 46 : -46
      else point.x += pos.x < width / 2 ? 44 : -44
    }
    grips.push({ pos: point, point: pos, handle, label })
  }
  const ring: PointMm[] = []
  if (active && anchor) {
    add(move, 'move', '移动空间')
    add(project(anchor.center, base + anchor.height), 'height', '调整净高')
    if ('shape' in active) {
      const [u, v] = enclosureDimensions(active.shape)
      const dome = active.shape.kind === 'dome'
      add(project(localPoint(active, u, 0), base), 'width', dome ? '调整半径' : '调整宽度')
      if (!dome) add(project(localPoint(active, 0, v), base), 'length', '调整进深')
      if (dome) for (let i = 0; i < 48; i++) ring.push(localPoint(active, u * Math.cos(i * Math.PI / 24), v * Math.sin(i * Math.PI / 24)))
      else for (const [x, y] of [[-u, -v], [u, -v], [u, v], [-u, v]]) ring.push(localPoint(active, x, y))
    } else {
      ring.push(...active.polygonMm)
      ring.forEach((p, i) => add(project(p, base), i, '移动洞腔顶点 ' + (i + 1)))
    }
  }
  const hovering = drawing === 'cut' && points.length && pointer
  // Show the actual half-ellipse rather than a cone when stretching a shell.
  const sections: string[] = []
  if (runtime && active && 'shape' in active && active.shape.kind !== 'glass-pavilion') {
    const [u, v] = enclosureDimensions(active.shape)
    const dome = active.shape.kind === 'dome'
    for (let i = 0; i < 4; i++) {
      const arc: string[] = []
      for (let j = 0; j <= 16; j++) {
        const t = j * Math.PI / 16, a = i * Math.PI / 4
        const point = localPoint(active, u * Math.cos(t) * (dome ? Math.cos(a) : 1),
          v * (dome ? Math.cos(t) * Math.sin(a) : 2 * i / 3 - 1))
        const p = project(point, base + active.shape.heightMm * Math.sin(t))
        if (p) arc.push(p.x + ',' + p.y)
      }
      if (arc.length === 17) sections.push(arc.join(' '))
    }
  }
  const outline = path(ring)
  const crown = active && 'shape' in active && active.shape.kind !== 'glass-pavilion' ? undefined : path(ring, base + (anchor?.height ?? 0))
  return <div ref={host} className="sw-direct-handles sw-space-handles" data-drawing={drawing || undefined}
    aria-label={drawing ? '绘制空间' : '调整空间'} onPointerDown={e => { if (drawing) start(e, 'create') }}
    onPointerMove={update} onPointerUp={e => end(e, true)} onLostPointerCapture={e => end(e)} onPointerCancel={e => end(e)}
    onDoubleClick={() => { if (drawing === 'cut') finishCut(props) }}>
    <svg width={width} height={height} className="sw-handle-guides" data-conflict={invalid || undefined}>
      {drawing === 'cut' && <polyline points={(path(points) ?? '') + (hovering ? ' ' + hovering.x + ',' + hovering.y : '')} />}
      {points.map((p, i) => {
        const point = project(p, base)
        return point && <circle key={i} cx={point.x} cy={point.y} r={i ? 4 : 7} />
      })}
      {outline && <polygon points={outline} />}
      {runtime && crown && <polygon points={crown} />}
      {sections.map((arc, i) => <polyline key={i} points={arc} />)}
      {runtime && anchor && crown && ring.map((p, i) => {
        if (ring.length > 16 && i % 6) return
        const a = project(p, base), b = project(p, base + anchor.height)
        return a && b && <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
      })}
      {grips.map(({ handle, point, pos }) => <line key={handle} x1={point.x} y1={point.y} x2={pos.x} y2={pos.y} />)}
    </svg>
    {active && grips.map(({ pos, handle, label }) => <button key={handle} type="button" className="sw-direct-handle"
      aria-label={label} title={label + ' · 方向键微调'} data-kind={typeof handle === 'number' ? 'vertex' : handle}
      style={{ left: pos.x, top: pos.y }} onPointerDown={e => start(e, handle)} onKeyDown={e => nudge(e, active, handle)}>
      {handle === 'height' ? <ArrowUp /> : handle === 'move' ? <Move /> : typeof handle === 'number' ? <Plus /> : <Maximize2 />}
    </button>)}
    {preview && move && anchor && <span className="sw-handle-value" style={{ left: move.x, top: move.y + 38 }}>
      高 {anchor.height / 1000} m{'shape' in preview ? ' · 宽 ' + enclosureDimensions(preview.shape)[0] / 500 + ' m' : ''}
    </span>}
  </div>
}
