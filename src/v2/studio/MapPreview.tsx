import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import type { BoundsMm, PointMm, WorldViewV2 } from '@sceneweave/core'
import { createTextureCache2D, EnvironmentMotion2D, renderWorldView2D, screenToWorldMm, worldMmToScreen, type CanvasOverlayDrawerV2, type Viewport2D } from '@sceneweave/render-canvas2d'
import './map-setup.css'

interface MapPreviewProps {
  label: string
  view: WorldViewV2
  fit?: BoundsMm
  gridVisible?: boolean
  showBuildingRoofs?: boolean
  marker?: PointMm
  segment?: [PointMm, PointMm]
  outline?: BoundsMm
  shaded?: boolean
  overlay?: CanvasOverlayDrawerV2
  onGesture?: (start: PointMm, end: PointMm, phase: 'start' | 'move' | 'end') => void
}

export function rectangleBetween(a: PointMm, b: PointMm): BoundsMm {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

export function clampPoint(p: PointMm, bounds: BoundsMm) {
  return {
    x: Math.max(bounds.x, Math.min(bounds.x + bounds.width, p.x)),
    y: Math.max(bounds.y, Math.min(bounds.y + bounds.height, p.y)),
  }
}

// All gestures run against an audience-filtered copy. Only the dialog's Apply button changes the world.
export function MapPreview({ label, view, fit = view.boundsMm, gridVisible = true, showBuildingRoofs, marker, segment, outline, shaded, overlay, onGesture }: MapPreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const gesture = useRef<{ id: number; point: PointMm } | null>(null)
  const [revision, repaint] = useState(0)
  const [textures] = useState(() => createTextureCache2D(() => repaint(n => n + 1)))
  const [motion] = useState(() => {
    const instance = new EnvironmentMotion2D(window, () => repaint(n => n + 1))
    instance.enabled = false
    return instance
  })
  useLayoutEffect(() => () => textures.clear(), [textures, view.sourceId, view.floor.id, view.audience])
  const [frame, setFrame] = useState({ widthPx: 680, heightPx: 300 })
  const [focus, setFocus] = useState<{ point: PointMm; zoom: number } | null>(null)
  const viewport: Viewport2D = {
    ...frame,
    centerMm: focus?.point ?? { x: fit.x + fit.width / 2, y: fit.y + fit.height / 2 },
    zoomPxPerM: Math.max(1e-12, Math.min((frame.widthPx - 24) / fit.width, (frame.heightPx - 24) / fit.height)) * 1000 * (focus?.zoom ?? 1),
  }
  function project(event: PointerEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    return screenToWorldMm({ x: event.clientX - rect.left, y: event.clientY - rect.top }, viewport)
  }
  useLayoutEffect(() => {
    const element = canvas.current!
    const resize = () => {
      const { width, height } = element.getBoundingClientRect()
      if (width > 24 && height > 24) setFrame(frame => frame.widthPx === width && frame.heightPx === height ? frame : { widthPx: width, heightPx: height })
    }
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    const preventScroll = (event: WheelEvent) => event.preventDefault()
    element.addEventListener('wheel', preventScroll, { passive: false })
    resize()
    return () => {
      observer.disconnect()
      element.removeEventListener('wheel', preventScroll)
    }
  }, [])
  useLayoutEffect(() => {
    const el = canvas.current!
    // Small, mostly static previews share the GPU queue with the live 3D
    // viewport. Keep their first vector raster off that queue.
    const ctx = el.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    const scale = Math.min(window.devicePixelRatio || 1, 2)
    const { widthPx, heightPx } = viewport
    const rect = el.getBoundingClientRect()
    if (rect.width > 24 && rect.height > 24 && (rect.width !== widthPx || rect.height !== heightPx)) return
    if (el.width !== Math.round(widthPx * scale)) el.width = Math.round(widthPx * scale)
    if (el.height !== Math.round(heightPx * scale)) el.height = Math.round(heightPx * scale)
    ctx.setTransform(el.width / widthPx, 0, 0, el.height / heightPx, 0, 0)
    renderWorldView2D(ctx, view, viewport, { showGrid: gridVisible, showBuildingRoofs, overlayDrawers: overlay ? [overlay] : undefined }, textures, motion, true)
    ctx.lineWidth = 2
    ctx.strokeStyle = '#ffdd87'
    ctx.fillStyle = '#301e0e'
    if (outline) {
      const { x, y } = worldMmToScreen(outline, viewport)
      const w = outline.width * viewport.zoomPxPerM / 1000
      const h = outline.height * viewport.zoomPxPerM / 1000
      if (shaded) {
        ctx.fillStyle = 'rgba(18,11,6,.58)'
        ctx.beginPath()
        ctx.rect(0, 0, widthPx, heightPx)
        ctx.rect(x, y, w, h)
        ctx.fill('evenodd')
      }
      ctx.strokeRect(x, y, w, h)
    }
    if (segment) {
      const [a, b] = segment.map(p => worldMmToScreen(p, viewport))
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
    }
    for (const p of [...(segment ?? []), ...(marker ? [marker] : [])]) {
      const { x, y } = worldMmToScreen(p, viewport)
      ctx.fillStyle = '#301e0e'
      ctx.beginPath()
      ctx.arc(x, y, 5, 0, Math.PI * 2)
      ctx.fill()
      ctx.moveTo(x - 12, y)
      ctx.lineTo(x + 12, y)
      ctx.moveTo(x, y - 12)
      ctx.lineTo(x, y + 12)
      ctx.stroke()
    }
    return () => motion.cancel()
  }, [view, gridVisible, showBuildingRoofs, marker, segment, outline, shaded, overlay, viewport, revision, textures, motion])
  return <div className="sw-map-preview">
    <canvas aria-label={label} ref={canvas} data-active={!!onGesture}
      onPointerDown={event => {
        if (!onGesture || !event.isPrimary || event.button !== 0 || gesture.current) return
        const point = project(event)
        event.currentTarget.setPointerCapture(event.pointerId)
        gesture.current = { id: event.pointerId, point }
        onGesture(point, point, 'start')
      }} onPointerMove={event => {
        if (event.pointerId === gesture.current?.id) onGesture?.(gesture.current.point, project(event), 'move')
      }} onPointerUp={event => {
        if (event.pointerId !== gesture.current?.id) return
        onGesture?.(gesture.current.point, project(event), 'end')
        gesture.current = null
      }} onLostPointerCapture={event => {
        if (event.pointerId === gesture.current?.id) gesture.current = null
      }}
      onWheel={event => {
        if (gesture.current) return
        const rect = event.currentTarget.getBoundingClientRect()
        const point = screenToWorldMm({ x: event.clientX - rect.left, y: event.clientY - rect.top }, viewport)
        const previous = focus?.zoom ?? 1
        const zoom = Math.min(32, Math.max(1, previous * (event.deltaY < 0 ? 1.35 : 1 / 1.35)))
        const ratio = previous / zoom
        setFocus(zoom === 1 ? null : { zoom, point: {
          x: point.x + (viewport.centerMm.x - point.x) * ratio, y: point.y + (viewport.centerMm.y - point.y) * ratio,
        } })
      }} />
    {focus && <button type="button" className="sw-button" onClick={() => setFocus(null)}>查看全图</button>}
  </div>
}
