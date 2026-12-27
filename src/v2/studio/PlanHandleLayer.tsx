import { useLayoutEffect, useRef, type ReactNode, type RefObject, type SyntheticEvent } from 'react'
import type { PointMm, ResolvedPlanViewSlice, WorldViewV2 } from '@sceneweave/core'
import { isPlanPointOccluded, planUpperFootprints } from '@sceneweave/terrain'
import { screenToWorldMm, worldMmToScreen, type HitResult2D, type SceneweaveCanvas2DEditor } from '@sceneweave/render-canvas2d'

function anchors(view: WorldViewV2, item: HitResult2D): PointMm[] {
  switch (item.kind) {
    case 'wall': case 'opening': {
      const wall = view.walls.find(w => w.id === (item.kind === 'opening' ? item.wallId : item.id))
      if (!wall) return []
      const { startMm: a, endMm: b } = wall
      const opening = item.kind === 'opening' && wall.openings.find(o => o.id === item.id)
      if (!opening) return [a, b]
      const t = opening.centerOffsetMm / Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))
      return [{ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) }]
    }
    case 'room': return view.rooms.find(r => r.id === item.id)?.polygonMm ?? []
    case 'terrainArea': return view.terrainAreas.find(r => r.id === item.id)?.polygonMm ?? []
    case 'privacyMask': return view.privacyMasks.find(m => m.id === item.id)?.outerMm ?? []
    case 'path': return view.paths.find(p => p.id === item.id)?.centerlineMm ?? []
    default: {
      const entities = item.kind === 'prop' ? view.props : item.kind === 'light' ? view.lights : view.notes
      const p = entities.find(e => e.id === item.id)?.positionMm
      return p ? [p] : []
    }
  }
}

/** A stale selection can survive a slider change or arrive from the other pane.
 * Block a mixed batch as a unit. Partly exposed geometry retains its visible grips. */
export function planSelectionCovered(slice: ResolvedPlanViewSlice | undefined, view: WorldViewV2, items: readonly HitResult2D[]) {
  return !!slice && (slice.readOnly || slice.hasUpperSolids && items.some(item => {
    const points = anchors(view, item)
    return points.length > 0 && points.every(p => isPlanPointOccluded(slice, p))
  }))
}

interface Props {
  slice?: ResolvedPlanViewSlice
  editor: RefObject<SceneweaveCanvas2DEditor | null>
  children: ReactNode
}

/** DOM handles are siblings of the canvas. Clip their actual hit regions and
 * intercept captured drags too, since capture bypasses CSS hit testing. */
export function PlanHandleLayer({ slice, editor, children }: Props) {
  const layer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!slice?.hasUpperSolids || !layer.current) return
    const polygons = planUpperFootprints(slice)
    const update = () => {
      const viewport = editor.current?.getViewport()
      if (!viewport || !layer.current) return
      const { widthPx: w, heightPx: h } = viewport
      const path = polygons.flatMap(rings => rings.map(ring => 'M' + ring.map(p => {
        const { x, y } = worldMmToScreen(p, viewport)
        return x.toFixed(2) + ' ' + y.toFixed(2)
      }).join('L') + 'Z')).join('')
      layer.current.style.clipPath = `path(evenodd, "M0 0H${w}V${h}H0Z${path}")`
    }
    let unsubscribe: (() => void) | undefined
    const frame = requestAnimationFrame(() => {
      update()
      unsubscribe = editor.current?.observeViewport(update)
    })
    update()
    return () => { cancelAnimationFrame(frame); unsubscribe?.() }
  }, [slice, editor])
  if (slice?.readOnly) return null
  if (!slice?.hasUpperSolids) return children
  const guard = (e: SyntheticEvent<HTMLDivElement>) => {
    const viewport = editor.current?.getViewport()
    if (!viewport || !(e.target instanceof Element)) return
    const rect = e.currentTarget.getBoundingClientRect()
    const event = e.nativeEvent
    const box = e.target.getBoundingClientRect()
    const pointer = event instanceof PointerEvent && event.type !== 'click' ? event : undefined
    const point = { x: (pointer?.clientX ?? box.left + box.width / 2) - rect.left,
      y: (pointer?.clientY ?? box.top + box.height / 2) - rect.top }
    if (!isPlanPointOccluded(slice, screenToWorldMm(point, viewport))) return
    e.preventDefault()
    e.stopPropagation()
    if (pointer && e.target.hasPointerCapture(pointer.pointerId)) e.target.releasePointerCapture(pointer.pointerId)
  }
  return <div ref={layer} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 2 }}
    onPointerDownCapture={guard} onPointerMoveCapture={guard} onPointerUpCapture={guard}
    onClickCapture={guard} onKeyDownCapture={guard}>{children}</div>
}
